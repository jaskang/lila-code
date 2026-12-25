package service_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jarax/lila-code/core/internal/protocol"
	"github.com/jarax/lila-code/core/internal/runtime"
	"github.com/jarax/lila-code/core/internal/server"
	"github.com/jarax/lila-code/core/internal/service"
	"github.com/jarax/lila-code/core/internal/store"
)

func newTestService(t *testing.T) (*service.CoreService, string) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	svc := service.New(service.Config{
		DataDir:   dir,
		AuthToken: "test-token",
	}, st)
	t.Cleanup(svc.Shutdown)
	return svc, dir
}

func TestSeedsPersonalLilaAndThreeDefaultMembers(t *testing.T) {
	svc, _ := newTestService(t)
	ws, err := svc.WorkspaceSnapshot()
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if len(ws.Members) != 3 {
		t.Fatalf("expected 3 members, got %d", len(ws.Members))
	}
	if ws.Members[0].Name != "Lila" || !ws.Members[0].Lead || ws.Members[0].AvatarColor != "teal" {
		t.Fatalf("unexpected lead member: %+v", ws.Members[0])
	}
	if ws.Members[1].Name != "Antigravity" || ws.Members[1].MaxAccess != protocol.AccessReadOnly || ws.Members[1].AvatarColor != "bronze" {
		t.Fatalf("unexpected second member: %+v", ws.Members[1])
	}
	if ws.Members[2].Name != "Codex" || ws.Members[2].AvatarColor != "plum" {
		t.Fatalf("unexpected third member: %+v", ws.Members[2])
	}
	if len(ws.Projects) != 1 || !ws.Projects[0].Overview || ws.Projects[0].Name != "Lila" {
		t.Fatalf("expected personal Lila room first, got %+v", ws.Projects)
	}
}

func TestMemoryRulesWorkspaceFilesSearchAndTurnPage(t *testing.T) {
	svc, _ := newTestService(t)
	proj, err := svc.AddProject(protocol.NewProjectRequest{Name: "Billing Core"})
	if err != nil {
		t.Fatalf("add project: %v", err)
	}

	if _, err := svc.WriteProjectFile(proj.ID, ".lila/memory.md", "# 项目记忆\n\n- 采用下单锁汇方案\n"); err != nil {
		t.Fatalf("write memory: %v", err)
	}
	if _, err := svc.WriteProjectFile(proj.ID, ".lila/rules.md", "# 群规\n\n- 提 PR 前必须先确认\n"); err != nil {
		t.Fatalf("write rules: %v", err)
	}

	if _, err := svc.WriteArtifact(proj.ChatID, protocol.WriteArtifactRequest{
		Name:    "multi-currency-plan.md",
		Content: "# 多币种导出\n\n推荐方案 A：下单锁汇。",
		Author:  "Antigravity",
	}); err != nil {
		t.Fatalf("write artifact: %v", err)
	}

	hits, err := svc.SearchWorkspace("下单锁汇")
	if err != nil {
		t.Fatalf("search: %v", err)
	}
	var foundMem, foundArt bool
	for _, h := range hits {
		if h.Kind == "memory" {
			foundMem = true
		}
		if h.Kind == "artifact" && h.ArtifactName == "multi-currency-plan.md" {
			foundArt = true
		}
	}
	if !foundMem || !foundArt {
		t.Fatalf("expected memory & artifact hits, got %+v", hits)
	}

	// Workspace .md file reading (relative, docs/ fallback, file:// URL, traversal blocked)
	docsDir := filepath.Join(proj.RootPath, "docs")
	_ = os.MkdirAll(docsDir, 0o755)
	archPath := filepath.Join(docsDir, "产品形态与架构设计文档v1.md")
	_ = os.WriteFile(archPath, []byte("# 架构文档\n\n原生 SwiftUI + Go。\n"), 0o644)

	f1, err := svc.ReadWorkspaceFile(proj.ID, "产品形态与架构设计文档v1.md")
	if err != nil || f1.RelPath != "docs/产品形态与架构设计文档v1.md" || !strings.Contains(f1.Content, "原生 SwiftUI") {
		t.Fatalf("read bare filename failed: %+v err=%v", f1, err)
	}
	f2, err := svc.ReadWorkspaceFile(proj.ID, "file://"+archPath+"#L1-L2")
	if err != nil || !strings.Contains(f2.Content, "原生 SwiftUI") {
		t.Fatalf("read file:// failed: %+v err=%v", f2, err)
	}
	if _, err := svc.ReadWorkspaceFile(proj.ID, "../../etc/passwd"); err == nil {
		t.Fatalf("expected path traversal rejection")
	}

	// Turn page appends memory note and writes turn_page divider
	if err := svc.TurnPage(proj.ChatID, protocol.TurnPageRequest{MemoryNote: "已定方案 A"}); err != nil {
		t.Fatalf("turn page: %v", err)
	}
	mem, _ := svc.ReadProjectFile(proj.ID, ".lila/memory.md")
	if !strings.Contains(mem.Content, "已定方案 A") {
		t.Fatalf("expected memory note appended, got %s", mem.Content)
	}
	tr, _ := svc.ListTranscript(proj.ChatID)
	if len(tr) == 0 || tr[len(tr)-1].EntryKind != "turn_page" {
		t.Fatalf("expected turn_page divider in transcript, got %+v", tr)
	}
}

