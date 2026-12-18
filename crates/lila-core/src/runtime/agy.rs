use std::collections::HashMap;
use std::sync::Arc;

use anyhow::{Context, Result, anyhow};
use async_trait::async_trait;
use lila_protocol::AccessLevel;
use serde_json::{Value, json};
use tokio::process::Command;
use tokio::sync::{Mutex, mpsc};
use tracing::{debug, warn};
use uuid::Uuid;

use crate::runtime::jsonrpc::{IncomingMessage, JsonRpcProcess};
use crate::runtime::{ApprovalDecision, RuntimeEvent, RuntimeSession, SessionLaunchSpec};

struct PendingAcpApproval {
    rpc_id: Value,
    allow_option_id: Option<String>,
    reject_option_id: Option<String>,
}

pub struct AgyAcpSession {
    rpc: Arc<JsonRpcProcess>,
    session_id: String,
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
        if matches!(spec.access_level, AccessLevel::ReadOnly | AccessLevel::Workspace) {
            cmd.arg("--sandbox");
        }

        let (rpc, mut incoming) = JsonRpcProcess::spawn(cmd)
            .with_context(|| format!("failed to launch `{agy_bin} acp --stdio`"))?;

        let _init = rpc
            .request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientInfo": { "name": "lila-code", "version": "0.1.0" },
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false
                    }
                }),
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
            match rpc.request("session/resume", params.clone()).await {
                Ok(v) => v,
                Err(_) => rpc.request("session/load", params).await?,
            }
        } else {
            let mut params = json!({
                "cwd": spec.cwd.to_string_lossy(),
                "mcpServers": mcp_servers,
            });
            if !meta.is_empty() {
                params["_meta"] = Value::Object(meta);
            }
            rpc.request("session/new", params)
                .await
                .context("agy acp session/new failed")?
        };

        let session_id = session_resp
            .get("sessionId")
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or(spec.resume_native_session_id.clone())
            .ok_or_else(|| anyhow!("agy acp response missing sessionId"))?;

        // Best-effort model & mode alignment
        if !spec.model.is_empty() {
            let _ = rpc
                .request(
                    "session/set_model",
                    json!({ "sessionId": session_id, "modelId": spec.model }),
                )
                .await;
        }
        let target_mode = match spec.access_level {
            AccessLevel::ReadOnly => Some("plan"),
            AccessLevel::Workspace => spec.mode.as_deref().or(Some("default")),
            AccessLevel::Full => Some("auto"),
        };
        if let Some(mode_id) = target_mode {
            let _ = rpc
                .request(
                    "session/set_mode",
                    json!({ "sessionId": session_id, "modeId": mode_id }),
                )
                .await;
        }

        let pending_approvals: Arc<Mutex<HashMap<String, PendingAcpApproval>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let rpc_bg = Arc::clone(&rpc);
        let approvals_bg = Arc::clone(&pending_approvals);
        let access_level = spec.access_level;

        tokio::spawn(async move {
            while let Some(msg) = incoming.recv().await {
                match msg {
                    IncomingMessage::Notification { method, params } => {
                        if method == "session/update" {
                            handle_acp_update(&params, &event_tx);
                        } else {
                            debug!("unhandled agy acp notification: {method}");
                        }
                    }
                    IncomingMessage::ServerRequest { id, method, params } => {
                        if method == "session/request_permission" {
                            let (allow_opt, reject_opt, labels) = extract_acp_options(&params);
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
                                let outcome = reject_opt
                                    .map(|oid| json!({ "outcome": { "outcome": "selected", "optionId": oid } }))
                                    .unwrap_or_else(|| json!({ "outcome": { "outcome": "cancelled" } }));
                                let _ = rpc_bg.respond(id, outcome).await;
                                continue;
                            }

                            let req_id = Uuid::new_v4().to_string();
                            approvals_bg.lock().await.insert(
                                req_id.clone(),
                                PendingAcpApproval {
                                    rpc_id: id,
                                    allow_option_id: allow_opt,
                                    reject_option_id: reject_opt,
                                },
                            );

                            let _ = event_tx.send(RuntimeEvent::ApprovalRequested {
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
                    IncomingMessage::Closed => {
                        let _ = event_tx.send(RuntimeEvent::Exited {
                            reason: "agy acp process exited".into(),
                        });
                        break;
                    }
                }
            }
        });

        Ok(Arc::new(Self {
            rpc,
            session_id,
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

fn extract_acp_options(params: &Value) -> (Option<String>, Option<String>, Vec<String>) {
    let mut allow = None;
    let mut reject = None;
    let mut labels = Vec::new();
    if let Some(opts) = params.get("options").and_then(Value::as_array) {
        for opt in opts {
            let id = opt.get("optionId").and_then(Value::as_str).map(ToString::to_string);
            let kind = opt.get("kind").and_then(Value::as_str).unwrap_or_default();
            let name = opt
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(kind)
                .to_string();
            labels.push(name);
            if allow.is_none() && kind.starts_with("allow") {
                allow = id.clone();
            }
            if reject.is_none() && kind.starts_with("reject") {
                reject = id;
            }
        }
    }
    (allow, reject, labels)
}

#[async_trait]
impl RuntimeSession for AgyAcpSession {
    fn native_session_id(&self) -> String {
        self.session_id.clone()
    }

    async fn send_prompt(&self, prompt: &str, _steer: bool) -> Result<()> {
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

        let outcome = match decision {
            ApprovalDecision::Approve { option_id } => {
                let oid = option_id.or(pending.allow_option_id);
                match oid {
                    Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
                    None => json!({ "outcome": { "outcome": "cancelled" } }),
                }
            }
            ApprovalDecision::Reject { .. } => match pending.reject_option_id {
                Some(id) => json!({ "outcome": { "outcome": "selected", "optionId": id } }),
                None => json!({ "outcome": { "outcome": "cancelled" } }),
            },
        };

        self.rpc.respond(pending.rpc_id, outcome).await
    }

    async fn close(&self) -> Result<()> {
        let _ = self
            .rpc
            .request("session/close", json!({ "sessionId": self.session_id }))
            .await;
        self.rpc.terminate().await;
        Ok(())
    }
}
