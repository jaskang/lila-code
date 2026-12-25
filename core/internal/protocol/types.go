package protocol

import (
	"encoding/json"
	"time"
)

const Version = "0.3.0"

type RuntimeKind string

const (
	RuntimeAgy   RuntimeKind = "agy"
	RuntimeCodex RuntimeKind = "codex"
)

type AccessLevel string

const (
	AccessReadOnly  AccessLevel = "read-only"
	AccessWorkspace AccessLevel = "workspace"
	AccessFull      AccessLevel = "full"
)

type WorkerStatus string

const (
	WorkerStarting        WorkerStatus = "starting"
	WorkerIdle            WorkerStatus = "idle"
	WorkerRunning         WorkerStatus = "running"
	WorkerWaitingApproval WorkerStatus = "waiting_approval"
	WorkerCompleted       WorkerStatus = "completed"
	WorkerFailed          WorkerStatus = "failed"
	WorkerClosed          WorkerStatus = "closed"
)

type GateKind string

const (
	GateHumanReview        GateKind = "human_review"
	GatePermissionApproval GateKind = "permission_approval"
)

type GateStatus string

const (
	GatePending           GateStatus = "pending"
	GateApproved          GateStatus = "approved"
	GateRevisionRequested GateStatus = "revision_requested"
	GateRejected          GateStatus = "rejected"
	GateCancelled         GateStatus = "cancelled"
)

type HealthResponse struct {
	ExecutionOptions  bool   `json:"execution_options"`
	SingleUseApproval bool   `json:"single_use_approval"`
	IdempotentSend    bool   `json:"idempotent_send"`
	Briefing          bool   `json:"briefing"`
	ActiveWork        bool   `json:"active_work"`
	PagedTranscript   bool   `json:"paged_transcript"`
	StartedAtUnix     int64  `json:"started_at_unix"`
	Status            string `json:"status"`
	Version           string `json:"version"`
	LatestSeq         int64  `json:"latest_seq"`
	ActiveWorkers     int    `json:"active_workers"`
	ActiveTasks       int    `json:"active_tasks"`
}

