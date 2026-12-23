use anyhow::Result;
use base64::Engine as _;
use lila_core::{CoreConfig, CoreService, Store};
use lila_protocol::*;
use std::sync::Arc;
use tempfile::TempDir;

fn open(dir: &TempDir) -> Result<Arc<CoreService>> {
    Ok(CoreService::new(
        CoreConfig {
            data_dir: dir.path().to_owned(),
            ..Default::default()
        },
        Store::open(&dir.path().join("state.db"))?,
    ))
}

#[tokio::test]
async fn legacy_tasks_migrate_to_flat_workspace_without_overview() -> Result<()> {
    let dir = TempDir::new()?;
    let s = open(&dir)?;
    let p = s.create_project(CreateProjectRequest {
        name: Some("old".into()),
        root_path: dir.path().display().to_string(),
        default_lead_profile: None,
    })?;
    let topic = s
        .create_task(CreateTaskRequest {
            project_id: p.id.clone(),
            title: "keep me".into(),
            active_skill: None,
            goal: None,
        })
        .await?;
    s.write_artifact(
        &topic.id,
        WriteArtifactRequest {
            name: "spec".into(),
            content: "before".into(),
            author: "me".into(),
            change_summary: None,
        },
    )?;
    let gate = s.create_human_gate(
        &topic.id,
        CreateGateRequest {
            worker_id: None,
            title: "old review".into(),
            summary: String::new(),
            artifact_refs: vec!["spec".into()],
            options: vec![],
        },
    )?;
    drop(s);

    // Recreate a pre-spaces database with no main chat or mappings.
    let db = rusqlite::Connection::open(dir.path().join("state.db"))?;
    db.execute_batch(
        "DELETE FROM tasks WHERE id IN (SELECT chat_id FROM space_projects);
        DROP TABLE group_members; DROP TABLE space_projects; DROP TABLE chat_roles; DROP TABLE spaces;",
    )?;
    drop(db);

    let s = open(&dir)?;
    assert_eq!(
        s.read_artifact(&topic.id, "spec", Some(1))?
            .unwrap()
            .content,
        "before"
    );
    assert_eq!(s.list_gates(Some(&topic.id), true)?[0].id, gate.id);

    let ws = s.workspace_snapshot().await?;
    assert!(ws.projects.iter().all(|p| !p.overview));
    let project = ws.projects.iter().find(|a| a.project.id == p.id).unwrap();
    assert_ne!(project.chat_id, topic.id);
    assert!(
        ws.tasks
            .iter()
            .any(|t| t.id == project.chat_id && t.kind == TaskKind::MainChat)
    );
    assert!(
        ws.tasks
            .iter()
            .any(|t| t.id == topic.id && t.title == "keep me" && t.kind == TaskKind::Subtask)
    );

    let blank = s
        .add_workspace_project(NewProject {
            name: Some("旅行规划".into()),
            root_path: None,
            create_if_missing: true,
        })
        .await?;
    assert!(blank.managed && std::path::Path::new(&blank.project.root_path).is_dir());
    assert!(!blank.is_git_repo);
    Ok(())
}