func TestHTTPAuthAndQuotaParsing(t *testing.T) {
	svc, _ := newTestService(t)
	ts := httptest.NewServer(server.New(svc))
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/v1/workspace")
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	req, _ := http.NewRequest("GET", ts.URL+"/v1/workspace", nil)
	req.Header.Set("Authorization", "Bearer test-token")
	resp2, err := http.DefaultClient.Do(req)
	if err != nil || resp2.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 with token, got %v %v", resp2, err)
	}
	_ = resp2.Body.Close()

	// Verify quota parsers
	rawAgy := []byte(`{"command":{"name":"usage","data":{"groups":[{"name":"Gemini","buckets":[{"id":"g1","name":"Weekly","window":"weekly","remaining_fraction":0.78,"reset_time":"2026-12-30T00:00:00Z"}]}]}}}`)
	qAgy := runtime.ParseAgyUsageJSON(rawAgy, time.Now().UTC())
	if !qAgy.Available || len(qAgy.Groups) != 1 || qAgy.Groups[0].Buckets[0].RemainingFraction != 0.78 {
		t.Fatalf("unexpected agy quota: %+v", qAgy)
	}
	var rawCodex map[string]any
	_ = json.Unmarshal([]byte(`{"rateLimits":{"planType":"pro","primary":{"usedPercent":36,"windowDurationMins":10080,"resetsAt":1797989741}}}`), &rawCodex)
	qCodex := runtime.ParseCodexRateLimits(rawCodex, time.Now().UTC())
	if !qCodex.Available || qCodex.PlanLabel != "pro" || qCodex.Groups[0].Buckets[0].Window != "weekly" {
		t.Fatalf("unexpected codex quota: %+v", qCodex)
	}

	// Verify CleanToolSummary never dumps raw JSON
	lbl, det := runtime.CleanToolSummary("run_command", map[string]any{
		"rawInput": map[string]any{
			"CommandLine": "ls -la docs/",
			"toolSummary": "List project docs",
		},
	})
	if lbl != "List project docs" || det != "ls -la docs/" {
		t.Fatalf("unexpected tool summary: lbl=%q det=%q", lbl, det)
	}
}

func TestTurnPageDoesNotClaimOrLoseUnwrittenMemory(t *testing.T) {
	svc, _ := newTestService(t)
	p, err := svc.AddProject(protocol.NewProjectRequest{Name: "Turn"})
	if err != nil {
		t.Fatal(err)
	}
	if err = svc.TurnPage(p.ChatID, protocol.TurnPageRequest{}); err != nil {
		t.Fatal(err)
	}
	tr, _ := svc.ListTranscript(p.ChatID)
	if len(tr) != 1 || strings.Contains(tr[0].Text, "已存入") {
		t.Errorf("unexpected memory claim: %v", tr)
	}
	if err = os.MkdirAll(filepath.Join(p.RootPath, ".lila", "memory.md"), 0755); err != nil {
		t.Fatal(err)
	}
	if err = svc.TurnPage(p.ChatID, protocol.TurnPageRequest{MemoryNote: "new"}); err == nil {
		t.Error("expected save failure")
	}
	tr, _ = svc.ListTranscript(p.ChatID)
	if len(tr) != 1 {
		t.Fatal("must not rotate on save failure")
	}
}

func TestSearchMultiTokenAndCJKBigramFallback(t *testing.T) {
	svc, _ := newTestService(t)
	proj, err := svc.AddProject(protocol.NewProjectRequest{Name: "SearchProj"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.WriteProjectFile(proj.ID, ".lila/memory.md", "# 项目记忆\n\n多币种账单导出方案支持自动锁汇与 24h 幂等键。\n"); err != nil {
		t.Fatal(err)
	}
	multiHits, err := svc.SearchWorkspace("锁汇 24h")
	if err != nil || len(multiHits) == 0 {
		t.Fatalf("expected multi-token search to match memory, got=%d err=%v", len(multiHits), err)
	}
	bigramHits, err := svc.SearchWorkspace("多币种导出")
	if err != nil || len(bigramHits) == 0 {
		t.Fatalf("expected CJK bigram search '多币种导出' to match '多币种账单导出方案', got=%d err=%v", len(bigramHits), err)
	}
}
