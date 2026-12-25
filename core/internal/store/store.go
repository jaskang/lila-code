package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jarax/lila-code/core/internal/protocol"
	_ "modernc.org/sqlite"
)

type Store struct {
	db *sql.DB
	mu sync.Mutex
}

func Open(dbPath string) (*Store, error) {
	if dbPath != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
			return nil, fmt.Errorf("create db dir: %w", err)
		}
	}
	dsn := dbPath
	if dbPath != ":memory:" {
		dsn = fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)", dbPath)
	}
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)
	if dbPath == ":memory:" {
		_, _ = db.Exec("PRAGMA foreign_keys = ON;")
	}
	s := &Store{db: db}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) migrate() error {
	schema := `
	CREATE TABLE IF NOT EXISTS projects (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		root_path TEXT NOT NULL UNIQUE,
		chat_id TEXT NOT NULL UNIQUE,
		overview INTEGER NOT NULL DEFAULT 0,
		managed INTEGER NOT NULL DEFAULT 0,
		worktree_path TEXT,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	);
	CREATE UNIQUE INDEX IF NOT EXISTS idx_one_overview ON projects(overview) WHERE overview = 1;

	CREATE TABLE IF NOT EXISTS members (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL UNIQUE COLLATE NOCASE,
		role_label TEXT NOT NULL,
		prompt TEXT NOT NULL,
		lead INTEGER NOT NULL DEFAULT 0,
		max_access TEXT NOT NULL DEFAULT 'workspace',
		avatar_color TEXT NOT NULL DEFAULT 'slate',
		model_json TEXT,
		revision INTEGER NOT NULL DEFAULT 1
	);

	CREATE TABLE IF NOT EXISTS worker_sessions (
		id TEXT PRIMARY KEY,
		room_id TEXT NOT NULL,
		member_id TEXT NOT NULL,
		member_name TEXT NOT NULL,
		runtime TEXT NOT NULL,
		model TEXT NOT NULL,
		access_level TEXT NOT NULL,
		native_session_id TEXT,
		status TEXT NOT NULL,
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_workers_room ON worker_sessions(room_id);

	CREATE TABLE IF NOT EXISTS event_log (
		seq INTEGER PRIMARY KEY AUTOINCREMENT,
		timestamp TEXT NOT NULL,
		room_id TEXT,
		event_type TEXT NOT NULL,
		payload_json TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_events_room ON event_log(room_id, seq);

	CREATE TABLE IF NOT EXISTS artifacts (
		id TEXT PRIMARY KEY,
		room_id TEXT NOT NULL,
		name TEXT NOT NULL,
		latest_version INTEGER NOT NULL,
		latest_author TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		UNIQUE(room_id, name)
	);
	CREATE INDEX IF NOT EXISTS idx_artifacts_room ON artifacts(room_id);

	CREATE TABLE IF NOT EXISTS artifact_versions (
		id TEXT PRIMARY KEY,
		artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
		version INTEGER NOT NULL,
		content TEXT NOT NULL,
		author TEXT NOT NULL,
		change_summary TEXT,
		created_at TEXT NOT NULL,
		UNIQUE(artifact_id, version)
	);

	CREATE TABLE IF NOT EXISTS human_gates (
		id TEXT PRIMARY KEY,
		room_id TEXT NOT NULL,
		worker_id TEXT,
		kind TEXT NOT NULL,
		title TEXT NOT NULL,
		summary TEXT NOT NULL,
		artifact_refs_json TEXT NOT NULL,
		options_json TEXT NOT NULL,
		metadata_json TEXT,
		status TEXT NOT NULL,
		decision_option TEXT,
		decision_comment TEXT,
		version INTEGER NOT NULL,
		created_at TEXT NOT NULL,
		resolved_at TEXT
	);
	CREATE INDEX IF NOT EXISTS idx_gates_room ON human_gates(room_id);

	CREATE TABLE IF NOT EXISTS attachments (
		id TEXT PRIMARY KEY,
		room_id TEXT NOT NULL,
		name TEXT NOT NULL,
		mime TEXT NOT NULL,
		size INTEGER NOT NULL,
		is_image INTEGER NOT NULL,
		rel_path TEXT NOT NULL,
		created_at TEXT NOT NULL
	);

	CREATE TABLE IF NOT EXISTS allow_patterns (
		id TEXT PRIMARY KEY,
		room_id TEXT NOT NULL,
		pattern TEXT NOT NULL,
		created_at TEXT NOT NULL,
		UNIQUE(room_id, pattern)
	);

	CREATE TABLE IF NOT EXISTS app_kv (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
	);

	CREATE TABLE IF NOT EXISTS client_receipts (
		room_id TEXT NOT NULL,
		client_message_id TEXT NOT NULL,
		event_id TEXT NOT NULL DEFAULT '',
		seq INTEGER NOT NULL DEFAULT 0,
		status TEXT NOT NULL DEFAULT 'pending',
		created_at TEXT NOT NULL,
		PRIMARY KEY (room_id, client_message_id)
	);
	`
	if _, err := s.db.Exec(schema); err != nil {
		return fmt.Errorf("migrate schema: %w", err)
	}
	return s.seedDefaultMembers()
}