#[tokio::test]
async fn spawn_subtask_writes_task_card_and_archive_guard_checks_all_conditions() -> Result<()> {
    let dir = TempDir::new()?;
    let s = open(&dir)?;
    let p = s
        .add_workspace_project(NewProject {
            name: Some("test-proj".into()),
            root_path: None,
            create_if_missing: true,
        })
        .await?;

    let sub = s
        .spawn_subtask(
            &p.chat_id,
            SpawnSubtaskRequest {
                title: Some("实现审批卡片".into()),
                summary: "把消息流、抽屉和弹窗的审批文案统一".into(),
                source_message_id: Some("ev-1".into()),
                goal: None,
            },
        )
        .await?;
    assert_eq!(sub.kind, TaskKind::Subtask);
    assert_eq!(sub.parent_task_id.as_deref(), Some(p.chat_id.as_str()));

    let main_transcript = s.list_task_transcript(&p.chat_id, None)?;
    assert!(main_transcript.iter().any(|e| {
        e.entry_kind.as_deref() == Some("task_card")
            && e.metadata
                .as_ref()
                .and_then(|m| m["subtask_id"].as_str())
                == Some(sub.id.as_str())
    }));

    // Pending gate blocks archiving
    let write = |v: &str| {
        s.write_artifact(
            &sub.id,
            WriteArtifactRequest {
                name: "plan".into(),
                content: v.into(),
                author: "me".into(),
                change_summary: None,
            },
        )
    };
    write("one")?;
    let g = s.create_human_gate(
        &sub.id,
        CreateGateRequest {
            worker_id: None,
            title: "Review".into(),
            summary: "".into(),
            options: vec!["Approve".into(), "Revise".into()],
            artifact_refs: vec!["plan".into()],
        },
    )?;
    write("two")?;
    assert_eq!(g.metadata["artifact_versions"]["plan"], 1);

    let archive = |id: &str| {
        s.update_task(
            id,
            UpdateTaskRequest {
                title: None,
                active_skill: None,
                status: Some(TaskStatus::Archived),
            },
        )
    };
    assert!(archive(&sub.id).is_err());

    let done = s
        .resolve_gate(
            &g.id,
            ResolveGateRequest {
                expected_version: g.version,
                status: GateStatus::RevisionRequested,
                decision_option: Some("Revise".into()),
                decision_comment: Some("补充细节".into()),
                allow_scope: None,
            },
        )
        .await?;
    assert_eq!(done.status, GateStatus::RevisionRequested);

    // Non-empty queue also blocks archiving
    let lead = s.store.global_roles()?.remove(0);
    s.store.enqueue_message(&QueuedMessage {
        id: "q-1".into(),
        task_id: sub.id.clone(),
        text: "queued follow-up".into(),
        responder: ChatRecipient {
            id: lead.id.clone(),
            revision: lead.revision,
            endpoint: None,
            model: ChatModel {
                runtime: RuntimeKind::Codex,
                model: "gpt-5".into(),
                provider_id: None,
                effort: None,
                service_tier: None,
            },
        },
        access: AccessLevel::Workspace,
        skill: None,
        references: vec![],
        attachments: vec![],
        quote: None,
        created_at: chrono::Utc::now(),
    })?;
    assert!(archive(&sub.id).is_err());
    s.delete_queue_item(&sub.id, "q-1")?;

    // Now archive succeeds, and restoring back to active succeeds
    let archived = archive(&sub.id)?;
    assert_eq!(archived.status, TaskStatus::Archived);
    let restored = s.update_task(
        &sub.id,
        UpdateTaskRequest {
            title: None,
            active_skill: None,
            status: Some(TaskStatus::Active),
        },
    )?;
    assert_eq!(restored.status, TaskStatus::Active);

    // Main chat cannot be archived or deleted directly
    assert!(archive(&p.chat_id).is_err());
    assert!(s.delete_task(&p.chat_id).await.is_err());
    Ok(())
}

#[tokio::test]
async fn clear_and_compact_context_and_attachments_work() -> Result<()> {
    let dir = TempDir::new()?;
    let s = open(&dir)?;
    let p = s
        .add_workspace_project(NewProject {
            name: Some("ctx-proj".into()),
            root_path: None,
            create_if_missing: true,
        })
        .await?;
    let tid = &p.chat_id;

    let w = s.store.create_worker_session(
        tid.clone(),
        None,
        "chat:lead".into(),
        RuntimeKind::Codex,
        "gpt-5".into(),
        AccessLevel::Workspace,
        "Lila".into(),
    )?;
    s.store
        .update_worker_status(&w.id, WorkerStatus::Idle, Some("native-123".into()))?;
    s.write_artifact(
        tid,
        WriteArtifactRequest {
            name: "spec.md".into(),
            content: "# Spec".into(),
            author: "Lila".into(),
            change_summary: None,
        },
    )?;

    // Attachment upload + download
    let png_b64 = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nfakedata");
    let att = s.upload_attachment(
        tid,
        UploadAttachmentRequest {
            name: "shot.png".into(),
            mime: "image/png".into(),
            data_base64: png_b64,
        },
    )?;
    assert!(att.is_image);
    let (loaded, bytes) = s.read_attachment(&att.id)?.unwrap();
    assert_eq!(loaded.name, "shot.png");
    assert_eq!(bytes, b"\x89PNG\r\n\x1a\nfakedata");

    // Clear context resets native_session_id, adds divider, keeps artifacts
    s.clear_task_context(tid).await?;
    assert_eq!(s.store.get_worker(&w.id)?.unwrap().native_session_id, None);
    assert!(s.read_artifact(tid, "spec.md", None)?.is_some());
    let transcript = s.list_task_transcript(tid, None)?;
    assert!(
        transcript
            .iter()
            .any(|e| e.entry_kind.as_deref() == Some("context_cleared"))
    );

    let usage = s.compact_task_context(tid).await?;
    assert!(usage.max_tokens > 0);
    Ok(())
}

