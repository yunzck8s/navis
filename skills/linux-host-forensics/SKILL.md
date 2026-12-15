---
name: linux-host-forensics
description: Read-only-first Linux host diagnostics SOP covering systemd, journald, disk/inodes, memory/OOM, and nginx/sockets with strict HITL approval gates before any remediation.
tier: bundled
category: linux-ops
version: "2.0.0"
---

# Linux Host Forensics & Diagnostics SOP

Follow this disciplined, **read-only-first** diagnostic sequence when investigating Linux server outages, performance degradation, failed daemons, disk exhaustion, or reverse-proxy errors via Navis host-side SSH MCP tools.

## Host-Side SSH MCP Tool Binding & Approval Contract

Navis executes all Linux SSH operations on the **host-side `ops-daemon`** (zero SSH keys, passwords, or `ssh-agent` sockets ever enter the Micro-VM). Always select the lowest-risk dedicated MCP tool for each phase:

### Read-Only Triage Tools (`RiskReadOnly` — Auto-Allowed)
- **`ssh_list_hosts`**: Enumerate configured hosts, folders, environment tags (`PROD` / `STAGING` / `DEV`), and connectivity status (never exposes secrets).
- **`ssh_get_host_metrics`**: Fetch an agentless `XTMON/1` telemetry snapshot (OS/kernel, LoadAvg, CPU, Memory/Swap, Disk, network I/O, and top processes).
- **`ssh_systemd_status`**: Query parameterized read-only `systemctl --failed`, `systemctl status <unit>`, or `systemctl cat <unit>` without arbitrary shell injection.
- **`ssh_journal_query`**: Query parameterized `journalctl` entries by unit, priority, kernel ring (`-k`), and time window with bounded output and automatic redaction.
- **`ssh_sftp_list` / `ssh_sftp_read_text`**: Inspect remote directories and read config/log files (≤256 KB per call; reading sensitive paths like `/etc/shadow`, `*.pem`, `id_rsa`, or `.env` automatically escalates to HITL approval).
- **`ssh_exec_readonly`**: Run strictly allowlisted read-only diagnostic commands (`df`, `free`, `ps`, `ss`, `uname`, `uptime`, `nginx -t`, `lsof +L1`, `vmstat`, `iostat`). Any redirection, pipe-to-write, or non-allowlisted command escalates to `RiskMutating`.

### Approval-Gated Remediation Tools (`ApprovalGate` HITL Required)
- **Mutating (`RiskMutating` — Human Approval; `PROD` hosts forbid `allow_always`)**:
  - **`ssh_sftp_write_diff`**: Atomic config/file edit with mandatory remote-diff preview (`ApprovalMeta.DiffPreview` rendered inline & in Monaco Diff) and temporary-stage + `posix-rename` writeback.
  - **`ssh_systemd_reload_or_restart`**: Reload or restart a specific `systemd` unit with service-impact summary and rollback note.
  - **`ssh_sftp_chmod_chown`**: Change file mode or ownership with explicit target path and recursion impact.
- **Destructive (`RiskDestructive` — Forced Per-Call Human Approval; `allow_always` Hard-Blocked)**:
  - **`ssh_exec_command`**: Arbitrary non-read-only command execution.
  - **`ssh_sudo_exec`**: Scoped elevated command execution (never persists cached `sudo` privileges across unrelated calls).
  - **`ssh_sftp_delete`**: Remote file/directory deletion.
  - **`ssh_signal_process`**: Send `SIGTERM` / `SIGKILL` to a process (backend hard-rejects `pid <= 1`).

## Non-Negotiable Safety Contract

1. **Read-Only First**: During triage, call ONLY the `RiskReadOnly` MCP tools above (`ssh_list_hosts`, `ssh_get_host_metrics`, `ssh_systemd_status`, `ssh_journal_query`, `ssh_sftp_list`, `ssh_sftp_read_text`, `ssh_exec_readonly`). Never mutate host state while gathering evidence.
2. **Approval-Gated Remediation**: Before invoking ANY mutating or destructive tool (`ssh_sftp_write_diff`, `ssh_systemd_reload_or_restart`, `ssh_sftp_chmod_chown`, `ssh_exec_command`, `ssh_sudo_exec`, `ssh_sftp_delete`, `ssh_signal_process`), you MUST stop and present:
   - Target host alias & environment badge (`PROD` highlighted)
   - Exact tool call, command(s), or Unified Diff
   - Read-only evidence justifying the change
   - Impact / service interruption window
   - Concrete rollback step
   Wait for explicit Navis HITL approval before proceeding.
