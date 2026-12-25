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
	if err := st.CompleteClientReceipt(proj.ChatID, "cid-001", "ev-42", 42); err != nil {
		t.Fatalf("CompleteClientReceipt: %v", err)
	}
	dup, claimed2, err := st.ClaimClientMessage(proj.ChatID, "cid-001")
	if err != nil || claimed2 || dup == nil || !dup.Duplicate || dup.EventID != "ev-42" || dup.Seq != 42 {
		t.Fatalf("expected duplicate receipt ev-42, got dup=%+v claimed=%v err=%v", dup, claimed2, err)
	}

	// 2. SendChatWithReceipt deduplicates an already-accepted client_message_id without error or duplicate turn
	rec, err := svc.SendChatWithReceipt(proj.ChatID, protocol.SendChatRequest{
		Text:            "执行数据库迁移",
		ClientMessageID: "cid-001",
	})
	if err != nil || !rec.Accepted || !rec.Duplicate || rec.EventID != "ev-42" {
		t.Fatalf("expected idempotent duplicate acceptance, got rec=%+v err=%v", rec, err)
	}

	// 3. Querying receipt helper returns Accepted=true for accepted and Accepted=false for unknown
	gotRec, err := svc.GetClientReceipt(proj.ChatID, "cid-001")
	if err != nil || !gotRec.Accepted || gotRec.EventID != "ev-42" {
		t.Fatalf("GetClientReceipt accepted mismatch: %+v err=%v", gotRec, err)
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
