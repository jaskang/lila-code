use super::*;
use crate::git;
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
    pub fn search_public(&self, _sid: &str, query: &str) -> Result<Vec<(String, String)>> {
        let q = query.trim().to_lowercase();
        let mut out = vec![];
        if q.is_empty() {
            return Ok(out);
        }
        for task in self.store.read_workspace()?.tasks {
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

    pub async fn add_workspace_project(&self, req: NewProject) -> Result<SpaceProject> {
        self.store.global_roles()?;
        let managed = req.root_path.is_none();
        let path = match req.root_path {
            Some(raw) => {
                let p = PathBuf::from(raw.trim());
                if p.as_os_str().is_empty() {
                    bail!("请填写本地目录路径");
                }
                if req.create_if_missing && !p.exists() {
                    std::fs::create_dir_all(&p)?;
                }
                let canonical = p.canonicalize().map_err(|_| anyhow!("目录不存在或无法访问"))?;
                if !canonical.is_dir() {
                    bail!("请选择文件夹");
                }
                canonical
            }
            None => {
                let folder_name = req
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| anyhow!("请填写项目名称"))?;
                let safe: String = folder_name
                    .chars()
                    .map(|c| {
                        if c.is_alphanumeric() || c == '-' || c == '_' {
                            c
                        } else {
                            '-'
                        }
                    })
                    .collect();
                let dir = self
                    .config
                    .data_dir
                    .join("projects")
                    .join(format!("{}-{}", safe.trim_matches('-'), &Uuid::new_v4().to_string()[..8]));
                std::fs::create_dir_all(&dir)?;
                dir
            }
        };
        let name = req
            .name
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .or_else(|| path.file_name().map(|n| n.to_string_lossy().into_owned()))
            .unwrap_or_default();
        if name.trim().is_empty() {
            bail!("请填写项目名称");
        }
        let mut proj = self.store.insert_project(
            "work",
            name.trim().to_string(),
            path.to_string_lossy().into_owned(),
            String::new(),
            managed,
            false,
        )?;
        proj.is_git_repo = git::is_git_repo(&path).await;
        if proj.is_git_repo {
            proj.branch = git::current_branch(&path).await;
        }
        Ok(proj)
    }

    pub fn add_space_project(&self, _id: &str, req: NewProject) -> Result<SpaceProject> {
        self.store.global_roles()?;
        let managed = req.root_path.is_none();
        let path = match req.root_path {
            Some(p) => {
                let pb = PathBuf::from(p.trim());
                if req.create_if_missing && !pb.exists() {
                    std::fs::create_dir_all(&pb)?;
                }
                let path = pb.canonicalize()?;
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
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .or_else(|| path.file_name().map(|n| n.to_string_lossy().into_owned()))
            .unwrap_or_default();
        if name.trim().is_empty() {
            bail!("请填写项目名称")
        }
        self.store.insert_project(
            "work",
            name.trim().to_string(),
            path.to_string_lossy().into_owned(),
            String::new(),
            managed,
            false,
        )
    }

    pub async fn workspace_snapshot(&self) -> Result<SpaceSnapshot> {
        let mut data = self.store.read_workspace()?;
        for p in &mut data.projects {
            let root = Path::new(&p.project.root_path);
            p.is_git_repo = git::is_git_repo(root).await;
            if p.is_git_repo {
                p.branch = git::current_branch(root).await;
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

    pub async fn space_snapshot(&self, _id: &str) -> Result<SpaceSnapshot> {
        self.workspace_snapshot().await
    }
}
