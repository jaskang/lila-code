package runtime

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jarax/lila-code/core/internal/protocol"
)

const controlRPCTimeout = 45 * time.Second

type acpOption struct {
	OptionID string
	Name     string
	Kind     string
}

type pendingAcpApproval struct {
	rpcID   json.RawMessage
	options []acpOption
}

type AgySession struct {
	rpc       *JsonRpcProcess
	sessionID string
	events    chan<- Event
	appMu     sync.Mutex
	approvals map[string]pendingAcpApproval
}

func LaunchAgy(agyBin string, spec LaunchSpec, events chan<- Event) (*AgySession, error) {
	args := []string{"acp", "--stdio"}
	if spec.AccessLevel == protocol.AccessReadOnly || spec.AccessLevel == protocol.AccessWorkspace {
		args = append(args, "--sandbox")
	}
	cmd := exec.Command(agyBin, args...)
	rpc, incoming, err := SpawnJsonRpc(cmd)
	if err != nil {
		return nil, fmt.Errorf("launch `%s acp --stdio`: %w", agyBin, err)
	}

	if _, err := rpc.RequestTimeout("initialize", map[string]any{
		"protocolVersion": 1,
		"clientInfo":      map[string]any{"name": "lila-code", "version": protocol.Version},
		"clientCapabilities": map[string]any{
			"fs":       map[string]any{"readTextFile": false, "writeTextFile": false},
			"terminal": false,
		},
	}, controlRPCTimeout); err != nil {
		rpc.Terminate()
		return nil, fmt.Errorf("agy initialize: %w", err)
	}

	mcpServers := make([]map[string]any, 0, len(spec.McpServers))
	for _, m := range spec.McpServers {
		envArr := make([]map[string]string, 0, len(m.Env))
		for k, v := range m.Env {
			envArr = append(envArr, map[string]string{"name": k, "value": v})
		}
		mcpServers = append(mcpServers, map[string]any{
			"name":    m.Name,
			"command": m.Command,
			"args":    m.Args,
			"env":     envArr,
		})
	}

	params := map[string]any{
		"cwd":        spec.Cwd,
		"mcpServers": mcpServers,
	}
	if spec.DeveloperInstructions != "" {
		params["_meta"] = map[string]any{
			"antigravity": map[string]any{
				"systemPrompt": map[string]any{"append": spec.DeveloperInstructions},
			},
		}
	}

	var respRaw json.RawMessage
	if spec.ResumeNativeSessionID != "" {
		params["sessionId"] = spec.ResumeNativeSessionID
		respRaw, err = rpc.RequestTimeout("session/resume", params, controlRPCTimeout)
		if err != nil {
			respRaw, err = rpc.RequestTimeout("session/load", params, controlRPCTimeout)
		}
	} else {
		respRaw, err = rpc.RequestTimeout("session/new", params, controlRPCTimeout)
	}
	if err != nil {
		rpc.Terminate()
		return nil, fmt.Errorf("agy session init: %w", err)
	}

	var sessionResp struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(respRaw, &sessionResp)
	sid := sessionResp.SessionID
	if sid == "" {
		sid = spec.ResumeNativeSessionID
	}
	if sid == "" {
		rpc.Terminate()
		return nil, errors.New("agy session response missing sessionId")
	}

	if spec.Model != "" {
		_, err = rpc.RequestTimeout("session/set_model", map[string]any{
			"sessionId": sid,
			"modelId":   spec.Model,
		}, controlRPCTimeout)
	}
	if err != nil {
		rpc.Terminate()
		return nil, fmt.Errorf("设置 Antigravity 模型失败: %w", err)
	}
	mode := "default"
	switch spec.AccessLevel {
	case protocol.AccessReadOnly:
		mode = "plan"
	case protocol.AccessFull:
		mode = "auto"
	}
	_, err = rpc.RequestTimeout("session/set_mode", map[string]any{
		"sessionId": sid,
		"modeId":    mode,
	}, controlRPCTimeout)

	if err != nil && spec.AccessLevel == protocol.AccessReadOnly {
		rpc.Terminate()
		return nil, fmt.Errorf("无法启用只读模式: %w", err)
	}
	s := &AgySession{
		rpc:       rpc,
		sessionID: sid,
		events:    events,
		approvals: make(map[string]pendingAcpApproval),
	}

	go s.readLoop(incoming, spec.AccessLevel)
	return s, nil
}