func (s *Store) seedDefaultMembers() error {
	defaults := []protocol.Member{
		{
			ID:          uuid.NewString(),
			Name:        "Lila",
			RoleLabel:   "主助理",
			Prompt:      "你是项目群聊的主助理。负责先读懂上下文、拆解任务、跟进进度、在外部动作前征求确认，并在需要时通过 lila MCP 协调 Antigravity 或 Codex。回复简洁自然，不废话。",
			Lead:        true,
			MaxAccess:   protocol.AccessWorkspace,
			AvatarColor: "teal",
			Revision:    1,
		},
		{
			ID:          uuid.NewString(),
			Name:        "Antigravity",
			RoleLabel:   "方案",
			Prompt:      "你负责架构设计、方案推演、技术权衡与 .md 方案文档撰写。用清晰的对比和推荐方案帮助决策，不擅自修改代码。",
			Lead:        false,
			MaxAccess:   protocol.AccessReadOnly,
			AvatarColor: "bronze",
			Revision:    1,
		},
		{
			ID:          uuid.NewString(),
			Name:        "Codex",
			RoleLabel:   "实现",
			Prompt:      "你负责工程实现、代码编写、重构与测试验证。遵循项目 .lila/rules.md 约束，完成后简明汇报改动、测试结果与分支状态。",
			Lead:        false,
			MaxAccess:   protocol.AccessWorkspace,
			AvatarColor: "plum",
			Revision:    1,
		},
	}
	for _, m := range defaults {
		var exists bool
		if err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM members WHERE name = ?)", m.Name).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			if _, err := s.db.Exec(
				`INSERT INTO members (id, name, role_label, prompt, lead, max_access, avatar_color, revision)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
				m.ID, m.Name, m.RoleLabel, m.Prompt, boolToInt(m.Lead), string(m.MaxAccess), m.AvatarColor, m.Revision,
			); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) ReconcileAfterRestart() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.Exec(
		`UPDATE worker_sessions SET status = ?, updated_at = ?
		 WHERE status IN ('starting', 'running', 'waiting_approval', 'idle')`,
		string(protocol.WorkerClosed), now,
	)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(
		`UPDATE human_gates
		 SET status = ?, decision_comment = COALESCE(decision_comment, 'Daemon restarted before approval'),
		     version = version + 1, resolved_at = ?
		 WHERE kind = ? AND status = ?`,
		string(protocol.GateCancelled), now, string(protocol.GatePermissionApproval), string(protocol.GatePending),
	)
	return err
}

func (s *Store) EnsurePersonalLilaRoom(rootPath string) (protocol.Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var p protocol.Project
	var created, updated string
	var overview, managed int
	err := s.db.QueryRow(
		`SELECT id, name, root_path, chat_id, overview, managed, created_at, updated_at
		 FROM projects WHERE overview = 1 LIMIT 1`,
	).Scan(&p.ID, &p.Name, &p.RootPath, &p.ChatID, &overview, &managed, &created, &updated)
	if err == nil {
		p.Overview = overview != 0
		p.Managed = managed != 0
		p.CreatedAt = parseTime(created)
		p.UpdatedAt = parseTime(updated)
		return p, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return p, err
	}

	_ = os.MkdirAll(rootPath, 0o755)
	now := time.Now().UTC()
	p = protocol.Project{
		ID:        uuid.NewString(),
		Name:      "Lila",
		RootPath:  rootPath,
		ChatID:    uuid.NewString(),
		Overview:  true,
		Managed:   true,
		CreatedAt: now,
		UpdatedAt: now,
	}
	_, err = s.db.Exec(
		`INSERT INTO projects (id, name, root_path, chat_id, overview, managed, created_at, updated_at)
		 VALUES (?, ?, ?, ?, 1, 1, ?, ?)`,
		p.ID, p.Name, p.RootPath, p.ChatID, now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano),
	)
	return p, err
}

func (s *Store) InsertProject(name, rootPath string, managed bool) (protocol.Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var exists bool
	if err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM projects WHERE root_path = ?)", rootPath).Scan(&exists); err != nil {
		return protocol.Project{}, err
	}
	if exists {
		return protocol.Project{}, errors.New("这个目录已关联项目，请选择其他目录")
	}

	now := time.Now().UTC()
	p := protocol.Project{
		ID:        uuid.NewString(),
		Name:      name,
		RootPath:  rootPath,
		ChatID:    uuid.NewString(),
		Overview:  false,
		Managed:   managed,
		CreatedAt: now,
		UpdatedAt: now,
	}
	_, err := s.db.Exec(
		`INSERT INTO projects (id, name, root_path, chat_id, overview, managed, created_at, updated_at)
		 VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
		p.ID, p.Name, p.RootPath, p.ChatID, boolToInt(managed),
		now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano),
	)
	return p, err
}

