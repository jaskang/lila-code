package runtime

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/jarax/lila-code/core/internal/protocol"
)

type McpServerSpec struct {
	Name    string
	Command string
	Args    []string
	Env     map[string]string
}

type Input struct {
	Text             string
	Images, Audio    []string
	Skill, SkillPath string
}
type LaunchSpec struct {
	Fork                  bool
	Cwd                   string
	Model                 string
	Effort                string
	ServiceTier           string
	AccessLevel           protocol.AccessLevel
	ResumeNativeSessionID string
	DeveloperInstructions string
	McpServers            []McpServerSpec
}

type ApprovalDecision struct {
	Answers  map[string]string
	Content  json.RawMessage
	Approved bool
	OptionID string
	Comment  string
}

type EventKind string

const (
	EventMessageDelta      EventKind = "message_delta"
	EventToolActivity      EventKind = "tool_activity"
	EventApprovalRequested EventKind = "approval_requested"
	EventTurnCompleted     EventKind = "turn_completed"
	EventUsage             EventKind = "usage"
	EventExited            EventKind = "exited"
)

type Event struct {
	Used, Window  int64
	Kind          EventKind
	Chunk         string
	IsThought     bool
	CommandResult string
	Command       string
	ChangedFiles  []string
	ToolCallID    string
	ToolLabel     string
	ToolDetail    string
	ToolStatus    string // "running" | "done" | "error"
	RequestID     string
	Title         string
	Summary       string
	Options       []string
	Metadata      json.RawMessage
	Reason        string
}

type Session interface {
	NativeSessionID() string
	SendPrompt(ctx context.Context, prompt Input, steer bool) error
	Interrupt() error
	RespondApproval(requestID string, decision ApprovalDecision) error
	Close() error
}

// CleanToolSummary extracts a human-readable label and optional short detail without dumping raw JSON.
func CleanToolSummary(fallbackName string, rawDetail map[string]any) (label, detail string) {
	var rawInput map[string]any
	if v, ok := rawDetail["rawInput"].(map[string]any); ok {
		rawInput = v
	}
	var item map[string]any
	if v, ok := rawDetail["item"].(map[string]any); ok {
		item = v
	}

	pickStr := func(m map[string]any, keys ...string) string {
		if m == nil {
			return ""
		}
		for _, k := range keys {
			if s, ok := m[k].(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
		return ""
	}

	toolSummary := pickStr(rawInput, "toolSummary")
	cmdOrPath := pickStr(rawInput, "CommandLine", "Path", "TargetFile", "AbsolutePath", "SearchPath", "Query", "query", "command", "path")
	if cmdOrPath == "" {
		cmdOrPath = pickStr(item, "command", "path", "name")
	}
	if cmdOrPath == "" {
		cmdOrPath = pickStr(rawDetail, "command", "path")
	}

	label = toolSummary
	if label == "" {
		label = strings.TrimSpace(fallbackName)
	}
	if label == "" {
		label = "执行工具"
	}
	if len([]rune(label)) > 76 {
		label = string([]rune(label)[:75]) + "…"
	}

	if cmdOrPath != "" && cmdOrPath != label && !strings.Contains(label, cmdOrPath) {
		detail = cmdOrPath
		if len([]rune(detail)) > 96 {
			detail = string([]rune(detail)[:95]) + "…"
		}
	}
	return label, detail
}
