package service_test

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/jarax/lila-code/core/internal/protocol"
	"github.com/jarax/lila-code/core/internal/service"
	"github.com/jarax/lila-code/core/internal/store"
)

func openFixtureService(t *testing.T) (*service.CoreService, *store.Store) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := service.New(service.Config{
		DataDir:   dir,
		AuthToken: "fixture-token",
	}, st)
	return svc, st
}

type sharedStreamFixture struct {
	Events []struct {
		Type    string         `json:"type"`
		Payload map[string]any `json:"payload"`
	} `json:"events"`
	ExpectedTranscript []struct {
		First, Seq int64
		Role       string `json:"role"`
		Author     string `json:"author"`
		Text       string `json:"text"`
		IsTool     bool   `json:"is_tool"`
		ToolCallID string `json:"tool_call_id"`
		ToolStatus string `json:"tool_status"`
		EntryKind  string `json:"entry_kind"`
	} `json:"expected_transcript"`
}

func TestSharedMessageStreamFixture(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "..", "shared", "fixtures", "message-stream.json")
	raw, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatalf("read shared fixture %s: %v", fixturePath, err)
	}
	var fx sharedStreamFixture
	if err := json.Unmarshal(raw, &fx); err != nil {
		t.Fatalf("unmarshal shared fixture: %v", err)
	}

	svc, st := openFixtureService(t)
	proj, err := svc.AddProject(protocol.NewProjectRequest{Name: "FixtureProj"})
	if err != nil {
		t.Fatalf("AddProject: %v", err)
	}
	var firstDeltaSeq int64
	for _, ev := range fx.Events {
		env, err := st.AppendEvent(proj.ChatID, ev.Type, ev.Payload)
		if err != nil {
			t.Fatalf("AppendEvent(%s): %v", ev.Type, err)
		}
		if ev.Type == "worker_message_delta" && firstDeltaSeq == 0 {
			firstDeltaSeq = env.Seq
		}
	}

	got, err := svc.ListTranscript(proj.ChatID)
	if err != nil {
		t.Fatalf("ListTranscript: %v", err)
	}
	if len(got) != len(fx.ExpectedTranscript) {
		t.Fatalf("transcript len=%d want=%d (%+v)", len(got), len(fx.ExpectedTranscript), got)
	}
	for i, want := range fx.ExpectedTranscript {
		g := got[i]
		base := firstDeltaSeq - 2
		if g.ID != fmt.Sprintf("ev-%d", base+want.First) || g.Seq != base+want.Seq {
			t.Fatalf("entry[%d] id/seq mismatch: %+v want %+v", i, g, want)
		}
		if g.Role != want.Role || g.Author != want.Author || g.IsTool != want.IsTool {
			t.Fatalf("entry[%d] mismatch: got role=%q author=%q is_tool=%v; want %+v", i, g.Role, g.Author, g.IsTool, want)
		}
		if want.Text != "" && g.Text != want.Text {
			t.Fatalf("entry[%d] text=%q want=%q", i, g.Text, want.Text)
		}
		if want.ToolCallID != "" && (g.ToolCallID != want.ToolCallID || g.ToolStatus != want.ToolStatus) {
			t.Fatalf("entry[%d] tool=(%q,%q) want=(%q,%q)", i, g.ToolCallID, g.ToolStatus, want.ToolCallID, want.ToolStatus)
		}
		if want.EntryKind != "" && g.EntryKind != want.EntryKind {
			t.Fatalf("entry[%d] entry_kind=%q want=%q", i, g.EntryKind, want.EntryKind)
		}
	}

	// Verify Go keeps the first delta's event ID when merging consecutive deltas
	wantFirstDeltaID := fmt.Sprintf("ev-%d", firstDeltaSeq)
	if got[1].ID != wantFirstDeltaID {
		t.Fatalf("expected merged delta entry to keep first delta ID %s, got %q", wantFirstDeltaID, got[1].ID)
	}
}

