package service

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jarax/lila-code/core/internal/protocol"
)

// Recognize a conservative subset of shell invocations. Only the final command
// can prove verification. Never infer it from filenames, output or quoted prose.
var shellInvocation = regexp.MustCompile(`^(?:/\S*/)?(?:zsh|bash|sh)\s+-l?c\s+(.+)$`)
var checkCommands = map[string]string{
	"go test": "test", "go vet": "build", "go build": "build", "swift test": "test", "swift build": "build",
	"cargo test": "test", "cargo check": "build", "cargo build": "build", "make test": "test", "make build": "build",
	"python -m unittest": "test", "python -m pytest": "test", "pytest": "test", "vitest": "test", "jest": "test",
	"playwright test": "test", "cypress run": "test", "tsc": "build", "eslint": "build", "golangci-lint run": "build",
}

func verificationKind(cmd string) string {
	cmd = strings.TrimSpace(cmd)
	if m := shellInvocation.FindStringSubmatch(cmd); m != nil {
		quoted := m[1]
		if len(quoted) < 2 || (quoted[0] != '\'' && quoted[0] != '"') || quoted[0] != quoted[len(quoted)-1] {
			return "command"
		}
		cmd = quoted[1 : len(quoted)-1]
	}
	if strings.ContainsAny(cmd, ";|<>\n\r$\x60\\\"'#()") {
		return "command"
	}
	parts := strings.Split(cmd, "&&")
	for _, part := range parts {
		if strings.TrimSpace(part) == "" || strings.Contains(part, "&") {
			return "command"
		}
	}
	words := strings.Fields(parts[len(parts)-1])
	words[0] = filepath.Base(words[0])
	if words[0] == "python3" {
		words[0] = "python"
	}
	for _, w := range words {
		switch w {
		case "--help", "-h", "--version", "--dry-run", "--listTests", "--list-tests", "--collect-only", "-n", "-list", "--list", "--showConfig":
			return "command"
		}
	}
	switch words[0] {
	case "xcodebuild":
		for _, w := range words[1:] {
			if w == "test" {
				return "test"
			}
			if w == "build" {
				return "build"
			}
		}
	case "npm", "pnpm", "yarn", "bun":
		if len(words) > 1 && words[1] == "run" {
			words = words[1:]
		}
		if len(words) > 1 && (words[1] == "test" || words[1] == "build") {
			return words[1]
		}
	}
	for i := min(len(words), 3); i > 0; i-- {
		if kind := checkCommands[strings.Join(words[:i], " ")]; kind != "" {
			return kind
		}
	}
	return "command"
}

func IsVerificationCommand(cmd string) bool { return verificationKind(cmd) != "command" }

func ClassifyCommandReceipt(commandSummary string, ok bool) protocol.DeliveryReceipt {
	clean := strings.TrimSpace(commandSummary)
	kind := verificationKind(clean)
	status := protocol.ReceiptVerified
	if !ok {
		status = protocol.ReceiptFailed
	}
	label := truncateRunes(strings.ReplaceAll(clean, "\n", " "), 96)
	if label == "" {
		label = "命令执行"
	}
	return protocol.DeliveryReceipt{
		Status:     status,
		Kind:       kind,
		Label:      label,
		RecordedAt: time.Now().UTC(),
	}
}

func isContinuationPrompt(text string) bool {
	clean := strings.TrimSpace(strings.ToLower(text))
	if clean == "" {
		return false
	}
	// Strip leading @member mention like "@Codex 继续"
	fields := strings.Fields(clean)
	if len(fields) >= 2 && strings.HasPrefix(fields[0], "@") {
		clean = strings.TrimSpace(strings.Join(fields[1:], " "))
	}
	clean = strings.Trim(clean, "。！？!.，, ")
	switch clean {
	case "继续", "接着做", "接着", "继续吧", "继续做", "继续推进",
		"continue", "resume", "proceed", "keep going", "go on":
		return true
	}
	for _, prefix := range []string{"继续", "接着", "continue ", "resume "} {
		if strings.HasPrefix(clean, prefix) && len([]rune(clean)) <= 18 {
			return true
		}
	}
	return false
}

