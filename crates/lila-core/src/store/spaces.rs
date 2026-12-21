use super::*;
use lila_protocol::{ChatRole, Space, SpaceProject, SpaceSnapshot};
use std::collections::HashMap;

fn uid() -> String {
    Uuid::new_v4().to_string()
}

fn seed(conn: &Connection, id: &str, name: &str) -> Result<()> {
    conn.execute("INSERT INTO spaces VALUES(?1,?2)", params![id, name])?;
    conn.execute(
        "INSERT INTO chat_roles
             VALUES(?1,?2,'Lila','整理当前对话，协调成员，给出具体的下一步建议。',NULL,1,1)",
        params![uid(), id],
    )?;
    Ok(())
}

// Keep the existing task primary keys and all dependent records. The main
// conversation is a new, separate task, never an arbitrary previous topic.
fn attach(
    conn: &Connection,
    sid: &str,
    pid: &str,
    managed: bool,
    overview: bool,
) -> Result<String> {
    let tid = uid();
    conn.execute("INSERT INTO tasks (id,project_id,title,workspace_path,status,whiteboard_json,created_at,updated_at)
        SELECT ?1,id,name,root_path,'\"active\"',?2,created_at,updated_at FROM projects WHERE id=?3",
        params![tid,serde_json::to_string(&Whiteboard::default())?,pid])?;
    conn.execute(
        "INSERT INTO space_projects VALUES(?1,?2,?3,?4,?5)",
        params![pid, sid, tid, managed, overview],
    )?;
    Ok(tid)
}

pub(super) fn migrate(conn: &Connection) -> Result<()> {
    let tx = conn.unchecked_transaction()?;
    tx.execute_batch("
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
    ")?;
    for (id, name) in [("work", "工作空间"), ("personal", "个人生活")] {
        if !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM spaces WHERE id=?1)",
            [id],
            |r| r.get::<_, bool>(0),
        )? {
            seed(&tx, id, name)?;
        }
    }
    let legacy = tx
        .prepare("SELECT id FROM projects WHERE id NOT IN (SELECT project_id FROM space_projects)")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in legacy {
        attach(&tx, "work", &id, false, false)?;
    }
    tx.commit()?;
    Ok(())
}

impl Store {
    pub fn spaces(&self) -> Result<Vec<Space>> {
        let conn = self.lock_conn()?;
        Ok(conn
            .prepare("SELECT id,name FROM spaces ORDER BY rowid")?
            .query_map([], |r| {
                Ok(Space {
                    id: r.get(0)?,
                    name: r.get(1)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }
    pub fn create_space(&self, name: &str) -> Result<Space> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 48 {
            bail!("请填写 1–48 个字符的空间名称")
        }
        let mut conn = self.lock_conn()?;
        let tx = conn.transaction()?;
        let id = uid();
        seed(&tx, &id, name)?;
        tx.commit()?;
        Ok(Space {
            id,
            name: name.to_string(),
        })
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
    pub fn roles(&self, sid: &str) -> Result<Vec<ChatRole>> {
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT id,name,prompt,model_json,revision,lead
             FROM chat_roles
             WHERE space_id=?1 ORDER BY lead DESC,rowid",
        )?;
        let mut rows = stmt.query([sid])?;
        let mut roles = Vec::new();
        while let Some(r) = rows.next()? {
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
            });
        }
        if roles.is_empty() {
            bail!("空间不存在")
        }
        Ok(roles)
    }
    pub fn save_role(&self, sid: &str, mut role: ChatRole) -> Result<ChatRole> {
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
        if role.model.as_ref().is_some_and(|m| {
            m.model.trim().is_empty()
                || (m.runtime == RuntimeKind::ApiProvider && m.provider_id.is_none())
        }) {
            bail!("请选择可用模型")
        }
        let json = role.model.as_ref().map(serde_json::to_string).transpose()?;
        let conn = self.lock_conn()?;
        if conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_roles WHERE space_id=?1 AND name=?2 AND id!=?3)",
            params![sid, role.name, role.id],
            |r| r.get::<_, bool>(0),
        )? {
            bail!("同一空间内已有这个角色名")
        }
        if role.id.is_empty() {
            role.id = uid();
            role.lead = false;
            role.revision = 1;
            conn.execute(
                "INSERT INTO chat_roles VALUES(?1,?2,?3,?4,?5,1,0)",
                params![role.id, sid, role.name, role.prompt, json],
            )?;
        } else {
            if conn.execute(
                "UPDATE chat_roles SET name=?1,prompt=?2,model_json=?3,revision=revision+1
             WHERE id=?4 AND space_id=?5 AND revision=?6 AND lead=?7",
                params![
                    role.name,
                    role.prompt,
                    json,
                    role.id,
                    sid,
                    role.revision,
                    role.lead
                ],
            )? != 1
            {
                bail!("角色已更改，请重新打开")
            }
            role.revision += 1;
        }
        Ok(role)
    }
    pub fn delete_role(&self, sid: &str, id: &str) -> Result<()> {
        if self.lock_conn()?.execute(
            "DELETE FROM chat_roles WHERE id=?1 AND space_id=?2 AND lead=0",
            params![id, sid],
        )? != 1
        {
            bail!("不能删除主助手或其他空间的角色")
        }
        Ok(())
    }
    pub fn set_member(&self, pid: &str, rid: &str, add: bool) -> Result<()> {
        let conn = self.lock_conn()?;
        let ok: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1
             FROM space_projects p JOIN chat_roles r ON r.space_id=p.space_id
             WHERE p.project_id=?1 AND r.id=?2 AND r.lead=0 AND p.overview=0)",
            params![pid, rid],
            |r| r.get(0),
        )?;
        if !ok {
            bail!("只能添加本空间的角色")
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

    pub(crate) fn read_space(&self, id: &str) -> Result<SpaceSnapshot> {
        let roles = self.roles(id)?;
        let conn = self.lock_conn()?;
        let mut stmt = conn.prepare(
            "SELECT p.id,p.name,p.root_path,p.default_lead_profile,p.created_at,p.updated_at,s.managed,s.overview,s.chat_id
             FROM projects p JOIN space_projects s ON s.project_id=p.id
             WHERE s.space_id=?1 ORDER BY p.updated_at DESC")?;
        let mut projects = stmt
            .query_map([id], |r| {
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
        let tasks = conn.prepare(
            "SELECT t.id,t.project_id,t.title,t.workspace_path,t.branch,t.status,t.lead_worker_id,
                t.active_skill,t.whiteboard_json,t.created_at,t.updated_at
             FROM tasks t JOIN space_projects p ON p.project_id=t.project_id
             WHERE p.space_id=?1 ORDER BY t.updated_at DESC"
        )?.query_map([id],map_task_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut activity = HashMap::new();
        let mut workers = conn.prepare(
            "SELECT w.task_id,w.status
             FROM worker_sessions w JOIN tasks t ON t.id=w.task_id JOIN space_projects p ON p.project_id=t.project_id
             WHERE p.space_id=?1 ORDER BY w.updated_at DESC")?;
        let mut rows = workers.query([id])?;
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
             WHERE p.space_id=?1")?;
        let mut rows = stmt.query([id])?;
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
        })
    }
}
