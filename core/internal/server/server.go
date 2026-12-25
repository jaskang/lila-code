package server

import (
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jarax/lila-code/core/internal/protocol"
	"github.com/jarax/lila-code/core/internal/service"
)

type Server struct {
	svc      *service.CoreService
	upgrader websocket.Upgrader
}

func New(svc *service.CoreService) http.Handler {
	s := &Server{
		svc: svc,
		upgrader: websocket.Upgrader{
			CheckOrigin: func(r *http.Request) bool { return isAllowedOrigin(r.Header.Get("Origin")) },
		},
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.handleHealth)

	// Authenticated /v1 routes
	v1 := http.NewServeMux()
	v1.HandleFunc("GET /v1/workspace", s.handleWorkspace)
	v1.HandleFunc("POST /v1/idle-shutdown", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Dir     string `json:"data_dir"`
			Started int64  `json:"started_at_unix"`
		}
		if err := decodeBody(r, &req); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		if err := s.svc.RequestIdleShutdown(req.Dir, req.Started); err != nil {
			writeErr(w, 409, err.Error())
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	v1.HandleFunc("GET /v1/briefing", s.handleBriefing)
	v1.HandleFunc("POST /v1/workspace/projects", s.handleAddProject)
	v1.HandleFunc("GET /v1/workspace/search", s.handleSearch)

	v1.HandleFunc("PATCH /v1/projects/{id}", s.handleRenameProject)
	v1.HandleFunc("DELETE /v1/projects/{id}", s.handleDeleteProject)
	v1.HandleFunc("GET /v1/projects/{id}/memory", s.handleGetMemory)
	v1.HandleFunc("PUT /v1/projects/{id}/memory", s.handlePutMemory)
	v1.HandleFunc("GET /v1/projects/{id}/rules", s.handleGetRules)
	v1.HandleFunc("PUT /v1/projects/{id}/rules", s.handlePutRules)
	v1.HandleFunc("GET /v1/projects/{id}/file", s.handleGetWorkspaceFile)
	v1.HandleFunc("GET /v1/projects/{id}/settings", s.handleGetProjectSettings)
	v1.HandleFunc("PUT /v1/projects/{id}/settings", s.handlePutProjectSettings)

	v1.HandleFunc("GET /v1/rooms/{id}/transcript", s.handleTranscript)
	v1.HandleFunc("GET /v1/rooms/{id}/active-work", s.handleGetActiveWork)
	v1.HandleFunc("DELETE /v1/rooms/{id}/active-work", s.handleClearActiveWork)
	v1.HandleFunc("GET /v1/rooms/{id}/threads", func(w http.ResponseWriter, r *http.Request) {
		result, err := s.svc.Threads(r.PathValue("id"))
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		writeJSON(w, 200, result)
	})
	v1.HandleFunc("GET /v1/rooms/{id}/catalog", func(w http.ResponseWriter, r *http.Request) {
		result, err := s.svc.Catalog(r.Context(), r.PathValue("id"))
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		writeJSON(w, 200, result)
	})
	v1.HandleFunc("POST /v1/rooms/{id}/worktree", func(w http.ResponseWriter, r *http.Request) {
		result, err := s.svc.Worktree(r.Context(), r.PathValue("id"))
		if err != nil {
			writeErr(w, 400, err.Error())
			return
		}
		writeJSON(w, 201, result)
	})
	v1.HandleFunc("POST /v1/rooms/{id}/chat", s.handleSendChat)
	v1.HandleFunc("GET /v1/rooms/{id}/receipts/{client_id}", s.handleGetClientReceipt)
	v1.HandleFunc("DELETE /v1/rooms/{id}/chat", s.handleStopChat)
	v1.HandleFunc("POST /v1/rooms/{id}/turn-page", s.handleTurnPage)
	v1.HandleFunc("GET /v1/rooms/{id}/files", s.handleRoomFiles)
	v1.HandleFunc("POST /v1/rooms/{id}/attachments", s.handleUploadAttachment)
	v1.HandleFunc("GET /v1/attachments/{id}", s.handleDownloadAttachment)

	v1.HandleFunc("GET /v1/rooms/{id}/artifacts", s.handleListArtifacts)
	v1.HandleFunc("POST /v1/rooms/{id}/artifacts", s.handleWriteArtifact)
	v1.HandleFunc("GET /v1/rooms/{id}/artifacts/{name}", s.handleReadArtifact)
	v1.HandleFunc("GET /v1/rooms/{id}/artifacts/{name}/versions", s.handleListArtifactVersions)

	v1.HandleFunc("GET /v1/gates", s.handleListGates)
	v1.HandleFunc("POST /v1/rooms/{id}/gates", s.handleCreateGate)
	v1.HandleFunc("POST /v1/gates/{id}/resolve", s.handleResolveGate)

	v1.HandleFunc("GET /v1/local-agents", s.handleLocalAgents)
	v1.HandleFunc("GET /v1/quota", s.handleQuota)
	v1.HandleFunc("GET /v1/settings/app", s.handleGetAppSettings)
	v1.HandleFunc("PUT /v1/settings/app", s.handlePutAppSettings)

	v1.HandleFunc("GET /v1/mcp/tools", s.handleListMcpTools)
	v1.HandleFunc("POST /v1/mcp/tools/call", s.handleCallMcpTool)

	v1.HandleFunc("GET /v1/events", s.handleListEvents)
	v1.HandleFunc("GET /v1/ws", s.handleWS)

	mux.Handle("/v1/", s.authMiddleware(v1))
	return s.originGuardMiddleware(s.corsMiddleware(mux))
}

func (s *Server) originGuardMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isAllowedHost(r.Host) {
			writeErr(w, http.StatusForbidden, "forbidden host")
			return
		}
		origin := strings.TrimSpace(r.Header.Get("Origin"))
		if origin != "" && !isAllowedOrigin(origin) {
			writeErr(w, http.StatusForbidden, "forbidden origin")
			return
		}
		if fetchSite := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))); fetchSite == "cross-site" || fetchSite == "same-site" {
			writeErr(w, http.StatusForbidden, "forbidden cross-site request")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isAllowedHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" {
		return true
	}
	if strings.HasPrefix(h, "[") {
		if end := strings.Index(h, "]"); end > 0 {
			h = h[1:end]
		}
	} else if colon := strings.LastIndex(h, ":"); colon > 0 {
		h = h[:colon]
	}
	return h == "127.0.0.1" || h == "localhost" || h == "::1"
}

