package service

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/jarax/lila-code/core/internal/protocol"
)

func TestPendingReceiptAndEditedRetry(t *testing.T) {
	s, p := workspace(t)
	peer(t, s)
	r := p.ChatID
	req := protocol.SendChatRequest{Text: "@Codex original", ClientMessageID: "one"}
	if _, won, e := s.store.ClaimClientMessage(r, "one"); e != nil || !won {
		t.Fatal(e)
	}
	if got, e := s.GetClientReceipt(r, "one"); e != nil || got.Accepted {
		t.Fatalf("pending reported success %+v %v", got, e)
	}
	if got, _ := s.SendChatWithReceipt(r, req); got.Accepted {
		t.Fatal("retry reported success before validation")
	}
	if e := s.store.ReconcileAfterRestart(); e != nil {
		t.Fatal(e)
	}
	awaitTurn(t, s, p, req)
	if got, e := s.SendChatWithReceipt(r, req); e != nil || !got.Accepted || !got.Duplicate || got.Seq == 0 {
		t.Fatal(got, e)
	}
	req.Text = "@Codex edited"
	if got, e := s.SendChatWithReceipt(r, req); e == nil || got.Accepted {
		t.Fatal("edited request matched old receipt")
	}
}
func TestDeleteRemovesConversationCopies(t *testing.T) {
	s, p := workspace(t)
	peer(t, s)
	awaitTurn(t, s, p, protocol.SendChatRequest{Text: "@Codex example", ClientMessageID: "delete"})
	if e := s.DeleteProject(p.ID); e != nil {
		t.Fatal(e)
	}
	tr, e := s.ListTranscript(p.ChatID)
	a, _ := s.GetActiveWork(p.ChatID)
	r, _ := s.GetClientReceipt(p.ChatID, "delete")
	if e != nil || len(tr) != 0 || a.OriginalRequest != "" || r.Accepted {
		t.Fatal("deleted project still readable", e, len(tr), a, r)
	}
}

func TestTaskResultAndTopicIsolation(t *testing.T) {
	s, p := workspace(t)
	log := peer(t, s)
	awaitTurn(t, s, p, protocol.SendChatRequest{Text: "@Codex ONLY_FOR_TOPIC_A", TopicID: "A"})
	awaitTurn(t, s, p, protocol.SendChatRequest{Text: "@Codex 继续", TopicID: "B"})
	for _, l := range strings.Split(log(), "\n") {
		if strings.Contains(l, "turn/start") && strings.Contains(l, "继续") && strings.Contains(l, "ONLY_FOR_TOPIC_A") {
			t.Error("topic A leaked into B")
		}
	}
	if err := s.SendChat(p.ChatID, protocol.SendChatRequest{Text: "NO_EVIDENCE", Workflow: "team"}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, func() bool { return !s.isRoomRunning(p.ChatID) })
	a, _ := s.GetActiveWork(p.ChatID)
	if a.Status != "failed" {
		t.Errorf("failed task status %s", a.Status)
	}
	b, _ := s.WorkspaceBriefing()
	if len(b.Completed) != 2 {
		t.Errorf("want only two successful tasks, got %d", len(b.Completed))
	}
}
func TestVerificationRequiresEvidence(t *testing.T) {
	for _, cmd := range []string{"cat tsconfig.json", "echo go test", "ls", "echo ok", "cat tests.md", "go test || true", "go test; true", "git status"} {
		if IsVerificationCommand(cmd) || ClassifyCommandReceipt(cmd, true).Kind != "command" {
			t.Errorf("false verification: %s", cmd)
		}
	}
	for _, cmd := range []string{"go test ./...", "/bin/zsh -lc 'cd core && go test ./...'", "npm run build", "swift test --filter Foo", "pytest -q"} {
		if !IsVerificationCommand(cmd) {
			t.Errorf("missing %s", cmd)
		}
	}
}

