use super::*;
use lila_protocol::{AccessLevel, ChatRole, Space, SpaceProject, SpaceSnapshot};
use std::collections::HashMap;

pub(crate) const GLOBAL_SPACE_ID: &str = "work";

fn uid() -> String {
    Uuid::new_v4().to_string()
}

fn seed_global(conn: &Connection) -> Result<()> {
    conn.execute(
        "INSERT OR IGNORE INTO spaces VALUES(?1, '工作区')",
        params![GLOBAL_SPACE_ID],
    )?;
    let has_lead: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM chat_roles WHERE space_id=?1 AND lead=1)",
        [GLOBAL_SPACE_ID],
        |r| r.get(0),
    )?;
    if !has_lead {
        conn.execute(
            "INSERT INTO chat_roles
                 (id, space_id, name, prompt, model_json, revision, lead, max_access, avatar_color)
                 VALUES(?1, ?2, 'Lila', '整理当前对话，协调成员，给出具体的下一步建议。', NULL, 1, 1, '\"workspace\"', NULL)",
            params![uid(), GLOBAL_SPACE_ID],
        )?;
    }
    Ok(())
}

// Keep existing task primary keys and all dependent records. The main
// conversation is a separate MainChat task linked to space_projects.chat_id.
fn attach(
    conn: &Connection,
    sid: &str,
    pid: &str,
    managed: bool,
    overview: bool,
) -> Result<String> {
    let tid = uid();
    conn.execute(
        "INSERT INTO tasks (id,project_id,title,workspace_path,status,whiteboard_json,created_at,updated_at,kind)
         SELECT ?1,id,name,root_path,'\"active\"',?2,created_at,updated_at,'\"main_chat\"' FROM projects WHERE id=?3",
        params![tid, serde_json::to_string(&Whiteboard::default())?, pid],
    )?;
    conn.execute(
        "INSERT INTO space_projects VALUES(?1,?2,?3,?4,?5)",
        params![pid, sid, tid, managed, overview],
    )?;
    Ok(tid)
}

pub(super) fn migrate(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch(
        "
    CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE);
    CREATE TABLE IF NOT EXISTS chat_roles(
      id TEXT PRIMARY KEY, space_id TEXT NOT NULL REFERENCES spaces(id),
      name TEXT NOT NULL COLLATE NOCASE,prompt TEXT NOT NULL,model_json TEXT,
      revision INTEGER NOT NULL,lead INTEGER NOT NULL,UNIQUE(space_id,name));
    CREATE UNIQUE INDEX IF NOT EXISTS one_lead ON chat_roles(space_id) WHERE lead=1;
    CREATE TABLE IF NOT EXISTS space_projects(
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      space_id TEXT NOT NULL REFERENCES spaces(id),
      chat_id TEXT UNIQUE NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      managed INTEGER NOT NULL,overview INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS one_overview ON space_projects(space_id) WHERE overview=1;
    CREATE TABLE IF NOT EXISTS relay_failures(
      task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      failure_json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS group_members(
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      role_id TEXT NOT NULL REFERENCES chat_roles(id) ON DELETE CASCADE,
      PRIMARY KEY(project_id,role_id));
    ",
    )?;

    ensure_column(
        &tx,
        "chat_roles",
        "max_access",
        "TEXT NOT NULL DEFAULT '\"workspace\"'",
    )?;
    ensure_column(&tx, "chat_roles", "avatar_color", "TEXT")?;

    seed_global(&tx)?;

    // Merge legacy non-overview projects from other spaces into the flat global workspace.
    tx.execute(
        "UPDATE space_projects SET space_id = ?1 WHERE overview = 0 AND space_id != ?1",
        params![GLOBAL_SPACE_ID],
    )?;

    // Merge non-lead roles from legacy secondary spaces into the flat global role list,
    // auto-suffixing duplicate names so UNIQUE(space_id, name) is never violated.
    let foreign_roles: Vec<(String, String)> = tx
        .prepare("SELECT id, name FROM chat_roles WHERE space_id != ?1 AND lead = 0")?
        .query_map([GLOBAL_SPACE_ID], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for (rid, base_name) in foreign_roles {
        let mut candidate = base_name.clone();
        let mut suffix = 2usize;
        while tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_roles WHERE space_id=?1 AND name=?2)",
            params![GLOBAL_SPACE_ID, candidate],
            |r| r.get::<_, bool>(0),
        )? {
            candidate = format!("{base_name}_{suffix}");
            suffix += 1;
        }
        tx.execute(
            "UPDATE chat_roles SET space_id = ?1, name = ?2 WHERE id = ?3",
            params![GLOBAL_SPACE_ID, candidate, rid],
        )?;
    }

    // Attach any pre-spaces legacy projects.
    let legacy = tx
        .prepare("SELECT id FROM projects WHERE id NOT IN (SELECT project_id FROM space_projects)")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in legacy {
        attach(&tx, GLOBAL_SPACE_ID, &id, false, false)?;
    }

    // Ensure every project's main chat task has kind = "main_chat".
    tx.execute(
        "UPDATE tasks SET kind = '\"main_chat\"'
         WHERE id IN (SELECT chat_id FROM space_projects)",
        [],
    )?;

    tx.commit()?;
    Ok(())
}

