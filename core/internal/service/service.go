package service

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jarax/lila-code/core/internal/protocol"
	"github.com/jarax/lila-code/core/internal/runtime"
	"github.com/jarax/lila-code/core/internal/store"
)

type Config struct {
	IdleShutdown func()
	DataDir      string
	AuthToken    string
	CoreBaseURL  string
	SelfBin      string
	AgyBin       string
	CodexBin     string
}

type pendingRuntimeApproval struct {
	workerID  string
	requestID string
}

type activeRelay struct {
	topic    string
	progress protocol.RelayProgress
	cancel   context.CancelFunc
}

type CoreService struct {
	cfg   Config
	store *store.Store

	cfgMu    sync.RWMutex
	agyBin   string
	codexBin string

	cacheMu     sync.RWMutex
	agentsCache []protocol.LocalAgentStatus
	quotaCache  *protocol.QuotaSnapshot

	subMu       sync.RWMutex
	subscribers map[chan protocol.EventEnvelope]struct{}

	workMu   sync.Mutex
	threadMu sync.Mutex
	relayMu  sync.Mutex
	relays   map[string]*activeRelay

	writeLockMu sync.Mutex
	writeLocks  map[string]*sync.Mutex

	workerMu sync.Mutex
	live     map[string]*worker
	tasks    sync.WaitGroup
	stopping bool

	approvalMu       sync.Mutex
	runtimeApprovals map[string]pendingRuntimeApproval
	gateWaiters      map[string]chan protocol.HumanGate
	startedAt        time.Time
}

func New(cfg Config, st *store.Store) *CoreService {
	_ = st.ReconcileAfterRestart()
	_, _ = st.EnsurePersonalLilaRoom(filepath.Join(cfg.DataDir, "lila-personal"))

	agy := cfg.AgyBin
	if v, _ := st.GetKV("runtime.agy_bin"); strings.TrimSpace(v) != "" {
		agy = strings.TrimSpace(v)
	}
	if agy == "" {
		agy = "agy"
	}
	codex := cfg.CodexBin
	if v, _ := st.GetKV("runtime.codex_bin"); strings.TrimSpace(v) != "" {
		codex = strings.TrimSpace(v)
	}
	if codex == "" {
		codex = "codex"
	}

	return &CoreService{
		cfg:              cfg,
		store:            st,
		agyBin:           agy,
		codexBin:         codex,
		subscribers:      make(map[chan protocol.EventEnvelope]struct{}),
		relays:           make(map[string]*activeRelay),
		writeLocks:       make(map[string]*sync.Mutex),
		live:             make(map[string]*worker),
		runtimeApprovals: make(map[string]pendingRuntimeApproval),
		gateWaiters:      make(map[string]chan protocol.HumanGate),
		startedAt:        time.Now().UTC(),
	}
}

func (s *CoreService) AuthToken() string { return s.cfg.AuthToken }

// Reserve shutdown under the same lock that admits new tasks.
func (s *CoreService) RequestIdleShutdown(dir string, started int64) error {
	s.relayMu.Lock()
	defer s.relayMu.Unlock()
	if s.cfg.IdleShutdown == nil || s.cfg.DataDir != dir || s.startedAt.Unix() != started {
		return errors.New("不是当前客户端的 Core 实例")
	}
	if s.stopping || len(s.relays) > 0 {
		return errors.New("Core 正在运行任务或已开始退出")
	}
	s.stopping = true
	s.cfg.IdleShutdown()
	return nil
}

func (s *CoreService) Shutdown() {
	s.relayMu.Lock()
	for _, r := range s.relays {
		r.cancel()
	}
	s.stopping = true
	s.relayMu.Unlock()
	s.tasks.Wait()
	s.closeRoomWorkers("")
}

func (s *CoreService) Subscribe() chan protocol.EventEnvelope {
	ch := make(chan protocol.EventEnvelope, 128)
	s.subMu.Lock()
	s.subscribers[ch] = struct{}{}
	s.subMu.Unlock()
	return ch
}

func (s *CoreService) Unsubscribe(ch chan protocol.EventEnvelope) {
	s.subMu.Lock()
	delete(s.subscribers, ch)
	s.subMu.Unlock()
	close(ch)
}

func (s *CoreService) emit(roomID, eventType string, payload any) (protocol.EventEnvelope, error) {
	env, err := s.store.AppendEvent(roomID, eventType, payload)
	if err != nil {
		return env, err
	}
	s.broadcast(env)
	return env, nil
}
func (s *CoreService) broadcast(env protocol.EventEnvelope) {
	s.subMu.RLock()
	for ch := range s.subscribers {
		select {
		case ch <- env:
		default:
		}
	}
	s.subMu.RUnlock()
}

func (s *CoreService) Health() (protocol.HealthResponse, error) {
	seq, err := s.store.LatestSeq()
	if err != nil {
		return protocol.HealthResponse{}, err
	}
	s.workerMu.Lock()
	active := len(s.live)
	s.workerMu.Unlock()
	s.relayMu.Lock()
	tasks := len(s.relays)
	s.relayMu.Unlock()
	return protocol.HealthResponse{
		Status:            "ok",
		Version:           protocol.Version,
		SingleUseApproval: true,
		ExecutionOptions:  true,
		IdempotentSend:    true,
		Briefing:          true,
		ActiveWork:        true,
		PagedTranscript:   true,
		StartedAtUnix:     s.startedAt.Unix(),
		LatestSeq:         seq,
		ActiveWorkers:     active,
		ActiveTasks:       tasks,
	}, nil
}

func (s *CoreService) ListEventsAfter(afterSeq int64, roomID string, limit int) ([]protocol.EventEnvelope, error) {
	return s.store.ListEventsAfter(afterSeq, roomID, limit)
}

// --- Workspace & Projects ---

func (s *CoreService) WorkspaceSnapshot() (protocol.WorkspaceSnapshot, error) {
	projects, err := s.store.ListProjects()
	if err != nil {
		return protocol.WorkspaceSnapshot{}, err
	}
	for i := range projects {
		if projects[i].Overview {
			continue
		}
		projects[i].IsGitRepo = runtime.IsGitRepo(projects[i].RootPath)
		if projects[i].IsGitRepo {
			projects[i].Branch = runtime.CurrentBranch(projects[i].RootPath)
		}
	}
	members, err := s.store.ListMembers()
	if err != nil {
		return protocol.WorkspaceSnapshot{}, err
	}
	activity, err := s.store.RoomActivity()
	if err != nil {
		return protocol.WorkspaceSnapshot{}, err
	}
	pendingGates, err := s.store.ListGates("", true)
	if err != nil {
		return protocol.WorkspaceSnapshot{}, err
	}

	s.relayMu.Lock()
	relays := make(map[string]protocol.RelayProgress, len(s.relays))
	for rid, r := range s.relays {
		relays[rid] = r.progress
	}
	s.relayMu.Unlock()

	return protocol.WorkspaceSnapshot{
		Projects:     projects,
		Members:      members,
		Activity:     activity,
		Relays:       relays,
		PendingGates: pendingGates,
	}, nil
}

