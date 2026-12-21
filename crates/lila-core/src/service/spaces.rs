use super::*;
use lila_protocol::{NewProject, SpaceProject, SpaceSnapshot};

impl CoreService {
    pub(crate) fn space_change<T>(&self, sid: Option<&str>, change: Result<T>) -> Result<T> {
        let value = change?;
        self.emit(
            None,
            CoreEvent::SpaceChanged {
                space_id: sid.map(str::to_owned),
            },
        )?;
        Ok(value)
    }

    // Search assembled messages, not token chunks. Never return thoughts, tools,
    // failed requests or the prompts of delegated sessions to the palette.
    pub fn search_public(&self, sid: &str, query: &str) -> Result<Vec<(String, String)>> {
        let q = query.trim().to_lowercase();
        let mut out = vec![];
        if q.is_empty() {
            return Ok(out);
        }
        for task in self.store.read_space(sid)?.tasks {
            if task.status == TaskStatus::Archived {
                continue;
            }
            for (_, text) in self.public_messages(&task.id)?.into_iter().rev() {
                let lower = text.to_lowercase();
                if let Some(offset) = lower.find(&q) {
                    let start = lower[..offset].chars().count().saturating_sub(18);
                    let snippet = text.chars().skip(start).take(88).collect::<String>();
                    out.push((task.id, snippet));
                    break;
                }
            }
            if out.len() == 30 {
                break;
            }
        }
        Ok(out)
    }

    pub fn add_space_project(&self, id: &str, req: NewProject) -> Result<SpaceProject> {
        self.store.roles(id)?;
        let managed = req.root_path.is_none();
        let path = match req.root_path {
            Some(p) => {
                let path = PathBuf::from(p).canonicalize()?;
                if !path.is_dir() {
                    bail!("请选择文件夹")
                }
                path
            }
            None => {
                let dir = self
                    .config
                    .data_dir
                    .join("projects")
                    .join(Uuid::new_v4().to_string());
                std::fs::create_dir_all(&dir)?;
                dir
            }
        };
        let name = req
            .name
            .or_else(|| path.file_name().map(|n| n.to_string_lossy().into_owned()))
            .unwrap_or_default();
        if name.trim().is_empty() {
            bail!("请填写项目名称")
        }
        self.store.insert_project(
            id,
            name.trim().to_string(),
            path.to_string_lossy().into_owned(),
            String::new(),
            managed,
            false,
        )
    }
    pub async fn space_snapshot(&self, id: &str) -> Result<SpaceSnapshot> {
        let mut data = self.store.read_space(id)?;
        if !data.projects.iter().any(|p| p.overview) {
            let dir = self.config.data_dir.join("overview").join(id);
            std::fs::create_dir_all(&dir)?;
            let result = self.store.insert_project(
                id,
                "空间概览".into(),
                dir.to_string_lossy().into_owned(),
                String::new(),
                true,
                true,
            );
            data = self.store.read_space(id)?;
            if !data.projects.iter().any(|p| p.overview) {
                result?;
            }
        }
        let running = self.relays.lock().unwrap();
        for task in &data.tasks {
            if let Some(job) = running.get(&task.id) {
                data.relays.insert(task.id.clone(), job.progress.clone());
            }
        }
        Ok(data)
    }
}
