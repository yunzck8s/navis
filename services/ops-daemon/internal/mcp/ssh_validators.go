package mcp

import (
	"fmt"
	"path"
	"regexp"
	"strings"
)

var (
	validSystemdUnitRe = regexp.MustCompile(`^[a-zA-Z0-9@_.:-]+$`)
	validSinceRe       = regexp.MustCompile(`^[a-zA-Z0-9_: .+TZ/-]{1,64}$`)
	prodHostNameRe     = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])prod(?:uction)?(?:$|[^a-z0-9])`)
	secretOutputRe     = regexp.MustCompile(`(?i)(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|((?:password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*)([^\s'"]+))`)
)

// IsProdSSHHost mirrors UI opsTheme.isProdEnv: returns true when envTag is "prod"
// or when envTag is empty and title/host matches a prod/production token.
func IsProdSSHHost(envTag, title, host string) bool {
	tag := strings.ToLower(strings.TrimSpace(envTag))
	if tag == "prod" || tag == "production" {
		return true
	}
	if tag != "" {
		return false
	}
	return prodHostNameRe.MatchString(title) || prodHostNameRe.MatchString(host)
}

// ValidateSystemdUnit verifies a systemd unit name has zero shell metacharacters or flag injection.
func ValidateSystemdUnit(unit string) error {
	u := strings.TrimSpace(unit)
	if u == "" || len(u) > 256 {
		return fmt.Errorf("systemd unit name is required (max 256 chars)")
	}
	if strings.HasPrefix(u, "-") {
		return fmt.Errorf("systemd unit name must not start with '-'")
	}
	if !validSystemdUnitRe.MatchString(u) {
		return fmt.Errorf("invalid systemd unit name %q", unit)
	}
	return nil
}

// IsSensitiveRemotePath classifies remote paths whose contents may contain credentials
// or private keys, triggering mandatory HITL RiskMutating escalation (§5.2).
func IsSensitiveRemotePath(remotePath string) bool {
	cleaned := strings.ToLower(path.Clean(strings.TrimSpace(remotePath)))
	base := path.Base(cleaned)

	exactPaths := []string{
		"/etc/shadow",
		"/etc/gshadow",
		"/etc/sudoers",
		"/etc/master.passwd",
	}
	for _, p := range exactPaths {
		if cleaned == p || strings.HasPrefix(cleaned, p+"/") || strings.HasPrefix(cleaned, "/etc/sudoers.d/") {
			return true
		}
	}

	if strings.Contains(cleaned, "/.ssh/") || strings.HasPrefix(cleaned, ".ssh/") {
		if base != "config" && base != "known_hosts" && !strings.HasSuffix(base, ".pub") {
			return true
		}
	}

	sensitiveBases := []string{
		"id_rsa", "id_ed25519", "id_ecdsa", "id_dsa",
		".env", ".netrc", ".pgpass", ".my.cnf",
		"vault-dek.sealed", "credentials", "secrets.yaml", "secrets.yml",
		"kubeconfig",
	}
	for _, sb := range sensitiveBases {
		if base == sb || strings.HasPrefix(base, ".env.") {
			return true
		}
	}

	sensitiveExts := []string{".pem", ".key", ".p12", ".pfx", ".jks", ".kdbx"}
	for _, ext := range sensitiveExts {
		if strings.HasSuffix(base, ext) {
			return true
		}
	}
	return false
}

// RedactSensitiveText masks private key blocks and common secret key=value assignments.
func RedactSensitiveText(raw string) string {
	return secretOutputRe.ReplaceAllStringFunc(raw, func(match string) string {
		if strings.HasPrefix(strings.ToUpper(match), "-----BEGIN") {
			return "[REDACTED_PRIVATE_KEY]"
		}
		if idx := strings.IndexAny(match, ":="); idx >= 0 {
			return match[:idx+1] + " [REDACTED]"
		}
		return "[REDACTED]"
	})
}

var readonlyCommandAllowlist = map[string]bool{
	"df": true, "du": true, "free": true, "ps": true, "ss": true,
	"netstat": true, "ip": true, "uname": true, "uptime": true,
	"hostname": true, "whoami": true, "id": true, "date": true,
	"timedatectl": true, "lscpu": true, "lsblk": true, "lsmod": true,
	"ls": true, "stat": true, "file": true, "cat": true, "head": true,
	"tail": true, "wc": true, "grep": true, "egrep": true, "fgrep": true,
	"awk": true, "sed": true, "sort": true, "uniq": true, "cut": true,
	"tr": true, "find": true, "lsof": true, "dmesg": true, "sysctl": true,
	"systemctl": true, "journalctl": true, "nginx": true, "apachectl": true,
	"docker": true, "crictl": true, "mount": true, "swapon": true,
	"vmstat": true, "iostat": true, "mpstat": true, "sar": true,
	"top": true, "env": true, "printenv": true, "nproc": true, "lsattr": true,
}

// ValidateReadonlyShellCommand performs lexical validation on a shell command string
// to decide whether ssh_exec_readonly may auto-allow it (RiskReadOnly) or must
// escalate it to HITL RiskMutating/RiskDestructive approval.
func ValidateReadonlyShellCommand(cmd string) (bool, string) {
	trimmed := strings.TrimSpace(cmd)
	if trimmed == "" {
		return false, "empty command"
	}
	if strings.ContainsAny(trimmed, "\r\n\x00") {
		return false, "multiline or NUL-byte commands require approval"
	}

	// Tokenize respecting single and double quotes while detecting shell metacharacters.
	segments, reason := splitReadonlyPipeline(trimmed)
	if reason != "" {
		return false, reason
	}
	if len(segments) == 0 {
		return false, "empty pipeline"
	}

	for _, seg := range segments {
		if len(seg) == 0 {
			return false, "empty pipe segment"
		}
		bin := path.Base(seg[0])
		if !readonlyCommandAllowlist[bin] {
			return false, fmt.Sprintf("command %q is not in the read-only allowlist", bin)
		}
		if ok, why := validateReadonlyArgs(bin, seg[1:]); !ok {
			return false, why
		}
	}
	return true, ""
}

func splitReadonlyPipeline(cmd string) ([][]string, string) {
	var (
		segments [][]string
		curSeg   []string
		curTok   strings.Builder
		inSingle bool
		inDouble bool
		escaped  bool
	)
	flushTok := func() {
		if curTok.Len() > 0 {
			curSeg = append(curSeg, curTok.String())
			curTok.Reset()
		}
	}

	for i := 0; i < len(cmd); i++ {
		c := cmd[i]
		if escaped {
			curTok.WriteByte(c)
			escaped = false
			continue
		}
		if inSingle {
			if c == '\'' {
				inSingle = false
			} else {
				curTok.WriteByte(c)
			}
			continue
		}
		if inDouble {
			switch c {
			case '"':
				inDouble = false
			case '\\':
				escaped = true
			case '`':
				return nil, "backtick command substitution is not allowed in read-only mode"
			case '$':
				if i+1 < len(cmd) && (cmd[i+1] == '(' || cmd[i+1] == '{') {
					return nil, "command/variable expansion is not allowed in read-only mode"
				}
				curTok.WriteByte(c)
			default:
				curTok.WriteByte(c)
			}
			continue
		}

		switch c {
		case '\\':
			escaped = true
		case '\'':
			inSingle = true
		case '"':
			inDouble = true
		case ' ', '\t':
			flushTok()
		case '|':
			if i+1 < len(cmd) && cmd[i+1] == '|' {
				return nil, "logical OR chaining (||) requires approval"
			}
			flushTok()
			if len(curSeg) == 0 {
				return nil, "empty pipeline segment"
			}
			segments = append(segments, curSeg)
			curSeg = nil
		case ';', '&', '`', '(', ')', '{', '}':
			return nil, fmt.Sprintf("shell control operator %q is not allowed in read-only mode", string(c))
		case '$':
			if i+1 < len(cmd) && cmd[i+1] == '(' {
				return nil, "command substitution $() is not allowed in read-only mode"
			}
			curTok.WriteByte(c)
		case '>', '<':
			// Allow benign stderr suppression "2>/dev/null" only.
			if c == '>' && curTok.String() == "2" && strings.HasPrefix(cmd[i+1:], "/dev/null") {
				curTok.Reset()
				i += len("/dev/null")
				continue
			}
			return nil, fmt.Sprintf("shell redirection %q is not allowed in read-only mode", string(c))
		default:
			curTok.WriteByte(c)
		}
	}
	if inSingle || inDouble || escaped {
		return nil, "unterminated quote or escape sequence"
	}
	flushTok()
	if len(curSeg) > 0 {
		segments = append(segments, curSeg)
	}
	return segments, ""
}

func validateReadonlyArgs(bin string, args []string) (bool, string) {
	switch bin {
	case "sed":
		for _, a := range args {
			if a == "-i" || strings.HasPrefix(a, "-i") || a == "--in-place" || strings.HasPrefix(a, "--in-place=") {
				return false, "sed in-place editing (-i) is not read-only"
			}
		}
	case "find":
		for _, a := range args {
			switch a {
			case "-delete", "-exec", "-execdir", "-ok", "-okdir", "-fprint", "-fprintf", "-fls":
				return false, fmt.Sprintf("find flag %q is not read-only", a)
			}
		}
	case "awk":
		for _, a := range args {
			if strings.Contains(a, "system(") || strings.Contains(a, "getline") {
				return false, "awk system()/getline is not read-only"
			}
		}
	case "sysctl":
		for _, a := range args {
			if a == "-w" || a == "--write" || a == "-p" || a == "--load" || strings.Contains(a, "=") {
				return false, "sysctl write operations are not read-only"
			}
		}
	case "systemctl":
		if len(args) == 0 {
			return true, ""
		}
		allowedSub := map[string]bool{
			"status": true, "cat": true, "show": true, "is-active": true,
			"is-enabled": true, "is-failed": true, "list-units": true,
			"list-unit-files": true, "list-timers": true, "list-sockets": true,
			"list-dependencies": true, "--failed": true,
		}
		for _, a := range args {
			if strings.HasPrefix(a, "-") && a != "--failed" {
				continue
			}
			if !allowedSub[a] {
				return false, fmt.Sprintf("systemctl subcommand %q is not read-only", a)
			}
			break
		}
	case "nginx":
		for _, a := range args {
			if a == "-s" {
				return false, "nginx -s signal is not read-only"
			}
		}
	case "docker", "crictl":
		if len(args) == 0 {
			return false, bin + " requires a read-only subcommand"
		}
		switch args[0] {
		case "ps", "images", "logs", "inspect", "info", "version", "pods", "stats":
		default:
			return false, fmt.Sprintf("%s subcommand %q is not read-only", bin, args[0])
		}
	case "ip":
		for _, a := range args {
			switch a {
			case "add", "del", "delete", "set", "flush", "replace", "change":
				return false, fmt.Sprintf("ip subcommand %q is not read-only", a)
			}
		}
	case "cat", "head", "tail", "stat", "grep", "egrep", "fgrep", "less":
		for _, a := range args {
			if !strings.HasPrefix(a, "-") && IsSensitiveRemotePath(a) {
				return false, fmt.Sprintf("reading sensitive path %q requires approval", a)
			}
		}
	}
	return true, ""
}

func shellSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

// ComputeUnifiedDiff generates a clean standard Unified Diff between oldText and newText
// suitable for ApprovalMeta.DiffPreview and MonacoDiffModal.
func ComputeUnifiedDiff(filePath, oldText, newText string) string {
	if oldText == newText {
		return fmt.Sprintf("--- a%s\n+++ b%s\n(no changes)\n", ensureLeadingSlash(filePath), ensureLeadingSlash(filePath))
	}
	a := splitLinesPreserve(oldText)
	b := splitLinesPreserve(newText)

	// Guard LCS DP memory for very large files by falling back to compact hunk summary.
	if len(a)*len(b) > 2_000_000 {
		return fmt.Sprintf("--- a%s\n+++ b%s\n@@ -1,%d +1,%d @@\n(diff truncated: %d -> %d lines)\n",
			ensureLeadingSlash(filePath), ensureLeadingSlash(filePath), len(a), len(b), len(a), len(b))
	}

	type diffOp struct {
		kind byte // ' ', '-', '+'
		line string
	}

	n, m := len(a), len(b)
	dp := make([][]int, n+1)
	for i := range dp {
		dp[i] = make([]int, m+1)
	}
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			if a[i] == b[j] {
				dp[i][j] = dp[i+1][j+1] + 1
			} else if dp[i+1][j] >= dp[i][j+1] {
				dp[i][j] = dp[i+1][j]
			} else {
				dp[i][j] = dp[i][j+1]
			}
		}
	}

	var ops []diffOp
	i, j := 0, 0
	for i < n && j < m {
		if a[i] == b[j] {
			ops = append(ops, diffOp{' ', a[i]})
			i++
			j++
		} else if dp[i+1][j] >= dp[i][j+1] {
			ops = append(ops, diffOp{'-', a[i]})
			i++
		} else {
			ops = append(ops, diffOp{'+', b[j]})
			j++
		}
	}
	for ; i < n; i++ {
		ops = append(ops, diffOp{'-', a[i]})
	}
	for ; j < m; j++ {
		ops = append(ops, diffOp{'+', b[j]})
	}

	var out strings.Builder
	fmt.Fprintf(&out, "--- a%s\n+++ b%s\n", ensureLeadingSlash(filePath), ensureLeadingSlash(filePath))
	fmt.Fprintf(&out, "@@ -1,%d +1,%d @@\n", n, m)
	const maxDiffBytes = 16 * 1024
	for _, op := range ops {
		if out.Len() >= maxDiffBytes {
			out.WriteString("...(diff truncated)\n")
			break
		}
		out.WriteByte(op.kind)
		out.WriteString(op.line)
		out.WriteByte('\n')
	}
	return out.String()
}

func splitLinesPreserve(s string) []string {
	if s == "" {
		return nil
	}
	norm := strings.ReplaceAll(s, "\r\n", "\n")
	norm = strings.TrimSuffix(norm, "\n")
	if norm == "" {
		return nil
	}
	return strings.Split(norm, "\n")
}

func ensureLeadingSlash(p string) string {
	if strings.HasPrefix(p, "/") {
		return p
	}
	return "/" + p
}