func isHandoff(text string) bool {
	fields := strings.Fields(strings.TrimSpace(text))
	if len(fields) < 2 || !strings.HasPrefix(fields[0], "@") {
		return false
	}
	return strings.HasPrefix(fields[1], "接手") || strings.HasPrefix(fields[1], "接着") || strings.HasPrefix(fields[1], "按刚才")
}
func topicOf(topics []string) string {
	if len(topics) > 0 {
		return topics[0]
	}
	return ""
}
func (s *CoreService) GetActiveWork(room string, topics ...string) (*protocol.ActiveWorkState, error) {
	topic := topicOf(topics)
	st, err := s.store.GetActiveWork(room, topic)
	if err == nil && st == nil {
		st = &protocol.ActiveWorkState{RoomID: room, Topic: topic, Status: "idle"}
	}
	return st, err
}
func (s *CoreService) ClearActiveWork(room string, topics ...string) error {
	s.workMu.Lock()
	defer s.workMu.Unlock()
	topic := topicOf(topics)
	if s.isRoomRunning(room) {
		return errors.New("请等任务结束后再清除")
	}
	if err := s.store.ClearActiveWork(room, topic); err != nil {
		return err
	}
	_, err := s.emit(room, "active_work_updated", map[string]any{"room_id": room, "topic": topic, "cleared": true})
	return err
}
func (s *CoreService) updateWork(room, topic string, change func(*protocol.ActiveWorkState)) error {
	s.workMu.Lock()
	defer s.workMu.Unlock()
	st, err := s.GetActiveWork(room, topic)
	if err != nil {
		return err
	}
	change(st)
	st.UpdatedAt = time.Now().UTC()
	if err := s.store.SaveActiveWork(*st); err != nil {
		return err
	}
	_, err = s.emit(room, "active_work_updated", map[string]any{"room_id": room, "topic": topic, "status": st.Status})
	return err
}
func (s *CoreService) recordActiveWorkUserMessage(room, text string, refs []string, topics ...string) error {
	topic := topicOf(topics)
	return s.updateWork(room, topic, func(st *protocol.ActiveWorkState) {
		if st.TaskID == "" || (!isContinuationPrompt(text) && !isHandoff(text)) {
			*st = protocol.ActiveWorkState{RoomID: room, Topic: topic, TaskID: uuid.NewString(), OriginalRequest: truncateRunes(text, 320)}
		}
		st.InProgress = truncateRunes(text, 140)
		st.WaitingOn = ""
		st.Status = "in_progress"
		for _, r := range refs {
			st.HardFacts = appendUniqueBounded(st.HardFacts, r, 12)
		}
	})
}
func (s *CoreService) updateGateWork(room string) error {
	s.relayMu.Lock()
	relay := s.relays[room]
	if relay == nil {
		s.relayMu.Unlock()
		return nil
	}
	topic := relay.topic
	s.relayMu.Unlock()
	return s.updateWork(room, topic, func(st *protocol.ActiveWorkState) {
		if st.Status != "in_progress" && st.Status != "waiting_user" {
			return
		}
		st.Status = "in_progress"
		st.WaitingOn = ""
		if pending, err := s.store.ListGates(room, true); err == nil && len(pending) > 0 {
			st.Status = "waiting_user"
			st.WaitingOn = truncateRunes(pending[0].Title, 160)
		}
	})
}

type taskResult struct {
	member, output     string
	receipts           []protocol.DeliveryReceipt
	files              []string
	verified, readOnly bool
}