func (s *Store) ListProjects() ([]protocol.Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.db.Query(
		`SELECT id, name, root_path, chat_id, overview, managed, created_at, updated_at
		 FROM projects ORDER BY overview DESC, updated_at DESC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]protocol.Project, 0)
	for rows.Next() {
		var p protocol.Project
		var ov, mg int
		var created, updated string
		if err := rows.Scan(&p.ID, &p.Name, &p.RootPath, &p.ChatID, &ov, &mg, &created, &updated); err != nil {
			return nil, err
		}
		p.Overview = ov != 0
		p.Managed = mg != 0
		p.CreatedAt = parseTime(created)
		p.UpdatedAt = parseTime(updated)
		out = append(out, p)
	}
	for i := range out {
		out[i].AsanaProject, _ = s.getKVLocked(fmt.Sprintf("project.%s.asana_project", out[i].ID))
		out[i].PreferredIDE, _ = s.getKVLocked(fmt.Sprintf("project.%s.preferred_ide", out[i].ID))
	}
	return out, nil
}

func (s *Store) GetProject(id string) (*protocol.Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getProjectByWhereLocked("id = ?", id)
}

func (s *Store) GetProjectByRoom(roomID string) (*protocol.Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getProjectByWhereLocked("chat_id = ?", roomID)
}

func (s *Store) getProjectByWhereLocked(where string, arg any) (*protocol.Project, error) {
	var p protocol.Project
	var ov, mg int
	var created, updated string
	err := s.db.QueryRow(
		`SELECT id, name, root_path, chat_id, overview, managed, created_at, updated_at
		 FROM projects WHERE `+where, arg,
	).Scan(&p.ID, &p.Name, &p.RootPath, &p.ChatID, &ov, &mg, &created, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	p.Overview = ov != 0
	p.Managed = mg != 0
	p.CreatedAt = parseTime(created)
	p.UpdatedAt = parseTime(updated)
	p.AsanaProject, _ = s.getKVLocked(fmt.Sprintf("project.%s.asana_project", p.ID))
	p.PreferredIDE, _ = s.getKVLocked(fmt.Sprintf("project.%s.preferred_ide", p.ID))
	return &p, nil
}

func (s *Store) RenameProject(id, name string) (*protocol.Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	clean := strings.TrimSpace(name)
	if clean == "" {
		return nil, errors.New("项目名称不能为空")
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	res, err := s.db.Exec("UPDATE projects SET name = ?, updated_at = ? WHERE id = ? AND overview = 0", clean, now, id)
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, errors.New("项目不存在或不可重命名")
	}
	return s.getProjectByWhereLocked("id = ?", id)
}

func (s *Store) DeleteProject(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var chatID string
	var overview int
	if err := s.db.QueryRow("SELECT chat_id, overview FROM projects WHERE id = ?", id).Scan(&chatID, &overview); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return errors.New("项目不存在")
		}
		return err
	}
	if overview != 0 {
		return errors.New("个人助理 Lila 不可删除")
	}
	_, _ = s.db.Exec("DELETE FROM app_kv WHERE key = ?", "threads."+chatID)
	_, _ = s.db.Exec("DELETE FROM worker_sessions WHERE room_id = ?", chatID)
	_, _ = s.db.Exec("DELETE FROM artifacts WHERE room_id = ?", chatID)
	_, _ = s.db.Exec("DELETE FROM human_gates WHERE room_id = ?", chatID)
	_, _ = s.db.Exec("DELETE FROM event_log WHERE room_id = ?", chatID)
	_, _ = s.db.Exec("DELETE FROM attachments WHERE room_id = ?", chatID)
	_, _ = s.db.Exec("DELETE FROM allow_patterns WHERE room_id = ?", chatID)
	_, err := s.db.Exec("DELETE FROM projects WHERE id = ?", id)
	return err
}

func (s *Store) ListMembers() ([]protocol.Member, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.db.Query(
		`SELECT id, name, role_label, prompt, lead, max_access, avatar_color, model_json, revision
		 FROM members ORDER BY lead DESC, rowid ASC`,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]protocol.Member, 0)
	for rows.Next() {
		var m protocol.Member
		var lead int
		var access string
		var modelJSON sql.NullString
		if err := rows.Scan(&m.ID, &m.Name, &m.RoleLabel, &m.Prompt, &lead, &access, &m.AvatarColor, &modelJSON, &m.Revision); err != nil {
			return nil, err
		}
		m.Lead = lead != 0
		m.MaxAccess = protocol.AccessLevel(access)
		if modelJSON.Valid && strings.TrimSpace(modelJSON.String) != "" {
			var mm protocol.MemberModel
			if json.Unmarshal([]byte(modelJSON.String), &mm) == nil {
				m.Model = &mm
			}
		}
		out = append(out, m)
	}
	return out, nil
}

// --- Workers ---

func (s *Store) CreateWorker(w protocol.WorkerSession) (protocol.WorkerSession, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if w.ID == "" {
		w.ID = uuid.NewString()
	}
	now := time.Now().UTC()
	w.CreatedAt = now
	w.UpdatedAt = now
	_, err := s.db.Exec(
		`INSERT INTO worker_sessions (id, room_id, member_id, member_name, runtime, model, access_level, native_session_id, status, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		w.ID, w.RoomID, w.MemberID, w.MemberName, string(w.Runtime), w.Model, string(w.AccessLevel),
		w.NativeSessionID, string(w.Status), now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano),
	)
	return w, err
}

