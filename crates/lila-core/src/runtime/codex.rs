use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, anyhow};
use async_trait::async_trait;
use lila_protocol::AccessLevel;
use serde_json::{Value, json};
use tokio::process::Command;
use tokio::sync::{Mutex, mpsc};
use tracing::{debug, warn};
use uuid::Uuid;

use crate::runtime::jsonrpc::{IncomingMessage, JsonRpcProcess};
use crate::runtime::{
    ApprovalDecision, PromptOverrides, RuntimeEvent, RuntimeSession, SessionLaunchSpec,
};

const CONTROL_RPC_TIMEOUT: Duration = Duration::from_secs(45);

struct PendingCodexApproval {
    rpc_id: Value,
    method: String,
    question_ids: Vec<String>,
}

#[derive(Default)]
struct CodexTurnMetrics {
    started_at: Option<Instant>,
    input_tokens: i64,
    output_tokens: i64,
}

pub struct CodexAppServerSession {
    rpc: Arc<JsonRpcProcess>,
    thread_id: String,
    effort: Option<String>,
    service_tier: Option<String>,
    active_turn_id: Arc<Mutex<Option<String>>>,
    metrics: Arc<Mutex<CodexTurnMetrics>>,
    pending_approvals: Arc<Mutex<HashMap<String, PendingCodexApproval>>>,
}

