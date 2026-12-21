use std::net::SocketAddr;
use std::path::{Path, PathBuf};

use lila_protocol::AgentProfile;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct CoreConfig {
    pub bind_addr: SocketAddr,
    pub data_dir: PathBuf,
    pub auth_token: String,
    pub agy_bin: String,
    pub codex_bin: String,
    pub builtin_skills_dir: Option<PathBuf>,
    /// Optional path to `lila` CLI binary used as stdio MCP bridge for injected workers.
    pub mcp_bridge_bin: Option<PathBuf>,
    /// Base URL reachable by local worker MCP bridges (e.g. `http://127.0.0.1:47910`).
    pub core_base_url: Option<String>,
    /// Maximum subagent delegation depth to prevent recursive runaway loops.
    pub max_delegation_depth: usize,
    /// Maximum concurrent active workers per task.
    pub max_workers_per_task: usize,
}

impl Default for CoreConfig {
    fn default() -> Self {
        let data_dir = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from(".lila-dev"))
            .join("lila-code");

        let auth_token = load_or_create_auth_token(&data_dir);

        Self {
            bind_addr: SocketAddr::from(([127, 0, 0, 1], 47910)),
            data_dir,
            auth_token,
            agy_bin: std::env::var("LILA_AGY_BIN").unwrap_or_else(|_| "agy".to_string()),
            codex_bin: std::env::var("LILA_CODEX_BIN").unwrap_or_else(|_| "codex".to_string()),
            builtin_skills_dir: resolve_builtin_skills_dir(),
            mcp_bridge_bin: std::env::current_exe().ok(),
            core_base_url: None,
            max_delegation_depth: 3,
            max_workers_per_task: 8,
        }
    }
}

/// Loads `LILA_AUTH_TOKEN` if explicitly configured; otherwise reads or generates a per-machine
/// 256-bit random token stored in `<data_dir>/auth.token` with `0600` permissions.
pub fn load_or_create_auth_token(data_dir: &Path) -> String {
    if let Ok(env_tok) = std::env::var("LILA_AUTH_TOKEN") {
        let trimmed = env_tok.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }

    let token_path = data_dir.join("auth.token");
    if let Ok(existing) = std::fs::read_to_string(&token_path) {
        let trimmed = existing.trim();
        if trimmed.len() >= 16 {
            return trimmed.to_string();
        }
    }

    let generated = format!(
        "lila_{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    );

    if std::fs::create_dir_all(data_dir).is_ok() {
        if std::fs::write(&token_path, format!("{generated}\n")).is_ok() {
            restrict_file_permissions(&token_path);
        }
    }

    generated
}

#[cfg(unix)]
pub fn restrict_file_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
pub fn restrict_file_permissions(_path: &Path) {}

fn resolve_builtin_skills_dir() -> Option<PathBuf> {
    if let Ok(dir) = std::env::var("LILA_SKILLS_DIR") {
        let p = PathBuf::from(dir);
        if p.is_dir() {
            return Some(p);
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        for ancestor in cwd.ancestors() {
            let candidate = ancestor.join("skills");
            if candidate.is_dir() && ancestor.join("Cargo.toml").is_file() {
                return Some(candidate);
            }
        }
        let direct = cwd.join("skills");
        if direct.is_dir() {
            return Some(direct);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let sibling = dir.join("skills");
            if sibling.is_dir() {
                return Some(sibling);
            }
        }
    }
    Some(PathBuf::from("skills"))
}

/// No built-in role presets are forced out of the box; users directly pick local models
/// (discovered from `agy` / `codex`) or optionally define their own profiles.
pub fn default_profiles() -> Vec<AgentProfile> {
    Vec::new()
}
