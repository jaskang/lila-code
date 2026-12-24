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
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jarax/lila-code/core/internal/protocol"
	"github.com/jarax/lila-code/core/internal/runtime"
	"github.com/jarax/lila-code/core/internal/store"
)

type Config struct {
	DataDir     string
	AuthToken   string
	CoreBaseURL string
	SelfBin     string
	AgyBin      string
	CodexBin    string
}

type pendingRuntimeApproval struct {
	workerID  string
	requestID string
}

type activeRelay struct {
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

	relayMu sync.Mutex
	relays  map[string]*activeRelay

	writeLockMu sync.Mutex
	writeLocks  map[string]*sync.Mutex

	workerMu      sync.Mutex
	activeWorkers map[string]runtime.Session
	workerRooms   map[string]string
	workerMembers map[string]string

	approvalMu       sync.Mutex
	runtimeApprovals map[string]pendingRuntimeApproval
	gateWaiters      map[string]chan protocol.HumanGate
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
		activeWorkers:    make(map[string]runtime.Session),
		workerRooms:      make(map[string]string),
		workerMembers:    make(map[string]string),
		runtimeApprovals: make(map[string]pendingRuntimeApproval),
		gateWaiters:      make(map[string]chan protocol.HumanGate),
	}
}

func (s *CoreService) AuthToken() string { return s.cfg.AuthToken }

func (s *CoreService) Shutdown() {
	s.relayMu.Lock()
	for _, r := range s.relays {
		r.cancel()
	}
	s.relays = make(map[string]*activeRelay)
	s.relayMu.Unlock()

	s.workerMu.Lock()
	sessions := make(map[string]runtime.Session, len(s.activeWorkers))
	for k, v := range s.activeWorkers {
		sessions[k] = v
	}
	s.activeWorkers = make(map[string]runtime.Session)
	s.workerMu.Unlock()

	for wid, sess := range sessions {
		_ = sess.Close()
		_ = s.store.UpdateWorkerStatus(wid, protocol.WorkerClosed, nil)
	}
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
	s.subMu.RLock()
	for ch := range s.subscribers {
		select {
		case ch <- env:
		default:
		}
	}
	s.subMu.RUnlock()
	return env, nil
}

