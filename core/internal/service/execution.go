package service

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/jarax/lila-code/core/internal/protocol"
	"github.com/jarax/lila-code/core/internal/runtime"
)

type result struct{ text, status string }
type worker struct {
	id, key, instructions string
	room, member          string
	readOnly              bool
	config, effective     protocol.MemberModel
	session               runtime.Session
	done                  chan result
	exited                chan struct{}
	mu                    sync.Mutex
	commands              []string

	hasVerificationOK bool
	receipts          []protocol.DeliveryReceipt
	touchedFiles      []string
	output            strings.Builder // written only by the event pump
	used, window      atomic.Int64
}

func (w *worker) snapshotEvidence() (receipts []protocol.DeliveryReceipt, files []string, commands []string, verifiedOK bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	receipts = append([]protocol.DeliveryReceipt(nil), w.receipts...)
	files = append([]string(nil), w.touchedFiles...)
	commands = append([]string(nil), w.commands...)
	verifiedOK = w.hasVerificationOK
	return
}

func (w *worker) resetTurnEvidence() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.hasVerificationOK = false
	w.commands = nil
	w.receipts = nil
	w.touchedFiles = nil
}

func (s *CoreService) resolve(member protocol.Member, req protocol.SendChatRequest) (protocol.MemberModel, error) {
	cfg := protocol.MemberModel{Runtime: req.Runtime, Model: req.Model, Effort: req.Effort, ServiceTier: req.ServiceTier}
	agents := s.GetLocalAgents(false)
	if member.Name == "Codex" || member.Name == "Antigravity" {
		want := protocol.RuntimeCodex
		if member.Name == "Antigravity" {
			want = protocol.RuntimeAgy
		}
		if cfg.Runtime != "" && cfg.Runtime != want {
			return cfg, fmt.Errorf("%s 与所选引擎不一致", member.Name)
		}
		cfg.Runtime = want
	}
	if cfg.Runtime == "" {
		settings := s.GetAppSettings()
		cfg.Runtime = protocol.RuntimeKind(settings.DefaultRuntime)
		if cfg.Model == "" {
			cfg.Model = settings.DefaultModel
		}
	}
	for _, agent := range agents {
		if !agent.Available || cfg.Runtime != "" && agent.Runtime != cfg.Runtime {
			continue
		}
		cfg.Runtime = agent.Runtime
		for _, model := range agent.Models {
			if cfg.Model == "" && !model.IsDefault && cfg.Runtime == protocol.RuntimeCodex {
				continue
			}
			if cfg.Model != "" && cfg.Model != model.ID {
				continue
			}
			cfg.Model = model.ID
			if cfg.Effort != "" && !slices.Contains(model.SupportedEfforts, cfg.Effort) {
				return cfg, errors.New("模型不支持该推理强度")
			}
			if cfg.ServiceTier != "" && cfg.ServiceTier != "default" && !slices.Contains(model.ServiceTiers, cfg.ServiceTier) {
				return cfg, errors.New("模型不支持该服务等级")
			}
			if cfg.Runtime == protocol.RuntimeAgy && (cfg.ServiceTier != "" || req.Skill != "" || len(req.Audio) > 0) {
				return cfg, errors.New("当前输入需要选择 Codex")
			}
			return cfg, nil
		}
		if cfg.Model == "" && cfg.Effort == "" && cfg.ServiceTier == "" && cfg.Runtime == protocol.RuntimeCodex {
			return cfg, nil
		}
		return cfg, fmt.Errorf("请重新选择 %s 的可用模型", cfg.Runtime)
	}
	return cfg, fmt.Errorf("所选引擎 %s 不可用，请检查登录与安装状态", cfg.Runtime)
}

func (s *CoreService) StopChat(room string) error {
	s.relayMu.Lock()
	defer s.relayMu.Unlock()
	if r := s.relays[room]; r != nil {
		r.cancel()
		return nil
	}
	return errors.New("当前没有运行中的成员")
}

func (s *CoreService) progress(room string, p protocol.RelayProgress) {
	s.relayMu.Lock()
	if r := s.relays[room]; r != nil {
		r.progress = p
	}
	s.relayMu.Unlock()
	_, _ = s.emit(room, "relay_changed", map[string]any{"room_id": room, "progress": p})
}

func (s *CoreService) SendChat(room string, req protocol.SendChatRequest) error {
	_, err := s.SendChatWithReceipt(room, req)
	return err
}

