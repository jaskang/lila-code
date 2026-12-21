use std::time::Duration;

use anyhow::Result;
use lila_protocol::{McpToolCallRequest, McpToolCallResponse};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tracing::warn;

pub async fn run_mcp_bridge(
    core_url: String,
    token: String,
    task_id: String,
    worker_id: Option<String>,
) -> Result<()> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .build()?;
    let base = core_url.trim_end_matches('/').to_string();

    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut lines = BufReader::new(stdin).lines();

    while let Some(line) = lines.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };

        let id = msg.get("id").cloned();
        let Some(method) = msg.get("method").and_then(Value::as_str) else {
            continue;
        };
        let params = msg.get("params").cloned().unwrap_or(Value::Null);

        // Notifications have no id and expect no reply
        let Some(req_id) = id.filter(|v| !v.is_null()) else {
            continue;
        };

        let response = match method {
            "initialize" => {
                let proto = params
                    .get("protocolVersion")
                    .and_then(Value::as_str)
                    .unwrap_or("2024-11-05");
                ok_resp(
                    req_id,
                    json!({
                        "protocolVersion": proto,
                        "capabilities": {
                            "tools": { "listChanged": false }
                        },
                        "serverInfo": {
                            "name": "lila-orchestrator",
                            "version": env!("CARGO_PKG_VERSION")
                        }
                    }),
                )
            }
            "ping" => ok_resp(req_id, json!({})),
            "resources/list" => ok_resp(req_id, json!({ "resources": [] })),
            "prompts/list" => ok_resp(req_id, json!({ "prompts": [] })),
            "tools/list" => {
                let url = format!("{base}/v1/mcp/tools");
                match client
                    .get(&url)
                    .bearer_auth(&token)
                    .timeout(Duration::from_secs(30))
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => match resp.json::<Value>().await {
                        Ok(body) => ok_resp(req_id, body),
                        Err(err) => err_resp(req_id, -32603, &format!("decode tools/list: {err}")),
                    },
                    Ok(resp) => err_resp(
                        req_id,
                        -32603,
                        &format!("core tools/list returned HTTP {}", resp.status()),
                    ),
                    Err(err) => {
                        warn!("mcp-bridge tools/list error: {err}");
                        err_resp(req_id, -32603, &format!("core unreachable: {err}"))
                    }
                }
            }
            "tools/call" => {
                let name = params
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_string();
                let arguments = params.get("arguments").cloned().unwrap_or_else(|| json!({}));

                let payload = McpToolCallRequest {
                    task_id: task_id.clone(),
                    caller_worker_id: worker_id.clone(),
                    name: name.clone(),
                    arguments,
                };
                let url = format!("{base}/v1/mcp/tools/call");
                // Long timeout to allow human review gates and delegated subagents to complete
                match client
                    .post(&url)
                    .bearer_auth(&token)
                    .timeout(Duration::from_secs(3600))
                    .json(&payload)
                    .send()
                    .await
                {
                    Ok(resp) if resp.status().is_success() => {
                        match resp.json::<McpToolCallResponse>().await {
                            Ok(tool_res) => {
                                ok_resp(req_id, serde_json::to_value(tool_res).unwrap_or_default())
                            }
                            Err(err) => {
                                err_resp(req_id, -32603, &format!("decode tools/call: {err}"))
                            }
                        }
                    }
                    Ok(resp) => err_resp(
                        req_id,
                        -32603,
                        &format!("core tools/call returned HTTP {}", resp.status()),
                    ),
                    Err(err) => {
                        warn!(tool = %name, "mcp-bridge tools/call error: {err}");
                        err_resp(req_id, -32603, &format!("core unreachable: {err}"))
                    }
                }
            }
            other => err_resp(req_id, -32601, &format!("method not found: {other}")),
        };

        let mut out = serde_json::to_string(&response)?;
        out.push('\n');
        stdout.write_all(out.as_bytes()).await?;
        stdout.flush().await?;
    }

    Ok(())
}

fn ok_resp(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn err_resp(id: Value, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message,
        }
    })
}