func (s *Server) authMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		expected := s.svc.AuthToken()
		if expected == "" {
			next.ServeHTTP(w, r)
			return
		}
		headerTok := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		headerOK := len(headerTok) > 0 && subtle.ConstantTimeCompare([]byte(headerTok), []byte(expected)) == 1

		allowQuery := strings.HasSuffix(r.URL.Path, "/ws") || strings.Contains(r.URL.Path, "/attachments/")
		qTok := r.URL.Query().Get("token")
		queryOK := allowQuery && len(qTok) > 0 && subtle.ConstantTimeCompare([]byte(qTok), []byte(expected)) == 1

		if !headerOK && !queryOK {
			writeErr(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && isAllowedOrigin(origin) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization,Content-Type,Accept")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isAllowedOrigin(origin string) bool {
	if origin == "" {
		return true
	}
	for _, p := range []string{"http://127.0.0.1:", "http://localhost:", "http://[::1]:", "https://127.0.0.1:", "https://localhost:", "https://[::1]:"} {
		if strings.HasPrefix(origin, p) {
			return true
		}
	}
	return origin == "http://127.0.0.1" || origin == "http://localhost" || origin == "http://[::1]"
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func decodeBody(r *http.Request, dst any) error {
	defer r.Body.Close()
	return json.NewDecoder(r.Body).Decode(dst)
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	h, err := s.svc.Health()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, h)
}

func (s *Server) handleWorkspace(w http.ResponseWriter, _ *http.Request) {
	ws, err := s.svc.WorkspaceSnapshot()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, ws)
}

func (s *Server) handleBriefing(w http.ResponseWriter, _ *http.Request) {
	b, err := s.svc.WorkspaceBriefing()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, b)
}

