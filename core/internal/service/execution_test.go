package service

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jarax/lila-code/core/internal/protocol"
)

// Re-exec the test binary as a deterministic local Codex/ACP peer. No account, network or live repo.
func TestExecutionPeer(t *testing.T) {
	if os.Getenv("LILA_PEER") != "1" {
		return
	}
	scanner := bufio.NewScanner(os.Stdin)
	send := func(v any) {
		if err := json.NewEncoder(os.Stdout).Encode(v); err != nil {
			os.Exit(1)
		}
	}
	notify := func(method string, params any) { send(map[string]any{"method": method, "params": params}) }
	f, err := os.OpenFile(os.Getenv("LILA_PEER_LOG"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		os.Exit(2)
	}
	for scanner.Scan() {
		var r struct {
			Method string
			ID     int
			Params map[string]any
		}
		_ = json.Unmarshal(scanner.Bytes(), &r)
		fmt.Fprintln(f, scanner.Text())
		if r.ID == 0 {
			continue
		}
		result := map[string]any{}
		switch r.Method {
		case "thread/start", "thread/resume", "thread/fork":
			id := "thread-1"
			if r.Method == "thread/fork" {
				id = "thread-2"
			}
			result = map[string]any{"threadId": id, "model": "chosen"}
		case "session/new":
			result["sessionId"] = "agy-session"
		case "session/prompt":
			notify("session/update", map[string]any{"update": map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"text": "review\nPASS"}}})
			result["stopReason"] = "end_turn"
		case "turn/start", "thread/compact/start":
			send(map[string]any{"id": r.ID, "result": map[string]any{"turnId": "turn1"}})
			notify("turn/started", map[string]string{"turnId": "turn1"})
			if strings.Contains(scanner.Text(), "WAIT_FOR_STOP") {
				continue
			}
			outcome := "PASS"
			if strings.Contains(scanner.Text(), "NO_EVIDENCE") {
				notify("item/agentMessage/delta", map[string]string{"delta": "claimed success\nPASS"})
				notify("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
				continue
			}
			if strings.Contains(scanner.Text(), "完成实现与验证") {
				outcome = "FAIL"
			}
			if !strings.Contains(scanner.Text(), "FILE_ONLY") {
				notify("item/completed", map[string]any{"item": map[string]any{"id": "test", "type": "commandExecution", "command": "go test", "exitCode": 0}})
			}
			if strings.Contains(scanner.Text(), "NO_EXIT") {
				notify("item/completed", map[string]any{"item": map[string]any{"id": "no-exit", "type": "commandExecution", "command": "go test"}})
			}
			if strings.Contains(scanner.Text(), "FAIL_LAST") {
				notify("item/completed", map[string]any{"item": map[string]any{"id": "last", "type": "commandExecution", "command": "swift test", "exitCode": 1}})
			}
			if strings.Contains(scanner.Text(), "FILE_ONLY") || strings.Contains(scanner.Text(), "EDIT_LAST") {
				notify("item/completed", map[string]any{"item": map[string]any{"id": "edit", "type": "fileChange", "changes": []any{map[string]string{"path": "x.go", "diff": "+private_content"}}}})
			}
			notify("item/agentMessage/delta", map[string]string{"delta": "answer\n" + outcome})
			notify("thread/tokenUsage/updated", map[string]any{"tokenUsage": map[string]any{"last": map[string]int{"totalTokens": 456}, "modelContextWindow": 32000}})
			notify("turn/completed", map[string]any{"turn": map[string]string{"status": "completed"}})
			continue
		}
		send(map[string]any{"id": r.ID, "result": result})
	}
	os.Exit(0)
}
func peer(t *testing.T, s *CoreService) func() string {
	t.Helper()
	dir := t.TempDir()
	bin := filepath.Join(dir, "peer")
	log := filepath.Join(dir, "log")
	t.Setenv("LILA_PEER", "1")
	t.Setenv("LILA_PEER_LOG", log)
	t.Setenv("LILA_TEST_BINARY", os.Args[0])
	if err := os.WriteFile(bin, []byte("#!/bin/sh\nexec \"$LILA_TEST_BINARY\" -test.run=^TestExecutionPeer$\n"), 0700); err != nil {
		t.Fatal(err)
	}
	s.codexBin = bin
	s.agyBin = bin
	s.agentsCache = []protocol.LocalAgentStatus{
		{Runtime: protocol.RuntimeAgy, Available: true, Models: []protocol.LocalAgentModel{{ID: "agy"}}},
		{Runtime: protocol.RuntimeCodex, Available: true, Models: []protocol.LocalAgentModel{{ID: "wrong"}, {ID: "chosen", IsDefault: true, SupportedEfforts: []string{"high"}, ServiceTiers: []string{"fast"}}}},
	}
	return func() string { data, _ := os.ReadFile(log); return string(data) }
}
func awaitTurn(t *testing.T, s *CoreService, p protocol.Project, req protocol.SendChatRequest) {
	t.Helper()
	if err := s.SendChat(p.ChatID, req); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, func() bool { return !s.isRoomRunning(p.ChatID) })
	entries, err := s.ListTranscript(p.ChatID)
	if err != nil || len(entries) == 0 {
		t.Fatal(err)
	}
	if e := entries[len(entries)-1]; e.IsError {
		t.Fatal(e.Text)
	}
}
func waitUntil(t *testing.T, ready func() bool) {
	t.Helper()
	until := time.Now().Add(12 * time.Second)
	for !ready() {
		if time.Now().After(until) {
			t.Fatal("timed out waiting for execution")
		}
		time.Sleep(5 * time.Millisecond)
	}
}
func TestNativeSessionLifecycle(t *testing.T) {
	s, p := workspace(t)
	log := peer(t, s)
	req := protocol.SendChatRequest{Text: "@Codex unique-first-message", Effort: "high", ServiceTier: "fast"}
	awaitTurn(t, s, p, req)
	req.Text = "@Codex second"
	awaitTurn(t, s, p, req)
	if strings.Count(log(), "unique-first-message") != 1 || strings.Count(log(), "thread/start") != 1 || !strings.Contains(log(), `"serviceTierForTurn":"fast"`) || !strings.Contains(log(), `"effort":"high"`) {
		t.Fatal(log())
	}
	s.closeRoomWorkers(p.ChatID)
	awaitTurn(t, s, p, req)
	if !strings.Contains(log(), "thread/resume") {
		t.Fatal(log())
	}
	req.ContextAction = "fork"
	req.TopicID = "branch"
	awaitTurn(t, s, p, req)
	if !strings.Contains(log(), "thread/fork") {
		t.Fatal(log())
	}
	all, _ := s.Threads(p.ChatID)
	if len(all) != 2 || all[0].Used != 456 || all[0].Window != 32000 {
		t.Fatalf("bad usage %+v", all)
	}
	awaitTurn(t, s, p, protocol.SendChatRequest{Runtime: "codex", MemberID: codexID(t, s), TopicID: "branch", ContextAction: "compact"})
	if !strings.Contains(log(), "thread/compact/start") {
		t.Fatal(log())
	}
	if err := s.TurnPage(p.ChatID, protocol.TurnPageRequest{}); err != nil {
		t.Fatal(err)
	}
	all, _ = s.Threads(p.ChatID)
	if len(all) != 0 {
		t.Fatal(all)
	}
	awaitTurn(t, s, p, protocol.SendChatRequest{Text: "@Codex new page"})
	if strings.Count(log(), "thread/start") != 2 {
		t.Fatal(log())
	}
}
func codexID(t *testing.T, s *CoreService) string {
	m, err := s.store.ListMembers()
	if err != nil {
		t.Fatal(err)
	}
	return pickMember(m, "", "@Codex").ID
}
func TestStrictSelectionAndCancel(t *testing.T) {
	s, p := workspace(t)
	log := peer(t, s)
	s.agentsCache[1].Available = false
	if err := s.SendChat(p.ChatID, protocol.SendChatRequest{Text: "@Codex test"}); err == nil {
		t.Fatal("silent fallback")
	}
	s.agentsCache[1].Available = true
	for _, r := range []protocol.SendChatRequest{{Text: "@Codex x", Model: "unknown"}, {Text: "@Codex x", ServiceTier: "unsupported"}, {Text: "@Codex x", Effort: "bad"}, {Text: "@Antigravity x", Runtime: "codex"}} {
		if s.SendChat(p.ChatID, r) == nil {
			t.Fatalf("bad config accepted %+v", r)
		}
	}
	if err := s.SendChat(p.ChatID, protocol.SendChatRequest{Text: "@Codex WAIT_FOR_STOP"}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, func() bool { return strings.Contains(log(), "turn/start") })
	if err := s.StopChat(p.ChatID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, func() bool { return !s.isRoomRunning(p.ChatID) })
}
func TestTeamRepairsOnceAndResearchIsReadOnly(t *testing.T) {
	s, p := workspace(t)
	log := peer(t, s)
	awaitTurn(t, s, p, protocol.SendChatRequest{Text: "implement", Workflow: "team"})
	if b, err := s.WorkspaceBriefing(); err != nil || len(b.Completed) != 1 || b.Completed[0].Status != "completed" {
		t.Fatal("repaired task should have a single completion", b, err)
	}
	if threads, _ := s.Threads(p.ChatID); len(threads) != 0 {
		t.Fatalf("team leaked a thread: %+v", threads)
	}
	if strings.Count(log(), `"method":"turn/start"`) != 2 || !strings.Contains(log(), "修复与复验") || !strings.Contains(log(), "交叉审查") {
		t.Fatal(log())
	}
	awaitTurn(t, s, p, protocol.SendChatRequest{Text: "compare", Workflow: "research"})
	if !strings.Contains(log(), `"sandbox":"read-only"`) || !strings.Contains(log(), `"modeId":"plan"`) {
		t.Fatal(log())
	}
}
func TestTeamStopsWithoutVerificationEvidence(t *testing.T) {
	s, p := workspace(t)
	log := peer(t, s)
	if err := s.SendChat(p.ChatID, protocol.SendChatRequest{Text: "NO_EVIDENCE", Workflow: "team"}); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, func() bool { return !s.isRoomRunning(p.ChatID) })
	tr, err := s.ListTranscript(p.ChatID)
	if err != nil || len(tr) == 0 || !tr[len(tr)-1].IsError || !strings.Contains(tr[len(tr)-1].Text, "停止自动修复") || strings.Count(log(), "turn/start") != 2 {
		t.Fatalf("false success or unbounded retry: %+v", tr)
	}
}