#[tokio::test]
async fn permission_cap_and_allow_pattern_and_queue_preserve_on_stop() -> Result<()> {
    let dir = TempDir::new()?;
    let s = open(&dir)?;

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let server = axum::Router::new().fallback(move |body: String| async move {
        tx.send(body.clone()).unwrap();
        if body.contains("slow-turn") {
            tokio::time::sleep(std::time::Duration::from_secs(6)).await;
        }
        (
            axum::http::StatusCode::OK,
            "data: {\"choices\":[{\"delta\":{\"content\":\"done\"}}]}\n\ndata: [DONE]\n\n",
        )
    });
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", socket.local_addr()?);
    tokio::spawn(async move {
        axum::serve(socket, server).await.unwrap();
    });

    let provider = s.create_provider(CreateProviderRequest {
        name: "Mock".into(),
        kind: ProviderKind::OpenAiCompatible,
        base_url: Some(url),
        api_key: "local".into(),
        default_model: "test".into(),
    })?;
    let model = ChatModel {
        runtime: RuntimeKind::ApiProvider,
        model: "test".into(),
        provider_id: Some(provider.id),
        effort: None,
        service_tier: None,
    };

    // Role with ReadOnly max_access caps Full turn access to ReadOnly
    let ro_role = s.store.save_role(
        "work",
        ChatRole {
            id: String::new(),
            name: "Reviewer".into(),
            revision: 0,
            lead: false,
            prompt: "review only".into(),
            model: Some(model.clone()),
            max_access: AccessLevel::ReadOnly,
            avatar_color: None,
        },
    )?;
    // Role with Full max_access allows Full access
    let full_role = s.store.save_role(
        "work",
        ChatRole {
            id: String::new(),
            name: "Builder".into(),
            revision: 0,
            lead: false,
            prompt: "build freely".into(),
            model: Some(model.clone()),
            max_access: AccessLevel::Full,
            avatar_color: None,
        },
    )?;

    let p = s
        .add_workspace_project(NewProject {
            name: Some("app".into()),
            root_path: None,
            create_if_missing: true,
        })
        .await?;
    let tid = &p.chat_id;

    let make_msg = |r: &ChatRole, text: &str, access: AccessLevel, mode: ChatSendMode| GroupMessage {
        text: text.into(),
        responder: Some(ChatRecipient {
            id: r.id.clone(),
            revision: r.revision,
            endpoint: Some(provider.base_url.clone()),
            model: model.clone(),
        }),
        recipients: vec![],
        access,
        skill: None,
        mode,
        references: vec![],
        attachments: vec![],
        quote: None,
        share_confirmed: true,
        handoff: false,
    };

    // 1) Full request to ReadOnly role -> worker gets ReadOnly
    s.group_message(tid, make_msg(&ro_role, "check", AccessLevel::Full, ChatSendMode::Send))
        .await?;
    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv()).await?;
    for _ in 0..80 {
        if s.workspace_snapshot().await?.relays.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    assert_eq!(s.list_workers(tid)?[0].access_level, AccessLevel::ReadOnly);

    // 2) Full request to Full role -> worker gets Full
    s.group_message(
        tid,
        make_msg(&full_role, "slow-turn", AccessLevel::Full, ChatSendMode::Send),
    )
    .await?;
    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), rx.recv()).await?;
    assert!(
        s.list_workers(tid)?
            .iter()
            .any(|w| w.access_level == AccessLevel::Full)
    );

    // 3) Enqueue while running, then manual stop -> queue is PRESERVED!
    s.group_message(
        tid,
        make_msg(
            &full_role,
            "follow-up-queued",
            AccessLevel::Workspace,
            ChatSendMode::Enqueue,
        ),
    )
    .await?;
    assert_eq!(s.list_queue(tid)?.len(), 1);

    s.stop_chat(tid).await?;
    for _ in 0..80 {
        if s.workspace_snapshot().await?.relays.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    let preserved = s.list_queue(tid)?;
    assert_eq!(preserved.len(), 1);
    assert_eq!(preserved[0].text, "follow-up-queued");

    // 4) Permission gate resolved with task_pattern records normalized allow pattern
    let gate = s.store.create_gate(
        tid.clone(),
        None,
        GateKind::PermissionApproval,
        "Codex command approval".into(),
        "cargo test -p lila-core".into(),
        vec![],
        vec!["Approve".into(), "Decline".into()],
        serde_json::json!({ "params": { "command": "cargo test -p lila-core" } }),
    )?;
    s.resolve_gate(
        &gate.id,
        ResolveGateRequest {
            expected_version: gate.version,
            status: GateStatus::Approved,
            decision_option: Some("Approve".into()),
            decision_comment: None,
            allow_scope: Some("task_pattern".into()),
        },
    )
    .await?;
    let patterns = s.store.list_allow_patterns(tid)?;
    assert_eq!(patterns, vec!["cmd:cargo test".to_string()]);
    Ok(())
}