type Project struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	RootPath     string    `json:"root_path"`
	ChatID       string    `json:"chat_id"`
	Overview     bool      `json:"overview"`
	Managed      bool      `json:"managed"`
	IsGitRepo    bool      `json:"is_git_repo"`
	Branch       string    `json:"branch,omitempty"`
	AsanaProject string    `json:"asana_project,omitempty"`
	PreferredIDE string    `json:"preferred_ide,omitempty"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

type MemberModel struct {
	Runtime     RuntimeKind `json:"runtime"`
	Model       string      `json:"model"`
	Effort      string      `json:"effort,omitempty"`
	ServiceTier string      `json:"service_tier,omitempty"`
}

type Member struct {
	ID          string       `json:"id"`
	Name        string       `json:"name"`
	RoleLabel   string       `json:"role_label"`
	Prompt      string       `json:"prompt"`
	Lead        bool         `json:"lead"`
	MaxAccess   AccessLevel  `json:"max_access"`
	AvatarColor string       `json:"avatar_color"`
	Model       *MemberModel `json:"model,omitempty"`
	Revision    int64        `json:"revision"`
}

type MessageQuote struct {
	MessageID string `json:"message_id,omitempty"`
	Author    string `json:"author"`
	Excerpt   string `json:"excerpt"`
}

type AttachmentRef struct {
	ID      string `json:"id"`
	RoomID  string `json:"room_id"`
	Name    string `json:"name"`
	Mime    string `json:"mime"`
	Size    int64  `json:"size"`
	IsImage bool   `json:"is_image"`
}

type ToolStep struct {
	CallID string `json:"call_id"`
	Label  string `json:"label"`
	Detail string `json:"detail,omitempty"`
	Status string `json:"status"` // "running" | "done" | "error"
}

type TranscriptEntry struct {
	Topic string `json:"topic,omitempty"`

	ID         string          `json:"id"`
	Seq        int64           `json:"seq"`
	RoomID     string          `json:"room_id"`
	WorkerID   string          `json:"worker_id,omitempty"`
	Author     string          `json:"author"`
	Role       string          `json:"role"` // "user" | "assistant" | "tool" | "error" | "system"
	Text       string          `json:"text"`
	IsThought  bool            `json:"is_thought"`
	IsTool     bool            `json:"is_tool"`
	IsError    bool            `json:"is_error"`
	ToolCallID string          `json:"tool_call_id,omitempty"`
	ToolStatus string          `json:"tool_status,omitempty"`
	ToolDetail string          `json:"tool_detail,omitempty"`
	EntryKind  string          `json:"entry_kind,omitempty"` // "message" | "tool" | "error" | "turn_page"
	Metadata   json.RawMessage `json:"metadata,omitempty"`
	CreatedAt  time.Time       `json:"created_at"`
}

type TranscriptPage struct {
	Entries    []TranscriptEntry `json:"entries"`
	HasMore    bool              `json:"has_more"`
	OldestSeq  int64             `json:"oldest_seq"`
	TotalCount int               `json:"total_count"`
}

type WorkerSession struct {
	ID              string       `json:"id"`
	RoomID          string       `json:"room_id"`
	MemberID        string       `json:"member_id"`
	MemberName      string       `json:"member_name"`
	Runtime         RuntimeKind  `json:"runtime"`
	Model           string       `json:"model"`
	AccessLevel     AccessLevel  `json:"access_level"`
	NativeSessionID string       `json:"native_session_id,omitempty"`
	Status          WorkerStatus `json:"status"`
	CreatedAt       time.Time    `json:"created_at"`
	UpdatedAt       time.Time    `json:"updated_at"`
}

type ArtifactSummary struct {
	ID            string    `json:"id"`
	RoomID        string    `json:"room_id"`
	Name          string    `json:"name"`
	LatestVersion int64     `json:"latest_version"`
	LatestAuthor  string    `json:"latest_author"`
	UpdatedAt     time.Time `json:"updated_at"`
}

type ArtifactVersion struct {
	ID            string    `json:"id"`
	ArtifactID    string    `json:"artifact_id"`
	Name          string    `json:"name"`
	Version       int64     `json:"version"`
	Content       string    `json:"content"`
	Author        string    `json:"author"`
	ChangeSummary string    `json:"change_summary,omitempty"`
	CreatedAt     time.Time `json:"created_at"`
}

type ArtifactVersionSummary struct {
	Version       int64     `json:"version"`
	Author        string    `json:"author"`
	ChangeSummary string    `json:"change_summary,omitempty"`
	CreatedAt     time.Time `json:"created_at"`
}

type HumanGate struct {
	ID              string          `json:"id"`
	RoomID          string          `json:"room_id"`
	WorkerID        string          `json:"worker_id,omitempty"`
	Kind            GateKind        `json:"kind"`
	Title           string          `json:"title"`
	Summary         string          `json:"summary"`
	ArtifactRefs    []string        `json:"artifact_refs"`
	Options         []string        `json:"options"`
	Metadata        json.RawMessage `json:"metadata,omitempty"`
	Status          GateStatus      `json:"status"`
	DecisionOption  string          `json:"decision_option,omitempty"`
	DecisionComment string          `json:"decision_comment,omitempty"`
	Version         int64           `json:"version"`
	CreatedAt       time.Time       `json:"created_at"`
	ResolvedAt      *time.Time      `json:"resolved_at,omitempty"`
}

type LocalAgentModel struct {
	IsDefault    bool     `json:"is_default,omitempty"`
	ServiceTiers []string `json:"service_tiers,omitempty"`

	ID               string   `json:"id"`
	DisplayName      string   `json:"display_name"`
	Description      string   `json:"description,omitempty"`
	SupportedEfforts []string `json:"supported_efforts,omitempty"`
	DefaultEffort    string   `json:"default_effort,omitempty"`
}

type LocalAgentStatus struct {
	Runtime     RuntimeKind       `json:"runtime"`
	DisplayName string            `json:"display_name"`
	BinaryPath  string            `json:"binary_path"`
	Installed   bool              `json:"installed"`
	Available   bool              `json:"available"`
	Version     string            `json:"version,omitempty"`
	PlanLabel   string            `json:"plan_label,omitempty"`
	Models      []LocalAgentModel `json:"models"`
	InstallHint string            `json:"install_hint"`
	Error       string            `json:"error,omitempty"`
	CheckedAt   time.Time         `json:"checked_at"`
}

type QuotaBucket struct {
	ID                string     `json:"id"`
	Label             string     `json:"label"`
	Window            string     `json:"window"`
	RemainingFraction float64    `json:"remaining_fraction"`
	ResetTime         *time.Time `json:"reset_time,omitempty"`
}

type QuotaGroup struct {
	Name        string        `json:"name"`
	Description string        `json:"description,omitempty"`
	Buckets     []QuotaBucket `json:"buckets"`
}

type RuntimeQuota struct {
	Runtime   RuntimeKind  `json:"runtime"`
	Available bool         `json:"available"`
	PlanLabel string       `json:"plan_label,omitempty"`
	Groups    []QuotaGroup `json:"groups"`
	Error     string       `json:"error,omitempty"`
	FetchedAt time.Time    `json:"fetched_at"`
}

type QuotaSnapshot struct {
	Agy       RuntimeQuota `json:"agy"`
	Codex     RuntimeQuota `json:"codex"`
	UpdatedAt time.Time    `json:"updated_at"`
}

type RelayProgress struct {
	Runtime RuntimeKind `json:"runtime,omitempty"`
	Model   string      `json:"model,omitempty"`
	Effort  string      `json:"effort,omitempty"`
	Tier    string      `json:"service_tier,omitempty"`
	Stage   string      `json:"stage,omitempty"`

	MemberName string `json:"member_name"`
	WorkerID   string `json:"worker_id,omitempty"`
}

type WorkspaceSnapshot struct {
	Projects     []Project                `json:"projects"`
	Members      []Member                 `json:"members"`
	Activity     map[string]WorkerStatus  `json:"activity"`
	Relays       map[string]RelayProgress `json:"relays"`
	PendingGates []HumanGate              `json:"pending_gates"`
}

type BriefingAttentionItem struct {
	Gate        HumanGate `json:"gate"`
	ProjectID   string    `json:"project_id"`
	ProjectName string    `json:"project_name"`
	MemberName  string    `json:"member_name,omitempty"`
}

type BriefingWorkingItem struct {
	ProjectID   string        `json:"project_id"`
	ProjectName string        `json:"project_name"`
	RoomID      string        `json:"room_id"`
	Progress    RelayProgress `json:"progress"`
}

type BriefingCompletedItem struct {
	Status      string    `json:"status,omitempty"`
	ID          string    `json:"id"`
	ProjectID   string    `json:"project_id"`
	ProjectName string    `json:"project_name"`
	RoomID      string    `json:"room_id"`
	MemberName  string    `json:"member_name"`
	Summary     string    `json:"summary"`
	CompletedAt time.Time `json:"completed_at"`
}

type WorkspaceBriefing struct {
	NeedsYou  []BriefingAttentionItem `json:"needs_you"`
	Working   []BriefingWorkingItem   `json:"working"`
	Completed []BriefingCompletedItem `json:"completed"`
	UpdatedAt time.Time               `json:"updated_at"`
}

type ReceiptStatus string

const (
	ReceiptVerified ReceiptStatus = "verified" // ✓ real test/build/review passed
	ReceiptFailed   ReceiptStatus = "failed"   // ! explicit command/review failure
	ReceiptUnknown  ReceiptStatus = "unknown"  // ? unverified / no check observed
)

type DeliveryReceipt struct {
	Status     ReceiptStatus `json:"status"`
	Kind       string        `json:"kind"` // "test" | "build" | "command" | "review" | "files" | "verification"
	Label      string        `json:"label"`
	Detail     string        `json:"detail,omitempty"`
	RecordedAt time.Time     `json:"recorded_at"`
}

// ActiveWorkState is Lila Code's 3rd memory layer (task-scoped, persisted in SQLite).
// Inspired by Alma PM-357: survives turn_page / compaction and member handoffs so
// saying "继续" or switching members never loses the active task or verification receipts.
type ActiveWorkState struct {
	Topic           string            `json:"topic"`
	TaskID          string            `json:"task_id"`
	RoomID          string            `json:"room_id"`
	OriginalRequest string            `json:"original_request"`
	Status          string            `json:"status"` // "idle" | "in_progress" | "waiting_user" | "completed" | "failed" | "stopped" | "interrupted" | "unverified"
	Done            []string          `json:"done"`
	InProgress      string            `json:"in_progress,omitempty"`
	NotDone         []string          `json:"not_done,omitempty"`
	WaitingOn       string            `json:"waiting_on,omitempty"`
	NextAction      string            `json:"next_action,omitempty"`
	HardFacts       []string          `json:"hard_facts,omitempty"`
	Receipts        []DeliveryReceipt `json:"receipts,omitempty"`
	LastMember      string            `json:"last_member,omitempty"`
	UpdatedAt       time.Time         `json:"updated_at"`
}

type ProjectFileResponse struct {
	ProjectID string     `json:"project_id"`
	RelPath   string     `json:"rel_path"`
	AbsPath   string     `json:"abs_path"`
	Exists    bool       `json:"exists"`
	Content   string     `json:"content"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

