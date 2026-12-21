pub mod agy;
pub mod api_provider;
pub mod codex;
pub mod jsonrpc;

use std::collections::HashMap;
use std::path::PathBuf;

use anyhow::Result;
use async_trait::async_trait;
use lila_protocol::AccessLevel;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpServerSpec {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
}

#[derive(Debug, Clone)]
pub struct SessionLaunchSpec {
    pub cwd: PathBuf,
    pub model: String,
    pub effort: Option<String>,
    pub service_tier: Option<String>,
    pub mode: Option<String>,
    pub access_level: AccessLevel,
    pub resume_native_session_id: Option<String>,
    pub mcp_servers: Vec<McpServerSpec>,
    pub developer_instructions: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct PromptOverrides {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub service_tier: Option<String>,
}

#[derive(Debug, Clone)]
pub enum ApprovalDecision {
    Approve {
        option_id: Option<String>,
        comment: Option<String>,
    },
    Reject {
        reason: Option<String>,
    },
}

#[derive(Debug, Clone)]
pub enum RuntimeEvent {
    MessageDelta {
        role: String,
        chunk: String,
        is_thought: bool,
    },
    ToolActivity {
        tool_name: String,
        status: String,
        detail: Value,
    },
    TurnCompleted {
        summary: Option<String>,
    },
    UsageRecorded {
        source_label: String,
        model: String,
        input_tokens: i64,
        output_tokens: i64,
        latency_ms: i64,
    },
    ApprovalRequested {
        request_id: String,
        title: String,
        summary: String,
        options: Vec<String>,
        metadata: Value,
    },
    Exited {
        reason: String,
    },
}

#[async_trait]
pub trait RuntimeSession: Send + Sync {
    fn native_session_id(&self) -> String;
    async fn send_prompt(
        &self,
        prompt: &str,
        steer: bool,
        overrides: PromptOverrides,
    ) -> Result<()>;
    async fn interrupt(&self) -> Result<()>;
    async fn respond_approval(&self, request_id: &str, decision: ApprovalDecision) -> Result<()>;
    async fn close(&self) -> Result<()>;
}
