use std::time::Duration;

use chrono::{DateTime, TimeZone, Utc};
use lila_protocol::{QuotaBucket, QuotaGroup, QuotaSnapshot, RuntimeKind, RuntimeQuota};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;

#[derive(Clone)]
pub struct QuotaCollector {
    agy_bin: String,
    codex_bin: String,
}

impl QuotaCollector {
    pub fn new(agy_bin: String, codex_bin: String) -> Self {
        Self { agy_bin, codex_bin }
    }

    pub async fn collect(&self) -> QuotaSnapshot {
        let (agy, codex) = tokio::join!(self.collect_agy(), self.collect_codex());
        QuotaSnapshot {
            agy,
            codex,
            updated_at: Utc::now(),
        }
    }

    pub async fn collect_agy(&self) -> RuntimeQuota {
        let fetched_at = Utc::now();
        let res = tokio::time::timeout(
            Duration::from_secs(12),
            Command::new(&self.agy_bin)
                .args(["usage", "--json"])
                .output(),
        )
        .await;

        match res {
            Ok(Ok(out)) if out.status.success() => {
                let raw = String::from_utf8_lossy(&out.stdout);
                match parse_agy_usage_json(&raw, fetched_at) {
                    Ok(quota) => quota,
                    Err(err) => unavailable(RuntimeKind::Agy, err.to_string(), fetched_at),
                }
            }
            Ok(Ok(out)) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                unavailable(
                    RuntimeKind::Agy,
                    if stderr.is_empty() {
                        format!("agy usage exited with {}", out.status)
                    } else {
                        stderr
                    },
                    fetched_at,
                )
            }
            Ok(Err(err)) => unavailable(RuntimeKind::Agy, err.to_string(), fetched_at),
            Err(_) => unavailable(RuntimeKind::Agy, "agy usage timed out".into(), fetched_at),
        }
    }

    pub async fn collect_codex(&self) -> RuntimeQuota {
        let fetched_at = Utc::now();
        let res = tokio::time::timeout(Duration::from_secs(12), self.query_codex_rate_limits()).await;

        match res {
            Ok(Ok(val)) => parse_codex_rate_limits(&val, fetched_at),
            Ok(Err(err)) => unavailable(RuntimeKind::Codex, err.to_string(), fetched_at),
            Err(_) => unavailable(
                RuntimeKind::Codex,
                "codex rateLimits query timed out".into(),
                fetched_at,
            ),
        }
    }

    async fn query_codex_rate_limits(&self) -> anyhow::Result<Value> {
        let mut child = Command::new(&self.codex_bin)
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
            if let Ok(msg) = serde_json::from_str::<Value>(&line) {
                if msg.get("id").and_then(Value::as_i64) == Some(1) {
                    break;
                }
            }
        }

        let initialized = json!({ "jsonrpc": "2.0", "method": "initialized" });
        let req = json!({ "jsonrpc": "2.0", "id": 2, "method": "account/rateLimits/read" });
        stdin
            .write_all(format!("{initialized}\n{req}\n").as_bytes())
            .await?;
        stdin.flush().await?;

        let mut result = Value::Null;
        while let Some(line) = reader.next_line().await? {
            if let Ok(msg) = serde_json::from_str::<Value>(&line) {
                if msg.get("id").and_then(Value::as_i64) == Some(2) {
                    result = msg.get("result").cloned().unwrap_or(Value::Null);
                    break;
                }
            }
        }
        let _ = child.kill().await;
        Ok(result)
    }
}

fn unavailable(runtime: RuntimeKind, error: String, fetched_at: DateTime<Utc>) -> RuntimeQuota {
    RuntimeQuota {
        runtime,
        available: false,
        plan_label: None,
        groups: vec![],
        error: Some(error),
        fetched_at,
    }
}

