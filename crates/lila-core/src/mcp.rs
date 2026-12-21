use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{Result, anyhow, bail};
use futures_util::future::join_all;
use lila_protocol::{
    AccessLevel, CoreEvent, CreateGateRequest, McpToolCallRequest, McpToolCallResponse,
    McpToolContent, RuntimeKind, SpawnWorkerRequest, WorkerStatus, WriteArtifactRequest,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::service::CoreService;

const MAX_PARALLEL_CALLS: usize = 6;

pub fn list_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "lila_list_profiles",
            "description": "List available local runtimes (agy / codex) with their discovered models, configured API providers, optional custom profiles, and live subscription quota.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }),
        json!({
            "name": "lila_artifact_write",
            "description": "Create or update a versioned shared artifact (e.g., spec.md, plan-review.md, acceptance.md) in the current Task. Automatically increments version (v1 -> v2) and computes diffs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Artifact filename, e.g. spec.md" },
                    "content": { "type": "string", "description": "Full Markdown or text content of the artifact" },
                    "change_summary": { "type": "string", "description": "Short summary of what changed in this version" }
                },
                "required": ["name", "content"]
            }
        }),
        json!({
            "name": "lila_artifact_read",
            "description": "Read the latest or a specific version of a shared artifact in the current Task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "version": { "type": "integer", "description": "Optional specific version number; defaults to latest" }
                },
                "required": ["name"]
            }
        }),
        json!({
            "name": "lila_artifact_list",
            "description": "List all shared artifacts in the current Task with their latest version and author.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }),
        json!({
            "name": "lila_artifact_diff",
            "description": "Compute a unified diff between two versions of a shared artifact in the current Task.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "from_version": { "type": "integer" },
                    "to_version": { "type": "integer" }
                },
                "required": ["name", "from_version", "to_version"]
            }
        }),
        json!({
            "name": "lila_whiteboard_update",
            "description": "Update shared Task whiteboard fields (goal, decisions, open_questions, status_note) visible to all agents and the human.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "goal": { "type": "string" },
                    "decisions": { "type": "array", "items": { "type": "string" } },
                    "open_questions": { "type": "array", "items": { "type": "string" } },
                    "status_note": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "lila_task_context_read",
            "description": "Retrieve recent structured context from the current Task (whiteboard, artifacts list, worker roster, human gates, and budgeted recent event history) without flooding context.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "worker_id": { "type": "string", "description": "Optional worker ID to filter message history" },
                    "limit": { "type": "integer", "description": "Max recent events to inspect (default 80, max 300)" },
                    "query": { "type": "string", "description": "Optional case-insensitive substring filter for matching transcript excerpts" }
                }
            }
        }),
        json!({
            "name": "lila_git_diff",
            "description": "Inspect the current Task workspace's Git branch, short status, and unified diff safely in read-only mode.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "max_chars": { "type": "integer", "description": "Optional max characters to return from unified_diff (default 32000)" }
                }
            }
        }),
        json!({
            "name": "lila_skill_read",
            "description": "List available .agents/skills/ workflows or read the full Markdown instructions of a specific skill by name.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Optional skill name (without leading slash). Omit to list all available skills." }
                }
            }
        }),
        json!({
            "name": "lila_request_human_review",
            "description": "Pause and present a structured Human Gate card to the user (desktop or mobile) for plan approval, conflict resolution, or confirmation. Waits until the user responds.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "summary": { "type": "string" },
                    "artifact_refs": { "type": "array", "items": { "type": "string" } },
                    "options": { "type": "array", "items": { "type": "string" } }
                },
                "required": ["title", "summary"]
            }
        }),
        json!({
            "name": "lila_invoke_agent",
            "description": "Invoke another model/runtime (e.g., runtime='codex' or runtime='agy' with a specific model) inside the current Task, automatically passing referenced shared artifacts and enforcing access_level.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "runtime": { "type": "string", "enum": ["agy", "codex", "api-provider"], "description": "Target runtime (preferred). Use lila_list_profiles to inspect available runtimes & models." },
                    "model": { "type": "string", "description": "Target model ID (optional; defaults to the runtime's first available model)" },
                    "profile": { "type": "string", "description": "Optional user-defined profile ID" },
                    "prompt": { "type": "string", "description": "Task instructions for the delegated agent" },
                    "access_level": { "type": "string", "enum": ["read-only", "workspace", "full"] },
                    "artifact_refs": { "type": "array", "items": { "type": "string" }, "description": "Shared artifact names to inject into the handoff brief" },
                    "session_mode": { "type": "string", "description": "'fresh' (default) or 'resume:<worker_id>'" },
                    "title": { "type": "string", "description": "Optional display label for this worker run" },
                    "timeout_secs": { "type": "integer", "description": "Optional turn timeout in seconds (default 600, range 15-1800)" },
                    "keep_alive": { "type": "boolean", "description": "Keep child process alive after turn finishes (default false for fresh, true for resume)" }
                },
                "required": ["prompt"]
            }
        }),
        json!({
            "name": "lila_parallel_agents",
            "description": "Invoke up to 6 models/agents in parallel (e.g., dual-model verification across agy + codex) and return all results once complete.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "calls": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "runtime": { "type": "string", "enum": ["agy", "codex", "api-provider"] },
                                "model": { "type": "string" },
                                "profile": { "type": "string" },
                                "prompt": { "type": "string" },
                                "access_level": { "type": "string", "enum": ["read-only", "workspace", "full"] },
                                "artifact_refs": { "type": "array", "items": { "type": "string" } },
                                "session_mode": { "type": "string" },
                                "title": { "type": "string" },
                                "timeout_secs": { "type": "integer" },
                                "keep_alive": { "type": "boolean" }
                            },
                            "required": ["prompt"]
                        }
                    }
                },
                "required": ["calls"]
            }
        }),
    ]
}

