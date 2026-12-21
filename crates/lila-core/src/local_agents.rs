use std::time::Duration;

use chrono::Utc;
use lila_protocol::{LocalAgentModel, LocalAgentStatus, RuntimeKind};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

pub async fn probe_all(agy_bin: &str, codex_bin: &str) -> Vec<LocalAgentStatus> {
    let (agy, codex) = tokio::join!(probe_agy(agy_bin), probe_codex(codex_bin));
    vec![agy, codex]
}

async fn probe_agy(bin: &str) -> LocalAgentStatus {
    let checked_at = Utc::now();
    let version = run_version(bin, &["--version"]).await;
    let Some(ver) = version else {
        return LocalAgentStatus {
            runtime: RuntimeKind::Agy,
            display_name: "Antigravity CLI (agy)".into(),
            binary_path: bin.into(),
            installed: false,
            available: false,
            version: None,
            plan_label: None,
            models: vec![],
            install_hint: "安装 Antigravity CLI 并在终端执行 `agy` 完成 Google 登录".into(),
            error: Some(format!("未找到可执行文件: {bin}")),
            checked_at,
        };
    };

    let models = probe_agy_models(bin).await;
    let available = !models.is_empty();

    LocalAgentStatus {
        runtime: RuntimeKind::Agy,
        display_name: "Antigravity CLI (agy)".into(),
        binary_path: bin.into(),
        installed: true,
        available,
        version: Some(ver),
        plan_label: Some("Antigravity".into()),
        models,
        install_hint: "在终端运行 `agy` 登录 Google 账号后刷新".into(),
        error: if available {
            None
        } else {
            Some("已安装但暂未获取到可用模型，请确认已登录 agy".into())
        },
        checked_at,
    }
}

async fn probe_agy_models(bin: &str) -> Vec<LocalAgentModel> {
    let res = tokio::time::timeout(
        Duration::from_secs(10),
        Command::new(bin).arg("models").output(),
    )
    .await;
    let Ok(Ok(out)) = res else {
        return vec![];
    };
    if !out.status.success() {
        return vec![];
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut models = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("Fetching") {
            continue;
        }
        if let Some((id, display)) = trimmed.split_once('\t') {
            models.push(LocalAgentModel {
                id: id.trim().to_string(),
                display_name: display.trim().to_string(),
                description: None,
                supported_efforts: vec![],
                default_effort: None,
                supports_fast: false,
                fast_service_tier: None,
            });
        }
    }
    models
}

async fn probe_codex(bin: &str) -> LocalAgentStatus {
    let checked_at = Utc::now();
    let version = run_version(bin, &["--version"]).await;
    let Some(ver) = version else {
        return LocalAgentStatus {
            runtime: RuntimeKind::Codex,
            display_name: "Codex CLI (codex)".into(),
            binary_path: bin.into(),
            installed: false,
            available: false,
            version: None,
            plan_label: None,
            models: vec![],
            install_hint: "安装 Codex CLI 并执行 `codex login` 授权 ChatGPT 套餐".into(),
            error: Some(format!("未找到可执行文件: {bin}")),
            checked_at,
        };
    };

    match tokio::time::timeout(Duration::from_secs(10), probe_codex_models_and_plan(bin)).await {
        Ok(Ok((models, plan))) => {
            let available = !models.is_empty();
            LocalAgentStatus {
                runtime: RuntimeKind::Codex,
                display_name: "Codex CLI (codex)".into(),
                binary_path: bin.into(),
                installed: true,
                available,
                version: Some(ver),
                plan_label: plan,
                models,
                install_hint: "在终端运行 `codex login` 登录后刷新".into(),
                error: None,
                checked_at,
            }
        }
        Ok(Err(err)) => LocalAgentStatus {
            runtime: RuntimeKind::Codex,
            display_name: "Codex CLI (codex)".into(),
            binary_path: bin.into(),
            installed: true,
            available: false,
            version: Some(ver),
            plan_label: None,
            models: vec![],
            install_hint: "在终端运行 `codex login` 登录后刷新".into(),
            error: Some(err.to_string()),
            checked_at,
        },
        Err(_) => LocalAgentStatus {
            runtime: RuntimeKind::Codex,
            display_name: "Codex CLI (codex)".into(),
            binary_path: bin.into(),
            installed: true,
            available: false,
            version: Some(ver),
            plan_label: None,
            models: vec![],
            install_hint: "在终端运行 `codex login` 登录后刷新".into(),
            error: Some("探测 Codex 超时".into()),
            checked_at,
        },
    }
}