func (s *Store) UpdateWorkerStatus(workerID string, status protocol.WorkerStatus, nativeSessionID *string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if nativeSessionID != nil {
		_, err := s.db.Exec(
			"UPDATE worker_sessions SET status = ?, native_session_id = ?, updated_at = ? WHERE id = ?",
			string(status), *nativeSessionID, now, workerID,
		)
		return err
	}
	_, err := s.db.Exec(
		"UPDATE worker_sessions SET status = ?, updated_at = ? WHERE id = ?",
		string(status), now, workerID,
	)
	return err
}

func (s *Store) ClearRoomWorkerSessions(roomID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := s.db.Exec(
		"UPDATE worker_sessions SET native_session_id = '', status = ?, updated_at = ? WHERE room_id = ?",
		string(protocol.WorkerClosed), now, roomID,
	)
	return err
}

func (s *Store) ListWorkers(roomID string) ([]protocol.WorkerSession, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(
		`SELECT id, room_id, member_id, member_name, runtime, model, access_level, COALESCE(native_session_id,''), status, created_at, updated_at
		 FROM worker_sessions WHERE room_id = ? ORDER BY created_at ASC`, roomID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]protocol.WorkerSession, 0)
	for rows.Next() {
		var w protocol.WorkerSession
		var rt, acc, st, cr, up string
		if err := rows.Scan(&w.ID, &w.RoomID, &w.MemberID, &w.MemberName, &rt, &w.Model, &acc, &w.NativeSessionID, &st, &cr, &up); err != nil {
			return nil, err
		}
		w.Runtime = protocol.RuntimeKind(rt)
		w.AccessLevel = protocol.AccessLevel(acc)
		w.Status = protocol.WorkerStatus(st)
		w.CreatedAt = parseTime(cr)
		w.UpdatedAt = parseTime(up)
		out = append(out, w)
	}
	return out, nil
}