#[derive(Debug, Deserialize)]
struct InvokeAgentArgs {
    #[serde(default)]
    runtime: Option<RuntimeKind>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    profile: Option<String>,
    prompt: String,
    access_level: Option<AccessLevel>,
    #[serde(default)]
    artifact_refs: Vec<String>,
    session_mode: Option<String>,
    title: Option<String>,
    timeout_secs: Option<u64>,
    keep_alive: Option<bool>,
}

pub async fn execute_tool_call(
    service: &Arc<CoreService>,
    req: McpToolCallRequest,
) -> McpToolCallResponse {
    match execute_tool_inner(service, req).await {
        Ok(value) => McpToolCallResponse {
            content: vec![McpToolContent {
                kind: "text".to_string(),
                text: serde_json::to_string_pretty(&value).unwrap_or_else(|_| value.to_string()),
            }],
            is_error: false,
        },
        Err(err) => McpToolCallResponse {
            content: vec![McpToolContent {
                kind: "text".to_string(),
                text: format!("Tool error: {err}"),
            }],
            is_error: true,
        },
    }
}

async fn execute_tool_inner(service: &Arc<CoreService>, req: McpToolCallRequest) -> Result<Value> {
    let task_id = req.task_id;
    let caller_id = req.caller_worker_id;
    let args = req.arguments;
    if let Some(id) = &caller_id {
        let caller = service
            .store
            .get_worker(id)?
            .ok_or_else(|| anyhow!("unknown caller"))?;
        if caller.task_id != task_id {
            anyhow::bail!("caller belongs to another task")
        }
        if caller.profile_id.starts_with("chat:")
            && !service.delegation_allowed(&task_id)
            && matches!(
                req.name.as_str(),
                "lila_parallel_agents" | "lila_invoke_agent"
            )
        {
            anyhow::bail!("请让用户直接 @ 成员或选择协作技能")
        }
    }

    match req.name.as_str() {
        "lila_list_profiles" => {
            let local_agents = service.get_local_agents(false).await;
            let providers = service.list_providers().unwrap_or_default();
            let profiles = service.list_profiles().await;
            let quota = service.get_quota(false).await;
            Ok(json!({
                "local_agents": local_agents,
                "providers": providers,
                "profiles": profiles,
                "quota": quota,
            }))
        }
        "lila_artifact_write" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("missing required argument: name"))?
                .to_string();
            let content = args
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("missing required argument: content"))?
                .to_string();
            let change_summary = args
                .get("change_summary")
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let author = resolve_author_label(service, caller_id.as_deref());
            let (summary, ver) = service.write_artifact(
                &task_id,
                WriteArtifactRequest {
                    name,
                    content,
                    author,
                    change_summary,
                },
            )?;
            Ok(json!({ "summary": summary, "version": ver.version }))
        }
        "lila_artifact_read" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("missing required argument: name"))?;
            let version = args.get("version").and_then(Value::as_i64);
            let found = service
                .read_artifact(&task_id, name, version)?
                .ok_or_else(|| anyhow!("artifact not found: {name}"))?;
            Ok(serde_json::to_value(found)?)
        }
        "lila_artifact_list" => {
            let list = service.list_artifacts(&task_id)?;
            Ok(json!({ "artifacts": list }))
        }
        "lila_artifact_diff" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("missing required argument: name"))?;
            let from_v = args
                .get("from_version")
                .and_then(Value::as_i64)
                .ok_or_else(|| anyhow!("missing required argument: from_version"))?;
            let to_v = args
                .get("to_version")
                .and_then(Value::as_i64)
                .ok_or_else(|| anyhow!("missing required argument: to_version"))?;
            let diff = service.diff_artifact(&task_id, name, from_v, to_v)?;
            Ok(serde_json::to_value(diff)?)
        }
        "lila_whiteboard_update" => {
            let task = service
                .get_task(&task_id)?
                .ok_or_else(|| anyhow!("task not found: {task_id}"))?;
            let mut wb = task.whiteboard;
            if let Some(goal) = args.get("goal").and_then(Value::as_str) {
                wb.goal = Some(goal.to_string());
            }
            if let Some(status_note) = args.get("status_note").and_then(Value::as_str) {
                wb.status_note = Some(status_note.to_string());
            }
            if let Some(arr) = args.get("decisions").and_then(Value::as_array) {
                wb.decisions = arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(ToString::to_string)
                    .collect();
            }
            if let Some(arr) = args.get("open_questions").and_then(Value::as_array) {
                wb.open_questions = arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(ToString::to_string)
                    .collect();
            }
            let updated = service.update_whiteboard(&task_id, wb)?;
            Ok(json!({ "whiteboard": updated.whiteboard }))
        }
        "lila_task_context_read" => {
            let task = service
                .get_task(&task_id)?
                .ok_or_else(|| anyhow!("task not found: {task_id}"))?;
            let filter_worker = args.get("worker_id").and_then(Value::as_str);
            let query_lower = args
                .get("query")
                .and_then(Value::as_str)
                .map(|q| q.trim().to_lowercase())
                .filter(|q| !q.is_empty());
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(80)
                .min(300) as usize;
            let artifacts = service.list_artifacts(&task_id)?;
            let workers = service.list_workers(&task_id)?;
            let gates = service.list_gates(Some(&task_id), false)?;
            let events = service.list_recent_events(&task_id, limit)?;

            let mut worker_transcripts: std::collections::BTreeMap<String, String> =
                std::collections::BTreeMap::new();
            let mut milestones = Vec::new();

            for ev in events {
                match ev.payload {
                    CoreEvent::WorkerMessageDelta {
                        worker_id,
                        role,
                        chunk,
                        is_thought,
                        ..
                    } if !is_thought => {
                        if filter_worker.is_none() || filter_worker == Some(worker_id.as_str()) {
                            let entry = worker_transcripts.entry(worker_id).or_default();
                            if entry.len() < 12_000 {
                                if role == "user" && !entry.is_empty() {
                                    entry.push_str("\n[user]: ");
                                }
                                entry.push_str(&chunk);
                            }
                        }
                    }
                    CoreEvent::ArtifactUpdated {
                        name,
                        version,
                        author,
                        change_summary,
                        ..
                    } => {
                        milestones.push(json!({
                            "type": "artifact_updated",
                            "name": name,
                            "version": version,
                            "author": author,
                            "change_summary": change_summary,
                        }));
                    }
                    CoreEvent::GateResolved {
                        gate_id,
                        status,
                        decision_option,
                        ..
                    } => {
                        milestones.push(json!({
                            "type": "gate_resolved",
                            "gate_id": gate_id,
                            "status": status,
                            "decision_option": decision_option,
                        }));
                    }
                    _ => {}
                }
            }

            if let Some(ref q) = query_lower {
                worker_transcripts.retain(|_, text| text.to_lowercase().contains(q));
            }

            Ok(json!({
                "task": {
                    "id": task.id,
                    "title": task.title,
                    "branch": task.branch,
                    "whiteboard": task.whiteboard,
                },
                "artifacts": artifacts,
                "workers": workers,
                "gates": gates,
                "milestones": milestones,
                "transcripts": worker_transcripts,
            }))
        }
        "lila_git_diff" => {
            let max_chars = args
                .get("max_chars")
                .and_then(Value::as_u64)
                .unwrap_or(32_000)
                .clamp(2_000, 120_000) as usize;
            let diff = service.task_git_diff(&task_id).await?;
            let truncated = diff.unified_diff.chars().count() > max_chars;
            let diff_body: String = if truncated {
                let prefix: String = diff.unified_diff.chars().take(max_chars).collect();
                format!("{prefix}\n\n... [truncated at {max_chars} chars]")
            } else {
                diff.unified_diff
            };
            Ok(json!({
                "branch": diff.branch,
                "status_short": diff.status_short,
                "unified_diff": diff_body,
                "truncated": truncated,
            }))
        }
        "lila_skill_read" => {
            if let Some(name) = args
                .get("name")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                let (summary, content) = service
                    .read_skill_for_task(&task_id, name)?
                    .ok_or_else(|| anyhow!("skill not found: {name}"))?;
                Ok(json!({
                    "skill": summary,
                    "content": content,
                }))
            } else {
                let task = service
                    .get_task(&task_id)?
                    .ok_or_else(|| anyhow!("task not found: {task_id}"))?;
                let list = service.list_skills(Some(&task.project_id))?;
                Ok(json!({ "skills": list }))
            }
        }
        "lila_request_human_review" => {
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("missing required argument: title"))?
                .to_string();
            let summary = args
                .get("summary")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("missing required argument: summary"))?
                .to_string();
            let artifact_refs = args
                .get("artifact_refs")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let options = args
                .get("options")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_else(|| vec!["Approve".into(), "Revise".into(), "Reject".into()]);

            let resolved = service
                .request_and_await_human_gate(
                    &task_id,
                    CreateGateRequest {
                        worker_id: caller_id,
                        title,
                        summary,
                        artifact_refs,
                        options,
                    },
                )
                .await?;
            Ok(json!({
                "gate_id": resolved.id,
                "status": resolved.status,
                "artifact_versions": resolved.metadata["artifact_versions"],
                "decision_option": resolved.decision_option,
                "decision_comment": resolved.decision_comment,
            }))
        }
        "lila_invoke_agent" => {
            let parsed: InvokeAgentArgs = serde_json::from_value(args)?;
            run_delegated_agent(service, &task_id, caller_id.as_deref(), parsed).await
        }
        "lila_parallel_agents" => {
            let calls_val = args
                .get("calls")
                .and_then(Value::as_array)
                .ok_or_else(|| anyhow!("missing required argument: calls"))?;
            if calls_val.is_empty() {
                bail!("calls array cannot be empty");
            }
            if calls_val.len() > MAX_PARALLEL_CALLS {
                bail!(
                    "parallel fan-out exceeds limit of {MAX_PARALLEL_CALLS} calls (received {})",
                    calls_val.len()
                );
            }
            let mut parsed_calls = Vec::with_capacity(calls_val.len());
            for item in calls_val {
                parsed_calls.push(serde_json::from_value::<InvokeAgentArgs>(item.clone())?);
            }

            let futures = parsed_calls.into_iter().map(|call| {
                let svc = Arc::clone(service);
                let tid = task_id.clone();
                let cid = caller_id.clone();
                async move {
                    let target_label = call
                        .profile
                        .clone()
                        .or_else(|| call.model.clone())
                        .or_else(|| call.runtime.map(|r| r.as_str().to_string()))
                        .unwrap_or_else(|| "agent".to_string());
                    match run_delegated_agent(&svc, &tid, cid.as_deref(), call).await {
                        Ok(res) => json!({ "target": target_label, "ok": true, "result": res }),
                        Err(err) => {
                            json!({ "target": target_label, "ok": false, "error": err.to_string() })
                        }
                    }
                }
            });
            let results = join_all(futures).await;
            Ok(json!({ "results": results }))
        }
        other => Err(anyhow!("unknown Lila MCP tool: {other}")),
    }
}