func (s *CoreService) finishWork(room, topic string, res taskResult, turnErr error) error {
	status := "completed"
	summary := firstNonEmptySummary(res.output)
	err := s.updateWork(room, topic, func(st *protocol.ActiveWorkState) {
		st.LastMember = res.member
		st.WaitingOn = ""
		st.InProgress = ""
		st.NextAction = ""
		if len(res.files) > 0 {
			for _, path := range res.files {
				st.HardFacts = appendUniqueBounded(st.HardFacts, path, 12)
			}
			res.receipts = append(res.receipts, protocol.DeliveryReceipt{Status: protocol.ReceiptVerified, Kind: "files", Label: fmt.Sprintf("已变更 %d 个文件", len(res.files)), Detail: strings.Join(res.files[:min(6, len(res.files))], ", "), RecordedAt: time.Now().UTC()})
		}
		// Evidence only describes this run. An earlier green check cannot verify new edits.
		for _, r := range res.receipts {
			if r.Status == protocol.ReceiptFailed && r.Kind != "review" && !res.verified {
				status = "failed"
			}
		}
		if turnErr != nil {
			status = "failed"
			st.NextAction = "排查错误：" + truncateRunes(turnErr.Error(), 140)
			if errors.Is(turnErr, context.Canceled) {
				status = "stopped"
				st.NextAction = ""
			}
		} else if status == "failed" {
			st.NextAction = "检查失败的命令并重新验证"
		} else {
			if summary != "" {
				st.Done = appendUniqueBounded(st.Done, res.member+" · "+summary, 8)
			}
			if !res.readOnly && !res.verified && len(res.receipts) > 0 {
				status = "unverified"
				st.NextAction = "补充运行测试或构建以确认改动"
				res.receipts = append(res.receipts, protocol.DeliveryReceipt{Status: protocol.ReceiptUnknown, Kind: "verification", Label: "尚未观察到有效的最终验证命令", RecordedAt: time.Now().UTC()})
			}
		}
		st.Status = status
		if len(res.receipts) > 12 {
			res.receipts = res.receipts[len(res.receipts)-12:]
		}
		st.Receipts = res.receipts
	})
	if err != nil {
		return err
	}
	if status == "completed" || status == "unverified" {
		_, err = s.emit(room, "task_completed", map[string]string{"author": res.member, "summary": summary, "status": status})
	}
	return err
}

func formatActiveWorkPrompt(st *protocol.ActiveWorkState) string {
	if st == nil || strings.TrimSpace(st.OriginalRequest) == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("[Active Work 当前任务态（Core 自动维护，跨翻篇/压缩保留）]\n")
	fmt.Fprintf(&b, "- 原始需求：%s\n", st.OriginalRequest)
	if len(st.Done) > 0 {
		fmt.Fprintf(&b, "- 已完成：%s\n", strings.Join(st.Done[max(0, len(st.Done)-4):], "；"))
	}
	if len(st.NotDone) > 0 {
		fmt.Fprintf(&b, "- 未完成：%s\n", strings.Join(st.NotDone, "；"))
	}
	if st.WaitingOn != "" {
		fmt.Fprintf(&b, "- 等待中：%s\n", st.WaitingOn)
	}
	if st.NextAction != "" {
		fmt.Fprintf(&b, "- 下一步：%s\n", st.NextAction)
	}
	if len(st.HardFacts) > 0 {
		fmt.Fprintf(&b, "- 关键事实/路径：%s\n", strings.Join(st.HardFacts, ", "))
	}
	if len(st.Receipts) > 0 {
		var rs []string
		for _, r := range st.Receipts[max(0, len(st.Receipts)-5):] {
			mark := "?"
			if r.Status == protocol.ReceiptVerified {
				mark = "✓"
			} else if r.Status == protocol.ReceiptFailed {
				mark = "!"
			}
			rs = append(rs, mark+" "+r.Label)
		}
		fmt.Fprintf(&b, "- 验证回执：%s\n", strings.Join(rs, " | "))
	}
	return b.String()
}

func appendUniqueBounded(items []string, val string, limit int) []string {
	val = strings.TrimSpace(val)
	if val == "" {
		return items
	}
	for _, existing := range items {
		if existing == val {
			return items
		}
	}
	items = append(items, val)
	if len(items) > limit {
		items = items[len(items)-limit:]
	}
	return items
}

func firstNonEmptySummary(text string) string {
	for _, line := range strings.Split(text, "\n") {
		clean := strings.TrimSpace(strings.TrimLeft(line, "#>-*• "))
		if clean == "" || clean == "PASS" || clean == "FAIL" {
			continue
		}
		return truncateRunes(clean, 120)
	}
	return ""
}
