package service

import (
	"testing"

	"github.com/jarax/lila-code/core/internal/protocol"
)

func TestMemberMentionBoundaries(t *testing.T) {
	m := []protocol.Member{{Name: "Codex"}}
	for message, want := range map[string]bool{
		"请@Codex检查": true, "你好 @codex，": true, "mail@codex.com": false,
		"@codexPlus": false, "mail@codex.io 交给 @Codex": true, "@Codex.": true,
	} {
		if got := mentionedMember(m, message) != nil; got != want {
			t.Errorf("%q mention = %v, want %v", message, got, want)
		}
	}
}
