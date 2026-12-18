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

struct PendingCodexApproval {
    rpc_id: Value,
    method: String,
}

pub struct CodexAppServerSession {
    rpc: Arc<JsonRpcProcess>,
    thread_id: String,
    active_turn_id: Arc<Mutex<Option<String>>>,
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
            .request(
                "initialize",
                json!({
                    "clientInfo": {
                        "name": "lila-code",
                        "title": "Lila Code",
                        "version": "0.1.0"
                    },
                    "capabilities": { "experimentalApi": true }
                }),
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
            rpc.request(
                "thread/resume",
                json!({
                    "threadId": resume_id,
                    "cwd": spec.cwd.to_string_lossy(),
                    "model": if spec.model.is_empty() { Value::Null } else { json!(spec.model) },
                    "sandbox": sandbox_mode,
                    "approvalPolicy": approval_policy,
                }),
            )
            .await
            .context("codex thread/resume failed")?
        } else {
            rpc.request(
                "thread/start",
                json!({
                    "cwd": spec.cwd.to_string_lossy(),
                    "model": if spec.model.is_empty() { Value::Null } else { json!(spec.model) },
                    "sandbox": sandbox_mode,
                    "approvalPolicy": approval_policy,
                    "developerInstructions": spec.developer_instructions,
                }),
            )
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
        let pending_approvals: Arc<Mutex<HashMap<String, PendingCodexApproval>>> =
            Arc::new(Mutex::new(HashMap::new()));

        let rpc_bg = Arc::clone(&rpc);
        let turn_bg = Arc::clone(&active_turn_id);
        let approvals_bg = Arc::clone(&pending_approvals);
        let access_level = spec.access_level;

        tokio::spawn(async move {
            while let Some(msg) = incoming.recv().await {
                match msg {
                    IncomingMessage::Notification { method, params } => {
                        handle_codex_notification(&method, &params, &turn_bg, &event_tx).await;
                    }
                    IncomingMessage::ServerRequest { id, method, params } => {
                        if method.contains("Approval") || method.contains("requestApproval") {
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
                    IncomingMessage::Closed => {
                        let _ = event_tx.send(RuntimeEvent::Exited {
                            reason: "codex app-server process exited".into(),
                        });
                        break;
                    }
                }
            }
        });

        Ok(Arc::new(Self {
            rpc,
            thread_id,
            active_turn_id,
            pending_approvals,
        }))
    }
}

async fn handle_codex_notification(
    method: &str,
    params: &Value,
    active_turn_id: &Arc<Mutex<Option<String>>>,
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
        }
        "turn/completed" => {
            *active_turn_id.lock().await = None;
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

    async fn send_prompt(&self, prompt: &str, steer: bool) -> Result<()> {
        let input = json!([{ "type": "text", "text": prompt }]);
        if steer {
            if let Some(turn_id) = self.active_turn_id.lock().await.clone() {
                let _ = self
                    .rpc
                    .request(
                        "turn/steer",
                        json!({
                            "threadId": self.thread_id,
                            "expectedTurnId": turn_id,
                            "input": input,
                        }),
                    )
                    .await?;
                return Ok(());
            }
        }

        let resp = self
            .rpc
            .request(
                "turn/start",
                json!({
                    "threadId": self.thread_id,
                    "input": input,
                }),
            )
            .await?;

        if let Some(tid) = resp
            .pointer("/turn/id")
            .or_else(|| resp.get("turnId"))
            .and_then(Value::as_str)
        {
            *self.active_turn_id.lock().await = Some(tid.to_string());
        }
        Ok(())
    }

    async fn interrupt(&self) -> Result<()> {
        let turn_id = self.active_turn_id.lock().await.clone();
        self.rpc
            .request(
                "turn/interrupt",
                json!({ "threadId": self.thread_id, "turnId": turn_id }),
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
            .request("thread/unsubscribe", json!({ "threadId": self.thread_id }))
            .await;
        self.rpc.terminate().await;
        Ok(())
    }
}