func (s *Store) RoomActivity() (map[string]protocol.WorkerStatus, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query("SELECT room_id, status FROM worker_sessions ORDER BY updated_at DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]protocol.WorkerStatus)
	for rows.Next() {
		var rid, st string
		if err := rows.Scan(&rid, &st); err != nil {
			return nil, err
		}
		ws := protocol.WorkerStatus(st)
		prev, ok := out[rid]
		if !ok || ws == protocol.WorkerRunning || ws == protocol.WorkerStarting || ws == protocol.WorkerWaitingApproval {
			if prev != protocol.WorkerRunning && prev != protocol.WorkerWaitingApproval {
				out[rid] = ws
			}
		}
	}
	return out, nil
}

// --- Events & Transcript ---

func (s *Store) AppendEvent(roomID, eventType string, payload any) (protocol.EventEnvelope, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	raw, err := json.Marshal(payload)
	if err != nil {
		return protocol.EventEnvelope{}, err
	}
	now := time.Now().UTC()
	res, err := s.db.Exec(
		"INSERT INTO event_log (timestamp, room_id, event_type, payload_json) VALUES (?, ?, ?, ?)",
		now.Format(time.RFC3339Nano), roomID, eventType, string(raw),
	)
	if err != nil {
		return protocol.EventEnvelope{}, err
	}
	seq, _ := res.LastInsertId()
	if roomID != "" {
		_, _ = s.db.Exec("UPDATE projects SET updated_at = ? WHERE chat_id = ?", now.Format(time.RFC3339Nano), roomID)
	}
	return protocol.EventEnvelope{
		Seq:       seq,
		Timestamp: now,
		RoomID:    roomID,
		Type:      eventType,
		Payload:   raw,
	}, nil
}

func (s *Store) LatestSeq() (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var seq sql.NullInt64
	if err := s.db.QueryRow("SELECT MAX(seq) FROM event_log").Scan(&seq); err != nil {
		return 0, err
	}
	if seq.Valid {
		return seq.Int64, nil
	}
	return 0, nil
}

func (s *Store) ListEventsAfter(afterSeq int64, roomID string, limit int) ([]protocol.EventEnvelope, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	var rows *sql.Rows
	var err error
	if roomID != "" {
		rows, err = s.db.Query(
			"SELECT seq, timestamp, COALESCE(room_id,''), event_type, payload_json FROM event_log WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
			roomID, afterSeq, limit,
		)
	} else {
		rows, err = s.db.Query(
			"SELECT seq, timestamp, COALESCE(room_id,''), event_type, payload_json FROM event_log WHERE seq > ? ORDER BY seq ASC LIMIT ?",
			afterSeq, limit,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]protocol.EventEnvelope, 0)
	for rows.Next() {
		var env protocol.EventEnvelope
		var ts, raw string
		if err := rows.Scan(&env.Seq, &ts, &env.RoomID, &env.Type, &raw); err != nil {
			return nil, err
		}
		env.Timestamp = parseTime(ts)
		env.Payload = json.RawMessage(raw)
		out = append(out, env)
	}
	return out, nil
}

func (s *Store) ListTranscript(roomID string) ([]protocol.TranscriptEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.db.Query(
		"SELECT seq, timestamp, event_type, payload_json FROM event_log WHERE room_id = ? ORDER BY seq ASC",
		roomID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	entries := make([]protocol.TranscriptEntry, 0)
	topic := ""
	lastMsgIdxByWorker := make(map[string]int)

	for rows.Next() {
		var seq int64
		var tsStr, evType, raw string
		if err := rows.Scan(&seq, &tsStr, &evType, &raw); err != nil {
			return nil, err
		}
		ts := parseTime(tsStr)

		switch evType {
		case "turn_page":
			topic = ""
			var p struct {
				Summary string `json:"summary"`
			}
			_ = json.Unmarshal([]byte(raw), &p)
			label := strings.TrimSpace(p.Summary)
			if label == "" {
				label = "翻篇 · 保留原有记忆"
			} else {
				label = "翻篇 · 已存入记忆"
			}
			clear(lastMsgIdxByWorker)
			entries = append(entries, protocol.TranscriptEntry{
				ID:        fmt.Sprintf("ev-%d", seq),
				Seq:       seq,
				RoomID:    roomID,
				Author:    "系统",
				Role:      "system",
				Text:      label,
				EntryKind: "turn_page",
				CreatedAt: ts,
			})

		case "user_message":
			var p struct {
				Topic, Action string
				Text          string          `json:"text"`
				Metadata      json.RawMessage `json:"metadata"`
			}
			_ = json.Unmarshal([]byte(raw), &p)
			topic = p.Topic
			kind := "message"
			if p.Action == "compact" {
				kind = "compact"
			}
			clear(lastMsgIdxByWorker)
			entries = append(entries, protocol.TranscriptEntry{Topic: topic, ID: fmt.Sprintf("ev-%d", seq), Seq: seq, RoomID: roomID, Author: "你",
				Role:      "user",
				Text:      p.Text,
				EntryKind: kind,
				Metadata:  p.Metadata,
				CreatedAt: ts,
			})

		case "worker_message_delta":
			var p struct {
				WorkerID  string `json:"worker_id"`
				Author    string `json:"author"`
				Chunk     string `json:"chunk"`
				IsThought bool   `json:"is_thought"`
			}
			_ = json.Unmarshal([]byte(raw), &p)
			if idx, ok := lastMsgIdxByWorker[p.WorkerID]; ok &&
				idx < len(entries) &&
				entries[idx].Role == "assistant" &&
				entries[idx].IsThought == p.IsThought &&
				!entries[idx].IsTool &&
				!entries[idx].IsError {
				entries[idx].Text += p.Chunk
				entries[idx].Seq = seq
			} else {
				idx := len(entries)
				entries = append(entries, protocol.TranscriptEntry{
					ID:       fmt.Sprintf("ev-%d", seq),
					Seq:      seq,
					RoomID:   roomID,
					WorkerID: p.WorkerID,
					Author:   p.Author,
					Role:     "assistant", Topic: topic,
					Text:      p.Chunk,
					IsThought: p.IsThought,
					EntryKind: "message",
					CreatedAt: ts,
				})
				lastMsgIdxByWorker[p.WorkerID] = idx
			}

		case "worker_tool_activity":
			var p struct {
				WorkerID   string `json:"worker_id"`
				Author     string `json:"author"`
				ToolCallID string `json:"tool_call_id"`
				Label      string `json:"label"`
				Detail     string `json:"detail"`
				Status     string `json:"status"`
			}
			_ = json.Unmarshal([]byte(raw), &p)
			delete(lastMsgIdxByWorker, p.WorkerID)
			entries = append(entries, protocol.TranscriptEntry{
				ID:         fmt.Sprintf("ev-%d", seq),
				Seq:        seq,
				RoomID:     roomID,
				WorkerID:   p.WorkerID,
				Author:     p.Author,
				Role:       "tool",
				Text:       p.Label,
				IsTool:     true,
				ToolCallID: p.ToolCallID,
				ToolStatus: p.Status,
				ToolDetail: p.Detail,
				EntryKind:  "tool",
				CreatedAt:  ts,
			})

		case "worker_error":
			var p struct {
				WorkerID string `json:"worker_id"`
				Author   string `json:"author"`
				Message  string `json:"message"`
			}
			_ = json.Unmarshal([]byte(raw), &p)
			delete(lastMsgIdxByWorker, p.WorkerID)
			entries = append(entries, protocol.TranscriptEntry{
				ID:        fmt.Sprintf("ev-%d", seq),
				Seq:       seq,
				RoomID:    roomID,
				WorkerID:  p.WorkerID,
				Author:    p.Author,
				Role:      "error",
				Text:      p.Message,
				IsError:   true,
				EntryKind: "error",
				CreatedAt: ts,
			})

		case "worker_turn_completed":
			var p struct {
				WorkerID string `json:"worker_id"`
			}
			_ = json.Unmarshal([]byte(raw), &p)
			delete(lastMsgIdxByWorker, p.WorkerID)
		}
	}
	return entries, rows.Err()
}

// --- Artifacts ---

func (s *Store) WriteArtifact(roomID, name, content, author, summary string) (protocol.ArtifactVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	clean := strings.TrimSpace(name)
	if clean == "" || strings.Contains(clean, "/") || strings.Contains(clean, "\\") || strings.Contains(clean, "..") {
		return protocol.ArtifactVersion{}, fmt.Errorf("invalid artifact name: %s", name)
	}
	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339Nano)

	var artID string
	var latestVer int64
	err := s.db.QueryRow("SELECT id, latest_version FROM artifacts WHERE room_id = ? AND name = ?", roomID, clean).Scan(&artID, &latestVer)
	if errors.Is(err, sql.ErrNoRows) {
		artID = uuid.NewString()
		latestVer = 1
		if _, err := s.db.Exec(
			"INSERT INTO artifacts (id, room_id, name, latest_version, latest_author, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
			artID, roomID, clean, author, nowStr,
		); err != nil {
			return protocol.ArtifactVersion{}, err
		}
	} else if err != nil {
		return protocol.ArtifactVersion{}, err
	} else {
		latestVer++
		if _, err := s.db.Exec(
			"UPDATE artifacts SET latest_version = ?, latest_author = ?, updated_at = ? WHERE id = ?",
			latestVer, author, nowStr, artID,
		); err != nil {
			return protocol.ArtifactVersion{}, err
		}
	}

	ver := protocol.ArtifactVersion{
		ID:            uuid.NewString(),
		ArtifactID:    artID,
		Name:          clean,
		Version:       latestVer,
		Content:       content,
		Author:        author,
		ChangeSummary: summary,
		CreatedAt:     now,
	}
	_, err = s.db.Exec(
		"INSERT INTO artifact_versions (id, artifact_id, version, content, author, change_summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		ver.ID, ver.ArtifactID, ver.Version, ver.Content, ver.Author, ver.ChangeSummary, nowStr,
	)
	return ver, err
}

func (s *Store) ListArtifacts(roomID string) ([]protocol.ArtifactSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(
		"SELECT id, room_id, name, latest_version, latest_author, updated_at FROM artifacts WHERE room_id = ? ORDER BY updated_at DESC",
		roomID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]protocol.ArtifactSummary, 0)
	for rows.Next() {
		var a protocol.ArtifactSummary
		var up string
		if err := rows.Scan(&a.ID, &a.RoomID, &a.Name, &a.LatestVersion, &a.LatestAuthor, &up); err != nil {
			return nil, err
		}
		a.UpdatedAt = parseTime(up)
		out = append(out, a)
	}
	return out, nil
}