func (s *CoreService) WorkspaceBriefing() (protocol.WorkspaceBriefing, error) {
	projects, err := s.store.ListProjects()
	if err != nil {
		return protocol.WorkspaceBriefing{}, err
	}
	projByRoom := make(map[string]protocol.Project, len(projects))
	for _, p := range projects {
		projByRoom[p.ChatID] = p
	}

	pendingGates, err := s.store.ListGates("", true)
	if err != nil {
		return protocol.WorkspaceBriefing{}, err
	}
	workerIDs := make([]string, 0, len(pendingGates))
	for _, g := range pendingGates {
		if g.WorkerID != "" {
			workerIDs = append(workerIDs, g.WorkerID)
		}
	}
	memberByWorker := s.store.WorkerMemberNames(workerIDs)

	needsYou := make([]protocol.BriefingAttentionItem, 0, len(pendingGates))
	for _, g := range pendingGates {
		proj := projByRoom[g.RoomID]
		needsYou = append(needsYou, protocol.BriefingAttentionItem{
			Gate:        g,
			ProjectID:   proj.ID,
			ProjectName: proj.Name,
			MemberName:  memberByWorker[g.WorkerID],
		})
	}

	s.relayMu.Lock()
	working := make([]protocol.BriefingWorkingItem, 0, len(s.relays))
	for rid, r := range s.relays {
		proj, ok := projByRoom[rid]
		if !ok || proj.Overview {
			continue
		}
		working = append(working, protocol.BriefingWorkingItem{
			ProjectID:   proj.ID,
			ProjectName: proj.Name,
			RoomID:      rid,
			Progress:    r.progress,
		})
	}
	s.relayMu.Unlock()
	sort.Slice(working, func(i, j int) bool {
		return working[i].ProjectName < working[j].ProjectName
	})

	completed, err := s.store.ListRecentCompletions(6)
	if err != nil {
		return protocol.WorkspaceBriefing{}, err
	}

	return protocol.WorkspaceBriefing{
		NeedsYou:  needsYou,
		Working:   working,
		Completed: completed,
		UpdatedAt: time.Now().UTC(),
	}, nil
}

func (s *CoreService) AddProject(req protocol.NewProjectRequest) (protocol.Project, error) {
	managed := strings.TrimSpace(req.RootPath) == ""
	var root string
	if !managed {
		p := strings.TrimSpace(req.RootPath)
		if req.CreateIfMissing {
			if err := os.MkdirAll(p, 0o755); err != nil {
				return protocol.Project{}, err
			}
		}
		abs, err := filepath.EvalSymlinks(p)
		if err != nil {
			abs, err = filepath.Abs(p)
		}
		if err != nil {
			return protocol.Project{}, errors.New("目录不存在或无法访问")
		}
		info, err := os.Stat(abs)
		if err != nil || !info.IsDir() {
			return protocol.Project{}, errors.New("请选择有效的文件夹")
		}
		root = abs
	} else {
		cleanName := strings.TrimSpace(req.Name)
		if cleanName == "" {
			return protocol.Project{}, errors.New("请填写项目名称")
		}
		safe := strings.Map(func(r rune) rune {
			if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
				return r
			}
			return '-'
		}, cleanName)
		safe = strings.Trim(safe, "-")
		if safe == "" {
			safe = "project"
		}
		dir := filepath.Join(s.cfg.DataDir, "projects", fmt.Sprintf("%s-%s", safe, uuid.NewString()[:8]))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return protocol.Project{}, err
		}
		root = dir
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = filepath.Base(root)
	}
	if name == "" {
		return protocol.Project{}, errors.New("请填写项目名称")
	}

	proj, err := s.store.InsertProject(name, root, managed)
	if err != nil {
		return protocol.Project{}, err
	}
	proj.IsGitRepo = runtime.IsGitRepo(root)
	if proj.IsGitRepo {
		proj.Branch = runtime.CurrentBranch(root)
	}
	_, _ = s.emit("", "workspace_changed", map[string]any{"project_id": proj.ID})
	return proj, nil
}

func (s *CoreService) RenameProject(projectID, name string) (*protocol.Project, error) {
	proj, err := s.store.RenameProject(projectID, name)
	if err != nil {
		return nil, err
	}
	_, _ = s.emit("", "workspace_changed", map[string]any{"project_id": proj.ID})
	return proj, nil
}

func (s *CoreService) DeleteProject(projectID string) error {
	proj, err := s.store.GetProject(projectID)
	if err != nil || proj == nil {
		return errors.New("项目不存在")
	}
	if s.isRoomRunning(proj.ChatID) {
		return errors.New("项目群聊正在运行中，请先停止后再移除")
	}
	s.closeRoomWorkers(proj.ChatID)
	if err := s.store.DeleteProject(projectID); err != nil {
		return err
	}
	_, _ = s.emit("", "workspace_changed", map[string]any{"project_id": projectID})
	return nil
}

// --- Project Memory / Rules / Workspace Files / Settings ---

func (s *CoreService) ReadProjectFile(projectID, relPath string) (protocol.ProjectFileResponse, error) {
	proj, err := s.store.GetProject(projectID)
	if err != nil || proj == nil {
		return protocol.ProjectFileResponse{}, errors.New("项目不存在")
	}
	abs := filepath.Join(proj.RootPath, relPath)
	info, statErr := os.Stat(abs)
	if statErr != nil && !os.IsNotExist(statErr) {
		return protocol.ProjectFileResponse{}, statErr
	}
	exists := statErr == nil
	content := ""
	var updatedAt *time.Time
	if exists {
		b, err := os.ReadFile(abs)
		if err != nil {
			return protocol.ProjectFileResponse{}, err
		}
		content = string(b)
		t := info.ModTime().UTC()
		updatedAt = &t
	}
	return protocol.ProjectFileResponse{
		ProjectID: proj.ID,
		RelPath:   relPath,
		AbsPath:   abs,
		Exists:    exists,
		Content:   content,
		UpdatedAt: updatedAt,
	}, nil
}

