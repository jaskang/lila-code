use super::*;
use lila_protocol::{
    AccessLevel, AttachmentRef, ChatModel, ChatRecipient, ChatRole, ChatSendMode, GroupMessage,
    MessageQuote, QueuedMessage, RelayProgress,
};
use tokio::sync::watch;

pub(super) struct Relay {
    pub progress: RelayProgress,
    pub cancel: watch::Sender<bool>,
    pub manual_stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub allows_delegation: bool,
    pub endpoints: HashMap<String, String>,
}

struct TurnPayload {
    text: String,
    role: ChatRole,
    model: ChatModel,
    effective_access: AccessLevel,
    skill: Option<String>,
    references: Vec<String>,
    attachments: Vec<(AttachmentRef, String)>,
    quote: Option<MessageQuote>,
    endpoints: HashMap<String, String>,
}

impl CoreService {
    fn relay_changed(&self, id: &str, progress: Option<RelayProgress>, error: Option<String>) {
        let _ = self.emit(
            Some(id.into()),
            CoreEvent::RelayChanged {
                task_id: id.into(),
                progress,
                error,
            },
        );
    }

    fn queue_changed(&self, id: &str) {
        let _ = self.emit(
            Some(id.into()),
            CoreEvent::QueueChanged {
                task_id: id.into(),
            },
        );
    }

    pub async fn stop_chat(&self, id: &str) -> Result<()> {
        let worker_ids = {
            let jobs = self.relays.lock().unwrap();
            let job = jobs.get(id).ok_or_else(|| anyhow!("本轮已结束"))?;
            job.manual_stop
                .store(true, std::sync::atomic::Ordering::SeqCst);
            job.cancel.send_replace(true);
            job.progress.worker_id.clone()
        };
        if let Some(wid) = worker_ids {
            let _ = self.interrupt_worker(&wid).await;
        }
        Ok(())
    }

    pub(crate) fn delegation_allowed(&self, id: &str) -> bool {
        self.relays
            .lock()
            .unwrap()
            .get(id)
            .is_some_and(|job| job.allows_delegation)
    }

    fn is_task_busy(&self, id: &str) -> Result<bool> {
        let has_relay = self.relays.lock().unwrap().contains_key(id);
        if has_relay {
            return Ok(true);
        }
        Ok(self.list_workers(id)?.iter().any(|w| {
            matches!(
                w.status,
                WorkerStatus::Running | WorkerStatus::Starting | WorkerStatus::WaitingApproval
            )
        }))
    }

    fn validate_responder(
        &self,
        recipient: &ChatRecipient,
        req_access: AccessLevel,
    ) -> Result<(ChatRole, AccessLevel, HashMap<String, String>)> {
        let roles = self.store.global_roles()?;
        let role = roles
            .iter()
            .find(|r| r.id == recipient.id)
            .ok_or_else(|| anyhow!("角色不存在"))?
            .clone();
        if role.revision != recipient.revision {
            bail!("角色配置已更新，请刷新后重试");
        }
        if let Some(configured) = &role.model {
            if configured != &recipient.model {
                bail!("角色模型已更新，请刷新后重试");
            }
        }
        if recipient.model.model.trim().is_empty() {
            bail!("请先选择模型");
        }
        let mut endpoints = HashMap::new();
        if recipient.model.runtime == RuntimeKind::ApiProvider {
            let pid = recipient
                .model
                .provider_id
                .as_deref()
                .ok_or_else(|| anyhow!("请选择服务商"))?;
            if let Some(ep) = &recipient.endpoint {
                endpoints.insert(pid.to_string(), ep.clone());
            }
        }
        let effective_access = req_access.min(role.max_access);
        Ok((role, effective_access, endpoints))
    }

