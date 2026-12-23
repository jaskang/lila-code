use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Result, anyhow, bail};
use base64::Engine as _;
use lila_protocol::{
    AgentProfile, ArtifactDiffResponse, ArtifactSummary, ArtifactVersion, ArtifactVersionSummary,
    AttachmentRef, CloneSkillRequest, CloneSkillResponse, ContextUsage, CoreEvent,
    CreateGateRequest, CreateProjectRequest, CreateProviderRequest, CreateTaskRequest,
    EventEnvelope, GateKind, GateStatus, GitDiffResponse, HealthResponse, HumanGate,
    LocalAgentStatus, ModelProviderView, Project, ProviderTestResult, QuotaSnapshot, RepoFileEntry,
    ResolveGateRequest, RuntimeKind, RuntimePathsRequest, RuntimePathsResponse,
    SkillContentResponse, SkillScope, SkillSummary, SpawnSubtaskRequest, SpawnWorkerRequest, Task,
    TaskKind, TaskStatus, TranscriptEntry, UpdateProviderRequest, UpdateTaskRequest,
    UploadAttachmentRequest, UpsertProfileRequest, UsageRange, UsageSummary, Whiteboard,
    WorkerSession, WorkerStatus, WriteArtifactRequest,
};
use serde_json::Value;
use tokio::sync::{Mutex, RwLock, broadcast, mpsc, oneshot};
use tracing::{info, warn};
use uuid::Uuid;

use crate::config::CoreConfig;
use crate::git;
use crate::local_agents;
use crate::quota::QuotaCollector;
use crate::runtime::agy::AgyAcpSession;
use crate::runtime::api_provider::{ApiProviderSession, test_provider};
use crate::runtime::codex::CodexAppServerSession;
use crate::runtime::{
    ApprovalDecision, McpServerSpec, PromptOverrides, RuntimeEvent, RuntimeSession,
    SessionLaunchSpec,
};
use crate::skills::SkillRegistry;
use crate::store::Store;

mod chat;
mod spaces;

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
    relays: std::sync::Mutex<HashMap<String, chat::Relay>>,
    active_workers: Mutex<HashMap<String, Arc<dyn RuntimeSession>>>,
    runtime_approvals: Mutex<HashMap<String, PendingRuntimeApproval>>,
    gate_waiters: Mutex<HashMap<String, oneshot::Sender<HumanGate>>>,
    notifier: Arc<dyn NotificationSink>,
}

