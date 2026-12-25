package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/jarax/lila-code/core/internal/protocol"
	"github.com/jarax/lila-code/core/internal/server"
	"github.com/jarax/lila-code/core/internal/service"
	"github.com/jarax/lila-code/core/internal/store"
)

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: lila-core <serve|mcp-bridge> [flags]")
		os.Exit(2)
	}
	switch os.Args[1] {
	case "serve":
		runServe(os.Args[2:])
	case "mcp-bridge":
		runMcpBridge(os.Args[2:])
	default:
		fmt.Fprintf(os.Stderr, "unknown subcommand: %s\n", os.Args[1])
		os.Exit(2)
	}
}

func defaultDataDir() string {
	if env := strings.TrimSpace(os.Getenv("LILA_DATA_DIR")); env != "" {
		return env
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".lila-code")
}

func runServe(args []string) {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	bind := fs.String("bind", "127.0.0.1:47910", "listen address")
	dataDir := fs.String("data-dir", defaultDataDir(), "data directory")
	token := fs.String("auth-token", os.Getenv("LILA_AUTH_TOKEN"), "bearer auth token")
	agyBin := fs.String("agy-bin", "agy", "path to agy CLI")
	codexBin := fs.String("codex-bin", "codex", "path to codex CLI")
	_ = fs.Parse(args)

	if err := os.MkdirAll(*dataDir, 0o700); err != nil {
		log.Fatalf("create data dir: %v", err)
	}
	// Own the port before migrating or reconciling an existing database.
	listener, err := net.Listen("tcp", *bind)
	if err != nil {
		log.Fatal(err)
	}
	defer listener.Close()
	ctx, cancelRun := context.WithCancel(context.Background())
	defer cancelRun()
	st, err := store.Open(filepath.Join(*dataDir, "lila-v2.db"))
	if err != nil {
		log.Fatalf("open sqlite store: %v", err)
	}
	defer st.Close()

	selfBin, _ := os.Executable()
	svc := service.New(service.Config{
		DataDir:      *dataDir,
		IdleShutdown: cancelRun,
		AuthToken:    strings.TrimSpace(*token),
		CoreBaseURL:  "http://" + *bind,
		SelfBin:      selfBin,
		AgyBin:       *agyBin,
		CodexBin:     *codexBin,
	}, st)
	defer svc.Shutdown()

	srv := &http.Server{
		Addr:    *bind,
		Handler: server.New(svc),
	}

	ctx, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	go func() {
		log.Printf("lila-core (Go) listening on http://%s (data=%s)", *bind, *dataDir)
		if err := srv.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Fatalf("listen failed: %v", err)
		}
	}()

	<-ctx.Done()
	shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shutCtx)
}

func runMcpBridge(args []string) {
	fs := flag.NewFlagSet("mcp-bridge", flag.ExitOnError)
	coreURL := fs.String("core-url", "http://127.0.0.1:47910", "core base URL")
	roomID := fs.String("room-id", "", "room id")
	workerID := fs.String("worker-id", "", "caller worker id")
	_ = fs.Parse(args)

	token := strings.TrimSpace(os.Getenv("LILA_AUTH_TOKEN"))
	client := &http.Client{Timeout: 30 * time.Minute}
	base := strings.TrimRight(*coreURL, "/")

	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	enc := json.NewEncoder(os.Stdout)

	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var req struct {
			JSONRPC string          `json:"jsonrpc"`
			ID      json.RawMessage `json:"id"`
			Method  string          `json:"method"`
			Params  json.RawMessage `json:"params"`
		}
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			continue
		}
		if len(req.ID) == 0 || string(req.ID) == "null" {
			continue
		}

		switch req.Method {
		case "initialize":
			_ = enc.Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"result": map[string]any{
					"protocolVersion": "2024-11-05",
					"serverInfo":      map[string]string{"name": "lila", "version": protocol.Version},
					"capabilities":    map[string]any{"tools": map[string]any{}},
				},
			})

		case "tools/list":
			httpReq, _ := http.NewRequest("GET", base+"/v1/mcp/tools", nil)
			if token != "" {
				httpReq.Header.Set("Authorization", "Bearer "+token)
			}
			resp, err := client.Do(httpReq)
			if err != nil {
				_ = enc.Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "error": map[string]any{"code": -32000, "message": err.Error()}})
				continue
			}
			var result json.RawMessage
			body, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			result = body
			_ = enc.Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})

		case "tools/call":
			var p struct {
				Name      string          `json:"name"`
				Arguments json.RawMessage `json:"arguments"`
			}
			_ = json.Unmarshal(req.Params, &p)
			callBody, _ := json.Marshal(protocol.McpToolCallRequest{
				RoomID:         *roomID,
				CallerWorkerID: *workerID,
				Name:           p.Name,
				Arguments:      p.Arguments,
			})
			httpReq, _ := http.NewRequest("POST", base+"/v1/mcp/tools/call", bytes.NewReader(callBody))
			httpReq.Header.Set("Content-Type", "application/json")
			if token != "" {
				httpReq.Header.Set("Authorization", "Bearer "+token)
			}
			resp, err := client.Do(httpReq)
			if err != nil {
				_ = enc.Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "error": map[string]any{"code": -32000, "message": err.Error()}})
				continue
			}
			body, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			_ = enc.Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": json.RawMessage(body)})

		default:
			_ = enc.Encode(map[string]any{
				"jsonrpc": "2.0",
				"id":      req.ID,
				"error":   map[string]any{"code": -32601, "message": "method not found: " + req.Method},
			})
		}
	}
}