type ProjectSettingsResponse struct {
	ProjectID    string `json:"project_id"`
	Name         string `json:"name"`
	RootPath     string `json:"root_path"`
	AsanaProject string `json:"asana_project,omitempty"`
	PreferredIDE string `json:"preferred_ide,omitempty"`
}

type AppSettingsResponse struct {
	AgyBin         string `json:"agy_bin"`
	CodexBin       string `json:"codex_bin"`
	DataDir        string `json:"data_dir"`
	PreferredIDE   string `json:"preferred_ide"`
	DefaultModel   string `json:"default_model"`
	DefaultRuntime string `json:"default_runtime"`
	AsanaEnabled   bool   `json:"asana_enabled"`
	AsanaWorkspace string `json:"asana_workspace"`
	GitHubEnabled  bool   `json:"github_enabled"`
}

type RepoFileEntry struct {
	Path string `json:"path"`
	Name string `json:"name"`
	Dir  string `json:"dir"`
}

type WorkspaceSearchHit struct {
	MessageID    string `json:"message_id,omitempty"`
	Kind         string `json:"kind"` // "message" | "artifact" | "memory" | "rules"
	RoomID       string `json:"room_id"`
	ProjectID    string `json:"project_id"`
	ProjectName  string `json:"project_name"`
	Title        string `json:"title"`
	Snippet      string `json:"snippet"`
	ArtifactName string `json:"artifact_name,omitempty"`
}

