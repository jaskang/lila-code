use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use async_trait::async_trait;
use lila_protocol::{ProviderKind, ProviderTestResult};
use serde_json::{Value, json};
use tokio::sync::{Mutex, mpsc, oneshot};
use uuid::Uuid;

use crate::runtime::{ApprovalDecision, PromptOverrides, RuntimeEvent, RuntimeSession};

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
pub struct ChatMsg {
    pub role: String,
    pub content: String,
}

pub struct ApiProviderSession {
    session_id: String,
    creds: ProviderCredentials,
    system_prompt: Option<String>,
    history: Mutex<Vec<ChatMsg>>,
    cancel_tx: Mutex<Option<oneshot::Sender<()>>>,
    client: reqwest::Client,
    event_tx: mpsc::UnboundedSender<RuntimeEvent>,
}

impl ApiProviderSession {
    pub fn launch(
        creds: ProviderCredentials,
        system_prompt: Option<String>,
        initial_history: Vec<(String, String)>,
        event_tx: mpsc::UnboundedSender<RuntimeEvent>,
    ) -> Arc<Self> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(300))
            .build()
            .expect("reqwest client");
        let history = initial_history
            .into_iter()
            .filter(|(role, content)| {
                (role == "user" || role == "assistant") && !content.trim().is_empty()
            })
            .map(|(role, content)| ChatMsg { role, content })
            .collect();
        Arc::new(Self {
            session_id: format!("api-{}", Uuid::new_v4()),
            creds,
            system_prompt,
            history: Mutex::new(history),
            cancel_tx: Mutex::new(None),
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

    async fn send_prompt(
        &self,
        prompt: &str,
        _steer: bool,
        _overrides: PromptOverrides,
    ) -> Result<()> {
        let started = Instant::now();
        {
            let mut hist = self.history.lock().await;
            hist.push(ChatMsg {
                role: "user".into(),
                content: prompt.to_string(),
            });
        }

        let (tx, mut cancel_rx) = oneshot::channel::<()>();
        *self.cancel_tx.lock().await = Some(tx);

        let stream_res = match self.creds.kind {
            ProviderKind::Anthropic => self.stream_anthropic(&mut cancel_rx).await,
            _ => self.stream_openai_compat(&mut cancel_rx).await,
        };

        *self.cancel_tx.lock().await = None;

        match stream_res {
            Ok((reply_text, in_tok, out_tok, cancelled)) => {
                if !reply_text.is_empty() {
                    let mut hist = self.history.lock().await;
                    hist.push(ChatMsg {
                        role: "assistant".into(),
                        content: reply_text,
                    });
                }
                let _ = self.event_tx.send(RuntimeEvent::UsageRecorded {
                    source_label: self.creds.name.clone(),
                    model: self.creds.model.clone(),
                    input_tokens: in_tok,
                    output_tokens: out_tok,
                    latency_ms: started.elapsed().as_millis() as i64,
                });
                let _ = self.event_tx.send(RuntimeEvent::TurnCompleted {
                    summary: Some(if cancelled { "cancelled" } else { "completed" }.into()),
                });
                Ok(())
            }
            Err(err) => {
                // Pop the failed user turn so retries do not duplicate user messages
                let mut hist = self.history.lock().await;
                if hist.last().map(|m| m.role == "user").unwrap_or(false) {
                    hist.pop();
                }
                Err(err)
            }
        }
    }

    async fn interrupt(&self) -> Result<()> {
        if let Some(tx) = self.cancel_tx.lock().await.take() {
            let _ = tx.send(());
        }
        Ok(())
    }

    async fn respond_approval(&self, _request_id: &str, _decision: ApprovalDecision) -> Result<()> {
        Ok(())
    }

    async fn close(&self) -> Result<()> {
        let _ = self.interrupt().await;
        let _ = self.event_tx.send(RuntimeEvent::Exited {
            reason: "api session closed".into(),
        });
        Ok(())
    }
}

fn is_retryable_status(status: reqwest::StatusCode) -> bool {
    matches!(status.as_u16(), 429 | 502 | 503 | 504)
}

#[derive(Default)]
pub(crate) struct SseParsedDelta {
    pub content: Option<String>,
    pub thought: Option<String>,
    pub input_tokens: Option<i64>,
    pub output_tokens: Option<i64>,
}

pub(crate) fn parse_openai_sse_data(data: &str) -> Option<SseParsedDelta> {
    let trimmed = data.trim();
    if trimmed.is_empty() || trimmed == "[DONE]" {
        return None;
    }
    let v: Value = serde_json::from_str(trimmed).ok()?;
    let mut out = SseParsedDelta::default();
    if let Some(c) = v
        .pointer("/choices/0/delta/content")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        out.content = Some(c.to_string());
    }
    if let Some(r) = v
        .pointer("/choices/0/delta/reasoning_content")
        .or_else(|| v.pointer("/choices/0/delta/reasoning"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
    {
        out.thought = Some(r.to_string());
    }
    if let Some(i) = v.pointer("/usage/prompt_tokens").and_then(Value::as_i64) {
        out.input_tokens = Some(i);
    }
    if let Some(o) = v.pointer("/usage/completion_tokens").and_then(Value::as_i64) {
        out.output_tokens = Some(o);
    }
    Some(out)
}

pub(crate) fn parse_anthropic_sse_data(data: &str) -> Option<SseParsedDelta> {
    let trimmed = data.trim();
    if trimmed.is_empty() {
        return None;
    }
    let v: Value = serde_json::from_str(trimmed).ok()?;
    let mut out = SseParsedDelta::default();
    match v.get("type").and_then(Value::as_str) {
        Some("message_start") => {
            out.input_tokens = v
                .pointer("/message/usage/input_tokens")
                .and_then(Value::as_i64);
        }
        Some("content_block_delta") => match v.pointer("/delta/type").and_then(Value::as_str) {
            Some("text_delta") => {
                out.content = v
                    .pointer("/delta/text")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
            }
            Some("thinking_delta") => {
                out.thought = v
                    .pointer("/delta/thinking")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
            }
            _ => {}
        },
        Some("message_delta") => {
            out.output_tokens = v.pointer("/usage/output_tokens").and_then(Value::as_i64);
        }
        _ => {}
    }
    Some(out)
}

impl ApiProviderSession {
    async fn send_with_retry(
        &self,
        make_req: impl Fn() -> reqwest::RequestBuilder,
        cancel_rx: &mut oneshot::Receiver<()>,
    ) -> Result<Option<reqwest::Response>> {
        let delays = [Duration::from_secs(1), Duration::from_secs(2)];
        for attempt in 0..=delays.len() {
            let resp = tokio::select! {
                _ = &mut *cancel_rx => return Ok(None),
                r = make_req().send() => r?,
            };
            if resp.status().is_success() {
                return Ok(Some(resp));
            }
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            if is_retryable_status(status) && attempt < delays.len() {
                tokio::select! {
                    _ = &mut *cancel_rx => return Ok(None),
                    _ = tokio::time::sleep(delays[attempt]) => continue,
                }
            }
            bail!(
                "API request failed ({status}): {}",
                text.chars().take(400).collect::<String>()
            );
        }
        unreachable!()
    }

    async fn stream_openai_compat(
        &self,
        cancel_rx: &mut oneshot::Receiver<()>,
    ) -> Result<(String, i64, i64, bool)> {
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

        let payload = json!({
            "model": self.creds.model,
            "messages": messages,
            "stream": true,
            "stream_options": { "include_usage": true },
        });

        let Some(mut resp) = self
            .send_with_retry(
                || {
                    self.client
                        .post(&url)
                        .bearer_auth(&self.creds.api_key)
                        .json(&payload)
                },
                cancel_rx,
            )
            .await?
        else {
            return Ok((String::new(), 0, 0, true));
        };

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();

        // Fallback if gateway returned non-SSE JSON despite stream: true
        if content_type.contains("application/json") {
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
            if !text.is_empty() {
                let _ = self.event_tx.send(RuntimeEvent::MessageDelta {
                    role: "assistant".into(),
                    chunk: text.clone(),
                    is_thought: false,
                });
            }
            return Ok((text, in_tok, out_tok, false));
        }

        self.consume_sse_stream(&mut resp, cancel_rx, parse_openai_sse_data)
            .await
    }

    async fn stream_anthropic(
        &self,
        cancel_rx: &mut oneshot::Receiver<()>,
    ) -> Result<(String, i64, i64, bool)> {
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
            "max_tokens": 8192,
            "stream": true,
            "messages": messages,
        });
        if let Some(sys) = &self.system_prompt {
            payload["system"] = json!(sys);
        }

        let Some(mut resp) = self
            .send_with_retry(
                || {
                    self.client
                        .post(&url)
                        .header("x-api-key", &self.creds.api_key)
                        .header("anthropic-version", "2023-06-01")
                        .json(&payload)
                },
                cancel_rx,
            )
            .await?
        else {
            return Ok((String::new(), 0, 0, true));
        };

        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_lowercase();

        if content_type.contains("application/json") {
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
            if !text.is_empty() {
                let _ = self.event_tx.send(RuntimeEvent::MessageDelta {
                    role: "assistant".into(),
                    chunk: text.clone(),
                    is_thought: false,
                });
            }
            return Ok((text, in_tok, out_tok, false));
        }

        self.consume_sse_stream(&mut resp, cancel_rx, parse_anthropic_sse_data)
            .await
    }

    async fn consume_sse_stream(
        &self,
        resp: &mut reqwest::Response,
        cancel_rx: &mut oneshot::Receiver<()>,
        parser: fn(&str) -> Option<SseParsedDelta>,
    ) -> Result<(String, i64, i64, bool)> {
        let mut line_buf = String::new();
        let mut full_text = String::new();
        let mut in_tok = 0i64;
        let mut out_tok = 0i64;
        let mut cancelled = false;

        loop {
            let chunk_opt = tokio::select! {
                _ = &mut *cancel_rx => {
                    cancelled = true;
                    break;
                }
                c = resp.chunk() => c?,
            };
            let Some(chunk) = chunk_opt else {
                break;
            };
            line_buf.push_str(&String::from_utf8_lossy(&chunk));

            while let Some(pos) = line_buf.find('\n') {
                let raw_line = line_buf[..pos].trim_end_matches('\r').to_string();
                line_buf.drain(..=pos);
                if let Some(data) = raw_line.strip_prefix("data:") {
                    if let Some(parsed) = parser(data) {
                        if let Some(thought) = parsed.thought {
                            let _ = self.event_tx.send(RuntimeEvent::MessageDelta {
                                role: "assistant".into(),
                                chunk: thought,
                                is_thought: true,
                            });
                        }
                        if let Some(content) = parsed.content {
                            full_text.push_str(&content);
                            let _ = self.event_tx.send(RuntimeEvent::MessageDelta {
                                role: "assistant".into(),
                                chunk: content,
                                is_thought: false,
                            });
                        }
                        if let Some(i) = parsed.input_tokens {
                            in_tok = i;
                        }
                        if let Some(o) = parsed.output_tokens {
                            out_tok = o;
                        }
                    }
                }
            }
        }

        Ok((full_text, in_tok, out_tok, cancelled))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openai_sse_content_reasoning_and_usage() {
        let chunk = r#"{"choices":[{"delta":{"reasoning_content":"step 1","content":"hello"}}],"usage":{"prompt_tokens":12,"completion_tokens":5}}"#;
        let parsed = parse_openai_sse_data(chunk).expect("should parse");
        assert_eq!(parsed.thought.as_deref(), Some("step 1"));
        assert_eq!(parsed.content.as_deref(), Some("hello"));
        assert_eq!(parsed.input_tokens, Some(12));
        assert_eq!(parsed.output_tokens, Some(5));
        assert!(parse_openai_sse_data("[DONE]").is_none());
    }

    #[test]
    fn parses_anthropic_sse_deltas_and_usage() {
        let start = r#"{"type":"message_start","message":{"usage":{"input_tokens":42}}}"#;
        assert_eq!(
            parse_anthropic_sse_data(start).unwrap().input_tokens,
            Some(42)
        );
        let think = r#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hmm"}}"#;
        assert_eq!(
            parse_anthropic_sse_data(think).unwrap().thought.as_deref(),
            Some("hmm")
        );
        let text = r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"world"}}"#;
        assert_eq!(
            parse_anthropic_sse_data(text).unwrap().content.as_deref(),
            Some("world")
        );
        let end = r#"{"type":"message_delta","usage":{"output_tokens":99}}"#;
        assert_eq!(
            parse_anthropic_sse_data(end).unwrap().output_tokens,
            Some(99)
        );
    }
}
