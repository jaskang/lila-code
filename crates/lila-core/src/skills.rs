use std::collections::HashMap;
use std::path::{Path, PathBuf};

use lila_protocol::{SkillScope, SkillSummary};

pub struct SkillRegistry {
    builtin_dir: Option<PathBuf>,
}

impl SkillRegistry {
    pub fn new(builtin_dir: Option<PathBuf>) -> Self {
        Self { builtin_dir }
    }

    /// Scans skills with precedence: Repository (.agents/skills) > UserGlobal (~/.agents/skills) > BuiltIn.
    pub fn discover(&self, repo_root: Option<&Path>) -> Vec<SkillSummary> {
        let mut by_name: HashMap<String, SkillSummary> = HashMap::new();

        // Lowest priority first so higher scopes override by name.
        if let Some(dir) = &self.builtin_dir {
            scan_dir(dir, SkillScope::BuiltIn, &mut by_name);
        }
        if let Some(home) = dirs::home_dir() {
            scan_dir(&home.join(".agents").join("skills"), SkillScope::UserGlobal, &mut by_name);
        }
        if let Some(repo) = repo_root {
            scan_dir(&repo.join(".agents").join("skills"), SkillScope::Repository, &mut by_name);
        }

        let mut list: Vec<SkillSummary> = by_name.into_values().collect();
        list.sort_by(|a, b| a.name.cmp(&b.name));
        list
    }

    /// Resolves a skill by name (matching Repository > UserGlobal > BuiltIn precedence)
    /// and returns both its summary and full Markdown instructions.
    pub fn read_skill(&self, repo_root: Option<&Path>, name: &str) -> Option<(SkillSummary, String)> {
        let normalized = name.trim().trim_start_matches('/');
        let summary = self
            .discover(repo_root)
            .into_iter()
            .find(|s| s.name == normalized)?;
        let raw = std::fs::read_to_string(&summary.path).ok()?;
        Some((summary, strip_frontmatter(&raw)))
    }

    pub fn read_skill_raw(
        &self,
        repo_root: Option<&Path>,
        name: &str,
    ) -> Option<(SkillSummary, String)> {
        let normalized = name.trim().trim_start_matches('/');
        let summary = self
            .discover(repo_root)
            .into_iter()
            .find(|s| s.name == normalized)?;
        let raw = std::fs::read_to_string(&summary.path).ok()?;
        Some((summary, raw))
    }
}

fn strip_frontmatter(content: &str) -> String {
    let mut lines = content.lines();
    if lines.next().map(str::trim) == Some("---") {
        let mut rest = Vec::new();
        let mut closed = false;
        for line in lines {
            if !closed {
                if line.trim() == "---" {
                    closed = true;
                }
                continue;
            }
            rest.push(line);
        }
        if closed {
            return rest.join("\n").trim().to_string();
        }
    }
    content.trim().to_string()
}

fn scan_dir(dir: &Path, scope: SkillScope, out: &mut HashMap<String, SkillSummary>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let skill_md = path.join("SKILL.md");
        if !skill_md.is_file() {
            continue;
        }
        let Ok(content) = std::fs::read_to_string(&skill_md) else {
            continue;
        };
        let fallback_name = entry.file_name().to_string_lossy().to_string();
        let (name, description) = parse_frontmatter(&content, &fallback_name);
        out.insert(
            name.clone(),
            SkillSummary {
                name,
                description,
                scope,
                path: skill_md.to_string_lossy().to_string(),
            },
        );
    }
}

fn parse_frontmatter(content: &str, fallback_name: &str) -> (String, String) {
    let mut name = fallback_name.to_string();
    let mut description = String::new();

    let mut lines = content.lines();
    if lines.next().map(str::trim) == Some("---") {
        for line in lines {
            let trimmed = line.trim();
            if trimmed == "---" {
                break;
            }
            if let Some(val) = trimmed.strip_prefix("name:") {
                let v = val.trim().trim_matches('"').trim_matches('\'');
                if !v.is_empty() {
                    name = v.to_string();
                }
            } else if let Some(val) = trimmed.strip_prefix("description:") {
                let v = val.trim().trim_matches('"').trim_matches('\'');
                if !v.is_empty() {
                    description = v.to_string();
                }
            }
        }
    }

    (name, description)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn repo_skill_overrides_builtin_skill() {
        let builtin = tempdir().unwrap();
        let repo = tempdir().unwrap();

        let b_dir = builtin.path().join("dual-model-arch-flow");
        std::fs::create_dir_all(&b_dir).unwrap();
        std::fs::write(
            b_dir.join("SKILL.md"),
            "---\nname: dual-model-arch-flow\ndescription: builtin\n---\n",
        )
        .unwrap();

        let r_dir = repo
            .path()
            .join(".agents")
            .join("skills")
            .join("dual-model-arch-flow");
        std::fs::create_dir_all(&r_dir).unwrap();
        std::fs::write(
            r_dir.join("SKILL.md"),
            "---\nname: dual-model-arch-flow\ndescription: repo override\n---\n",
        )
        .unwrap();

        let reg = SkillRegistry::new(Some(builtin.path().to_path_buf()));
        let skills = reg.discover(Some(repo.path()));
        let found = skills
            .into_iter()
            .find(|s| s.name == "dual-model-arch-flow")
            .expect("skill should be found");
        assert_eq!(found.scope, SkillScope::Repository);
        assert_eq!(found.description, "repo override");
    }
}
