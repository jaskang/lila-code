use crate::{AccessLevel, HumanGate, Project, RuntimeKind, Task, WorkerStatus};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Space {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ChatModel {
    pub runtime: RuntimeKind,
    pub model: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub service_tier: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChatRole {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub model: Option<ChatModel>,
    pub revision: i64,
    pub lead: bool,
    #[serde(default)]
    pub max_access: AccessLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_color: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SpaceProject {
    #[serde(flatten)]
    pub project: Project,
    pub managed: bool,
    pub overview: bool,
    pub chat_id: String,
    pub members: Vec<String>,
    #[serde(default)]
    pub is_git_repo: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AttachmentRef {
    pub id: String,
    pub task_id: String,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub is_image: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MessageQuote {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    pub author: String,
    pub excerpt: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct QueuedMessage {
    pub id: String,
    pub task_id: String,
    pub text: String,
    pub responder: ChatRecipient,
    pub access: AccessLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill: Option<String>,
    #[serde(default)]
    pub references: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<AttachmentRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quote: Option<MessageQuote>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SpaceSnapshot {
    pub projects: Vec<SpaceProject>,
    pub roles: Vec<ChatRole>,
    pub tasks: Vec<Task>,
    pub failures: HashMap<String, RelayFailure>,
    pub activity: HashMap<String, WorkerStatus>,
    pub relays: HashMap<String, RelayProgress>,
    #[serde(default)]
    pub queues: HashMap<String, Vec<QueuedMessage>>,
    #[serde(default)]
    pub pending_gates: Vec<HumanGate>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RelayProgress {
    pub names: Vec<String>,
    pub index: usize,
    pub worker_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ChatRecipient {
    #[serde(default)]
    pub endpoint: Option<String>,
    pub id: String,
    pub revision: i64,
    pub model: ChatModel,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatSendMode {
    #[default]
    Send,
    Enqueue,
    Steer,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GroupMessage {
    pub text: String,
    #[serde(default)]
    pub responder: Option<ChatRecipient>,
    /// Legacy fallback accepted when `responder` is omitted (only the first recipient is used).
    #[serde(default)]
    pub recipients: Vec<ChatRecipient>,
    pub access: AccessLevel,
    #[serde(default)]
    pub skill: Option<String>,
    #[serde(default)]
    pub mode: ChatSendMode,
    #[serde(default)]
    pub references: Vec<String>,
    #[serde(default)]
    pub attachments: Vec<String>,
    #[serde(default)]
    pub quote: Option<MessageQuote>,
    #[serde(default)]
    pub share_confirmed: bool,
    #[serde(default)]
    pub handoff: bool,
}

impl GroupMessage {
    pub fn resolved_responder(&self) -> Option<&ChatRecipient> {
        self.responder.as_ref().or_else(|| self.recipients.first())
    }
}

#[derive(Debug, Deserialize)]
pub struct NewProject {
    pub name: Option<String>,
    pub root_path: Option<String>,
    #[serde(default)]
    pub create_if_missing: bool,
}

#[derive(Debug, Deserialize)]
pub struct SpawnSubtaskRequest {
    #[serde(default)]
    pub title: Option<String>,
    pub summary: String,
    #[serde(default)]
    pub source_message_id: Option<String>,
    #[serde(default)]
    pub goal: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RelayFailure {
    pub message: String,
    pub text: String,
    pub remaining: Vec<String>,
    pub skill: Option<String>,
    pub access: AccessLevel,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContextUsage {
    pub used_tokens: i64,
    pub max_tokens: i64,
    pub ratio: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}