// --- Requests ---

type NewProjectRequest struct {
	Name            string `json:"name,omitempty"`
	RootPath        string `json:"root_path,omitempty"`
	CreateIfMissing bool   `json:"create_if_missing,omitempty"`
}

type SendChatRequest struct {
	ForkFrom string `json:"fork_from,omitempty"`

	ServiceTier   string   `json:"service_tier,omitempty"`
	Workflow      string   `json:"workflow,omitempty"`
	ContextAction string   `json:"context_action,omitempty"`
	Skill         string   `json:"skill,omitempty"`
	Images        []string `json:"-"`
	Audio         []string `json:"-"`
	Sequence      int64    `json:"-"`

	Text             string        `json:"text"`
	ClientMessageID  string        `json:"client_message_id,omitempty"`
	MemberID         string        `json:"member_id,omitempty"`
	Runtime          RuntimeKind   `json:"runtime,omitempty"`
	Model            string        `json:"model,omitempty"`
	Effort           string        `json:"effort,omitempty"`
	References       []string      `json:"references,omitempty"`
	Attachments      []string      `json:"attachments,omitempty"`
	Quote            *MessageQuote `json:"quote,omitempty"`
	TopicID          string        `json:"topic_id,omitempty"`
	ReplyToMessageID string        `json:"reply_to_message_id,omitempty"`
	Steer            bool          `json:"steer,omitempty"`
}

