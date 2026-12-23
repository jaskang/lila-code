use std::time::Duration;

use anyhow::Result;
use lila_core::{CoreConfig, CoreService, Store, build_router, mcp};
use lila_protocol::{
    AccessLevel, CoreEvent, CreateProjectRequest, CreateTaskRequest, GateKind, GateStatus,
    McpToolCallRequest, ResolveGateRequest, RuntimeKind, TaskStatus, Whiteboard, WorkerStatus,
};
use serde_json::{Value, json};

#[tokio::test]
async fn mcp_artifacts_whiteboard_and_context_roundtrip() -> Result<()> {
    let cfg = CoreConfig::default();
    let store = Store::open_in_memory()?;
    let service = CoreService::new(cfg, store);

    let proj = service.create_project(CreateProjectRequest {
        name: Some("test-repo".into()),
        root_path: "/tmp/test-repo".into(),
        default_lead_profile: Some("neon-architect".into()),
    })?;
    let task = service
        .create_task(CreateTaskRequest {
            project_id: proj.id,
            title: "Design auth".into(),
            active_skill: Some("dual-model-arch-flow".into()),
            goal: Some("Initial goal".into()),
        })
        .await?;

    // 1. Write v1
    let r1 = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_artifact_write".into(),
            arguments: json!({
                "name": "spec.md",
                "content": "# Spec\nUse Mutex\n",
                "change_summary": "v1 draft"
            }),
        },
    )
    .await;
    assert!(!r1.is_error, "v1 write failed: {:?}", r1.content);

    // Reject path traversal artifact names
    let bad = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_artifact_write".into(),
            arguments: json!({
                "name": "../escape.md",
                "content": "nope"
            }),
        },
    )
    .await;
    assert!(bad.is_error);

    // 2. Write v2
    let r2 = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_artifact_write".into(),
            arguments: json!({
                "name": "spec.md",
                "content": "# Spec\nUse sharded RwLock\n",
                "change_summary": "adopted Astra review"
            }),
        },
    )
    .await;
    assert!(!r2.is_error);

    // Verify version history listing
    let versions = service.list_artifact_versions(&task.id, "spec.md")?;
    assert_eq!(versions.len(), 2);
    assert_eq!(versions[0].version, 2);

    // 3. Diff v1 -> v2
    let diff_res = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_artifact_diff".into(),
            arguments: json!({
                "name": "spec.md",
                "from_version": 1,
                "to_version": 2
            }),
        },
    )
    .await;
    assert!(!diff_res.is_error);
    let diff_text = &diff_res.content[0].text;
    assert!(diff_text.contains("-Use Mutex"));
    assert!(diff_text.contains("+Use sharded RwLock"));

    // 4. Update whiteboard & read task context
    let wb_res = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_whiteboard_update".into(),
            arguments: json!({
                "decisions": ["Use sharded RwLock per task"],
                "status_note": "Waiting on final approval"
            }),
        },
    )
    .await;
    assert!(!wb_res.is_error);

    let ctx_res = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_task_context_read".into(),
            arguments: json!({ "limit": 50 }),
        },
    )
    .await;
    assert!(!ctx_res.is_error);
    let ctx_json: Value = serde_json::from_str(&ctx_res.content[0].text)?;
    assert_eq!(
        ctx_json["task"]["whiteboard"]["decisions"][0],
        "Use sharded RwLock per task"
    );
    assert_eq!(ctx_json["artifacts"][0]["name"], "spec.md");
    assert_eq!(ctx_json["artifacts"][0]["latest_version"], 2);
    assert!(ctx_json["gates"].is_array());

    Ok(())
}

