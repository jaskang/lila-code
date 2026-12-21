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

#[derive(Debug, Clone)]
pub(crate) struct AcpOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

struct PendingAcpApproval {
    rpc_id: Value,
    options: Vec<AcpOption>,
}

pub struct AgyAcpSession {
    rpc: Arc<JsonRpcProcess>,
    session_id: String,
    model: Arc<Mutex<String>>,
    event_tx: mpsc::UnboundedSender<RuntimeEvent>,
    pending_approvals: Arc<Mutex<HashMap<String, PendingAcpApproval>>>,
}

impl AgyAcpSession {
    pub async fn launch(
        agy_bin: &str,
        spec: SessionLaunchSpec,
        event_tx: mpsc::UnboundedSender<RuntimeEvent>,
    ) -> Result<Arc<Self>> {
        let mut cmd = Command::new(agy_bin);
        cmd.args(["acp", "--stdio"]);
        if matches!(
            spec.access_level,
            AccessLevel::ReadOnly | AccessLevel::Workspace
        ) {
            cmd.arg("--sandbox");
        }

        let (rpc, mut incoming) = JsonRpcProcess::spawn(cmd)
            .with_context(|| format!("failed to launch `{agy_bin} acp --stdio`"))?;

        let _init = rpc
            .request_with_timeout(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientInfo": { "name": "lila-code", "version": env!("CARGO_PKG_VERSION") },
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false
                    }
                }),
                CONTROL_RPC_TIMEOUT,
            )
            .await
            .context("agy acp initialize handshake failed")?;

        let mcp_servers: Vec<Value> = spec
            .mcp_servers
            .iter()
            .map(|m| {
                let env_arr: Vec<Value> = m
                    .env
                    .iter()
                    .map(|(k, v)| json!({ "name": k, "value": v }))
                    .collect();
                json!({
                    "name": m.name,
                    "command": m.command,
                    "args": m.args,
                    "env": env_arr,
                })
            })
            .collect();

        let mut meta = serde_json::Map::new();
        if let Some(instr) = &spec.developer_instructions {
            meta.insert(
                "antigravity".to_string(),
                json!({ "systemPrompt": { "append": instr } }),
            );
        }

        let session_resp = if let Some(resume_id) = &spec.resume_native_session_id {
            let mut params = json!({
                "sessionId": resume_id,
                "cwd": spec.cwd.to_string_lossy(),
                "mcpServers": mcp_servers,
            });
            if !meta.is_empty() {
                params["_meta"] = Value::Object(meta);
            }
            match rpc
                .request_with_timeout("session/resume", params.clone(), CONTROL_RPC_TIMEOUT)
                .await
            {
                Ok(v) => v,
                Err(_) => rpc
                    .request_with_timeout("session/load", params, CONTROL_RPC_TIMEOUT)
                    .await
                    .context("agy acp session/resume and session/load both failed")?,
            }
        } else {
            let mut params = json!({
                "cwd": spec.cwd.to_string_lossy(),
                "mcpServers": mcp_servers,
            });
            if !meta.is_empty() {
                params["_meta"] = Value::Object(meta);
            }
            rpc.request_with_timeout("session/new", params, CONTROL_RPC_TIMEOUT)
                .await
                .context("agy acp session/new failed")?
        };

        let session_id = session_resp
            .get("sessionId")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or(spec.resume_native_session_id.clone())
            .ok_or_else(|| anyhow!("agy acp response missing sessionId"))?;

        // Best-effort model & mode alignment (warn on failure instead of silently dropping)
        if !spec.model.is_empty() {
            if let Err(err) = rpc
                .request_with_timeout(
                    "session/set_model",
                    json!({ "sessionId": session_id, "modelId": spec.model }),
                    CONTROL_RPC_TIMEOUT,
                )
                .await
            {
                warn!(model = %spec.model, "agy session/set_model warning: {err}");
            }
        }
        let target_mode = match spec.access_level {
            AccessLevel::ReadOnly => Some("plan"),
            AccessLevel::Workspace => spec.mode.as_deref().or(Some("default")),
            AccessLevel::Full => Some("auto"),
        };
        if let Some(mode_id) = target_mode {
            if let Err(err) = rpc
                .request_with_timeout(
                    "session/set_mode",
                    json!({ "sessionId": session_id, "modeId": mode_id }),
                    CONTROL_RPC_TIMEOUT,
                )
                .await
            {
                warn!(mode = %mode_id, "agy session/set_mode warning: {err}");
            }
        }

        let pending_approvals: Arc<Mutex<HashMap<String, PendingAcpApproval>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let rpc_bg = Arc::clone(&rpc);
        let approvals_bg = Arc::clone(&pending_approvals);
        let access_level = spec.access_level;
        let event_tx_bg = event_tx.clone();

        tokio::spawn(async move {
            while let Some(msg) = incoming.recv().await {
                match msg {
                    IncomingMessage::Notification { method, params } => {
                        if method == "session/update" {
                            handle_acp_update(&params, &event_tx_bg);
                        } else {
                            debug!("unhandled agy acp notification: {method}");
                        }
                    }
                    IncomingMessage::ServerRequest { id, method, params } => {
                        if method == "session/request_permission" {
                            let options = extract_acp_options(&params);
                            let labels: Vec<String> =
                                options.iter().map(|o| o.name.clone()).collect();
                            let title = params
                                .pointer("/toolCall/title")
                                .and_then(Value::as_str)
                                .unwrap_or("Antigravity permission request")
                                .to_string();
                            let kind = params
                                .pointer("/toolCall/kind")
                                .and_then(Value::as_str)
                                .unwrap_or("tool");

                            // Enforce read-only guard strictly at adapter boundary
                            if access_level == AccessLevel::ReadOnly
                                && matches!(kind, "edit" | "delete" | "execute" | "move")
                            {
                                let outcome = resolve_acp_outcome(
                                    &options,
                                    &ApprovalDecision::Reject { reason: None },
                                );
                                let _ = rpc_bg.respond(id, outcome).await;
                                continue;
                            }

                            let req_id = Uuid::new_v4().to_string();
                            approvals_bg.lock().await.insert(
                                req_id.clone(),
                                PendingAcpApproval {
                                    rpc_id: id,
                                    options,
                                },
                            );

                            let _ = event_tx_bg.send(RuntimeEvent::ApprovalRequested {
                                request_id: req_id,
                                title,
                                summary: format!("AGY requests `{kind}` tool permission"),
                                options: if labels.is_empty() {
                                    vec!["Approve".into(), "Reject".into()]
                                } else {
                                    labels
                                },
                                metadata: params,
                            });
                        } else {
                            warn!("unsupported agy acp server request: {method}");
                            let _ = rpc_bg
                                .respond_error(id, -32601, &format!("unsupported method {method}"))
                                .await;
                        }
                    }
                    IncomingMessage::Closed { stderr_tail } => {
                        let reason = match stderr_tail {
                            Some(tail) => format!("agy acp process exited ({tail})"),
                            None => "agy acp process exited".into(),
                        };
                        let _ = event_tx_bg.send(RuntimeEvent::Exited { reason });
                        break;
                    }
                }
            }
        });

        Ok(Arc::new(Self {
            rpc,
            session_id,
            model: Arc::new(Mutex::new(spec.model)),
            event_tx,
            pending_approvals,
        }))
    }
}