func (s *CoreService) WriteProjectFile(projectID, relPath, content string) (protocol.ProjectFileResponse, error) {
	proj, err := s.store.GetProject(projectID)
	if err != nil || proj == nil {
		return protocol.ProjectFileResponse{}, errors.New("项目不存在")
	}
	abs := filepath.Join(proj.RootPath, relPath)
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return protocol.ProjectFileResponse{}, err
	}
	if err := os.WriteFile(abs, []byte(content), 0o644); err != nil {
		return protocol.ProjectFileResponse{}, err
	}
	now := time.Now().UTC()
	return protocol.ProjectFileResponse{
		ProjectID: proj.ID,
		RelPath:   relPath,
		AbsPath:   abs,
		Exists:    true,
		Content:   content,
		UpdatedAt: &now,
	}, nil
}

// ReadWorkspaceFile safely reads any UTF-8 text/.md file inside project.RootPath.
func (s *CoreService) ReadWorkspaceFile(projectID, rawPath string) (protocol.ProjectFileResponse, error) {
	proj, err := s.store.GetProject(projectID)
	if err != nil || proj == nil {
		return protocol.ProjectFileResponse{}, errors.New("项目不存在")
	}
	root, err := filepath.EvalSymlinks(proj.RootPath)
	if err != nil {
		root, err = filepath.Abs(proj.RootPath)
	}
	if err != nil {
		return protocol.ProjectFileResponse{}, errors.New("项目目录不可访问")
	}

	cleaned := strings.TrimSpace(rawPath)
	cleaned = strings.TrimPrefix(cleaned, "file://")
	if before, _, ok := strings.Cut(cleaned, "#"); ok {
		cleaned = before
	}
	if before, _, ok := strings.Cut(cleaned, "?"); ok {
		cleaned = before
	}
	if unesc, err := url.PathUnescape(cleaned); err == nil {
		cleaned = unesc
	}
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return protocol.ProjectFileResponse{}, errors.New("文件路径为空")
	}

	var candidate string
	if filepath.IsAbs(cleaned) {
		candidate = cleaned
	} else {
		candidate = filepath.Join(root, cleaned)
	}

	if info, err := os.Stat(candidate); err != nil || info.IsDir() {
		inDocs := filepath.Join(root, "docs", cleaned)
		if info2, err2 := os.Stat(inDocs); err2 == nil && !info2.IsDir() {
			candidate = inDocs
		} else {
			hits := runtime.ListWorkspaceFiles(root, cleaned, 30)
			for _, h := range hits {
				if h.Path == cleaned || h.Name == cleaned {
					candidate = filepath.Join(root, h.Path)
					break
				}
			}
			if (candidate == cleaned || candidate == filepath.Join(root, cleaned)) && len(hits) > 0 {
				candidate = filepath.Join(root, hits[0].Path)
			}
		}
	}

	canonical, err := filepath.EvalSymlinks(candidate)
	if err != nil {
		return protocol.ProjectFileResponse{}, fmt.Errorf("未找到文件：%s", cleaned)
	}
	rel, err := filepath.Rel(root, canonical)
	if err != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		return protocol.ProjectFileResponse{}, errors.New("仅允许读取当前项目目录内的文件")
	}
	info, err := os.Stat(canonical)
	if err != nil || info.IsDir() {
		return protocol.ProjectFileResponse{}, errors.New("目标不是可读文件")
	}
	if info.Size() > 1024*1024 {
		return protocol.ProjectFileResponse{}, errors.New("文件超过 1 MB，请在外部 IDE 中打开")
	}
	bytes, err := os.ReadFile(canonical)
	if err != nil {
		return protocol.ProjectFileResponse{}, err
	}
	t := info.ModTime().UTC()
	return protocol.ProjectFileResponse{
		ProjectID: proj.ID,
		RelPath:   filepath.ToSlash(rel),
		AbsPath:   canonical,
		Exists:    true,
		Content:   string(bytes),
		UpdatedAt: &t,
	}, nil
}

func (s *CoreService) GetProjectSettings(projectID string) (protocol.ProjectSettingsResponse, error) {
	proj, err := s.store.GetProject(projectID)
	if err != nil || proj == nil {
		return protocol.ProjectSettingsResponse{}, errors.New("项目不存在")
	}
	return protocol.ProjectSettingsResponse{
		ProjectID:    proj.ID,
		Name:         proj.Name,
		RootPath:     proj.RootPath,
		AsanaProject: proj.AsanaProject,
		PreferredIDE: proj.PreferredIDE,
	}, nil
}

func (s *CoreService) UpdateProjectSettings(projectID string, req protocol.UpdateProjectSettingsRequest) (protocol.ProjectSettingsResponse, error) {
	if req.Name != nil && strings.TrimSpace(*req.Name) != "" {
		if _, err := s.store.RenameProject(projectID, *req.Name); err != nil {
			return protocol.ProjectSettingsResponse{}, err
		}
	}
	if req.AsanaProject != nil {
		_ = s.store.SetKV(fmt.Sprintf("project.%s.asana_project", projectID), strings.TrimSpace(*req.AsanaProject))
	}
	if req.PreferredIDE != nil {
		_ = s.store.SetKV(fmt.Sprintf("project.%s.preferred_ide", projectID), strings.TrimSpace(*req.PreferredIDE))
	}
	_, _ = s.emit("", "workspace_changed", map[string]any{"project_id": projectID})
	return s.GetProjectSettings(projectID)
}

func (s *CoreService) GetAppSettings() protocol.AppSettingsResponse {
	s.cfgMu.RLock()
	agy, codex := s.agyBin, s.codexBin
	s.cfgMu.RUnlock()

	ide, _ := s.store.GetKV("app.preferred_ide")
	if ide == "" {
		ide = "auto"
	}
	defModel, _ := s.store.GetKV("app.default_model")
	defRuntime, _ := s.store.GetKV("app.default_runtime")
	asanaEn, _ := s.store.GetKV("integrations.asana.enabled")
	asanaWs, _ := s.store.GetKV("integrations.asana.workspace")
	ghEn, _ := s.store.GetKV("integrations.github.enabled")

	return protocol.AppSettingsResponse{
		AgyBin:         agy,
		CodexBin:       codex,
		DataDir:        s.cfg.DataDir,
		PreferredIDE:   ide,
		DefaultModel:   defModel,
		DefaultRuntime: defRuntime,
		AsanaEnabled:   asanaEn == "1" || asanaEn == "true",
		AsanaWorkspace: asanaWs,
		GitHubEnabled:  ghEn == "1" || ghEn == "true",
	}
}