impl CodexAppServerSession {
    pub async fn launch(
        codex_bin: &str,
        spec: SessionLaunchSpec,
        event_tx: mpsc::UnboundedSender<RuntimeEvent>,
    ) -> Result<Arc<Self>> {
        let mut cmd = Command::new(codex_bin);
        cmd.args(["app-server", "--stdio"]);

        // Inject ephemeral per-session MCP servers without modifying ~/.codex/config.toml
        for mcp in &spec.mcp_servers {
            let cmd_toml = serde_json::to_string(&mcp.command)?;
            cmd.arg("-c")
                .arg(format!("mcp_servers.{}.command={cmd_toml}", mcp.name));
            if !mcp.args.is_empty() {
                let args_toml = serde_json::to_string(&mcp.args)?;
                cmd.arg("-c")
                    .arg(format!("mcp_servers.{}.args={args_toml}", mcp.name));
            }
            for (k, v) in &mcp.env {
                let v_toml = serde_json::to_string(v)?;
                cmd.arg("-c")
                    .arg(format!("mcp_servers.{}.env.{k}={v_toml}", mcp.name));
            }
        }

        let (rpc, mut incoming) = JsonRpcProcess::spawn(cmd)
            .with_context(|| format!("failed to launch `{codex_bin} app-server --stdio`"))?;

        let _init = rpc
            .request_with_timeout(
                "initialize",
                json!({
                    "clientInfo": {
                        "name": "lila-code",
                        "title": "Lila Code",
                        "version": env!("CARGO_PKG_VERSION")
                    },
                    "capabilities": { "experimentalApi": true }
                }),
                CONTROL_RPC_TIMEOUT,
            )
            .await
            .context("codex app-server initialize failed")?;

        rpc.notify("initialized", Value::Null).await?;

        let (sandbox_mode, approval_policy) = match spec.access_level {
            AccessLevel::ReadOnly => ("read-only", "untrusted"),
            AccessLevel::Workspace => ("workspace-write", "on-request"),
            AccessLevel::Full => ("danger-full-access", "never"),
        };

        let thread_resp = if let Some(resume_id) = &spec.resume_native_session_id {
            let mut params = json!({
                "threadId": resume_id,
                "cwd": spec.cwd.to_string_lossy(),
                "model": if spec.model.is_empty() { Value::Null } else { json!(spec.model) },
                "sandbox": sandbox_mode,
                "approvalPolicy": approval_policy,
            });
            if let Some(ref tier) = spec.service_tier {
                if !tier.trim().is_empty() && tier != "default" {
                    params["serviceTier"] = json!(tier);
                }
            }
            rpc.request_with_timeout("thread/resume", params, CONTROL_RPC_TIMEOUT)
                .await
                .context("codex thread/resume failed")?
        } else {
            let mut params = json!({
                "cwd": spec.cwd.to_string_lossy(),
                "model": if spec.model.is_empty() { Value::Null } else { json!(spec.model) },
                "sandbox": sandbox_mode,
                "approvalPolicy": approval_policy,
                "developerInstructions": spec.developer_instructions,
            });
            if let Some(ref tier) = spec.service_tier {
                if !tier.trim().is_empty() && tier != "default" {
                    params["serviceTier"] = json!(tier);
                }
            }
            rpc.request_with_timeout("thread/start", params, CONTROL_RPC_TIMEOUT)
                .await
                .context("codex thread/start failed")?
        };

        let thread_id = thread_resp
            .pointer("/thread/id")
            .or_else(|| thread_resp.get("threadId"))
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or(spec.resume_native_session_id.clone())
            .ok_or_else(|| anyhow!("codex response missing thread.id: {thread_resp}"))?;

        let active_turn_id: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
        let metrics: Arc<Mutex<CodexTurnMetrics>> = Arc::new(Mutex::new(CodexTurnMetrics::default()));
        let pending_approvals: Arc<Mutex<HashMap<String, PendingCodexApproval>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let rpc_bg = Arc::clone(&rpc);
        let turn_bg = Arc::clone(&active_turn_id);
        let metrics_bg = Arc::clone(&metrics);
        let approvals_bg = Arc::clone(&pending_approvals);
        let access_level = spec.access_level;
        let model_bg = spec.model.clone();

        tokio::spawn(async move {
            while let Some(msg) = incoming.recv().await {
                match msg {
                    IncomingMessage::Notification { method, params } => {
                        handle_codex_notification(
                            &method,
                            &params,
                            &model_bg,
                            &turn_bg,
                            &metrics_bg,
                            &event_tx,
                        )
                        .await;
                    }
                    IncomingMessage::ServerRequest { id, method, params } => {
                        if method == "item/tool/requestUserInput" {
                            let (title, summary, options, question_ids) =
                                extract_user_input_prompt(&params);
                            let req_id = Uuid::new_v4().to_string();
                            approvals_bg.lock().await.insert(
                                req_id.clone(),
                                PendingCodexApproval {
                                    rpc_id: id,
                                    method: method.clone(),
                                    question_ids,
                                },
                            );
                            let _ = event_tx.send(RuntimeEvent::ApprovalRequested {
                                request_id: req_id,
                                title,
                                summary,
                                options,
                                metadata: json!({ "method": method, "params": params }),
                            });
                        } else if method.contains("Approval") || method.contains("requestApproval") {
                            if access_level == AccessLevel::ReadOnly {
                                let _ = rpc_bg
                                    .respond(id, json!({ "decision": "decline" }))
                                    .await;
                                continue;
                            }
                            let req_id = Uuid::new_v4().to_string();
                            let title = match method.as_str() {
                                "item/commandExecution/requestApproval" | "execCommandApproval" => {
                                    "Codex command approval".to_string()
                                }
                                "item/fileChange/requestApproval" | "applyPatchApproval" => {
                                    "Codex file change approval".to_string()
                                }
                                _ => format!("Codex approval: {method}"),
                            };
                            let summary = params
                                .get("reason")
                                .or_else(|| params.get("command"))
                                .and_then(Value::as_str)
                                .unwrap_or("Codex requests permission to continue")
                                .to_string();

                            approvals_bg.lock().await.insert(
                                req_id.clone(),
                                PendingCodexApproval {
                                    rpc_id: id,
                                    method: method.clone(),
                                    question_ids: vec![],
                                },
                            );

                            let _ = event_tx.send(RuntimeEvent::ApprovalRequested {
                                request_id: req_id,
                                title,
                                summary,
                                options: vec!["Approve".into(), "Decline".into()],
                                metadata: json!({ "method": method, "params": params }),
                            });
                        } else {
                            warn!("unhandled codex server request: {method}");
                            let _ = rpc_bg
                                .respond_error(id, -32601, &format!("unsupported request {method}"))
                                .await;
                        }
                    }
                    IncomingMessage::Closed { stderr_tail } => {
                        let reason = match stderr_tail {
                            Some(tail) => format!("codex app-server process exited ({tail})"),
                            None => "codex app-server process exited".into(),
                        };
                        let _ = event_tx.send(RuntimeEvent::Exited { reason });
                        break;
                    }
                }
            }
        });

        Ok(Arc::new(Self {
            rpc,
            thread_id,
            effort: spec.effort,
            service_tier: spec.service_tier,
            active_turn_id,
            metrics,
            pending_approvals,
        }))
    }
}