#[tokio::test]
async fn mcp_human_gate_blocks_until_resolved() -> Result<()> {
    let cfg = CoreConfig::default();
    let store = Store::open_in_memory()?;
    let service = CoreService::new(cfg, store);

    let proj = service.create_project(CreateProjectRequest {
        name: Some("gate-repo".into()),
        root_path: "/tmp/gate-repo".into(),
        default_lead_profile: None,
    })?;
    let task = service
        .create_task(CreateTaskRequest {
            project_id: proj.id,
            title: "Gate roundtrip".into(),
            active_skill: None,
            goal: None,
        })
        .await?;

    // A review resolves the version submitted, even if another edit arrives.
    service.write_artifact(
        &task.id,
        lila_protocol::WriteArtifactRequest {
            name: "spec.md".into(),
            content: "Draft".into(),
            change_summary: None,
            author: "reviewer".into(),
        },
    )?;
    let svc_bg = service.clone();
    let tid_bg = task.id.clone();
    let mcp_call = tokio::spawn(async move {
        mcp::execute_tool_call(
            &svc_bg,
            McpToolCallRequest {
                task_id: tid_bg,
                caller_worker_id: None,
                name: "lila_request_human_review".into(),
                arguments: json!({
                    "title": "Confirm Spec v2",
                    "summary": "Adopted 2 items from Astra, 1 item needs your call.",
                    "artifact_refs": ["spec.md"],
                    "options": ["Approve & Implement", "Revise"]
                }),
            },
        )
        .await
    });

    // Wait briefly until the pending gate is persisted
    let mut gate_id = None;
    for _ in 0..20 {
        let pending = service.list_gates(Some(&task.id), true)?;
        if let Some(g) = pending.first() {
            gate_id = Some(g.id.clone());
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let gate_id = gate_id.expect("pending gate should exist");

    // Simulate desktop/mobile client resolving the gate
    let resolved = service
        .resolve_gate(
            &gate_id,
            ResolveGateRequest {
                expected_version: 1,
                status: GateStatus::Approved,
                decision_option: Some("Approve & Implement".into()),
                decision_comment: Some("Looks solid, go ahead".into()),
                allow_scope: None,
            },
        )
        .await?;
    assert_eq!(resolved.status, GateStatus::Approved);

    let tool_resp = tokio::time::timeout(Duration::from_secs(3), mcp_call).await??;
    assert!(!tool_resp.is_error);
    let parsed: Value = serde_json::from_str(&tool_resp.content[0].text)?;
    assert_eq!(parsed["artifact_versions"]["spec.md"], 1);
    assert_eq!(parsed["status"], "approved");
    assert_eq!(parsed["decision_option"], "Approve & Implement");
    assert_eq!(parsed["decision_comment"], "Looks solid, go ahead");

    Ok(())
}

#[tokio::test]
async fn mcp_http_endpoints_enforce_bearer_auth_and_cors() -> Result<()> {
    let mut cfg = CoreConfig::default();
    cfg.auth_token = "test-secret-token".into();
    let store = Store::open_in_memory()?;
    let service = CoreService::new(cfg, store);
    let app = build_router(service);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let server = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let client = reqwest::Client::new();
    let url = format!("http://{addr}/v1/mcp/tools");

    let unauth = client.get(&url).send().await?;
    assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    // Query-string token must NOT work on REST endpoints (only on /ws)
    let query_rest = client
        .get(format!("{url}?token=test-secret-token"))
        .send()
        .await?;
    assert_eq!(query_rest.status(), reqwest::StatusCode::UNAUTHORIZED);

    // Foreign browser Origin must not receive Access-Control-Allow-Origin
    let foreign_cors = client
        .get(&url)
        .bearer_auth("test-secret-token")
        .header("Origin", "https://evil.example.com")
        .send()
        .await?;
    assert!(
        foreign_cors
            .headers()
            .get("access-control-allow-origin")
            .is_none()
    );

    // Localhost origin is allowed
    let authed = client
        .get(&url)
        .bearer_auth("test-secret-token")
        .header("Origin", "http://127.0.0.1:3000")
        .send()
        .await?;
    assert_eq!(authed.status(), reqwest::StatusCode::OK);
    assert_eq!(
        authed
            .headers()
            .get("access-control-allow-origin")
            .and_then(|v| v.to_str().ok()),
        Some("http://127.0.0.1:3000")
    );
    let body: Value = authed.json().await?;
    let tools = body["tools"].as_array().expect("tools array");
    assert_eq!(tools.len(), 12);

    server.abort();
    Ok(())
}

#[tokio::test]
async fn startup_reconciliation_cleans_orphans_and_preserves_human_reviews() -> Result<()> {
    let store = Store::open_in_memory()?;
    let proj = store.create_project("rec".into(), "/tmp/rec".into(), "neon-architect".into())?;

    // Task A: had a running worker and a pending permission gate (should recover cleanly)
    let task_a = store.create_task(
        proj.id.clone(),
        "Task A".into(),
        "/tmp/rec".into(),
        None,
        None,
        Whiteboard::default(),
    )?;
    let worker_a = store.create_worker_session(
        task_a.id.clone(),
        None,
        "astra-builder".into(),
        RuntimeKind::Codex,
        "gpt-6.3-astra".into(),
        AccessLevel::Workspace,
        "Builder".into(),
    )?;
    store.update_worker_status(&worker_a.id, WorkerStatus::Running, Some("thr_1".into()))?;
    store.set_task_status(&task_a.id, TaskStatus::WaitingHuman)?;
    let perm_gate = store.create_gate(
        task_a.id.clone(),
        Some(worker_a.id.clone()),
        GateKind::PermissionApproval,
        "Run command".into(),
        "rm -rf /tmp/foo".into(),
        vec![],
        vec!["Approve".into(), "Decline".into()],
        Value::Null,
    )?;

    // Task B: has a durable HumanReview gate (must stay Pending)
    let task_b = store.create_task(
        proj.id,
        "Task B".into(),
        "/tmp/rec".into(),
        None,
        None,
        Whiteboard::default(),
    )?;
    store.set_task_status(&task_b.id, TaskStatus::WaitingHuman)?;
    let review_gate = store.create_gate(
        task_b.id.clone(),
        None,
        GateKind::HumanReview,
        "Approve Spec".into(),
        "Please review spec.md".into(),
        vec!["spec.md".into()],
        vec!["Approve".into(), "Revise".into()],
        Value::Null,
    )?;

    // Constructing CoreService triggers reconcile_after_restart()
    let service = CoreService::new(CoreConfig::default(), store);

    let w_after = service.store.get_worker(&worker_a.id)?.unwrap();
    assert_eq!(w_after.status, WorkerStatus::Closed);
    assert_eq!(w_after.native_session_id.as_deref(), Some("thr_1"));

    let perm_after = service.store.get_gate(&perm_gate.id)?.unwrap();
    assert_eq!(perm_after.status, GateStatus::Cancelled);

    let task_a_after = service.get_task(&task_a.id)?.unwrap();
    assert_eq!(task_a_after.status, TaskStatus::Active);

    let review_after = service.store.get_gate(&review_gate.id)?.unwrap();
    assert_eq!(review_after.status, GateStatus::Pending);
    let task_b_after = service.get_task(&task_b.id)?.unwrap();
    assert_eq!(task_b_after.status, TaskStatus::WaitingHuman);

    Ok(())
}

#[tokio::test]
async fn transcript_hydration_and_tail_context_query_work() -> Result<()> {
    let store = Store::open_in_memory()?;
    let service = CoreService::new(CoreConfig::default(), store);

    let proj = service.create_project(CreateProjectRequest {
        name: Some("hist".into()),
        root_path: "/tmp/hist".into(),
        default_lead_profile: None,
    })?;
    let task = service
        .create_task(CreateTaskRequest {
            project_id: proj.id,
            title: "Transcript test".into(),
            active_skill: None,
            goal: None,
        })
        .await?;

    service.store.append_event(
        Some(task.id.clone()),
        CoreEvent::WorkerMessageDelta {
            task_id: task.id.clone(),
            worker_id: "w1".into(),
            role: "user".into(),
            chunk: "First question".into(),
            is_thought: false,
        },
    )?;
    service.store.append_event(
        Some(task.id.clone()),
        CoreEvent::WorkerMessageDelta {
            task_id: task.id.clone(),
            worker_id: "w1".into(),
            role: "assistant".into(),
            chunk: "Hello ".into(),
            is_thought: false,
        },
    )?;
    service.store.append_event(
        Some(task.id.clone()),
        CoreEvent::WorkerMessageDelta {
            task_id: task.id.clone(),
            worker_id: "w1".into(),
            role: "assistant".into(),
            chunk: "World — JWT token verified".into(),
            is_thought: false,
        },
    )?;
    service.store.append_event(
        Some(task.id.clone()),
        CoreEvent::WorkerError {
            task_id: task.id.clone(),
            worker_id: "w1".into(),
            message: "Transient timeout".into(),
        },
    )?;

    let transcript = service.list_task_transcript(&task.id, Some("w1"))?;
    assert_eq!(transcript.len(), 3);
    assert_eq!(transcript[0].role, "user");
    assert_eq!(transcript[0].text, "First question");
    assert_eq!(transcript[1].role, "assistant");
    assert_eq!(transcript[1].text, "Hello World — JWT token verified");
    assert!(transcript[2].is_error);

    // Query filter in lila_task_context_read
    let hit = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_task_context_read".into(),
            arguments: json!({ "query": "jwt" }),
        },
    )
    .await;
    assert!(!hit.is_error);
    let hit_json: Value = serde_json::from_str(&hit.content[0].text)?;
    assert!(hit_json["transcripts"]["w1"].is_string());

    let miss = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_task_context_read".into(),
            arguments: json!({ "query": "nonexistent-keyword-xyz" }),
        },
    )
    .await;
    let miss_json: Value = serde_json::from_str(&miss.content[0].text)?;
    assert!(miss_json["transcripts"].as_object().unwrap().is_empty());

    Ok(())
}