func TestClientMessageIDIdempotencyAndReleaseOnValidationError(t *testing.T) {
	svc, st := openFixtureService(t)
	proj, err := svc.AddProject(protocol.NewProjectRequest{Name: "IdemProj"})
	if err != nil {
		t.Fatalf("AddProject: %v", err)
	}

	// 1. Direct atomic claim + complete + duplicate retry returns existing receipt without re-claiming
	existing, claimed, err := st.ClaimClientMessage(proj.ChatID, "cid-001")
	if err != nil || !claimed || existing != nil {
		t.Fatalf("first claim failed: existing=%+v claimed=%v err=%v", existing, claimed, err)
	}
	env, err := st.AcceptMessage(proj.ChatID, "cid-001", map[string]string{"text": "原消息"})
	if err != nil {
		t.Fatal(err)
	}
	expectedID := fmt.Sprintf("ev-%d", env.Seq)
	dup, claimed2, err := st.ClaimClientMessage(proj.ChatID, "cid-001")
	if err != nil || claimed2 || dup == nil || !dup.Duplicate || dup.EventID != expectedID || dup.Seq != env.Seq {
		t.Fatal(dup, err)
	}
	// A legacy receipt without a fingerprint can be queried, but cannot prove a new intent.
	if rec, err := svc.SendChatWithReceipt(proj.ChatID, protocol.SendChatRequest{Text: "另一条消息", ClientMessageID: "cid-001"}); err == nil || rec.Accepted {
		t.Fatal(rec, err)
	}
	gotRec, err := svc.GetClientReceipt(proj.ChatID, "cid-001")
	if err != nil || !gotRec.Accepted || gotRec.EventID != expectedID {
		t.Fatal(gotRec, err)
	}
	unknownRec, err := svc.GetClientReceipt(proj.ChatID, "cid-never-sent")
	if err != nil || unknownRec.Accepted {
		t.Fatalf("expected unknown receipt Accepted=false, got %+v err=%v", unknownRec, err)
	}

	// 4. Failed validation releases pending claim so the same client_message_id can be retried after fixing
	_, err = svc.SendChatWithReceipt(proj.ChatID, protocol.SendChatRequest{
		Text:            "无效模型测试",
		ClientMessageID: "cid-fail-then-retry",
		Runtime:         protocol.RuntimeKind("nonexistent-runtime"),
	})
	if err == nil {
		t.Fatalf("expected validation error for nonexistent runtime")
	}
	afterErr, err := svc.GetClientReceipt(proj.ChatID, "cid-fail-then-retry")
	if err != nil || afterErr.Accepted {
		t.Fatalf("expected pending receipt to be released after validation failure, got %+v err=%v", afterErr, err)
	}
}

