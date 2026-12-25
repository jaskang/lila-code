package store

import (
	"database/sql"
	"path/filepath"
	"testing"
)

func TestUpgradeAndRestartRecovery(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.db")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE active_work(room_id TEXT PRIMARY KEY,state_json TEXT NOT NULL,updated_at TEXT NOT NULL);
    INSERT INTO active_work VALUES('room','{"room_id":"room","original_request":"legacy","status":"waiting_user"}','');
    CREATE TABLE client_receipts(room_id TEXT,client_message_id TEXT,event_id TEXT DEFAULT '',seq INTEGER DEFAULT 0,status TEXT,created_at TEXT,PRIMARY KEY(room_id,client_message_id));
    INSERT INTO client_receipts VALUES('room','old','',0,'pending','');`)
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	event, err := s.AppendEvent("room", "user_message", map[string]any{"metadata": map[string]string{"client_message_id": "old"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, won, err := s.ClaimClientMessage("room", "steer", "fingerprint"); err != nil || !won {
		t.Fatal(err)
	}
	if err := s.MarkDispatching("room", "steer"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := s.ReconcileAfterRestart(); err != nil {
			t.Fatal(err)
		}
		work, err := s.GetActiveWork("room", "")
		if err != nil || work == nil || work.OriginalRequest != "legacy" || work.Status != "interrupted" {
			t.Fatal(work, err)
		}
		if other, err := s.GetActiveWork("room", "other"); err != nil || other != nil {
			t.Fatal(other, err)
		}
		receipt, err := s.GetClientReceipt("room", "old")
		if err != nil || !receipt.Accepted || receipt.Seq != event.Seq {
			t.Fatal(receipt, err)
		}
		if rec, won, err := s.ClaimClientMessage("room", "steer", "fingerprint"); err == nil || won || rec != nil {
			t.Fatal("ambiguous dispatch replayed", rec, err)
		}
	}
}

func TestLostClaimRollsBackEvent(t *testing.T) {
	s, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err := s.AcceptMessage("r", "lost", map[string]string{"text": "ghost"}); err == nil {
		t.Fatal("accepted without claim")
	}
	if seq, err := s.LatestSeq(); err != nil || seq != 0 {
		t.Fatal(seq, err)
	}
}
