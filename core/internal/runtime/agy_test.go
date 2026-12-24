package runtime

import "testing"

func TestApprovalIsAlwaysScopedToOneRequest(t *testing.T) {
	options := []acpOption{
		{OptionID: "persistent", Name: "Approve", Kind: "allow_always"},
		{OptionID: "single", Name: "Allow once", Kind: "allow_once"},
		{OptionID: "never", Kind: "reject_always"},
		{OptionID: "no", Kind: "reject_once"},
	}
	for _, tc := range []struct {
		approved bool
		want     string
	}{{true, "single"}, {false, "no"}} {
		got := resolveAcpOutcome(options, ApprovalDecision{Approved: tc.approved, OptionID: "Approve"})["outcome"].(map[string]any)
		if got["optionId"] != tc.want {
			t.Errorf("got %v, want %s", got, tc.want)
		}
	}
	got := resolveAcpOutcome(options[:1], ApprovalDecision{Approved: true, OptionID: "Approve"})["outcome"].(map[string]any)
	if got["outcome"] != "cancelled" {
		t.Fatalf("no single-use choice: %v", got)
	}
}
