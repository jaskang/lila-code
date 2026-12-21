use anyhow::Result;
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
async fn legacy_tasks_remain_distinct_topics_after_reopen() -> Result<()> {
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
    db.execute_batch("DELETE FROM tasks WHERE id IN (SELECT chat_id FROM space_projects);
        DROP TABLE group_members; DROP TABLE space_projects; DROP TABLE chat_roles; DROP TABLE spaces;")?;
    drop(db);
    let s = open(&dir)?;
    assert_eq!(
        s.read_artifact(&topic.id, "spec", Some(1))?
            .unwrap()
            .content,
        "before"
    );
    assert_eq!(s.list_gates(Some(&topic.id), true)?[0].id, gate.id);
    let work = s.space_snapshot("work").await?;
    let project = work.projects.iter().find(|a| a.project.id == p.id).unwrap();
    assert_ne!(project.chat_id, topic.id);
    assert!(
        work.tasks
            .iter()
            .any(|t| t.id == topic.id && t.title == "keep me")
    );
    assert!(
        !s.space_snapshot("personal")
            .await?
            .projects
            .iter()
            .any(|a| a.project.id == p.id)
    );
    let personal = s.add_space_project(
        "personal",
        NewProject {
            name: Some("旅行".into()),
            root_path: None,
        },
    )?;
    assert!(personal.managed && std::path::Path::new(&personal.project.root_path).is_dir());
    assert!(
        s.store
            .set_member(&personal.project.id, &work.roles[0].id, true)
            .is_err()
    );
    drop(s);
    let work2 = open(&dir)?.space_snapshot("work").await?;
    assert_eq!(
        work2
            .projects
            .iter()
            .find(|a| a.project.id == p.id)
            .unwrap()
            .chat_id,
        project.chat_id
    );
    Ok(())
}

#[tokio::test]
async fn ordered_public_replies_and_isolated_overview() -> Result<()> {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let server = axum::Router::new().fallback(move |body: String| async move {
        tx.send(body).unwrap();
        "data: {\"choices\":[{\"delta\":{\"content\":\"public-result\"}}]}\n\ndata: [DONE]\n\n"
    });
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", socket.local_addr()?);
    tokio::spawn(async move {
        axum::serve(socket, server).await.unwrap();
    });
    let dir = TempDir::new()?;
    let s = open(&dir)?;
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
    let lead = s.store.roles("work")?.remove(0);
    let role = s.store.save_role(
        "work",
        ChatRole {
            id: String::new(),
            name: "Designer".into(),
            revision: 0,
            lead: false,
            prompt: "private-designer".into(),
            model: Some(model.clone()),
        },
    )?;
    let project = s.add_space_project(
        "work",
        NewProject {
            name: Some("app".into()),
            root_path: None,
        },
    )?;
    let tid = &project.chat_id;
    s.update_whiteboard(
        tid,
        Whiteboard {
            status_note: Some("released".into()),
            ..Default::default()
        },
    )?;
    let request = |roles: Vec<&ChatRole>, share_confirmed| GroupMessage {
        text: "private-chat".into(),
        recipients: roles
            .iter()
            .map(|r| ChatRecipient {
                id: r.id.clone(),
                revision: r.revision,
                endpoint: Some(provider.base_url.clone()),
                model: model.clone(),
            })
            .collect(),
        access: AccessLevel::ReadOnly,
        skill: None,
        share_confirmed,
        handoff: false,
    };
    assert!(
        s.group_message(tid, request(vec![&lead], false))
            .await
            .is_err()
    );
    assert!(
        s.group_message(tid, request(vec![&s.store.roles("personal")?[0]], true))
            .await
            .is_err()
    );
    let mut stale = request(vec![&lead], true);
    stale.recipients[0].endpoint = Some("http://localhost:1".into());
    assert!(s.group_message(tid, stale).await.is_err());
    s.group_message(tid, request(vec![&role, &lead], true))
        .await?;
    let receive = async |rx: &mut tokio::sync::mpsc::UnboundedReceiver<String>| {
        tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv())
            .await
            .unwrap()
            .unwrap()
    };
    assert!(receive(&mut rx).await.contains("private-designer"));
    let second = receive(&mut rx).await;
    assert!(
        second.contains("public-result") && !second.contains("private-designer"),
        "{second}"
    );
    for _ in 0..100 {
        if s.space_snapshot("work").await?.relays.is_empty() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let t = s.list_task_transcript(tid, None)?;
    assert_eq!(t.len(), 3);
    assert_eq!(s.search_public("work", "public-result")?.len(), 1);
    assert!(s.search_public("personal", "public-result")?.is_empty());
    assert!(s.search_public("work", "private-designer")?.is_empty());
    assert!(t.iter().all(|m| !m.text.contains("private-designer")));
    assert!(
        s.list_workers(tid)?
            .iter()
            .all(|w| w.access_level == AccessLevel::ReadOnly)
    );
    assert!(s.store.save_role("work", role.clone()).is_ok());
    assert!(
        s.group_message(tid, request(vec![&role], true))
            .await
            .is_err()
    );
    let overview = s
        .space_snapshot("work")
        .await?
        .projects
        .into_iter()
        .find(|p| p.overview)
        .unwrap();
    let mut req = request(vec![&lead], true);
    req.text = "status".into();
    s.group_message(&overview.chat_id, req).await?;
    let summary = receive(&mut rx).await;
    assert!(
        summary.contains("released")
            && !summary.contains("private-chat")
            && !summary.contains("public-result")
    );
    Ok(())
}

#[tokio::test]
async fn review_pins_version_and_blocks_archive() -> Result<()> {
    let dir = TempDir::new()?;
    let s = open(&dir)?;
    let p = s.add_space_project(
        "work",
        NewProject {
            name: Some("test".into()),
            root_path: None,
        },
    )?;
    let t = s
        .create_task(CreateTaskRequest {
            project_id: p.project.id.clone(),
            title: "topic".into(),
            active_skill: None,
            goal: None,
        })
        .await?;
    let write = |v: &str| {
        s.write_artifact(
            &t.id,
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
        &t.id,
        CreateGateRequest {
            worker_id: None,
            title: "Review".into(),
            summary: "".into(),
            options: vec!["Approve".into(), "Revise".into()],
            artifact_refs: vec!["plan".into()],
        },
    )?;
    write("two")?;
    assert!(
        s.write_artifact_from(
            &t.id,
            WriteArtifactRequest {
                name: "plan".into(),
                content: "edit stale copy".into(),
                author: "human".into(),
                change_summary: None
            },
            Some(1)
        )
        .is_err()
    );
    assert_eq!(s.read_artifact(&t.id, "plan", None)?.unwrap().version, 2);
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
    assert!(archive(&t.id).is_err());
    assert!(s.delete_project(&p.project.id).await.is_err());
    let done = s
        .resolve_gate(
            &g.id,
            ResolveGateRequest {
                expected_version: g.version,
                status: GateStatus::Approved,
                decision_option: Some("Revise".into()),
                decision_comment: None,
            },
        )
        .await?;
    assert_ne!(done.status, GateStatus::Approved);
    archive(&t.id)?;
    assert!(archive(&p.chat_id).is_err());
    assert!(s.delete_task(&p.chat_id).await.is_err());
    s.delete_project(&p.project.id).await?;
    assert!(s.list_recent_events(&t.id, 100)?.is_empty());
    assert!(std::path::Path::new(&p.project.root_path).exists());
    Ok(())
}

#[tokio::test]
async fn cancel_skips_later_calls_and_retry_starts_at_failed_member() -> Result<()> {
    let dir = TempDir::new()?;
    let s = open(&dir)?;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let server = axum::Router::new().fallback(move |body: String| async move {
        tx.send(body.clone()).unwrap();
        if body.contains("delay-request") {
            tokio::time::sleep(std::time::Duration::from_secs(8)).await;
        }
        if body.contains("fail-second") {
            return (axum::http::StatusCode::BAD_REQUEST, "invalid");
        }
        (
            axum::http::StatusCode::OK,
            "data: {\"choices\":[{\"delta\":{\"content\":\"first-done\"}}]}\n\ndata: [DONE]\n\n",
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
    let lead = s.store.roles("work")?.remove(0);
    let role = s.store.save_role(
        "work",
        ChatRole {
            id: String::new(),
            name: "QA".into(),
            revision: 0,
            lead: false,
            prompt: "fail-second".into(),
            model: None,
        },
    )?;
    let tid = s
        .add_space_project(
            "work",
            NewProject {
                name: Some("app".into()),
                root_path: None,
            },
        )?
        .chat_id;
    let request = |text: &str| GroupMessage {
        text: text.into(),
        recipients: [&lead, &role]
            .iter()
            .map(|r| ChatRecipient {
                id: r.id.clone(),
                revision: r.revision,
                endpoint: Some(provider.base_url.clone()),
                model: model.clone(),
            })
            .collect(),
        access: AccessLevel::ReadOnly,
        skill: None,
        share_confirmed: true,
        handoff: false,
    };
    let wait = async || -> Result<SpaceSnapshot> {
        for _ in 0..100 {
            let state = s.space_snapshot("work").await?;
            if state.relays.is_empty() && state.activity.get(&tid) != Some(&WorkerStatus::Running) {
                return Ok(state);
            }
            tokio::time::sleep(std::time::Duration::from_millis(15)).await;
        }
        anyhow::bail!("relay timed out")
    };
    s.group_message(&tid, request("first")).await?;
    let state = wait().await?;
    assert_eq!(state.failures[&tid].remaining, vec![role.id.clone()]);
    assert!(rx.try_recv()?.contains("first"));
    assert!(rx.try_recv()?.contains("fail-second"));
    s.group_message(&tid, request("delay-request")).await?;
    tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv()).await?;
    assert!(s.group_message(&tid, request("duplicate")).await.is_err());
    s.stop_chat(&tid).await?;
    assert!(wait().await?.failures.is_empty());
    assert!(rx.try_recv().is_err());
    Ok(())
}
