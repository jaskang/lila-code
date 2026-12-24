package runtime

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"github.com/jarax/lila-code/core/internal/protocol"
)

type bufferPipe struct{ bytes.Buffer }

func (*bufferPipe) Close() error { return nil }

func TestCodexStructuredInput(t *testing.T) {
	blocks := codexInput(Input{Text: "review", Images: []string{"/tmp/one.png"}, Audio: []string{"/tmp/voice.wav"}, Skill: "design", SkillPath: "/tmp/SKILL.md"})
	if len(blocks) != 4 || blocks[1]["type"] != "localImage" || blocks[2]["type"] != "localAudio" || blocks[3]["type"] != "skill" || blocks[0]["text"] != "review" {
		t.Fatal(blocks)
	}
}
func TestCodexQuestionsAndPermissions(t *testing.T) {
	cases := []struct {
		method, params, want string
		decision             ApprovalDecision
	}{
		{"item/tool/requestUserInput", `{"questions":[{"id":"first","question":"name"},{"id":"second","question":"test"}]}`, `{"answers":{"first":{"answers":["A"]},"second":{"answers":["B"]}}}`, ApprovalDecision{Approved: true, Answers: map[string]string{"first": "A", "second": "B"}}},
		{"item/permissions/requestApproval", `{"permissions":{"network":{"enabled":true}}}`, `{"permissions":{"network":{"enabled":true}},"scope":"turn"}`, ApprovalDecision{Approved: true}},
		{"item/permissions/requestApproval", `{"permissions":{"network":{"enabled":true}}}`, `{"permissions":{},"scope":"turn"}`, ApprovalDecision{}},
		{"item/commandExecution/requestApproval", `{"availableDecisions":["acceptForSession","cancel"]}`, `{"decision":"cancel"}`, ApprovalDecision{Approved: true}},
		{"item/fileChange/requestApproval", `{}`, `{"decision":"accept"}`, ApprovalDecision{Approved: true}},
		{"mcpServer/elicitation/request", `{"mode":"form","requestedSchema":{"type":"object"}}`, `{"_meta":null,"action":"accept","content":{"ok":true}}`, ApprovalDecision{Approved: true, Content: json.RawMessage(`{"ok":true}`)}},
	}
	for _, tc := range cases {
		events := make(chan Event, 1)
		out := &bufferPipe{}
		s := &CodexSession{rpc: &JsonRpcProcess{stdin: out}, events: events, approvals: map[string]pendingCodexApproval{}}
		s.handleRequest(IncomingMessage{Method: tc.method, Params: json.RawMessage(tc.params), ID: json.RawMessage("3")}, protocol.AccessWorkspace)
		ev := <-events
		if err := s.RespondApproval(ev.RequestID, tc.decision); err != nil {
			t.Fatal(err)
		}
		var reply rpcEnvelope
		if json.Unmarshal(out.Bytes(), &reply) != nil || string(reply.Result) != tc.want {
			t.Fatalf("%s got %s", tc.method, out.String())
		}
		if s.RespondApproval(ev.RequestID, tc.decision) == nil {
			t.Error("approval repeated")
		}
	}
}
func TestCommandAndFileEvidence(t *testing.T) {
	detail := toolDetail(map[string]any{"command": "go test", "aggregatedOutput": "PASS", "exitCode": 0}, "")
	if detail != "go test\nPASS\nexit 0" {
		t.Fatal(detail)
	}
	diff := toolDetail(map[string]any{"changes": []any{map[string]any{"path": "main.go", "diff": "+func main(){}"}}}, "")
	if !strings.Contains(diff, "main.go\n+func main(){}") {
		t.Fatal(diff)
	}
}
