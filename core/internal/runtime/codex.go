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

	"github.com/jarax/lila-code/core/internal/protocol"
)

type pendingCodexApproval struct {
	rpcID         json.RawMessage
	method        string
	questionIDs   []string
	permissions   any
	denyOnly      bool
	cancelInstead bool
}

type CodexSession struct {
	rpc         *JsonRpcProcess
	threadID    string
	Effective   protocol.MemberModel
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
		"clientInfo":   map[string]any{"name": "lila-code", "title": "Lila Code", "version": protocol.Version},
		"capabilities": map[string]any{"experimentalApi": true},
	}, controlRPCTimeout); err != nil {
		rpc.Terminate()
		return nil, fmt.Errorf("codex initialize: %w", err)
	}
	_ = rpc.Notify("initialized", nil)

	sandbox, policy := "workspace-write", "on-request"
	switch spec.AccessLevel {
	case protocol.AccessReadOnly:
		sandbox, policy = "read-only", "never"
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
		method := "thread/resume"
		if spec.Fork {
			method = "thread/fork"
		}
		params["excludeTurns"] = true
		if spec.DeveloperInstructions != "" {
			params["developerInstructions"] = spec.DeveloperInstructions
		}
		respRaw, err = rpc.RequestTimeout(method, params, controlRPCTimeout)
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
		Model, ReasoningEffort, ServiceTier string
		ThreadID                            string `json:"threadId"`
		Thread                              struct {
			ID string `json:"id"`
		} `json:"thread"`
	}
	_ = json.Unmarshal(respRaw, &resp)
	tid := resp.Thread.ID
	if tid == "" {
		tid = resp.ThreadID
	}
	if tid == "" && !spec.Fork {
		tid = spec.ResumeNativeSessionID
	}
	if tid == "" {
		rpc.Terminate()
		return nil, errors.New("codex response missing thread.id")
	}

	if resp.Model != "" && spec.Model != "" && resp.Model != spec.Model {
		rpc.Terminate()
		return nil, fmt.Errorf("Codex 返回模型 %s，与所选 %s 不符", resp.Model, spec.Model)
	}
	if resp.Model == "" {
		resp.Model = spec.Model
	}
	if spec.Effort != "" {
		resp.ReasoningEffort = spec.Effort
	}
	if spec.ServiceTier != "" {
		resp.ServiceTier = spec.ServiceTier
	}
	s := &CodexSession{
		Effective:   protocol.MemberModel{Runtime: protocol.RuntimeCodex, Model: resp.Model, Effort: resp.ReasoningEffort, ServiceTier: resp.ServiceTier},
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

		s.handleRequest(msg, access)
	}
}

func (s *CodexSession) handleNotification(method string, params json.RawMessage) {
	var p map[string]any
	_ = json.Unmarshal(params, &p)
	switch method {
	case "thread/tokenUsage/updated":
		var u struct {
			TokenUsage struct {
				Last               struct{ TotalTokens int64 }
				ModelContextWindow int64
			}
		}
		if json.Unmarshal(params, &u) == nil {
			s.events <- Event{Kind: EventUsage, Used: u.TokenUsage.Last.TotalTokens, Window: u.TokenUsage.ModelContextWindow}
		}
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
		if turn, ok := p["turn"].(map[string]any); ok && status == "failed" {
			if e, ok := turn["error"].(map[string]any); ok {
				status += fmt.Sprint(": ", e["message"])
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
		detail = toolDetail(item, detail)
		if callID == "" {
			callID = label + "::" + detail
		}
		if item["status"] == "failed" || item["status"] == "declined" {
			status = "error"
		}
		var evidence string
		command, _ := item["command"].(string)
		var files []string
		if itemType == "fileChange" && status == "done" {
			changes, _ := item["changes"].([]any)
			for _, raw := range changes {
				f, _ := raw.(map[string]any)
				if path, _ := f["path"].(string); path != "" {
					files = append(files, path)
				}
			}
		}
		if itemType == "commandExecution" && method == "item/completed" {
			if code, ok := item["exitCode"].(float64); ok {
				if code != 0 {
					status = "error"
				}
				evidence = fmt.Sprintf("exit %.0f · %v", code, item["command"])
			} else {
				// An absent exit code cannot inherit an earlier successful check.
				evidence = "exit unknown · " + command
				if status == "done" {
					status = "unknown"
				}
			}
		}
		s.events <- Event{
			CommandResult: evidence,
			Command:       command,
			ChangedFiles:  files,
			Kind:          EventToolActivity,
			ToolCallID:    callID,
			ToolLabel:     label,
			ToolDetail:    detail,
			ToolStatus:    status,
		}
	}
}

func (s *CodexSession) NativeSessionID() string { return s.threadID }

func (s *CodexSession) SendPrompt(ctx context.Context, prompt Input, steer bool) error {
	input := codexInput(prompt)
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
		return errors.New("Codex 当前没有可补充的任务")
	}

	payload := map[string]any{
		"threadId": s.threadID,
		"input":    input,
	}
	if s.effort != "" {
		payload["effort"] = s.effort
	}
	if s.serviceTier != "" {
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

	switch pending.method {
	case "item/tool/requestUserInput":
		return s.rpc.Respond(pending.rpcID, questionResponse(pending.questionIDs, decision))
	case "item/permissions/requestApproval":
		permissions := pending.permissions
		if !decision.Approved || permissions == nil {
			permissions = map[string]any{}
		}
		return s.rpc.Respond(pending.rpcID, map[string]any{"permissions": permissions, "scope": "turn"})
	case "mcpServer/elicitation/request":
		action := "decline"
		if decision.Approved {
			action = "accept"
		}
		return s.rpc.Respond(pending.rpcID, map[string]any{"action": action, "content": decision.Content, "_meta": nil})
	}

	dec := "decline"
	if pending.cancelInstead {
		dec = "cancel"
	}
	if decision.Approved && !pending.denyOnly {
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