func (s *Server) handleGetActiveWork(w http.ResponseWriter, r *http.Request) {
	aw, err := s.svc.GetActiveWork(r.PathValue("id"), r.URL.Query().Get("topic"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, aw)
}

func (s *Server) handleClearActiveWork(w http.ResponseWriter, r *http.Request) {
	if err := s.svc.ClearActiveWork(r.PathValue("id"), r.URL.Query().Get("topic")); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleAddProject(w http.ResponseWriter, r *http.Request) {
	var req protocol.NewProjectRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	p, err := s.svc.AddProject(req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

func (s *Server) handleRenameProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
	}
	if err := decodeBody(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	p, err := s.svc.RenameProject(r.PathValue("id"), body.Name)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) handleDeleteProject(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.svc.DeleteProject(id); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"deleted": id})
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	hits, err := s.svc.SearchWorkspace(r.URL.Query().Get("q"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, hits)
}

func (s *Server) handleGetMemory(w http.ResponseWriter, r *http.Request) {
	f, err := s.svc.ReadProjectFile(r.PathValue("id"), ".lila/memory.md")
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handlePutMemory(w http.ResponseWriter, r *http.Request) {
	var req protocol.UpdateProjectFileRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	f, err := s.svc.WriteProjectFile(r.PathValue("id"), ".lila/memory.md", req.Content)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handleGetRules(w http.ResponseWriter, r *http.Request) {
	f, err := s.svc.ReadProjectFile(r.PathValue("id"), ".lila/rules.md")
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handlePutRules(w http.ResponseWriter, r *http.Request) {
	var req protocol.UpdateProjectFileRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	f, err := s.svc.WriteProjectFile(r.PathValue("id"), ".lila/rules.md", req.Content)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handleGetWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	f, err := s.svc.ReadWorkspaceFile(r.PathValue("id"), r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, f)
}

func (s *Server) handleGetProjectSettings(w http.ResponseWriter, r *http.Request) {
	res, err := s.svc.GetProjectSettings(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handlePutProjectSettings(w http.ResponseWriter, r *http.Request) {
	var req protocol.UpdateProjectSettingsRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	res, err := s.svc.UpdateProjectSettings(r.PathValue("id"), req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleTranscript(w http.ResponseWriter, r *http.Request) {
	roomID := r.PathValue("id")
	q := r.URL.Query()
	if q.Get("paged") == "1" || q.Get("paged") == "true" || q.Get("limit") != "" || q.Get("before_seq") != "" {
		limit, _ := strconv.Atoi(q.Get("limit"))
		beforeSeq, _ := strconv.ParseInt(q.Get("before_seq"), 10, 64)
		page, err := s.svc.ListTranscriptPage(roomID, limit, beforeSeq)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, page)
		return
	}
	list, err := s.svc.ListTranscript(roomID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleSendChat(w http.ResponseWriter, r *http.Request) {
	var req protocol.SendChatRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	receipt, err := s.svc.SendChatWithReceipt(r.PathValue("id"), req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, receipt)
}

func (s *Server) handleGetClientReceipt(w http.ResponseWriter, r *http.Request) {
	receipt, err := s.svc.GetClientReceipt(r.PathValue("id"), r.PathValue("client_id"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, receipt)
}

func (s *Server) handleStopChat(w http.ResponseWriter, r *http.Request) {
	if err := s.svc.StopChat(r.PathValue("id")); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleTurnPage(w http.ResponseWriter, r *http.Request) {
	var req protocol.TurnPageRequest
	if err := decodeBody(r, &req); err != nil && r.ContentLength != 0 {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.svc.TurnPage(r.PathValue("id"), req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleRoomFiles(w http.ResponseWriter, r *http.Request) {
	files, err := s.svc.ListRoomFiles(r.PathValue("id"), r.URL.Query().Get("q"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, files)
}

func (s *Server) handleUploadAttachment(w http.ResponseWriter, r *http.Request) {
	var req protocol.UploadAttachmentRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	att, err := s.svc.UploadAttachment(r.PathValue("id"), req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, att)
}

func (s *Server) handleDownloadAttachment(w http.ResponseWriter, r *http.Request) {
	att, data, err := s.svc.ReadAttachment(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if att == nil {
		writeErr(w, http.StatusNotFound, "attachment not found")
		return
	}
	w.Header().Set("Content-Type", att.Mime)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) handleListArtifacts(w http.ResponseWriter, r *http.Request) {
	list, err := s.svc.ListArtifacts(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleWriteArtifact(w http.ResponseWriter, r *http.Request) {
	var req protocol.WriteArtifactRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ver, err := s.svc.WriteArtifact(r.PathValue("id"), req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, ver)
}

func (s *Server) handleReadArtifact(w http.ResponseWriter, r *http.Request) {
	verNum, _ := strconv.ParseInt(r.URL.Query().Get("version"), 10, 64)
	art, err := s.svc.ReadArtifact(r.PathValue("id"), r.PathValue("name"), verNum)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if art == nil {
		writeErr(w, http.StatusNotFound, "artifact not found")
		return
	}
	writeJSON(w, http.StatusOK, art)
}

func (s *Server) handleListArtifactVersions(w http.ResponseWriter, r *http.Request) {
	list, err := s.svc.ListArtifactVersions(r.PathValue("id"), r.PathValue("name"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleListGates(w http.ResponseWriter, r *http.Request) {
	roomID := r.URL.Query().Get("room_id")
	pendingOnly := r.URL.Query().Get("pending_only") == "true"
	list, err := s.svc.ListGates(roomID, pendingOnly)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleCreateGate(w http.ResponseWriter, r *http.Request) {
	var req protocol.CreateGateRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	g, err := s.svc.CreateGate(r.PathValue("id"), req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, g)
}

func (s *Server) handleResolveGate(w http.ResponseWriter, r *http.Request) {
	var req protocol.ResolveGateRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	g, err := s.svc.ResolveGate(r.PathValue("id"), req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, g)
}

func (s *Server) handleLocalAgents(w http.ResponseWriter, r *http.Request) {
	refresh := r.URL.Query().Get("refresh") == "true"
	writeJSON(w, http.StatusOK, s.svc.GetLocalAgents(refresh))
}

func (s *Server) handleQuota(w http.ResponseWriter, r *http.Request) {
	refresh := r.URL.Query().Get("refresh") == "true"
	writeJSON(w, http.StatusOK, s.svc.GetQuota(refresh))
}

func (s *Server) handleGetAppSettings(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.svc.GetAppSettings())
}

func (s *Server) handlePutAppSettings(w http.ResponseWriter, r *http.Request) {
	var req protocol.UpdateAppSettingsRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	res, err := s.svc.UpdateAppSettings(req)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleListMcpTools(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"tools": s.svc.ListMcpTools()})
}

func (s *Server) handleCallMcpTool(w http.ResponseWriter, r *http.Request) {
	var req protocol.McpToolCallRequest
	if err := decodeBody(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, s.svc.ExecuteMcpTool(req))
}

func (s *Server) handleListEvents(w http.ResponseWriter, r *http.Request) {
	afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("after_seq"), 10, 64)
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	list, err := s.svc.ListEventsAfter(afterSeq, r.URL.Query().Get("room_id"), limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	afterSeq, _ := strconv.ParseInt(r.URL.Query().Get("after_seq"), 10, 64)
	sub := s.svc.Subscribe()
	defer s.svc.Unsubscribe(sub)

	lastSent := afterSeq
	if backlog, err := s.svc.ListEventsAfter(afterSeq, "", 200); err == nil {
		for _, ev := range backlog {
			if err := conn.WriteJSON(ev); err != nil {
				return
			}
			lastSent = ev.Seq
		}
	}

	// Drain client reads so close frames are detected promptly
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()

	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case <-done:
			return
		case <-ticker.C:
			if err := conn.WriteControl(websocket.PingMessage, []byte("ping"), time.Now().Add(5*time.Second)); err != nil {
				return
			}
		case ev, ok := <-sub:
			if !ok {
				return
			}
			if ev.Seq <= lastSent {
				continue
			}
			if err := conn.WriteJSON(ev); err != nil {
				return
			}
			lastSent = ev.Seq
		}
	}
}