func (s *CoreService) UpdateAppSettings(req protocol.UpdateAppSettingsRequest) (protocol.AppSettingsResponse, error) {
	pathsChanged := false
	s.cfgMu.Lock()
	if req.AgyBin != nil && strings.TrimSpace(*req.AgyBin) != "" {
		s.agyBin = strings.TrimSpace(*req.AgyBin)
		_ = s.store.SetKV("runtime.agy_bin", s.agyBin)
		pathsChanged = true
	}
	if req.CodexBin != nil && strings.TrimSpace(*req.CodexBin) != "" {
		s.codexBin = strings.TrimSpace(*req.CodexBin)
		_ = s.store.SetKV("runtime.codex_bin", s.codexBin)
		pathsChanged = true
	}
	s.cfgMu.Unlock()

	if pathsChanged {
		s.cacheMu.Lock()
		s.agentsCache = nil
		s.quotaCache = nil
		s.cacheMu.Unlock()
	}
	if req.PreferredIDE != nil {
		_ = s.store.SetKV("app.preferred_ide", strings.TrimSpace(*req.PreferredIDE))
	}
	if req.DefaultModel != nil {
		_ = s.store.SetKV("app.default_model", strings.TrimSpace(*req.DefaultModel))
	}
	if req.DefaultRuntime != nil {
		_ = s.store.SetKV("app.default_runtime", strings.TrimSpace(*req.DefaultRuntime))
	}
	if req.AsanaEnabled != nil {
		v := "0"
		if *req.AsanaEnabled {
			v = "1"
		}
		_ = s.store.SetKV("integrations.asana.enabled", v)
	}
	if req.AsanaWorkspace != nil {
		_ = s.store.SetKV("integrations.asana.workspace", strings.TrimSpace(*req.AsanaWorkspace))
	}
	if req.GitHubEnabled != nil {
		v := "0"
		if *req.GitHubEnabled {
			v = "1"
		}
		_ = s.store.SetKV("integrations.github.enabled", v)
	}
	return s.GetAppSettings(), nil
}

// --- Local Agents & Quota ---

func (s *CoreService) GetLocalAgents(force bool) []protocol.LocalAgentStatus {
	if !force {
		s.cacheMu.RLock()
		cached := s.agentsCache
		s.cacheMu.RUnlock()
		if cached != nil {
			return cached
		}
	}
	s.cfgMu.RLock()
	agy, codex := s.agyBin, s.codexBin
	s.cfgMu.RUnlock()

	list := runtime.ProbeLocalAgents(agy, codex)
	s.cacheMu.Lock()
	s.agentsCache = list
	s.cacheMu.Unlock()
	return list
}

func (s *CoreService) GetQuota(force bool) protocol.QuotaSnapshot {
	if !force {
		s.cacheMu.RLock()
		cached := s.quotaCache
		s.cacheMu.RUnlock()
		if cached != nil {
			return *cached
		}
	}
	s.cfgMu.RLock()
	agy, codex := s.agyBin, s.codexBin
	s.cfgMu.RUnlock()

	snap := runtime.CollectQuota(agy, codex)
	s.cacheMu.Lock()
	s.quotaCache = &snap
	s.cacheMu.Unlock()
	_, _ = s.emit("", "quota_updated", map[string]any{"snapshot": snap})
	return snap
}

// --- Transcript, Files, Artifacts, Gates, Attachments ---

func (s *CoreService) ListTranscript(roomID string) ([]protocol.TranscriptEntry, error) {
	return s.store.ListTranscript(roomID)
}

func (s *CoreService) ListTranscriptPage(roomID string, limit int, beforeSeq int64) (protocol.TranscriptPage, error) {
	return s.store.ListTranscriptPage(roomID, limit, beforeSeq)
}

func (s *CoreService) ListRoomFiles(roomID, query string) ([]protocol.RepoFileEntry, error) {
	proj, err := s.store.GetProjectByRoom(roomID)
	if err != nil || proj == nil {
		return nil, errors.New("群聊不存在")
	}
	return runtime.ListWorkspaceFiles(proj.RootPath, query, 60), nil
}

func (s *CoreService) ListArtifacts(roomID string) ([]protocol.ArtifactSummary, error) {
	return s.store.ListArtifacts(roomID)
}

func (s *CoreService) ReadArtifact(roomID, name string, version int64) (*protocol.ArtifactVersion, error) {
	return s.store.ReadArtifact(roomID, name, version)
}

func (s *CoreService) ListArtifactVersions(roomID, name string) ([]protocol.ArtifactVersionSummary, error) {
	return s.store.ListArtifactVersions(roomID, name)
}

func (s *CoreService) WriteArtifact(roomID string, req protocol.WriteArtifactRequest) (protocol.ArtifactVersion, error) {
	author := strings.TrimSpace(req.Author)
	if author == "" {
		author = "Antigravity"
	}
	ver, err := s.store.WriteArtifact(roomID, req.Name, req.Content, author, req.ChangeSummary)
	if err != nil {
		return ver, err
	}
	_, _ = s.emit(roomID, "artifact_updated", map[string]any{
		"room_id":        roomID,
		"artifact_id":    ver.ArtifactID,
		"name":           ver.Name,
		"version":        ver.Version,
		"author":         ver.Author,
		"change_summary": ver.ChangeSummary,
	})
	return ver, nil
}

func (s *CoreService) ListGates(roomID string, pendingOnly bool) ([]protocol.HumanGate, error) {
	return s.store.ListGates(roomID, pendingOnly)
}

func (s *CoreService) CreateGate(roomID string, req protocol.CreateGateRequest) (protocol.HumanGate, error) {
	g, err := s.store.CreateGate(protocol.HumanGate{
		RoomID:       roomID,
		WorkerID:     req.WorkerID,
		Kind:         req.Kind,
		Title:        req.Title,
		Summary:      req.Summary,
		ArtifactRefs: req.ArtifactRefs,
		Options:      req.Options,
		Metadata:     req.Metadata,
	})
	if err != nil {
		return g, err
	}
	_, _ = s.emit(roomID, "gate_created", map[string]any{
		"room_id":   roomID,
		"gate_id":   g.ID,
		"worker_id": g.WorkerID,
		"title":     g.Title,
	})
	if err := s.updateGateWork(roomID); err != nil {
		return g, err
	}
	return g, nil
}

