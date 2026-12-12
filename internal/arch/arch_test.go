// Package arch holds architecture guard tests.
package arch

import (
	"os/exec"
	"strings"
	"testing"
)

// TestCoreDoesNotImportWails enforces the shell/core decoupling rule: only
// internal/desktop may depend on Wails, directly or transitively.
func TestCoreDoesNotImportWails(t *testing.T) {
	pkgs, err := exec.Command("go", "list", "github.com/yunzck8s/navis/internal/...").Output()
	if err != nil {
		t.Fatalf("go list: %v", err)
	}
	// Check the transitive dependency set of every non-desktop package.
	for _, pkg := range strings.Fields(string(pkgs)) {
		if strings.Contains(pkg, "/internal/desktop") {
			continue
		}
		deps, err := exec.Command("go", "list", "-deps", pkg).Output()
		if err != nil {
			t.Fatalf("go list -deps %s: %v", pkg, err)
		}
		for _, dep := range strings.Fields(string(deps)) {
			if strings.HasPrefix(dep, "github.com/wailsapp/wails") {
				t.Errorf("%s must not depend on %s (only internal/desktop may import Wails)", pkg, dep)
				break
			}
		}
	}
}
