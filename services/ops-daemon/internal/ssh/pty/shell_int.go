package pty

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	pkgsftp "github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	shellIntegrationDir       = ".navis-shell"
	shellIntegrationVersion   = "integration-v1.sh"
	maxStagedShellVersions    = 3
	maxStagedShellDirBytes    = 2 * 1024 * 1024 // 2 MiB hard cap (§3.3)
	maxShellCommandRecordLen  = 4096
)

const posixShellIntegrationScript = `# Navis Shell Integration (OSC 633) - read-only prompt & command boundary hooks
[ -z "${NAVIS_OSC_NONCE:-}" ] && return 0 2>/dev/null || true
__navis_osc() { printf '\033]633;%s\007' "$1"; }
__navis_cwd() { __navis_osc "P;Cwd=$PWD"; }
if [ -n "${BASH_VERSION:-}" ]; then
  __navis_preexec_done=""
  __navis_preexec() {
    [ -n "$__navis_preexec_done" ] && return
    __navis_preexec_done=1
    __navis_osc "E;${BASH_COMMAND};${NAVIS_OSC_NONCE}"
    __navis_osc "C"
  }
  __navis_precmd() {
    local __ec=$?
    if [ -n "$__navis_preexec_done" ]; then
      __navis_osc "D;${__ec}"
      __navis_preexec_done=""
    fi
    __navis_cwd
    __navis_osc "A"
    __navis_osc "B"
  }
  trap '__navis_preexec' DEBUG
  PROMPT_COMMAND="__navis_precmd${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
elif [ -n "${ZSH_VERSION:-}" ]; then
  autoload -Uz add-zsh-hook 2>/dev/null || true
  __navis_z_preexec() {
    __navis_osc "E;${1};${NAVIS_OSC_NONCE}"
    __navis_osc "C"
  }
  __navis_z_precmd() {
    local __ec=$?
    __navis_osc "D;${__ec}"
    __navis_cwd
    __navis_osc "A"
    __navis_osc "B"
  }
  add-zsh-hook preexec __navis_z_preexec 2>/dev/null || true
  add-zsh-hook precmd __navis_z_precmd 2>/dev/null || true
fi
`

var sensitiveCmdRe = regexp.MustCompile(`(?i)(password\s*=|passwd\b|passphrase\s*=|secret\s*=|token\s*=|api[_-]?key\s*=|authorization:|bearer\s+[a-z0-9._-]+|begin\s+[a-z ]*private\s+key|pgpassword=|aws_secret_access_key=|mysql\s+.*-p\S+|sudo\s+-S)`)

// IsSensitiveCommand reports whether cmd likely contains credentials and must
// NOT be persisted into SQLite ssh_command_history.
func IsSensitiveCommand(cmd string) bool {
	if cmd == "" || strings.HasPrefix(cmd, " ") || strings.HasPrefix(cmd, "\t") {
		return true
	}
	trimmed := strings.TrimSpace(cmd)
	if trimmed == "" {
		return true
	}
	return sensitiveCmdRe.MatchString(trimmed)
}