func (s *CoreService) ResolveGate(gateID string, req protocol.ResolveGateRequest) (protocol.HumanGate, error) {
	if req.Status != protocol.GateApproved && req.Status != protocol.GateRejected && req.Status != protocol.GateRevisionRequested && req.Status != protocol.GateCancelled {
		return protocol.HumanGate{}, errors.New("无效的确认状态")
	}
	if req.Status == protocol.GateApproved {
		gates, err := s.store.ListGates("", true)
		if err != nil {
			return protocol.HumanGate{}, err
		}
		for _, g := range gates {
			if g.ID == gateID {
				if g.Kind == protocol.GatePermissionApproval && len(g.Options) == 1 && g.Options[0] == "拒绝" {
					return g, errors.New("该请求只能拒绝")
				}
				var meta struct {
					Questions []struct{ ID string }
					Mode      string
				}
				_ = json.Unmarshal(g.Metadata, &meta)
				for _, q := range meta.Questions {
					if strings.TrimSpace(req.Answers[q.ID]) == "" {
						return g, errors.New("请回答全部问题")
					}
				}
				if meta.Mode == "form" {
					var obj map[string]any
					if json.Unmarshal(req.Content, &obj) != nil || obj == nil {
						return g, errors.New("请提交 JSON 对象")
					}
				}
			}
		}
	}
	resolved, err := s.store.ResolveGate(gateID, req)
	if err != nil {
		return resolved, err
	}

	s.approvalMu.Lock()
	pa, hasRuntime := s.runtimeApprovals[gateID]
	delete(s.runtimeApprovals, gateID)
	waiter, hasWaiter := s.gateWaiters[gateID]
	delete(s.gateWaiters, gateID)
	s.approvalMu.Unlock()

	if hasRuntime {
		s.workerMu.Lock()
		w := s.live[pa.workerID]
		s.workerMu.Unlock()
		if w == nil {
			err = errors.New("引擎已断开，确认未送达")
		} else {
			err = w.session.RespondApproval(pa.requestID, runtime.ApprovalDecision{Answers: req.Answers, Content: req.Content,
				Approved: resolved.Status == protocol.GateApproved,
				OptionID: resolved.DecisionOption,
				Comment:  resolved.DecisionComment,
			})
		}
	}
	if hasWaiter {
		select {
		case waiter <- resolved:
		default:
		}
		close(waiter)
	}

	_, _ = s.emit(resolved.RoomID, "gate_resolved", map[string]any{
		"room_id":         resolved.RoomID,
		"gate_id":         resolved.ID,
		"status":          resolved.Status,
		"decision_option": resolved.DecisionOption,
	})
	err = errors.Join(err, s.updateGateWork(resolved.RoomID))
	return resolved, err
}

func (s *CoreService) UploadAttachment(roomID string, req protocol.UploadAttachmentRequest) (protocol.AttachmentRef, error) {
	if project, err := s.store.GetProjectByRoom(roomID); err != nil || project == nil {
		return protocol.AttachmentRef{}, errors.New("群聊不存在")
	}
	rawB64 := req.DataBase64
	if _, after, ok := strings.Cut(rawB64, ","); ok {
		rawB64 = after
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimSpace(rawB64))
	if err != nil || len(data) == 0 || len(data) > 15*1024*1024 {
		return protocol.AttachmentRef{}, errors.New("附件无效或超过 15 MB 限制")
	}
	id := uuid.NewString()
	cleanName := filepath.Base(strings.TrimSpace(req.Name))
	if cleanName == "" || cleanName == "." || cleanName == ".." {
		cleanName = "attachment.bin"
	}
	mime := strings.TrimSpace(req.Mime)
	if mime == "" {
		mime = "application/octet-stream"
	}
	rel := filepath.Join("attachments", roomID, id+"-"+cleanName)
	abs := filepath.Join(s.cfg.DataDir, rel)
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		return protocol.AttachmentRef{}, err
	}
	if err := os.WriteFile(abs, data, 0o644); err != nil {
		return protocol.AttachmentRef{}, err
	}
	att := protocol.AttachmentRef{
		ID:      id,
		RoomID:  roomID,
		Name:    cleanName,
		Mime:    mime,
		Size:    int64(len(data)),
		IsImage: strings.HasPrefix(mime, "image/"),
	}
	if err := s.store.InsertAttachment(att, rel); err != nil {
		return protocol.AttachmentRef{}, err
	}
	return att, nil
}

func (s *CoreService) ReadAttachment(id string) (*protocol.AttachmentRef, []byte, error) {
	att, rel, err := s.store.GetAttachment(id)
	if err != nil || att == nil {
		return nil, nil, err
	}
	b, err := os.ReadFile(filepath.Join(s.cfg.DataDir, rel))
	if err != nil {
		return nil, nil, err
	}
	return att, b, nil
}

// --- Turn Page (翻篇) ---

func (s *CoreService) TurnPage(roomID string, req protocol.TurnPageRequest) error {
	proj, err := s.store.GetProjectByRoom(roomID)
	if err != nil || proj == nil {
		return errors.New("群聊不存在")
	}
	if s.isRoomRunning(roomID) {
		return errors.New("当前有成员正在运行，请等待完成或停止后再翻篇")
	}
	note := strings.TrimSpace(req.MemoryNote)
	if note != "" {
		mem, err := s.ReadProjectFile(proj.ID, ".lila/memory.md")
		if err != nil {
			return err
		}
		date := time.Now().UTC().Format("2006-01-02")
		var next string
		if strings.TrimSpace(mem.Content) == "" {
			next = fmt.Sprintf("# 项目记忆\n\n- [%s] %s\n", date, note)
		} else {
			next = strings.TrimRight(mem.Content, "\n") + fmt.Sprintf("\n- [%s] %s\n", date, note)
		}
		if _, err := s.WriteProjectFile(proj.ID, ".lila/memory.md", next); err != nil {
			return err
		}
	}
	s.closeRoomWorkers(roomID)
	if err := s.store.SetKV("threads."+roomID, "{}"); err != nil {
		return err
	}
	if err := s.store.ClearRoomWorkerSessions(roomID); err != nil {
		return err
	}
	_, err = s.emit(roomID, "turn_page", map[string]any{"room_id": roomID, "summary": note})
	return err
}

// --- Unified Search ---

