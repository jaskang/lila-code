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

	CREATE INDEX IF NOT EXISTS idx_task_completed ON event_log(seq) WHERE event_type='task_completed';
	CREATE TABLE IF NOT EXISTS client_receipts (
		room_id TEXT NOT NULL,
		client_message_id TEXT NOT NULL,
		intent TEXT NOT NULL DEFAULT '',
		event_id TEXT NOT NULL DEFAULT '',
		seq INTEGER NOT NULL DEFAULT 0,
		status TEXT NOT NULL DEFAULT 'pending',
		created_at TEXT NOT NULL,
		PRIMARY KEY (room_id, client_message_id)
	);

	CREATE TABLE IF NOT EXISTS active_work (
		room_id TEXT NOT NULL,
		topic TEXT NOT NULL,
		state_json TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		PRIMARY KEY (room_id, topic)
	);

	CREATE TABLE IF NOT EXISTS transcript_entries (
		id TEXT PRIMARY KEY,
		room_id TEXT NOT NULL,
		first_seq INTEGER NOT NULL,
		seq INTEGER NOT NULL,
		worker_id TEXT NOT NULL DEFAULT '',
		author TEXT NOT NULL,
		role TEXT NOT NULL,
		topic TEXT NOT NULL DEFAULT '',
		text TEXT NOT NULL,
		is_thought INTEGER NOT NULL DEFAULT 0,
		is_tool INTEGER NOT NULL DEFAULT 0,
		is_error INTEGER NOT NULL DEFAULT 0,
		tool_call_id TEXT NOT NULL DEFAULT '',
		tool_status TEXT NOT NULL DEFAULT '',
		tool_detail TEXT NOT NULL DEFAULT '',
		entry_kind TEXT NOT NULL DEFAULT 'message',
		metadata_json TEXT,
		created_at TEXT NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_transcript_room_first_seq ON transcript_entries(room_id, first_seq);
	CREATE INDEX IF NOT EXISTS idx_transcript_room_seq ON transcript_entries(room_id, seq);

	CREATE TABLE IF NOT EXISTS transcript_index_state (
		room_id TEXT PRIMARY KEY,
		last_seq INTEGER NOT NULL DEFAULT 0,
		current_topic TEXT NOT NULL DEFAULT '',
		worker_open_json TEXT NOT NULL DEFAULT '{}'
	);
	`
	if _, err := s.db.Exec(schema); err != nil {
		return fmt.Errorf("migrate schema: %w", err)
	}
	var hasIntent int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM pragma_table_info('client_receipts') WHERE name='intent'").Scan(&hasIntent); err != nil {
		return err
	}
	if hasIntent == 0 {
		if _, err := s.db.Exec("ALTER TABLE client_receipts ADD COLUMN intent TEXT NOT NULL DEFAULT ''"); err != nil {
			return err
		}
	}
	var hasTopic int
	if err := s.db.QueryRow("SELECT COUNT(*) FROM pragma_table_info('active_work') WHERE name='topic'").Scan(&hasTopic); err != nil {
		return err
	}
	if hasTopic == 0 {
		tx, err := s.db.Begin()
		if err != nil {
			return err
		}
		defer tx.Rollback()
		if _, err = tx.Exec(`ALTER TABLE active_work RENAME TO legacy_work;
 CREATE TABLE active_work(room_id TEXT NOT NULL,topic TEXT NOT NULL,state_json TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(room_id,topic));
 INSERT INTO active_work SELECT room_id,'',state_json,updated_at FROM legacy_work;
 DROP TABLE legacy_work`); err != nil {
			return err
		}
		if err = tx.Commit(); err != nil {
			return err
		}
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
	// Pending reservations are safe to release only before dispatch. Recover older
	// builds that committed the user event separately from the receipt.
	if _, err := s.db.Exec(`UPDATE client_receipts AS c SET seq=coalesce((
 SELECT seq FROM event_log WHERE room_id=c.room_id AND event_type='user_message'
 AND json_extract(payload_json, '$.metadata.client_message_id')=c.client_message_id LIMIT 1),0)
 WHERE status='pending';
 UPDATE client_receipts SET event_id='ev-'||seq,status='accepted' WHERE status='pending' AND seq>0;
 DELETE FROM client_receipts WHERE status='pending';
 UPDATE client_receipts SET status='unknown' WHERE status='dispatching';
 UPDATE active_work SET state_json=json_set(state_json,'$.status','interrupted','$.waiting_on','','$.in_progress','')
 WHERE json_extract(state_json,'$.status') IN ('in_progress','waiting_user')`); err != nil {
		return err
	}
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
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("DELETE FROM app_kv WHERE key = ?", "threads."+chatID); err != nil {
		return err
	}
	for _, table := range []string{"worker_sessions", "artifacts", "human_gates", "event_log", "attachments", "allow_patterns", "client_receipts", "active_work", "transcript_entries", "transcript_index_state"} {
		if _, err = tx.Exec("DELETE FROM "+table+" WHERE room_id = ?", chatID); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("DELETE FROM projects WHERE id = ?", id); err != nil {
		return err
	}
	return tx.Commit()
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

	return appendEvent(s.db, roomID, eventType, payload)
}

func (s *Store) AcceptMessage(roomID, cid string, payload any) (protocol.EventEnvelope, error) {
	if cid == "" {
		return s.AppendEvent(roomID, "user_message", payload)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tx, err := s.db.Begin()
	if err != nil {
		return protocol.EventEnvelope{}, err
	}
	defer tx.Rollback()
	env, err := appendEvent(tx, roomID, "user_message", payload)
	if err != nil {
		return env, err
	}
	r, err := tx.Exec("UPDATE client_receipts SET status='accepted',event_id=?,seq=? WHERE room_id=? AND client_message_id=? AND status IN ('pending','dispatching')", fmt.Sprintf("ev-%d", env.Seq), env.Seq, roomID, cid)
	if err != nil {
		return env, err
	}
	if n, _ := r.RowsAffected(); n != 1 {
		return env, errors.New("消息占位已失效")
	}
	return env, tx.Commit()
}

// Steer may reach a running engine even when the transport loses its response.
func (s *Store) MarkDispatching(room, cid string) error {
	if cid == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r, err := s.db.Exec("UPDATE client_receipts SET status='dispatching' WHERE room_id=? AND client_message_id=? AND status='pending'", room, cid)
	if err != nil {
		return err
	}
	if n, _ := r.RowsAffected(); n != 1 {
		return errors.New("消息占位已失效")
	}
	return nil
}
func appendEvent(db interface {
	Exec(string, ...any) (sql.Result, error)
}, roomID, eventType string, payload any) (protocol.EventEnvelope, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return protocol.EventEnvelope{}, err
	}
	now := time.Now().UTC()
	res, err := db.Exec(
		"INSERT INTO event_log (timestamp, room_id, event_type, payload_json) VALUES (?, ?, ?, ?)",
		now.Format(time.RFC3339Nano), roomID, eventType, string(raw),
	)
	if err != nil {
		return protocol.EventEnvelope{}, err
	}
	seq, _ := res.LastInsertId()
	if roomID != "" {
		_, _ = db.Exec("UPDATE projects SET updated_at = ? WHERE chat_id = ?", now.Format(time.RFC3339Nano), roomID)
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

type openWorkerEntry struct {
	ID        string `json:"id"`
	IsThought bool   `json:"is_thought"`
}

// syncTranscriptIndexLocked incrementally folds only event_log rows with seq > last_seq
// into the materialized transcript_entries table in a single transaction.
// Subsequent reads, pagination windows, and cursor queries run in O(window) instead of
// replaying the entire room history from seq 0.
func (s *Store) syncTranscriptIndexLocked(roomID string) error {
	var lastSeq int64
	var topic, openJSON string
	err := s.db.QueryRow(
		"SELECT last_seq, current_topic, worker_open_json FROM transcript_index_state WHERE room_id = ?",
		roomID,
	).Scan(&lastSeq, &topic, &openJSON)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	// Fast path: check if any new events exist for this room before opening a transaction.
	var nextSeq int64
	err = s.db.QueryRow(
		"SELECT seq FROM event_log WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT 1",
		roomID, lastSeq,
	).Scan(&nextSeq)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}

	workerOpen := make(map[string]openWorkerEntry)
	if openJSON != "" {
		_ = json.Unmarshal([]byte(openJSON), &workerOpen)
	}

	type rawEv struct {
		seq    int64
		tsStr  string
		evType string
		raw    string
	}
	rows, err := s.db.Query(
		"SELECT seq, timestamp, event_type, payload_json FROM event_log WHERE room_id = ? AND seq > ? ORDER BY seq ASC",
		roomID, lastSeq,
	)
	if err != nil {
		return err
	}
	var events []rawEv
	for rows.Next() {
		var ev rawEv
		if err := rows.Scan(&ev.seq, &ev.tsStr, &ev.evType, &ev.raw); err != nil {
			rows.Close()
			return err
		}
		events = append(events, ev)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if len(events) == 0 {
		return nil
	}

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	insertStmt, err := tx.Prepare(`
		INSERT OR REPLACE INTO transcript_entries
		(id, room_id, first_seq, seq, worker_id, author, role, topic, text, is_thought, is_tool, is_error, tool_call_id, tool_status, tool_detail, entry_kind, metadata_json, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	if err != nil {
		return err
	}
	defer insertStmt.Close()

	appendDeltaStmt, err := tx.Prepare(`
		UPDATE transcript_entries SET text = text || ?, seq = ? WHERE id = ?
	`)
	if err != nil {
		return err
	}
	defer appendDeltaStmt.Close()

	maxSeq := lastSeq
	for _, ev := range events {
		if ev.seq > maxSeq {
			maxSeq = ev.seq
		}
		switch ev.evType {
		case "turn_page":
			topic = ""
			var p struct {
				Summary string `json:"summary"`
			}
			_ = json.Unmarshal([]byte(ev.raw), &p)
			label := strings.TrimSpace(p.Summary)
			if label == "" {
				label = "翻篇 · 保留原有记忆"
			} else {
				label = "翻篇 · 已存入记忆"
			}
			clear(workerOpen)
			if _, err := insertStmt.Exec(
				fmt.Sprintf("ev-%d", ev.seq), roomID, ev.seq, ev.seq, "", "系统", "system", "", label,
				0, 0, 0, "", "", "", "turn_page", "", ev.tsStr,
			); err != nil {
				return err
			}

		case "user_message":
			var p struct {
				Topic, Action string
				Text          string          `json:"text"`
				Metadata      json.RawMessage `json:"metadata"`
			}
			_ = json.Unmarshal([]byte(ev.raw), &p)
			topic = p.Topic
			kind := "message"
			if p.Action == "compact" {
				kind = "compact"
			}
			clear(workerOpen)
			metaStr := ""
			if len(p.Metadata) > 0 && string(p.Metadata) != "null" {
				metaStr = string(p.Metadata)
			}
			if _, err := insertStmt.Exec(
				fmt.Sprintf("ev-%d", ev.seq), roomID, ev.seq, ev.seq, "", "你", "user", topic, p.Text,
				0, 0, 0, "", "", "", kind, metaStr, ev.tsStr,
			); err != nil {
				return err
			}

		case "worker_message_delta":
			var p struct {
				WorkerID  string `json:"worker_id"`
				Author    string `json:"author"`
				Chunk     string `json:"chunk"`
				IsThought bool   `json:"is_thought"`
			}
			_ = json.Unmarshal([]byte(ev.raw), &p)
			if open, ok := workerOpen[p.WorkerID]; ok && open.IsThought == p.IsThought {
				if _, err := appendDeltaStmt.Exec(p.Chunk, ev.seq, open.ID); err != nil {
					return err
				}
			} else {
				id := fmt.Sprintf("ev-%d", ev.seq)
				if _, err := insertStmt.Exec(
					id, roomID, ev.seq, ev.seq, p.WorkerID, p.Author, "assistant", topic, p.Chunk,
					boolToInt(p.IsThought), 0, 0, "", "", "", "message", "", ev.tsStr,
				); err != nil {
					return err
				}
				workerOpen[p.WorkerID] = openWorkerEntry{ID: id, IsThought: p.IsThought}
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
			_ = json.Unmarshal([]byte(ev.raw), &p)
			delete(workerOpen, p.WorkerID)
			if _, err := insertStmt.Exec(
				fmt.Sprintf("ev-%d", ev.seq), roomID, ev.seq, ev.seq, p.WorkerID, p.Author, "tool", "", p.Label,
				0, 1, 0, p.ToolCallID, p.Status, p.Detail, "tool", "", ev.tsStr,
			); err != nil {
				return err
			}

		case "worker_error":
			var p struct {
				WorkerID string `json:"worker_id"`
				Author   string `json:"author"`
				Message  string `json:"message"`
			}
			_ = json.Unmarshal([]byte(ev.raw), &p)
			delete(workerOpen, p.WorkerID)
			if _, err := insertStmt.Exec(
				fmt.Sprintf("ev-%d", ev.seq), roomID, ev.seq, ev.seq, p.WorkerID, p.Author, "error", "", p.Message,
				0, 0, 1, "", "", "", "error", "", ev.tsStr,
			); err != nil {
				return err
			}

		case "worker_turn_completed":
			var p struct {
				WorkerID string `json:"worker_id"`
			}
			_ = json.Unmarshal([]byte(ev.raw), &p)
			delete(workerOpen, p.WorkerID)
		}
	}

	nextOpenBytes, _ := json.Marshal(workerOpen)
	if _, err := tx.Exec(
		`INSERT INTO transcript_index_state (room_id, last_seq, current_topic, worker_open_json) VALUES (?, ?, ?, ?)
		 ON CONFLICT(room_id) DO UPDATE SET last_seq = excluded.last_seq, current_topic = excluded.current_topic, worker_open_json = excluded.worker_open_json`,
		roomID, maxSeq, topic, string(nextOpenBytes),
	); err != nil {
		return err
	}
	return tx.Commit()
}

func scanTranscriptEntry(r scanner) (protocol.TranscriptEntry, int64, error) {
	var e protocol.TranscriptEntry
	var firstSeq int64
	var isThought, isTool, isError int
	var metaStr, createdStr string
	if err := r.Scan(
		&e.ID, &e.RoomID, &firstSeq, &e.Seq, &e.WorkerID, &e.Author, &e.Role, &e.Topic, &e.Text,
		&isThought, &isTool, &isError, &e.ToolCallID, &e.ToolStatus, &e.ToolDetail, &e.EntryKind,
		&metaStr, &createdStr,
	); err != nil {
		return e, 0, err
	}
	e.IsThought = isThought != 0
	e.IsTool = isTool != 0
	e.IsError = isError != 0
	if metaStr != "" {
		e.Metadata = json.RawMessage(metaStr)
	}
	e.CreatedAt = parseTime(createdStr)
	return e, firstSeq, nil
}

const transcriptSelectCols = `id, room_id, first_seq, seq, worker_id, author, role, topic, text, is_thought, is_tool, is_error, tool_call_id, tool_status, tool_detail, entry_kind, COALESCE(metadata_json,''), created_at`

func (s *Store) ListTranscript(roomID string) ([]protocol.TranscriptEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if err := s.syncTranscriptIndexLocked(roomID); err != nil {
		return nil, err
	}
	rows, err := s.db.Query(
		"SELECT "+transcriptSelectCols+" FROM transcript_entries WHERE room_id = ? ORDER BY first_seq ASC",
		roomID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	entries := make([]protocol.TranscriptEntry, 0)
	for rows.Next() {
		e, _, err := scanTranscriptEntry(rows)
		if err != nil {
			return nil, err
		}
		entries = append(entries, e)
	}
	return entries, rows.Err()
}

// ListTranscriptPage returns a bounded chronological window of transcript entries
// using the indexed first_seq cursor (`beforeSeq == 0` loads the latest page).
func (s *Store) ListTranscriptPage(roomID string, limit int, beforeSeq int64) (protocol.TranscriptPage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if limit <= 0 || limit > 500 {
		limit = 120
	}
	if err := s.syncTranscriptIndexLocked(roomID); err != nil {
		return protocol.TranscriptPage{}, err
	}

	var totalCount int
	_ = s.db.QueryRow("SELECT COUNT(*) FROM transcript_entries WHERE room_id = ?", roomID).Scan(&totalCount)

	var rows *sql.Rows
	var err error
	if beforeSeq > 0 {
		rows, err = s.db.Query(
			"SELECT "+transcriptSelectCols+" FROM transcript_entries WHERE room_id = ? AND first_seq < ? ORDER BY first_seq DESC LIMIT ?",
			roomID, beforeSeq, limit+1,
		)
	} else {
		rows, err = s.db.Query(
			"SELECT "+transcriptSelectCols+" FROM transcript_entries WHERE room_id = ? ORDER BY first_seq DESC LIMIT ?",
			roomID, limit+1,
		)
	}
	if err != nil {
		return protocol.TranscriptPage{}, err
	}
	defer rows.Close()

	entries := make([]protocol.TranscriptEntry, 0, limit)
	firstSeqs := make([]int64, 0, limit)
	hasMore := false
	for rows.Next() {
		e, fs, err := scanTranscriptEntry(rows)
		if err != nil {
			return protocol.TranscriptPage{}, err
		}
		if len(entries) == limit {
			hasMore = true
			break
		}
		entries = append(entries, e)
		firstSeqs = append(firstSeqs, fs)
	}
	if err := rows.Err(); err != nil {
		return protocol.TranscriptPage{}, err
	}

	// Reverse back to chronological ascending order
	for i, j := 0, len(entries)-1; i < j; i, j = i+1, j-1 {
		entries[i], entries[j] = entries[j], entries[i]
		firstSeqs[i], firstSeqs[j] = firstSeqs[j], firstSeqs[i]
	}
	var oldest int64
	if len(firstSeqs) > 0 {
		oldest = firstSeqs[0]
	}
	return protocol.TranscriptPage{
		Entries:    entries,
		HasMore:    hasMore,
		OldestSeq:  oldest,
		TotalCount: totalCount,
	}, nil
}

// ListTranscriptSince reads only recent indexed entries strictly after afterSeq
// (used by turnText so model context assembly stays O(window) on permanent chats).
func (s *Store) ListTranscriptSince(roomID string, afterSeq int64, limit int, topics ...string) ([]protocol.TranscriptEntry, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if limit <= 0 || limit > 1000 {
		limit = 240
	}
	if err := s.syncTranscriptIndexLocked(roomID); err != nil {
		return nil, err
	}
	query := "SELECT " + transcriptSelectCols + " FROM transcript_entries WHERE room_id = ? AND seq > ?"
	args := []any{roomID, afterSeq}
	if len(topics) > 0 {
		query += " AND (entry_kind='turn_page' OR (entry_kind='message' AND is_thought=0 AND topic=?))"
		args = append(args, topics[0])
	}
	rows, err := s.db.Query(query+" ORDER BY first_seq DESC LIMIT ?", append(args, limit)...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	entries := make([]protocol.TranscriptEntry, 0)
	for rows.Next() {
		e, _, err := scanTranscriptEntry(rows)
		if err != nil {
			return nil, err
		}
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i, j := 0, len(entries)-1; i < j; i, j = i+1, j-1 {
		entries[i], entries[j] = entries[j], entries[i]
	}
	return entries, nil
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

func (s *Store) ClaimClientMessage(roomID, clientMsgID string, fingerprints ...string) (*protocol.ClientMessageReceipt, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var eventID, status, created, previous string
	intent := ""
	if len(fingerprints) > 0 {
		intent = fingerprints[0]
	}
	var seq int64
	err := s.db.QueryRow(
		`SELECT event_id, seq, status, created_at, intent FROM client_receipts WHERE room_id = ? AND client_message_id = ?`,
		roomID, clientMsgID,
	).Scan(&eventID, &seq, &status, &created, &previous)
	if err == nil {
		if intent != previous {
			return nil, false, errors.New("此消息 ID 已用于不同的发送内容")
		}
		if status != "accepted" {
			return nil, false, errors.New("消息尚未确认，请先核对发送结果")
		}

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
		`INSERT INTO client_receipts(room_id, client_message_id, event_id, seq, status, created_at,intent) VALUES(?, ?, '', 0, 'pending', ?,?)`,
		roomID, clientMsgID, now, intent,
	)
	if err != nil {
		return nil, false, err
	}
	return nil, true, nil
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
		Accepted:        status == "accepted",
		RoomID:          roomID,
		ClientMessageID: clientMsgID,
		EventID:         eventID,
		Seq:             seq,
		CreatedAt:       parseTime(created),
	}, nil
}

// --- Cross-Project Briefing Queries ---

func (s *Store) WorkerMemberNames(workerIDs []string) map[string]string {
	out := make(map[string]string, len(workerIDs))
	if len(workerIDs) == 0 {
		return out
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, id := range workerIDs {
		if id == "" {
			continue
		}
		var name string
		if err := s.db.QueryRow(`SELECT member_name FROM worker_sessions WHERE id = ?`, id).Scan(&name); err == nil && name != "" {
			out[id] = name
		}
	}
	return out
}

func (s *Store) ListRecentCompletions(limit int) ([]protocol.BriefingCompletedItem, error) {
	if limit <= 0 {
		limit = 6
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	rows, err := s.db.Query(`SELECT e.seq,e.timestamp,e.room_id,p.id,p.name,e.payload_json
 FROM event_log e JOIN projects p ON p.chat_id=e.room_id
 WHERE e.event_type='task_completed' AND p.overview=0 ORDER BY e.seq DESC LIMIT ?`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]protocol.BriefingCompletedItem, 0, limit)
	for rows.Next() {
		var seq int64
		var ts, raw string
		var item protocol.BriefingCompletedItem
		if err := rows.Scan(&seq, &ts, &item.RoomID, &item.ProjectID, &item.ProjectName, &raw); err != nil {
			return nil, err
		}
		var payload struct{ Author, Summary, Status string }
		if err := json.Unmarshal([]byte(raw), &payload); err != nil {
			return nil, err
		}
		item.ID = fmt.Sprintf("done-%d", seq)
		item.CompletedAt = parseTime(ts)
		item.MemberName = payload.Author
		item.Status = payload.Status
		item.Summary = cleanBriefingSummary(payload.Summary)
		if item.Summary == "" {
			item.Summary = "本轮已结束"
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

func cleanBriefingSummary(raw string) string {
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		trimmed = strings.TrimLeft(trimmed, "#>-*• ")
		trimmed = strings.TrimSpace(trimmed)
		if trimmed == "" || strings.HasPrefix(trimmed, "```") || trimmed == "---" || trimmed == "end_turn" || trimmed == "completed" {
			continue
		}
		runes := []rune(trimmed)
		if len(runes) > 90 {
			return string(runes[:90]) + "…"
		}
		return trimmed
	}
	return ""
}

// --- Active Work (3rd Memory Layer) ---

func (s *Store) GetActiveWork(roomID, topic string) (*protocol.ActiveWorkState, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	var raw string
	err := s.db.QueryRow("SELECT state_json FROM active_work WHERE room_id = ? AND topic=?", roomID, topic).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var st protocol.ActiveWorkState
	if err := json.Unmarshal([]byte(raw), &st); err != nil {
		return nil, err
	}
	return &st, nil
}

func (s *Store) SaveActiveWork(state protocol.ActiveWorkState) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if state.UpdatedAt.IsZero() {
		state.UpdatedAt = time.Now().UTC()
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	_, err = s.db.Exec(
		`INSERT INTO active_work (room_id, topic,state_json, updated_at) VALUES (?, ?, ?,?)
		 ON CONFLICT(room_id,topic) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
		state.RoomID, state.Topic, string(raw), state.UpdatedAt.Format(time.RFC3339Nano),
	)
	return err
}

func (s *Store) ClearActiveWork(roomID, topic string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.db.Exec("DELETE FROM active_work WHERE room_id = ? AND topic=?", roomID, topic)
	return err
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
