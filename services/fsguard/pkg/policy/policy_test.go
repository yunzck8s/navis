package policy

import (
	"errors"
	"path/filepath"
	"testing"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func TestIsWithinRootBoundary(t *testing.T) {
	root := filepath.Clean(filepath.Join(t.TempDir(), "workspace"))

	cases := []struct {
		target string
		want   bool
	}{
		{root, true},
		{filepath.Join(root, "file.txt"), true},
		{filepath.Join(root, "sub", "deep", "a.go"), true},
		{filepath.Join(root, "..", "workspace2", "file.txt"), false}, // sibling prefix trap!
		{filepath.Join(root, "..", "outside.txt"), false},
		{filepath.Dir(root), false},
	}
	for _, tc := range cases {
		if got := isWithinRoot(root, tc.target); got != tc.want {
			t.Errorf("isWithinRoot(%q, %q) = %v, want %v", root, tc.target, got, tc.want)
		}
	}
}

func TestValidateSymlinkTargetAndGlobEdgeCases(t *testing.T) {
	globs := compileGlobs(append(append([]string{}, DefaultHideGlobs...), "secrets/**", "**/token.json"))

	// Escaping symlink targets must fail with ErrPathTraversal.
	if err := validateSymlinkTarget("link", "../outside", vmproto.MountModeRW, globs); !errors.Is(err, ErrPathTraversal) {
		t.Errorf("escape from root = %v, want ErrPathTraversal", err)
	}
	if err := validateSymlinkTarget("a/b/link", "../../../outside", vmproto.MountModeRW, globs); !errors.Is(err, ErrPathTraversal) {
		t.Errorf("deep escape = %v, want ErrPathTraversal", err)
	}
	if err := validateSymlinkTarget("a/link", "/etc/shadow", vmproto.MountModeRW, globs); !errors.Is(err, ErrPathTraversal) {
		t.Errorf("abs posix escape = %v, want ErrPathTraversal", err)
	}
	if err := validateSymlinkTarget("a/link", `C:\Windows\win.ini`, vmproto.MountModeRW, globs); !errors.Is(err, ErrPathTraversal) {
		t.Errorf("abs windows escape = %v, want ErrPathTraversal", err)
	}

	// Symlink targets resolving to hidefs-hidden files must be blocked.
	for _, hiddenTarget := range []string{".env", "../.env.local", "../.git/HEAD", "../secrets/key.txt", "../sub/token.json"} {
		if err := validateSymlinkTarget("dir/link", hiddenTarget, vmproto.MountModeRW, globs); !errors.Is(err, ErrAccessDenied) {
			t.Errorf("hidden target %q = %v, want ErrAccessDenied", hiddenTarget, err)
		}
	}

	// Valid internal relative symlink to non-hidden target succeeds.
	if err := validateSymlinkTarget("dir/sub/link", "../../README.md", vmproto.MountModeRW, globs); err != nil {
		t.Errorf("safe target = %v, want nil", err)
	}
}