fn resolve_author_label(service: &CoreService, caller_worker_id: Option<&str>) -> String {
    if let Some(wid) = caller_worker_id {
        if let Ok(Some(w)) = service.store.get_worker(wid) {
            return format!("{} ({})", w.profile_id, &w.id[..8.min(w.id.len())]);
        }
        return wid.to_string();
    }
    "lila-mcp".to_string()
}

struct DelegatedCollectorState {
    response_buf: String,
    final_status: String,
    error_message: Option<String>,
    done: bool,
    last_seen_seq: i64,
}

impl DelegatedCollectorState {
    fn apply(&mut self, env: lila_protocol::EventEnvelope, target_worker_id: &str) {
        if env.seq <= self.last_seen_seq {
            return;
        }
        self.last_seen_seq = env.seq;
        match env.payload {
            CoreEvent::WorkerMessageDelta {
                worker_id,
                role,
                chunk,
                is_thought,
                ..
            } if worker_id == target_worker_id && !is_thought && role != "user" => {
                self.response_buf.push_str(&chunk);
            }
            CoreEvent::WorkerError {
                worker_id, message, ..
            } if worker_id == target_worker_id => {
                self.error_message = Some(message);
            }
            CoreEvent::WorkerTurnCompleted {
                worker_id, summary, ..
            } if worker_id == target_worker_id => {
                if let Some(s) = summary {
                    self.final_status = s;
                }
                self.done = true;
            }
            CoreEvent::WorkerStatusChanged {
                worker_id,
                status: WorkerStatus::Failed,
                ..
            } if worker_id == target_worker_id => {
                self.final_status = "failed".to_string();
                self.done = true;
            }
            CoreEvent::WorkerStatusChanged {
                worker_id,
                status: WorkerStatus::Closed,
                ..
            } if worker_id == target_worker_id => {
                self.final_status = "closed".to_string();
                self.done = true;
            }
            _ => {}
        }
    }
}

