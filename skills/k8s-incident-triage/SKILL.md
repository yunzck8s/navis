---
name: k8s-incident-triage
description: Structured Kubernetes incident troubleshooting SOP for CrashLoopBackOff, OOMKilled, Pending, and Network/DNS failures using real Kubernetes clusters (local kubeconfig / kubectl or user-configured K8s MCP tools) with read-only evidence first and approval-gated remediation.
tier: bundled
category: kubernetes
version: "1.0.0"
---

# Kubernetes Incident Triage SOP

Follow this structured, evidence-first workflow whenever diagnosing Kubernetes pod, workload, node, or networking incidents against real Kubernetes clusters (via local kubeconfig / `kubectl` or user-configured Kubernetes MCP tools). Never rely on or fabricate mock cluster data.

## Core Safety & Triage Rules

1. **Read-Only Evidence First**: Start with real read-only inspection (e.g., `kubectl config get-contexts`, `kubectl get nodes/pods`, `kubectl describe`, `kubectl get events`, `kubectl logs`, or user-configured read-only Kubernetes MCP tools) before proposing any change. When operating in an isolated workspace and local kubeconfig access is needed, request read-only (`ro`) access to `~/.kube` or confirm the target context first.
2. **Never Auto-Mutate**: Any mutating operation (e.g., `kubectl apply`, `kubectl rollout restart`, scaling replicas, deleting pods, cordoning nodes) MUST wait for Navis's HITL approval gate. Always present:
   - Exact target (`cluster` / `namespace` / `kind` / `name`)
   - Root cause supported by observed events/logs
   - Blast radius & rollback command
3. **Correlate Timeframes**: Always check timestamps across Pod events, previous container logs, recent Deployment ReplicaSet rollouts, and node conditions before blaming application code.

See [references/k8s-exit-codes-and-events.md](references/k8s-exit-codes-and-events.md) for exit code lookup tables and common Kubernetes event signatures.

## Playbook 1: `CrashLoopBackOff`

1. Capture pod status, restart count, last termination state (`reason`, `exitCode`, `finishedAt`), and container image tag.
2. Inspect **previous container logs** (`previous=true`) — current logs are often empty during backoff.
3. Classify by exit code:
   - `Exit 1` / `Exit 2`: Application crash, bad CLI flag, missing env var or ConfigMap/Secret key.
   - `Exit 126` / `Exit 127`: Entrypoint permission denied or binary missing in image.
   - `Exit 137`: `SIGKILL` — check `reason == OOMKilled` (Playbook 2) or failed liveness probe timeout killing the container.
   - `Exit 139`: `SIGSEGV` — native crash / arch mismatch (`amd64` vs `arm64`).
   - `Exit 143`: `SIGTERM` — graceful shutdown triggered by failed liveness probe, eviction, or rollout.
4. Check `livenessProbe` / `startupProbe` thresholds: slow-starting apps without a `startupProbe` often loop on `Exit 143`/`137`.

## Playbook 2: `OOMKilled` (Exit Code 137)

1. Confirm `lastState.terminated.reason == OOMKilled` and record `resources.requests.memory` vs `resources.limits.memory`.
2. Distinguish **sudden spike / under-provisioned limit** from **gradual memory leak** (compare uptime between restarts and RSS trend if metrics are available).
3. Check runtime-specific memory ceilings against cgroup v2 limits:
   - **JVM**: `-XX:MaxRAMPercentage` vs fixed `-Xmx` exceeding container limit.
   - **Node.js**: `--max-old-space-size` exceeding container limit.
   - **Go**: `GOMEMLIMIT` unset on bursty workloads.
4. Propose remediation (approval-gated): right-size memory limit/request or tune runtime heap flag; never remove memory limits blindly on multi-tenant nodes.

## Playbook 3: `Pending` Pods

1. Read `PodScheduled=False` condition message and `FailedScheduling` events first — the scheduler explicitly tells you why.
2. Classify root cause:
   - **Resource exhaustion**: `Insufficient cpu` / `Insufficient memory` / `Too many pods` -> inspect node allocatable vs requested capacity.
   - **Placement constraints**: `node(s) had untolerated taint`, `didn't match Pod's node affinity/selector`, or `didn't match pod anti-affinity rules`.
   - **Storage**: `pod has unbound immediate PersistentVolumeClaims` -> inspect PVC status, StorageClass provisioner events, and zone topology.
   - **Quota**: Namespace `ResourceQuota` or `LimitRange` rejection in ReplicaSet events.

## Playbook 4: Network / Service / DNS Failures

1. **Service -> Pod routing**: Check `Endpoints` / `EndpointSlice`. Empty endpoints almost always mean:
   - Label selector mismatch between `Service.spec.selector` and `Pod.metadata.labels`, OR
   - Pods are failing `readinessProbe` (so kube-proxy removes them from endpoints).
2. **Port alignment**: Verify `Service.spec.ports[].targetPort` matches the container's listening port and `protocol`.
3. **DNS (`CoreDNS`)**: Check `kube-system` CoreDNS pod health, `ndots:5` search path amplification, or `NXDOMAIN` vs timeout (UDP/TCP 53 blocked).
4. **NetworkPolicy**: If any `NetworkPolicy` selects the namespace/pod, default-deny applies to unlisted ingress/egress peers (including DNS UDP/53 to `kube-system`!).

## Deliverable Format

Return a crisp diagnosis in chat with:
1. **Incident Summary** (cluster, namespace, affected workload, impact, current state)
2. **Key Evidence** (exact exit codes, timestamps, log snippets, event messages)
3. **Root Cause & Confidence** (High / Medium / Low + ruled-out hypotheses)
4. **Proposed Remediation** (approval-gated steps + rollback plan)

For Sev1/Sev2 incidents or multi-pod failures, pair with the `ops-report-docx-xlsx` skill to save a full postmortem `.docx` or triage table `.xlsx` into `outputs/`.
