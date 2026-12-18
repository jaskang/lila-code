use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::RuntimeKind;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuotaBucket {
    pub id: String,
    pub label: String,
    pub window: String,
    /// Remaining ratio in [0.0, 1.0].
    pub remaining_fraction: f64,
    pub reset_time: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuotaGroup {
    pub name: String,
    pub description: Option<String>,
    pub buckets: Vec<QuotaBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeQuota {
    pub runtime: RuntimeKind,
    pub available: bool,
    pub plan_label: Option<String>,
    pub groups: Vec<QuotaGroup>,
    pub error: Option<String>,
    pub fetched_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuotaSnapshot {
    pub agy: RuntimeQuota,
    pub codex: RuntimeQuota,
    pub updated_at: DateTime<Utc>,
}