func (s *CoreService) SearchWorkspace(query string) ([]protocol.WorkspaceSearchHit, error) {
	q := strings.ToLower(strings.TrimSpace(query))
	out := make([]protocol.WorkspaceSearchHit, 0)
	if q == "" {
		return out, nil
	}
	projects, err := s.store.ListProjects()
	if err != nil {
		return nil, err
	}
	for _, proj := range projects {
		if mem, err := s.ReadProjectFile(proj.ID, ".lila/memory.md"); err == nil {
			if snip, ok := makeSnippet(mem.Content, q); ok {
				out = append(out, protocol.WorkspaceSearchHit{
					Kind: "memory", RoomID: proj.ChatID, ProjectID: proj.ID,
					ProjectName: proj.Name, Title: "项目记忆 (.lila/memory.md)", Snippet: snip,
				})
			}
		}
		if rules, err := s.ReadProjectFile(proj.ID, ".lila/rules.md"); err == nil {
			if snip, ok := makeSnippet(rules.Content, q); ok {
				out = append(out, protocol.WorkspaceSearchHit{
					Kind: "rules", RoomID: proj.ChatID, ProjectID: proj.ID,
					ProjectName: proj.Name, Title: "群规 (.lila/rules.md)", Snippet: snip,
				})
			}
		}
		if arts, err := s.store.ListArtifacts(proj.ChatID); err == nil {
			for _, a := range arts {
				nameHit := strings.Contains(strings.ToLower(a.Name), q)
				snip := ""
				if v, _ := s.store.ReadArtifact(proj.ChatID, a.Name, 0); v != nil {
					if sn, ok := makeSnippet(v.Content, q); ok {
						snip = sn
					}
				}
				if nameHit || snip != "" {
					if snip == "" {
						snip = a.Name
					}
					out = append(out, protocol.WorkspaceSearchHit{
						Kind: "artifact", RoomID: proj.ChatID, ProjectID: proj.ID,
						ProjectName: proj.Name, Title: fmt.Sprintf("%s v%d", a.Name, a.LatestVersion),
						Snippet: snip, ArtifactName: a.Name,
					})
				}
			}
		}
		if msgs, err := s.store.ListTranscript(proj.ChatID); err == nil {
			for i := len(msgs) - 1; i >= 0; i-- {
				m := msgs[i]
				if m.IsTool || m.IsThought || m.IsError || m.EntryKind == "turn_page" {
					continue
				}
				if snip, ok := makeSnippet(m.Text, q); ok {
					out = append(out, protocol.WorkspaceSearchHit{
						Kind: "message", RoomID: proj.ChatID, ProjectID: proj.ID,
						ProjectName: proj.Name, Title: m.Author, Snippet: snip, MessageID: m.ID,
					})
					if len(out) >= 36 {
						break
					}
				}
			}
		}
		if len(out) >= 36 {
			return out[:36], nil
		}
	}
	return out, nil
}

// --- Chat Orchestration ---

func (s *CoreService) projectWriteLock(projectID string) *sync.Mutex {
	s.writeLockMu.Lock()
	defer s.writeLockMu.Unlock()
	mu, ok := s.writeLocks[projectID]
	if !ok {
		mu = &sync.Mutex{}
		s.writeLocks[projectID] = mu
	}
	return mu
}

func (s *CoreService) isRoomRunning(roomID string) bool {
	s.relayMu.Lock()
	_, ok := s.relays[roomID]
	s.relayMu.Unlock()
	return ok
}

func (s *CoreService) closeRoomWorkers(roomID string) {
	s.workerMu.Lock()
	var toClose []*worker
	for id, w := range s.live {
		if roomID == "" || w.room == roomID {
			delete(s.live, id)
			toClose = append(toClose, w)
		}
	}
	s.workerMu.Unlock()
	for _, w := range toClose {
		s.retire(w)
	}
}

func (s *CoreService) pumpWorkerEvents(roomID, workerID, author string, ch <-chan runtime.Event, w *worker) {
	defer close(w.exited)
	for ev := range ch {
		switch ev.Kind {
		case runtime.EventUsage:
			w.used.Store(ev.Used)
			w.window.Store(ev.Window)
			_, _ = s.emit(roomID, "context_usage", map[string]any{"worker_id": workerID, "used": ev.Used, "window": ev.Window})
		case runtime.EventMessageDelta:
			if !ev.IsThought {
				w.output.WriteString(ev.Chunk)
			}
			_, _ = s.emit(roomID, "worker_message_delta", map[string]any{
				"worker_id":  workerID,
				"author":     author,
				"chunk":      ev.Chunk,
				"is_thought": ev.IsThought,
			})
		case runtime.EventToolActivity:
			w.mu.Lock()
			if ev.CommandResult != "" {
				w.commands = append(w.commands, truncateRunes(ev.CommandResult, 512))
				receipt := ClassifyCommandReceipt(ev.Command, ev.ToolStatus == "done")
				if ev.ToolStatus == "unknown" {
					receipt.Status = protocol.ReceiptUnknown
				}
				receipt.Detail = ev.ToolCallID
				w.hasVerificationOK = receipt.Status == protocol.ReceiptVerified && receipt.Kind != "command"
				w.receipts = append(w.receipts, receipt)
			}
			if ev.ToolStatus == "done" {
				files := ev.ChangedFiles
				if len(files) == 0 {
					label := strings.ToLower(strings.TrimSpace(ev.ToolLabel))
					for _, prefix := range []string{"edit ", "write ", "patch ", "create ", "修改文件", "filechange"} {
						if strings.HasPrefix(label, prefix) {
							files = []string{ev.ToolLabel}
							break
						}
					}
				}
				for _, path := range files {
					w.touchedFiles = appendUniqueBounded(w.touchedFiles, path, 20)
					w.hasVerificationOK = false
				}
			}
			w.mu.Unlock()
			_, _ = s.emit(roomID, "worker_tool_activity", map[string]any{
				"worker_id":    workerID,
				"author":       author,
				"tool_call_id": ev.ToolCallID,
				"label":        ev.ToolLabel,
				"detail":       ev.ToolDetail,
				"status":       ev.ToolStatus,
			})
		case runtime.EventApprovalRequested:
			s.approvalMu.Lock()
			g, err := s.CreateGate(roomID, protocol.CreateGateRequest{
				WorkerID: workerID,
				Kind:     protocol.GatePermissionApproval,
				Title:    ev.Title,
				Summary:  ev.Summary,
				Options:  ev.Options,
				Metadata: ev.Metadata,
			})
			if err == nil {
				s.runtimeApprovals[g.ID] = pendingRuntimeApproval{workerID: workerID, requestID: ev.RequestID}
				_ = s.store.UpdateWorkerStatus(workerID, protocol.WorkerWaitingApproval, nil)
			}
			s.approvalMu.Unlock()
			if err != nil {
				_ = w.session.RespondApproval(ev.RequestID, runtime.ApprovalDecision{})
			}
		case runtime.EventTurnCompleted:
			_, _ = s.emit(roomID, "worker_turn_completed", map[string]any{
				"worker_id": workerID,
				"author":    author,
				"summary":   ev.Reason,
			})
			select {
			case w.done <- result{w.output.String(), ev.Reason}:
			default:
			}
			w.output.Reset()
		case runtime.EventExited:

			select {
			case w.done <- result{"", ev.Reason}:
			default:
			}
			s.workerMu.Lock()
			delete(s.live, workerID)

			s.workerMu.Unlock()
			_ = s.store.UpdateWorkerStatus(workerID, protocol.WorkerClosed, nil)
			return
		}
	}
}