pub(crate) fn extract_user_input_prompt(
    params: &Value,
) -> (String, String, Vec<String>, Vec<String>) {
    let mut question_ids = Vec::new();
    let mut parts = Vec::new();
    let mut options = Vec::new();
    if let Some(questions) = params.get("questions").and_then(Value::as_array) {
        for q in questions {
            let qid = q
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("q1")
                .to_string();
            question_ids.push(qid);
            if let Some(text) = q.get("question").and_then(Value::as_str) {
                parts.push(text.to_string());
            }
            if options.is_empty() {
                if let Some(opts) = q.get("options").and_then(Value::as_array) {
                    for o in opts {
                        if let Some(label) = o.get("label").and_then(Value::as_str) {
                            options.push(label.to_string());
                        }
                    }
                }
            }
        }
    }
    if options.is_empty() {
        options = vec!["确认继续".into(), "取消".into()];
    }
    let summary = if parts.is_empty() {
        "Codex 需要你的输入以继续执行".to_string()
    } else {
        parts.join("\n")
    };
    (
        "Codex 请求确认".to_string(),
        summary,
        options,
        question_ids,
    )
}

async fn handle_codex_notification(
    method: &str,
    params: &Value,
    model: &str,
    active_turn_id: &Arc<Mutex<Option<String>>>,
    metrics: &Arc<Mutex<CodexTurnMetrics>>,
    tx: &mpsc::UnboundedSender<RuntimeEvent>,
) {
    match method {
        "turn/started" => {
            let tid = params
                .pointer("/turn/id")
                .or_else(|| params.get("turnId"))
                .and_then(Value::as_str)
                .map(ToString::to_string);
            *active_turn_id.lock().await = tid;
            let mut m = metrics.lock().await;
            m.started_at = Some(Instant::now());
            m.input_tokens = 0;
            m.output_tokens = 0;
        }
        "thread/tokenUsage/updated" => {
            let mut m = metrics.lock().await;
            if let Some(inp) = params
                .pointer("/tokenUsage/last/inputTokens")
                .or_else(|| params.pointer("/tokenUsage/inputTokens"))
                .and_then(Value::as_i64)
            {
                m.input_tokens = inp;
            }
            if let Some(out) = params
                .pointer("/tokenUsage/last/outputTokens")
                .or_else(|| params.pointer("/tokenUsage/outputTokens"))
                .and_then(Value::as_i64)
            {
                m.output_tokens = out;
            }
        }
        "turn/completed" => {
            *active_turn_id.lock().await = None;
            let (in_tok, out_tok, latency_ms) = {
                let mut m = metrics.lock().await;
                let lat = m
                    .started_at
                    .take()
                    .map(|s| s.elapsed().as_millis() as i64)
                    .unwrap_or(0);
                (m.input_tokens, m.output_tokens, lat)
            };
            let _ = tx.send(RuntimeEvent::UsageRecorded {
                source_label: "codex".into(),
                model: model.to_string(),
                input_tokens: in_tok,
                output_tokens: out_tok,
                latency_ms,
            });
            let status = params
                .pointer("/turn/status")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let _ = tx.send(RuntimeEvent::TurnCompleted { summary: status });
        }
        "item/agentMessage/delta" => {
            if let Some(delta) = params.get("delta").and_then(Value::as_str) {
                let _ = tx.send(RuntimeEvent::MessageDelta {
                    role: "assistant".into(),
                    chunk: delta.to_string(),
                    is_thought: false,
                });
            }
        }
        "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
            if let Some(delta) = params.get("delta").and_then(Value::as_str) {
                let _ = tx.send(RuntimeEvent::MessageDelta {
                    role: "assistant".into(),
                    chunk: delta.to_string(),
                    is_thought: true,
                });
            }
        }
        "item/started" | "item/completed" => {
            let item_type = params
                .pointer("/item/type")
                .and_then(Value::as_str)
                .unwrap_or("item")
                .to_string();
            if item_type != "agentMessage" && item_type != "userMessage" && item_type != "reasoning"
            {
                let status = if method == "item/started" {
                    "running"
                } else {
                    "completed"
                };
                let _ = tx.send(RuntimeEvent::ToolActivity {
                    tool_name: item_type,
                    status: status.into(),
                    detail: params.clone(),
                });
            }
        }
        _ => {
            debug!("codex notification: {method}");
        }
    }
}

#[async_trait]
impl RuntimeSession for CodexAppServerSession {
    fn native_session_id(&self) -> String {
        self.thread_id.clone()
    }

