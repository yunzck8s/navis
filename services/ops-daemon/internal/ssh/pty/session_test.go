package pty

import "testing"

func TestOSC7ScannerSplitChunksAndTerminators(t *testing.T) {
	var sc osc7Scanner

	// BEL-terminated OSC 7 split across multiple chunks with URL-encoded space.
	if got := sc.Feed([]byte("prompt \x1b]7;file://web01/var/")); len(got) != 0 {
		t.Fatalf("unexpected partial match: %v", got)
	}
	got := sc.Feed([]byte("my%20app\x07$ "))
	if len(got) != 1 || got[0] != "/var/my app" {
		t.Fatalf("expected [/var/my app], got %v", got)
	}

	// ST-terminated (\x1b\\) OSC 7.
	got2 := sc.Feed([]byte("\x1b]7;file://host/etc/nginx\x1b\\"))
	if len(got2) != 1 || got2[0] != "/etc/nginx" {
		t.Fatalf("expected [/etc/nginx], got %v", got2)
	}
}
