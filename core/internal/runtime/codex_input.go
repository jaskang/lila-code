package runtime

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jarax/lila-code/core/internal/protocol"
)

func codexInput(prompt Input) []map[string]string {
	blocks := []map[string]string{{"type": "text", "text": prompt.Text}}
	for _, path := range prompt.Images {
		blocks = append(blocks, map[string]string{"type": "localImage", "path": path})
	}
	for _, path := range prompt.Audio {
		blocks = append(blocks, map[string]string{"type": "localAudio", "path": path})
	}
	if prompt.Skill != "" {
		blocks = append(blocks, map[string]string{"type": "skill", "name": prompt.Skill, "path": prompt.SkillPath})
	}
	return blocks
}

func questionResponse(ids []string, d ApprovalDecision) any {
	answers := map[string]any{}
	for _, id := range ids {
		answer := d.Answers[id]
		if !d.Approved {
			answer = "Declined"
		}
		answers[id] = map[string]any{"answers": []string{answer}}
	}
	return map[string]any{"answers": answers}
}

func (s *CodexSession) handleRequest(msg IncomingMessage, access protocol.AccessLevel) {
	var p map[string]any
	_ = json.Unmarshal(msg.Params, &p)
	pending := pendingCodexApproval{rpcID: msg.ID, method: msg.Method}
	ev := Event{Kind: EventApprovalRequested, RequestID: uuid.NewString(), Title: "Codex 权限确认", Options: []string{"允许本次", "拒绝"}}
	switch msg.Method {
	case "item/tool/requestUserInput":
		ev.Title, ev.Summary, ev.Options, pending.questionIDs = extractCodexUserInput(p)
	case "mcpServer/elicitation/request":
		ev.Title = fmt.Sprintf("MCP · %v", p["serverName"])
		ev.Summary, _ = p["message"].(string)
		if p["mode"] == "url" {
			ev.Summary += fmt.Sprintf("\n%v", p["url"])
		} else if p["mode"] == "form" {
			schema, _ := json.MarshalIndent(p["requestedSchema"], "", "  ")
			ev.Summary += "\n" + string(schema)
		} else {
			_ = s.rpc.Respond(msg.ID, map[string]any{"action": "decline", "content": nil, "_meta": nil})
			return
		}
	case "item/permissions/requestApproval", "item/commandExecution/requestApproval", "item/fileChange/requestApproval", "execCommandApproval", "applyPatchApproval":
		ev.Summary, _ = p["reason"].(string)
		if msg.Method == "item/permissions/requestApproval" {
			ev.Title = "申请本轮权限（至本轮结束）"
			pending.permissions = p["permissions"]
			raw, _ := json.MarshalIndent(pending.permissions, "", "  ")
			ev.Summary += "\n" + string(raw)
		} else {
			for _, key := range []string{"command", "cwd", "grantRoot", "fileChanges", "additionalPermissions", "networkApprovalContext"} {
				if value := p[key]; value != nil {
					ev.Summary += fmt.Sprintf("\n%s  %v", key, value)
				}
			}
		}
		if choices, ok := p["availableDecisions"].([]any); ok {
			pending.denyOnly = true
			pending.cancelInstead = true
			for _, choice := range choices {
				if choice == "accept" {
					pending.denyOnly = false
				}
				if choice == "decline" {
					pending.cancelInstead = false
				}
			}
			if pending.denyOnly {
				ev.Options = []string{"拒绝"}
			}
		}
		if access == protocol.AccessReadOnly {
			s.appMu.Lock()
			s.approvals[ev.RequestID] = pending
			s.appMu.Unlock()
			_ = s.RespondApproval(ev.RequestID, ApprovalDecision{})
			return
		}
	default:
		_ = s.rpc.RespondError(msg.ID, -32601, "unsupported method "+msg.Method)
		return
	}
	ev.Summary = strings.TrimSpace(ev.Summary)
	if ev.Summary == "" {
		ev.Summary = msg.Method
	}
	// Only expose fields needed for the interactive form. Answers never go into the event log.
	ev.Metadata, _ = json.Marshal(map[string]any{"method": msg.Method, "questions": p["questions"], "mode": p["mode"]})
	s.appMu.Lock()
	s.approvals[ev.RequestID] = pending
	s.appMu.Unlock()
	s.events <- ev
}

func (s *CodexSession) Compact(ctx context.Context) error {
	_, err := s.rpc.Request(ctx, "thread/compact/start", map[string]string{"threadId": s.threadID})
	return err
}

func toolDetail(item map[string]any, fallback string) string {
	var b strings.Builder
	if cmd, ok := item["command"].(string); ok {
		b.WriteString(cmd)
	} else {
		b.WriteString(fallback)
	}
	if output, ok := item["aggregatedOutput"].(string); ok {
		b.WriteString("\n" + output)
	}
	if code := item["exitCode"]; code != nil {
		fmt.Fprintf(&b, "\nexit %v", code)
	}
	if changes, ok := item["changes"].([]any); ok {
		for _, raw := range changes {
			change, _ := raw.(map[string]any)
			fmt.Fprintf(&b, "\n%v\n%v", change["path"], change["diff"])
		}
	}
	if item["type"] == "mcpToolCall" {
		fmt.Fprintf(&b, "\n%v · %v", item["server"], item["tool"])
	}
	result := []rune(strings.TrimSpace(b.String()))
	if len(result) > 32000 {
		return string(result[:16000]) + "\n… 输出过长，已折叠中段 …\n" + string(result[len(result)-16000:])
	}
	return string(result)
}