func (s *AgySession) readLoop(incoming <-chan IncomingMessage, access protocol.AccessLevel) {
	for msg := range incoming {
		if msg.IsClosed {
			reason := "agy acp process exited"
			if msg.StderrTail != "" {
				reason += " (" + msg.StderrTail + ")"
			}
			s.events <- Event{Kind: EventExited, Reason: reason}
			return
		}
		if msg.PromptResult != nil {
			var resp struct{ StopReason string }
			_ = json.Unmarshal(msg.PromptResult, &resp)
			if resp.StopReason == "" {
				resp.StopReason = "completed"
			}
			s.events <- Event{Kind: EventTurnCompleted, Reason: resp.StopReason}
			continue
		}
		if !msg.IsServerRequest {
			if msg.Method == "session/update" {
				s.handleUpdate(msg.Params)
			}
			continue
		}

		if msg.Method == "session/request_permission" {
			var p map[string]any
			_ = json.Unmarshal(msg.Params, &p)
			opts := extractAcpOptions(p)
			title := "Antigravity 权限确认"
			kind := "tool"
			if tc, ok := p["toolCall"].(map[string]any); ok {
				if t, ok := tc["title"].(string); ok && t != "" {
					title = t
				}
				if k, ok := tc["kind"].(string); ok && k != "" {
					kind = k
				}
			}
			if access == protocol.AccessReadOnly && (kind == "edit" || kind == "delete" || kind == "execute" || kind == "move") {
				_ = s.rpc.Respond(msg.ID, resolveAcpOutcome(opts, ApprovalDecision{Approved: false}))
				continue
			}

			reqID := uuid.NewString()
			s.appMu.Lock()
			s.approvals[reqID] = pendingAcpApproval{rpcID: msg.ID, options: opts}
			s.appMu.Unlock()

			// Expose only the scope the UI promises. Never offer an always-allow fallback.
			labels := []string{"拒绝"}
			if onceOption(opts, true) != "" {
				labels = []string{"允许本次", "拒绝"}
			}
			s.events <- Event{
				Kind:      EventApprovalRequested,
				RequestID: reqID,
				Title:     title,
				Summary:   fmt.Sprintf("请求执行 %s 操作", kind),
				Options:   labels,
				Metadata:  msg.Params,
			}
		} else {
			_ = s.rpc.RespondError(msg.ID, -32601, "unsupported method "+msg.Method)
		}
	}
}

func (s *AgySession) handleUpdate(params json.RawMessage) {
	var top map[string]any
	if err := json.Unmarshal(params, &top); err != nil {
		return
	}
	upd, ok := top["update"].(map[string]any)
	if !ok {
		upd = top
	}
	kind, _ := upd["sessionUpdate"].(string)
	switch kind {
	case "agent_message_chunk":
		if content, ok := upd["content"].(map[string]any); ok {
			if txt, ok := content["text"].(string); ok && txt != "" {
				s.events <- Event{Kind: EventMessageDelta, Chunk: txt, IsThought: false}
			}
		}
	case "agent_thought_chunk":
		if content, ok := upd["content"].(map[string]any); ok {
			if txt, ok := content["text"].(string); ok && txt != "" {
				s.events <- Event{Kind: EventMessageDelta, Chunk: txt, IsThought: true}
			}
		}
	case "tool_call", "tool_call_update":
		name, _ := upd["title"].(string)
		if name == "" {
			name, _ = upd["kind"].(string)
		}
		rawStatus, _ := upd["status"].(string)
		status := "done"
		switch strings.ToLower(rawStatus) {
		case "in_progress", "pending", "running":
			status = "running"
		case "failed", "error":
			status = "error"
		}
		callID, _ := upd["toolCallId"].(string)
		label, detail := CleanToolSummary(name, upd)
		if callID == "" {
			callID = label + "::" + detail
		}
		s.events <- Event{
			Kind:       EventToolActivity,
			ToolCallID: callID,
			ToolLabel:  label,
			ToolDetail: detail,
			ToolStatus: status,
		}
	}
}

func (s *AgySession) NativeSessionID() string { return s.sessionID }

func (s *AgySession) SendPrompt(ctx context.Context, prompt Input, _ bool) error {
	blocks := []map[string]string{{"type": "text", "text": prompt.Text}}
	for _, path := range prompt.Images {
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		blocks = append(blocks, map[string]string{"type": "image", "mimeType": http.DetectContentType(data), "data": base64.StdEncoding.EncodeToString(data)})
	}
	_, err := s.rpc.Request(ctx, "session/prompt", map[string]any{
		"sessionId": s.sessionID,
		"prompt":    blocks,
	})
	return err
}

func (s *AgySession) Interrupt() error {
	return s.rpc.Notify("session/cancel", map[string]any{"sessionId": s.sessionID})
}

func (s *AgySession) RespondApproval(requestID string, decision ApprovalDecision) error {
	s.appMu.Lock()
	pending, ok := s.approvals[requestID]
	delete(s.approvals, requestID)
	s.appMu.Unlock()
	if !ok {
		return fmt.Errorf("unknown agy approval %s", requestID)
	}
	return s.rpc.Respond(pending.rpcID, resolveAcpOutcome(pending.options, decision))
}

func (s *AgySession) Close() error {
	_, _ = s.rpc.RequestTimeout("session/close", map[string]any{"sessionId": s.sessionID}, 4*time.Second)
	s.rpc.Terminate()
	return nil
}

func extractAcpOptions(p map[string]any) []acpOption {
	rawOpts, _ := p["options"].([]any)
	out := make([]acpOption, 0, len(rawOpts))
	for _, it := range rawOpts {
		m, ok := it.(map[string]any)
		if !ok {
			continue
		}
		id, _ := m["optionId"].(string)
		if id == "" {
			continue
		}
		kind, _ := m["kind"].(string)
		name, _ := m["name"].(string)
		if name == "" {
			name = kind
		}
		out = append(out, acpOption{OptionID: id, Name: name, Kind: kind})
	}
	return out
}

func onceOption(opts []acpOption, approved bool) string {
	kind := "reject_once"
	if approved {
		kind = "allow_once"
	}
	for _, o := range opts {
		if o.Kind == kind {
			return o.OptionID
		}
	}
	return ""
}

func resolveAcpOutcome(opts []acpOption, decision ApprovalDecision) map[string]any {
	if id := onceOption(opts, decision.Approved); id != "" {
		return map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": id}}
	}
	return map[string]any{"outcome": map[string]any{"outcome": "cancelled"}}
}