func (s *Store) ReadArtifact(roomID, name string, version int64) (*protocol.ArtifactVersion, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var artID string
	var latest int64
	err := s.db.QueryRow("SELECT id, latest_version FROM artifacts WHERE room_id = ? AND name = ?", roomID, name).Scan(&artID, &latest)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if version <= 0 {
		version = latest
	}
	var v protocol.ArtifactVersion
	var cs sql.NullString
	var cr string
	err = s.db.QueryRow(
		"SELECT id, artifact_id, version, content, author, change_summary, created_at FROM artifact_versions WHERE artifact_id = ? AND version = ?",
		artID, version,
	).Scan(&v.ID, &v.ArtifactID, &v.Version, &v.Content, &v.Author, &cs, &cr)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	v.Name = name
	v.ChangeSummary = cs.String
	v.CreatedAt = parseTime(cr)
	return &v, nil
}

func (s *Store) ListArtifactVersions(roomID, name string) ([]protocol.ArtifactVersionSummary, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	rows, err := s.db.Query(
		`SELECT v.version, v.author, COALESCE(v.change_summary,''), v.created_at
		 FROM artifact_versions v JOIN artifacts a ON a.id = v.artifact_id
		 WHERE a.room_id = ? AND a.name = ? ORDER BY v.version DESC`,
		roomID, name,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]protocol.ArtifactVersionSummary, 0)
	for rows.Next() {
		var item protocol.ArtifactVersionSummary
		var cr string
		if err := rows.Scan(&item.Version, &item.Author, &item.ChangeSummary, &cr); err != nil {
			return nil, err
		}
		item.CreatedAt = parseTime(cr)
		out = append(out, item)
	}
	return out, nil
}