    async fn send_prompt(
        &self,
        prompt: &str,
        steer: bool,
        overrides: PromptOverrides,
    ) -> Result<()> {
        let input = json!([{ "type": "text", "text": prompt }]);
        if steer {
            if let Some(turn_id) = self.active_turn_id.lock().await.clone() {
                let _ = self
                    .rpc
                    .request_with_timeout(
                        "turn/steer",
                        json!({
                            "threadId": self.thread_id,
                            "expectedTurnId": turn_id,
                            "input": input,
                        }),
                        CONTROL_RPC_TIMEOUT,
                    )
                    .await?;
                return Ok(());
            }
        }

        let mut payload = json!({
            "threadId": self.thread_id,
            "input": input,
        });
        let effective_effort = overrides.effort.as_deref().or(self.effort.as_deref());
        if let Some(effort) = effective_effort {
            if !effort.trim().is_empty() {
                payload["effort"] = json!(effort);
            }
        }
        let effective_tier = overrides
            .service_tier
            .as_deref()
            .or(self.service_tier.as_deref());
        if let Some(tier) = effective_tier {
            if !tier.trim().is_empty() {
                payload["serviceTierForTurn"] = json!(tier);
            }
        }

        let resp = self
            .rpc
            .request_with_timeout("turn/start", payload, CONTROL_RPC_TIMEOUT)
            .await?;

        if let Some(tid) = resp
            .pointer("/turn/id")
            .or_else(|| resp.get("turnId"))
            .and_then(Value::as_str)
        {
            *self.active_turn_id.lock().await = Some(tid.to_string());
        }
        self.metrics.lock().await.started_at = Some(Instant::now());
        Ok(())
    }

    async fn interrupt(&self) -> Result<()> {
        let turn_id = self.active_turn_id.lock().await.clone();
        self.rpc
            .request_with_timeout(
                "turn/interrupt",
                json!({ "threadId": self.thread_id, "turnId": turn_id }),
                Duration::from_secs(10),
            )
            .await?;
        Ok(())
    }

    async fn respond_approval(&self, request_id: &str, decision: ApprovalDecision) -> Result<()> {
        let pending = self
            .pending_approvals
            .lock()
            .await
            .remove(request_id)
            .ok_or_else(|| anyhow!("unknown codex approval request_id: {request_id}"))?;

        if pending.method == "item/tool/requestUserInput" {
            let answer_text = match decision {
                ApprovalDecision::Approve { option_id, comment } => match (option_id, comment) {
                    (Some(o), Some(c)) if !c.trim().is_empty() => format!("{o}: {c}"),
                    (Some(o), _) => o,
                    (None, Some(c)) => c,
                    (None, None) => "Approved".to_string(),
                },
                ApprovalDecision::Reject { reason } => {
                    reason.unwrap_or_else(|| "Declined".to_string())
                }
            };
            let mut answers = serde_json::Map::new();
            for qid in pending.question_ids {
                answers.insert(qid, json!({ "answers": [answer_text] }));
            }
            return self
                .rpc
                .respond(pending.rpc_id, json!({ "answers": answers }))
                .await;
        }

        let decision_str = match decision {
            ApprovalDecision::Approve { .. } => "accept",
            ApprovalDecision::Reject { .. } => "decline",
        };
        let payload = if pending.method == "execCommandApproval"
            || pending.method == "applyPatchApproval"
        {
            json!({ "decision": if decision_str == "accept" { "approved" } else { "denied" } })
        } else {
            json!({ "decision": decision_str })
        };

        self.rpc.respond(pending.rpc_id, payload).await
    }

    async fn close(&self) -> Result<()> {
        let _ = self
            .rpc
            .request_with_timeout(
                "thread/unsubscribe",
                json!({ "threadId": self.thread_id }),
                Duration::from_secs(5),
            )
            .await;
        self.rpc.terminate().await;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_codex_user_input_questions_and_options() {
        let params = json!({
            "questions": [
                {
                    "id": "deploy_env",
                    "question": "Which target environment should be used?",
                    "options": [
                        { "label": "Staging" },
                        { "label": "Production" }
                    ]
                }
            ]
        });
        let (title, summary, opts, qids) = extract_user_input_prompt(&params);
        assert!(!title.is_empty());
        assert!(summary.contains("Which target environment"));
        assert_eq!(opts, vec!["Staging", "Production"]);
        assert_eq!(qids, vec!["deploy_env"]);
    }
}