fn handle_acp_update(params: &Value, tx: &mpsc::UnboundedSender<RuntimeEvent>) {
    let update = params.get("update").unwrap_or(params);
    let kind = update
        .get("sessionUpdate")
        .and_then(Value::as_str)
        .unwrap_or_default();

    match kind {
        "agent_message_chunk" => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                let _ = tx.send(RuntimeEvent::MessageDelta {
                    role: "assistant".into(),
                    chunk: text.to_string(),
                    is_thought: false,
                });
            }
        }
        "agent_thought_chunk" => {
            if let Some(text) = update.pointer("/content/text").and_then(Value::as_str) {
                let _ = tx.send(RuntimeEvent::MessageDelta {
                    role: "assistant".into(),
                    chunk: text.to_string(),
                    is_thought: true,
                });
            }
        }
        "tool_call" | "tool_call_update" => {
            let name = update
                .get("title")
                .or_else(|| update.get("kind"))
                .and_then(Value::as_str)
                .unwrap_or("tool")
                .to_string();
            let status = update
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("running")
                .to_string();
            let _ = tx.send(RuntimeEvent::ToolActivity {
                tool_name: name,
                status,
                detail: update.clone(),
            });
        }
        _ => {}
    }
}

pub(crate) fn extract_acp_options(params: &Value) -> Vec<AcpOption> {
    let mut out = Vec::new();
    if let Some(opts) = params.get("options").and_then(Value::as_array) {
        for opt in opts {
            let Some(id) = opt.get("optionId").and_then(Value::as_str) else {
                continue;
            };
            let kind = opt
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_string();
            let name = opt
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(&kind)
                .to_string();
            out.push(AcpOption {
                option_id: id.to_string(),
                name,
                kind,
            });
        }
    }
    out
}