type ClientMessageReceipt struct {
	OK              bool      `json:"ok"`
	Accepted        bool      `json:"accepted"`
	Duplicate       bool      `json:"duplicate,omitempty"`
	RoomID          string    `json:"room_id"`
	ClientMessageID string    `json:"client_message_id,omitempty"`
	EventID         string    `json:"event_id,omitempty"`
	Seq             int64     `json:"seq,omitempty"`
	CreatedAt       time.Time `json:"created_at,omitempty"`
}

type TurnPageRequest struct {
	MemoryNote string `json:"memory_note,omitempty"`
}

type UpdateProjectFileRequest struct {
	Content string `json:"content"`
}

type UpdateProjectSettingsRequest struct {
	Name         *string `json:"name,omitempty"`
	AsanaProject *string `json:"asana_project,omitempty"`
	PreferredIDE *string `json:"preferred_ide,omitempty"`
}

type UpdateAppSettingsRequest struct {
	AgyBin         *string `json:"agy_bin,omitempty"`
	CodexBin       *string `json:"codex_bin,omitempty"`
	PreferredIDE   *string `json:"preferred_ide,omitempty"`
	DefaultModel   *string `json:"default_model,omitempty"`
	DefaultRuntime *string `json:"default_runtime,omitempty"`
	AsanaEnabled   *bool   `json:"asana_enabled,omitempty"`
	AsanaWorkspace *string `json:"asana_workspace,omitempty"`
	GitHubEnabled  *bool   `json:"github_enabled,omitempty"`
}

type UploadAttachmentRequest struct {
	Name       string `json:"name"`
	Mime       string `json:"mime"`
	DataBase64 string `json:"data_base64"`
}

type WriteArtifactRequest struct {
	Name          string `json:"name"`
	Content       string `json:"content"`
	Author        string `json:"author"`
	ChangeSummary string `json:"change_summary,omitempty"`
}

type CreateGateRequest struct {
	WorkerID     string          `json:"worker_id,omitempty"`
	Kind         GateKind        `json:"kind,omitempty"`
	Title        string          `json:"title"`
	Summary      string          `json:"summary"`
	ArtifactRefs []string        `json:"artifact_refs,omitempty"`
	Options      []string        `json:"options,omitempty"`
	Metadata     json.RawMessage `json:"metadata,omitempty"`
}

type ResolveGateRequest struct {
	Answers map[string]string `json:"answers,omitempty"`
	Content json.RawMessage   `json:"content,omitempty"`

	ExpectedVersion int64      `json:"expected_version"`
	Status          GateStatus `json:"status"`
	DecisionOption  string     `json:"decision_option,omitempty"`
	DecisionComment string     `json:"decision_comment,omitempty"`
	AllowScope      string     `json:"allow_scope,omitempty"`
}

type McpToolCallRequest struct {
	RoomID         string          `json:"room_id"`
	CallerWorkerID string          `json:"caller_worker_id,omitempty"`
	Name           string          `json:"name"`
	Arguments      json.RawMessage `json:"arguments"`
}

type McpToolContent struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type McpToolCallResponse struct {
	Content []McpToolContent `json:"content"`
	IsError bool             `json:"isError"`
}

// --- WebSocket Event Envelope ---

type EventEnvelope struct {
	Seq       int64           `json:"seq"`
	Timestamp time.Time       `json:"timestamp"`
	RoomID    string          `json:"room_id,omitempty"`
	Type      string          `json:"type"`
	Payload   json.RawMessage `json:"payload"`
}
