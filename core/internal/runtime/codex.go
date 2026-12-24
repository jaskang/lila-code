package runtime

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jarax/lila-code/core/internal/protocol"
)

type pendingCodexApproval struct {
	rpcID       json.RawMessage
	method      string
	questionIDs []string
}

type CodexSession struct {
	rpc         *JsonRpcProcess
	threadID    string
	effort      string
	serviceTier string
	events      chan<- Event

	turnMu       sync.Mutex
	activeTurnID string

	appMu     sync.Mutex
	approvals map[string]pendingCodexApproval
}

func LaunchCodex(codexBin string, spec LaunchSpec, events chan<- Event) (*CodexSession, error) {
	args := []string{"app-server", "--stdio"}
	for _, mcp := range spec.McpServers {
		cmdJSON, _ := json.Marshal(mcp.Command)
		args = append(args, "-c", fmt.Sprintf("mcp_servers.%s.command=%s", mcp.Name, string(cmdJSON)))
		if len(mcp.Args) > 0 {
			argsJSON, _ := json.Marshal(mcp.Args)
			args = append(args, "-c", fmt.Sprintf("mcp_servers.%s.args=%s", mcp.Name, string(argsJSON)))
		}
		for k, v := range mcp.Env {
			vJSON, _ := json.Marshal(v)
			args = append(args, "-c", fmt.Sprintf("mcp_servers.%s.env.%s=%s", mcp.Name, k, string(vJSON)))
		}
	}

	cmd := exec.Command(codexBin, args...)
	rpc, incoming, err := SpawnJsonRpc(cmd)
	if err != nil {
		return nil, fmt.Errorf("launch `%s app-server --stdio`: %w", codexBin, err)
	}

	if _, err := rpc.RequestTimeout("initialize", map[string]any{
		"clientInfo":   map[string]any{"name": "lila-code", "title": "Lila Code", "version": "0.2.0"},
		"capabilities": map[string]any{"experimentalApi": true},
	}, controlRPCTimeout); err != nil {
		rpc.Terminate()
		return nil, fmt.Errorf("codex initialize: %w", err)
	}
	_ = rpc.Notify("initialized", nil)

	sandbox, policy := "workspace-write", "on-request"
	switch spec.AccessLevel {
	case protocol.AccessReadOnly:
		sandbox, policy = "read-only", "untrusted"
	case protocol.AccessFull:
		sandbox, policy = "danger-full-access", "never"
	}

	params := map[string]any{
		"cwd":            spec.Cwd,
		"sandbox":        sandbox,
		"approvalPolicy": policy,
	}
	if spec.Model != "" {
		params["model"] = spec.Model
	}
	if spec.ServiceTier != "" && spec.ServiceTier != "default" {
		params["serviceTier"] = spec.ServiceTier
	}

	var respRaw json.RawMessage
	if spec.ResumeNativeSessionID != "" {
		params["threadId"] = spec.ResumeNativeSessionID
		respRaw, err = rpc.RequestTimeout("thread/resume", params, controlRPCTimeout)
	} else {
		if spec.DeveloperInstructions != "" {
			params["developerInstructions"] = spec.DeveloperInstructions
		}
		respRaw, err = rpc.RequestTimeout("thread/start", params, controlRPCTimeout)
	}
	if err != nil {
		rpc.Terminate()
		return nil, fmt.Errorf("codex thread init: %w", err)
	}

	var resp struct {
		ThreadID string `json:"threadId"`
		Thread   struct {
			ID string `json:"id"`
		} `json:"thread"`
	}
	_ = json.Unmarshal(respRaw, &resp)
	tid := resp.Thread.ID
	if tid == "" {
		tid = resp.ThreadID
	}
	if tid == "" {
		tid = spec.ResumeNativeSessionID
	}
	if tid == "" {
		rpc.Terminate()
		return nil, errors.New("codex response missing thread.id")
	}

	s := &CodexSession{
		rpc:         rpc,
		threadID:    tid,
		effort:      spec.Effort,
		serviceTier: spec.ServiceTier,
		events:      events,
		approvals:   make(map[string]pendingCodexApproval),
	}
	go s.readLoop(incoming, spec.AccessLevel)
	return s, nil
}

