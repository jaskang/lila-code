use std::net::SocketAddr;
use std::path::PathBuf;

use lila_protocol::{AccessLevel, AgentProfile, RuntimeKind};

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
}

impl Default for CoreConfig {
    fn default() -> Self {
        let data_dir = dirs::data_local_dir()
            .unwrap_or_else(|| PathBuf::from(".lila-dev"))
            .join("lila-code");

        Self {
            bind_addr: SocketAddr::from(([127, 0, 0, 1], 47910)),
            data_dir,
            auth_token: std::env::var("LILA_AUTH_TOKEN")
                .unwrap_or_else(|_| "lila-local-dev-token".to_string()),
            agy_bin: std::env::var("LILA_AGY_BIN").unwrap_or_else(|_| "agy".to_string()),
            codex_bin: std::env::var("LILA_CODEX_BIN").unwrap_or_else(|_| "codex".to_string()),
            builtin_skills_dir: Some(PathBuf::from("skills")),
            mcp_bridge_bin: std::env::current_exe().ok(),
            core_base_url: None,
        }
    }
}

pub fn default_profiles() -> Vec<AgentProfile> {
    vec![
        AgentProfile {
            id: "neon-architect".to_string(),
            display_name: "Neon Architect".to_string(),
            runtime: RuntimeKind::Agy,
            provider_id: None,
            model: "gemini-4-neon-high".to_string(),
            effort: Some("high".to_string()),
            mode: Some("plan".to_string()),
            default_access: AccessLevel::ReadOnly,
            description: "Gemini 4 Neon (High) for architecture design, planning, and orchestration".to_string(),
        },
        AgentProfile {
            id: "neon-verifier".to_string(),
            display_name: "Neon Verifier".to_string(),
            runtime: RuntimeKind::Agy,
            provider_id: None,
            model: "gemini-4-neon-high".to_string(),
            effort: Some("high".to_string()),
            mode: Some("plan".to_string()),
            default_access: AccessLevel::ReadOnly,
            description: "Fresh read-only Gemini 4 Neon instance for architecture and spec conformance verification".to_string(),
        },
        AgentProfile {
            id: "astra-reviewer".to_string(),
            display_name: "Astra Reviewer".to_string(),
            runtime: RuntimeKind::Codex,
            provider_id: None,
            model: "gpt-6.3-astra".to_string(),
            effort: Some("high".to_string()),
            mode: None,
            default_access: AccessLevel::ReadOnly,
            description: "Read-only GPT-6.3-Astra via Codex for adversarial plan and code review".to_string(),
        },
        AgentProfile {
            id: "astra-builder".to_string(),
            display_name: "Astra Builder".to_string(),
            runtime: RuntimeKind::Codex,
            provider_id: None,
            model: "gpt-6.3-astra".to_string(),
            effort: Some("high".to_string()),
            mode: None,
            default_access: AccessLevel::Workspace,
            description: "Workspace-write GPT-6.3-Astra via Codex for implementation and testing".to_string(),
        },
        AgentProfile {
            id: "astra-verifier".to_string(),
            display_name: "Astra Verifier".to_string(),
            runtime: RuntimeKind::Codex,
            provider_id: None,
            model: "gpt-6.3-astra".to_string(),
            effort: Some("high".to_string()),
            mode: None,
            default_access: AccessLevel::ReadOnly,
            description: "Fresh read-only GPT-6.3-Astra instance for final code quality and edge-case verification".to_string(),
        },
    ]
}
