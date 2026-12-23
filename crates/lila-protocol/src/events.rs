use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{GateStatus, QuotaSnapshot, TaskStatus, Whiteboard, WorkerStatus};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventEnvelope {
    pub seq: i64,
    pub timestamp: DateTime<Utc>,
    pub task_id: Option<String>,
    pub payload: CoreEvent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CoreEvent {
    SpaceChanged {
        space_id: Option<String>,
    },
    RelayChanged {
        task_id: String,
        progress: Option<crate::RelayProgress>,
        error: Option<String>,
    },
    TaskCreated {
        task_id: String,
        project_id: String,
        title: String,
    },
    TaskUpdated {
        task_id: String,
        status: TaskStatus,
        whiteboard: Whiteboard,
    },
    WorkerCreated {
        task_id: String,
        worker_id: String,
        profile_id: String,
        parent_worker_id: Option<String>,
    },
    WorkerStatusChanged {
        task_id: String,
        worker_id: String,
        status: WorkerStatus,
        native_session_id: Option<String>,
    },
    WorkerMessageDelta {
        task_id: String,
        worker_id: String,
        role: String,
        chunk: String,
        is_thought: bool,
    },
    WorkerToolActivity {
        task_id: String,
        worker_id: String,
        tool_name: String,
        status: String,
        detail: Value,
    },
    WorkerError {
        task_id: String,
        worker_id: String,
        message: String,
    },
    WorkerTurnCompleted {
        task_id: String,
        worker_id: String,
        summary: Option<String>,
    },
    ArtifactUpdated {
        task_id: String,
        artifact_id: String,
        name: String,
        version: i64,
        author: String,
        change_summary: Option<String>,
    },
    GateCreated {
        task_id: String,
        gate_id: String,
        worker_id: Option<String>,
        title: String,
    },
    GateResolved {
        task_id: String,
        gate_id: String,
        status: GateStatus,
        decision_option: Option<String>,
    },
    QuotaUpdated {
        snapshot: QuotaSnapshot,
    },
    ContextCleared {
        task_id: String,
    },
    QueueChanged {
        task_id: String,
    },
    TaskCardCreated {
        task_id: String,
        subtask_id: String,
        title: String,
        summary: String,
    },
    UserMessageMeta {
        task_id: String,
        worker_id: String,
        text: String,
        metadata: Value,
    },
}