func (s *CoreService) buildDeveloperInstructions(proj protocol.Project, member protocol.Member) string {
	var b strings.Builder
	fmt.Fprintf(&b, "你在 Lila Code 项目群聊「%s」中扮演成员「%s」（%s）。\n%s\n", proj.Name, member.Name, member.RoleLabel, member.Prompt)
	if rules, err := s.ReadProjectFile(proj.ID, ".lila/rules.md"); err == nil && strings.TrimSpace(rules.Content) != "" {
		b.WriteString("\n[项目群规 .lila/rules.md]\n")
		b.WriteString(strings.TrimSpace(rules.Content))
		b.WriteString("\n")
	}
	if mem, err := s.ReadProjectFile(proj.ID, ".lila/memory.md"); err == nil && strings.TrimSpace(mem.Content) != "" {
		b.WriteString("\n[项目记忆 .lila/memory.md]\n")
		b.WriteString(strings.TrimSpace(mem.Content))
		b.WriteString("\n")
	}
	return b.String()
}

// --- MCP Tools ---

type McpToolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func (s *CoreService) ListMcpTools() []McpToolDef {
	return []McpToolDef{
		{Name: "lila_message_read", Description: "Read a complete public handoff in this topic by event ID.", InputSchema: map[string]any{"type": "object", "properties": map[string]any{"id": map[string]any{"type": "string"}}, "required": []string{"id"}}},
		{
			Name:        "lila_artifact_write",
			Description: "Write or update a versioned .md proposal/document in the project group chat.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"name", "content"},
				"properties": map[string]any{
					"name":           map[string]any{"type": "string"},
					"content":        map[string]any{"type": "string"},
					"change_summary": map[string]any{"type": "string"},
				},
			},
		},
		{
			Name:        "lila_artifact_read",
			Description: "Read a versioned .md document from the current project group chat.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"name"},
				"properties": map[string]any{
					"name":    map[string]any{"type": "string"},
					"version": map[string]any{"type": "integer"},
				},
			},
		},
		{
			Name:        "lila_request_human_review",
			Description: "Pause and ask the user for explicit confirmation before external actions (PR, Asana reply, etc.).",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"title", "summary"},
				"properties": map[string]any{
					"title":         map[string]any{"type": "string"},
					"summary":       map[string]any{"type": "string"},
					"artifact_refs": map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
				},
			},
		},
		{
			Name:        "lila_memory_read",
			Description: "Read the project's .lila/memory.md living memory.",
			InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
		},
		{
			Name:        "lila_memory_append",
			Description: "Append a concise milestone decision to .lila/memory.md.",
			InputSchema: map[string]any{
				"type":     "object",
				"required": []string{"note"},
				"properties": map[string]any{
					"note": map[string]any{"type": "string"},
				},
			},
		},
		{
			Name:        "lila_rules_read",
			Description: "Read the project's .lila/rules.md collaboration boundaries.",
			InputSchema: map[string]any{"type": "object", "properties": map[string]any{}},
		},
	}
}

func (s *CoreService) ExecuteMcpTool(req protocol.McpToolCallRequest) protocol.McpToolCallResponse {
	okResp := func(text string) protocol.McpToolCallResponse {
		return protocol.McpToolCallResponse{Content: []protocol.McpToolContent{{Type: "text", Text: text}}}
	}
	errResp := func(err error) protocol.McpToolCallResponse {
		return protocol.McpToolCallResponse{
			Content: []protocol.McpToolContent{{Type: "text", Text: err.Error()}},
			IsError: true,
		}
	}

	proj, err := s.store.GetProjectByRoom(req.RoomID)
	if err != nil || proj == nil {
		return errResp(errors.New("room not found"))
	}

	if req.CallerWorkerID != "" {
		s.workerMu.Lock()
		worker := s.live[req.CallerWorkerID]

		s.workerMu.Unlock()
		if worker == nil || worker.room != req.RoomID {
			return errResp(errors.New("调用会话不可用"))
		}
		if worker.readOnly && (req.Name == "lila_memory_append" || (worker.key == "" && req.Name == "lila_artifact_write")) {
			return errResp(errors.New("只读任务不能修改项目"))
		}
	}
	var args map[string]any
	_ = json.Unmarshal(req.Arguments, &args)

	switch req.Name {
	case "lila_message_read":
		s.relayMu.Lock()
		relay := s.relays[req.RoomID]
		s.relayMu.Unlock()
		if relay == nil {
			return errResp(errors.New("没有运行中的任务"))
		}
		entries, err := s.ListTranscript(req.RoomID)
		if err != nil {
			return errResp(err)
		}
		for i := len(entries) - 1; i >= 0; i-- {
			e := entries[i]
			if e.EntryKind == "turn_page" {
				break
			}
			if e.ID == args["id"] && e.Topic == relay.topic && !e.IsThought && e.EntryKind == "message" {
				return okResp(e.Text)
			}
		}
		return errResp(errors.New("当前话题未找到该消息"))
	case "lila_artifact_write":
		name, _ := args["name"].(string)
		content, _ := args["content"].(string)
		summary, _ := args["change_summary"].(string)
		ver, err := s.WriteArtifact(req.RoomID, protocol.WriteArtifactRequest{
			Name: name, Content: content, Author: "Antigravity", ChangeSummary: summary,
		})
		if err != nil {
			return errResp(err)
		}
		return okResp(fmt.Sprintf("Saved %s v%d", ver.Name, ver.Version))

	case "lila_artifact_read":
		name, _ := args["name"].(string)
		var version int64
		if v, ok := args["version"].(float64); ok {
			version = int64(v)
		}
		art, err := s.ReadArtifact(req.RoomID, name, version)
		if err != nil {
			return errResp(err)
		}
		if art == nil {
			return errResp(errors.New("artifact not found"))
		}
		return okResp(art.Content)

	case "lila_request_human_review":
		title, _ := args["title"].(string)
		summary, _ := args["summary"].(string)
		var refs []string
		if rawRefs, ok := args["artifact_refs"].([]any); ok {
			for _, r := range rawRefs {
				if rs, ok := r.(string); ok {
					refs = append(refs, rs)
				}
			}
		}
		s.approvalMu.Lock()
		g, err := s.CreateGate(req.RoomID, protocol.CreateGateRequest{
			WorkerID:     req.CallerWorkerID,
			Kind:         protocol.GateHumanReview,
			Title:        title,
			Summary:      summary,
			ArtifactRefs: refs,
			Options:      []string{"确认执行", "取消"},
		})
		if err != nil {
			s.approvalMu.Unlock()
			return errResp(err)
		}
		ch := make(chan protocol.HumanGate, 1)
		s.gateWaiters[g.ID] = ch
		s.approvalMu.Unlock()

		resolved := <-ch
		b, _ := json.Marshal(resolved)
		return okResp(string(b))

	case "lila_memory_read":
		f, err := s.ReadProjectFile(proj.ID, ".lila/memory.md")
		if err != nil {
			return errResp(err)
		}
		return okResp(f.Content)

	case "lila_memory_append":
		note, _ := args["note"].(string)
		note = strings.TrimSpace(note)
		if note == "" {
			return errResp(errors.New("note is required"))
		}
		mem, _ := s.ReadProjectFile(proj.ID, ".lila/memory.md")
		date := time.Now().UTC().Format("2006-01-02")
		next := fmt.Sprintf("# 项目记忆\n\n- [%s] %s\n", date, note)
		if strings.TrimSpace(mem.Content) != "" {
			next = strings.TrimRight(mem.Content, "\n") + fmt.Sprintf("\n- [%s] %s\n", date, note)
		}
		if _, err := s.WriteProjectFile(proj.ID, ".lila/memory.md", next); err != nil {
			return errResp(err)
		}
		return okResp("Appended to .lila/memory.md")

	case "lila_rules_read":
		f, err := s.ReadProjectFile(proj.ID, ".lila/rules.md")
		if err != nil {
			return errResp(err)
		}
		return okResp(f.Content)

	default:
		return errResp(fmt.Errorf("unknown tool: %s", req.Name))
	}
}

