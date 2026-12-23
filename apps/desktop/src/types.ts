export type RuntimeKind = "agy" | "codex" | "api-provider";
export type AccessLevel = "read-only" | "workspace" | "full";
export type TaskStatus = "active" | "waiting_human" | "completed" | "archived";
export type TaskKind = "main_chat" | "subtask";
export type WorkerStatus =
  | "starting"
  | "idle"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "closed";
export type GateKind = "human_review" | "permission_approval";
export type GateStatus = "pending" | "revision_requested" | "approved" | "rejected" | "cancelled";
export type UsageRange = "today" | "days7" | "days30";
export type ChatSendMode = "send" | "enqueue" | "steer";

export interface LocalAgentModel {
  id: string;
  display_name: string;
  description?: string | null;
  supported_efforts?: string[];
  default_effort?: string | null;
  supports_fast?: boolean;
  fast_service_tier?: string | null;
}

export interface LocalAgentStatus {
  runtime: RuntimeKind;
  display_name: string;
  binary_path: string;
  installed: boolean;
  available: boolean;
  version?: string | null;
  plan_label?: string | null;
  models: LocalAgentModel[];
  install_hint: string;
  error?: string | null;
  checked_at: string;
}

export interface RuntimePathsResponse {
  agy_bin: string;
  codex_bin: string;
  data_dir: string;
}

export interface Project {
  id: string;
  name: string;
  root_path: string;
  default_lead_profile: string;
  created_at: string;
  updated_at: string;
}

export interface Whiteboard {
  goal?: string | null;
  decisions: string[];
  open_questions: string[];
  status_note?: string | null;
}

export interface TaskOrigin {
  platform: string;
  label: string;
  url?: string | null;
}

export interface Task {
  id: string;
  project_id: string;
  title: string;
  workspace_path: string;
  branch?: string | null;
  status: TaskStatus;
  kind?: TaskKind;
  parent_task_id?: string | null;
  source_message_id?: string | null;
  origin?: TaskOrigin | null;
  lead_worker_id?: string | null;
  active_skill?: string | null;
  whiteboard: Whiteboard;
  created_at: string;
  updated_at: string;
}