func (s *CodexSession) readLoop(incoming <-chan IncomingMessage, access protocol.AccessLevel) {
	for msg := range incoming {
		if msg.IsClosed {
			reason := "codex app-server exited"
			if msg.StderrTail != "" {
				reason += " (" + msg.StderrTail + ")"
			}
			s.events <- Event{Kind: EventExited, Reason: reason}
			return
		}
		if !msg.IsServerRequest {
			s.handleNotification(msg.Method, msg.Params)
			continue
		}

		if msg.Method == "item/tool/requestUserInput" {
			var p map[string]any
			_ = json.Unmarshal(msg.Params, &p)
			title, summary, opts, qids := extractCodexUserInput(p)
			reqID := uuid.NewString()
			s.appMu.Lock()
			s.approvals[reqID] = pendingCodexApproval{rpcID: msg.ID, method: msg.Method, questionIDs: qids}
			s.appMu.Unlock()
			meta, _ := json.Marshal(map[string]any{"method": msg.Method, "params": p})
			s.events <- Event{
				Kind:      EventApprovalRequested,
				RequestID: reqID,
				Title:     title,
				Summary:   summary,
				Options:   opts,
				Metadata:  meta,
			}
		} else if strings.Contains(msg.Method, "Approval") {
			if access == protocol.AccessReadOnly {
				_ = s.rpc.Respond(msg.ID, map[string]any{"decision": "decline"})
				continue
			}
			var p map[string]any
			_ = json.Unmarshal(msg.Params, &p)
			title := "Codex 权限确认"
			if strings.Contains(msg.Method, "command") || strings.Contains(msg.Method, "Command") {
				title = "Codex 命令执行确认"
			} else if strings.Contains(msg.Method, "file") || strings.Contains(msg.Method, "Patch") {
				title = "Codex 文件修改确认"
			}
			summary, _ := p["reason"].(string)
			if summary == "" {
				summary, _ = p["command"].(string)
			}
			if summary == "" {
				summary = "Codex 请求授权继续执行"
			}
			reqID := uuid.NewString()
			s.appMu.Lock()
			s.approvals[reqID] = pendingCodexApproval{rpcID: msg.ID, method: msg.Method}
			s.appMu.Unlock()
			meta, _ := json.Marshal(map[string]any{"method": msg.Method, "params": p})
			s.events <- Event{
				Kind:      EventApprovalRequested,
				RequestID: reqID,
				Title:     title,
				Summary:   summary,
				Options:   []string{"允许本次", "拒绝"},
				Metadata:  meta,
			}
		} else {
			_ = s.rpc.RespondError(msg.ID, -32601, "unsupported method "+msg.Method)
		}
	}
}

