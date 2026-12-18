use std::time::Duration;

use anyhow::Result;
use lila_core::{CoreConfig, CoreService, Store, build_router, mcp};
use lila_protocol::{
    CreateProjectRequest, CreateTaskRequest, GateStatus, McpToolCallRequest, ResolveGateRequest,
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
            },
        )
        .await?;
    assert_eq!(resolved.status, GateStatus::Approved);

    let tool_resp = tokio::time::timeout(Duration::from_secs(3), mcp_call).await??;
    assert!(!tool_resp.is_error);
    let parsed: Value = serde_json::from_str(&tool_resp.content[0].text)?;
    assert_eq!(parsed["status"], "approved");
    assert_eq!(parsed["decision_option"], "Approve & Implement");
    assert_eq!(parsed["decision_comment"], "Looks solid, go ahead");

    Ok(())
}

#[tokio::test]
async fn mcp_http_endpoints_enforce_bearer_auth() -> Result<()> {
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

    let authed = client
        .get(&url)
        .bearer_auth("test-secret-token")
        .send()
        .await?;
    assert_eq!(authed.status(), reqwest::StatusCode::OK);
    let body: Value = authed.json().await?;
    let tools = body["tools"].as_array().expect("tools array");
    assert_eq!(tools.len(), 10);

    server.abort();
    Ok(())
}
