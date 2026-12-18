use serde::{Deserialize, Serialize};

use crate::{AccessLevel, GateStatus, ProviderKind, RuntimeKind, Whiteboard};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub status: String,
    pub version: String,
    pub latest_seq: i64,
    pub active_workers: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateProjectRequest {
    pub name: Option<String>,
    pub root_path: String,
    pub default_lead_profile: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateTaskRequest {
    pub project_id: String,
    pub title: String,
    pub active_skill: Option<String>,
    pub goal: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpawnWorkerRequest {
    pub profile_id: String,
    pub title: Option<String>,
    pub parent_worker_id: Option<String>,
    pub access_level: Option<AccessLevel>,
    pub resume_native_session_id: Option<String>,
    pub initial_prompt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SendPromptRequest {
    pub prompt: String,
    pub steer: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WriteArtifactRequest {
    pub name: String,
    pub content: String,
    pub author: String,
    pub change_summary: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArtifactDiffResponse {
    pub name: String,
    pub from_version: i64,
    pub to_version: i64,
    pub unified_diff: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateWhiteboardRequest {
    pub whiteboard: Whiteboard,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateGateRequest {
    pub worker_id: Option<String>,
    pub title: String,
    pub summary: String,
    pub artifact_refs: Vec<String>,
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolveGateRequest {
    pub expected_version: i64,
    pub status: GateStatus,
    pub decision_option: Option<String>,
    pub decision_comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitDiffResponse {
    pub branch: Option<String>,
    pub status_short: String,
    pub unified_diff: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolCallRequest {
    pub task_id: String,
    pub caller_worker_id: Option<String>,
    pub name: String,
    pub arguments: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolContent {
    #[serde(rename = "type")]
    pub kind: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McpToolCallResponse {
    pub content: Vec<McpToolContent>,
    #[serde(rename = "isError")]
    pub is_error: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateProviderRequest {
    pub name: String,
    pub kind: ProviderKind,
    pub base_url: Option<String>,
    pub api_key: String,
    pub default_model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateProviderRequest {
    pub name: Option<String>,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub default_model: Option<String>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderTestResult {
    pub ok: bool,
    pub latency_ms: i64,
    pub message: String,
    pub detected_models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertProfileRequest {
    pub id: String,
    pub display_name: String,
    pub runtime: RuntimeKind,
    pub provider_id: Option<String>,
    pub model: String,
    pub effort: Option<String>,
    pub mode: Option<String>,
    pub default_access: AccessLevel,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimePathsRequest {
    pub agy_bin: Option<String>,
    pub codex_bin: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimePathsResponse {
    pub agy_bin: String,
    pub codex_bin: String,
    pub data_dir: String,
}