pub fn parse_agy_usage_json(raw: &str, fetched_at: DateTime<Utc>) -> anyhow::Result<RuntimeQuota> {
    let v: Value = serde_json::from_str(raw)?;
    let groups_val = v
        .pointer("/command/data/groups")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut groups = Vec::new();
    for g in groups_val {
        let name = g
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Unknown")
            .to_string();
        let description = g
            .get("description")
            .and_then(Value::as_str)
            .map(ToString::to_string);
        let mut buckets = Vec::new();
        if let Some(arr) = g.get("buckets").and_then(Value::as_array) {
            for b in arr {
                let reset_time = b
                    .get("reset_time")
                    .and_then(Value::as_str)
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| dt.with_timezone(&Utc))
                    .filter(|dt| dt.timestamp() > 0);
                buckets.push(QuotaBucket {
                    id: b
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    label: b
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string(),
                    window: b
                        .get("window")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown")
                        .to_string(),
                    remaining_fraction: b
                        .get("remaining_fraction")
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0)
                        .clamp(0.0, 1.0),
                    reset_time,
                });
            }
        }
        groups.push(QuotaGroup {
            name,
            description,
            buckets,
        });
    }

    Ok(RuntimeQuota {
        runtime: RuntimeKind::Agy,
        available: true,
        plan_label: Some("Antigravity".to_string()),
        groups,
        error: None,
        fetched_at,
    })
}

pub fn parse_codex_rate_limits(result: &Value, fetched_at: DateTime<Utc>) -> RuntimeQuota {
    let Some(rl) = result.get("rateLimits") else {
        return unavailable(
            RuntimeKind::Codex,
            "missing rateLimits in codex response".into(),
            fetched_at,
        );
    };

    let plan_label = rl
        .get("planType")
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let mut buckets = Vec::new();

    for (key, id) in [("primary", "codex-primary"), ("secondary", "codex-secondary")] {
        if let Some(win) = rl.get(key).filter(|w| w.is_object()) {
            let used = win.get("usedPercent").and_then(Value::as_f64).unwrap_or(0.0);
            let mins = win
                .get("windowDurationMins")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let window = format_window_mins(mins);
            let reset_time = win
                .get("resetsAt")
                .and_then(Value::as_i64)
                .and_then(|ts| Utc.timestamp_opt(ts, 0).single());
            buckets.push(QuotaBucket {
                id: id.to_string(),
                label: format!("Codex {window} Remaining"),
                window,
                remaining_fraction: ((100.0 - used) / 100.0).clamp(0.0, 1.0),
                reset_time,
            });
        }
    }

    RuntimeQuota {
        runtime: RuntimeKind::Codex,
        available: true,
        plan_label,
        groups: vec![QuotaGroup {
            name: "Codex".to_string(),
            description: Some("Shared ChatGPT / Codex CLI quota".to_string()),
            buckets,
        }],
        error: None,
        fetched_at,
    }
}

fn format_window_mins(mins: i64) -> String {
    if mins <= 0 {
        "unknown".to_string()
    } else if mins % 1440 == 0 {
        let days = mins / 1440;
        if days == 7 {
            "weekly".to_string()
        } else {
            format!("{days}d")
        }
    } else if mins % 60 == 0 {
        format!("{}h", mins / 60)
    } else {
        format!("{mins}m")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_agy_usage_fixture() {
        let raw = r#"{"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.59,"reset_time":"2026-12-21T02:10:09Z"}]}]}}}"#;
        let q = parse_agy_usage_json(raw, Utc::now()).unwrap();
        assert!(q.available);
        assert_eq!(q.groups.len(), 1);
        assert!((q.groups[0].buckets[0].remaining_fraction - 0.59).abs() < 1e-6);
    }

    #[test]
    fn parses_codex_rate_limits_fixture() {
        let v = json!({
            "rateLimits": {
                "planType": "prolite",
                "primary": { "usedPercent": 20, "windowDurationMins": 10080, "resetsAt": 1797989741 },
                "secondary": null
            }
        });
        let q = parse_codex_rate_limits(&v, Utc::now());
        assert!(q.available);
        assert_eq!(q.plan_label.as_deref(), Some("prolite"));
        assert_eq!(q.groups[0].buckets[0].window, "weekly");
        assert!((q.groups[0].buckets[0].remaining_fraction - 0.80).abs() < 1e-6);
    }
}
