use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{Mutex, mpsc, oneshot};
use tracing::{debug, warn};

const STDERR_RING_LIMIT: usize = 25;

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
    Closed {
        stderr_tail: Option<String>,
    },
}

pub struct JsonRpcProcess {
    stdin: Arc<Mutex<ChildStdin>>,
    next_id: AtomicI64,
    pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value>>>>>,
    child: Arc<Mutex<Child>>,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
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

        let stderr_tail: Arc<Mutex<VecDeque<String>>> =
            Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_LIMIT)));

        if let Some(stderr) = stderr {
            let tail_buf = Arc::clone(&stderr_tail);
            tokio::spawn(async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let trimmed = line.trim();
                    if !trimmed.is_empty() {
                        debug!(target: "lila_runtime_stderr", "{trimmed}");
                        let mut buf = tail_buf.lock().await;
                        if buf.len() >= STDERR_RING_LIMIT {
                            buf.pop_front();
                        }
                        buf.push_back(trimmed.to_string());
                    }
                }
            });
        }

        let pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Result<Value>>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let (tx, rx) = mpsc::unbounded_channel();

        let pending_reader = Arc::clone(&pending);
        let stderr_reader = Arc::clone(&stderr_tail);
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

            // Brief pause so stderr reader drains final crash output
            tokio::time::sleep(Duration::from_millis(25)).await;
            let tail = {
                let buf = stderr_reader.lock().await;
                if buf.is_empty() {
                    None
                } else {
                    Some(buf.iter().cloned().collect::<Vec<_>>().join(" | "))
                }
            };

            let err_msg = match &tail {
                Some(s) => format!("runtime process closed stdout (stderr: {s})"),
                None => "runtime process closed stdout".to_string(),
            };

            // Fail any inflight requests on EOF
            let mut guard = pending_reader.lock().await;
            for (_, waiter) in guard.drain() {
                let _ = waiter.send(Err(anyhow!("{err_msg}")));
            }
            let _ = tx.send(IncomingMessage::Closed { stderr_tail: tail });
        });

        let proc = Arc::new(Self {
            stdin: Arc::new(Mutex::new(stdin)),
            next_id: AtomicI64::new(1),
            pending,
            child: Arc::new(Mutex::new(child)),
            stderr_tail,
        });
        Ok((proc, rx))
    }

    pub async fn recent_stderr(&self) -> Option<String> {
        let buf = self.stderr_tail.lock().await;
        if buf.is_empty() {
            None
        } else {
            Some(buf.iter().cloned().collect::<Vec<_>>().join(" | "))
        }
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value> {
        self.request_inner(method, params, None).await
    }

    pub async fn request_with_timeout(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value> {
        self.request_inner(method, params, Some(timeout)).await
    }

    async fn request_inner(
        &self,
        method: &str,
        params: Value,
        timeout: Option<Duration>,
    ) -> Result<Value> {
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

        match timeout {
            Some(dur) => match tokio::time::timeout(dur, rx).await {
                Ok(res) => res.map_err(|_| anyhow!("JSON-RPC request {method} cancelled"))?,
                Err(_) => {
                    self.pending.lock().await.remove(&id);
                    let tail = self.recent_stderr().await;
                    match tail {
                        Some(s) => Err(anyhow!(
                            "JSON-RPC request `{method}` timed out after {}s (stderr: {s})",
                            dur.as_secs()
                        )),
                        None => Err(anyhow!(
                            "JSON-RPC request `{method}` timed out after {}s",
                            dur.as_secs()
                        )),
                    }
                }
            },
            None => rx
                .await
                .map_err(|_| anyhow!("JSON-RPC request {method} cancelled"))?,
        }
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