#[tokio::test]
async fn skill_expansion_and_mcp_guardrails_work() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let skill_dir = dir.path().join("demo-flow");
    std::fs::create_dir_all(&skill_dir)?;
    std::fs::write(
        skill_dir.join("SKILL.md"),
        "---\nname: demo-flow\ndescription: Demo workflow\n---\n\n# Steps\n1. Write spec.md\n",
    )?;

    let mut cfg = CoreConfig::default();
    cfg.builtin_skills_dir = Some(dir.path().to_path_buf());
    let store = Store::open_in_memory()?;
    let service = CoreService::new(cfg, store);

    let proj = service.create_project(CreateProjectRequest {
        name: Some("sk".into()),
        root_path: dir.path().to_string_lossy().to_string(),
        default_lead_profile: None,
    })?;
    let task = service
        .create_task(CreateTaskRequest {
            project_id: proj.id,
            title: "Skill test".into(),
            active_skill: Some("demo-flow".into()),
            goal: None,
        })
        .await?;

    // Leading /demo-flow expands into full SKILL.md instructions
    let expanded = service.expand_skill_prompt(&task, "/demo-flow build cache layer");
    assert!(expanded.contains("<skill name=\"demo-flow\""));
    assert!(expanded.contains("1. Write spec.md"));
    assert!(expanded.contains("build cache layer"));

    // MCP lila_skill_read returns full content
    let sk_res = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_skill_read".into(),
            arguments: json!({ "name": "demo-flow" }),
        },
    )
    .await;
    assert!(!sk_res.is_error);
    assert!(sk_res.content[0].text.contains("1. Write spec.md"));

    // Clone skill into repository .agents/skills/ and verify override file exists
    let cloned = service.clone_skill(
        "demo-flow",
        lila_protocol::CloneSkillRequest {
            scope: "repository".into(),
            project_id: Some(task.project_id.clone()),
        },
    )?;
    assert!(std::path::Path::new(&cloned.path).is_file());
    assert!(cloned.path.contains(".agents/skills/demo-flow/SKILL.md"));

    // Parallel fan-out guardrail rejects >6 calls
    let too_many: Vec<Value> = (0..7)
        .map(|i| json!({ "profile": "neon-verifier", "prompt": format!("check {i}") }))
        .collect();
    let fanout_res = mcp::execute_tool_call(
        &service,
        McpToolCallRequest {
            task_id: task.id.clone(),
            caller_worker_id: None,
            name: "lila_parallel_agents".into(),
            arguments: json!({ "calls": too_many }),
        },
    )
    .await;
    assert!(fanout_res.is_error);
    assert!(fanout_res.content[0].text.contains("exceeds limit"));

    Ok(())
}