async fn run_delegated_agent(
    service: &Arc<CoreService>,
    task_id: &str,
    caller_worker_id: Option<&str>,
    args: InvokeAgentArgs,
) -> Result<Value> {
    let started = Instant::now();
    let timeout_secs = args.timeout_secs.unwrap_or(600).clamp(15, 1800);
    let handoff_prompt = build_handoff_prompt(service, task_id, &args.prompt, &args.artifact_refs)?;
    let initial_seq = service.store.latest_seq().unwrap_or(0);
    let mut events_rx = service.subscribe_events();

    let is_resume = args
        .session_mode
        .as_deref()
        .and_then(|s| s.strip_prefix("resume:"))
        .is_some();
    let keep_alive = args.keep_alive.unwrap_or(is_resume);
    let access_level = if let Some(caller) = caller_worker_id {
        let parent = service
            .store
            .get_worker(caller)?
            .ok_or_else(|| anyhow!("unknown caller"))?;
        let requested = args
            .access_level
            .ok_or_else(|| anyhow!("请明确指定子会话权限"))?;
        let profile = match args.profile.as_deref() {
            Some(id) => service.get_profile(id).await,
            None => None,
        };
        if args.runtime == Some(lila_protocol::RuntimeKind::ApiProvider)
            || profile.is_some_and(|p| p.runtime == lila_protocol::RuntimeKind::ApiProvider)
        {
            anyhow::bail!("请在对话中直接 @ API 角色并确认共享范围")
        }
        Some(match (parent.access_level, requested) {
            (AccessLevel::ReadOnly, _) | (_, AccessLevel::ReadOnly) => AccessLevel::ReadOnly,
            (AccessLevel::Workspace, _) => AccessLevel::Workspace,
            (_, level) => level,
        })
    } else {
        args.access_level
    };

    let worker_id = if let Some(resume_wid) = args
        .session_mode
        .as_deref()
        .and_then(|s| s.strip_prefix("resume:"))
    {
        let existing = service
            .store
            .get_worker(resume_wid)?
            .ok_or_else(|| anyhow!("cannot resume unknown worker: {resume_wid}"))?;
        if existing.task_id != task_id
            || existing.profile_id.starts_with("chat:")
            || (caller_worker_id.is_some()
                && (existing.runtime == lila_protocol::RuntimeKind::ApiProvider
                    || existing.parent_worker_id.as_deref() != caller_worker_id
                    || Some(existing.access_level) != access_level))
        {
            anyhow::bail!("只能恢复本话题中同一权限的协作会话")
        }
        if service.is_worker_active(resume_wid).await {
            service
                .send_worker_prompt(resume_wid, &handoff_prompt, false)
                .await?;
            resume_wid.to_string()
        } else {
            let spawned = service
                .spawn_worker(
                    task_id,
                    SpawnWorkerRequest {
                        profile_id: args.profile.clone(),
                        runtime: args.runtime.or(Some(existing.runtime)),
                        provider_id: None,
                        model: args.model.clone().or(Some(existing.model)),
                        effort: None,
                        service_tier: None,
                        mode: None,
                        title: args.title.clone(),
                        parent_worker_id: caller_worker_id.map(ToString::to_string),
                        access_level,
                        resume_native_session_id: existing.native_session_id,
                        initial_prompt: Some(handoff_prompt),
                    },
                )
                .await?;
            spawned.id
        }
    } else {
        let spawned = service
            .spawn_worker(
                task_id,
                SpawnWorkerRequest {
                    profile_id: args.profile.clone(),
                    runtime: args.runtime,
                    provider_id: None,
                    model: args.model.clone(),
                    effort: None,
                    service_tier: None,
                    mode: None,
                    title: args.title.clone(),
                    parent_worker_id: caller_worker_id.map(ToString::to_string),
                    access_level,
                    resume_native_session_id: None,
                    initial_prompt: Some(handoff_prompt),
                },
            )
            .await?;
        spawned.id
    };

    let mut state = DelegatedCollectorState {
        response_buf: String::new(),
        final_status: "completed".to_string(),
        error_message: None,
        done: false,
        last_seen_seq: initial_seq,
    };

    let collect_result = tokio::time::timeout(Duration::from_secs(timeout_secs), async {
        // First catch up any events emitted synchronously during spawn_worker
        if let Ok(missed) = service.list_events_after(state.last_seen_seq, Some(task_id), 500) {
            for ev in missed {
                state.apply(ev, &worker_id);
                if state.done {
                    return;
                }
            }
        }

        loop {
            match events_rx.recv().await {
                Ok(env) => {
                    state.apply(env, &worker_id);
                    if state.done {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                    // Recover missed events deterministically from SQLite so turns never hang
                    loop {
                        let Ok(batch) =
                            service.list_events_after(state.last_seen_seq, Some(task_id), 500)
                        else {
                            break;
                        };
                        let count = batch.len();
                        for ev in batch {
                            state.apply(ev, &worker_id);
                            if state.done {
                                return;
                            }
                        }
                        if count < 500 {
                            break;
                        }
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    })
    .await;

    if collect_result.is_err() {
        state.final_status = "timeout".to_string();
        let _ = service.interrupt_worker(&worker_id).await;
        let _ = service.close_worker(&worker_id).await;
    } else if !keep_alive {
        // Prevent child OS process leaks for ephemeral one-shot subagents
        // (native_session_id remains persisted in SQLite for future resume:<worker_id>)
        let _ = service.close_worker(&worker_id).await;
    }

    let worker = service.store.get_worker(&worker_id)?;
    let artifacts = service.list_artifacts(task_id)?;

    Ok(json!({
        "worker_id": worker_id,
        "native_session_id": worker.as_ref().and_then(|w| w.native_session_id.clone()),
        "runtime": worker.as_ref().map(|w| w.runtime),
        "model": worker.as_ref().map(|w| w.model.clone()),
        "profile": args.profile,
        "status": state.final_status,
        "error": state.error_message,
        "duration_ms": started.elapsed().as_millis() as i64,
        "response": state.response_buf,
        "artifacts": artifacts,
    }))
}

fn build_handoff_prompt(
    service: &CoreService,
    task_id: &str,
    prompt: &str,
    artifact_refs: &[String],
) -> Result<String> {
    if artifact_refs.is_empty() {
        return Ok(prompt.to_string());
    }
    let mut out = String::from("# Lila Shared Handoff Context\n\n");
    for name in artifact_refs {
        if let Some(ver) = service.read_artifact(task_id, name, None)? {
            out.push_str(&format!(
                "## Artifact: `{name}` (v{} by {})\n\n{}\n\n",
                ver.version, ver.author, ver.content
            ));
        } else {
            out.push_str(&format!("## Artifact: `{name}` (not yet created)\n\n"));
        }
    }
    out.push_str("# Delegated Assignment\n\n");
    out.push_str(prompt);
    Ok(out)
}