pub(crate) fn resolve_acp_outcome(options: &[AcpOption], decision: &ApprovalDecision) -> Value {
    match decision {
        ApprovalDecision::Approve { option_id, .. } => {
            let matched = option_id.as_deref().and_then(|chosen| {
                options
                    .iter()
                    .find(|o| o.option_id == chosen || o.name.eq_ignore_ascii_case(chosen))
                    .map(|o| o.option_id.clone())
            });
            let fallback = options
                .iter()
                .find(|o| o.kind.starts_with("allow"))
                .map(|o| o.option_id.clone());
            match matched.or(fallback) {
                Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
                None => json!({ "outcome": { "outcome": "cancelled" } }),
            }
        }
        ApprovalDecision::Reject { .. } => {
            let reject = options
                .iter()
                .find(|o| o.kind.starts_with("reject"))
                .map(|o| o.option_id.clone());
            match reject {
                Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
                None => json!({ "outcome": { "outcome": "cancelled" } }),
            }
        }
    }
}

#[async_trait]
impl RuntimeSession for AgyAcpSession {
    fn native_session_id(&self) -> String {
        self.session_id.clone()
    }

    async fn send_prompt(
        &self,
        prompt: &str,
        _steer: bool,
        overrides: PromptOverrides,
    ) -> Result<()> {
        if let Some(next_model) = overrides.model.filter(|m| !m.trim().is_empty()) {
            let mut cur = self.model.lock().await;
            if *cur != next_model {
                if let Err(err) = self
                    .rpc
                    .request_with_timeout(
                        "session/set_model",
                        json!({ "sessionId": self.session_id, "modelId": next_model }),
                        CONTROL_RPC_TIMEOUT,
                    )
                    .await
                {
                    warn!(model = %next_model, "agy session/set_model override warning: {err}");
                } else {
                    *cur = next_model;
                }
            }
        }
        let active_model = self.model.lock().await.clone();
        let started = Instant::now();
        let resp = self
            .rpc
            .request(
                "session/prompt",
                json!({
                    "sessionId": self.session_id,
                    "prompt": [{ "type": "text", "text": prompt }]
                }),
            )
            .await?;
        debug!("agy acp session/prompt completed: {resp}");

        let in_tok = resp
            .pointer("/usage/inputTokens")
            .or_else(|| resp.pointer("/usage/input_tokens"))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let out_tok = resp
            .pointer("/usage/outputTokens")
            .or_else(|| resp.pointer("/usage/output_tokens"))
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let stop_reason = resp
            .get("stopReason")
            .and_then(Value::as_str)
            .unwrap_or("completed")
            .to_string();

        let _ = self.event_tx.send(RuntimeEvent::UsageRecorded {
            source_label: "agy".to_string(),
            model: active_model,
            input_tokens: in_tok,
            output_tokens: out_tok,
            latency_ms: started.elapsed().as_millis() as i64,
        });
        let _ = self.event_tx.send(RuntimeEvent::TurnCompleted {
            summary: Some(stop_reason),
        });
        Ok(())
    }

    async fn interrupt(&self) -> Result<()> {
        self.rpc
            .notify("session/cancel", json!({ "sessionId": self.session_id }))
            .await
    }

    async fn respond_approval(&self, request_id: &str, decision: ApprovalDecision) -> Result<()> {
        let pending = self
            .pending_approvals
            .lock()
            .await
            .remove(request_id)
            .ok_or_else(|| anyhow!("unknown agy approval request_id: {request_id}"))?;

        let outcome = resolve_acp_outcome(&pending.options, &decision);
        self.rpc.respond(pending.rpc_id, outcome).await
    }

    async fn close(&self) -> Result<()> {
        let _ = self
            .rpc
            .request_with_timeout(
                "session/close",
                json!({ "sessionId": self.session_id }),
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
    fn maps_display_label_to_acp_option_id() {
        let params = json!({
            "options": [
                { "optionId": "allow_once_1", "name": "Allow once", "kind": "allow_once" },
                { "optionId": "allow_always_2", "name": "Always allow", "kind": "allow_always" },
                { "optionId": "reject_once_3", "name": "Reject", "kind": "reject_once" }
            ]
        });
        let opts = extract_acp_options(&params);
        let out = resolve_acp_outcome(
            &opts,
            &ApprovalDecision::Approve {
                option_id: Some("Always allow".into()),
                comment: None,
            },
        );
        assert_eq!(out["outcome"]["optionId"], "allow_always_2");

        // Unknown UI label falls back cleanly to first allow optionId
        let fallback = resolve_acp_outcome(
            &opts,
            &ApprovalDecision::Approve {
                option_id: Some("批准继续".into()),
                comment: None,
            },
        );
        assert_eq!(fallback["outcome"]["optionId"], "allow_once_1");

        let rej = resolve_acp_outcome(&opts, &ApprovalDecision::Reject { reason: None });
        assert_eq!(rej["outcome"]["optionId"], "reject_once_3");
    }
}