func (s *CoreService) GetClientReceipt(room, clientMsgID string) (*protocol.ClientMessageReceipt, error) {
	return s.store.GetClientReceipt(room, strings.TrimSpace(clientMsgID))
}

func (s *CoreService) SendChatWithReceipt(room string, req protocol.SendChatRequest) (protocol.ClientMessageReceipt, error) {
	proj, err := s.store.GetProjectByRoom(room)
	if err != nil || proj == nil {
		return protocol.ClientMessageReceipt{}, errors.New("群聊不存在")
	}
	req.Text = strings.TrimSpace(req.Text)
	if req.Text == "" && len(req.Attachments) == 0 && req.ContextAction != "compact" {
		return protocol.ClientMessageReceipt{}, errors.New("请输入消息内容")
	}

	cid := strings.TrimSpace(req.ClientMessageID)
	committed := false
	if cid != "" {
		raw, _ := json.Marshal(req)
		existing, claimed, err := s.store.ClaimClientMessage(room, cid, fmt.Sprintf("%x", sha256.Sum256(raw)))
		if err != nil {
			return protocol.ClientMessageReceipt{}, err
		}
		if !claimed && existing != nil {
			return *existing, nil
		}
		defer func() {
			if !committed {
				_ = s.store.ReleaseClientReceipt(room, cid)
			}
		}()
	}

	paths, names, err := s.attachmentPaths(room, req.Attachments)
	if err != nil {
		return protocol.ClientMessageReceipt{}, err
	}
	meta := buildUserMeta(req.Quote, req.References, req.Attachments, names, cid)
	for i, path := range paths {
		att, _, err := s.store.GetAttachment(req.Attachments[i])
		if err != nil || att == nil {
			return protocol.ClientMessageReceipt{}, errors.New("附件读取失败")
		}
		switch {
		case att.IsImage:
			req.Images = append(req.Images, path)
		case strings.HasPrefix(att.Mime, "audio/"):
			req.Audio = append(req.Audio, path)
		default:
			req.References = append(req.References, path)
		}
	}
	members, err := s.store.ListMembers()
	if err != nil || len(members) == 0 {
		return protocol.ClientMessageReceipt{}, errors.New("未找到成员配置")
	}
	member := pickMember(members, req.MemberID, req.Text)
	if req.MemberID != "" && member.ID != req.MemberID {
		return protocol.ClientMessageReceipt{}, errors.New("指定成员无效或与点名冲突")
	}
	if req.Steer {
		s.relayMu.Lock()
		r := s.relays[room]
		var p protocol.RelayProgress
		if r != nil {
			p = r.progress
		}
		s.relayMu.Unlock()
		if p.WorkerID == "" {
			return protocol.ClientMessageReceipt{}, errors.New("当前没有可补充的成员")
		}
		if (req.MemberID != "" || mentionedMember(members, req.Text) != nil) && member.Name != p.MemberName {
			return protocol.ClientMessageReceipt{}, fmt.Errorf("%s 正在运行，不能将给 %s 的消息作为补充发送", p.MemberName, member.Name)
		}
		s.workerMu.Lock()
		w := s.live[p.WorkerID]
		s.workerMu.Unlock()
		if w == nil || p.Stage != "" {
			return protocol.ClientMessageReceipt{}, errors.New("当前任务不支持补充消息")
		}
		if len(req.Audio) > 0 && p.Runtime != protocol.RuntimeCodex {
			return protocol.ClientMessageReceipt{}, errors.New("音频输入需要 Codex")
		}
		if err = s.store.MarkDispatching(room, cid); err != nil {
			return protocol.ClientMessageReceipt{}, err
		}
		err = w.session.SendPrompt(context.Background(), runtime.Input{Text: formatTurnInput(req.Text, req.References, req.Quote), Images: req.Images, Audio: req.Audio}, true)
		if err != nil {
			return protocol.ClientMessageReceipt{}, err
		}
		env, err := s.store.AcceptMessage(room, cid, map[string]any{"text": req.Text, "metadata": meta, "topic": r.topic})
		if err != nil {
			return protocol.ClientMessageReceipt{}, err
		}
		evID := fmt.Sprintf("ev-%d", env.Seq)
		committed = true
		s.broadcast(env)
		return protocol.ClientMessageReceipt{
			OK: true, Accepted: true, RoomID: room, ClientMessageID: cid, EventID: evID, Seq: env.Seq, CreatedAt: env.Timestamp,
		}, nil
	}
	if strings.ContainsAny(req.TopicID+req.ForkFrom, "\x00\r\n") || len(req.TopicID) > 240 {
		return protocol.ClientMessageReceipt{}, errors.New("话题名称无效")
	}
	if req.Workflow != "" {
		if req.Workflow != "team" && req.Workflow != "research" {
			return protocol.ClientMessageReceipt{}, errors.New("未知协作模式")
		}
		if req.ContextAction != "" || req.Skill != "" || len(req.Audio) > 0 {
			return protocol.ClientMessageReceipt{}, errors.New("协作模式不支持会话操作、指定技能或音频")
		}
		if req.Workflow == "team" && proj.Overview {
			return protocol.ClientMessageReceipt{}, errors.New("请在项目中启动开发协作")
		}
		member = pickMember(members, "", "@Codex")
		if _, err := s.resolve(pickMember(members, "", "@Antigravity"), protocol.SendChatRequest{}); err != nil {
			return protocol.ClientMessageReceipt{}, err
		}
	}
	cfg, err := s.resolve(member, req)
	if err != nil {
		return protocol.ClientMessageReceipt{}, err
	}
	if req.ContextAction != "" {
		if cfg.Runtime != protocol.RuntimeCodex {
			return protocol.ClientMessageReceipt{}, errors.New("会话操作需要 Codex")
		}
		all, err := s.threads(room)
		if err != nil {
			return protocol.ClientMessageReceipt{}, err
		}
		current := all[threadKey(req.TopicID, member.Name, cfg.Runtime)]
		switch req.ContextAction {
		case "fork":
			if req.TopicID == "" || current.Native != "" || all[threadKey(req.ForkFrom, member.Name, cfg.Runtime)].Native == "" {
				return protocol.ClientMessageReceipt{}, errors.New("请选择已有源会话，填写新的分叉名称")
			}
		case "compact":
			if current.Native == "" || req.Text != "" || len(paths) > 0 {
				return protocol.ClientMessageReceipt{}, errors.New("只能单独压缩已有会话")
			}
			req.Text = "压缩上下文"
		default:
			return protocol.ClientMessageReceipt{}, errors.New("未知会话操作")
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	s.relayMu.Lock()
	if s.stopping || s.relays[room] != nil {
		s.relayMu.Unlock()
		cancel()
		return protocol.ClientMessageReceipt{}, errors.New("当前成员正在运行，请等待完成或点击停止")
	}
	s.tasks.Add(1)
	s.relays[room] = &activeRelay{cancel: cancel, topic: req.TopicID}
	s.relayMu.Unlock()
	finish := func() {
		cancel()
		s.relayMu.Lock()
		delete(s.relays, room)
		_, _ = s.emit(room, "relay_changed", map[string]any{"room_id": room, "progress": nil})
		s.relayMu.Unlock()
		s.tasks.Done()
	}
	s.progress(room, protocol.RelayProgress{MemberName: member.Name, Runtime: cfg.Runtime, Model: cfg.Model, Stage: req.Workflow})
	env, err := s.store.AcceptMessage(room, cid, map[string]any{"text": req.Text, "metadata": meta, "topic": req.TopicID, "action": req.ContextAction})
	if err != nil {
		finish()
		return protocol.ClientMessageReceipt{}, err
	}
	evID := fmt.Sprintf("ev-%d", env.Seq)
	committed = true
	s.broadcast(env)
	req.Sequence = env.Seq
	if req.ContextAction != "compact" {
		err = s.recordActiveWorkUserMessage(room, req.Text, req.References, req.TopicID)
	}
	startErr := err
	go func() {
		defer finish()
		if member.MaxAccess != protocol.AccessReadOnly && req.Workflow != "research" {
			lock := s.projectWriteLock(proj.ID)
			lock.Lock()
			defer lock.Unlock()
		}
		res := taskResult{member: member.Name, readOnly: member.MaxAccess == protocol.AccessReadOnly || req.Workflow == "research"}
		err := startErr
		if err == nil {
			if req.Workflow != "" {
				err = s.collaborate(ctx, *proj, members, req, cfg, &res)
			} else {
				err = s.single(ctx, *proj, member, req, cfg, &res)
			}
		}
		if ctx.Err() != nil {
			err = ctx.Err()
		}
		if req.ContextAction != "compact" {
			err = errors.Join(err, s.finishWork(room, req.TopicID, res, err))
		}
		if err != nil {
			_, _ = s.emit(room, "worker_error", map[string]string{"worker_id": "", "author": member.Name, "message": err.Error()})
		}
	}()
	return protocol.ClientMessageReceipt{
		OK: true, Accepted: true, RoomID: room, ClientMessageID: cid, EventID: evID, Seq: env.Seq, CreatedAt: env.Timestamp,
	}, nil
}

func (s *CoreService) single(ctx context.Context, proj protocol.Project, m protocol.Member, req protocol.SendChatRequest, cfg protocol.MemberModel, res *taskResult) error {
	room := proj.ChatID
	all, err := s.threads(room)
	if err != nil {
		return err
	}
	key := threadKey(req.TopicID, m.Name, cfg.Runtime)
	b := all[key]
	if req.ContextAction == "fork" {
		b = all[threadKey(req.ForkFrom, m.Name, cfg.Runtime)]
	}
	w, err := s.openWorker(ctx, proj, m, key, cfg, b, req.ContextAction == "fork")
	if err != nil {
		return err
	}
	if cfg.Runtime == protocol.RuntimeAgy && b.Native != w.session.NativeSessionID() {
		b.Cursor = 0
	}
	b.Topic = req.TopicID
	b.Native = w.session.NativeSessionID()
	b.Member = m.Name
	b.Runtime = string(cfg.Runtime)
	b.Model = w.effective.Model
	if err = s.saveThread(room, key, b); err != nil {
		return err
	}
	text, err := s.turnText(proj, req, b, m.Name)
	if err != nil {
		return err
	}
	input := runtime.Input{Text: text, Images: req.Images, Audio: req.Audio}
	if req.Skill != "" {
		path, err := w.session.(*runtime.CodexSession).SkillPath(ctx, proj.RootPath, req.Skill)
		if err != nil {
			return err
		}
		input.Skill = req.Skill
		input.SkillPath = path
	}
	stage := ""
	if req.ContextAction == "compact" {
		stage = "压缩上下文"
	}
	s.progress(room, w.progress(m.Name, stage))
	if req.ContextAction != "compact" {
		details := []string{string(cfg.Runtime), w.effective.Model, w.effective.Effort, w.effective.ServiceTier}
		_, _ = s.emit(room, "worker_tool_activity", map[string]string{"worker_id": w.id, "author": m.Name, "tool_call_id": fmt.Sprintf("run-%d", req.Sequence), "label": "执行配置", "detail": strings.Join(slices.DeleteFunc(details, func(v string) bool { return v == "" }), " · "), "status": "done"})
	}
	w.resetTurnEvidence()
	out, err := s.execute(ctx, room, w, input, req.ContextAction == "compact")
	res.output = out
	res.receipts, res.files, _, res.verified = w.snapshotEvidence()
	if err != nil {
		s.retire(w)
		return err
	}
	b.Used = w.used.Load()
	b.Window = w.window.Load()
	if req.ContextAction == "compact" {
		return s.saveThread(room, key, b)
	}
	b.Cursor, err = s.store.LatestSeq()
	if err != nil {
		return err
	}
	return s.saveThread(room, key, b)
}
func (w *worker) progress(member, stage string) protocol.RelayProgress {
	c := w.effective
	return protocol.RelayProgress{MemberName: member, WorkerID: w.id, Runtime: c.Runtime, Model: c.Model, Effort: c.Effort, Tier: c.ServiceTier, Stage: stage}
}

func (s *CoreService) openWorker(ctx context.Context, p protocol.Project, m protocol.Member, key string, cfg protocol.MemberModel, b bookmark, fork bool) (*worker, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	instructions := s.buildDeveloperInstructions(p, m)
	if key != "" {
		s.workerMu.Lock()
		var old *worker
		for _, w := range s.live {
			if w.room == p.ChatID && w.member == m.ID && w.key != "" {
				old = w
				break
			}
		}
		s.workerMu.Unlock()
		if old != nil {
			if old.key == key && old.config == cfg && old.instructions == instructions && !fork {
				return old, nil
			}
			s.retire(old)
		}
	}
	ws, err := s.store.CreateWorker(protocol.WorkerSession{RoomID: p.ChatID, MemberID: m.ID, MemberName: m.Name, Runtime: cfg.Runtime, Model: cfg.Model, AccessLevel: m.MaxAccess, Status: protocol.WorkerStarting})
	if err != nil {
		return nil, err
	}
	spec := runtime.LaunchSpec{Cwd: p.RootPath, Model: cfg.Model, Effort: cfg.Effort, ServiceTier: cfg.ServiceTier, AccessLevel: m.MaxAccess, DeveloperInstructions: instructions, Fork: fork}
	if cfg.Runtime == protocol.RuntimeCodex {
		spec.ResumeNativeSessionID = b.Native
	}
	if s.cfg.SelfBin != "" && s.cfg.CoreBaseURL != "" {
		spec.McpServers = []runtime.McpServerSpec{{Name: "lila", Command: s.cfg.SelfBin, Args: []string{"mcp-bridge", "--core-url", s.cfg.CoreBaseURL, "--room-id", p.ChatID, "--worker-id", ws.ID}, Env: map[string]string{"LILA_AUTH_TOKEN": s.cfg.AuthToken}}}
	}
	s.cfgMu.RLock()
	agy, codex := s.agyBin, s.codexBin
	s.cfgMu.RUnlock()
	ch := make(chan runtime.Event, 256)
	w := &worker{room: p.ChatID, member: m.ID, readOnly: m.MaxAccess == protocol.AccessReadOnly, id: ws.ID, key: key, instructions: instructions, config: cfg, effective: cfg, done: make(chan result, 1), exited: make(chan struct{})}
	w.used.Store(b.Used)
	w.window.Store(b.Window)
	switch cfg.Runtime {
	case protocol.RuntimeCodex:
		var session *runtime.CodexSession
		session, err = runtime.LaunchCodex(codex, spec, ch)
		if err == nil {
			w.session = session
			w.effective = session.Effective
		}
	case protocol.RuntimeAgy:
		w.session, err = runtime.LaunchAgy(agy, spec, ch)
	default:
		err = errors.New("未知引擎")
	}
	if err != nil {
		_ = s.store.UpdateWorkerStatus(ws.ID, protocol.WorkerFailed, nil)
		if spec.ResumeNativeSessionID != "" {
			return nil, fmt.Errorf("恢复会话失败，可换新话题重试 · %w", err)
		}
		return nil, err
	}
	native := w.session.NativeSessionID()
	if err = s.store.UpdateWorkerStatus(ws.ID, protocol.WorkerIdle, &native); err != nil {
		_ = w.session.Close()
		return nil, err
	}
	s.workerMu.Lock()
	s.live[ws.ID] = w

	s.workerMu.Unlock()
	go s.pumpWorkerEvents(p.ChatID, ws.ID, m.Name, ch, w)
	return w, nil
}
func (s *CoreService) retire(w *worker) {
	_ = w.session.Close()
	<-w.exited
}

func (s *CoreService) execute(ctx context.Context, room string, w *worker, input runtime.Input, compact bool) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	_ = s.store.UpdateWorkerStatus(w.id, protocol.WorkerRunning, nil)
	_, _ = s.emit(room, "worker_status_changed", map[string]string{"worker_id": w.id, "room_id": room, "status": "running"})
	defer func() {
		_, _ = s.emit(room, "worker_status_changed", map[string]string{"worker_id": w.id, "room_id": room, "status": "idle"})
		_ = s.store.UpdateWorkerStatus(w.id, protocol.WorkerIdle, nil)
		gates, _ := s.store.ListGates(room, true)
		for _, g := range gates {
			if g.WorkerID == w.id {
				_, _ = s.ResolveGate(g.ID, protocol.ResolveGateRequest{Status: protocol.GateCancelled, ExpectedVersion: g.Version})
			}
		}
	}()
	var err error
	if compact {
		err = w.session.(*runtime.CodexSession).Compact(ctx)
	} else {
		err = w.session.SendPrompt(ctx, input, false)
	}
	if ctx.Err() != nil {
		_ = w.session.Interrupt()
		return "", ctx.Err()
	}
	if err != nil {
		return "", err
	}
	select {
	case <-ctx.Done():
		_ = w.session.Interrupt()
		return "", ctx.Err()
	case res := <-w.done:
		if res.status != "completed" && res.status != "end_turn" {
			return res.text, fmt.Errorf("任务未完成 · %s", res.status)
		}
		return res.text, nil
	}
}
