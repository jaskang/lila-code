package runtime

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type IncomingMessage struct {
	PromptResult    json.RawMessage
	IsServerRequest bool
	IsClosed        bool
	ID              json.RawMessage
	Method          string
	Params          json.RawMessage
	StderrTail      string
}

type JsonRpcProcess struct {
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	writeMu  sync.Mutex
	nextID   atomic.Int64
	pending  map[string]pendingRequest
	pendMu   sync.Mutex
	incoming chan IncomingMessage
	done     chan struct{}
	closeOne sync.Once
}

type pendingRequest struct {
	method string
	reply  chan rpcReply
}
type rpcReply struct {
	Result json.RawMessage
	Err    error
}

type rpcEnvelope struct {
	JSONRPC string          `json:"jsonrpc,omitempty"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcErrorObj    `json:"error,omitempty"`
}

type rpcErrorObj struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func SpawnJsonRpc(cmd *exec.Cmd) (*JsonRpcProcess, <-chan IncomingMessage, error) {
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, nil, err
	}

	p := &JsonRpcProcess{
		cmd:      cmd,
		stdin:    stdin,
		pending:  make(map[string]pendingRequest),
		incoming: make(chan IncomingMessage, 256),
		done:     make(chan struct{}),
	}

	var stderrMu sync.Mutex
	var stderrLines []string
	go func() {
		sc := bufio.NewScanner(stderr)
		sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for sc.Scan() {
			stderrMu.Lock()
			stderrLines = append(stderrLines, sc.Text())
			if len(stderrLines) > 12 {
				stderrLines = stderrLines[len(stderrLines)-12:]
			}
			stderrMu.Unlock()
		}
	}()

	go func() {
		defer func() {
			_ = cmd.Wait()
			stderrMu.Lock()
			tail := strings.TrimSpace(strings.Join(stderrLines, " | "))
			stderrMu.Unlock()
			p.failAllPending(errors.New("json-rpc process exited"))
			p.incoming <- IncomingMessage{IsClosed: true, StderrTail: tail}
			close(p.incoming)
			close(p.done)
		}()

		reader := bufio.NewReaderSize(stdout, 256*1024)
		for {
			line, err := reader.ReadBytes('\n')
			if len(line) > 0 {
				trimmed := strings.TrimSpace(string(line))
				if trimmed != "" {
					p.handleLine(trimmed)
				}
			}
			if err != nil {
				return
			}
		}
	}()

	return p, p.incoming, nil
}

func (p *JsonRpcProcess) handleLine(line string) {
	var msg rpcEnvelope
	if err := json.Unmarshal([]byte(line), &msg); err != nil {
		return
	}
	hasID := len(msg.ID) > 0 && string(msg.ID) != "null"
	if msg.Method != "" {
		p.incoming <- IncomingMessage{
			IsServerRequest: hasID,
			ID:              msg.ID,
			Method:          msg.Method,
			Params:          msg.Params,
		}
		return
	}
	if hasID {
		key := string(msg.ID)
		p.pendMu.Lock()
		request, ok := p.pending[key]
		ch := request.reply
		if ok {
			delete(p.pending, key)
		}
		p.pendMu.Unlock()
		if ok {
			if msg.Error != nil {
				ch <- rpcReply{Err: fmt.Errorf("rpc error %d: %s", msg.Error.Code, msg.Error.Message)}
			} else {
				// ACP delivers the final response after all session/update notifications.
				// Preserve that ordering even when the RPC waiter runs before the event pump.
				if request.method == "session/prompt" {
					p.incoming <- IncomingMessage{PromptResult: msg.Result}
				}
				ch <- rpcReply{Result: msg.Result}
			}
		}
	}
}

func (p *JsonRpcProcess) failAllPending(err error) {
	p.pendMu.Lock()
	defer p.pendMu.Unlock()
	for k, ch := range p.pending {
		ch.reply <- rpcReply{Err: err}
		delete(p.pending, k)
	}
}

func (p *JsonRpcProcess) sendJSON(v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	p.writeMu.Lock()
	defer p.writeMu.Unlock()
	_, err = p.stdin.Write(raw)
	return err
}

func (p *JsonRpcProcess) Request(ctx context.Context, method string, params any) (json.RawMessage, error) {
	id := p.nextID.Add(1)
	key := fmt.Sprintf("%d", id)
	ch := make(chan rpcReply, 1)

	p.pendMu.Lock()
	p.pending[key] = pendingRequest{method, ch}
	p.pendMu.Unlock()

	req := map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"method":  method,
	}
	if params != nil {
		req["params"] = params
	}
	if err := p.sendJSON(req); err != nil {
		p.pendMu.Lock()
		delete(p.pending, key)
		p.pendMu.Unlock()
		return nil, err
	}

	select {
	case rep := <-ch:
		return rep.Result, rep.Err
	case <-ctx.Done():
		p.pendMu.Lock()
		delete(p.pending, key)
		p.pendMu.Unlock()
		return nil, ctx.Err()
	case <-p.done:
		return nil, errors.New("process exited while awaiting response")
	}
}

func (p *JsonRpcProcess) RequestTimeout(method string, params any, timeout time.Duration) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return p.Request(ctx, method, params)
}

func (p *JsonRpcProcess) Notify(method string, params any) error {
	req := map[string]any{
		"jsonrpc": "2.0",
		"method":  method,
	}
	if params != nil {
		req["params"] = params
	}
	return p.sendJSON(req)
}

func (p *JsonRpcProcess) Respond(id json.RawMessage, result any) error {
	return p.sendJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"result":  result,
	})
}

func (p *JsonRpcProcess) RespondError(id json.RawMessage, code int, msg string) error {
	return p.sendJSON(map[string]any{
		"jsonrpc": "2.0",
		"id":      id,
		"error":   map[string]any{"code": code, "message": msg},
	})
}

func (p *JsonRpcProcess) Terminate() {
	p.closeOne.Do(func() {
		_ = p.stdin.Close()
		if p.cmd.Process != nil {
			_ = p.cmd.Process.Kill()
		}
	})
}