impl Store {
    pub fn spaces(&self) -> Result<Vec<Space>> {
        let conn = self.lock_conn()?;
        Ok(conn
            .prepare("SELECT id,name FROM spaces WHERE id = ?1 ORDER BY rowid")?
            .query_map([GLOBAL_SPACE_ID], |r| {
                Ok(Space {
                    id: r.get(0)?,
                    name: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub fn create_space(&self, _name: &str) -> Result<Space> {
        bail!("当前版本采用扁平项目工作区，不再需要多空间")
    }

    pub(crate) fn insert_project(
        &self,
        sid: &str,
        name: String,
        path: String,
        lead: String,
        managed: bool,
        overview: bool,
    ) -> Result<SpaceProject> {
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let pid = uid();
        let now = Utc::now();
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM projects WHERE root_path=?1)",
            [&path],
            |r| r.get::<_, bool>(0),
        )? {
            bail!("这个目录已关联项目，请选择其他目录。")
        }
        tx.execute(
            "INSERT INTO projects(id,name,root_path,default_lead_profile,created_at,updated_at)
             VALUES(?1,?2,?3,?4,?5,?5)",
            params![pid, name, path, lead, now.to_rfc3339()],
        )?;
        let chat_id = attach(&tx, sid, &pid, managed, overview)?;
        tx.commit()?;
        Ok(SpaceProject {
            project: Project {
                id: pid,
                name,
                root_path: path,
                default_lead_profile: lead,
                created_at: now,
                updated_at: now,
            },
            chat_id,
            overview,
            managed,
            members: vec![],
            is_git_repo: false,
            branch: None,
        })
    }

    pub(crate) fn space_of(&self, task: &str) -> Result<(String, bool, bool)> {
        Ok(self.lock_conn()?.query_row(
            "SELECT p.space_id,p.overview,p.chat_id=t.id
             FROM space_projects p JOIN tasks t ON p.project_id=t.project_id
             WHERE t.id=?1",
            [task],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?)
    }

    pub fn global_roles(&self) -> Result<Vec<ChatRole>> {
        self.roles(GLOBAL_SPACE_ID)
    }

    pub fn roles(&self, _sid: &str) -> Result<Vec<ChatRole>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id,name,prompt,model_json,revision,lead,max_access,avatar_color
             FROM chat_roles
             WHERE space_id=?1 ORDER BY lead DESC,rowid",
        )?;
        let mut rows = stmt.query([GLOBAL_SPACE_ID])?;
        let mut roles = Vec::new();
        while let Some(r) = rows.next()? {
            let max_access_s: String = r.get(6)?;
            roles.push(ChatRole {
                id: r.get(0)?,
                name: r.get(1)?,
                prompt: r.get(2)?,
                model: r
                    .get::<_, Option<String>>(3)?
                    .map(|v| serde_json::from_str(&v))
                    .transpose()?,
                revision: r.get(4)?,
                lead: r.get(5)?,
                max_access: serde_json::from_str(&max_access_s).unwrap_or(AccessLevel::Workspace),
                avatar_color: r.get(7)?,
            });
        }
        if roles.is_empty() {
            bail!("未找到角色配置")
        }
        Ok(roles)
    }

    pub fn save_role(&self, _sid: &str, mut role: ChatRole) -> Result<ChatRole> {
        role.name = role.name.trim().to_owned();
        role.prompt = role.prompt.trim().to_owned();
        if role.name.is_empty()
            || role.name.chars().count() > 24
            || !role
                .name
                .chars()
                .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
        {
            bail!("角色名请使用文字、数字、短横线或下划线")
        }
        if role.prompt.is_empty() || role.prompt.len() > 32000 {
            bail!("请填写有效的角色提示词")
        }
        if role.model.as_ref().is_some_and(|m| m.model.trim().is_empty()) {
            bail!("请选择可用模型")
        }
        let model_json = role.model.as_ref().map(serde_json::to_string).transpose()?;
        let max_access_json = serde_json::to_string(&role.max_access)?;

        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;

        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_roles WHERE space_id=?1 AND name=?2 AND id!=?3)",
            params![GLOBAL_SPACE_ID, role.name, role.id],
            |r| r.get::<_, bool>(0),
        )? {
            bail!("已有同名角色")
        }

        if role.id.is_empty() {
            role.id = uid();
            role.revision = 1;
            if role.lead {
                tx.execute(
                    "UPDATE chat_roles SET lead = 0, revision = revision + 1 WHERE space_id = ?1 AND lead = 1",
                    params![GLOBAL_SPACE_ID],
                )?;
            }
            tx.execute(
                "INSERT INTO chat_roles
                 (id, space_id, name, prompt, model_json, revision, lead, max_access, avatar_color)
                 VALUES(?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?8)",
                params![
                    role.id,
                    GLOBAL_SPACE_ID,
                    role.name,
                    role.prompt,
                    model_json,
                    role.lead,
                    max_access_json,
                    role.avatar_color,
                ],
            )?;
        } else {
            let current_lead: bool = tx
                .query_row(
                    "SELECT lead FROM chat_roles WHERE id = ?1 AND space_id = ?2",
                    params![role.id, GLOBAL_SPACE_ID],
                    |r| r.get(0),
                )
                .optional()?
                .ok_or_else(|| anyhow!("角色不存在"))?;
            if current_lead && !role.lead {
                bail!("必须保留一个默认主协调角色")
            }
            if role.lead && !current_lead {
                tx.execute(
                    "UPDATE chat_roles SET lead = 0, revision = revision + 1 WHERE space_id = ?1 AND lead = 1",
                    params![GLOBAL_SPACE_ID],
                )?;
            }
            if tx.execute(
                "UPDATE chat_roles
                 SET name=?1, prompt=?2, model_json=?3, max_access=?4, avatar_color=?5, lead=?6, revision=revision+1
                 WHERE id=?7 AND space_id=?8 AND revision=?9",
                params![
                    role.name,
                    role.prompt,
                    model_json,
                    max_access_json,
                    role.avatar_color,
                    role.lead,
                    role.id,
                    GLOBAL_SPACE_ID,
                    role.revision,
                ],
            )? != 1
            {
                bail!("角色已更改，请重新打开")
            }
            role.revision += 1;
        }
        tx.commit()?;
        Ok(role)
    }

    pub fn delete_role(&self, _sid: &str, id: &str) -> Result<()> {
        if self.lock_conn()?.execute(
            "DELETE FROM chat_roles WHERE id=?1 AND space_id=?2 AND lead=0",
            params![id, GLOBAL_SPACE_ID],
        )? != 1
        {
            bail!("不能删除默认主协调角色")
        }
        Ok(())
    }

    pub fn set_member(&self, pid: &str, rid: &str, add: bool) -> Result<()> {
        let conn = self.lock_conn()?;
        let ok: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1
             FROM space_projects p JOIN chat_roles r ON r.space_id=?3
             WHERE p.project_id=?1 AND r.id=?2 AND r.lead=0 AND p.overview=0)",
            params![pid, rid, GLOBAL_SPACE_ID],
            |r| r.get(0),
        )?;
        if !ok {
            bail!("无效的项目或角色")
        }
        conn.execute(
            if add {
                "INSERT OR IGNORE INTO group_members VALUES(?1,?2)"
            } else {
                "DELETE FROM group_members WHERE project_id=?1 AND role_id=?2"
            },
            params![pid, rid],
        )?;
        Ok(())
    }

    pub(crate) fn record_failure(
        &self,
        id: &str,
        failure: Option<&lila_protocol::RelayFailure>,
    ) -> Result<()> {
        let conn = self.lock_conn()?;
        if let Some(f) = failure {
            conn.execute(
                "INSERT OR REPLACE INTO relay_failures VALUES(?1,?2)",
                params![id, serde_json::to_string(f)?],
            )?;
        } else {
            conn.execute("DELETE FROM relay_failures WHERE task_id=?1", [id])?;
        }
        Ok(())
    }

    pub(crate) fn read_workspace(&self) -> Result<SpaceSnapshot> {
        let roles = self.global_roles()?;
        let queues = self.list_all_queues()?;
        let pending_gates = self.list_gates(None, true)?;

        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT p.id,p.name,p.root_path,p.default_lead_profile,p.created_at,p.updated_at,s.managed,s.overview,s.chat_id
             FROM projects p JOIN space_projects s ON s.project_id=p.id
             WHERE s.overview = 0 ORDER BY p.updated_at DESC",
        )?;
        let mut projects = stmt
            .query_map([], |r| {
                Ok(SpaceProject {
                    project: Project {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        root_path: r.get(2)?,
                        default_lead_profile: r.get(3)?,
                        created_at: parse_dt(r.get(4)?),
                        updated_at: parse_dt(r.get(5)?),
                    },
                    managed: r.get(6)?,
                    overview: r.get(7)?,
                    chat_id: r.get(8)?,
                    members: vec![],
                    is_git_repo: false,
                    branch: None,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut membership =
            conn.prepare("SELECT role_id FROM group_members WHERE project_id=?1")?;
        for p in &mut projects {
            p.members = membership
                .query_map([&p.project.id], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
        }

        let tasks = conn
            .prepare(
                "SELECT t.id,t.project_id,t.title,t.workspace_path,t.branch,t.status,t.lead_worker_id,
                    t.active_skill,t.whiteboard_json,t.created_at,t.updated_at,
                    t.kind,t.parent_task_id,t.source_message_id,t.origin_json
                 FROM tasks t JOIN space_projects p ON p.project_id=t.project_id
                 WHERE p.overview = 0 ORDER BY t.updated_at DESC",
            )?
            .query_map([], map_task_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        let mut activity = HashMap::new();
        let mut workers = conn.prepare(
            "SELECT w.task_id,w.status
             FROM worker_sessions w JOIN tasks t ON t.id=w.task_id JOIN space_projects p ON p.project_id=t.project_id
             WHERE p.overview = 0 ORDER BY w.updated_at DESC",
        )?;
        let mut rows = workers.query([])?;
        while let Some(r) = rows.next()? {
            let st: WorkerStatus = serde_json::from_str(&r.get::<_, String>(1)?)?;
            let entry = activity.entry(r.get::<_, String>(0)?).or_insert(st);
            if matches!(
                st,
                WorkerStatus::Starting | WorkerStatus::Running | WorkerStatus::WaitingApproval
            ) {
                *entry = st;
            }
        }

        let mut failures = HashMap::new();
        let mut stmt = conn.prepare(
            "SELECT f.task_id,f.failure_json
             FROM relay_failures f JOIN tasks t ON f.task_id=t.id JOIN space_projects p ON p.project_id=t.project_id
             WHERE p.overview = 0",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            failures.insert(r.get(0)?, serde_json::from_str(&r.get::<_, String>(1)?)?);
        }

        Ok(SpaceSnapshot {
            failures,
            roles,
            projects,
            tasks,
            activity,
            relays: HashMap::new(),
            queues,
            pending_gates,
        })
    }
}
