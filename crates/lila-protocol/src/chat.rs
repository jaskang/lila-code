use crate::{AccessLevel, Project, RuntimeKind, Task, WorkerStatus};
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
    pub provider_id: Option<String>,
    pub effort: Option<String>,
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
}

#[derive(Debug, Deserialize, Serialize)]
pub struct SpaceProject {
    #[serde(flatten)]
    pub project: Project,
    pub managed: bool,
    pub overview: bool,
    pub chat_id: String,
    pub members: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SpaceSnapshot {
    pub projects: Vec<SpaceProject>,
    pub roles: Vec<ChatRole>,
    pub tasks: Vec<Task>,
    pub failures: HashMap<String, RelayFailure>,
    pub activity: HashMap<String, WorkerStatus>,
    pub relays: HashMap<String, RelayProgress>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RelayProgress {
    pub names: Vec<String>,
    pub index: usize,
    pub worker_id: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ChatRecipient {
    pub endpoint: Option<String>,
    pub id: String,
    pub revision: i64,
    pub model: ChatModel,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct GroupMessage {
    pub text: String,
    pub recipients: Vec<ChatRecipient>,
    pub access: AccessLevel,
    pub skill: Option<String>,
    #[serde(default)]
    pub share_confirmed: bool,
    #[serde(default)]
    pub handoff: bool,
}

#[derive(Debug, Deserialize)]
pub struct NewProject {
    pub name: Option<String>,
    pub root_path: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RelayFailure {
    pub message: String,
    pub text: String,
    pub remaining: Vec<String>,
    pub skill: Option<String>,
    pub access: AccessLevel,
}