// --- Human Gates ---

func (s *Store) CreateGate(g protocol.HumanGate) (protocol.HumanGate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if g.ID == "" {
		g.ID = uuid.NewString()
	}
	if g.Kind == "" {
		g.Kind = protocol.GateHumanReview
	}
	if g.ArtifactRefs == nil {
		g.ArtifactRefs = []string{}
	}
	if g.Options == nil {
		g.Options = []string{"确认执行", "取消"}
	}
	g.Status = protocol.GatePending
	g.Version = 1
	g.CreatedAt = time.Now().UTC()

	refsJSON, _ := json.Marshal(g.ArtifactRefs)
	optsJSON, _ := json.Marshal(g.Options)
	metaStr := ""
	if len(g.Metadata) > 0 {
		metaStr = string(g.Metadata)
	}
	_, err := s.db.Exec(
		`INSERT INTO human_gates (id, room_id, worker_id, kind, title, summary, artifact_refs_json, options_json, metadata_json, status, version, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
		g.ID, g.RoomID, g.WorkerID, string(g.Kind), g.Title, g.Summary,
		string(refsJSON), string(optsJSON), metaStr, string(g.Status), g.CreatedAt.Format(time.RFC3339Nano),
	)
	return g, err
}

func (s *Store) ListGates(roomID string, pendingOnly bool) ([]protocol.HumanGate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var where []string
	var args []any
	if roomID != "" {
		where = append(where, "room_id = ?")
		args = append(args, roomID)
	}
	if pendingOnly {
		where = append(where, "status = 'pending'")
	}
	q := `SELECT id, room_id, COALESCE(worker_id,''), kind, title, summary, artifact_refs_json, options_json, COALESCE(metadata_json,''), status, COALESCE(decision_option,''), COALESCE(decision_comment,''), version, created_at, resolved_at FROM human_gates`
	if len(where) > 0 {
		q += " WHERE " + strings.Join(where, " AND ")
	}
	q += " ORDER BY created_at DESC"
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]protocol.HumanGate, 0)
	for rows.Next() {
		g, err := scanGate(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, nil
}

func (s *Store) ResolveGate(gateID string, req protocol.ResolveGateRequest) (protocol.HumanGate, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	res, err := s.db.Exec(
		`UPDATE human_gates
		 SET status = ?, decision_option = ?, decision_comment = ?, version = version + 1, resolved_at = ?
		 WHERE id = ? AND version = ? AND status = 'pending'`,
		string(req.Status), req.DecisionOption, req.DecisionComment, now.Format(time.RFC3339Nano), gateID, req.ExpectedVersion,
	)
	if err != nil {
		return protocol.HumanGate{}, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return protocol.HumanGate{}, errors.New("确认项已处理或版本冲突")
	}
	row := s.db.QueryRow(
		`SELECT id, room_id, COALESCE(worker_id,''), kind, title, summary, artifact_refs_json, options_json, COALESCE(metadata_json,''), status, COALESCE(decision_option,''), COALESCE(decision_comment,''), version, created_at, resolved_at FROM human_gates WHERE id = ?`,
		gateID,
	)
	return scanGateRow(row)
}

// --- Attachments ---

func (s *Store) InsertAttachment(att protocol.AttachmentRef, relPath string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		`INSERT INTO attachments (id, room_id, name, mime, size, is_image, rel_path, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		att.ID, att.RoomID, att.Name, att.Mime, att.Size, boolToInt(att.IsImage), relPath, time.Now().UTC().Format(time.RFC3339Nano),
	)
	return err
}

func (s *Store) GetAttachment(id string) (*protocol.AttachmentRef, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var att protocol.AttachmentRef
	var isImg int
	var rel string
	err := s.db.QueryRow(
		"SELECT id, room_id, name, mime, size, is_image, rel_path FROM attachments WHERE id = ?", id,
	).Scan(&att.ID, &att.RoomID, &att.Name, &att.Mime, &att.Size, &isImg, &rel)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, "", nil
	}
	if err != nil {
		return nil, "", err
	}
	att.IsImage = isImg != 0
	return &att, rel, nil
}

// --- Allow Patterns ---

func (s *Store) AddAllowPattern(roomID, pattern string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		"INSERT OR IGNORE INTO allow_patterns (id, room_id, pattern, created_at) VALUES (?, ?, ?, ?)",
		uuid.NewString(), roomID, pattern, time.Now().UTC().Format(time.RFC3339Nano),
	)
	return err
}