    pub async fn group_message(self: &Arc<Self>, id: &str, req: GroupMessage) -> Result<()> {
        let task = self
            .store
            .get_task(id)?
            .ok_or_else(|| anyhow!("任务不存在"))?;
        if task.status == TaskStatus::Archived {
            bail!("请先恢复已归档任务");
        }
        if req.text.trim().is_empty() && req.attachments.is_empty() {
            bail!("请输入消息内容或添加附件");
        }
        let responder = req
            .resolved_responder()
            .cloned()
            .ok_or_else(|| anyhow!("请选择响应角色"))?;

        let (role, effective_access, endpoints) = self.validate_responder(&responder, req.access)?;
        let attachments = self.store.list_attachments_by_ids(id, &req.attachments)?;

        match req.mode {
            ChatSendMode::Steer => {
                return self
                    .steer_active_turn(
                        &task,
                        &req.text,
                        &req.references,
                        &attachments,
                        req.quote.as_ref(),
                    )
                    .await;
            }
            ChatSendMode::Enqueue => {
                let item = QueuedMessage {
                    id: Uuid::new_v4().to_string(),
                    task_id: id.to_string(),
                    text: req.text,
                    responder,
                    access: req.access,
                    skill: req.skill,
                    references: req.references,
                    attachments: attachments.into_iter().map(|(a, _)| a).collect(),
                    quote: req.quote,
                    created_at: chrono::Utc::now(),
                };
                self.store.enqueue_message(&item)?;
                self.queue_changed(id);
                if !self.is_task_busy(id)? {
                    if let Some(head) = self.store.pop_queue_head(id)? {
                        self.queue_changed(id);
                        return self.start_queued_turn(task, head).await;
                    }
                }
                return Ok(());
            }
            ChatSendMode::Send => {}
        }

        let payload = TurnPayload {
            text: req.text,
            role,
            model: responder.model,
            effective_access,
            skill: req.skill,
            references: req.references,
            attachments,
            quote: req.quote,
            endpoints,
        };
        self.start_turn(task, payload).await
    }

    pub fn list_queue(&self, task_id: &str) -> Result<Vec<QueuedMessage>> {
        self.store.list_queue(task_id)
    }

    pub fn delete_queue_item(&self, task_id: &str, item_id: &str) -> Result<()> {
        if !self.store.delete_queue_item(task_id, item_id)? {
            bail!("排队消息不存在");
        }
        self.queue_changed(task_id);
        Ok(())
    }

