use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Result, anyhow};
use lila_protocol::{
    AgentProfile, ArtifactDiffResponse, ArtifactSummary, ArtifactVersion, CoreEvent,
    CreateGateRequest, CreateProjectRequest, CreateProviderRequest, CreateTaskRequest,
    EventEnvelope, GateKind, GateStatus, GitDiffResponse, HealthResponse, HumanGate,
    LocalAgentStatus, ModelProviderView, Project, ProviderTestResult, QuotaSnapshot,
    ResolveGateRequest, RuntimeKind, RuntimePathsRequest, RuntimePathsResponse, SkillSummary,
    SpawnWorkerRequest, Task, TaskStatus, UpdateProviderRequest, UpsertProfileRequest, UsageRange,
    UsageSummary, Whiteboard, WorkerSession, WorkerStatus, WriteArtifactRequest,
};
use serde_json::Value;
use tokio::sync::{Mutex, RwLock, broadcast, mpsc, oneshot};
use tracing::{info, warn};

use crate::config::CoreConfig;
use crate::git;
use crate::local_agents;
use crate::quota::QuotaCollector;
use crate::runtime::agy::AgyAcpSession;
use crate::runtime::api_provider::{ApiProviderSession, test_provider};
use crate::runtime::codex::CodexAppServerSession;
use crate::runtime::{
    ApprovalDecision, McpServerSpec, RuntimeEvent, RuntimeSession, SessionLaunchSpec,
};
use crate::skills::SkillRegistry;
use crate::store::Store;

pub trait NotificationSink: Send + Sync {
    fn notify(&self, title: &str, body: &str, task_id: Option<&str>);
}

pub struct TracingNotificationSink;

impl NotificationSink for TracingNotificationSink {
    fn notify(&self, title: &str, body: &str, task_id: Option<&str>) {
        info!(task_id = ?task_id, "[NOTIFY] {title}: {body}");
    }
}

struct PendingRuntimeApproval {
    worker_id: String,
    runtime_request_id: String,
}

pub struct CoreService {
    pub config: CoreConfig,
    pub store: Arc<Store>,
    agy_bin: RwLock<String>,
    codex_bin: RwLock<String>,
    skills: SkillRegistry,
    quota_cache: RwLock<Option<QuotaSnapshot>>,
    local_agents_cache: RwLock<Option<Vec<LocalAgentStatus>>>,
    events_tx: broadcast::Sender<EventEnvelope>,
    active_workers: Mutex<HashMap<String, Arc<dyn RuntimeSession>>>,
    runtime_approvals: Mutex<HashMap<String, PendingRuntimeApproval>>,
    gate_waiters: Mutex<HashMap<String, oneshot::Sender<HumanGate>>>,
    notifier: Arc<dyn NotificationSink>,
}