func newSessionNonce() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// stageShellIntegrationScript atomically writes ~/.navis-shell/integration-v1.sh
// over SFTP (temp -> chmod 0600 -> PosixRename) enforcing <= 3 versions and <= 2 MiB.
func stageShellIntegrationScript(client *ssh.Client) (string, error) {
	sc, err := pkgsftp.NewClient(client)
	if err != nil {
		return "", err
	}
	defer sc.Close()

	homeDir, err := sc.RealPath(".")
	if err != nil {
		return "", err
	}
	baseDir := path.Join(homeDir, shellIntegrationDir)
	if err := sc.MkdirAll(baseDir); err != nil {
		return "", err
	}
	_ = sc.Chmod(baseDir, 0o700)

	// Enforce version count (<= 3) and total directory size cap (<= 2 MiB).
	enforceStagedBudget(sc, baseDir)

	targetPath := path.Join(baseDir, shellIntegrationVersion)
	payload := []byte(posixShellIntegrationScript)
	if len(payload) > maxStagedShellDirBytes {
		return "", fmt.Errorf("shell integration script exceeds 2 MiB limit")
	}

	tmpPath := path.Join(baseDir, ".navis-part-"+newSessionNonce()[:12])
	f, err := sc.OpenFile(tmpPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return "", err
	}
	if _, err := f.Write(payload); err != nil {
		_ = f.Close()
		_ = sc.Remove(tmpPath)
		return "", err
	}
	if err := f.Close(); err != nil {
		_ = sc.Remove(tmpPath)
		return "", err
	}
	_ = sc.Chmod(tmpPath, 0o600)

	if err := sc.PosixRename(tmpPath, targetPath); err != nil {
		if err2 := sc.Rename(tmpPath, targetPath); err2 != nil {
			_ = sc.Remove(targetPath)
			if err3 := sc.Rename(tmpPath, targetPath); err3 != nil {
				_ = sc.Remove(tmpPath)
				return "", err3
			}
		}
	}
	return targetPath, nil
}

func enforceStagedBudget(sc *pkgsftp.Client, baseDir string) {
	entries, err := sc.ReadDir(baseDir)
	if err != nil {
		return
	}
	type stagedFile struct {
		name    string
		size    int64
		modTime time.Time
	}
	var (
		versions []stagedFile
		total    int64
	)
	for _, fi := range entries {
		if fi.IsDir() {
			continue
		}
		if strings.HasPrefix(fi.Name(), ".navis-part-") {
			_ = sc.Remove(path.Join(baseDir, fi.Name()))
			continue
		}
		total += fi.Size()
		if strings.HasPrefix(fi.Name(), "integration-") && strings.HasSuffix(fi.Name(), ".sh") {
			versions = append(versions, stagedFile{name: fi.Name(), size: fi.Size(), modTime: fi.ModTime()})
		}
	}
	sort.Slice(versions, func(i, j int) bool {
		return versions[i].modTime.Before(versions[j].modTime)
	})
	for len(versions) >= maxStagedShellVersions || total > maxStagedShellDirBytes {
		if len(versions) == 0 {
			break
		}
		oldest := versions[0]
		versions = versions[1:]
		if oldest.name == shellIntegrationVersion && len(versions) > 0 {
			continue
		}
		_ = sc.Remove(path.Join(baseDir, oldest.name))
		total -= oldest.size
	}
}

// osc633Scanner parses OSC 633 shell integration sequences across arbitrary byte
// chunks with strict per-session Nonce verification for command lines (633;E).
type osc633Scanner struct {
	nonce        string
	buf          []byte
	pendingCmd   string
	cmdStartedAt time.Time
	lastCwd      string
}

func newOSC633Scanner(nonce string) *osc633Scanner {
	return &osc633Scanner{nonce: nonce}
}

func (o *osc633Scanner) Feed(chunk []byte, now time.Time) []types.OscEvent {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	o.buf = append(o.buf, chunk...)
	if len(o.buf) > maxOSCBufBytes*2 {
		o.buf = append([]byte(nil), o.buf[len(o.buf)-maxOSCBufBytes:]...)
	}

	var events []types.OscEvent
	prefix := []byte("\x1b]633;")

	for {
		idx := bytes.Index(o.buf, prefix)
		if idx < 0 {
			if len(o.buf) >= len(prefix) {
				o.buf = append([]byte(nil), o.buf[len(o.buf)-(len(prefix)-1):]...)
			}
			break
		}
		start := idx + len(prefix)
		rest := o.buf[start:]

		belIdx := bytes.IndexByte(rest, 0x07)
		stIdx := bytes.Index(rest, []byte("\x1b\\"))
		endIdx := -1
		termLen := 0
		switch {
		case belIdx >= 0 && (stIdx < 0 || belIdx < stIdx):
			endIdx = belIdx
			termLen = 1
		case stIdx >= 0:
			endIdx = stIdx
			termLen = 2
		}

		if endIdx < 0 {
			if len(o.buf)-idx > maxOSCBufBytes {
				o.buf = nil
			} else {
				o.buf = append([]byte(nil), o.buf[idx:]...)
			}
			break
		}

		body := string(rest[:endIdx])
		o.buf = append([]byte(nil), rest[endIdx+termLen:]...)
		if ev, ok := o.handleBody(body, now); ok {
			events = append(events, ev)
		}
	}
	return events
}

