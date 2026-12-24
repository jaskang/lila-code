package service

import (
	"path/filepath"
	"testing"

	"github.com/jarax/lila-code/core/internal/protocol"
	"github.com/jarax/lila-code/core/internal/store"
)

func workspace(t *testing.T) (*CoreService, protocol.Project) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "workspace.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := New(Config{DataDir: dir}, st)
	t.Cleanup(svc.Shutdown)
	p, err := svc.AddProject(protocol.NewProjectRequest{Name: "workspace"})
	if err != nil {
		t.Fatal(err)
	}
	return svc, p
}

func TestSearchFindsEachMatchingMessage(t *testing.T) {
	svc, p := workspace(t)
	for _, text := range []string{"交付计划", "交付计划", "无关"} {
		if _, err := svc.emit(p.ChatID, "user_message", map[string]string{"text": text}); err != nil {
			t.Fatal(err)
		}
	}
	hits, err := svc.SearchWorkspace("交付")
	if err != nil || len(hits) != 2 {
		t.Fatalf("results: %v err %v", hits, err)
	}

	entries, _ := svc.ListTranscript(p.ChatID)
	if hits[0].MessageID != entries[1].ID || hits[1].MessageID != entries[0].ID {
		t.Fatalf("wrong anchors: %v", hits)
	}
}

func TestAttachmentIsScopedToItsRoom(t *testing.T) {
	svc, p := workspace(t)
	other, err := svc.AddProject(protocol.NewProjectRequest{Name: "other"})
	if err != nil {
		t.Fatal(err)
	}
	att, err := svc.UploadAttachment(p.ChatID, protocol.UploadAttachmentRequest{Name: "brief.txt", DataBase64: "aGk="})
	if err != nil {
		t.Fatal(err)
	}
	paths, names, err := svc.attachmentPaths(p.ChatID, []string{att.ID})
	if err != nil || len(paths) != 1 || names[0] != "brief.txt" {
		t.Fatalf("attachment paths: %v %v %v", paths, names, err)
	}
	err = svc.SendChat(other.ChatID, protocol.SendChatRequest{Attachments: []string{att.ID}, Steer: true})
	if err == nil || err.Error() != "附件不可用或不属于当前项目" {
		t.Fatalf("expected attachment validation, got %v", err)
	}
}

func TestSteerCannotRedirectExplicitMention(t *testing.T) {
	svc, p := workspace(t)
	svc.relays[p.ChatID] = &activeRelay{progress: protocol.RelayProgress{MemberName: "Antigravity", WorkerID: "test"}, cancel: func() {}}
	err := svc.SendChat(p.ChatID, protocol.SendChatRequest{Text: "@Codex 请实现", Steer: true})
	if err == nil || err.Error() != "Antigravity 正在运行，不能将给 Codex 的消息作为补充发送" {
		t.Fatalf("unexpected result %v", err)
	}
}