func (s *CodexSession) handleNotification(method string, params json.RawMessage) {
	var p map[string]any
	_ = json.Unmarshal(params, &p)
	switch method {
	case "turn/started":
		var tid string
		if turn, ok := p["turn"].(map[string]any); ok {
			tid, _ = turn["id"].(string)
		}
		if tid == "" {
			tid, _ = p["turnId"].(string)
		}
		s.turnMu.Lock()
		s.activeTurnID = tid
		s.turnMu.Unlock()

	case "turn/completed":
		s.turnMu.Lock()
		s.activeTurnID = ""
		s.turnMu.Unlock()
		status := "completed"
		if turn, ok := p["turn"].(map[string]any); ok {
			if st, ok := turn["status"].(string); ok && st != "" {
				status = st
			}
		}
		s.events <- Event{Kind: EventTurnCompleted, Reason: status}

	case "item/agentMessage/delta":
		if delta, ok := p["delta"].(string); ok && delta != "" {
			s.events <- Event{Kind: EventMessageDelta, Chunk: delta, IsThought: false}
		}

	case "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
		if delta, ok := p["delta"].(string); ok && delta != "" {
			s.events <- Event{Kind: EventMessageDelta, Chunk: delta, IsThought: true}
		}

	case "item/started", "item/completed":
		item, _ := p["item"].(map[string]any)
		itemType, _ := item["type"].(string)
		if itemType == "" || itemType == "agentMessage" || itemType == "userMessage" || itemType == "reasoning" {
			return
		}
		status := "done"
		if method == "item/started" {
			status = "running"
		}
		callID, _ := item["id"].(string)
		label, detail := CleanToolSummary(itemType, p)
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

func (s *CodexSession) NativeSessionID() string { return s.threadID }

func (s *CodexSession) SendPrompt(ctx context.Context, prompt string, steer bool) error {
	input := []map[string]string{{"type": "text", "text": prompt}}
	if steer {
		s.turnMu.Lock()
		tid := s.activeTurnID
		s.turnMu.Unlock()
		if tid != "" {
			_, err := s.rpc.Request(ctx, "turn/steer", map[string]any{
				"threadId":       s.threadID,
				"expectedTurnId": tid,
				"input":          input,
			})
			return err
		}
	}

	payload := map[string]any{
		"threadId": s.threadID,
		"input":    input,
	}
	if s.effort != "" {
		payload["effort"] = s.effort
	}
	if s.serviceTier != "" && s.serviceTier != "default" {
		payload["serviceTierForTurn"] = s.serviceTier
	}
	respRaw, err := s.rpc.Request(ctx, "turn/start", payload)
	if err != nil {
		return err
	}
	var resp struct {
		TurnID string `json:"turnId"`
		Turn   struct {
			ID string `json:"id"`
		} `json:"turn"`
	}
	_ = json.Unmarshal(respRaw, &resp)
	tid := resp.Turn.ID
	if tid == "" {
		tid = resp.TurnID
	}
	if tid != "" {
		s.turnMu.Lock()
		s.activeTurnID = tid
		s.turnMu.Unlock()
	}
	return nil
}

func (s *CodexSession) Interrupt() error {
	s.turnMu.Lock()
	tid := s.activeTurnID
	s.turnMu.Unlock()
	_, err := s.rpc.RequestTimeout("turn/interrupt", map[string]any{
		"threadId": s.threadID,
		"turnId":   tid,
	}, 10*time.Second)
	return err
}

func (s *CodexSession) RespondApproval(requestID string, decision ApprovalDecision) error {
	s.appMu.Lock()
	pending, ok := s.approvals[requestID]
	delete(s.approvals, requestID)
	s.appMu.Unlock()
	if !ok {
		return fmt.Errorf("unknown codex approval %s", requestID)
	}

	if pending.method == "item/tool/requestUserInput" {
		answer := "Approved"
		if decision.Approved {
			if decision.OptionID != "" && decision.Comment != "" {
				answer = decision.OptionID + ": " + decision.Comment
			} else if decision.OptionID != "" {
				answer = decision.OptionID
			} else if decision.Comment != "" {
				answer = decision.Comment
			}
		} else if decision.Comment != "" {
			answer = decision.Comment
		} else {
			answer = "Declined"
		}
		answers := make(map[string]any, len(pending.questionIDs))
		for _, qid := range pending.questionIDs {
			answers[qid] = map[string]any{"answers": []string{answer}}
		}
		return s.rpc.Respond(pending.rpcID, map[string]any{"answers": answers})
	}

	dec := "decline"
	if decision.Approved {
		dec = "accept"
	}
	if pending.method == "execCommandApproval" || pending.method == "applyPatchApproval" {
		if decision.Approved {
			dec = "approved"
		} else {
			dec = "denied"
		}
	}
	return s.rpc.Respond(pending.rpcID, map[string]any{"decision": dec})
}

func (s *CodexSession) Close() error {
	_, _ = s.rpc.RequestTimeout("thread/unsubscribe", map[string]any{"threadId": s.threadID}, 4*time.Second)
	s.rpc.Terminate()
	return nil
}

func extractCodexUserInput(p map[string]any) (string, string, []string, []string) {
	rawQs, _ := p["questions"].([]any)
	var parts, opts, qids []string
	for _, item := range rawQs {
		q, ok := item.(map[string]any)
		if !ok {
			continue
		}
		qid, _ := q["id"].(string)
		if qid == "" {
			qid = "q1"
		}
		qids = append(qids, qid)
		if text, ok := q["question"].(string); ok && text != "" {
			parts = append(parts, text)
		}
		if len(opts) == 0 {
			if rawOpts, ok := q["options"].([]any); ok {
				for _, o := range rawOpts {
					if om, ok := o.(map[string]any); ok {
						if lbl, ok := om["label"].(string); ok && lbl != "" {
							opts = append(opts, lbl)
						}
					}
				}
			}
		}
	}
	if len(opts) == 0 {
		opts = []string{"确认继续", "取消"}
	}
	summary := strings.Join(parts, "\n")
	if summary == "" {
		summary = "Codex 需要你的输入以继续执行"
	}
	return "Codex 请求确认", summary, opts, qids
}
