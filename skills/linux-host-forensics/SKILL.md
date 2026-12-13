---
name: linux-host-forensics
description: Read-only-first Linux host diagnostics SOP covering systemd, journald, disk/inodes, memory/OOM, and nginx/sockets with strict HITL approval gates before any remediation.
tier: bundled
category: linux-ops
version: "1.0.0"
---

# Linux Host Forensics & Diagnostics SOP

Follow this disciplined, **read-only-first** diagnostic sequence when investigating Linux server outages, performance degradation, failed daemons, disk exhaustion, or reverse-proxy errors.

## Non-Negotiable Safety Contract

1. **Read-Only First**: During triage, run ONLY non-destructive observation commands (`systemctl status`, `journalctl`, `df`, `free`, `ss`, `nginx -t`, `dmesg`). Never modify state while collecting evidence.
2. **Approval-Gated Remediation**: Before executing ANY mutating or destructive command (`systemctl restart/stop`, `kill`, `rm`, `truncate`, editing `/etc/*`, reloading `nginx`, modifying firewall rules), you MUST stop and present:
   - Exact command(s) or config diff
   - Evidence justifying the fix
   - Impact / service interruption window
   - Concrete rollback step
   Wait for explicit Navis HITL approval before proceeding.
3. **Secret Hygiene**: Redact credentials, TLS private keys, auth headers, and `.env` values before quoting logs in chat or saving forensic reports to `outputs/`.

See [references/readonly-diagnostic-commands.md](references/readonly-diagnostic-commands.md) for exact read-only commands and paired approval-gated remediation templates.

## 5-Stage Diagnostic Sequence

### Stage 1: System Baseline & `systemd`
- Capture uptime, load average vs vCPU count (`uptime`, `nproc`), and failed units (`systemctl --failed --no-pager`).
- For each failing unit, capture `systemctl status <unit> --no-pager -l` and its unit definition (`systemctl cat <unit>`).

### Stage 2: `journald` & Kernel Ring Buffer
- Query high-severity logs scoped to the incident window:
  `journalctl -u <unit> --since "1 hour ago" -p warning..emerg --no-pager -n 200`
- Check kernel errors, filesystem remounts (`ro`), hardware/network resets, and OOM kills:
  `journalctl -k --since "2 hours ago" -p err..emerg --no-pager`

### Stage 3: Disk Space, Inodes & Open Deleted Files
- Check both **block usage** (`df -hT`) and **inode exhaustion** (`df -i`) — 100% inodes causes `No space left on device` even when GBs appear free.
- When `df` disagrees with `du`, check for **deleted-but-still-open file descriptors** (typically unrotated log files held by a running daemon):
  `lsof +L1` or `find /proc/*/fd -ls 2>/dev/null | grep '(deleted)'`
- Check I/O wait saturation via `vmstat 1 3` or `iostat -xz 1 2` (if `sysstat` is installed).

### Stage 4: Memory, Swap & OOM Killer
- Inspect available memory (not just "free" — account for `buff/cache` and `MemAvailable`): `free -h` and `/proc/meminfo`.
- Check top RSS consumers (`ps aux --sort=-%mem | head -n 15`) and kernel OOM invocations (`journalctl -k | grep -iE 'killed process|out of memory' | tail -n 20`).

### Stage 5: Nginx, Listening Sockets & Upstream Health
- Validate syntax without touching live workers: `nginx -t`.
- Inspect active listeners and connection states (e.g., `TIME_WAIT` / `CLOSE_WAIT` / `SYN-RECV` floods): `ss -s` and `ss -tulpn`.
- Inspect recent `5xx`, upstream timeout, or worker connection exhaustion entries in nginx error logs (`tail -n 100 /var/log/nginx/error.log`), and verify TLS leaf certificate expiry with `openssl x509 -noout -dates`.

## Forensic Deliverable

Summarize findings in four concise blocks:
1. **Host & Symptom Summary** (hostname, kernel, load, failing services)
2. **Primary Bottleneck / Failure Signal** (exact log/metric proof)
3. **Root Cause Analysis** (distinguishing primary cause vs secondary symptoms)
4. **Approval-Gated Remediation Plan** (commands, risk, rollback)

For audit trails or multi-host investigations, export the sanitized evidence bundle into `outputs/` (`.md`, `.docx`, or `.xlsx`).
