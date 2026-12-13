# Linux Host Read-Only Diagnostics & Remediation Reference

## Read-Only Evidence Commands (Safe During Triage)

| Domain | Read-Only Command | Signal to Extract |
| --- | --- | --- |
| Baseline | `uname -a; uptime; nproc` | Kernel version, 1/5/15m load vs vCPU count |
| Systemd | `systemctl --failed --no-pager` | Crashed or degraded units |
| Unit detail | `systemctl status <unit> --no-pager -l` | Main PID, exit code, cgroup memory/CPU, recent lines |
| Journald | `journalctl -u <unit> --since "1h ago" --no-pager -n 200` | Application errors, restart loops, permission denials |
| Kernel / OOM | `journalctl -k -p err..emerg --since "6h ago" --no-pager` | OOM killer victims, ext4/xfs I/O errors, NIC link drops |
| Disk blocks | `df -hT` | Partitions >= 85% full, read-only remounts |
| Disk inodes | `df -i` | Partitions near 100% inode exhaustion |
| Deleted open files | `lsof +L1` | Unlinked log files still holding gigabytes via open FD |
| Memory | `free -h; ps aux --sort=-%mem \| head -n 15` | `MemAvailable`, swap thrashing, top RSS processes |
| Sockets | `ss -s; ss -tulpn` | Listening ports, `CLOSE_WAIT` leaks, ephemeral port pressure |
| Nginx syntax | `nginx -t` | Syntax/config errors without affecting live traffic |
| Nginx logs | `tail -n 100 /var/log/nginx/error.log` | `upstream timed out`, `502/504`, `worker_connections` limits |

## Approval-Gated Remediation Patterns (NEVER Run Without HITL Consent)

| Scenario | Approval-Gated Action | Rollback / Safety Check |
| --- | --- | --- |
| Safe Nginx config reload | Validate with `nginx -t` first, then `systemctl reload nginx` | Restore backup config & `nginx -t && systemctl reload nginx` |
| Unlinked huge log FD | Graceful log reopen (`kill -USR1 <nginx-pid>` or `systemctl reload <unit>`) rather than `kill -9` | Verify new log file written and `df -h` reclaimed |
| Stuck failed service | Backup config, then `systemctl restart <unit>` | Confirm `systemctl is-active <unit>` and error-free `journalctl -u <unit> -n 30` |
| Disk full from old journals | `journalctl --vacuum-size=500M` (bounded, never `rm -rf /var/log/*`) | Verify active journal integrity with `journalctl --verify` |