impl CoreService {
    pub fn new(config: CoreConfig, store: Store) -> Arc<Self> {
        let (events_tx, _) = broadcast::channel(1024);
        let skills = SkillRegistry::new(config.builtin_skills_dir.clone());
        let agy_bin = store
            .get_kv("runtime.agy_bin")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| config.agy_bin.clone());
        let codex_bin = store
            .get_kv("runtime.codex_bin")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| config.codex_bin.clone());

        Arc::new(Self {
            config,
            store: Arc::new(store),
            agy_bin: RwLock::new(agy_bin),
            codex_bin: RwLock::new(codex_bin),
            skills,
            quota_cache: RwLock::new(None),
            local_agents_cache: RwLock::new(None),
            events_tx,
            active_workers: Mutex::new(HashMap::new()),
            runtime_approvals: Mutex::new(HashMap::new()),
            gate_waiters: Mutex::new(HashMap::new()),
            notifier: Arc::new(TracingNotificationSink),
        })
    }

    pub async fn is_worker_active(&self, worker_id: &str) -> bool {
        self.active_workers.lock().await.contains_key(worker_id)
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<EventEnvelope> {
        self.events_tx.subscribe()
    }

    fn emit(&self, task_id: Option<String>, payload: CoreEvent) -> Result<EventEnvelope> {
        let env = self.store.append_event(task_id, payload)?;
        let _ = self.events_tx.send(env.clone());
        Ok(env)
    }

    pub async fn health(&self) -> Result<HealthResponse> {
        Ok(HealthResponse {
            status: "ok".to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            latest_seq: self.store.latest_seq()?,
            active_workers: self.active_workers.lock().await.len(),
        })
    }

    pub async fn list_profiles(&self) -> Vec<AgentProfile> {
        self.store.list_profiles().unwrap_or_default()
    }

    pub async fn get_profile(&self, profile_id: &str) -> Option<AgentProfile> {
        self.store.get_profile(profile_id).ok().flatten()
    }

    pub fn upsert_profile(&self, req: UpsertProfileRequest) -> Result<AgentProfile> {
        self.store.upsert_profile(AgentProfile {
            id: req.id,
            display_name: req.display_name,
            runtime: req.runtime,
            provider_id: req.provider_id,
            model: req.model,
            effort: req.effort,
            mode: req.mode,
            default_access: req.default_access,
            description: req.description,
        })
    }

    pub fn delete_profile(&self, profile_id: &str) -> Result<()> {
        self.store.delete_profile(profile_id)
    }

    pub fn list_providers(&self) -> Result<Vec<ModelProviderView>> {
        self.store.list_providers()
    }

    pub fn create_provider(&self, req: CreateProviderRequest) -> Result<ModelProviderView> {
        let base_url = req
            .base_url
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| req.kind.default_base_url().to_string());
        let view = self.store.create_provider(
            req.name.clone(),
            req.kind,
            base_url,
            req.api_key,
            req.default_model.clone(),
        )?;
        // Also auto-create a matching direct-chat AgentProfile so users can pick it immediately in Composer
        let profile_id = format!("provider-{}", &view.id[..8.min(view.id.len())]);
        let _ = self.store.upsert_profile(AgentProfile {
            id: profile_id,
            display_name: view.name.clone(),
            runtime: RuntimeKind::ApiProvider,
            provider_id: Some(view.id.clone()),
            model: view.default_model.clone(),
            effort: None,
            mode: None,
            default_access: lila_protocol::AccessLevel::ReadOnly,
            description: format!("直连模型服务商 {} ({})", view.name, view.default_model),
        });
        Ok(view)
    }

    pub fn update_provider(
        &self,
        provider_id: &str,
        req: UpdateProviderRequest,
    ) -> Result<ModelProviderView> {
        self.store.update_provider(
            provider_id,
            req.name,
            req.base_url,
            req.api_key,
            req.default_model,
            req.enabled,
        )
    }

    pub fn delete_provider(&self, provider_id: &str) -> Result<()> {
        let profile_id = format!("provider-{}", &provider_id[..8.min(provider_id.len())]);
        let _ = self.store.delete_profile(&profile_id);
        self.store.delete_provider(provider_id)
    }

    pub async fn test_model_provider(&self, provider_id: &str) -> Result<ProviderTestResult> {
        let creds = self
            .store
            .get_provider_credentials(provider_id, None)?
            .ok_or_else(|| anyhow!("provider not found: {provider_id}"))?;
        Ok(test_provider(&creds).await)
    }

    pub async fn get_local_agents(&self, force_refresh: bool) -> Vec<LocalAgentStatus> {
        if !force_refresh {
            if let Some(cached) = self.local_agents_cache.read().await.clone() {
                return cached;
            }
        }
        let agy_bin = self.agy_bin.read().await.clone();
        let codex_bin = self.codex_bin.read().await.clone();
        let statuses = local_agents::probe_all(&agy_bin, &codex_bin).await;
        *self.local_agents_cache.write().await = Some(statuses.clone());
        statuses
    }

    pub async fn get_runtime_paths(&self) -> RuntimePathsResponse {
        RuntimePathsResponse {
            agy_bin: self.agy_bin.read().await.clone(),
            codex_bin: self.codex_bin.read().await.clone(),
            data_dir: self.config.data_dir.to_string_lossy().to_string(),
        }
    }

    pub async fn update_runtime_paths(&self, req: RuntimePathsRequest) -> Result<RuntimePathsResponse> {
        if let Some(agy) = req.agy_bin.filter(|s| !s.trim().is_empty()) {
            self.store.set_kv("runtime.agy_bin", &agy)?;
            *self.agy_bin.write().await = agy;
        }
        if let Some(codex) = req.codex_bin.filter(|s| !s.trim().is_empty()) {
            self.store.set_kv("runtime.codex_bin", &codex)?;
            *self.codex_bin.write().await = codex;
        }
        *self.local_agents_cache.write().await = None;
        *self.quota_cache.write().await = None;
        Ok(self.get_runtime_paths().await)
    }

    pub fn summarize_usage(&self, range: UsageRange) -> Result<UsageSummary> {
        self.store.summarize_usage(range)
    }

    pub async fn get_quota(&self, force_refresh: bool) -> QuotaSnapshot {
        if !force_refresh {
            if let Some(cached) = self.quota_cache.read().await.clone() {
                return cached;
            }
        }
        let agy_bin = self.agy_bin.read().await.clone();
        let codex_bin = self.codex_bin.read().await.clone();
        let collector = QuotaCollector::new(agy_bin, codex_bin);
        let snapshot = collector.collect().await;
        *self.quota_cache.write().await = Some(snapshot.clone());
        let _ = self.emit(
            None,
            CoreEvent::QuotaUpdated {
                snapshot: snapshot.clone(),
            },
        );
        snapshot
    }

    pub fn list_skills(&self, project_id: Option<&str>) -> Result<Vec<SkillSummary>> {
        let repo_root = match project_id {
            Some(pid) => self
                .store
                .get_project(pid)?
                .map(|p| PathBuf::from(p.root_path)),
            None => None,
        };
        Ok(self.skills.discover(repo_root.as_deref()))
    }

    pub fn create_project(&self, req: CreateProjectRequest) -> Result<Project> {
        let path = PathBuf::from(&req.root_path);
        let name = req.name.unwrap_or_else(|| {
            path.file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "project".to_string())
        });
        let lead = req
            .default_lead_profile
            .unwrap_or_else(|| "neon-architect".to_string());
        self.store.create_project(name, req.root_path, lead)
    }

    pub fn list_projects(&self) -> Result<Vec<Project>> {
        self.store.list_projects()
    }

    pub async fn create_task(&self, req: CreateTaskRequest) -> Result<Task> {
        let project = self
            .store
            .get_project(&req.project_id)?
            .ok_or_else(|| anyhow!("project not found: {}", req.project_id))?;
        let branch = git::current_branch(Path::new(&project.root_path)).await;
        let wb = Whiteboard {
            goal: req.goal,
            ..Whiteboard::default()
        };
        let task = self.store.create_task(
            project.id.clone(),
            req.title.clone(),
            project.root_path,
            branch,
            req.active_skill,
            wb,
        )?;
        let _ = self.emit(
            Some(task.id.clone()),
            CoreEvent::TaskCreated {
                task_id: task.id.clone(),
                project_id: task.project_id.clone(),
                title: task.title.clone(),
            },
        );
        Ok(task)
    }

    pub fn list_tasks(&self, project_id: Option<&str>) -> Result<Vec<Task>> {
        self.store.list_tasks(project_id)
    }

    pub fn get_task(&self, task_id: &str) -> Result<Option<Task>> {
        self.store.get_task(task_id)
    }

    pub fn update_whiteboard(&self, task_id: &str, whiteboard: Whiteboard) -> Result<Task> {
        let task = self.store.update_task_whiteboard(task_id, whiteboard)?;
        let _ = self.emit(
            Some(task.id.clone()),
            CoreEvent::TaskUpdated {
                task_id: task.id.clone(),
                status: task.status,
                whiteboard: task.whiteboard.clone(),
            },
        );
        Ok(task)
    }

    pub async fn task_git_diff(&self, task_id: &str) -> Result<GitDiffResponse> {
        let task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("task not found: {task_id}"))?;
        git::workspace_diff(Path::new(&task.workspace_path)).await
    }

    pub async fn spawn_worker(
        self: &Arc<Self>,
        task_id: &str,
        req: SpawnWorkerRequest,
    ) -> Result<WorkerSession> {
        let task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("task not found: {task_id}"))?;
        let profile = self
            .get_profile(&req.profile_id)
            .await
            .ok_or_else(|| anyhow!("unknown agent profile: {}", req.profile_id))?;

        let access_level = req.access_level.unwrap_or(profile.default_access);
        let title = req
            .title
            .unwrap_or_else(|| format!("{} ({})", profile.display_name, profile.runtime.as_str()));

        let worker = self.store.create_worker_session(
            task.id.clone(),
            req.parent_worker_id.clone(),
            profile.id.clone(),
            profile.runtime,
            profile.model.clone(),
            access_level,
            title,
        )?;
        self.store.set_task_lead_worker(&task.id, &worker.id)?;

        let _ = self.emit(
            Some(task.id.clone()),
            CoreEvent::WorkerCreated {
                task_id: task.id.clone(),
                worker_id: worker.id.clone(),
                profile_id: worker.profile_id.clone(),
                parent_worker_id: worker.parent_worker_id.clone(),
            },
        );

        let mut mcp_servers = Vec::new();
        if let (Some(base_url), Some(bridge_bin)) = (
            self.config.core_base_url.as_ref(),
            self.config.mcp_bridge_bin.as_ref(),
        ) {
            let mut env = HashMap::new();
            env.insert("LILA_AUTH_TOKEN".to_string(), self.config.auth_token.clone());
            mcp_servers.push(McpServerSpec {
                name: "lila".to_string(),
                command: bridge_bin.to_string_lossy().to_string(),
                args: vec![
                    "mcp-bridge".to_string(),
                    "--core-url".to_string(),
                    base_url.clone(),
                    "--task-id".to_string(),
                    task.id.clone(),
                    "--worker-id".to_string(),
                    worker.id.clone(),
                ],
                env,
            });
        }

        let dev_instructions = format!(
            "You are running inside lila-code task '{}' (task_id={}, worker_id={}, profile={}, access_level={:?}). \
             When collaborating across agents or persisting specs/reviews/reports, use the `lila` MCP server tools \
             (`lila_artifact_write`, `lila_artifact_read`, `lila_artifact_diff`, `lila_whiteboard_update`, \
             `lila_task_context_read`, `lila_invoke_agent`, `lila_parallel_agents`, `lila_request_human_review`).",
            task.title, task.id, worker.id, profile.id, access_level
        );

        let (rt_tx, rt_rx) = mpsc::unbounded_channel();
        let launch_spec = SessionLaunchSpec {
            cwd: PathBuf::from(&task.workspace_path),
            model: profile.model.clone(),
            effort: profile.effort.clone(),
            mode: profile.mode.clone(),
            access_level,
            resume_native_session_id: req.resume_native_session_id,
            mcp_servers,
            developer_instructions: Some(dev_instructions),
        };

        let agy_bin = self.agy_bin.read().await.clone();
        let codex_bin = self.codex_bin.read().await.clone();
        let session: Arc<dyn RuntimeSession> = match profile.runtime {
            RuntimeKind::Agy => AgyAcpSession::launch(&agy_bin, launch_spec, rt_tx).await?,
            RuntimeKind::Codex => {
                CodexAppServerSession::launch(&codex_bin, launch_spec, rt_tx).await?
            }
            RuntimeKind::ApiProvider => {
                let provider_id = profile
                    .provider_id
                    .as_deref()
                    .ok_or_else(|| anyhow!("profile {} missing provider_id", profile.id))?;
                let creds = self
                    .store
                    .get_provider_credentials(provider_id, Some(&profile.model))?
                    .ok_or_else(|| anyhow!("model provider not found: {provider_id}"))?;
                ApiProviderSession::launch(creds, launch_spec.developer_instructions, rt_tx)
            }
        };

        let native_id = session.native_session_id();
        self.active_workers
            .lock()
            .await
            .insert(worker.id.clone(), Arc::clone(&session));

        let updated = self.store.update_worker_status(
            &worker.id,
            WorkerStatus::Idle,
            Some(native_id.clone()),
        )?;
        let _ = self.emit(
            Some(task.id.clone()),
            CoreEvent::WorkerStatusChanged {
                task_id: task.id.clone(),
                worker_id: worker.id.clone(),
                status: WorkerStatus::Idle,
                native_session_id: Some(native_id),
            },
        );

        // Background pump converting RuntimeEvents into persisted EventLog + Gates
        let svc = Arc::clone(self);
        let bg_task_id = task.id.clone();
        let bg_worker_id = worker.id.clone();
        tokio::spawn(async move {
            svc.pump_runtime_events(bg_task_id, bg_worker_id, rt_rx)
                .await;
        });

        if let Some(prompt) = req.initial_prompt {
            self.send_worker_prompt(&worker.id, &prompt, false).await?;
        }

        Ok(updated)
    }

    async fn pump_runtime_events(
        self: Arc<Self>,
        task_id: String,
        worker_id: String,
        mut rx: mpsc::UnboundedReceiver<RuntimeEvent>,
    ) {
        while let Some(ev) = rx.recv().await {
            match ev {
                RuntimeEvent::MessageDelta {
                    role,
                    chunk,
                    is_thought,
                } => {
                    let _ = self.emit(
                        Some(task_id.clone()),
                        CoreEvent::WorkerMessageDelta {
                            task_id: task_id.clone(),
                            worker_id: worker_id.clone(),
                            role,
                            chunk,
                            is_thought,
                        },
                    );
                }
                RuntimeEvent::ToolActivity {
                    tool_name,
                    status,
                    detail,
                } => {
                    let _ = self.emit(
                        Some(task_id.clone()),
                        CoreEvent::WorkerToolActivity {
                            task_id: task_id.clone(),
                            worker_id: worker_id.clone(),
                            tool_name,
                            status,
                            detail,
                        },
                    );
                }
                RuntimeEvent::UsageRecorded {
                    source_label,
                    model,
                    input_tokens,
                    output_tokens,
                    latency_ms,
                } => {
                    let _ = self.store.record_usage(
                        Some(&task_id),
                        Some(&worker_id),
                        &source_label,
                        &model,
                        input_tokens,
                        output_tokens,
                        latency_ms,
                    );
                }
                RuntimeEvent::TurnCompleted { summary } => {
                    if let Ok(Some(w)) = self.store.get_worker(&worker_id) {
                        if w.runtime != RuntimeKind::ApiProvider {
                            let _ = self.store.record_usage(
                                Some(&task_id),
                                Some(&worker_id),
                                w.runtime.as_str(),
                                &w.model,
                                0,
                                0,
                                0,
                            );
                        }
                    }
                    let _ = self
                        .store
                        .update_worker_status(&worker_id, WorkerStatus::Idle, None);
                    let _ = self.emit(
                        Some(task_id.clone()),
                        CoreEvent::WorkerStatusChanged {
                            task_id: task_id.clone(),
                            worker_id: worker_id.clone(),
                            status: WorkerStatus::Idle,
                            native_session_id: None,
                        },
                    );
                    let _ = self.emit(
                        Some(task_id.clone()),
                        CoreEvent::WorkerTurnCompleted {
                            task_id: task_id.clone(),
                            worker_id: worker_id.clone(),
                            summary,
                        },
                    );
                }
                RuntimeEvent::ApprovalRequested {
                    request_id,
                    title,
                    summary,
                    options,
                    metadata,
                } => {
                    let _ = self.store.update_worker_status(
                        &worker_id,
                        WorkerStatus::WaitingApproval,
                        None,
                    );
                    let _ = self
                        .store
                        .set_task_status(&task_id, TaskStatus::WaitingHuman);
                    match self.store.create_gate(
                        task_id.clone(),
                        Some(worker_id.clone()),
                        GateKind::PermissionApproval,
                        title.clone(),
                        summary.clone(),
                        vec![],
                        options,
                        metadata,
                    ) {
                        Ok(gate) => {
                            self.runtime_approvals.lock().await.insert(
                                gate.id.clone(),
                                PendingRuntimeApproval {
                                    worker_id: worker_id.clone(),
                                    runtime_request_id: request_id,
                                },
                            );
                            self.notifier.notify(&title, &summary, Some(&task_id));
                            let _ = self.emit(
                                Some(task_id.clone()),
                                CoreEvent::GateCreated {
                                    task_id: task_id.clone(),
                                    gate_id: gate.id,
                                    worker_id: Some(worker_id.clone()),
                                    title,
                                },
                            );
                        }
                        Err(err) => warn!("failed to persist approval gate: {err}"),
                    }
                }
                RuntimeEvent::Exited { reason } => {
                    self.active_workers.lock().await.remove(&worker_id);
                    let _ = self
                        .store
                        .update_worker_status(&worker_id, WorkerStatus::Closed, None);
                    let _ = self.emit(
                        Some(task_id.clone()),
                        CoreEvent::WorkerStatusChanged {
                            task_id: task_id.clone(),
                            worker_id: worker_id.clone(),
                            status: WorkerStatus::Closed,
                            native_session_id: None,
                        },
                    );
                    info!(worker_id = %worker_id, "worker exited: {reason}");
                    break;
                }
            }
        }
    }

    pub fn list_workers(&self, task_id: &str) -> Result<Vec<WorkerSession>> {
        self.store.list_workers(task_id)
    }

    pub async fn send_worker_prompt(
        self: &Arc<Self>,
        worker_id: &str,
        prompt: &str,
        steer: bool,
    ) -> Result<()> {
        let worker = self
            .store
            .get_worker(worker_id)?
            .ok_or_else(|| anyhow!("worker not found: {worker_id}"))?;
        let session = self
            .active_workers
            .lock()
            .await
            .get(worker_id)
            .cloned()
            .ok_or_else(|| anyhow!("worker {worker_id} is not currently active"))?;

        let _ = self
            .store
            .update_worker_status(worker_id, WorkerStatus::Running, None);
        let _ = self.emit(
            Some(worker.task_id.clone()),
            CoreEvent::WorkerStatusChanged {
                task_id: worker.task_id.clone(),
                worker_id: worker_id.to_string(),
                status: WorkerStatus::Running,
                native_session_id: None,
            },
        );

        let svc = Arc::clone(self);
        let prompt_owned = prompt.to_string();
        let wid = worker_id.to_string();
        let tid = worker.task_id.clone();
        let is_agy = worker.runtime == RuntimeKind::Agy;

        tokio::spawn(async move {
            match session.send_prompt(&prompt_owned, steer).await {
                Ok(()) => {
                    // ACP session/prompt resolves only when the turn finishes
                    if is_agy {
                        let _ = svc
                            .store
                            .update_worker_status(&wid, WorkerStatus::Idle, None);
                        let _ = svc.emit(
                            Some(tid.clone()),
                            CoreEvent::WorkerStatusChanged {
                                task_id: tid.clone(),
                                worker_id: wid.clone(),
                                status: WorkerStatus::Idle,
                                native_session_id: None,
                            },
                        );
                        let _ = svc.emit(
                            Some(tid),
                            CoreEvent::WorkerTurnCompleted {
                                task_id: worker.task_id,
                                worker_id: wid,
                                summary: Some("completed".into()),
                            },
                        );
                    }
                }
                Err(err) => {
                    warn!(worker_id = %wid, "send_prompt failed: {err}");
                    let _ = svc
                        .store
                        .update_worker_status(&wid, WorkerStatus::Failed, None);
                    let _ = svc.emit(
                        Some(tid),
                        CoreEvent::WorkerStatusChanged {
                            task_id: worker.task_id,
                            worker_id: wid,
                            status: WorkerStatus::Failed,
                            native_session_id: None,
                        },
                    );
                }
            }
        });

        Ok(())
    }

    pub async fn interrupt_worker(&self, worker_id: &str) -> Result<()> {
        let session = self
            .active_workers
            .lock()
            .await
            .get(worker_id)
            .cloned()
            .ok_or_else(|| anyhow!("worker {worker_id} is not active"))?;
        session.interrupt().await
    }

    pub async fn close_worker(&self, worker_id: &str) -> Result<()> {
        if let Some(session) = self.active_workers.lock().await.remove(worker_id) {
            session.close().await?;
        }
        let _ = self
            .store
            .update_worker_status(worker_id, WorkerStatus::Closed, None);
        Ok(())
    }

    pub fn write_artifact(
        &self,
        task_id: &str,
        req: WriteArtifactRequest,
    ) -> Result<(ArtifactSummary, ArtifactVersion)> {
        let (summary, ver) = self.store.write_artifact(
            task_id,
            &req.name,
            req.content,
            req.author.clone(),
            req.change_summary.clone(),
        )?;
        let _ = self.emit(
            Some(task_id.to_string()),
            CoreEvent::ArtifactUpdated {
                task_id: task_id.to_string(),
                artifact_id: summary.id.clone(),
                name: summary.name.clone(),
                version: ver.version,
                author: req.author,
                change_summary: req.change_summary,
            },
        );
        Ok((summary, ver))
    }

    pub fn list_artifacts(&self, task_id: &str) -> Result<Vec<ArtifactSummary>> {
        self.store.list_artifacts(task_id)
    }

    pub fn read_artifact(
        &self,
        task_id: &str,
        name: &str,
        version: Option<i64>,
    ) -> Result<Option<ArtifactVersion>> {
        self.store.read_artifact(task_id, name, version)
    }

    pub fn diff_artifact(
        &self,
        task_id: &str,
        name: &str,
        from_version: i64,
        to_version: i64,
    ) -> Result<ArtifactDiffResponse> {
        self.store
            .diff_artifact(task_id, name, from_version, to_version)
    }

    pub fn create_human_gate(&self, task_id: &str, req: CreateGateRequest) -> Result<HumanGate> {
        let gate = self.store.create_gate(
            task_id.to_string(),
            req.worker_id.clone(),
            GateKind::HumanReview,
            req.title.clone(),
            req.summary.clone(),
            req.artifact_refs,
            req.options,
            Value::Null,
        )?;
        let _ = self
            .store
            .set_task_status(task_id, TaskStatus::WaitingHuman);
        self.notifier.notify(&req.title, &req.summary, Some(task_id));
        let _ = self.emit(
            Some(task_id.to_string()),
            CoreEvent::GateCreated {
                task_id: task_id.to_string(),
                gate_id: gate.id.clone(),
                worker_id: req.worker_id,
                title: req.title,
            },
        );
        Ok(gate)
    }

    pub async fn request_and_await_human_gate(
        &self,
        task_id: &str,
        req: CreateGateRequest,
    ) -> Result<HumanGate> {
        let gate = self.create_human_gate(task_id, req)?;
        let (tx, rx) = oneshot::channel();
        self.gate_waiters.lock().await.insert(gate.id.clone(), tx);
        rx.await
            .map_err(|_| anyhow!("human gate {} waiter dropped before resolution", gate.id))
    }

    pub fn list_gates(&self, task_id: Option<&str>, pending_only: bool) -> Result<Vec<HumanGate>> {
        self.store.list_gates(task_id, pending_only)
    }

    pub async fn resolve_gate(
        &self,
        gate_id: &str,
        req: ResolveGateRequest,
    ) -> Result<HumanGate> {
        let resolved = self.store.resolve_gate(
            gate_id,
            req.expected_version,
            req.status,
            req.decision_option.clone(),
            req.decision_comment.clone(),
        )?;

        // Forward approval decision back to waiting runtime process if applicable
        if let Some(pending) = self.runtime_approvals.lock().await.remove(gate_id) {
            if let Some(session) = self
                .active_workers
                .lock()
                .await
                .get(&pending.worker_id)
                .cloned()
            {
                let decision = match resolved.status {
                    GateStatus::Approved => ApprovalDecision::Approve {
                        option_id: resolved.decision_option.clone(),
                    },
                    _ => ApprovalDecision::Reject {
                        reason: resolved.decision_comment.clone(),
                    },
                };
                if let Err(err) = session
                    .respond_approval(&pending.runtime_request_id, decision)
                    .await
                {
                    warn!(gate_id = %gate_id, "failed to forward approval to runtime: {err}");
                }
            }
            let _ = self
                .store
                .update_worker_status(&pending.worker_id, WorkerStatus::Running, None);
        }

        // Restore task status to Active if no pending gates remain
        if self
            .store
            .list_gates(Some(&resolved.task_id), true)?
            .is_empty()
        {
            let _ = self
                .store
                .set_task_status(&resolved.task_id, TaskStatus::Active);
        }

        let _ = self.emit(
            Some(resolved.task_id.clone()),
            CoreEvent::GateResolved {
                task_id: resolved.task_id.clone(),
                gate_id: resolved.id.clone(),
                status: resolved.status,
                decision_option: resolved.decision_option.clone(),
            },
        );

        if let Some(waiter) = self.gate_waiters.lock().await.remove(gate_id) {
            let _ = waiter.send(resolved.clone());
        }

        Ok(resolved)
    }

    pub fn list_events_after(
        &self,
        after_seq: i64,
        task_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<EventEnvelope>> {
        self.store.list_events_after(after_seq, task_id, limit)
    }
}