func TestWorkspaceBriefingAggregatesNeedsYouAndCompleted(t *testing.T) {
	svc, st := openFixtureService(t)
	projA, err := svc.AddProject(protocol.NewProjectRequest{Name: "Charity Stream"})
	if err != nil {
		t.Fatal(err)
	}
	projB, err := svc.AddProject(protocol.NewProjectRequest{Name: "Lila Code"})
	if err != nil {
		t.Fatal(err)
	}

	// Create a pending gate on projA attributed to Codex
	ws, err := st.CreateWorker(protocol.WorkerSession{
		RoomID:      projA.ChatID,
		MemberID:    "m-codex",
		MemberName:  "Codex",
		Runtime:     protocol.RuntimeCodex,
		Model:       "gpt-5",
		AccessLevel: protocol.AccessWorkspace,
		Status:      protocol.WorkerWaitingApproval,
	})
	if err != nil {
		t.Fatal(err)
	}
	g, err := svc.CreateGate(projA.ChatID, protocol.CreateGateRequest{
		WorkerID: ws.ID,
		Kind:     protocol.GatePermissionApproval,
		Title:    "执行数据库迁移",
		Summary:  "准备运行 db:migrate，请确认",
		Options:  []string{"允许本次", "拒绝"},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Record a completed turn on projB with real assistant prose
	_, _ = st.AppendEvent(projB.ChatID, "worker_message_delta", map[string]any{
		"worker_id": "w-b", "author": "Codex", "chunk": "## 已完成\n修复消息滚动问题，20 项测试全部通过。", "is_thought": false,
	})
	_, _ = st.AppendEvent(projB.ChatID, "task_completed", map[string]any{
		"worker_id": "w-b", "author": "Codex", "summary": "已完成",
	})

	briefing, err := svc.WorkspaceBriefing()
	if err != nil {
		t.Fatalf("WorkspaceBriefing: %v", err)
	}
	if len(briefing.NeedsYou) != 1 {
		t.Fatalf("expected 1 needs_you item, got %d", len(briefing.NeedsYou))
	}
	item := briefing.NeedsYou[0]
	if item.ProjectName != "Charity Stream" || item.MemberName != "Codex" || item.Gate.ID != g.ID {
		t.Fatalf("unexpected needs_you item: %+v", item)
	}
	if len(briefing.Completed) != 1 {
		t.Fatalf("expected 1 completed item, got %d (%+v)", len(briefing.Completed), briefing.Completed)
	}
	if briefing.Completed[0].ProjectName != "Lila Code" || briefing.Completed[0].MemberName != "Codex" {
		t.Fatalf("unexpected completed item: %+v", briefing.Completed[0])
	}
	if briefing.Completed[0].Summary != "已完成" && briefing.Completed[0].Summary == "" {
		t.Fatalf("expected non-empty completed summary")
	}

	// Resolving gate removes it from NeedsYou immediately
	if _, err := svc.ResolveGate(g.ID, protocol.ResolveGateRequest{
		ExpectedVersion: g.Version,
		Status:          protocol.GateApproved,
		DecisionOption:  "允许本次",
	}); err != nil {
		t.Fatalf("ResolveGate: %v", err)
	}
	briefing2, err := svc.WorkspaceBriefing()
	if err != nil {
		t.Fatal(err)
	}
	if len(briefing2.NeedsYou) != 0 {
		t.Fatalf("expected 0 needs_you after resolve, got %d", len(briefing2.NeedsYou))
	}
}

func TestTranscriptIncrementalIndexAndPagination(t *testing.T) {
	svc, st := openFixtureService(t)
	proj, err := svc.AddProject(protocol.NewProjectRequest{Name: "LongChat", CreateIfMissing: true})
	if err != nil {
		t.Fatalf("AddProject: %v", err)
	}

	// Seed 25 turns (50 messages: user + multi-chunk assistant)
	for i := 1; i <= 25; i++ {
		_, _ = st.AppendEvent(proj.ChatID, "user_message", map[string]any{
			"text": fmt.Sprintf("user-%02d", i),
		})
		wid := fmt.Sprintf("w-%02d", i)
		_, _ = st.AppendEvent(proj.ChatID, "worker_message_delta", map[string]any{
			"worker_id": wid, "author": "Lila", "chunk": fmt.Sprintf("reply-%02d-", i), "is_thought": false,
		})
		_, _ = st.AppendEvent(proj.ChatID, "worker_message_delta", map[string]any{
			"worker_id": wid, "author": "Lila", "chunk": "done", "is_thought": false,
		})
		_, _ = st.AppendEvent(proj.ChatID, "worker_turn_completed", map[string]any{
			"worker_id": wid, "author": "Lila", "summary": "end_turn",
		})
	}

	// Page 1: latest 10 entries
	p1, err := svc.ListTranscriptPage(proj.ChatID, 10, 0)
	if err != nil {
		t.Fatalf("page 1: %v", err)
	}
	if !p1.HasMore || p1.TotalCount != 50 || len(p1.Entries) != 10 {
		t.Fatalf("unexpected page 1: hasMore=%v total=%d len=%d", p1.HasMore, p1.TotalCount, len(p1.Entries))
	}
	if p1.Entries[9].Text != "reply-25-done" || p1.Entries[0].Text != "user-21" {
		t.Fatalf("unexpected page 1 bounds: first=%q last=%q", p1.Entries[0].Text, p1.Entries[9].Text)
	}

	// Page 2: older 10 entries using OldestSeq cursor (no duplicates, no skips)
	p2, err := svc.ListTranscriptPage(proj.ChatID, 10, p1.OldestSeq)
	if err != nil {
		t.Fatalf("page 2: %v", err)
	}
	if !p2.HasMore || len(p2.Entries) != 10 {
		t.Fatalf("unexpected page 2: hasMore=%v len=%d", p2.HasMore, len(p2.Entries))
	}
	if p2.Entries[9].Text != "reply-20-done" || p2.Entries[0].Text != "user-16" {
		t.Fatalf("unexpected page 2 bounds: first=%q last=%q", p2.Entries[0].Text, p2.Entries[9].Text)
	}

	// Incremental update: append a new live chunk after index is already warmed
	_, _ = st.AppendEvent(proj.ChatID, "worker_message_delta", map[string]any{
		"worker_id": "w-26", "author": "Codex", "chunk": "part1-", "is_thought": false,
	})
	p3, err := svc.ListTranscriptPage(proj.ChatID, 5, 0)
	if err != nil {
		t.Fatalf("page 3: %v", err)
	}
	if p3.TotalCount != 51 || p3.Entries[len(p3.Entries)-1].Text != "part1-" {
		t.Fatalf("incremental insert failed: total=%d last=%q", p3.TotalCount, p3.Entries[len(p3.Entries)-1].Text)
	}
	firstID := p3.Entries[len(p3.Entries)-1].ID

	// Append second delta for same open worker -> must update same ID in-place!
	_, _ = st.AppendEvent(proj.ChatID, "worker_message_delta", map[string]any{
		"worker_id": "w-26", "author": "Codex", "chunk": "part2", "is_thought": false,
	})
	p4, err := svc.ListTranscriptPage(proj.ChatID, 5, 0)
	if err != nil {
		t.Fatalf("page 4: %v", err)
	}
	last := p4.Entries[len(p4.Entries)-1]
	if p4.TotalCount != 51 || last.ID != firstID || last.Text != "part1-part2" {
		t.Fatalf("incremental delta merge failed: total=%d id=%q (want %q) text=%q", p4.TotalCount, last.ID, firstID, last.Text)
	}

	// ListTranscriptSince respects cursor cleanly
	recent, err := st.ListTranscriptSince(proj.ChatID, p2.OldestSeq, 50)
	if err != nil {
		t.Fatalf("ListTranscriptSince: %v", err)
	}
	if len(recent) == 0 || recent[len(recent)-1].Text != "part1-part2" {
		t.Fatalf("unexpected ListTranscriptSince result: len=%d", len(recent))
	}
}

func TestSharedSnapshotContract(t *testing.T) {
	var fixture struct {
		Cases []struct {
			Name   string
			Events []struct {
				Type    string
				Payload map[string]any
			}
			After              int `json:"snapshot_after"`
			Snapshot, Expected []protocol.TranscriptEntry
		}
	}
	raw, err := os.ReadFile("../../../shared/fixtures/snapshot-reconcile.json")
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, tc := range fixture.Cases {
		if len(tc.Events) == 0 {
			continue
		} // optimistic drafts and tombstones are client-only
		checked++
		t.Run(tc.Name, func(t *testing.T) {
			svc, st := openFixtureService(t)
			check := func(want []protocol.TranscriptEntry) {
				t.Helper()
				got, err := svc.ListTranscript("r1")
				if err != nil || len(got) != len(want) {
					t.Fatal(got, err)
				}
				for i, e := range got {
					w := want[i]
					if e.ID != w.ID || e.Seq != w.Seq || e.Text != w.Text || e.Role != w.Role {
						t.Fatalf("%+v want %+v", e, w)
					}
				}
			}
			for i := int64(1); i < tc.Snapshot[0].Seq; i++ {
				if _, err := st.AppendEvent("other", "padding", nil); err != nil {
					t.Fatal(err)
				}
			}
			for i, event := range tc.Events {
				if _, err := st.AppendEvent("r1", event.Type, event.Payload); err != nil {
					t.Fatal(err)
				}
				if i+1 == tc.After {
					check(tc.Snapshot)
				}
			}
			check(tc.Expected)
		})
	}
	if checked < 2 {
		t.Fatal("missing shared snapshots")
	}
}
