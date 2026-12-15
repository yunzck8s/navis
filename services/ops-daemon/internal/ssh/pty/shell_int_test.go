package pty

import (
	"bytes"
	"context"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func TestOSC633NonceValidationAndCommandHistory(t *testing.T) {
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	_ = st.UpsertSSHHost(context.Background(), store.SSHHost{
		ID: "h1", Title: "web-01", Host: "10.0.0.1", Port: 22, Username: "ops", AuthType: "none",
	}, false)

	nonce := "deadbeef01234567"
	sc := newOSC633Scanner(nonce)
	t0 := time.Now().UTC()

	// 1. Valid CWD + valid Nonce command + exec + end -> recorded in SQLite.
	stream := "\x1b]633;P;Cwd=/var/log\x07" +
		"\x1b]633;B\x07" +
		"\x1b]633;E;systemctl status nginx;" + nonce + "\x07" +
		"\x1b]633;C\x07"
	evs1 := sc.Feed([]byte(stream), t0)
	if len(evs1) != 3 || evs1[0].Kind != "cwd" || evs1[0].CWD != "/var/log" || evs1[2].Kind != "cmd_exec" || evs1[2].Command != "systemctl status nginx" {
		t.Fatalf("unexpected OSC 633 events: %+v", evs1)
	}

	evs2 := sc.Feed([]byte("\x1b]633;D;0\x07"), t0.Add(120*time.Millisecond))
	if len(evs2) != 1 || evs2[0].Kind != "cmd_end" || evs2[0].ExitCode == nil || *evs2[0].ExitCode != 0 || evs2[0].DurationMs == nil || *evs2[0].DurationMs != 120 {
		t.Fatalf("unexpected cmd_end event: %+v", evs2)
	}
	recordCommandHistory(st, "h1", "s1", evs2[0])

	// 2. Spoofed OSC 633;E with WRONG nonce MUST be ignored!
	spoof := "\x1b]633;E;rm -rf /;WRONG_NONCE\x07\x1b]633;C\x07\x1b]633;D;0\x07"
	evsSpoof := sc.Feed([]byte(spoof), t0.Add(time.Second))
	for _, ev := range evsSpoof {
		if ev.Command != "" {
			t.Fatalf("spoofed nonce command leaked: %+v", ev)
		}
		recordCommandHistory(st, "h1", "s1", ev)
	}

	// 3. Sensitive command with valid nonce MUST NOT be persisted to SQLite history.
	secretStream := "\x1b]633;E;export API_KEY=sk_live_secret123;" + nonce + "\x07\x1b]633;C\x07\x1b]633;D;0\x07"
	evsSecret := sc.Feed([]byte(secretStream), t0.Add(2*time.Second))
	for _, ev := range evsSecret {
		recordCommandHistory(st, "h1", "s1", ev)
	}

	// Verify only the clean command exists in SQLite history.
	hist, err := st.SearchSSHCommandHistory(context.Background(), "h1", "", 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(hist) != 1 || hist[0].CommandText != "systemctl status nginx" || hist[0].CWD != "/var/log" {
		t.Fatalf("expected exactly 1 clean history item, got %+v", hist)
	}
}

func TestIsSensitiveCommandFilters(t *testing.T) {
	sensitive := []string{
		" leading-space-cmd",
		"export DB_PASSWORD=hunter2",
		"passwd root",
		"PGPASSWORD=secret psql -U postgres",
		"curl -H 'Authorization: Bearer tok123' https://api",
		"sudo -S systemctl restart app",
	}
	for _, c := range sensitive {
		if !IsSensitiveCommand(c) {
			t.Errorf("expected sensitive command %q to be filtered", c)
		}
	}
	safe := []string{"ls -la /etc", "df -h", "journalctl -u nginx -n 50"}
	for _, c := range safe {
		if IsSensitiveCommand(c) {
			t.Errorf("expected safe command %q NOT to be filtered", c)
		}
	}
}

func TestZmodemDetectorAndHubDecisions(t *testing.T) {
	var det zmodemDetector
	now := time.Now()

	// Split ZRQINIT header across two byte chunks: "**\x18" + "B00..."
	if _, ok := det.Feed([]byte("ready **\x18"), now); ok {
		t.Fatal("partial header should not trigger offer yet")
	}
	dir, ok := det.Feed([]byte("B00000000000000\r\n"), now.Add(10*time.Millisecond))
	if !ok || dir != "download" {
		t.Fatalf("expected download offer for ZRQINIT, got dir=%q ok=%v", dir, ok)
	}

	hub := NewZmodemHub()
	var written []byte
	offer := hub.RegisterOffer("s1", "h1", dir, func(b []byte) bool {
		written = append(written, b...)
		return true
	})

	// Cancel sends ZMODEM abort CAN sequence.
	if err := hub.HandleDecision(offer.OfferID, "cancel", ""); err != nil {
		t.Fatalf("HandleDecision cancel failed: %v", err)
	}
	if !bytes.Equal(written, zmodemAbortSeq) {
		t.Fatalf("expected zmodem abort sequence, got %x", written)
	}

	// Second decision on same offer returns NOT_FOUND.
	err := hub.HandleDecision(offer.OfferID, "accept", "/tmp")
	se, ok := types.AsError(err)
	if !ok || se.Code != types.ErrCodeNotFound {
		t.Fatalf("expected NOT_FOUND on resolved offer, got %v", err)
	}

	// Invalid action returns INVALID.
	err = hub.HandleDecision("any", "rm -rf", "")
	se, ok = types.AsError(err)
	if !ok || se.Code != types.ErrCodeInvalid {
		t.Fatalf("expected INVALID action error, got %v", err)
	}
}