impl CoreService {
    pub fn new(config: CoreConfig, store: Store) -> Arc<Self> {
        match store.reconcile_after_restart() {
            Ok(rep)
                if rep.closed_workers > 0
                    || rep.cancelled_permission_gates > 0
                    || rep.restored_tasks > 0 =>
            {
                info!(
                    closed_workers = rep.closed_workers,
                    cancelled_permission_gates = rep.cancelled_permission_gates,
                    restored_tasks = rep.restored_tasks,
                    "reconciled stale runtime state after restart"
                );
            }
            Err(err) => warn!("startup state reconciliation failed: {err}"),
            _ => {}
        }

        let (events_tx, _) = broadcast::channel(2048);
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
            relays: Default::default(),
            active_workers: Mutex::new(HashMap::new()),
            runtime_approvals: Mutex::new(HashMap::new()),
            gate_waiters: Mutex::new(HashMap::new()),
            notifier: Arc::new(TracingNotificationSink),
        })
    }

    /// Gracefully closes all active runtime child processes and releases pending waiters.
    pub async fn shutdown(&self) {
        let sessions: Vec<(String, Arc<dyn RuntimeSession>)> = {
            let mut guard = self.active_workers.lock().await;
            guard.drain().collect()
        };
        for (wid, session) in sessions {
            let _ = session.close().await;
            let _ = self
                .store
                .update_worker_status(&wid, WorkerStatus::Closed, None);
        }
        for job in self.relays.lock().unwrap().values() {
            job.cancel.send_replace(true);
        }
        self.runtime_approvals.lock().await.clear();
        self.gate_waiters.lock().await.clear();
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
        if req.id.starts_with("chat:") {
            bail!("此标识已保留给群聊角色")
        }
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
        let view = self.store.update_provider(
            provider_id,
            req.name,
            req.base_url,
            req.api_key,
            req.default_model,
            req.enabled,
        )?;
        // Keep the paired auto-generated direct-chat profile in sync
        let profile_id = format!("provider-{}", &view.id[..8.min(view.id.len())]);
        if self.store.get_profile(&profile_id)?.is_some() {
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
        }
        Ok(view)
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

    pub async fn update_runtime_paths(
        &self,
        req: RuntimePathsRequest,
    ) -> Result<RuntimePathsResponse> {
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

    pub fn read_skill_for_task(
        &self,
        task_id: &str,
        skill_name: &str,
    ) -> Result<Option<(SkillSummary, String)>> {
        let repo_root = self
            .store
            .get_task(task_id)?
            .map(|t| PathBuf::from(t.workspace_path));
        Ok(self.skills.read_skill(repo_root.as_deref(), skill_name))
    }

    pub fn read_skill_by_project(
        &self,
        project_id: Option<&str>,
        skill_name: &str,
    ) -> Result<Option<SkillContentResponse>> {
        let repo_root = match project_id {
            Some(pid) => self
                .store
                .get_project(pid)?
                .map(|p| PathBuf::from(p.root_path)),
            None => None,
        };
        Ok(self
            .skills
            .read_skill_raw(repo_root.as_deref(), skill_name)
            .map(|(skill, content)| SkillContentResponse { skill, content }))
    }

    pub fn clone_skill(
        &self,
        skill_name: &str,
        req: CloneSkillRequest,
    ) -> Result<CloneSkillResponse> {
        let normalized = skill_name.trim().trim_start_matches('/');
        if normalized.is_empty()
            || normalized.contains('/')
            || normalized.contains('\\')
            || normalized.contains("..")
        {
            bail!("invalid skill name: {skill_name}");
        }

        let repo_root = match req.project_id.as_deref() {
            Some(pid) => self
                .store
                .get_project(pid)?
                .map(|p| PathBuf::from(p.root_path)),
            None => None,
        };
        let (source, raw_content) = self
            .skills
            .read_skill_raw(repo_root.as_deref(), normalized)
            .ok_or_else(|| anyhow!("skill not found: {normalized}"))?;

        let (target_dir, target_scope) = match req.scope.as_str() {
            "repository" => {
                let root = repo_root.ok_or_else(|| {
                    anyhow!("project_id is required to clone skill into repository")
                })?;
                (
                    root.join(".agents").join("skills").join(normalized),
                    SkillScope::Repository,
                )
            }
            _ => {
                let home = dirs::home_dir()
                    .ok_or_else(|| anyhow!("could not determine user home directory"))?;
                (
                    home.join(".agents").join("skills").join(normalized),
                    SkillScope::UserGlobal,
                )
            }
        };

        std::fs::create_dir_all(&target_dir)?;
        let target_file = target_dir.join("SKILL.md");
        if !target_file.exists() {
            std::fs::write(&target_file, raw_content)?;
        }
        let path_str = target_file.to_string_lossy().to_string();
        Ok(CloneSkillResponse {
            path: path_str.clone(),
            skill: SkillSummary {
                name: source.name,
                description: source.description,
                scope: target_scope,
                path: path_str,
            },
        })
    }

    pub fn create_project(&self, req: CreateProjectRequest) -> Result<Project> {
        let root_trimmed = req.root_path.trim().to_string();
        if root_trimmed.is_empty() || root_trimmed.contains('\0') {
            bail!("invalid project root_path");
        }
        let path = PathBuf::from(&root_trimmed);
        let name = req.name.unwrap_or_else(|| {
            path.file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "project".to_string())
        });
        let lead = req.default_lead_profile.unwrap_or_default();
        self.store.create_project(name, root_trimmed, lead)
    }

    pub fn list_projects(&self) -> Result<Vec<Project>> {
        self.store.list_projects()
    }

    fn require_inactive(&self, id: &str, removing_project: bool) -> Result<()> {
        let (_, overview, main) = self.store.space_of(id)?;
        if overview || (main && !removing_project) {
            bail!("项目主群聊不可归档或删除")
        }
        if self.relays.lock().unwrap().contains_key(id)
            || self.list_workers(id)?.iter().any(|w| {
                matches!(
                    w.status,
                    WorkerStatus::Starting | WorkerStatus::Running | WorkerStatus::WaitingApproval
                )
            })
        {
            bail!("任务正在运行中，请先停止后再操作")
        }
        if !self.list_gates(Some(id), true)?.is_empty() {
            bail!("任务存在待审批事项，请先处理后再操作")
        }
        if !self.store.list_queue(id)?.is_empty() {
            bail!("任务存在未发送的排队消息，请先处理或取消后再操作")
        }
        Ok(())
    }

    pub fn rename_project(&self, project_id: &str, name: &str) -> Result<Project> {
        let updated = self.store.update_project_name(project_id, name)?;
        self.space_change(None, Ok(updated))
    }

    pub async fn spawn_subtask(
        &self,
        parent_task_id: &str,
        req: SpawnSubtaskRequest,
    ) -> Result<Task> {
        let parent = self
            .store
            .get_task(parent_task_id)?
            .ok_or_else(|| anyhow!("父对话不存在"))?;
        let summary = req.summary.trim();
        if summary.is_empty() {
            bail!("请提供专项任务摘要");
        }
        let title = req
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                summary
                    .lines()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or(summary)
                    .trim()
                    .chars()
                    .take(32)
                    .collect()
            });
        let branch = git::current_branch(Path::new(&parent.workspace_path)).await;
        let wb = Whiteboard {
            goal: Some(
                req.goal
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(summary)
                    .to_string(),
            ),
            ..Whiteboard::default()
        };
        let subtask = self.store.create_task_detailed(
            parent.project_id.clone(),
            title.clone(),
            parent.workspace_path.clone(),
            branch,
            TaskKind::Subtask,
            Some(parent.id.clone()),
            req.source_message_id,
            None,
            None,
            wb,
        )?;
        self.emit(
            Some(parent.id.clone()),
            CoreEvent::TaskCardCreated {
                task_id: parent.id.clone(),
                subtask_id: subtask.id.clone(),
                title: subtask.title.clone(),
                summary: summary.chars().take(240).collect(),
            },
        )?;
        self.emit(
            Some(subtask.id.clone()),
            CoreEvent::TaskCreated {
                task_id: subtask.id.clone(),
                project_id: subtask.project_id.clone(),
                title: subtask.title.clone(),
            },
        )?;
        self.emit(None, CoreEvent::SpaceChanged { space_id: None })?;
        Ok(subtask)
    }

    pub async fn clear_task_context(&self, task_id: &str) -> Result<()> {
        let _task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("任务不存在"))?;
        if self.relays.lock().unwrap().contains_key(task_id)
            || self.list_workers(task_id)?.iter().any(|w| {
                matches!(
                    w.status,
                    WorkerStatus::Starting | WorkerStatus::Running | WorkerStatus::WaitingApproval
                )
            })
        {
            bail!("任务正在运行中，无法清空上下文")
        }
        let workers = self.store.list_workers(task_id)?;
        for w in workers {
            let _ = self.close_worker(&w.id).await;
        }
        self.store.clear_worker_native_sessions(task_id)?;
        self.emit(
            Some(task_id.to_string()),
            CoreEvent::ContextCleared {
                task_id: task_id.to_string(),
            },
        )?;
        Ok(())
    }

    pub fn task_context_usage(&self, task_id: &str) -> Result<ContextUsage> {
        let _task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("任务不存在"))?;
        let since = self.store.last_context_clear_time(task_id)?;
        let (recorded_tokens, last_model) =
            self.store.task_usage_tokens_since(task_id, since.as_deref())?;

        let entries = self.store.list_task_transcript(task_id, None)?;
        let start_idx = entries
            .iter()
            .rposition(|e| e.entry_kind.as_deref() == Some("context_cleared"))
            .map(|i| i + 1)
            .unwrap_or(0);
        let char_count: usize = entries[start_idx..]
            .iter()
            .filter(|e| !e.is_thought)
            .map(|e| e.text.chars().count())
            .sum();
        let estimated_from_text = ((char_count as f64) / 3.0).ceil() as i64;
        let used_tokens = recorded_tokens.max(estimated_from_text);

        let model = last_model.or_else(|| {
            self.store
                .list_workers(task_id)
                .ok()
                .and_then(|ws| ws.into_iter().last().map(|w| w.model))
        });
        let max_tokens = model_context_window(model.as_deref());
        let ratio = ((used_tokens as f64) / (max_tokens.max(1) as f64)).clamp(0.0, 1.0);
        Ok(ContextUsage {
            used_tokens,
            max_tokens,
            ratio,
            model,
        })
    }

    pub async fn compact_task_context(&self, task_id: &str) -> Result<ContextUsage> {
        let task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("任务不存在"))?;
        if self.relays.lock().unwrap().contains_key(task_id)
            || self.list_workers(task_id)?.iter().any(|w| {
                matches!(
                    w.status,
                    WorkerStatus::Starting | WorkerStatus::Running | WorkerStatus::WaitingApproval
                )
            })
        {
            bail!("任务正在运行中，无法压缩上下文")
        }

        let entries = self.store.list_task_transcript(task_id, None)?;
        let start_idx = entries
            .iter()
            .rposition(|e| e.entry_kind.as_deref() == Some("context_cleared"))
            .map(|i| i + 1)
            .unwrap_or(0);
        let recent_lines: Vec<String> = entries[start_idx..]
            .iter()
            .filter(|e| !e.is_thought && !e.is_tool && !e.is_error && !e.text.trim().is_empty())
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|e| {
                let prefix = if e.role == "user" { "用户" } else { "回复" };
                let snippet: String = e.text.trim().chars().take(120).collect();
                format!("- {prefix}：{snippet}")
            })
            .collect();

        if !recent_lines.is_empty() {
            let mut wb = task.whiteboard.clone();
            wb.status_note = Some(format!("上下文压缩摘要：\n{}", recent_lines.join("\n")));
            self.update_whiteboard(task_id, wb)?;
        }

        self.clear_task_context(task_id).await?;
        self.task_context_usage(task_id)
    }

    pub fn upload_attachment(
        &self,
        task_id: &str,
        req: UploadAttachmentRequest,
    ) -> Result<AttachmentRef> {
        let _task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("任务不存在"))?;
        let raw_b64 = req
            .data_base64
            .split_once(',')
            .map(|(_, b)| b)
            .unwrap_or(&req.data_base64);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(raw_b64.trim())
            .map_err(|_| anyhow!("附件内容编码无效"))?;
        const MAX_BYTES: usize = 15 * 1024 * 1024;
        if bytes.is_empty() || bytes.len() > MAX_BYTES {
            bail!("附件大小须在 1 字节至 15 MB 之间");
        }

        let id = Uuid::new_v4().to_string();
        let clean_name = sanitize_attachment_name(&req.name);
        let mime = if req.mime.trim().is_empty() {
            guess_mime(&clean_name).to_string()
        } else {
            req.mime.trim().to_string()
        };
        let is_image = mime.starts_with("image/");

        let rel_path = format!("attachments/{task_id}/{id}-{clean_name}");
        let abs_path = self.config.data_dir.join(&rel_path);
        if let Some(parent) = abs_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(&abs_path, &bytes)?;

        let att = AttachmentRef {
            id,
            task_id: task_id.to_string(),
            name: clean_name,
            mime,
            size: bytes.len() as u64,
            is_image,
        };
        self.store.insert_attachment(&att, &rel_path)?;
        Ok(att)
    }

    pub fn read_attachment(&self, id: &str) -> Result<Option<(AttachmentRef, Vec<u8>)>> {
        let Some((att, rel)) = self.store.get_attachment(id)? else {
            return Ok(None);
        };
        let abs = self.config.data_dir.join(&rel);
        let bytes = std::fs::read(&abs)?;
        Ok(Some((att, bytes)))
    }

    pub async fn list_task_files(&self, task_id: &str, query: &str) -> Result<Vec<RepoFileEntry>> {
        let task = self
            .store
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("任务不存在"))?;
        Ok(git::list_workspace_files(Path::new(&task.workspace_path), query, 60).await)
    }

    pub async fn delete_project(&self, project_id: &str) -> Result<()> {
        let tasks = self.store.list_tasks(Some(project_id))?;
        for t in &tasks {
            self.require_inactive(&t.id, true)?;
        }
        for t in tasks {
            let workers = self.store.list_workers(&t.id)?;
            for w in workers {
                let _ = self.close_worker(&w.id).await;
            }
        }
        self.store.delete_project(project_id)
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

    pub fn update_task(&self, task_id: &str, req: UpdateTaskRequest) -> Result<Task> {
        if req.status == Some(TaskStatus::Archived) {
            self.require_inactive(task_id, false)?;
        }
        let task = self
            .store
            .update_task(task_id, req.title, req.status, req.active_skill)?;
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

    pub async fn delete_task(&self, task_id: &str) -> Result<()> {
        self.require_inactive(task_id, false)?;
        let workers = self.store.list_workers(task_id)?;
        for w in workers {
            let _ = self.close_worker(&w.id).await;
        }
        self.store.delete_task(task_id)
    }

    pub fn list_task_transcript(
        &self,
        task_id: &str,
        worker_id: Option<&str>,
    ) -> Result<Vec<TranscriptEntry>> {
        self.store.list_task_transcript(task_id, worker_id)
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

    pub fn worker_delegation_depth(&self, parent_worker_id: Option<&str>) -> usize {
        let mut depth = 0;
        let mut current = parent_worker_id.map(ToString::to_string);
        let mut seen = std::collections::HashSet::new();
        while let Some(wid) = current {
            if !seen.insert(wid.clone()) {
                break;
            }
            depth += 1;
            current = self
                .store
                .get_worker(&wid)
                .ok()
                .flatten()
                .and_then(|w| w.parent_worker_id);
        }
        depth
    }

    fn build_worker_launch_spec(
        &self,
        task: &Task,
        worker_id: &str,
        profile: &AgentProfile,
        service_tier: Option<String>,
        access_level: lila_protocol::AccessLevel,
        resume_native_session_id: Option<String>,
    ) -> SessionLaunchSpec {
        let mut mcp_servers = Vec::new();
        if let (Some(base_url), Some(bridge_bin)) = (
            self.config.core_base_url.as_ref(),
            self.config.mcp_bridge_bin.as_ref(),
        ) {
            let mut env = HashMap::new();
            env.insert(
                "LILA_AUTH_TOKEN".to_string(),
                self.config.auth_token.clone(),
            );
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
                    worker_id.to_string(),
                ],
                env,
            });
        }

        let discovered_skills = self.skills.discover(Some(Path::new(&task.workspace_path)));
        let skill_names: Vec<String> = discovered_skills
            .iter()
            .map(|s| format!("/{}", s.name))
            .collect();
        let active_skill_note = task
            .active_skill
            .as_deref()
            .and_then(|name| {
                self.skills
                    .read_skill(Some(Path::new(&task.workspace_path)), name)
            })
            .map(|(summary, body)| {
                format!("\n\nActive Task Skill (`/{}`):\n{}\n", summary.name, body)
            })
            .unwrap_or_default();

        let dev_instructions = format!(
            "You are running inside lila-code task '{}' (task_id={}, worker_id={}, profile={}, access_level={:?}). \
             When collaborating across agents, reading diffs/skills, or persisting specs/reviews/reports, use the `lila` MCP server tools \
             (`lila_list_profiles`, `lila_artifact_write`, `lila_artifact_read`, `lila_artifact_list`, `lila_artifact_diff`, \
             `lila_whiteboard_update`, `lila_task_context_read`, `lila_git_diff`, `lila_skill_read`, \
             `lila_invoke_agent`, `lila_parallel_agents`, `lila_request_human_review`). \
             Available orchestration skills: [{}].{}",
            task.title,
            task.id,
            worker_id,
            profile.id,
            access_level,
            skill_names.join(", "),
            active_skill_note
        );

        SessionLaunchSpec {
            cwd: PathBuf::from(&task.workspace_path),
            model: profile.model.clone(),
            effort: profile.effort.clone(),
            service_tier,
            mode: profile.mode.clone(),
            access_level,
            resume_native_session_id,
            mcp_servers,
            developer_instructions: Some(dev_instructions),
        }
    }

    async fn launch_runtime_for_worker(
        self: &Arc<Self>,
        task: &Task,
        worker: &WorkerSession,
        profile: &AgentProfile,
        service_tier: Option<String>,
        resume_native_session_id: Option<String>,
        api_initial_history: Vec<(String, String)>,
    ) -> Result<Arc<dyn RuntimeSession>> {
        let (rt_tx, rt_rx) = mpsc::unbounded_channel();
        let launch_spec = self.build_worker_launch_spec(
            task,
            &worker.id,
            profile,
            service_tier,
            worker.access_level,
            resume_native_session_id,
        );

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
                if profile.id.starts_with("chat:") {
                    let jobs = self.relays.lock().unwrap();
                    if jobs
                        .get(&task.id)
                        .and_then(|job| job.endpoints.get(provider_id))
                        != Some(&creds.base_url)
                    {
                        bail!("服务商地址已改变，请重新确认")
                    }
                }
                ApiProviderSession::launch(
                    creds,
                    if profile.id.starts_with("chat:") {
                        Some("只处理本次提供的文本。你无法读取仓库或运行工具，不声称已执行本地操作。".into())
                    } else {
                        launch_spec.developer_instructions
                    },
                    api_initial_history,
                    rt_tx,
                )
            }
        };

        let native_id = session.native_session_id();
        self.active_workers
            .lock()
            .await
            .insert(worker.id.clone(), Arc::clone(&session));

        let _ = self.store.update_worker_status(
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

        let svc = Arc::clone(self);
        let bg_task_id = task.id.clone();
        let bg_worker_id = worker.id.clone();
        tokio::spawn(async move {
            svc.pump_runtime_events(bg_task_id, bg_worker_id, rt_rx)
                .await;
        });

        Ok(session)
    }

    /// Expands a leading `/skill-name` invocation into full Markdown instructions from
    /// `.agents/skills/` (Repository > UserGlobal > BuiltIn) so every runtime executes skills reliably.
    pub fn expand_skill_prompt(&self, task: &Task, raw_prompt: &str) -> String {
        let trimmed = raw_prompt.trim();
        let Some(after_slash) = trimmed.strip_prefix('/') else {
            return raw_prompt.to_string();
        };
        let mut parts = after_slash.splitn(2, char::is_whitespace);
        let skill_name = parts.next().unwrap_or("").trim();
        let rest = parts.next().unwrap_or("").trim();
        if skill_name.is_empty() {
            return raw_prompt.to_string();
        }
        let Some((summary, body)) = self
            .skills
            .read_skill(Some(Path::new(&task.workspace_path)), skill_name)
        else {
            return raw_prompt.to_string();
        };

        let user_body = if rest.is_empty() {
            format!(
                "Execute the `/{}` workflow for the current task.",
                summary.name
            )
        } else {
            rest.to_string()
        };

        format!(
            "<skill name=\"{}\" scope=\"{:?}\">\n{}\n</skill>\n\n# User Request\n{}",
            summary.name, summary.scope, body, user_body
        )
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

        let stored_profile = match req.profile_id.as_deref().filter(|s| !s.trim().is_empty()) {
            Some(pid) => self.get_profile(pid).await,
            None => None,
        };

        let profile = if let Some(mut p) = stored_profile {
            if let Some(rt) = req.runtime {
                p.runtime = rt;
            }
            if let Some(ref m) = req.model.as_deref().filter(|s| !s.trim().is_empty()) {
                p.model = (*m).to_string();
            }
            if req.provider_id.is_some() {
                p.provider_id = req.provider_id.clone();
            }
            if req.effort.is_some() {
                p.effort = req.effort.clone();
            }
            if req.mode.is_some() {
                p.mode = req.mode.clone();
            }
            p
        } else {
            let runtime = req.runtime.ok_or_else(|| {
                anyhow!(
                    "must provide either a known profile_id or explicit `runtime` (agy / codex / api-provider)"
                )
            })?;
            let mut model = req
                .model
                .clone()
                .map(|m| m.trim().to_string())
                .unwrap_or_default();
            if model.is_empty() && runtime != RuntimeKind::ApiProvider {
                // Auto-pick the first discovered model for this local runtime if omitted
                let local = self.get_local_agents(false).await;
                if let Some(agent) = local.into_iter().find(|a| a.runtime == runtime) {
                    if let Some(first) = agent.models.first() {
                        model = first.id.clone();
                    }
                }
            }
            let pid = req
                .profile_id
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("{}:{}", runtime.as_str(), model));
            AgentProfile {
                id: pid,
                display_name: if model.is_empty() {
                    runtime.as_str().to_string()
                } else {
                    model.clone()
                },
                runtime,
                provider_id: req.provider_id.clone(),
                model,
                effort: req.effort.clone(),
                mode: req.mode.clone(),
                default_access: lila_protocol::AccessLevel::Workspace,
                description: String::new(),
            }
        };

        let depth = self.worker_delegation_depth(req.parent_worker_id.as_deref());
        if depth > self.config.max_delegation_depth {
            bail!(
                "delegation depth limit ({}) exceeded for task {}",
                self.config.max_delegation_depth,
                task_id
            );
        }

        let active_for_task = {
            let task_worker_ids: std::collections::HashSet<String> = self
                .store
                .list_workers(task_id)?
                .into_iter()
                .map(|w| w.id)
                .collect();
            let active = self.active_workers.lock().await;
            active
                .keys()
                .filter(|wid| task_worker_ids.contains(*wid))
                .count()
        };
        if active_for_task >= self.config.max_workers_per_task {
            bail!(
                "active worker limit ({}) reached for task {}; close idle workers before spawning more",
                self.config.max_workers_per_task,
                task_id
            );
        }

        let access_level = req.access_level.unwrap_or(profile.default_access);
        let title = req
            .title
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| profile.display_name.clone());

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

        if let Err(err) = self
            .launch_runtime_for_worker(
                &task,
                &worker,
                &profile,
                req.service_tier.clone(),
                req.resume_native_session_id,
                vec![],
            )
            .await
        {
            let msg = format!(
                "Failed to launch {} ({}): {err}",
                profile.display_name, profile.model
            );
            warn!(worker_id = %worker.id, "{msg}");
            let _ = self
                .store
                .update_worker_status(&worker.id, WorkerStatus::Failed, None);
            let _ = self.emit(
                Some(task.id.clone()),
                CoreEvent::WorkerError {
                    task_id: task.id.clone(),
                    worker_id: worker.id.clone(),
                    message: msg.clone(),
                },
            );
            let _ = self.emit(
                Some(task.id.clone()),
                CoreEvent::WorkerStatusChanged {
                    task_id: task.id.clone(),
                    worker_id: worker.id.clone(),
                    status: WorkerStatus::Failed,
                    native_session_id: None,
                },
            );
            return Err(anyhow!(msg));
        }

        let updated = self.store.get_worker(&worker.id)?.unwrap_or(worker.clone());

        if let Some(prompt) = req.initial_prompt {
            self.send_worker_prompt(&worker.id, &prompt, false).await?;
        }

        Ok(updated)
    }

    async fn ensure_worker_session(
        self: &Arc<Self>,
        worker: &WorkerSession,
    ) -> Result<Arc<dyn RuntimeSession>> {
        if let Some(existing) = self.active_workers.lock().await.get(&worker.id).cloned() {
            return Ok(existing);
        }

        // Transparent auto-resume after daemon restart or idle close
        let task = self
            .store
            .get_task(&worker.task_id)?
            .ok_or_else(|| anyhow!("task not found: {}", worker.task_id))?;
        let profile = match self.get_profile(&worker.profile_id).await {
            Some(p) => p,
            None => {
                // Reconstruct direct-model launch config without requiring a stored role preset
                let provider_id = if worker.runtime == RuntimeKind::ApiProvider {
                    worker
                        .profile_id
                        .strip_prefix("api:")
                        .and_then(|rest| rest.split(':').next())
                        .map(ToString::to_string)
                } else {
                    None
                };
                AgentProfile {
                    id: worker.profile_id.clone(),
                    display_name: worker.title.clone(),
                    runtime: worker.runtime,
                    provider_id,
                    model: worker.model.clone(),
                    effort: None,
                    mode: None,
                    default_access: worker.access_level,
                    description: String::new(),
                }
            }
        };

        let api_history = if worker.runtime == RuntimeKind::ApiProvider {
            self.store
                .list_task_transcript(&task.id, Some(&worker.id))
                .unwrap_or_default()
                .into_iter()
                .filter(|e| !e.is_thought && !e.is_tool && !e.is_error)
                .map(|e| (e.role, e.text))
                .collect()
        } else {
            vec![]
        };

        info!(
            worker_id = %worker.id,
            runtime = %worker.runtime.as_str(),
            native_session = ?worker.native_session_id,
            "auto-resuming dormant worker session"
        );
        self.launch_runtime_for_worker(
            &task,
            worker,
            &profile,
            None,
            worker.native_session_id.clone(),
            api_history,
        )
        .await
    }

    async fn cleanup_worker_gates(&self, worker_id: &str, reason: &str) {
        let Ok(cancelled) = self
            .store
            .cancel_pending_gates_for_worker(worker_id, reason)
        else {
            return;
        };
        for gate in cancelled {
            self.runtime_approvals.lock().await.remove(&gate.id);
            if self
                .store
                .list_gates(Some(&gate.task_id), true)
                .map(|v| v.is_empty())
                .unwrap_or(false)
            {
                let _ = self
                    .store
                    .set_task_status(&gate.task_id, TaskStatus::Active);
            }
            let _ = self.emit(
                Some(gate.task_id.clone()),
                CoreEvent::GateResolved {
                    task_id: gate.task_id.clone(),
                    gate_id: gate.id.clone(),
                    status: gate.status,
                    decision_option: gate.decision_option.clone(),
                },
            );
            if let Some(waiter) = self.gate_waiters.lock().await.remove(&gate.id) {
                let _ = waiter.send(gate);
            }
        }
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
                    // Check task-scoped command allow-patterns ("本话题允许同类")
                    if let Some(sig) = extract_command_pattern(&title, &summary, &metadata) {
                        let allowed = self
                            .store
                            .list_allow_patterns(&task_id)
                            .unwrap_or_default()
                            .iter()
                            .any(|p| p == &sig);
                        if allowed {
                            if let Some(session) =
                                self.active_workers.lock().await.get(&worker_id).cloned()
                            {
                                let _ = session
                                    .respond_approval(
                                        &request_id,
                                        ApprovalDecision::Approve {
                                            option_id: None,
                                            comment: Some("已按本话题同类命令白名单自动放行".into()),
                                        },
                                    )
                                    .await;
                                let _ = self.emit(
                                    Some(task_id.clone()),
                                    CoreEvent::WorkerToolActivity {
                                        task_id: task_id.clone(),
                                        worker_id: worker_id.clone(),
                                        tool_name: "自动放行同类命令".to_string(),
                                        status: "approved".to_string(),
                                        detail: serde_json::json!({ "pattern": sig, "summary": summary }),
                                    },
                                );
                                continue;
                            }
                        }
                    }

                    let _ = self.store.update_worker_status(
                        &worker_id,
                        WorkerStatus::WaitingApproval,
                        None,
                    );
                    let _ = self.emit(
                        Some(task_id.clone()),
                        CoreEvent::WorkerStatusChanged {
                            task_id: task_id.clone(),
                            worker_id: worker_id.clone(),
                            status: WorkerStatus::WaitingApproval,
                            native_session_id: None,
                        },
                    );
                    let _ = self
                        .store
                        .set_task_status(&task_id, TaskStatus::WaitingHuman);
                    let gate_id = Uuid::new_v4().to_string();
                    self.runtime_approvals.lock().await.insert(
                        gate_id.clone(),
                        PendingRuntimeApproval {
                            worker_id: worker_id.clone(),
                            runtime_request_id: request_id,
                        },
                    );
                    match self.store.create_gate_with_id(
                        gate_id.clone(),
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
                        Err(err) => {
                            self.runtime_approvals.lock().await.remove(&gate_id);
                            warn!("failed to persist approval gate: {err}");
                        }
                    }
                }
                RuntimeEvent::Exited { reason } => {
                    self.active_workers.lock().await.remove(&worker_id);
                    self.cleanup_worker_gates(&worker_id, &reason).await;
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
        self.send_worker_prompt_with_overrides(worker_id, prompt, steer, PromptOverrides::default())
            .await
    }

    pub async fn send_worker_prompt_with_overrides(
        self: &Arc<Self>,
        worker_id: &str,
        prompt: &str,
        steer: bool,
        overrides: PromptOverrides,
    ) -> Result<()> {
        self.dispatch_prompt(worker_id, prompt, Some(prompt), steer, overrides)
            .await
    }

    async fn dispatch_prompt(
        self: &Arc<Self>,
        worker_id: &str,
        prompt: &str,
        public: Option<&str>,
        steer: bool,
        overrides: PromptOverrides,
    ) -> Result<()> {
        let worker = self
            .store
            .get_worker(worker_id)?
            .ok_or_else(|| anyhow!("worker not found: {worker_id}"))?;
        if worker.status == WorkerStatus::Running && !steer {
            bail!(
                "worker {worker_id} is currently running; use steer=true to interject or wait for completion"
            );
        }

        let session = self.ensure_worker_session(&worker).await?;
        let task = self
            .store
            .get_task(&worker.task_id)?
            .ok_or_else(|| anyhow!("task not found: {}", worker.task_id))?;

        if let Some(text) = public {
            self.emit(
                Some(worker.task_id.clone()),
                CoreEvent::WorkerMessageDelta {
                    task_id: worker.task_id.clone(),
                    worker_id: worker_id.to_string(),
                    role: "user".to_string(),
                    chunk: text.to_string(),
                    is_thought: false,
                },
            )?;
        }

        let expanded_prompt = self.expand_skill_prompt(&task, prompt);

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
        let wid = worker_id.to_string();
        let tid = worker.task_id.clone();

        tokio::spawn(async move {
            if let Err(err) = session
                .send_prompt(&expanded_prompt, steer, overrides)
                .await
            {
                let err_msg = format!("执行失败: {err}");
                warn!(worker_id = %wid, "send_prompt failed: {err}");
                let _ = svc
                    .store
                    .update_worker_status(&wid, WorkerStatus::Failed, None);
                let _ = svc.emit(
                    Some(tid.clone()),
                    CoreEvent::WorkerError {
                        task_id: tid.clone(),
                        worker_id: wid.clone(),
                        message: err_msg,
                    },
                );
                let _ = svc.emit(
                    Some(tid.clone()),
                    CoreEvent::WorkerStatusChanged {
                        task_id: tid,
                        worker_id: wid,
                        status: WorkerStatus::Failed,
                        native_session_id: None,
                    },
                );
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
        self.cleanup_worker_gates(worker_id, "Interrupted by user")
            .await;
        session.interrupt().await
    }

    pub async fn close_worker(&self, worker_id: &str) -> Result<()> {
        self.cleanup_worker_gates(worker_id, "Worker closed").await;
        if let Some(session) = self.active_workers.lock().await.remove(worker_id) {
            let _ = session.close().await;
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
        self.write_artifact_from(task_id, req, None)
    }

    pub fn write_artifact_from(
        &self,
        task_id: &str,
        req: WriteArtifactRequest,
        base: Option<i64>,
    ) -> Result<(ArtifactSummary, ArtifactVersion)> {
        let (summary, ver) = self.store.write_artifact_from(
            task_id,
            &req.name,
            req.content,
            req.author.clone(),
            req.change_summary.clone(),
            base,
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

    pub fn list_artifact_versions(
        &self,
        task_id: &str,
        name: &str,
    ) -> Result<Vec<ArtifactVersionSummary>> {
        self.store.list_artifact_versions(task_id, name)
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
        self.create_human_gate_with_id(Uuid::new_v4().to_string(), task_id, req)
    }

    fn create_human_gate_with_id(
        &self,
        gate_id: String,
        task_id: &str,
        req: CreateGateRequest,
    ) -> Result<HumanGate> {
        let mut versions = serde_json::Map::new();
        for name in &req.artifact_refs {
            if let Some(doc) = self.read_artifact(task_id, name, None)? {
                versions.insert(name.clone(), Value::from(doc.version));
            }
        }
        let gate = self.store.create_gate_with_id(
            gate_id,
            task_id.to_string(),
            req.worker_id.clone(),
            GateKind::HumanReview,
            req.title.clone(),
            req.summary.clone(),
            req.artifact_refs,
            req.options,
            serde_json::json!({"artifact_versions": versions}),
        )?;
        let _ = self
            .store
            .set_task_status(task_id, TaskStatus::WaitingHuman);
        self.notifier
            .notify(&req.title, &req.summary, Some(task_id));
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
        let gate_id = Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        // Register waiter BEFORE persisting & emitting GateCreated to eliminate fast-resolve race
        self.gate_waiters.lock().await.insert(gate_id.clone(), tx);

        if let Err(err) = self.create_human_gate_with_id(gate_id.clone(), task_id, req) {
            self.gate_waiters.lock().await.remove(&gate_id);
            return Err(err);
        }

        rx.await
            .map_err(|_| anyhow!("human gate {gate_id} waiter dropped before resolution"))
    }

    pub fn list_gates(&self, task_id: Option<&str>, pending_only: bool) -> Result<Vec<HumanGate>> {
        self.store.list_gates(task_id, pending_only)
    }

    pub async fn resolve_gate(&self, gate_id: &str, req: ResolveGateRequest) -> Result<HumanGate> {
        let gate = self
            .store
            .get_gate(gate_id)?
            .ok_or_else(|| anyhow!("审批不存在"))?;
        let option = req.decision_option.as_deref().unwrap_or("").to_lowercase();
        let status = if gate.kind == GateKind::HumanReview && req.status == GateStatus::Approved {
            match option.as_str() {
                "reject" | "deny" | "decline" | "拒绝" | "打回" => GateStatus::Rejected,
                "" | "approve" | "approve & implement" | "批准" | "批准继续" => {
                    GateStatus::Approved
                }
                _ => GateStatus::RevisionRequested,
            }
        } else {
            req.status
        };
        if status == GateStatus::Pending {
            bail!("请选择审批结果")
        }
        if status == GateStatus::Approved
            && gate.kind == GateKind::HumanReview
            && gate
                .artifact_refs
                .iter()
                .any(|name| !gate.metadata["artifact_versions"][name].is_i64())
        {
            bail!("存在未固定版本的文档，请要求重新送审")
        }
        let resolved = self.store.resolve_gate(
            gate_id,
            req.expected_version,
            status,
            req.decision_option.clone(),
            req.decision_comment.clone(),
        )?;

        if resolved.status == GateStatus::Approved
            && resolved.kind == GateKind::PermissionApproval
            && req.allow_scope.as_deref() == Some("task_pattern")
        {
            if let Some(sig) =
                extract_command_pattern(&resolved.title, &resolved.summary, &resolved.metadata)
            {
                let _ = self.store.add_allow_pattern(&resolved.task_id, &sig);
            }
        }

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
                        comment: resolved.decision_comment.clone(),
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
            let _ =
                self.store
                    .update_worker_status(&pending.worker_id, WorkerStatus::Running, None);
            let _ = self.emit(
                Some(resolved.task_id.clone()),
                CoreEvent::WorkerStatusChanged {
                    task_id: resolved.task_id.clone(),
                    worker_id: pending.worker_id,
                    status: WorkerStatus::Running,
                    native_session_id: None,
                },
            );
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

    pub fn list_recent_events(&self, task_id: &str, limit: usize) -> Result<Vec<EventEnvelope>> {
        self.store.list_recent_events(task_id, limit)
    }
}

fn model_context_window(model: Option<&str>) -> i64 {
    let m = model.unwrap_or_default().to_lowercase();
    if m.contains("gemini") {
        1_000_000
    } else if m.contains("gpt-5") || m.contains("codex") || m.contains("o3") || m.contains("o4") {
        400_000
    } else {
        200_000
    }
}

fn sanitize_attachment_name(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("file")
        .trim();
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && *c != '/' && *c != '\\')
        .take(120)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "attachment.bin".to_string()
    } else {
        cleaned
    }
}

fn guess_mime(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".json") {
        "application/json"
    } else if lower.ends_with(".md") || lower.ends_with(".txt") || lower.ends_with(".log") {
        "text/plain"
    } else {
        "application/octet-stream"
    }
}

/// Extracts a deterministic, conservative command signature for "本话题允许同类".
/// Rejects wildcarding across shell chaining operators (`&&`, `||`, `;`, `|`, `` ` ``, `$(`).
pub(crate) fn extract_command_pattern(
    title: &str,
    summary: &str,
    metadata: &Value,
) -> Option<String> {
    let raw = metadata
        .pointer("/params/command")
        .and_then(|v| {
            v.as_str().map(ToString::to_string).or_else(|| {
                v.as_array().map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(" ")
                })
            })
        })
        .or_else(|| {
            metadata
                .pointer("/toolCall/rawInput/command")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .or_else(|| {
            metadata
                .pointer("/toolCall/title")
                .and_then(Value::as_str)
                .map(ToString::to_string)
        })
        .or_else(|| {
            if !summary.trim().is_empty() {
                Some(summary.trim().to_string())
            } else if !title.trim().is_empty() {
                Some(title.trim().to_string())
            } else {
                None
            }
        })?;

    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // If shell chaining or substitution is present, match only the exact command string.
    if ["&&", "||", ";", "|", "`", "$("].iter().any(|op| trimmed.contains(op)) {
        return Some(format!("exact:{trimmed}"));
    }
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.is_empty() {
        return None;
    }
    let bin = tokens[0].rsplit('/').next().unwrap_or(tokens[0]);
    if tokens.len() >= 2 && !tokens[1].starts_with('-') {
        Some(format!("cmd:{bin} {}", tokens[1]))
    } else {
        Some(format!("cmd:{bin}"))
    }
}
