# Kubernetes Exit Codes & Event Signatures Reference

## Container Exit Codes

| Exit Code | Signal / Meaning | Primary K8s Causes |
| --- | --- | --- |
| `0` | Normal exit | Completed Job, or misconfigured Deployment entrypoint exiting immediately |
| `1` | General app error | Unhandled exception, invalid config, missing env/secret |
| `2` | Misuse of shell builtin / CLI | Bad command arguments or syntax error in entrypoint script |
| `126` | Command cannot execute | Non-executable entrypoint (`chmod +x` missing) or read-only/noexec mount |
| `127` | Command not found | Wrong `command`/`args` path or missing binary in container image |
| `137` | `SIGKILL` (128 + 9) | `OOMKilled` by kernel cgroup v2, failed liveness probe exceeding `terminationGracePeriodSeconds`, or host memory pressure |
| `139` | `SIGSEGV` (128 + 11) | Memory corruption, native library crash, or incompatible CPU architecture |
| `143` | `SIGTERM` (128 + 15) | Graceful shutdown requested by kubelet (rollout, eviction, failed liveness probe) |

## High-Signal Kubernetes Event Reasons

| Event Reason | Category | Next Inspection Step |
| --- | --- | --- |
| `BackOff` | CrashLoop | Pull previous container logs (`--previous`) and termination state |
| `OOMKilling` / `OOMKilled` | Memory | Compare container `limits.memory` vs runtime heap flags and node memory pressure |
| `FailedScheduling` | Pending | Read exact predicate counts (CPU, Memory, Taint, Affinity, VolumeBinding) |
| `FailedMount` / `FailedAttachVolume` | Storage | Check Secret/ConfigMap existence, CSI driver logs, multi-attach RWO conflict |
| `ErrImagePull` / `ImagePullBackOff` | Registry | Check image tag typo, `imagePullSecrets`, registry auth/rate limit, egress proxy |
| `Unhealthy` | Probes | Distinguish `Readiness probe failed` (traffic removed) vs `Liveness probe failed` (container killed) |
| `Evicted` | Node Pressure | Check node `DiskPressure`, `MemoryPressure`, `PIDPressure`, and ephemeral-storage limits |

## Read-Only vs Approval-Gated Action Boundary

| Classification | Examples | Policy Gate |
| --- | --- | --- |
| Read-Only | `kubectl get/describe/logs/events`, kubeconfig context inspection, endpoint/policy inspection | Allowed immediately |
| Mutating | `kubectl apply/patch`, `kubectl rollout restart`, scaling replicas, patching resource limits | **Requires Navis HITL approval** |
| Destructive | Pod/PVC/Namespace deletion, node drain/delete, cluster-wide RBAC changes | **Requires explicit Navis HITL approval + rollback note** |