async fn probe_codex_models_and_plan(bin: &str) -> anyhow::Result<(Vec<LocalAgentModel>, Option<String>)> {
    let mut child = Command::new(bin)
        .args(["app-server", "--stdio"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()?;

    let mut stdin = child.stdin.take().expect("piped stdin");
    let stdout = child.stdout.take().expect("piped stdout");
    let mut reader = BufReader::new(stdout).lines();

    let init = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "clientInfo": { "name": "lila-code", "title": "Lila Code", "version": "0.1.0" },
            "capabilities": { "experimentalApi": true }
        }
    });
    stdin.write_all(format!("{init}\n").as_bytes()).await?;
    stdin.flush().await?;
    while let Some(line) = reader.next_line().await? {
        if let Ok(m) = serde_json::from_str::<Value>(&line) {
            if m.get("id").and_then(Value::as_i64) == Some(1) {
                break;
            }
        }
    }

    let initialized = json!({ "jsonrpc": "2.0", "method": "initialized" });
    let req_models = json!({ "jsonrpc": "2.0", "id": 2, "method": "model/list", "params": {} });
    let req_rl = json!({ "jsonrpc": "2.0", "id": 3, "method": "account/rateLimits/read" });
    stdin
        .write_all(format!("{initialized}\n{req_models}\n{req_rl}\n").as_bytes())
        .await?;
    stdin.flush().await?;

    let mut models = Vec::new();
    let mut plan = None;
    let mut got_models = false;
    let mut got_rl = false;

    while let Some(line) = reader.next_line().await? {
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match msg.get("id").and_then(Value::as_i64) {
            Some(2) => {
                if let Some(arr) = msg.pointer("/result/data").and_then(Value::as_array) {
                    for item in arr {
                        if item.get("hidden").and_then(Value::as_bool) == Some(true) {
                            continue;
                        }
                        if let Some(id) = item.get("id").and_then(Value::as_str) {
                            let display = item
                                .get("displayName")
                                .and_then(Value::as_str)
                                .unwrap_or(id);
                            let description = item
                                .get("description")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(ToString::to_string);
                            let supported_efforts: Vec<String> = item
                                .get("supportedReasoningEfforts")
                                .and_then(Value::as_array)
                                .map(|list| {
                                    list.iter()
                                        .filter_map(|e| {
                                            e.get("reasoningEffort")
                                                .and_then(Value::as_str)
                                                .map(ToString::to_string)
                                        })
                                        .collect()
                                })
                                .unwrap_or_default();
                            let default_effort = item
                                .get("defaultReasoningEffort")
                                .and_then(Value::as_str)
                                .map(ToString::to_string);
                            let fast_tier_from_service = item
                                .get("serviceTiers")
                                .and_then(Value::as_array)
                                .and_then(|tiers| {
                                    tiers.iter().find_map(|t| {
                                        let tid = t.get("id").and_then(Value::as_str)?;
                                        let name = t
                                            .get("name")
                                            .and_then(Value::as_str)
                                            .unwrap_or_default();
                                        if name.eq_ignore_ascii_case("fast")
                                            || tid.eq_ignore_ascii_case("priority")
                                            || tid.eq_ignore_ascii_case("fast")
                                        {
                                            Some(tid.to_string())
                                        } else {
                                            None
                                        }
                                    })
                                });
                            let has_additional_fast = item
                                .get("additionalSpeedTiers")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter().any(|v| {
                                        v.as_str()
                                            .map(|s| s.eq_ignore_ascii_case("fast"))
                                            .unwrap_or(false)
                                    })
                                })
                                .unwrap_or(false);
                            let supports_fast =
                                fast_tier_from_service.is_some() || has_additional_fast;
                            let fast_service_tier = fast_tier_from_service.or_else(|| {
                                if has_additional_fast {
                                    Some("priority".to_string())
                                } else {
                                    None
                                }
                            });
                            models.push(LocalAgentModel {
                                id: id.to_string(),
                                display_name: display.to_string(),
                                description,
                                supported_efforts,
                                default_effort,
                                supports_fast,
                                fast_service_tier,
                            });
                        }
                    }
                }
                got_models = true;
            }
            Some(3) => {
                plan = msg
                    .pointer("/result/rateLimits/planType")
                    .and_then(Value::as_str)
                    .map(ToString::to_string);
                got_rl = true;
            }
            _ => {}
        }
        if got_models && got_rl {
            break;
        }
    }

    let _ = child.kill().await;
    Ok((models, plan))
}

async fn run_version(bin: &str, args: &[&str]) -> Option<String> {
    let out = tokio::time::timeout(
        Duration::from_secs(5),
        Command::new(bin).args(args).output(),
    )
    .await
    .ok()?
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}