export interface WorkerSession {
  id: string;
  task_id: string;
  parent_worker_id?: string | null;
  profile_id: string;
  runtime: RuntimeKind;
  model: string;
  access_level: AccessLevel;
  native_session_id?: string | null;
  status: WorkerStatus;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface ArtifactSummary {
  id: string;
  task_id: string;
  name: string;
  latest_version: number;
  latest_author: string;
  updated_at: string;
}

export interface ArtifactVersion {
  id: string;
  artifact_id: string;
  version: number;
  content: string;
  author: string;
  change_summary?: string | null;
  created_at: string;
}

export interface ArtifactVersionSummary {
  version: number;
  author: string;
  change_summary?: string | null;
  created_at: string;
}

export interface ArtifactDiffResponse {
  name: string;
  from_version: number;
  to_version: number;
  unified_diff: string;
}

export interface HumanGate {
  id: string;
  task_id: string;
  worker_id?: string | null;
  kind: GateKind;
  title: string;
  summary: string;
  artifact_refs: string[];
  metadata?: {
    artifact_versions?: Record<string, number>;
    options?: Array<{ kind?: string; optionId?: string; name?: string }>;
    params?: Record<string, unknown>;
    toolCall?: Record<string, unknown>;
  };
  options: string[];
  status: GateStatus;
  decision_option?: string | null;
  decision_comment?: string | null;
  version: number;
  created_at: string;
  resolved_at?: string | null;
}

export interface SkillSummary {
  name: string;
  description: string;
  scope: "repository" | "user_global" | "built_in";
  path: string;
}

export interface SkillContentResponse {
  skill: SkillSummary;
  content: string;
}

export interface CloneSkillResponse {
  path: string;
  skill: SkillSummary;
}

export interface QuotaBucket {
  id: string;
  label: string;
  window: string;
  remaining_fraction: number;
  reset_time?: string | null;
}

export interface QuotaGroup {
  name: string;
  description?: string | null;
  buckets: QuotaBucket[];
}

export interface RuntimeQuota {
  runtime: RuntimeKind;
  available: boolean;
  plan_label?: string | null;
  groups: QuotaGroup[];
  error?: string | null;
  fetched_at: string;
}

export interface QuotaSnapshot {
  agy: RuntimeQuota;
  codex: RuntimeQuota;
  updated_at: string;
}

export interface UsageDailyBucket {
  date: string;
  turns: number;
  input_tokens: number;
  output_tokens: number;
}

export interface UsageModelBreakdown {
  source_label: string;
  model: string;
  turns: number;
  input_tokens: number;
  output_tokens: number;
  avg_latency_ms: number;
}

export interface UsageSummary {
  range: UsageRange;
  total_turns: number;
  total_input_tokens: number;
  total_output_tokens: number;
  avg_latency_ms: number;
  daily: UsageDailyBucket[];
  by_model: UsageModelBreakdown[];
}

export interface GitDiffResponse {
  branch?: string | null;
  status_short: string;
  unified_diff: string;
}

export interface EventEnvelope {
  seq: number;
  timestamp: string;
  task_id?: string | null;
  payload: Record<string, unknown> & { type: string };
}

export interface AttachmentRef {
  id: string;
  task_id: string;
  name: string;
  mime: string;
  size: number;
  is_image: boolean;
}

export interface DraftAttachment {
  id?: string;
  name: string;
  mime: string;
  size: number;
  isImage: boolean;
  previewUrl?: string;
  dataBase64?: string;
  uploading?: boolean;
}

export interface MessageQuote {
  message_id?: string | null;
  author: string;
  excerpt: string;
}

export interface TranscriptEntry {
  id: string;
  seq: number;
  worker_id: string;
  role: string;
  text: string;
  is_thought: boolean;
  is_tool: boolean;
  is_error: boolean;
  tool_detail?: string | null;
  entry_kind?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface ModelFamily {
  key: string;
  runtime: RuntimeKind;
  displayName: string;
  description?: string | null;
  groupLabel: string;
  providerId?: string | null;
  efforts: string[];
  defaultEffort: string | null;
  effortToModelId: Record<string, string>;
  baseModelId: string;
  supportsFast: boolean;
  fastServiceTier?: string | null;
}

export interface ModelOption {
  key: string;
  familyKey: string;
  runtime: RuntimeKind;
  model: string;
  displayName: string;
  baseDisplayName: string;
  effort: string | null;
  fastMode: boolean;
  serviceTier: string | null;
  groupLabel: string;
  providerId?: string | null;
}

export interface StreamEntry {
  workerId?: string;
  id: string;
  seq?: number;
  role: string;
  text: string;
  isThought: boolean;
  isTool: boolean;
  isError?: boolean;
  toolDetail?: string | null;
  entryKind?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface SpaceProject extends Project {
  chat_id: string;
  members: string[];
  managed: boolean;
  overview: boolean;
  is_git_repo?: boolean;
  branch?: string | null;
}

export interface ChatModel {
  model: string;
  runtime: RuntimeKind;
  effort: string | null;
  provider_id: string | null;
  service_tier: string | null;
}

export interface ChatRole {
  id: string;
  name: string;
  prompt: string;
  lead: boolean;
  model: ChatModel | null;
  revision: number;
  max_access: AccessLevel;
  avatar_color?: string | null;
}

export interface ChatRecipient {
  id: string;
  revision: number;
  model: ChatModel;
  endpoint?: string | null;
}

export interface QueuedMessage {
  id: string;
  task_id: string;
  text: string;
  responder: ChatRecipient;
  access: AccessLevel;
  skill?: string | null;
  references: string[];
  attachments: AttachmentRef[];
  quote?: MessageQuote | null;
  created_at: string;
}

export interface RelayProgress {
  names: string[];
  index: number;
  worker_id: string | null;
}

export interface RelayFailure {
  message: string;
  text: string;
  remaining: string[];
  skill: string | null;
  access: AccessLevel;
}

export interface WorkspaceSnapshot {
  failures: Record<string, RelayFailure>;
  projects: SpaceProject[];
  roles: ChatRole[];
  tasks: Task[];
  activity: Record<string, WorkerStatus>;
  relays: Record<string, RelayProgress>;
  queues?: Record<string, QueuedMessage[]>;
  pending_gates?: HumanGate[];
}

export interface GroupMessage {
  text: string;
  responder: ChatRecipient;
  access: AccessLevel;
  skill: string | null;
  mode: ChatSendMode;
  references: string[];
  attachments: string[];
  quote?: MessageQuote | null;
}

export interface ContextUsage {
  used_tokens: number;
  max_tokens: number;
  ratio: number;
  model?: string | null;
}

export interface RepoFileEntry {
  path: string;
  name: string;
  dir: string;
}