func (o *osc633Scanner) handleBody(body string, now time.Time) (types.OscEvent, bool) {
	if body == "" {
		return types.OscEvent{}, false
	}
	code, arg, _ := strings.Cut(body, ";")
	switch code {
	case "B":
		return types.OscEvent{Kind: "cmd_start"}, true
	case "E":
		// Format: E;<command>;<nonce>
		// Split from the LAST ';' so commands containing ';' still validate against trailing nonce.
		sep := strings.LastIndexByte(arg, ';')
		if sep < 0 {
			return types.OscEvent{}, false
		}
		cmd := unescapeOSC633(arg[:sep])
		gotNonce := strings.TrimSpace(arg[sep+1:])
		if o.nonce == "" || gotNonce != o.nonce {
			// Strict Nonce mismatch: reject spoofed OSC 633;E output!
			return types.OscEvent{}, false
		}
		if len(cmd) > maxShellCommandRecordLen {
			cmd = cmd[:maxShellCommandRecordLen]
		}
		o.pendingCmd = cmd
		return types.OscEvent{}, false
	case "C":
		o.cmdStartedAt = now
		return types.OscEvent{Kind: "cmd_exec", Command: o.pendingCmd, CWD: o.lastCwd}, true
	case "D":
		exitCode := 0
		if strings.TrimSpace(arg) != "" {
			if v, err := strconv.Atoi(strings.TrimSpace(arg)); err == nil {
				exitCode = v
			}
		}
		var durMs int64
		if !o.cmdStartedAt.IsZero() {
			durMs = now.Sub(o.cmdStartedAt).Milliseconds()
			if durMs < 0 {
				durMs = 0
			}
		}
		cmd := o.pendingCmd
		o.pendingCmd = ""
		o.cmdStartedAt = time.Time{}
		return types.OscEvent{
			Kind:       "cmd_end",
			Command:    cmd,
			CWD:        o.lastCwd,
			ExitCode:   &exitCode,
			DurationMs: &durMs,
		}, true
	case "P":
		if strings.HasPrefix(arg, "Cwd=") {
			cwd := sanitizeCwd(strings.TrimPrefix(arg, "Cwd="))
			if cwd != "" {
				o.lastCwd = cwd
				return types.OscEvent{Kind: "cwd", CWD: cwd}, true
			}
		}
	}
	return types.OscEvent{}, false
}

func unescapeOSC633(s string) string {
	s = strings.ReplaceAll(s, `\x3b`, ";")
	s = strings.ReplaceAll(s, `\\`, `\`)
	return s
}

func recordCommandHistory(st *store.Store, hostID, sessionID string, ev types.OscEvent) {
	if st == nil || ev.Kind != "cmd_end" || IsSensitiveCommand(ev.Command) {
		return
	}
	var dur int64
	if ev.DurationMs != nil {
		dur = *ev.DurationMs
	}
	_ = st.AppendSSHCommandHistory(context.Background(), store.SSHCommandHistoryEntry{
		ID:          "cmd_" + newSessionNonce()[:12],
		HostID:      hostID,
		SessionID:   sessionID,
		CommandText: strings.TrimSpace(ev.Command),
		CWD:         ev.CWD,
		ExitCode:    ev.ExitCode,
		DurationMs:  dur,
		ExecutedAt:  time.Now().UTC(),
	})
}
