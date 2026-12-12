package core

import (
	"runtime"
	"testing"
)

func TestInfo(t *testing.T) {
	got := Info()
	if got.Name != "Navis" || got.Version == "" {
		t.Fatalf("unexpected identity: %+v", got)
	}
	if got.OS != runtime.GOOS || got.Arch != runtime.GOARCH {
		t.Fatalf("platform mismatch: %+v", got)
	}
}