func TestContextBudgetAndTopicBoundaries(t *testing.T) {
	s, p := workspace(t)
	emit := func(topic, text string) int64 {
		env, err := s.emit(p.ChatID, "user_message", map[string]string{"topic": topic, "text": text})
		if err != nil {
			t.Fatal(err)
		}
		return env.Seq
	}
	old := emit("", "old")
	emit("other", "unrelated")
	plan := strings.Repeat("完整", 2400) + "END"
	emit("", plan)
	seq := emit("", "now")
	req := protocol.SendChatRequest{Sequence: seq, Text: "now"}
	text, err := s.turnText(p, req, bookmark{Cursor: old}, "")
	if err != nil || !strings.Contains(text, plan) || strings.Contains(text, "old") || strings.Contains(text, "unrelated") || strings.Count(text, "now") != 1 {
		t.Fatalf("bad history %v len=%d", err, len(text))
	}
	text, err = s.turnText(p, req, bookmark{Window: 4600}, "")
	if err != nil || !strings.Contains(text, "lila_message_read") || len([]rune(text)) > 500 {
		t.Fatalf("bad budget %v %d", err, len(text))
	}
}

func TestActiveWorkSurvivesTurnPageAndTracksVerifiableReceipts(t *testing.T) {
	s, p := workspace(t)
	_ = peer(t, s)

	// 1. Complete a real task with verification command (`go test`)
	awaitTurn(t, s, p, protocol.SendChatRequest{Text: "@Codex 修复订单分页排序边界条件"})
	aw, err := s.GetActiveWork(p.ChatID)
	if err != nil || aw == nil {
		t.Fatalf("expected active work, got %+v err=%v", aw, err)
	}
	if !strings.Contains(aw.OriginalRequest, "修复订单分页排序边界条件") {
		t.Fatalf("unexpected OriginalRequest: %q", aw.OriginalRequest)
	}
	foundTestReceipt := false
	for _, r := range aw.Receipts {
		if r.Kind == "test" && r.Status == protocol.ReceiptVerified {
			foundTestReceipt = true
		}
	}
	if !foundTestReceipt {
		t.Fatalf("expected verified test receipt, got %+v", aw.Receipts)
	}

	// 2. Turn page (clears native sessions/threads) and say "继续" -> ActiveWork MUST survive and be injected!
	if err := s.TurnPage(p.ChatID, protocol.TurnPageRequest{}); err != nil {
		t.Fatal(err)
	}
	s.recordActiveWorkUserMessage(p.ChatID, "继续", nil)
	prompt, err := s.turnText(p, protocol.SendChatRequest{Text: "继续"}, bookmark{}, "Codex")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(prompt, "Active Work") || !strings.Contains(prompt, "修复订单分页排序边界条件") {
		t.Fatalf("expected Active Work injected on continue after turn_page, got:\n%s", prompt)
	}

	// 3. Passive command (`git status`) must NOT satisfy verification -> appends ReceiptUnknown (?)
	if IsVerificationCommand("git status") {
		t.Fatal("git status must not be classified as a verification command")
	}
	if !IsVerificationCommand("swift test --filter LilaCodeTests") {
		t.Fatal("swift test should be classified as a verification command")
	}
	s.recordActiveWorkUserMessage(p.ChatID, "修改文档格式", nil)
	passiveReceipt := ClassifyCommandReceipt("git status", true)
	if err := s.finishWork(p.ChatID, "", taskResult{member: "Codex", output: "已更新 README.md", receipts: []protocol.DeliveryReceipt{passiveReceipt}, files: []string{"README.md"}}, nil); err != nil {
		t.Fatal(err)
	}
	aw2, err := s.GetActiveWork(p.ChatID)
	if err != nil || aw2 == nil {
		t.Fatalf("GetActiveWork failed: %v", err)
	}
	foundUnknown := false
	for _, r := range aw2.Receipts {
		if r.Kind == "verification" && r.Status == protocol.ReceiptUnknown {
			foundUnknown = true
		}
	}
	if !foundUnknown {
		t.Fatalf("expected explicit unknown verification receipt when only git status ran, got %+v", aw2.Receipts)
	}
}
func TestWorktreeIsIsolated(t *testing.T) {
	s, p := workspace(t)
	for _, args := range [][]string{{"init", "-q"}, {"-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "initial"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = p.RootPath
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s %v", out, err)
		}
	}
	child, err := s.Worktree(t.Context(), p.ChatID)
	if err != nil || child.ChatID == p.ChatID || !strings.HasPrefix(child.Branch, "lila/") {
		t.Fatalf("%+v %v", child, err)
	}
}
