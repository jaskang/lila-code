use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use anyhow::{Context, Result, anyhow, bail};
use chrono::{DateTime, Utc};
use lila_protocol::{
    AccessLevel, AgentProfile, ArtifactDiffResponse, ArtifactSummary, ArtifactVersion,
    ArtifactVersionSummary, AttachmentRef, CoreEvent, EventEnvelope, GateKind, GateStatus,
    HumanGate, ModelProviderView, Project, ProviderKind, QueuedMessage, RuntimeKind, Task,
    TaskKind, TaskOrigin, TaskStatus, TranscriptEntry, UsageDailyBucket, UsageModelBreakdown,
    UsageRange, UsageSummary, Whiteboard, WorkerSession, WorkerStatus,
};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use similar::TextDiff;
use uuid::Uuid;

use crate::config::restrict_file_permissions;
use crate::runtime::api_provider::ProviderCredentials;

#[derive(Debug, Default, Clone)]
pub struct ReconcileReport {
    pub closed_workers: usize,
    pub cancelled_permission_gates: usize,
    pub restored_tasks: usize,
}

mod spaces;

pub struct Store {
    conn: Mutex<Connection>,
}

impl Store {
    fn lock_conn(&self) -> Result<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| anyhow!("database connection mutex poisoned"))
    }

    pub fn open(db_path: &Path) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("failed to create db directory {}", parent.display()))?;
        }
        let conn = Connection::open(db_path)
            .with_context(|| format!("failed to open sqlite db {}", db_path.display()))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        restrict_file_permissions(db_path);

        let store = Self {
            conn: Mutex::new(conn),
        };
        store.migrate()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.migrate()?;
        Ok(store)
    }

    /// Reconciles persisted state after a daemon crash or restart:
    /// - Marks stale in-flight workers as `closed` (their child processes no longer exist)
    /// - Cancels orphaned `permission_approval` gates (runtime callbacks cannot be resumed)
    /// - Restores `waiting_human` tasks that have no remaining pending gates back to `active`
    pub fn reconcile_after_restart(&self) -> Result<ReconcileReport> {
        let now = Utc::now().to_rfc3339();
        let conn = self.lock_conn()?;
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let res: Result<ReconcileReport> = (|| {
            let closed_workers = conn.execute(
                "UPDATE worker_sessions
                 SET status = '\"closed\"', updated_at = ?1
                 WHERE status IN ('\"starting\"', '\"running\"', '\"waiting_approval\"', '\"idle\"')",
                params![now],
            )?;
            let cancelled_permission_gates = conn.execute(
                "UPDATE human_gates
                 SET status = '\"cancelled\"',
                     decision_comment = COALESCE(decision_comment, 'Daemon restarted before approval'),
                     version = version + 1,
                     resolved_at = ?1
                 WHERE kind = '\"permission_approval\"' AND status = '\"pending\"'",
                params![now],
            )?;
            let restored_tasks = conn.execute(
                "UPDATE tasks
                 SET status = '\"active\"', updated_at = ?1
                 WHERE status = '\"waiting_human\"'
                   AND NOT EXISTS (
                       SELECT 1 FROM human_gates g
                       WHERE g.task_id = tasks.id AND g.status = '\"pending\"'
                   )",
                params![now],
            )?;
            Ok(ReconcileReport {
                closed_workers,
                cancelled_permission_gates,
                restored_tasks,
            })
        })();
        match res {
            Ok(report) => {
                conn.execute_batch("COMMIT")?;
                Ok(report)
            }
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(err)
            }
        }
    }

    fn migrate(&self) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                root_path TEXT NOT NULL UNIQUE,
                default_lead_profile TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY,
                project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                workspace_path TEXT NOT NULL,
                branch TEXT,
                status TEXT NOT NULL,
                lead_worker_id TEXT,
                active_skill TEXT,
                whiteboard_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS worker_sessions (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                parent_worker_id TEXT,
                profile_id TEXT NOT NULL,
                runtime TEXT NOT NULL,
                model TEXT NOT NULL,
                access_level TEXT NOT NULL,
                native_session_id TEXT,
                status TEXT NOT NULL,
                title TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS artifacts (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                latest_version INTEGER NOT NULL,
                latest_author TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE(task_id, name)
            );

            CREATE TABLE IF NOT EXISTS artifact_versions (
                id TEXT PRIMARY KEY,
                artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
                version INTEGER NOT NULL,
                content TEXT NOT NULL,
                author TEXT NOT NULL,
                change_summary TEXT,
                created_at TEXT NOT NULL,
                UNIQUE(artifact_id, version)
            );

            CREATE TABLE IF NOT EXISTS human_gates (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                worker_id TEXT,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL,
                artifact_refs_json TEXT NOT NULL,
                options_json TEXT NOT NULL,
                metadata_json TEXT NOT NULL,
                status TEXT NOT NULL,
                decision_option TEXT,
                decision_comment TEXT,
                version INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                resolved_at TEXT
            );

            CREATE TABLE IF NOT EXISTS event_log (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp TEXT NOT NULL,
                task_id TEXT,
                payload_json TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS model_providers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                kind TEXT NOT NULL,
                base_url TEXT NOT NULL,
                api_key TEXT NOT NULL,
                default_model TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS agent_profiles (
                id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                runtime TEXT NOT NULL,
                provider_id TEXT,
                model TEXT NOT NULL,
                effort TEXT,
                mode TEXT,
                default_access TEXT NOT NULL,
                description TEXT NOT NULL,
                sort_order INTEGER NOT NULL DEFAULT 100
            );

            CREATE TABLE IF NOT EXISTS usage_records (
                id TEXT PRIMARY KEY,
                task_id TEXT,
                worker_id TEXT,
                source_label TEXT NOT NULL,
                model TEXT NOT NULL,
                input_tokens INTEGER NOT NULL,
                output_tokens INTEGER NOT NULL,
                latency_ms INTEGER NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS app_kv (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS task_queue (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                item_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS task_attachments (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                mime TEXT NOT NULL,
                size INTEGER NOT NULL,
                is_image INTEGER NOT NULL,
                rel_path TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS task_allow_patterns (
                id TEXT PRIMARY KEY,
                task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
                pattern TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(task_id, pattern)
            );

            CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
            CREATE INDEX IF NOT EXISTS idx_workers_task ON worker_sessions(task_id);
            CREATE INDEX IF NOT EXISTS idx_artifacts_task ON artifacts(task_id);
            CREATE INDEX IF NOT EXISTS idx_gates_task ON human_gates(task_id);
            CREATE INDEX IF NOT EXISTS idx_event_log_task ON event_log(task_id, seq);
            CREATE INDEX IF NOT EXISTS idx_usage_created ON usage_records(created_at);
            CREATE INDEX IF NOT EXISTS idx_task_queue_task ON task_queue(task_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_task_attachments_task ON task_attachments(task_id);
            CREATE INDEX IF NOT EXISTS idx_task_allow_patterns_task ON task_allow_patterns(task_id);
            "#,
        )?;

        ensure_column(&conn, "tasks", "kind", "TEXT NOT NULL DEFAULT '\"subtask\"'")?;
        ensure_column(&conn, "tasks", "parent_task_id", "TEXT")?;
        ensure_column(&conn, "tasks", "source_message_id", "TEXT")?;
        ensure_column(&conn, "tasks", "origin_json", "TEXT")?;

        spaces::migrate(&conn)?;
        // Remove legacy auto-seeded built-in role presets (sort_order < 100) while preserving
        // any user-created custom profiles (sort_order >= 100).
        conn.execute(
            "DELETE FROM agent_profiles
             WHERE sort_order < 100
               AND id IN ('neon-architect', 'neon-verifier', 'astra-reviewer', 'astra-builder', 'astra-verifier')",
            [],
        )?;
        Ok(())
    }

    pub fn create_project(
        &self,
        name: String,
        root_path: String,
        default_lead_profile: String,
    ) -> Result<Project> {
        Ok(self
            .insert_project("work", name, root_path, default_lead_profile, false, false)?
            .project)
    }

    pub fn list_projects(&self) -> Result<Vec<Project>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, root_path, default_lead_profile, created_at, updated_at
             FROM projects ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(Project {
                id: row.get(0)?,
                name: row.get(1)?,
                root_path: row.get(2)?,
                default_lead_profile: row.get(3)?,
                created_at: parse_dt(row.get::<_, String>(4)?),
                updated_at: parse_dt(row.get::<_, String>(5)?),
            })
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn get_project(&self, project_id: &str) -> Result<Option<Project>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, name, root_path, default_lead_profile, created_at, updated_at
             FROM projects WHERE id = ?1",
            params![project_id],
            |row| {
                Ok(Project {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    root_path: row.get(2)?,
                    default_lead_profile: row.get(3)?,
                    created_at: parse_dt(row.get::<_, String>(4)?),
                    updated_at: parse_dt(row.get::<_, String>(5)?),
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn create_task(
        &self,
        project_id: String,
        title: String,
        workspace_path: String,
        branch: Option<String>,
        active_skill: Option<String>,
        whiteboard: Whiteboard,
    ) -> Result<Task> {
        self.create_task_detailed(
            project_id,
            title,
            workspace_path,
            branch,
            TaskKind::Subtask,
            None,
            None,
            None,
            active_skill,
            whiteboard,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_task_detailed(
        &self,
        project_id: String,
        title: String,
        workspace_path: String,
        branch: Option<String>,
        kind: TaskKind,
        parent_task_id: Option<String>,
        source_message_id: Option<String>,
        origin: Option<TaskOrigin>,
        active_skill: Option<String>,
        whiteboard: Whiteboard,
    ) -> Result<Task> {
        let now = Utc::now();
        let task = Task {
            id: Uuid::new_v4().to_string(),
            project_id,
            title,
            workspace_path,
            branch,
            status: TaskStatus::Active,
            kind,
            parent_task_id,
            source_message_id,
            origin,
            lead_worker_id: None,
            active_skill,
            whiteboard,
            created_at: now,
            updated_at: now,
        };
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO tasks (id, project_id, title, workspace_path, branch, status, lead_worker_id, active_skill, whiteboard_json, created_at, updated_at, kind, parent_task_id, source_message_id, origin_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                task.id,
                task.project_id,
                task.title,
                task.workspace_path,
                task.branch,
                serde_json::to_string(&task.status)?,
                task.lead_worker_id,
                task.active_skill,
                serde_json::to_string(&task.whiteboard)?,
                task.created_at.to_rfc3339(),
                task.updated_at.to_rfc3339(),
                serde_json::to_string(&task.kind)?,
                task.parent_task_id,
                task.source_message_id,
                task.origin.as_ref().map(serde_json::to_string).transpose()?,
            ],
        )?;
        Ok(task)
    }

    pub fn list_tasks(&self, project_id: Option<&str>) -> Result<Vec<Task>> {
        let conn = self.lock_conn()?;
        let (sql, bound): (&str, Vec<&str>) = match project_id {
            Some(pid) => (
                "SELECT id, project_id, title, workspace_path, branch, status, lead_worker_id, active_skill, whiteboard_json, created_at, updated_at, kind, parent_task_id, source_message_id, origin_json
                 FROM tasks WHERE project_id = ?1 ORDER BY updated_at DESC",
                vec![pid],
            ),
            None => (
                "SELECT id, project_id, title, workspace_path, branch, status, lead_worker_id, active_skill, whiteboard_json, created_at, updated_at, kind, parent_task_id, source_message_id, origin_json
                 FROM tasks ORDER BY updated_at DESC",
                vec![],
            ),
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = if let Some(pid) = bound.first() {
            stmt.query_map(params![pid], map_task_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], map_task_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        };
        Ok(rows)
    }

    pub fn get_task(&self, task_id: &str) -> Result<Option<Task>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, project_id, title, workspace_path, branch, status, lead_worker_id, active_skill, whiteboard_json, created_at, updated_at, kind, parent_task_id, source_message_id, origin_json
             FROM tasks WHERE id = ?1",
            params![task_id],
            map_task_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn update_task_whiteboard(&self, task_id: &str, whiteboard: Whiteboard) -> Result<Task> {
        let now = Utc::now();
        {
            let conn = self.lock_conn()?;
            let affected = conn.execute(
                "UPDATE tasks SET whiteboard_json = ?1, updated_at = ?2 WHERE id = ?3",
                params![
                    serde_json::to_string(&whiteboard)?,
                    now.to_rfc3339(),
                    task_id
                ],
            )?;
            if affected == 0 {
                bail!("task not found: {task_id}");
            }
        }
        self.get_task(task_id)?
            .ok_or_else(|| anyhow!("task not found after update: {task_id}"))
    }

    pub fn set_task_status(&self, task_id: &str, status: TaskStatus) -> Result<Task> {
        let now = Utc::now();
        {
            let conn = self.lock_conn()?;
            conn.execute(
                "UPDATE tasks SET status = ?1, updated_at = ?2 WHERE id = ?3",
                params![serde_json::to_string(&status)?, now.to_rfc3339(), task_id],
            )?;
        }
        self.get_task(task_id)?
            .ok_or_else(|| anyhow!("task not found: {task_id}"))
    }

    pub fn update_project_name(&self, project_id: &str, name: &str) -> Result<Project> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            bail!("请填写项目名称");
        }
        let now = Utc::now();
        {
            let conn = self.lock_conn()?;
            let affected = conn.execute(
                "UPDATE projects SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![trimmed, now.to_rfc3339(), project_id],
            )?;
            if affected == 0 {
                bail!("project not found: {project_id}");
            }
            conn.execute(
                "UPDATE tasks SET title = ?1, updated_at = ?2
                 WHERE id IN (SELECT chat_id FROM space_projects WHERE project_id = ?3)",
                params![trimmed, now.to_rfc3339(), project_id],
            )?;
        }
        self.get_project(project_id)?
            .ok_or_else(|| anyhow!("project not found after rename: {project_id}"))
    }

    pub fn clear_worker_native_sessions(&self, task_id: &str) -> Result<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.lock_conn()?;
        conn.execute(
            "UPDATE worker_sessions SET native_session_id = NULL, updated_at = ?1 WHERE task_id = ?2",
            params![now, task_id],
        )?;
        Ok(())
    }

    pub fn delete_project(&self, project_id: &str) -> Result<()> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM event_log WHERE task_id IN (SELECT id FROM tasks WHERE project_id=?1)",
            [project_id],
        )?;
        let affected = tx.execute("DELETE FROM projects WHERE id = ?1", params![project_id])?;
        tx.commit()?;
        if affected == 0 {
            bail!("project not found: {project_id}");
        }
        Ok(())
    }

    pub fn update_task(
        &self,
        task_id: &str,
        title: Option<String>,
        status: Option<TaskStatus>,
        active_skill: Option<Option<String>>,
    ) -> Result<Task> {
        let existing = self
            .get_task(task_id)?
            .ok_or_else(|| anyhow!("task not found: {task_id}"))?;
        let next_title = title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .unwrap_or(existing.title);
        let next_status = status.unwrap_or(existing.status);
        let next_skill = active_skill.unwrap_or(existing.active_skill);
        let now = Utc::now();
        {
            let conn = self.lock_conn()?;
            conn.execute(
                "UPDATE tasks SET title = ?1, status = ?2, active_skill = ?3, updated_at = ?4 WHERE id = ?5",
                params![
                    next_title,
                    serde_json::to_string(&next_status)?,
                    next_skill,
                    now.to_rfc3339(),
                    task_id,
                ],
            )?;
        }
        self.get_task(task_id)?
            .ok_or_else(|| anyhow!("task not found after update: {task_id}"))
    }

    pub fn delete_task(&self, task_id: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute("DELETE FROM event_log WHERE task_id = ?1", params![task_id])?;
        let affected = conn.execute("DELETE FROM tasks WHERE id = ?1", params![task_id])?;
        if affected == 0 {
            bail!("task not found: {task_id}");
        }
        Ok(())
    }

    pub fn set_task_lead_worker(&self, task_id: &str, worker_id: &str) -> Result<()> {
        let now = Utc::now();
        let conn = self.lock_conn()?;
        conn.execute(
            "UPDATE tasks SET lead_worker_id = COALESCE(lead_worker_id, ?1), updated_at = ?2 WHERE id = ?3",
            params![worker_id, now.to_rfc3339(), task_id],
        )?;
        Ok(())
    }

    pub fn create_worker_session(
        &self,
        task_id: String,
        parent_worker_id: Option<String>,
        profile_id: String,
        runtime: RuntimeKind,
        model: String,
        access_level: AccessLevel,
        title: String,
    ) -> Result<WorkerSession> {
        let now = Utc::now();
        let worker = WorkerSession {
            id: Uuid::new_v4().to_string(),
            task_id,
            parent_worker_id,
            profile_id,
            runtime,
            model,
            access_level,
            native_session_id: None,
            status: WorkerStatus::Starting,
            title,
            created_at: now,
            updated_at: now,
        };
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO worker_sessions
             (id, task_id, parent_worker_id, profile_id, runtime, model, access_level, native_session_id, status, title, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                worker.id,
                worker.task_id,
                worker.parent_worker_id,
                worker.profile_id,
                serde_json::to_string(&worker.runtime)?,
                worker.model,
                serde_json::to_string(&worker.access_level)?,
                worker.native_session_id,
                serde_json::to_string(&worker.status)?,
                worker.title,
                worker.created_at.to_rfc3339(),
                worker.updated_at.to_rfc3339(),
            ],
        )?;
        Ok(worker)
    }

    pub fn update_worker_status(
        &self,
        worker_id: &str,
        status: WorkerStatus,
        native_session_id: Option<String>,
    ) -> Result<WorkerSession> {
        let now = Utc::now();
        {
            let conn = self.lock_conn()?;
            conn.execute(
                "UPDATE worker_sessions
                 SET status = ?1,
                     native_session_id = COALESCE(?2, native_session_id),
                     updated_at = ?3
                 WHERE id = ?4",
                params![
                    serde_json::to_string(&status)?,
                    native_session_id,
                    now.to_rfc3339(),
                    worker_id
                ],
            )?;
        }
        self.get_worker(worker_id)?
            .ok_or_else(|| anyhow!("worker not found: {worker_id}"))
    }

    pub fn get_worker(&self, worker_id: &str) -> Result<Option<WorkerSession>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, task_id, parent_worker_id, profile_id, runtime, model, access_level, native_session_id, status, title, created_at, updated_at
             FROM worker_sessions WHERE id = ?1",
            params![worker_id],
            map_worker_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_workers(&self, task_id: &str) -> Result<Vec<WorkerSession>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, task_id, parent_worker_id, profile_id, runtime, model, access_level, native_session_id, status, title, created_at, updated_at
             FROM worker_sessions WHERE task_id = ?1 ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map(params![task_id], map_worker_row)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn write_artifact(
        &self,
        task_id: &str,
        name: &str,
        content: String,
        author: String,
        change_summary: Option<String>,
    ) -> Result<(ArtifactSummary, ArtifactVersion)> {
        self.write_artifact_from(task_id, name, content, author, change_summary, None)
    }

    pub(crate) fn write_artifact_from(
        &self,
        task_id: &str,
        name: &str,
        content: String,
        author: String,
        change_summary: Option<String>,
        base: Option<i64>,
    ) -> Result<(ArtifactSummary, ArtifactVersion)> {
        let clean_name = validate_artifact_name(name)?;
        let now = Utc::now();
        let conn = self.lock_conn()?;
        conn.execute_batch("BEGIN IMMEDIATE")?;

        let result: Result<(ArtifactSummary, ArtifactVersion)> = (|| {
            let existing: Option<(String, i64)> = conn
                .query_row(
                    "SELECT id, latest_version FROM artifacts WHERE task_id = ?1 AND name = ?2",
                    params![task_id, clean_name],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;

            if base.is_some_and(|expected| existing.as_ref().map(|(_, v)| *v) != Some(expected)) {
                bail!("文档已更新，请复制草稿后打开最新版再合并")
            }
            let (artifact_id, next_version) = match existing {
                Some((id, current_ver)) => {
                    let next = current_ver + 1;
                    conn.execute(
                        "UPDATE artifacts SET latest_version = ?1, latest_author = ?2, updated_at = ?3 WHERE id = ?4",
                        params![next, author, now.to_rfc3339(), id],
                    )?;
                    (id, next)
                }
                None => {
                    let id = Uuid::new_v4().to_string();
                    conn.execute(
                        "INSERT INTO artifacts (id, task_id, name, latest_version, latest_author, updated_at)
                         VALUES (?1, ?2, ?3, 1, ?4, ?5)",
                        params![id, task_id, clean_name, author, now.to_rfc3339()],
                    )?;
                    (id, 1)
                }
            };

            let ver = ArtifactVersion {
                id: Uuid::new_v4().to_string(),
                artifact_id: artifact_id.clone(),
                version: next_version,
                content,
                author: author.clone(),
                change_summary,
                created_at: now,
            };
            conn.execute(
                "INSERT INTO artifact_versions (id, artifact_id, version, content, author, change_summary, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    ver.id,
                    ver.artifact_id,
                    ver.version,
                    ver.content,
                    ver.author,
                    ver.change_summary,
                    ver.created_at.to_rfc3339(),
                ],
            )?;

            let summary = ArtifactSummary {
                id: artifact_id,
                task_id: task_id.to_string(),
                name: clean_name.to_string(),
                latest_version: next_version,
                latest_author: author,
                updated_at: now,
            };
            Ok((summary, ver))
        })();

        match result {
            Ok(pair) => {
                conn.execute_batch("COMMIT")?;
                Ok(pair)
            }
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK");
                Err(err)
            }
        }
    }

    pub fn list_artifact_versions(
        &self,
        task_id: &str,
        name: &str,
    ) -> Result<Vec<ArtifactVersionSummary>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT av.version, av.author, av.change_summary, av.created_at
             FROM artifact_versions av
             INNER JOIN artifacts a ON a.id = av.artifact_id
             WHERE a.task_id = ?1 AND a.name = ?2
             ORDER BY av.version DESC",
        )?;
        let rows = stmt.query_map(params![task_id, name], |row| {
            Ok(ArtifactVersionSummary {
                version: row.get(0)?,
                author: row.get(1)?,
                change_summary: row.get(2)?,
                created_at: parse_dt(row.get::<_, String>(3)?),
            })
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn list_artifacts(&self, task_id: &str) -> Result<Vec<ArtifactSummary>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, task_id, name, latest_version, latest_author, updated_at
             FROM artifacts WHERE task_id = ?1 ORDER BY updated_at DESC",
        )?;
        let rows = stmt.query_map(params![task_id], |row| {
            Ok(ArtifactSummary {
                id: row.get(0)?,
                task_id: row.get(1)?,
                name: row.get(2)?,
                latest_version: row.get(3)?,
                latest_author: row.get(4)?,
                updated_at: parse_dt(row.get::<_, String>(5)?),
            })
        })?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn read_artifact(
        &self,
        task_id: &str,
        name: &str,
        version: Option<i64>,
    ) -> Result<Option<ArtifactVersion>> {
        let conn = self.lock_conn()?;
        let target: Option<(String, i64)> = conn
            .query_row(
                "SELECT id, latest_version FROM artifacts WHERE task_id = ?1 AND name = ?2",
                params![task_id, name],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((artifact_id, latest)) = target else {
            return Ok(None);
        };
        let requested = version.unwrap_or(latest);
        conn.query_row(
            "SELECT id, artifact_id, version, content, author, change_summary, created_at
             FROM artifact_versions WHERE artifact_id = ?1 AND version = ?2",
            params![artifact_id, requested],
            |row| {
                Ok(ArtifactVersion {
                    id: row.get(0)?,
                    artifact_id: row.get(1)?,
                    version: row.get(2)?,
                    content: row.get(3)?,
                    author: row.get(4)?,
                    change_summary: row.get(5)?,
                    created_at: parse_dt(row.get::<_, String>(6)?),
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn diff_artifact(
        &self,
        task_id: &str,
        name: &str,
        from_version: i64,
        to_version: i64,
    ) -> Result<ArtifactDiffResponse> {
        let old = self
            .read_artifact(task_id, name, Some(from_version))?
            .ok_or_else(|| anyhow!("artifact {name} v{from_version} not found"))?;
        let new = self
            .read_artifact(task_id, name, Some(to_version))?
            .ok_or_else(|| anyhow!("artifact {name} v{to_version} not found"))?;

        let diff = TextDiff::from_lines(&old.content, &new.content);
        let unified_diff = diff
            .unified_diff()
            .header(
                &format!("{name}@v{from_version}"),
                &format!("{name}@v{to_version}"),
            )
            .to_string();

        Ok(ArtifactDiffResponse {
            name: name.to_string(),
            from_version,
            to_version,
            unified_diff,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_gate(
        &self,
        task_id: String,
        worker_id: Option<String>,
        kind: GateKind,
        title: String,
        summary: String,
        artifact_refs: Vec<String>,
        options: Vec<String>,
        metadata: Value,
    ) -> Result<HumanGate> {
        self.create_gate_with_id(
            Uuid::new_v4().to_string(),
            task_id,
            worker_id,
            kind,
            title,
            summary,
            artifact_refs,
            options,
            metadata,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_gate_with_id(
        &self,
        id: String,
        task_id: String,
        worker_id: Option<String>,
        kind: GateKind,
        title: String,
        summary: String,
        artifact_refs: Vec<String>,
        options: Vec<String>,
        metadata: Value,
    ) -> Result<HumanGate> {
        let now = Utc::now();
        let gate = HumanGate {
            id,
            task_id,
            worker_id,
            kind,
            title,
            summary,
            artifact_refs,
            options,
            metadata,
            status: GateStatus::Pending,
            decision_option: None,
            decision_comment: None,
            version: 1,
            created_at: now,
            resolved_at: None,
        };
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO human_gates
             (id, task_id, worker_id, kind, title, summary, artifact_refs_json, options_json, metadata_json, status, decision_option, decision_comment, version, created_at, resolved_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, NULL, 1, ?11, NULL)",
            params![
                gate.id,
                gate.task_id,
                gate.worker_id,
                serde_json::to_string(&gate.kind)?,
                gate.title,
                gate.summary,
                serde_json::to_string(&gate.artifact_refs)?,
                serde_json::to_string(&gate.options)?,
                serde_json::to_string(&gate.metadata)?,
                serde_json::to_string(&gate.status)?,
                gate.created_at.to_rfc3339(),
            ],
        )?;
        Ok(gate)
    }

    pub fn cancel_pending_gates_for_worker(
        &self,
        worker_id: &str,
        reason: &str,
    ) -> Result<Vec<HumanGate>> {
        let pending: Vec<HumanGate> = {
            let conn = self.lock_conn()?;
            let mut stmt = conn.prepare(
                "SELECT id, task_id, worker_id, kind, title, summary, artifact_refs_json, options_json, metadata_json, status, decision_option, decision_comment, version, created_at, resolved_at
                 FROM human_gates WHERE worker_id = ?1 AND status = '\"pending\"'",
            )?;
            let rows = stmt.query_map(params![worker_id], map_gate_row)?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?
        };

        let mut cancelled = Vec::new();
        for g in pending {
            if let Ok(resolved) = self.resolve_gate(
                &g.id,
                g.version,
                GateStatus::Cancelled,
                None,
                Some(reason.to_string()),
            ) {
                cancelled.push(resolved);
            }
        }
        Ok(cancelled)
    }

    pub fn list_gates(&self, task_id: Option<&str>, pending_only: bool) -> Result<Vec<HumanGate>> {
        let conn = self.lock_conn()?;
        let mut sql = String::from(
            "SELECT id, task_id, worker_id, kind, title, summary, artifact_refs_json, options_json, metadata_json, status, decision_option, decision_comment, version, created_at, resolved_at
             FROM human_gates WHERE 1=1",
        );
        if task_id.is_some() {
            sql.push_str(" AND task_id = ?1");
        }
        if pending_only {
            sql.push_str(" AND status = '\"pending\"'");
        }
        sql.push_str(" ORDER BY created_at DESC");

        let mut stmt = conn.prepare(&sql)?;
        let rows = if let Some(tid) = task_id {
            stmt.query_map(params![tid], map_gate_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], map_gate_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?
        };
        Ok(rows)
    }

    pub fn get_gate(&self, gate_id: &str) -> Result<Option<HumanGate>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, task_id, worker_id, kind, title, summary, artifact_refs_json, options_json, metadata_json, status, decision_option, decision_comment, version, created_at, resolved_at
             FROM human_gates WHERE id = ?1",
            params![gate_id],
            map_gate_row,
        )
        .optional()
        .map_err(Into::into)
    }

    /// Optimistic-locked (CAS) gate resolution so desktop and future mobile clients never double-apply.
    pub fn resolve_gate(
        &self,
        gate_id: &str,
        expected_version: i64,
        status: GateStatus,
        decision_option: Option<String>,
        decision_comment: Option<String>,
    ) -> Result<HumanGate> {
        let now = Utc::now();
        {
            let conn = self.lock_conn()?;
            let affected = conn.execute(
                "UPDATE human_gates
                 SET status = ?1,
                     decision_option = ?2,
                     decision_comment = ?3,
                     version = version + 1,
                     resolved_at = ?4
                 WHERE id = ?5 AND version = ?6 AND status = '\"pending\"'",
                params![
                    serde_json::to_string(&status)?,
                    decision_option,
                    decision_comment,
                    now.to_rfc3339(),
                    gate_id,
                    expected_version,
                ],
            )?;
            if affected == 0 {
                bail!(
                    "gate {gate_id} already resolved or version conflict (expected v{expected_version})"
                );
            }
        }
        self.get_gate(gate_id)?
            .ok_or_else(|| anyhow!("gate not found after resolve: {gate_id}"))
    }

    pub fn append_event(
        &self,
        task_id: Option<String>,
        payload: CoreEvent,
    ) -> Result<EventEnvelope> {
        let now = Utc::now();
        let payload_json = serde_json::to_string(&payload)?;
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO event_log (timestamp, task_id, payload_json) VALUES (?1, ?2, ?3)",
            params![now.to_rfc3339(), task_id, payload_json],
        )?;
        let seq = conn.last_insert_rowid();
        Ok(EventEnvelope {
            seq,
            timestamp: now,
            task_id,
            payload,
        })
    }

    pub fn list_events_after(
        &self,
        after_seq: i64,
        task_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<EventEnvelope>> {
        let conn = self.lock_conn()?;
        let limit_i64 = limit as i64;
        if let Some(tid) = task_id {
            let mut stmt = conn.prepare(
                "SELECT seq, timestamp, task_id, payload_json
                 FROM event_log WHERE seq > ?1 AND task_id = ?2 ORDER BY seq ASC LIMIT ?3",
            )?;
            let rows = stmt
                .query_map(params![after_seq, tid, limit_i64], map_event_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(rows)
        } else {
            let mut stmt = conn.prepare(
                "SELECT seq, timestamp, task_id, payload_json
                 FROM event_log WHERE seq > ?1 ORDER BY seq ASC LIMIT ?2",
            )?;
            let rows = stmt
                .query_map(params![after_seq, limit_i64], map_event_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(rows)
        }
    }

    pub fn list_recent_events(&self, task_id: &str, limit: usize) -> Result<Vec<EventEnvelope>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT seq, timestamp, task_id, payload_json
             FROM event_log WHERE task_id = ?1 ORDER BY seq DESC LIMIT ?2",
        )?;
        let mut rows = stmt
            .query_map(params![task_id, limit as i64], map_event_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows.reverse();
        Ok(rows)
    }

    /// Aggregates persisted events for a task into compact conversation entries per worker,
    /// enabling fast, lossless history hydration after restarts or task switches.
    pub fn list_task_transcript(
        &self,
        task_id: &str,
        worker_filter: Option<&str>,
    ) -> Result<Vec<TranscriptEntry>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT seq, timestamp, task_id, payload_json
             FROM event_log WHERE task_id = ?1 ORDER BY seq ASC",
        )?;
        let rows = stmt
            .query_map(params![task_id], map_event_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut entries: Vec<TranscriptEntry> = Vec::new();
        let mut last_idx_by_worker: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();

        for ev in rows {
            match ev.payload {
                CoreEvent::WorkerTurnCompleted { worker_id, .. } => {
                    last_idx_by_worker.remove(&worker_id);
                }
                CoreEvent::ContextCleared { .. } => {
                    last_idx_by_worker.clear();
                    entries.push(TranscriptEntry {
                        id: format!("ev-{}", ev.seq),
                        seq: ev.seq,
                        worker_id: String::new(),
                        role: "system".to_string(),
                        text: "上下文已清空".to_string(),
                        is_thought: false,
                        is_tool: false,
                        is_error: false,
                        tool_detail: None,
                        entry_kind: Some("context_cleared".to_string()),
                        metadata: None,
                    });
                }
                CoreEvent::TaskCardCreated {
                    subtask_id,
                    title,
                    summary,
                    ..
                } => {
                    last_idx_by_worker.clear();
                    entries.push(TranscriptEntry {
                        id: format!("ev-{}", ev.seq),
                        seq: ev.seq,
                        worker_id: String::new(),
                        role: "system".to_string(),
                        text: title.clone(),
                        is_thought: false,
                        is_tool: false,
                        is_error: false,
                        tool_detail: None,
                        entry_kind: Some("task_card".to_string()),
                        metadata: Some(serde_json::json!({
                            "subtask_id": subtask_id,
                            "title": title,
                            "summary": summary,
                        })),
                    });
                }
                CoreEvent::UserMessageMeta {
                    worker_id,
                    text,
                    metadata,
                    ..
                } => {
                    if let Some(wf) = worker_filter {
                        if wf != worker_id {
                            continue;
                        }
                    }
                    last_idx_by_worker.clear();
                    let idx = entries.len();
                    entries.push(TranscriptEntry {
                        id: format!("ev-{}", ev.seq),
                        seq: ev.seq,
                        worker_id: worker_id.clone(),
                        role: "user".to_string(),
                        text,
                        is_thought: false,
                        is_tool: false,
                        is_error: false,
                        tool_detail: None,
                        entry_kind: Some("message".to_string()),
                        metadata: Some(metadata),
                    });
                    last_idx_by_worker.insert(worker_id, idx);
                }
                CoreEvent::WorkerMessageDelta {
                    worker_id,
                    role,
                    chunk,
                    is_thought,
                    ..
                } => {
                    if let Some(wf) = worker_filter {
                        if wf != worker_id {
                            continue;
                        }
                    }
                    if role == "user" {
                        last_idx_by_worker.clear();
                    }
                    let can_append = last_idx_by_worker
                        .get(&worker_id)
                        .and_then(|&idx| entries.get(idx))
                        .map(|last| {
                            last.role == role
                                && last.is_thought == is_thought
                                && !last.is_tool
                                && !last.is_error
                                && role != "user"
                        })
                        .unwrap_or(false);

                    if can_append {
                        let idx = last_idx_by_worker[&worker_id];
                        entries[idx].text.push_str(&chunk);
                        entries[idx].seq = ev.seq;
                    } else {
                        let idx = entries.len();
                        entries.push(TranscriptEntry {
                            id: format!("ev-{}", ev.seq),
                            seq: ev.seq,
                            worker_id: worker_id.clone(),
                            role,
                            text: chunk,
                            is_thought,
                            is_tool: false,
                            is_error: false,
                            tool_detail: None,
                            entry_kind: Some(if is_thought { "thought" } else { "message" }.to_string()),
                            metadata: None,
                        });
                        last_idx_by_worker.insert(worker_id, idx);
                    }
                }
                CoreEvent::WorkerToolActivity {
                    worker_id,
                    tool_name,
                    status,
                    detail,
                    ..
                } => {
                    if let Some(wf) = worker_filter {
                        if wf != worker_id {
                            continue;
                        }
                    }
                    let idx = entries.len();
                    entries.push(TranscriptEntry {
                        id: format!("ev-{}", ev.seq),
                        seq: ev.seq,
                        worker_id: worker_id.clone(),
                        role: "tool".to_string(),
                        text: format!("{tool_name} · {status}"),
                        is_thought: false,
                        is_tool: true,
                        is_error: false,
                        tool_detail: summarize_tool_detail(&detail),
                        entry_kind: Some("tool".to_string()),
                        metadata: if detail.is_null() { None } else { Some(detail) },
                    });
                    last_idx_by_worker.insert(worker_id, idx);
                }
                CoreEvent::WorkerError {
                    worker_id, message, ..
                } => {
                    if let Some(wf) = worker_filter {
                        if wf != worker_id {
                            continue;
                        }
                    }
                    let idx = entries.len();
                    entries.push(TranscriptEntry {
                        id: format!("ev-{}", ev.seq),
                        seq: ev.seq,
                        worker_id: worker_id.clone(),
                        role: "error".to_string(),
                        text: message,
                        is_thought: false,
                        is_tool: false,
                        is_error: true,
                        tool_detail: None,
                        entry_kind: Some("error".to_string()),
                        metadata: None,
                    });
                    last_idx_by_worker.insert(worker_id, idx);
                }
                _ => {}
            }
        }
        Ok(entries)
    }

    pub fn latest_seq(&self) -> Result<i64> {
        let conn = self.lock_conn()?;
        let seq: Option<i64> = conn
            .query_row("SELECT MAX(seq) FROM event_log", [], |row| row.get(0))
            .optional()?
            .flatten();
        Ok(seq.unwrap_or(0))
    }

    // ---- Task Queue ----
    pub fn enqueue_message(&self, item: &QueuedMessage) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO task_queue (id, task_id, item_json, created_at) VALUES (?1, ?2, ?3, ?4)",
            params![
                item.id,
                item.task_id,
                serde_json::to_string(item)?,
                item.created_at.to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn list_queue(&self, task_id: &str) -> Result<Vec<QueuedMessage>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT item_json FROM task_queue WHERE task_id = ?1 ORDER BY rowid ASC",
        )?;
        let rows = stmt.query_map(params![task_id], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for raw in rows {
            if let Ok(item) = serde_json::from_str::<QueuedMessage>(&raw?) {
                out.push(item);
            }
        }
        Ok(out)
    }

    pub fn list_all_queues(&self) -> Result<std::collections::HashMap<String, Vec<QueuedMessage>>> {
        let conn = self.lock_conn()?;
        let mut stmt =
            conn.prepare("SELECT task_id, item_json FROM task_queue ORDER BY rowid ASC")?;
        let mut rows = stmt.query([])?;
        let mut out: std::collections::HashMap<String, Vec<QueuedMessage>> = Default::default();
        while let Some(r) = rows.next()? {
            let tid: String = r.get(0)?;
            let raw: String = r.get(1)?;
            if let Ok(item) = serde_json::from_str::<QueuedMessage>(&raw) {
                out.entry(tid).or_default().push(item);
            }
        }
        Ok(out)
    }

    pub fn pop_queue_head(&self, task_id: &str) -> Result<Option<QueuedMessage>> {
        let conn = self.lock_conn()?;
        let row: Option<(String, String)> = conn
            .query_row(
                "SELECT id, item_json FROM task_queue WHERE task_id = ?1 ORDER BY rowid ASC LIMIT 1",
                params![task_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((id, raw)) = row else {
            return Ok(None);
        };
        conn.execute("DELETE FROM task_queue WHERE id = ?1", params![id])?;
        Ok(Some(serde_json::from_str(&raw)?))
    }

    pub fn take_queue_item(&self, task_id: &str, item_id: &str) -> Result<Option<QueuedMessage>> {
        let conn = self.lock_conn()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT item_json FROM task_queue WHERE task_id = ?1 AND id = ?2",
                params![task_id, item_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(raw) = raw else {
            return Ok(None);
        };
        conn.execute(
            "DELETE FROM task_queue WHERE task_id = ?1 AND id = ?2",
            params![task_id, item_id],
        )?;
        Ok(Some(serde_json::from_str(&raw)?))
    }

    pub fn delete_queue_item(&self, task_id: &str, item_id: &str) -> Result<bool> {
        let conn = self.lock_conn()?;
        let affected = conn.execute(
            "DELETE FROM task_queue WHERE task_id = ?1 AND id = ?2",
            params![task_id, item_id],
        )?;
        Ok(affected > 0)
    }

    // ---- Attachments ----
    pub fn insert_attachment(&self, att: &AttachmentRef, rel_path: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO task_attachments (id, task_id, name, mime, size, is_image, rel_path, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                att.id,
                att.task_id,
                att.name,
                att.mime,
                att.size as i64,
                att.is_image as i64,
                rel_path,
                Utc::now().to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn get_attachment(&self, id: &str) -> Result<Option<(AttachmentRef, String)>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, task_id, name, mime, size, is_image, rel_path FROM task_attachments WHERE id = ?1",
            params![id],
            |r| {
                let att = AttachmentRef {
                    id: r.get(0)?,
                    task_id: r.get(1)?,
                    name: r.get(2)?,
                    mime: r.get(3)?,
                    size: r.get::<_, i64>(4)?.max(0) as u64,
                    is_image: r.get::<_, i64>(5)? != 0,
                };
                let rel_path: String = r.get(6)?;
                Ok((att, rel_path))
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn list_attachments_by_ids(
        &self,
        task_id: &str,
        ids: &[String],
    ) -> Result<Vec<(AttachmentRef, String)>> {
        let mut out = Vec::new();
        for id in ids {
            if let Some((att, rel)) = self.get_attachment(id)? {
                if att.task_id == task_id {
                    out.push((att, rel));
                }
            }
        }
        Ok(out)
    }

    // ---- Task Command Allow-Patterns ----
    pub fn add_allow_pattern(&self, task_id: &str, pattern: &str) -> Result<()> {
        let p = pattern.trim();
        if p.is_empty() {
            return Ok(());
        }
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT OR IGNORE INTO task_allow_patterns (id, task_id, pattern, created_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![Uuid::new_v4().to_string(), task_id, p, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    pub fn list_allow_patterns(&self, task_id: &str) -> Result<Vec<String>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT pattern FROM task_allow_patterns WHERE task_id = ?1 ORDER BY rowid ASC",
        )?;
        let rows = stmt.query_map(params![task_id], |r| r.get::<_, String>(0))?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn task_usage_tokens_since(
        &self,
        task_id: &str,
        since_rfc3339: Option<&str>,
    ) -> Result<(i64, Option<String>)> {
        let conn = self.lock_conn()?;
        let (tokens, model): (i64, Option<String>) = if let Some(since) = since_rfc3339 {
            let sum: i64 = conn.query_row(
                "SELECT COALESCE(SUM(input_tokens + output_tokens), 0)
                 FROM usage_records WHERE task_id = ?1 AND created_at > ?2",
                params![task_id, since],
                |r| r.get(0),
            )?;
            let last_model: Option<String> = conn
                .query_row(
                    "SELECT model FROM usage_records WHERE task_id = ?1 AND created_at > ?2 ORDER BY created_at DESC LIMIT 1",
                    params![task_id, since],
                    |r| r.get(0),
                )
                .optional()?;
            (sum, last_model)
        } else {
            let sum: i64 = conn.query_row(
                "SELECT COALESCE(SUM(input_tokens + output_tokens), 0)
                 FROM usage_records WHERE task_id = ?1",
                params![task_id],
                |r| r.get(0),
            )?;
            let last_model: Option<String> = conn
                .query_row(
                    "SELECT model FROM usage_records WHERE task_id = ?1 ORDER BY created_at DESC LIMIT 1",
                    params![task_id],
                    |r| r.get(0),
                )
                .optional()?;
            (sum, last_model)
        };
        Ok((tokens, model))
    }

    pub fn last_context_clear_time(&self, task_id: &str) -> Result<Option<String>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT timestamp FROM event_log
             WHERE task_id = ?1 AND payload_json LIKE '%\"context_cleared\"%'
             ORDER BY seq DESC LIMIT 1",
            params![task_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(Into::into)
    }

    // ---- Key-Value Settings ----
    pub fn get_kv(&self, key: &str) -> Result<Option<String>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT value FROM app_kv WHERE key = ?1",
            params![key],
            |r| r.get(0),
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn set_kv(&self, key: &str, value: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO app_kv (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    // ---- Model Providers ----
    pub fn create_provider(
        &self,
        name: String,
        kind: ProviderKind,
        base_url: String,
        api_key: String,
        default_model: String,
    ) -> Result<ModelProviderView> {
        let now = Utc::now();
        let id = Uuid::new_v4().to_string();
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO model_providers (id, name, kind, base_url, api_key, default_model, enabled, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?8)",
            params![
                id,
                name,
                serde_json::to_string(&kind)?,
                base_url,
                api_key,
                default_model,
                now.to_rfc3339(),
                now.to_rfc3339(),
            ],
        )?;
        Ok(ModelProviderView {
            id,
            name,
            kind,
            base_url,
            default_model,
            has_secret: !api_key.trim().is_empty(),
            enabled: true,
            created_at: now,
            updated_at: now,
        })
    }

    pub fn list_providers(&self) -> Result<Vec<ModelProviderView>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, kind, base_url, api_key, default_model, enabled, created_at, updated_at
             FROM model_providers ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], map_provider_view)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn get_provider_credentials(
        &self,
        provider_id: &str,
        model_override: Option<&str>,
    ) -> Result<Option<ProviderCredentials>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, name, kind, base_url, api_key, default_model
             FROM model_providers WHERE id = ?1",
            params![provider_id],
            |row| {
                let kind_s: String = row.get(2)?;
                let default_model: String = row.get(5)?;
                Ok(ProviderCredentials {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    kind: serde_json::from_str(&kind_s).unwrap_or(ProviderKind::OpenAiCompatible),
                    base_url: row.get(3)?,
                    api_key: row.get(4)?,
                    model: model_override
                        .filter(|m| !m.trim().is_empty())
                        .map(ToString::to_string)
                        .unwrap_or(default_model),
                })
            },
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn update_provider(
        &self,
        provider_id: &str,
        name: Option<String>,
        base_url: Option<String>,
        api_key: Option<String>,
        default_model: Option<String>,
        enabled: Option<bool>,
    ) -> Result<ModelProviderView> {
        let now = Utc::now();
        {
            let conn = self.lock_conn()?;
            let existing: (String, String, String, String, i64) = conn.query_row(
                "SELECT name, base_url, api_key, default_model, enabled FROM model_providers WHERE id = ?1",
                params![provider_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )?;
            let next_name = name.unwrap_or(existing.0);
            let next_url = base_url.unwrap_or(existing.1);
            let next_key = api_key
                .filter(|k| !k.trim().is_empty())
                .unwrap_or(existing.2);
            let next_model = default_model.unwrap_or(existing.3);
            let next_enabled = enabled.map(|b| if b { 1 } else { 0 }).unwrap_or(existing.4);

            conn.execute(
                "UPDATE model_providers
                 SET name = ?1, base_url = ?2, api_key = ?3, default_model = ?4, enabled = ?5, updated_at = ?6
                 WHERE id = ?7",
                params![
                    next_name,
                    next_url,
                    next_key,
                    next_model,
                    next_enabled,
                    now.to_rfc3339(),
                    provider_id,
                ],
            )?;
        }
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, name, kind, base_url, api_key, default_model, enabled, created_at, updated_at
             FROM model_providers WHERE id = ?1",
            params![provider_id],
            map_provider_view,
        )
        .map_err(Into::into)
    }

    pub fn delete_provider(&self, provider_id: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "DELETE FROM model_providers WHERE id = ?1",
            params![provider_id],
        )?;
        Ok(())
    }

    // ---- Agent Profiles ----
    pub fn list_profiles(&self) -> Result<Vec<AgentProfile>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id, display_name, runtime, provider_id, model, effort, mode, default_access, description
             FROM agent_profiles ORDER BY sort_order ASC, id ASC",
        )?;
        let rows = stmt.query_map([], map_profile_row)?;
        rows.collect::<std::result::Result<Vec<_>, _>>()
            .map_err(Into::into)
    }

    pub fn get_profile(&self, profile_id: &str) -> Result<Option<AgentProfile>> {
        let conn = self.lock_conn()?;
        conn.query_row(
            "SELECT id, display_name, runtime, provider_id, model, effort, mode, default_access, description
             FROM agent_profiles WHERE id = ?1",
            params![profile_id],
            map_profile_row,
        )
        .optional()
        .map_err(Into::into)
    }

    pub fn upsert_profile(&self, profile: AgentProfile) -> Result<AgentProfile> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO agent_profiles
             (id, display_name, runtime, provider_id, model, effort, mode, default_access, description, sort_order)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 100)
             ON CONFLICT(id) DO UPDATE SET
               display_name = excluded.display_name,
               runtime = excluded.runtime,
               provider_id = excluded.provider_id,
               model = excluded.model,
               effort = excluded.effort,
               mode = excluded.mode,
               default_access = excluded.default_access,
               description = excluded.description",
            params![
                profile.id,
                profile.display_name,
                serde_json::to_string(&profile.runtime)?,
                profile.provider_id,
                profile.model,
                profile.effort,
                profile.mode,
                serde_json::to_string(&profile.default_access)?,
                profile.description,
            ],
        )?;
        Ok(profile)
    }

    pub fn delete_profile(&self, profile_id: &str) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "DELETE FROM agent_profiles WHERE id = ?1",
            params![profile_id],
        )?;
        Ok(())
    }

    // ---- Local Usage Analytics ----
    #[allow(clippy::too_many_arguments)]
    pub fn record_usage(
        &self,
        task_id: Option<&str>,
        worker_id: Option<&str>,
        source_label: &str,
        model: &str,
        input_tokens: i64,
        output_tokens: i64,
        latency_ms: i64,
    ) -> Result<()> {
        let conn = self.lock_conn()?;
        conn.execute(
            "INSERT INTO usage_records
             (id, task_id, worker_id, source_label, model, input_tokens, output_tokens, latency_ms, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                Uuid::new_v4().to_string(),
                task_id,
                worker_id,
                source_label,
                model,
                input_tokens,
                output_tokens,
                latency_ms,
                Utc::now().to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn summarize_usage(&self, range: UsageRange) -> Result<UsageSummary> {
        let days = match range {
            UsageRange::Today => 1,
            UsageRange::Days7 => 7,
            UsageRange::Days30 => 30,
        };
        let cutoff = (Utc::now() - chrono::Duration::days(days)).to_rfc3339();
        let conn = self.lock_conn()?;

        let (total_turns, total_in, total_out, avg_lat): (i64, i64, i64, i64) = conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(input_tokens), 0),
                    COALESCE(SUM(output_tokens), 0),
                    CAST(COALESCE(AVG(latency_ms), 0) AS INTEGER)
             FROM usage_records WHERE created_at >= ?1",
            params![cutoff],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;

        let mut stmt_daily = conn.prepare(
            "SELECT substr(created_at, 1, 10) AS d,
                    COUNT(*),
                    COALESCE(SUM(input_tokens), 0),
                    COALESCE(SUM(output_tokens), 0)
             FROM usage_records
             WHERE created_at >= ?1
             GROUP BY d ORDER BY d ASC",
        )?;
        let daily = stmt_daily
            .query_map(params![cutoff], |r| {
                Ok(UsageDailyBucket {
                    date: r.get(0)?,
                    turns: r.get(1)?,
                    input_tokens: r.get(2)?,
                    output_tokens: r.get(3)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut stmt_models = conn.prepare(
            "SELECT source_label,
                    model,
                    COUNT(*),
                    COALESCE(SUM(input_tokens), 0),
                    COALESCE(SUM(output_tokens), 0),
                    CAST(COALESCE(AVG(latency_ms), 0) AS INTEGER)
             FROM usage_records
             WHERE created_at >= ?1
             GROUP BY source_label, model
             ORDER BY (COALESCE(SUM(input_tokens), 0) + COALESCE(SUM(output_tokens), 0)) DESC, COUNT(*) DESC",
        )?;
        let by_model = stmt_models
            .query_map(params![cutoff], |r| {
                Ok(UsageModelBreakdown {
                    source_label: r.get(0)?,
                    model: r.get(1)?,
                    turns: r.get(2)?,
                    input_tokens: r.get(3)?,
                    output_tokens: r.get(4)?,
                    avg_latency_ms: r.get(5)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(UsageSummary {
            range,
            total_turns,
            total_input_tokens: total_in,
            total_output_tokens: total_out,
            avg_latency_ms: avg_lat,
            daily,
            by_model,
        })
    }
}

fn summarize_tool_detail(detail: &Value) -> Option<String> {
    let candidate = detail
        .pointer("/item/command")
        .or_else(|| detail.pointer("/item/path"))
        .or_else(|| detail.pointer("/item/name"))
        .or_else(|| detail.get("command"))
        .or_else(|| detail.get("rawInput"))
        .or_else(|| detail.pointer("/content/0/text"));
    if let Some(v) = candidate {
        let s = match v.as_str() {
            Some(str_v) => str_v.trim().to_string(),
            None => v.to_string(),
        };
        if !s.is_empty() {
            return Some(s.chars().take(240).collect());
        }
    }
    None
}

fn validate_artifact_name(name: &str) -> Result<&str> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        bail!("artifact name cannot be empty");
    }
    if trimmed.len() > 200 {
        bail!("artifact name too long (max 200 characters)");
    }
    if trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || trimmed.contains("..")
        || trimmed.chars().any(|c| c.is_control())
    {
        bail!("invalid artifact name: {name}");
    }
    Ok(trimmed)
}

fn parse_dt(s: String) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(&s)
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(|_| Utc::now())
}

fn ensure_column(conn: &Connection, table: &str, col: &str, def: &str) -> Result<()> {
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let exists = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .filter_map(|r| r.ok())
        .any(|name| name == col);
    if !exists {
        conn.execute(&format!("ALTER TABLE {table} ADD COLUMN {col} {def}"), [])?;
    }
    Ok(())
}

fn map_task_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Task> {
    let status_s: String = row.get(5)?;
    let wb_s: String = row.get(8)?;
    let kind_s: String = row.get(11)?;
    let origin_s: Option<String> = row.get(14)?;
    Ok(Task {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        workspace_path: row.get(3)?,
        branch: row.get(4)?,
        status: serde_json::from_str(&status_s).unwrap_or(TaskStatus::Active),
        kind: serde_json::from_str(&kind_s).unwrap_or(TaskKind::Subtask),
        parent_task_id: row.get(12)?,
        source_message_id: row.get(13)?,
        origin: origin_s.and_then(|s| serde_json::from_str(&s).ok()),
        lead_worker_id: row.get(6)?,
        active_skill: row.get(7)?,
        whiteboard: serde_json::from_str(&wb_s).unwrap_or_default(),
        created_at: parse_dt(row.get::<_, String>(9)?),
        updated_at: parse_dt(row.get::<_, String>(10)?),
    })
}

fn map_worker_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<WorkerSession> {
    let runtime_s: String = row.get(4)?;
    let access_s: String = row.get(6)?;
    let status_s: String = row.get(8)?;
    Ok(WorkerSession {
        id: row.get(0)?,
        task_id: row.get(1)?,
        parent_worker_id: row.get(2)?,
        profile_id: row.get(3)?,
        runtime: serde_json::from_str(&runtime_s).unwrap_or(RuntimeKind::Agy),
        model: row.get(5)?,
        access_level: serde_json::from_str(&access_s).unwrap_or(AccessLevel::Workspace),
        native_session_id: row.get(7)?,
        status: serde_json::from_str(&status_s).unwrap_or(WorkerStatus::Idle),
        title: row.get(9)?,
        created_at: parse_dt(row.get::<_, String>(10)?),
        updated_at: parse_dt(row.get::<_, String>(11)?),
    })
}

fn map_gate_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<HumanGate> {
    let kind_s: String = row.get(3)?;
    let refs_s: String = row.get(6)?;
    let opts_s: String = row.get(7)?;
    let meta_s: String = row.get(8)?;
    let status_s: String = row.get(9)?;
    let resolved_s: Option<String> = row.get(14)?;
    Ok(HumanGate {
        id: row.get(0)?,
        task_id: row.get(1)?,
        worker_id: row.get(2)?,
        kind: serde_json::from_str(&kind_s).unwrap_or(GateKind::HumanReview),
        title: row.get(4)?,
        summary: row.get(5)?,
        artifact_refs: serde_json::from_str(&refs_s).unwrap_or_default(),
        options: serde_json::from_str(&opts_s).unwrap_or_default(),
        metadata: serde_json::from_str(&meta_s).unwrap_or(Value::Null),
        status: serde_json::from_str(&status_s).unwrap_or(GateStatus::Pending),
        decision_option: row.get(10)?,
        decision_comment: row.get(11)?,
        version: row.get(12)?,
        created_at: parse_dt(row.get::<_, String>(13)?),
        resolved_at: resolved_s.map(parse_dt),
    })
}

fn map_event_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<EventEnvelope> {
    let payload_s: String = row.get(3)?;
    let payload: CoreEvent = serde_json::from_str(&payload_s).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(3, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(EventEnvelope {
        seq: row.get(0)?,
        timestamp: parse_dt(row.get::<_, String>(1)?),
        task_id: row.get(2)?,
        payload,
    })
}

fn map_provider_view(row: &rusqlite::Row<'_>) -> rusqlite::Result<ModelProviderView> {
    let kind_s: String = row.get(2)?;
    let api_key: String = row.get(4)?;
    let enabled_i: i64 = row.get(6)?;
    Ok(ModelProviderView {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: serde_json::from_str(&kind_s).unwrap_or(ProviderKind::OpenAiCompatible),
        base_url: row.get(3)?,
        default_model: row.get(5)?,
        has_secret: !api_key.trim().is_empty(),
        enabled: enabled_i != 0,
        created_at: parse_dt(row.get::<_, String>(7)?),
        updated_at: parse_dt(row.get::<_, String>(8)?),
    })
}

fn map_profile_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AgentProfile> {
    let runtime_s: String = row.get(2)?;
    let access_s: String = row.get(7)?;
    Ok(AgentProfile {
        id: row.get(0)?,
        display_name: row.get(1)?,
        runtime: serde_json::from_str(&runtime_s).unwrap_or(RuntimeKind::Agy),
        provider_id: row.get(3)?,
        model: row.get(4)?,
        effort: row.get(5)?,
        mode: row.get(6)?,
        default_access: serde_json::from_str(&access_s).unwrap_or(AccessLevel::Workspace),
        description: row.get(8)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artifact_versioning_and_diff_work() -> Result<()> {
        let store = Store::open_in_memory()?;
        let proj =
            store.create_project("demo".into(), "/tmp/demo".into(), "neon-architect".into())?;
        let task = store.create_task(
            proj.id,
            "Build auth".into(),
            "/tmp/demo".into(),
            Some("main".into()),
            Some("dual-model-arch-flow".into()),
            Whiteboard::default(),
        )?;

        let (s1, v1) = store.write_artifact(
            &task.id,
            "spec.md",
            "# Plan\nUse global lock\n".into(),
            "neon".into(),
            Some("Initial draft".into()),
        )?;
        assert_eq!(s1.latest_version, 1);
        assert_eq!(v1.version, 1);

        let (s2, v2) = store.write_artifact(
            &task.id,
            "spec.md",
            "# Plan\nUse sharded rwlock per task\n".into(),
            "neon".into(),
            Some("Adopted Astra review".into()),
        )?;
        assert_eq!(s2.latest_version, 2);
        assert_eq!(v2.version, 2);

        let diff = store.diff_artifact(&task.id, "spec.md", 1, 2)?;
        assert!(diff.unified_diff.contains("-Use global lock"));
        assert!(diff.unified_diff.contains("+Use sharded rwlock per task"));
        Ok(())
    }

    #[test]
    fn gate_resolution_uses_optimistic_cas() -> Result<()> {
        let store = Store::open_in_memory()?;
        let proj = store.create_project("demo".into(), "/tmp/demo2".into(), "neon".into())?;
        let task = store.create_task(
            proj.id,
            "Gate test".into(),
            "/tmp/demo2".into(),
            None,
            None,
            Whiteboard::default(),
        )?;

        let gate = store.create_gate(
            task.id,
            None,
            GateKind::HumanReview,
            "Approve Spec v2".into(),
            "Summary".into(),
            vec!["spec.md".into()],
            vec!["Approve".into(), "Revise".into()],
            Value::Null,
        )?;
        assert_eq!(gate.version, 1);

        let resolved = store.resolve_gate(
            &gate.id,
            1,
            GateStatus::Approved,
            Some("Approve".into()),
            Some("LGTM".into()),
        )?;
        assert_eq!(resolved.status, GateStatus::Approved);
        assert_eq!(resolved.version, 2);

        // Second concurrent attempt with stale version must fail
        let second = store.resolve_gate(&gate.id, 1, GateStatus::Rejected, None, None);
        assert!(second.is_err());
        Ok(())
    }
}