func (s *CoreService) Health() (protocol.HealthResponse, error) {
	seq, err := s.store.LatestSeq()
	if err != nil {
		return protocol.HealthResponse{}, err
	}
	s.workerMu.Lock()
	active := len(s.activeWorkers)
	s.workerMu.Unlock()
	return protocol.HealthResponse{
		Status:            "ok",
		Version:           "0.2.1",
		SingleUseApproval: true,
		LatestSeq:         seq,
		ActiveWorkers:     active,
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
	return g, nil
}

func (s *CoreService) ResolveGate(gateID string, req protocol.ResolveGateRequest) (protocol.HumanGate, error) {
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
		sess := s.activeWorkers[pa.workerID]
		s.workerMu.Unlock()
		if sess != nil {
			_ = sess.RespondApproval(pa.requestID, runtime.ApprovalDecision{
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
	return resolved, nil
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
	var toClose []string
	for wid, rid := range s.workerRooms {
		if rid == roomID {
			toClose = append(toClose, wid)
		}
	}
	sessions := make([]runtime.Session, 0, len(toClose))
	for _, wid := range toClose {
		if sess, ok := s.activeWorkers[wid]; ok {
			sessions = append(sessions, sess)
			delete(s.activeWorkers, wid)
		}
		delete(s.workerRooms, wid)
		delete(s.workerMembers, wid)
	}
	s.workerMu.Unlock()
	for _, sess := range sessions {
		_ = sess.Close()
	}
}

func (s *CoreService) StopChat(roomID string) error {
	s.relayMu.Lock()
	r, ok := s.relays[roomID]
	s.relayMu.Unlock()
	if !ok {
		return errors.New("当前没有运行中的成员")
	}
	r.cancel()
	if r.progress.WorkerID != "" {
		s.workerMu.Lock()
		sess := s.activeWorkers[r.progress.WorkerID]
		s.workerMu.Unlock()
		if sess != nil {
			_ = sess.Interrupt()
		}
	}
	return nil
}

func (s *CoreService) SendChat(roomID string, req protocol.SendChatRequest) error {
	proj, err := s.store.GetProjectByRoom(roomID)
	if err != nil || proj == nil {
		return errors.New("群聊不存在")
	}
	text := strings.TrimSpace(req.Text)
	if text == "" && len(req.Attachments) == 0 {
		return errors.New("请输入消息内容")
	}

	paths, names, err := s.attachmentPaths(roomID, req.Attachments)
	if err != nil {
		return err
	}
	// Provide the local CLI with paths to the selected copies. Keep absolute paths out of history.
	meta := buildUserMeta(req.Quote, req.References, req.Attachments, names)
	req.References = append(req.References, paths...)
	members, err := s.store.ListMembers()
	if err != nil || len(members) == 0 {
		return errors.New("未找到成员配置")
	}
	member := pickMember(members, req.MemberID, text)

	// Steer running worker if requested
	if req.Steer {
		s.relayMu.Lock()
		r, ok := s.relays[roomID]
		s.relayMu.Unlock()
		if !ok || r.progress.WorkerID == "" {
			return errors.New("当前没有运行中的成员")
		}
		if (req.MemberID != "" || mentionedMember(members, text) != nil) && member.Name != r.progress.MemberName {
			return fmt.Errorf("%s 正在运行，不能将给 %s 的消息作为补充发送", r.progress.MemberName, member.Name)
		}
		s.workerMu.Lock()
		sess := s.activeWorkers[r.progress.WorkerID]
		s.workerMu.Unlock()
		if sess == nil {
			return errors.New("当前会话不可用")
		}
		_, _ = s.emit(roomID, "user_message", map[string]any{"text": text, "metadata": meta})
		return sess.SendPrompt(context.Background(), formatTurnInput(text, req.References, req.Quote), true)
	}

	rt, model := s.resolveRuntimeAndModel(member, req)
	if rt == "" {
		return errors.New("未检测到可用的本地 AI 引擎（agy / codex），请先在设置中检测")
	}

	ctx, cancel := context.WithCancel(context.Background())
	s.relayMu.Lock()
	if _, busy := s.relays[roomID]; busy {
		s.relayMu.Unlock()
		cancel()
		return errors.New("当前成员正在运行，请等待完成或点击停止")
	}
	prog := protocol.RelayProgress{MemberName: member.Name}
	s.relays[roomID] = &activeRelay{progress: prog, cancel: cancel}
	s.relayMu.Unlock()

	_, _ = s.emit(roomID, "relay_changed", map[string]any{"room_id": roomID, "progress": prog})
	_, _ = s.emit(roomID, "user_message", map[string]any{"text": text, "metadata": meta})

	go s.runTurn(ctx, *proj, member, rt, model, req)
	return nil
}

func (s *CoreService) runTurn(
	ctx context.Context,
	proj protocol.Project,
	member protocol.Member,
	rt protocol.RuntimeKind,
	model string,
	req protocol.SendChatRequest,
) {
	roomID := proj.ChatID
	defer func() {
		s.relayMu.Lock()
		delete(s.relays, roomID)
		s.relayMu.Unlock()
		_, _ = s.emit(roomID, "relay_changed", map[string]any{"room_id": roomID, "progress": nil})
	}()

	// Phase 1 concurrency strategy: read-only turns run concurrently;
	// code-writing turns in the same project serialize cleanly on a per-project write lock.
	if member.MaxAccess != protocol.AccessReadOnly {
		wlock := s.projectWriteLock(proj.ID)
		wlock.Lock()
		defer wlock.Unlock()
	}
	if ctx.Err() != nil {
		return
	}

	wid, sess, err := s.ensureWorker(proj, member, rt, model, req.Effort)
	if err != nil {
		_, _ = s.emit(roomID, "worker_error", map[string]any{"worker_id": "", "author": member.Name, "message": err.Error()})
		return
	}

	prog := protocol.RelayProgress{MemberName: member.Name, WorkerID: wid}
	s.relayMu.Lock()
	if r, ok := s.relays[roomID]; ok {
		r.progress = prog
	}
	s.relayMu.Unlock()
	_, _ = s.emit(roomID, "relay_changed", map[string]any{"room_id": roomID, "progress": prog})
	_ = s.store.UpdateWorkerStatus(wid, protocol.WorkerRunning, nil)
	_, _ = s.emit(roomID, "worker_status_changed", map[string]any{"room_id": roomID, "worker_id": wid, "status": protocol.WorkerRunning})

	prompt := s.buildFullPrompt(proj, member, req)
	sub := s.Subscribe()
	defer s.Unsubscribe(sub)

	if err := sess.SendPrompt(ctx, prompt, false); err != nil {
		if ctx.Err() == nil {
			_, _ = s.emit(roomID, "worker_error", map[string]any{"worker_id": wid, "author": member.Name, "message": err.Error()})
			_ = s.store.UpdateWorkerStatus(wid, protocol.WorkerFailed, nil)
		}
		return
	}

	// Agy sends TurnCompleted right inside SendPrompt; Codex sends TurnCompleted asynchronously via notification.
	if rt == protocol.RuntimeAgy {
		_ = s.store.UpdateWorkerStatus(wid, protocol.WorkerIdle, nil)
		_, _ = s.emit(roomID, "worker_status_changed", map[string]any{"room_id": roomID, "worker_id": wid, "status": protocol.WorkerIdle})
		return
	}

	for {
		select {
		case <-ctx.Done():
			_ = sess.Interrupt()
			_ = s.store.UpdateWorkerStatus(wid, protocol.WorkerIdle, nil)
			return
		case env, ok := <-sub:
			if !ok {
				return
			}
			if env.RoomID != roomID {
				continue
			}
			if env.Type == "worker_turn_completed" || env.Type == "worker_error" {
				var p struct {
					WorkerID string `json:"worker_id"`
				}
				_ = json.Unmarshal(env.Payload, &p)
				if p.WorkerID == wid {
					_ = s.store.UpdateWorkerStatus(wid, protocol.WorkerIdle, nil)
					return
				}
			}
		}
	}
}

func (s *CoreService) ensureWorker(
	proj protocol.Project,
	member protocol.Member,
	rt protocol.RuntimeKind,
	model string,
	effort string,
) (string, runtime.Session, error) {
	roomID := proj.ChatID
	// Reuse existing active session for this room + member
	s.workerMu.Lock()
	for wid, sess := range s.activeWorkers {
		if s.workerRooms[wid] == roomID && s.workerMembers[wid] == member.ID {
			s.workerMu.Unlock()
			return wid, sess, nil
		}
	}
	s.workerMu.Unlock()

	ws, err := s.store.CreateWorker(protocol.WorkerSession{
		RoomID:      roomID,
		MemberID:    member.ID,
		MemberName:  member.Name,
		Runtime:     rt,
		Model:       model,
		AccessLevel: member.MaxAccess,
		Status:      protocol.WorkerStarting,
	})
	if err != nil {
		return "", nil, err
	}

	eventsCh := make(chan runtime.Event, 256)
	var mcpServers []runtime.McpServerSpec
	if s.cfg.SelfBin != "" && s.cfg.CoreBaseURL != "" {
		mcpServers = append(mcpServers, runtime.McpServerSpec{
			Name:    "lila",
			Command: s.cfg.SelfBin,
			Args:    []string{"mcp-bridge", "--core-url", s.cfg.CoreBaseURL, "--room-id", roomID, "--worker-id", ws.ID},
			Env:     map[string]string{"LILA_AUTH_TOKEN": s.cfg.AuthToken},
		})
	}

	spec := runtime.LaunchSpec{
		Cwd:                   proj.RootPath,
		Model:                 model,
		Effort:                effort,
		AccessLevel:           member.MaxAccess,
		DeveloperInstructions: s.buildDeveloperInstructions(proj, member),
		McpServers:            mcpServers,
	}

	s.cfgMu.RLock()
	agyBin, codexBin := s.agyBin, s.codexBin
	s.cfgMu.RUnlock()

	var sess runtime.Session
	switch rt {
	case protocol.RuntimeAgy:
		sess, err = runtime.LaunchAgy(agyBin, spec, eventsCh)
	case protocol.RuntimeCodex:
		sess, err = runtime.LaunchCodex(codexBin, spec, eventsCh)
	default:
		err = fmt.Errorf("unsupported runtime: %s", rt)
	}
	if err != nil {
		_ = s.store.UpdateWorkerStatus(ws.ID, protocol.WorkerFailed, nil)
		return "", nil, err
	}

	nativeID := sess.NativeSessionID()
	_ = s.store.UpdateWorkerStatus(ws.ID, protocol.WorkerIdle, &nativeID)

	s.workerMu.Lock()
	s.activeWorkers[ws.ID] = sess
	s.workerRooms[ws.ID] = roomID
	s.workerMembers[ws.ID] = member.ID
	s.workerMu.Unlock()

	go s.pumpWorkerEvents(roomID, ws.ID, member.Name, eventsCh)
	return ws.ID, sess, nil
}

func (s *CoreService) pumpWorkerEvents(roomID, workerID, author string, ch <-chan runtime.Event) {
	for ev := range ch {
		switch ev.Kind {
		case runtime.EventMessageDelta:
			_, _ = s.emit(roomID, "worker_message_delta", map[string]any{
				"worker_id":  workerID,
				"author":     author,
				"chunk":      ev.Chunk,
				"is_thought": ev.IsThought,
			})
		case runtime.EventToolActivity:
			_, _ = s.emit(roomID, "worker_tool_activity", map[string]any{
				"worker_id":    workerID,
				"author":       author,
				"tool_call_id": ev.ToolCallID,
				"label":        ev.ToolLabel,
				"detail":       ev.ToolDetail,
				"status":       ev.ToolStatus,
			})
		case runtime.EventApprovalRequested:
			g, err := s.CreateGate(roomID, protocol.CreateGateRequest{
				WorkerID: workerID,
				Kind:     protocol.GatePermissionApproval,
				Title:    ev.Title,
				Summary:  ev.Summary,
				Options:  ev.Options,
				Metadata: ev.Metadata,
			})
			if err == nil {
				s.approvalMu.Lock()
				s.runtimeApprovals[g.ID] = pendingRuntimeApproval{workerID: workerID, requestID: ev.RequestID}
				s.approvalMu.Unlock()
				_ = s.store.UpdateWorkerStatus(workerID, protocol.WorkerWaitingApproval, nil)
			}
		case runtime.EventTurnCompleted:
			_, _ = s.emit(roomID, "worker_turn_completed", map[string]any{
				"worker_id": workerID,
				"author":    author,
				"summary":   ev.Reason,
			})
		case runtime.EventExited:
			s.workerMu.Lock()
			delete(s.activeWorkers, workerID)
			delete(s.workerRooms, workerID)
			delete(s.workerMembers, workerID)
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
		b.WriteString(truncateRunes(strings.TrimSpace(rules.Content), 4000))
		b.WriteString("\n")
	}
	if mem, err := s.ReadProjectFile(proj.ID, ".lila/memory.md"); err == nil && strings.TrimSpace(mem.Content) != "" {
		b.WriteString("\n[项目记忆 .lila/memory.md]\n")
		b.WriteString(truncateRunes(strings.TrimSpace(mem.Content), 4000))
		b.WriteString("\n")
	}
	return b.String()
}

func (s *CoreService) buildFullPrompt(proj protocol.Project, member protocol.Member, req protocol.SendChatRequest) string {
	// Include recent public messages after the last 翻篇 divider
	entries, _ := s.store.ListTranscript(proj.ChatID)
	start := 0
	for i := len(entries) - 1; i >= 0; i-- {
		if entries[i].EntryKind == "turn_page" {
			start = i + 1
			break
		}
	}
	var history []string
	for _, e := range entries[start:] {
		if e.IsTool || e.IsThought || e.IsError || e.EntryKind == "turn_page" || strings.TrimSpace(e.Text) == "" {
			continue
		}
		history = append(history, fmt.Sprintf("%s: %s", e.Author, truncateRunes(e.Text, 800)))
	}
	if len(history) > 16 {
		history = history[len(history)-16:]
	}

	var b strings.Builder
	b.WriteString(s.buildDeveloperInstructions(proj, member))
	if len(history) > 1 {
		b.WriteString("\n近期群聊记录：\n")
		b.WriteString(strings.Join(history[:len(history)-1], "\n"))
		b.WriteString("\n")
	}
	b.WriteString("\n当前用户消息：\n")
	b.WriteString(formatTurnInput(req.Text, req.References, req.Quote))
	return b.String()
}

func (s *CoreService) resolveRuntimeAndModel(member protocol.Member, req protocol.SendChatRequest) (protocol.RuntimeKind, string) {
	if req.Runtime != "" {
		return req.Runtime, req.Model
	}
	agents := s.GetLocalAgents(false)
	var agyReady, codexReady *protocol.LocalAgentStatus
	for i := range agents {
		if agents[i].Available {
			if agents[i].Runtime == protocol.RuntimeAgy {
				agyReady = &agents[i]
			} else if agents[i].Runtime == protocol.RuntimeCodex {
				codexReady = &agents[i]
			}
		}
	}

	pickModel := func(a *protocol.LocalAgentStatus) string {
		if req.Model != "" {
			return req.Model
		}
		if len(a.Models) > 0 {
			return a.Models[0].ID
		}
		return ""
	}

	lname := strings.ToLower(member.Name)
	if lname == "codex" && codexReady != nil {
		return protocol.RuntimeCodex, pickModel(codexReady)
	}
	if (lname == "antigravity" || lname == "lila") && agyReady != nil {
		return protocol.RuntimeAgy, pickModel(agyReady)
	}
	if agyReady != nil {
		return protocol.RuntimeAgy, pickModel(agyReady)
	}
	if codexReady != nil {
		return protocol.RuntimeCodex, pickModel(codexReady)
	}
	return "", ""
}

// --- MCP Tools ---

type McpToolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func (s *CoreService) ListMcpTools() []McpToolDef {
	return []McpToolDef{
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

	var args map[string]any
	_ = json.Unmarshal(req.Arguments, &args)

	switch req.Name {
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
		g, err := s.CreateGate(req.RoomID, protocol.CreateGateRequest{
			WorkerID:     req.CallerWorkerID,
			Kind:         protocol.GateHumanReview,
			Title:        title,
			Summary:      summary,
			ArtifactRefs: refs,
			Options:      []string{"确认执行", "取消"},
		})
		if err != nil {
			return errResp(err)
		}
		ch := make(chan protocol.HumanGate, 1)
		s.approvalMu.Lock()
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
	for i := range members {
		if strings.Contains(lower, "@"+strings.ToLower(members[i].Name)) {
			return &members[i]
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

func buildUserMeta(quote *protocol.MessageQuote, refs, atts, names []string) json.RawMessage {
	if quote == nil && len(refs) == 0 && len(atts) == 0 {
		return nil
	}
	b, _ := json.Marshal(map[string]any{
		"quote":            quote,
		"references":       refs,
		"attachments":      atts,
		"attachment_names": names,
	})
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
	idx := strings.Index(lower, queryLower)
	if idx < 0 {
		return "", false
	}
	runes := []rune(text)
	runeOffset := len([]rune(text[:idx]))
	start := runeOffset - 20
	if start < 0 {
		start = 0
	}
	end := start + 92
	if end > len(runes) {
		end = len(runes)
	}
	return strings.ReplaceAll(string(runes[start:end]), "\n", " "), true
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}
