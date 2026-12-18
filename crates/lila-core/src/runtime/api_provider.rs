use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use async_trait::async_trait;
use lila_protocol::{ProviderKind, ProviderTestResult};
use serde_json::{Value, json};
use tokio::sync::{Mutex, mpsc};
use uuid::Uuid;

use crate::runtime::{ApprovalDecision, RuntimeEvent, RuntimeSession};

#[derive(Debug, Clone)]
pub struct ProviderCredentials {
    pub id: String,
    pub name: String,
    pub kind: ProviderKind,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

#[derive(Debug, Clone)]
struct ChatMsg {
    role: String,
    content: String,
}

pub struct ApiProviderSession {
    session_id: String,
    creds: ProviderCredentials,
    system_prompt: Option<String>,
    history: Mutex<Vec<ChatMsg>>,
    client: reqwest::Client,
    event_tx: mpsc::UnboundedSender<RuntimeEvent>,
}

impl ApiProviderSession {
    pub fn launch(
        creds: ProviderCredentials,
        system_prompt: Option<String>,
        event_tx: mpsc::UnboundedSender<RuntimeEvent>,
    ) -> Arc<Self> {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .expect("reqwest client");
        Arc::new(Self {
            session_id: format!("api-{}", Uuid::new_v4()),
            creds,
            system_prompt,
            history: Mutex::new(Vec::new()),
            client,
            event_tx,
        })
    }
}

#[async_trait]
impl RuntimeSession for ApiProviderSession {
    fn native_session_id(&self) -> String {
        self.session_id.clone()
    }

    async fn send_prompt(&self, prompt: &str, _steer: bool) -> Result<()> {
        let started = Instant::now();
        {
            let mut hist = self.history.lock().await;
            hist.push(ChatMsg {
                role: "user".into(),
                content: prompt.to_string(),
            });
        }

        let (reply_text, in_tok, out_tok) = match self.creds.kind {
            ProviderKind::Anthropic => self.call_anthropic().await?,
            _ => self.call_openai_compat().await?,
        };

        {
            let mut hist = self.history.lock().await;
            hist.push(ChatMsg {
                role: "assistant".into(),
                content: reply_text.clone(),
            });
        }

        let _ = self.event_tx.send(RuntimeEvent::MessageDelta {
            role: "assistant".into(),
            chunk: reply_text,
            is_thought: false,
        });
        let _ = self.event_tx.send(RuntimeEvent::UsageRecorded {
            source_label: self.creds.name.clone(),
            model: self.creds.model.clone(),
            input_tokens: in_tok,
            output_tokens: out_tok,
            latency_ms: started.elapsed().as_millis() as i64,
        });
        let _ = self.event_tx.send(RuntimeEvent::TurnCompleted {
            summary: Some("completed".into()),
        });
        Ok(())
    }

    async fn interrupt(&self) -> Result<()> {
        Ok(())
    }

    async fn respond_approval(&self, _request_id: &str, _decision: ApprovalDecision) -> Result<()> {
        Ok(())
    }

    async fn close(&self) -> Result<()> {
        let _ = self.event_tx.send(RuntimeEvent::Exited {
            reason: "api session closed".into(),
        });
        Ok(())
    }
}

impl ApiProviderSession {
    async fn call_openai_compat(&self) -> Result<(String, i64, i64)> {
        let base = if self.creds.base_url.trim().is_empty() {
            self.creds.kind.default_base_url()
        } else {
            self.creds.base_url.trim()
        }
        .trim_end_matches('/');

        let url = format!("{base}/chat/completions");
        let mut messages = Vec::new();
        if let Some(sys) = &self.system_prompt {
            messages.push(json!({ "role": "system", "content": sys }));
        }
        for m in self.history.lock().await.iter() {
            messages.push(json!({ "role": m.role, "content": m.content }));
        }

        let resp = self
            .client
            .post(&url)
            .bearer_auth(&self.creds.api_key)
            .json(&json!({
                "model": self.creds.model,
                "messages": messages,
            }))
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            bail!("API request failed ({status}): {text}");
        }
        let body: Value = resp.json().await?;
        let text = body
            .pointer("/choices/0/message/content")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let in_tok = body
            .pointer("/usage/prompt_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let out_tok = body
            .pointer("/usage/completion_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        Ok((text, in_tok, out_tok))
    }

    async fn call_anthropic(&self) -> Result<(String, i64, i64)> {
        let base = if self.creds.base_url.trim().is_empty() {
            self.creds.kind.default_base_url()
        } else {
            self.creds.base_url.trim()
        }
        .trim_end_matches('/');

        let url = format!("{base}/messages");
        let messages: Vec<Value> = self
            .history
            .lock()
            .await
            .iter()
            .map(|m| json!({ "role": m.role, "content": m.content }))
            .collect();

        let mut payload = json!({
            "model": self.creds.model,
            "max_tokens": 4096,
            "messages": messages,
        });
        if let Some(sys) = &self.system_prompt {
            payload["system"] = json!(sys);
        }

        let resp = self
            .client
            .post(&url)
            .header("x-api-key", &self.creds.api_key)
            .header("anthropic-version", "2023-06-01")
            .json(&payload)
            .send()
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            bail!("Anthropic API failed ({status}): {text}");
        }
        let body: Value = resp.json().await?;
        let text = body
            .pointer("/content/0/text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let in_tok = body
            .pointer("/usage/input_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let out_tok = body
            .pointer("/usage/output_tokens")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        Ok((text, in_tok, out_tok))
    }
}

/// Lightweight connectivity probe for Model Provider settings ("测试连接").
pub async fn test_provider(creds: &ProviderCredentials) -> ProviderTestResult {
    let started = Instant::now();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .expect("reqwest client");

    let base = if creds.base_url.trim().is_empty() {
        creds.kind.default_base_url()
    } else {
        creds.base_url.trim()
    }
    .trim_end_matches('/');

    if base.is_empty() {
        return ProviderTestResult {
            ok: false,
            latency_ms: 0,
            message: "请填写有效的 API Base URL".into(),
            detected_models: vec![],
        };
    }

    let url = format!("{base}/models");
    let req = match creds.kind {
        ProviderKind::Anthropic => client
            .get(&url)
            .header("x-api-key", &creds.api_key)
            .header("anthropic-version", "2023-06-01"),
        _ => client.get(&url).bearer_auth(&creds.api_key),
    };

    match req.send().await {
        Ok(resp) if resp.status().is_success() => {
            let latency_ms = started.elapsed().as_millis() as i64;
            let mut models = Vec::new();
            if let Ok(body) = resp.json::<Value>().await {
                if let Some(arr) = body.get("data").and_then(Value::as_array) {
                    for item in arr.iter().take(40) {
                        if let Some(id) = item.get("id").and_then(Value::as_str) {
                            models.push(id.to_string());
                        }
                    }
                }
            }
            ProviderTestResult {
                ok: true,
                latency_ms,
                message: format!("连接成功（{} ms）", latency_ms),
                detected_models: models,
            }
        }
        Ok(resp) => {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            ProviderTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as i64,
                message: format!(
                    "接口返回 HTTP {status}: {}",
                    text.chars().take(180).collect::<String>()
                ),
                detected_models: vec![],
            }
        }
        Err(err) => ProviderTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as i64,
            message: format!("无法连接服务商: {err}"),
            detected_models: vec![],
        },
    }
}