func TestRestartOnlyTargetsIdleOwner(t *testing.T) {
	s, p := workspace(t)
	log := peer(t, s)
	stopped := false
	s.cfg.IdleShutdown = func() { stopped = true }
	h, _ := s.Health()
	if s.RequestIdleShutdown("elsewhere", h.StartedAtUnix) == nil || stopped {
		t.Fatal("wrong instance")
	}
	if e := s.SendChat(p.ChatID, protocol.SendChatRequest{Text: "@Codex WAIT_FOR_STOP"}); e != nil {
		t.Fatal(e)
	}
	waitUntil(t, func() bool { return strings.Contains(log(), "turn/start") })
	if s.RequestIdleShutdown(s.cfg.DataDir, h.StartedAtUnix) == nil || stopped {
		t.Fatal("interrupted busy task")
	}
	if e := s.StopChat(p.ChatID); e != nil {
		t.Fatal(e)
	}
	waitUntil(t, func() bool { return !s.isRoomRunning(p.ChatID) })
	aw, _ := s.GetActiveWork(p.ChatID)
	if aw.Status != "stopped" {
		t.Fatal(aw)
	}
	if e := s.RequestIdleShutdown(s.cfg.DataDir, h.StartedAtUnix); e != nil || !stopped {
		t.Fatal(e)
	}
	if s.SendChat(p.ChatID, protocol.SendChatRequest{Text: "@Codex late"}) == nil {
		t.Fatal("accepted task while shutting down")
	}
}

func TestFinalEvidence(t *testing.T) {
	for _, tc := range []struct{ prompt, status string }{{"FILE_ONLY", "unverified"}, {"EDIT_LAST", "unverified"}, {"FAIL_LAST", "failed"}, {"NO_EXIT", "unverified"}} {
		t.Run(tc.prompt, func(t *testing.T) {
			s, p := workspace(t)
			peer(t, s)
			awaitTurn(t, s, p, protocol.SendChatRequest{Text: "@Codex first"})
			awaitTurn(t, s, p, protocol.SendChatRequest{Text: "@Codex 接手 " + tc.prompt})
			a, err := s.GetActiveWork(p.ChatID)
			if err != nil || a.Status != tc.status || !strings.Contains(a.OriginalRequest, "first") {
				t.Fatal(a, err)
			}
			raw, _ := json.Marshal(a)
			if (tc.prompt == "FILE_ONLY" || tc.prompt == "EDIT_LAST") && (!strings.Contains(string(raw), "x.go") || strings.Contains(string(raw), "private_content")) {
				t.Fatal(string(raw))
			}
		})
	}
}
func TestTeamFinalCommandFails(t *testing.T) {
	s, p := workspace(t)
	peer(t, s)
	if err := s.SendChat(p.ChatID, protocol.SendChatRequest{Text: "FAIL_LAST", Workflow: "team"}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, func() bool { return !s.isRoomRunning(p.ChatID) })
	a, _ := s.GetActiveWork(p.ChatID)
	b, err := s.WorkspaceBriefing()
	if err != nil || a.Status != "failed" || len(b.Completed) != 0 {
		t.Fatal(a, b, err)
	}
}

func TestTopicFilterBeforeLimitAndHandoffWithCursor(t *testing.T) {
	s, p := workspace(t)
	room := p.ChatID
	if err := s.recordActiveWorkUserMessage(room, "目标 A", nil, "A"); err != nil {
		t.Fatal(err)
	}
	if err := s.recordActiveWorkUserMessage(room, "目标 B", nil, "B"); err != nil {
		t.Fatal(err)
	}
	for i := range 245 {
		topic := "B"
		if i == 0 {
			topic = "A"
		}
		if _, err := s.store.AppendEvent(room, "user_message", map[string]string{"text": "history " + topic, "topic": topic}); err != nil {
			t.Fatal(err)
		}
	}
	seq, err := s.store.LatestSeq()
	if err != nil {
		t.Fatal(err)
	}
	req := protocol.SendChatRequest{Text: "@Codex 接手检查", TopicID: "A", Sequence: seq + 1}
	if err := s.recordActiveWorkUserMessage(room, req.Text, nil, "A"); err != nil {
		t.Fatal(err)
	}
	for _, cursor := range []int64{0, seq} {
		prompt, err := s.turnText(p, req, bookmark{Cursor: cursor}, "Codex")
		if err != nil || strings.Contains(prompt, "目标 B") || !strings.Contains(prompt, "目标 A") || strings.Contains(prompt, "history B") || strings.Contains(prompt, "history A") != (cursor == 0) {
			t.Fatal(prompt, err)
		}
	}
	if err := s.ClearActiveWork(room, "A"); err != nil {
		t.Fatal(err)
	}
	if other, err := s.GetActiveWork(room, "B"); err != nil || other.OriginalRequest != "目标 B" {
		t.Fatal(other, err)
	}
}