    pub async fn send_queue_item(self: &Arc<Self>, task_id: &str, item_id: &str) -> Result<()> {
        let task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("任务不存在"))?;
        if self.is_task_busy(task_id)? {
            bail!("任务正在执行中，请等待本轮结束");
        }
        let item = self
            .store
            .take_queue_item(task_id, item_id)?
            .ok_or_else(|| anyhow!("排队消息不存在"))?;
        self.queue_changed(task_id);
        self.start_queued_turn(task, item).await
    }

    async fn start_queued_turn(self: &Arc<Self>, task: Task, item: QueuedMessage) -> Result<()> {
        let (role, effective_access, endpoints) =
            self.validate_responder(&item.responder, item.access)?;
        let att_ids: Vec<String> = item.attachments.iter().map(|a| a.id.clone()).collect();
        let attachments = self.store.list_attachments_by_ids(&task.id, &att_ids)?;
        let payload = TurnPayload {
            text: item.text,
            role,
            model: item.responder.model,
            effective_access,
            skill: item.skill,
            references: item.references,
            attachments,
            quote: item.quote,
            endpoints,
        };
        self.start_turn(task, payload).await
    }

    async fn steer_active_turn(
        self: &Arc<Self>,
        task: &Task,
        text: &str,
        references: &[String],
        attachments: &[(AttachmentRef, String)],
        quote: Option<&MessageQuote>,
    ) -> Result<()> {
        let active_wid = {
            let jobs = self.relays.lock().unwrap();
            jobs.get(&task.id).and_then(|j| j.progress.worker_id.clone())
        }
        .or_else(|| {
            self.list_workers(&task.id)
                .ok()
                .and_then(|ws| {
                    ws.into_iter()
                        .find(|w| w.status == WorkerStatus::Running)
                        .map(|w| w.id)
                })
        })
        .ok_or_else(|| anyhow!("当前没有运行中的响应者"))?;

        let prompt = self.format_turn_input(text, references, attachments, quote);
        let meta = build_user_meta(None, references, attachments, quote, None);
        if !meta.is_null() {
            self.emit(
                Some(task.id.clone()),
                CoreEvent::UserMessageMeta {
                    task_id: task.id.clone(),
                    worker_id: active_wid.clone(),
                    text: text.to_string(),
                    metadata: meta,
                },
            )?;
            self.dispatch_prompt(&active_wid, &prompt, None, true, PromptOverrides::default())
                .await
        } else {
            self.dispatch_prompt(
                &active_wid,
                &prompt,
                Some(text),
                true,
                PromptOverrides::default(),
            )
            .await
        }
    }

    async fn start_turn(self: &Arc<Self>, task: Task, payload: TurnPayload) -> Result<()> {
        let tid = task.id.clone();
        let (cancel, rx) = watch::channel(false);
        let manual_stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let progress = RelayProgress {
            names: vec![payload.role.name.clone()],
            index: 0,
            worker_id: None,
        };

        {
            let mut jobs = self.relays.lock().unwrap();
            if jobs.contains_key(&tid)
                || self.list_workers(&tid)?.iter().any(|w| {
                    matches!(
                        w.status,
                        WorkerStatus::Running
                            | WorkerStatus::Starting
                            | WorkerStatus::WaitingApproval
                    )
                })
            {
                bail!("任务正在执行中，可加入待发送队列或立即补充");
            }
            if !payload.role.lead {
                let _ = self.store.set_member(&task.project_id, &payload.role.id, true);
            }
            self.store.record_failure(&tid, None)?;
            jobs.insert(
                tid.clone(),
                Relay {
                    progress: progress.clone(),
                    cancel,
                    manual_stop: manual_stop.clone(),
                    endpoints: payload.endpoints.clone(),
                    allows_delegation: true,
                },
            );
        }

        self.relay_changed(&tid, Some(progress), None);

        let svc = self.clone();
        tokio::spawn(async move {
            let mut current_payload = Some(payload);
            let mut current_rx = rx;
            let mut current_manual_stop = manual_stop;

            while let Some(turn) = current_payload.take() {
                let role_name = turn.role.name.clone();
                let role_id = turn.role.id.clone();
                let text_backup = turn.text.clone();
                let skill_backup = turn.skill.clone();
                let access_backup = turn.effective_access;

                let result = svc
                    .execute_single_turn(&task, turn, &mut current_rx)
                    .await;

                let was_manual_stop =
                    current_manual_stop.load(std::sync::atomic::Ordering::SeqCst);

                match result {
                    Ok(()) if !was_manual_stop => {
                        // Normal completion: automatically drain next queued item if any
                        if let Ok(Some(next_item)) = svc.store.pop_queue_head(&task.id) {
                            svc.queue_changed(&task.id);
                            match svc.validate_responder(&next_item.responder, next_item.access) {
                                Ok((next_role, next_access, next_endpoints)) => {
                                    let att_ids: Vec<String> = next_item
                                        .attachments
                                        .iter()
                                        .map(|a| a.id.clone())
                                        .collect();
                                    let next_atts = svc
                                        .store
                                        .list_attachments_by_ids(&task.id, &att_ids)
                                        .unwrap_or_default();
                                    if !next_role.lead {
                                        let _ = svc.store.set_member(
                                            &task.project_id,
                                            &next_role.id,
                                            true,
                                        );
                                    }
                                    let (next_cancel, next_rx) = watch::channel(false);
                                    let next_manual =
                                        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                                    let next_progress = RelayProgress {
                                        names: vec![next_role.name.clone()],
                                        index: 0,
                                        worker_id: None,
                                    };
                                    {
                                        let mut jobs = svc.relays.lock().unwrap();
                                        jobs.insert(
                                            task.id.clone(),
                                            Relay {
                                                progress: next_progress.clone(),
                                                cancel: next_cancel,
                                                manual_stop: next_manual.clone(),
                                                endpoints: next_endpoints.clone(),
                                                allows_delegation: true,
                                            },
                                        );
                                    }
                                    svc.relay_changed(&task.id, Some(next_progress), None);
                                    current_rx = next_rx;
                                    current_manual_stop = next_manual;
                                    current_payload = Some(TurnPayload {
                                        text: next_item.text,
                                        role: next_role,
                                        model: next_item.responder.model,
                                        effective_access: next_access,
                                        skill: next_item.skill,
                                        references: next_item.references,
                                        attachments: next_atts,
                                        quote: next_item.quote,
                                        endpoints: next_endpoints,
                                    });
                                    continue;
                                }
                                Err(err) => {
                                    let mut jobs = svc.relays.lock().unwrap();
                                    jobs.remove(&task.id);
                                    svc.relay_changed(
                                        &task.id,
                                        None,
                                        Some(format!("排队消息执行失败：{err}")),
                                    );
                                    break;
                                }
                            }
                        }
                        let mut jobs = svc.relays.lock().unwrap();
                        jobs.remove(&task.id);
                        svc.relay_changed(&task.id, None, None);
                    }
                    Ok(()) => {
                        // Manual stop: preserve queue for user decision
                        let mut jobs = svc.relays.lock().unwrap();
                        jobs.remove(&task.id);
                        svc.relay_changed(&task.id, None, None);
                    }
                    Err(err) => {
                        let mut jobs = svc.relays.lock().unwrap();
                        jobs.remove(&task.id);
                        let failed = lila_protocol::RelayFailure {
                            message: format!("{role_name} · {err}"),
                            remaining: vec![role_id],
                            text: text_backup,
                            skill: skill_backup,
                            access: access_backup,
                        };
                        if let Err(e) = svc.store.record_failure(&task.id, Some(&failed)) {
                            warn!("saving failed turn: {e}");
                        }
                        svc.relay_changed(&task.id, None, Some(err.to_string()));
                    }
                }
            }
        });

        Ok(())
    }

    pub(super) fn public_messages(&self, tid: &str) -> Result<Vec<(String, String)>> {
        let workers = self
            .list_workers(tid)?
            .into_iter()
            .filter(|w| w.parent_worker_id.is_none())
            .map(|w| (w.id, w.title))
            .collect::<HashMap<_, _>>();
        Ok(self
            .list_task_transcript(tid, None)?
            .into_iter()
            .filter(|m| {
                !m.is_tool
                    && !m.is_error
                    && !m.is_thought
                    && matches!(m.role.as_str(), "user" | "assistant" | "agent")
            })
            .filter_map(|msg| {
                let from = if msg.role == "user" {
                    "用户".to_string()
                } else {
                    workers.get(&msg.worker_id)?.clone()
                };
                Some((from, msg.text))
            })
            .collect())
    }

    fn recent_context_after_clear(&self, tid: &str) -> Result<String> {
        let entries = self.list_task_transcript(tid, None)?;
        let start_idx = entries
            .iter()
            .rposition(|e| e.entry_kind.as_deref() == Some("context_cleared"))
            .map(|i| i + 1)
            .unwrap_or(0);
        let workers = self
            .list_workers(tid)?
            .into_iter()
            .filter(|w| w.parent_worker_id.is_none())
            .map(|w| (w.id, w.title))
            .collect::<HashMap<_, _>>();

        let mut left = 10000usize;
        let mut lines = vec![];
        for msg in entries[start_idx..].iter().rev() {
            if msg.is_tool
                || msg.is_error
                || msg.is_thought
                || !matches!(msg.role.as_str(), "user" | "assistant" | "agent")
            {
                continue;
            }
            let from = if msg.role == "user" {
                "用户"
            } else {
                workers
                    .get(&msg.worker_id)
                    .map(String::as_str)
                    .unwrap_or("助手")
            };
            let text = msg.text.chars().take(left.min(4000)).collect::<String>();
            left = left.saturating_sub(text.chars().count());
            lines.push(serde_json::json!({ "from": from, "text": text }));
            if lines.len() == 20 || left == 0 {
                break;
            }
        }
        lines.reverse();
        Ok(serde_json::to_string(&lines)?)
    }

    fn format_turn_input(
        &self,
        text: &str,
        references: &[String],
        attachments: &[(AttachmentRef, String)],
        quote: Option<&MessageQuote>,
    ) -> String {
        let mut parts = Vec::new();
        if let Some(q) = quote {
            parts.push(format!("引用（{}）：\n> {}", q.author, q.excerpt));
        }
        if !references.is_empty() {
            parts.push(format!("引用文件/文档：{}", references.join(", ")));
        }
        if !attachments.is_empty() {
            let files: Vec<String> = attachments
                .iter()
                .map(|(a, rel)| {
                    let abs = self.config.data_dir.join(rel);
                    format!("{} ({}, path={})", a.name, a.mime, abs.display())
                })
                .collect();
            parts.push(format!("附件：\n- {}", files.join("\n- ")));
        }
        if !text.trim().is_empty() {
            parts.push(text.to_string());
        }
        parts.join("\n\n")
    }

    async fn chat_worker(
        self: &Arc<Self>,
        task: &Task,
        role: &ChatRole,
        model: &ChatModel,
        access: AccessLevel,
    ) -> Result<WorkerSession> {
        let key = format!(
            "chat:{}:{}:{}:{}",
            role.id,
            role.revision,
            model.effort.as_deref().unwrap_or(""),
            model.service_tier.as_deref().unwrap_or("")
        );
        let workers = self.list_workers(&task.id)?;
        let mut idle = vec![];
        for w in workers {
            if w.profile_id.starts_with("chat:") && self.is_worker_active(&w.id).await {
                if model.runtime != RuntimeKind::ApiProvider
                    && w.status == WorkerStatus::Idle
                    && w.profile_id == key
                    && w.model == model.model
                    && w.runtime == model.runtime
                    && w.access_level == access
                {
                    return Ok(w);
                }
                if matches!(w.status, WorkerStatus::Idle | WorkerStatus::Failed) {
                    idle.push(w);
                }
            }
        }
        idle.sort_by_key(|w| w.updated_at);
        let mut count = idle.len();
        for w in idle {
            if count >= self.config.max_workers_per_task
                || w.runtime == RuntimeKind::ApiProvider
                || w.status == WorkerStatus::Failed
            {
                self.close_worker(&w.id).await?;
                count -= 1;
            }
        }
        self.spawn_worker(
            &task.id,
            SpawnWorkerRequest {
                profile_id: Some(key),
                title: Some(role.name.clone()),
                access_level: Some(access),
                runtime: Some(model.runtime),
                model: Some(model.model.clone()),
                effort: model.effort.clone(),
                service_tier: model.service_tier.clone(),
                provider_id: model.provider_id.clone(),
                initial_prompt: None,
                mode: None,
                parent_worker_id: None,
                resume_native_session_id: None,
            },
        )
        .await
    }

    async fn execute_single_turn(
        self: &Arc<Self>,
        task: &Task,
        turn: TurnPayload,
        cancel: &mut watch::Receiver<bool>,
    ) -> Result<()> {
        if *cancel.borrow() {
            return Ok(());
        }
        let tid = &task.id;
        let context = self.recent_context_after_clear(tid)?;
        let worker = self
            .chat_worker(task, &turn.role, &turn.model, turn.effective_access)
            .await?;
        if *cancel.borrow() {
            return Ok(());
        }

        let wid = worker.id.clone();
        let progress = RelayProgress {
            names: vec![turn.role.name.clone()],
            index: 0,
            worker_id: Some(wid.clone()),
        };
        if let Some(job) = self.relays.lock().unwrap().get_mut(tid) {
            job.progress = progress.clone();
        }
        self.relay_changed(tid, Some(progress), None);

        let mut events = self.subscribe_events();

        let public_display = if let Some(skill) = &turn.skill {
            if turn.text.trim().is_empty() {
                format!("/{skill}")
            } else {
                format!("/{skill} {}", turn.text)
            }
        } else {
            turn.text.clone()
        };

        let raw_goal = match &turn.skill {
            Some(skill) => format!("/{skill} {}", turn.text),
            None => turn.text.clone(),
        };
        let expanded_goal = self.expand_skill_prompt(task, &raw_goal);
        let formatted_input = self.format_turn_input(
            &expanded_goal,
            &turn.references,
            &turn.attachments,
            turn.quote.as_ref(),
        );

        let prompt = format!(
            "你在 Lila Code 中扮演角色「{}」。{}\n仅代表自己回答，如需多角色协作可通过内置 `lila` MCP 工具调度。近期对话仅供参考。\n近期公开消息：{context}\n当前用户请求：\n{formatted_input}",
            turn.role.name, turn.role.prompt
        );

        let user_meta = build_user_meta(
            (!turn.role.lead).then_some(turn.role.name.as_str()),
            &turn.references,
            &turn.attachments,
            turn.quote.as_ref(),
            turn.skill.as_deref(),
        );
        if !user_meta.is_null() {
            self.emit(
                Some(task.id.clone()),
                CoreEvent::UserMessageMeta {
                    task_id: task.id.clone(),
                    worker_id: wid.clone(),
                    text: public_display,
                    metadata: user_meta,
                },
            )?;
            self.dispatch_prompt(&wid, &prompt, None, false, PromptOverrides::default())
                .await?;
        } else {
            self.dispatch_prompt(
                &wid,
                &prompt,
                Some(&public_display),
                false,
                PromptOverrides::default(),
            )
            .await?;
        }

        loop {
            let event = tokio::select! {
                _ = cancel.changed() => {
                    for w in self.list_workers(tid)? {
                        if (w.id == wid || w.parent_worker_id.is_some())
                            && matches!(w.status, WorkerStatus::Running | WorkerStatus::WaitingApproval) {
                            let _ = self.interrupt_worker(&w.id).await;
                        }
                    }
                    return Ok(());
                }
                event = events.recv() => event?,
            };
            match event.payload {
                CoreEvent::WorkerTurnCompleted {
                    worker_id, summary, ..
                } if worker_id == wid => match summary.as_deref() {
                    Some("cancelled" | "interrupted") => return Ok(()),
                    None | Some("completed" | "end_turn" | "stop") => break,
                    Some(status) => bail!("{} 未完成（{status}）", turn.role.name),
                },
                CoreEvent::WorkerError {
                    worker_id, message, ..
                } if worker_id == wid => bail!("{message}"),
                CoreEvent::WorkerStatusChanged {
                    worker_id,
                    status: WorkerStatus::Failed | WorkerStatus::Closed,
                    ..
                } if worker_id == wid => bail!("{} 已断开", turn.role.name),
                _ => {}
            }
        }
        Ok(())
    }
}

fn build_user_meta(
    responder_name: Option<&str>,
    references: &[String],
    attachments: &[(AttachmentRef, String)],
    quote: Option<&MessageQuote>,
    skill: Option<&str>,
) -> Value {
    if responder_name.is_none()
        && references.is_empty()
        && attachments.is_empty()
        && quote.is_none()
        && skill.is_none()
    {
        return Value::Null;
    }
    let atts: Vec<&AttachmentRef> = attachments.iter().map(|(a, _)| a).collect();
    serde_json::json!({
        "responder": responder_name,
        "references": references,
        "attachments": atts,
        "quote": quote,
        "skill": skill,
    })
}
