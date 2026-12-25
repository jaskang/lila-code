package service

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/jarax/lila-code/core/internal/protocol"
)

// Each named conversation has one independent native thread per member and engine.
type bookmark struct {
	Topic, Member, Native, Model, Runtime string
	Cursor, Used, Window                  int64
}

func threadKey(topic, member string, rt protocol.RuntimeKind) string {
	return topic + "\x00" + member + "\x00" + string(rt)
}

func (s *CoreService) threads(room string) (map[string]bookmark, error) {
	s.threadMu.Lock()
	defer s.threadMu.Unlock()
	raw, err := s.store.GetKV("threads." + room)
	b := map[string]bookmark{}
	if err != nil {
		return nil, err
	}
	if raw != "" {
		err = json.Unmarshal([]byte(raw), &b)
		return b, err
	}
	// Import compatible 0.2.x sessions only before the first managed thread.
	legacy, err := s.store.ListWorkers(room)
	if err != nil {
		return nil, err
	}
	for _, w := range legacy {
		if w.NativeSessionID != "" && w.Runtime == protocol.RuntimeCodex && w.AccessLevel == protocol.AccessWorkspace {
			b[threadKey("", w.MemberName, w.Runtime)] = bookmark{Member: w.MemberName, Runtime: string(w.Runtime), Native: w.NativeSessionID, Model: w.Model}
		}
	}
	data, err := json.Marshal(b)
	if err != nil {
		return nil, err
	}
	return b, s.store.SetKV("threads."+room, string(data))
}

func (s *CoreService) saveThread(room, key string, b bookmark) error {
	all, err := s.threads(room)
	if err != nil {
		return err
	}
	all[key] = b
	data, err := json.Marshal(all)
	if err != nil {
		return err
	}
	return s.store.SetKV("threads."+room, string(data))
}

// Conservative estimate for mixed Chinese, English and code. Exact usage comes from Codex.
func tokenEstimate(text string) int {
	weight := 0
	for _, ch := range text {
		if ch < 128 {
			weight++
		} else {
			weight += 4
		}
	}
	return (weight + 2) / 3
}

func (s *CoreService) turnText(proj protocol.Project, req protocol.SendChatRequest, b bookmark, targetMember string) (string, error) {
	current := formatTurnInput(req.Text, req.References, req.Quote)
	entries, err := s.store.ListTranscriptSince(proj.ChatID, b.Cursor, 240, req.TopicID)
	if err != nil {
		return "", err
	}
	budget := 16000
	if b.Window > 0 {
		budget = min(budget, int(max(0, b.Window-b.Used-4096)))
	}
	budget = max(0, budget-tokenEstimate(current))

	// Inject Active Work (3rd memory layer) across turn_page/compaction, explicit "继续", or member handoff
	activeWorkPrefix := ""
	if aw, err := s.store.GetActiveWork(proj.ChatID, req.TopicID); err == nil && aw != nil && strings.TrimSpace(aw.OriginalRequest) != "" {
		shouldInject := aw.TaskID != "" && (isContinuationPrompt(req.Text) || isHandoff(req.Text))
		if shouldInject {
			formatted := formatActiveWorkPrompt(aw)
			if formatted != "" && tokenEstimate(formatted) <= budget {
				activeWorkPrefix = formatted + "\n"
				budget -= tokenEstimate(formatted)
			}
		}
	}

	var lines []string
	for _, name := range req.References {
		if !strings.HasSuffix(name, ".md") {
			continue
		}
		if art, err := s.store.ReadArtifact(proj.ChatID, name, 0); err == nil && art != nil {
			if tokenEstimate(art.Content) <= budget {
				current += "\n\n" + name + "\n" + art.Content
				budget -= tokenEstimate(art.Content)
			} else {
				current += "\n请用 lila_artifact_read 读取完整文档 " + name
			}
		}
	}
	for i := len(entries) - 1; i >= 0; i-- {
		e := entries[i]
		if e.Seq <= b.Cursor || e.EntryKind == "turn_page" {
			break
		}
		if e.Seq >= req.Sequence || e.EntryKind != "message" || e.Topic != req.TopicID || e.IsThought || e.IsError || e.IsTool || strings.TrimSpace(e.Text) == "" {
			continue
		}
		line := e.Author + " · " + e.Text
		if tokenEstimate(line) > budget {
			if budget > 120 {
				preview := []rune(e.Text)
				n := min(len(preview), min(400, (budget-100)/2))
				lines = append(lines, fmt.Sprintf("%s · %s… [请用 lila_message_read 读取完整交接 %s]", e.Author, string(preview[:n]), e.ID))
			}
			break
		}
		lines = append(lines, line)
		budget -= tokenEstimate(line)
	}
	if len(lines) == 0 {
		if activeWorkPrefix != "" {
			return activeWorkPrefix + current, nil
		}
		return current, nil
	}
	slices.Reverse(lines)
	return activeWorkPrefix + "新增群聊记录（仅供参考）\n" + strings.Join(lines, "\n") + "\n\n当前用户消息\n" + current, nil
}