// --- Helpers ---

func mentionedMember(members []protocol.Member, text string) *protocol.Member {
	lower := strings.ToLower(text)
	word := func(b byte) bool {
		return b >= 'a' && b <= 'z' || b >= '0' && b <= '9' || b == '_'
	}
	for i := range members {
		token := "@" + strings.ToLower(members[i].Name)
		for rest := lower; ; {
			pos := strings.Index(rest, token)
			if pos < 0 {
				break
			}
			end := pos + len(token)
			if (pos == 0 || !word(rest[pos-1])) && (end == len(rest) || !word(rest[end])) {
				return &members[i]
			}
			rest = rest[end:]
		}
	}
	return nil
}

func pickMember(members []protocol.Member, memberID, text string) protocol.Member {
	if m := mentionedMember(members, text); m != nil {
		return *m
	}
	// 2) Explicit memberID
	if memberID != "" {
		for _, m := range members {
			if m.ID == memberID {
				return m
			}
		}
	}
	// 3) Lead member (Lila)
	for _, m := range members {
		if m.Lead {
			return m
		}
	}
	return members[0]
}

func (s *CoreService) attachmentPaths(roomID string, ids []string) (paths, names []string, err error) {
	for _, id := range ids {
		att, rel, err := s.store.GetAttachment(id)
		if err != nil || att == nil || att.RoomID != roomID {
			return nil, nil, errors.New("附件不可用或不属于当前项目")
		}
		path := filepath.Join(s.cfg.DataDir, rel)
		if info, err := os.Stat(path); err != nil || !info.Mode().IsRegular() {
			return nil, nil, errors.New("附件已不可用，请重新选择文件")
		}
		paths = append(paths, path)
		names = append(names, att.Name)
	}
	return paths, names, nil
}

func buildUserMeta(quote *protocol.MessageQuote, refs, atts, names []string, clientMsgID string) json.RawMessage {
	if quote == nil && len(refs) == 0 && len(atts) == 0 && clientMsgID == "" {
		return nil
	}
	m := map[string]any{
		"quote":            quote,
		"references":       refs,
		"attachments":      atts,
		"attachment_names": names,
	}
	if clientMsgID != "" {
		m["client_message_id"] = clientMsgID
	}
	b, _ := json.Marshal(m)
	return b
}

func formatTurnInput(text string, refs []string, quote *protocol.MessageQuote) string {
	var parts []string
	if quote != nil {
		parts = append(parts, fmt.Sprintf("引用（%s）：\n> %s", quote.Author, quote.Excerpt))
	}
	if len(refs) > 0 {
		parts = append(parts, "引用文件："+strings.Join(refs, ", "))
	}
	if strings.TrimSpace(text) != "" {
		parts = append(parts, text)
	}
	return strings.Join(parts, "\n\n")
}

func makeSnippet(text, queryLower string) (string, bool) {
	lower := strings.ToLower(text)
	// Tier 1: exact substring match
	if idx := strings.Index(lower, queryLower); idx >= 0 {
		return sliceSnippetAround(text, idx), true
	}
	// Tier 2: multi-token AND match (e.g. "架构 表格")
	fields := strings.Fields(queryLower)
	if len(fields) > 1 {
		earliest := -1
		allHit := true
		for _, tok := range fields {
			pos := strings.Index(lower, tok)
			if pos < 0 {
				allHit = false
				break
			}
			if earliest < 0 || pos < earliest {
				earliest = pos
			}
		}
		if allHit && earliest >= 0 {
			return sliceSnippetAround(text, earliest), true
		}
	}
	// Tier 3: CJK bigram fallback (inspired by Alma PM-474 — graceful word search without embeddings)
	bigrams := cjkBigrams(queryLower)
	if len(bigrams) >= 2 {
		hits := 0
		earliest := -1
		for _, bg := range bigrams {
			if pos := strings.Index(lower, bg); pos >= 0 {
				hits++
				if earliest < 0 || pos < earliest {
					earliest = pos
				}
			}
		}
		needed := max(2, (len(bigrams)*6+9)/10) // >= 60% of bigrams, at least 2
		if hits >= needed && earliest >= 0 {
			return sliceSnippetAround(text, earliest), true
		}
	}
	return "", false
}

func sliceSnippetAround(text string, byteIdx int) string {
	runes := []rune(text)
	runeOffset := len([]rune(text[:byteIdx]))
	start := runeOffset - 20
	if start < 0 {
		start = 0
	}
	end := start + 92
	if end > len(runes) {
		end = len(runes)
	}
	return strings.ReplaceAll(string(runes[start:end]), "\n", " ")
}

func cjkBigrams(s string) []string {
	var run []rune
	var out []string
	flush := func() {
		if len(run) >= 2 {
			for i := 0; i < len(run)-1; i++ {
				out = append(out, string(run[i:i+2]))
			}
		}
		run = run[:0]
	}
	for _, r := range s {
		if r >= 0x4E00 && r <= 0x9FFF {
			run = append(run, r)
		} else {
			flush()
		}
	}
	flush()
	return out
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}
