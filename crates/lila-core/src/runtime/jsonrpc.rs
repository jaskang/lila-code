use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{Mutex, mpsc, oneshot};
use tracing::{debug, warn};

#[derive(Debug, Clone)]
pub enum IncomingMessage {
    Notification {
        method: String,
        params: Value,
    },
    ServerRequest {
        id: Value,
        method: String,
        params: Value,
    },
    Closed,
}

pub struct JsonRpcProcess {
    stdin: Arc<Mutex<ChildStdin>>,
    next_id: AtomicI64,
    pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value>>>>>,
    child: Arc<Mutex<Child>>,
}

impl JsonRpcProcess {
    pub fn spawn(
        mut cmd: Command,
    ) -> Result<(Arc<Self>, mpsc::UnboundedReceiver<IncomingMessage>)> {
        cmd.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);

        let mut child = cmd.spawn().context("failed to spawn JSON-RPC child process")?;
        let stdin = child.stdin.take().ok_or_else(|| anyhow!("missing child stdin"))?;
        let stdout = child.stdout.take().ok_or_else(|| anyhow!("missing child stdout"))?;
        let stderr = child.stderr.take();

        if let Some(stderr) = stderr {
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    debug!(target: "lila_runtime_stderr", "{line}");
                }
            });
        }

        let pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (tx, rx) = mpsc::unbounded_channel();

        let pending_reader = Arc::clone(&pending);
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                    debug!("non-json stdout line from runtime: {trimmed}");
                    continue;
                };

                let has_method = msg.get("method").and_then(Value::as_str).is_some();
                let has_id = msg.get("id").is_some() && !msg["id"].is_null();

                if has_method && has_id {
                    let method = msg["method"].as_str().unwrap_or_default().to_string();
                    let id = msg["id"].clone();
                    let params = msg.get("params").cloned().unwrap_or(Value::Null);
                    let _ = tx.send(IncomingMessage::ServerRequest { id, method, params });
                } else if has_method {
                    let method = msg["method"].as_str().unwrap_or_default().to_string();
                    let params = msg.get("params").cloned().unwrap_or(Value::Null);
                    let _ = tx.send(IncomingMessage::Notification { method, params });
                } else if has_id {
                    if let Some(id_num) = msg["id"].as_i64() {
                        let waiter = pending_reader.lock().await.remove(&id_num);
                        if let Some(sender) = waiter {
                            if let Some(err) = msg.get("error") {
                                let _ = sender.send(Err(anyhow!("JSON-RPC error: {err}")));
                            } else {
                                let _ = sender
                                    .send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                            }
                        }
                    }
                }
            }

            // Fail any inflight requests on EOF
            let mut guard = pending_reader.lock().await;
            for (_, waiter) in guard.drain() {
                let _ = waiter.send(Err(anyhow!("runtime process closed stdout")));
            }
            let _ = tx.send(IncomingMessage::Closed);
        });

        let proc = Arc::new(Self {
            stdin: Arc::new(Mutex::new(stdin)),
            next_id: AtomicI64::new(1),
            pending,
            child: Arc::new(Mutex::new(child)),
        });
        Ok((proc, rx))
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);

        let payload = if params.is_null() {
            json!({ "jsonrpc": "2.0", "id": id, "method": method })
        } else {
            json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
        };

        if let Err(err) = self.write_line(&payload).await {
            self.pending.lock().await.remove(&id);
            return Err(err);
        }

        rx.await
            .map_err(|_| anyhow!("JSON-RPC request {method} cancelled"))?
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<()> {
        let payload = if params.is_null() {
            json!({ "jsonrpc": "2.0", "method": method })
        } else {
            json!({ "jsonrpc": "2.0", "method": method, "params": params })
        };
        self.write_line(&payload).await
    }

    pub async fn respond(&self, id: Value, result: Value) -> Result<()> {
        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        });
        self.write_line(&payload).await
    }

    pub async fn respond_error(&self, id: Value, code: i64, message: &str) -> Result<()> {
        let payload = json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": message },
        });
        self.write_line(&payload).await
    }

    pub async fn terminate(&self) {
        let mut child = self.child.lock().await;
        if let Err(err) = child.kill().await {
            warn!("failed to kill runtime child process: {err}");
        }
    }

    async fn write_line(&self, payload: &Value) -> Result<()> {
        let mut line = serde_json::to_string(payload)?;
        line.push('\n');
        let mut stdin = self.stdin.lock().await;
        stdin.write_all(line.as_bytes()).await?;
        stdin.flush().await?;
        Ok(())
    }
}