func (s *Store) HasAllowPattern(roomID, pattern string) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var ok bool
	err := s.db.QueryRow("SELECT EXISTS(SELECT 1 FROM allow_patterns WHERE room_id = ? AND pattern = ?)", roomID, pattern).Scan(&ok)
	return ok, err
}

// --- KV ---

func (s *Store) GetKV(key string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.getKVLocked(key)
}

func (s *Store) getKVLocked(key string) (string, error) {
	var val string
	err := s.db.QueryRow("SELECT value FROM app_kv WHERE key = ?", key).Scan(&val)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return val, err
}

func (s *Store) SetKV(key, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec("INSERT OR REPLACE INTO app_kv (key, value) VALUES (?, ?)", key, value)
	return err
}

// --- Client Message Idempotency Receipts ---

func (s *Store) ClaimClientMessage(roomID, clientMsgID string) (*protocol.ClientMessageReceipt, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var eventID, status, created string
	var seq int64
	err := s.db.QueryRow(
		`SELECT event_id, seq, status, created_at FROM client_receipts WHERE room_id = ? AND client_message_id = ?`,
		roomID, clientMsgID,
	).Scan(&eventID, &seq, &status, &created)
	if err == nil {
		return &protocol.ClientMessageReceipt{
			OK:              true,
			Accepted:        true,
			Duplicate:       true,
			RoomID:          roomID,
			ClientMessageID: clientMsgID,
			EventID:         eventID,
			Seq:             seq,
			CreatedAt:       parseTime(created),
		}, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}

	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err = s.db.Exec(
		`INSERT INTO client_receipts(room_id, client_message_id, event_id, seq, status, created_at) VALUES(?, ?, '', 0, 'pending', ?)`,
		roomID, clientMsgID, now,
	)
	if err != nil {
		return nil, false, err
	}
	return nil, true, nil
}

func (s *Store) CompleteClientReceipt(roomID, clientMsgID, eventID string, seq int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		`UPDATE client_receipts SET event_id = ?, seq = ?, status = 'accepted' WHERE room_id = ? AND client_message_id = ?`,
		eventID, seq, roomID, clientMsgID,
	)
	return err
}

func (s *Store) ReleaseClientReceipt(roomID, clientMsgID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec(
		`DELETE FROM client_receipts WHERE room_id = ? AND client_message_id = ? AND status = 'pending'`,
		roomID, clientMsgID,
	)
	return err
}

func (s *Store) GetClientReceipt(roomID, clientMsgID string) (*protocol.ClientMessageReceipt, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var eventID, status, created string
	var seq int64
	err := s.db.QueryRow(
		`SELECT event_id, seq, status, created_at FROM client_receipts WHERE room_id = ? AND client_message_id = ?`,
		roomID, clientMsgID,
	).Scan(&eventID, &seq, &status, &created)
	if errors.Is(err, sql.ErrNoRows) {
		return &protocol.ClientMessageReceipt{
			OK:              true,
			Accepted:        false,
			RoomID:          roomID,
			ClientMessageID: clientMsgID,
		}, nil
	}
	if err != nil {
		return nil, err
	}
	return &protocol.ClientMessageReceipt{
		OK:              true,
		Accepted:        status == "accepted" || status == "pending",
		RoomID:          roomID,
		ClientMessageID: clientMsgID,
		EventID:         eventID,
		Seq:             seq,
		CreatedAt:       parseTime(created),
	}, nil
}

// --- helpers ---

type scanner interface {
	Scan(dest ...any) error
}

func scanGate(rows *sql.Rows) (protocol.HumanGate, error) {
	return scanGateRow(rows)
}

func scanGateRow(r scanner) (protocol.HumanGate, error) {
	var g protocol.HumanGate
	var kind, refsJSON, optsJSON, metaStr, status, cr string
	var resAt sql.NullString
	if err := r.Scan(
		&g.ID, &g.RoomID, &g.WorkerID, &kind, &g.Title, &g.Summary,
		&refsJSON, &optsJSON, &metaStr, &status, &g.DecisionOption, &g.DecisionComment,
		&g.Version, &cr, &resAt,
	); err != nil {
		return g, err
	}
	g.Kind = protocol.GateKind(kind)
	g.Status = protocol.GateStatus(status)
	_ = json.Unmarshal([]byte(refsJSON), &g.ArtifactRefs)
	_ = json.Unmarshal([]byte(optsJSON), &g.Options)
	if metaStr != "" {
		g.Metadata = json.RawMessage(metaStr)
	}
	g.CreatedAt = parseTime(cr)
	if resAt.Valid && resAt.String != "" {
		t := parseTime(resAt.String)
		g.ResolvedAt = &t
	}
	return g, nil
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func parseTime(s string) time.Time {
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t
	}
	return time.Now().UTC()
}
