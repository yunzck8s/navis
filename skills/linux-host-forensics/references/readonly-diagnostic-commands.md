# Linux Host Read-Only Diagnostics & Remediation Reference

## Read-Only Evidence Matrix (`RiskReadOnly` — Auto-Allowed via Host MCP)

Prefer structured `ssh_*` MCP tools first; use `ssh_exec_readonly` only for allowlisted observation commands not already covered by structured probes.

| Domain | Preferred MCP Tool | Equivalent Command / Parameters | Signal to Extract |
| --- | --- | --- | --- |
| Inventory | `ssh_list_hosts` | *(no args)* | Target `hostId`, alias, `PROD`/`STAGING`/`DEV` tag, reachability |
| Baseline & Telemetry | `ssh_get_host_metrics` | `hostId` (`XTMON/1` probe) | OS/kernel, LoadAvg vs vCPU, CPU, Memory/Swap, Disk, top processes |
| Systemd Failed Units | `ssh_systemd_status` | `hostId`, `failedOnly: true` | Crashed or degraded `systemd` units |
| Unit Detail & Config | `ssh_systemd_status` | `hostId`, `unit`, `includeCat: true` | Main PID, exit code, cgroup memory/CPU, unit definition |
| Journald Service Logs | `ssh_journal_query` | `hostId`, `unit`, `since: "1h ago"`, `lines: 200` | Application errors, restart loops, permission denials |
| Kernel / OOM Ring | `ssh_journal_query` | `hostId`, `kernel: true`, `priority: "err..emerg"`, `since: "6h ago"` | OOM killer victims, ext4/xfs I/O errors, NIC link drops |
| Config / Log Read | `ssh_sftp_list` / `ssh_sftp_read_text` | `hostId`, `path` (≤256 KB; sensitive files escalate to HITL) | `/etc/nginx/*.conf`, `/proc/meminfo`, recent error logs |
| Disk Blocks & Inodes | `ssh_exec_readonly` | `df -hT` / `df -i` | Partitions ≥85% full, read-only remounts, 100% inode exhaustion |
| Deleted Open Files | `ssh_exec_readonly` | `lsof +L1` | Unlinked log files still holding gigabytes via open FD |
| Memory & Top RSS | `ssh_exec_readonly` | `free -h` / `ps aux --sort=-%mem \| head -n 15` | `MemAvailable`, swap thrashing, top RSS consumers |
| Sockets & Listeners | `ssh_exec_readonly` | `ss -s` / `ss -tulpn` | Listening ports, `CLOSE_WAIT` leaks, ephemeral port pressure |
| Nginx Syntax & TLS | `ssh_exec_readonly` | `nginx -t` / `openssl x509 -noout -dates -in <cert>` | Config syntax errors and certificate expiry without touching workers |

## Approval-Gated Remediation Matrix (NEVER Run Without Navis HITL Consent)

Every action below passes through `policy.ApprovalGate` and is recorded in `audit_logs`. `PROD` hosts forbid `allow_always` on `RiskMutating`, and `RiskDestructive` tools hard-block `allow_always` on all hosts.

| Scenario | MCP Tool & Risk Tier | Approval-Gated Action | Rollback / Safety Verification |
| --- | --- | --- | --- |
| Edit `/etc/*` or app config | `ssh_sftp_write_diff` (`RiskMutating`) | Submit proposed file content; review generated Unified Diff before atomic `posix-rename` write | Keep prior revision / backup; verify syntax (e.g. `nginx -t`) via `ssh_exec_readonly` |
| Safe Nginx / service reload | `ssh_systemd_reload_or_restart` (`RiskMutating`) | Validate with `nginx -t` first, then reload/restart the named unit | Confirm `ssh_systemd_status` is `active` and `ssh_journal_query` has zero new errors |
| Fix file mode / ownership | `ssh_sftp_chmod_chown` (`RiskMutating`) | Apply exact mode/uid/gid on target path (avoid blind `-R` on root paths) | Record original mode/owner from `ssh_sftp_list` before mutation |
| Reopen unlinked huge log FD | `ssh_systemd_reload_or_restart` (`RiskMutating`) or `ssh_signal_process` (`RiskDestructive`) | Prefer graceful `reload` or `SIGUSR1` over `SIGKILL`; backend hard-rejects `pid <= 1` | Confirm new log file created (`ssh_sftp_list`) and space reclaimed (`df -hT`) |
| Bounded journal cleanup | `ssh_sudo_exec` / `ssh_exec_command` (`RiskDestructive`) | `journalctl --vacuum-size=500M` (bounded; never `rm -rf /var/log/*`) | Verify active journal integrity (`journalctl --verify`) |
| Remove stale artifact/temp file | `ssh_sftp_delete` (`RiskDestructive`) | Delete exact verified non-system file path | Confirm parent directory listing via `ssh_sftp_list` and service health |