3. **Secret Hygiene**: Redact credentials, TLS private keys, `Authorization` headers, tokens, and `.env` secrets before quoting logs in chat or exporting forensic reports to `outputs/`.

See [references/readonly-diagnostic-commands.md](references/readonly-diagnostic-commands.md) for the full tool-to-command diagnostic matrix and paired HITL remediation templates.

## 5-Stage Diagnostic Sequence

### Stage 1: Host Inventory, System Baseline & `systemd`
- Resolve the target `hostId` via `ssh_list_hosts` (or confirm the active SSH context injected by Navis) and note whether the target is `PROD`.
- Pull an initial `XTMON/1` telemetry snapshot via `ssh_get_host_metrics` (uptime, LoadAvg vs vCPU count, CPU, Memory/Swap, Disk, top processes).
- Inspect degraded services via `ssh_systemd_status` (`--failed`, then `status` + `cat` for each failing unit).

### Stage 2: `journald` & Kernel Ring Buffer
- Query high-severity logs scoped to the incident window with `ssh_journal_query` (unit filter, `since: "1h ago"`, `priority: "warning..emerg"`, bounded line count).
- Query kernel errors, read-only filesystem remounts (`ro`), NIC resets, and OOM kills with `ssh_journal_query` (`kernel: true`, `priority: "err..emerg"`, `since: "2h ago"`).

### Stage 3: Disk Space, Inodes & Open Deleted Files
- Correlate `ssh_get_host_metrics` disk utilization with `ssh_exec_readonly` for both **block usage** (`df -hT`) and **inode exhaustion** (`df -i`) — 100% inode usage causes `No space left on device` even when GBs appear free.
- When `df` disagrees with directory size, check **deleted-but-still-open file descriptors** via `ssh_exec_readonly` (`lsof +L1` or `find /proc/*/fd -ls 2>/dev/null | grep '(deleted)'`).
- Check I/O wait saturation via `ssh_exec_readonly` (`vmstat 1 3` or `iostat -xz 1 2` if `sysstat` is installed).

### Stage 4: Memory, Swap & OOM Killer
- Inspect `MemAvailable`, `buff/cache`, and swap activity from `ssh_get_host_metrics` plus `ssh_exec_readonly` (`free -h`) or `ssh_sftp_read_text` (`/proc/meminfo`).
- Check top RSS consumers (`ssh_exec_readonly`: `ps aux --sort=-%mem | head -n 15`) and cross-reference kernel OOM victims via `ssh_journal_query` (`kernel: true`, pattern `killed process|out of memory`).

### Stage 5: Nginx, Listening Sockets & Upstream Health
- Validate reverse-proxy syntax without touching live workers via `ssh_exec_readonly` (`nginx -t`).
- Inspect active listeners and socket states (`TIME_WAIT` / `CLOSE_WAIT` / `SYN-RECV` floods) via `ssh_exec_readonly` (`ss -s` and `ss -tulpn`).
- Inspect recent `5xx`, upstream timeout, or worker connection exhaustion entries via `ssh_sftp_read_text` (`/var/log/nginx/error.log` tail) or `ssh_exec_readonly` (`tail -n 100 /var/log/nginx/error.log`), and verify TLS leaf certificate expiry (`openssl x509 -noout -dates`).

## Forensic Deliverable

Summarize findings in four concise blocks:
1. **Host & Symptom Summary** (host alias, environment tag, kernel, load, failing services)
2. **Primary Bottleneck / Failure Signal** (exact `ssh_*` MCP log/metric proof)
3. **Root Cause Analysis** (distinguishing primary cause vs secondary symptoms)
4. **Approval-Gated Remediation Plan** (exact `ssh_*` remediation tool, diff/command, risk, and rollback)

For audit trails or multi-host investigations, export the sanitized evidence bundle into `outputs/` (`.md`, `.docx`, or `.xlsx`).
