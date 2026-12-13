# Operations Report Schemas & Visual Tokens

## 1. Visual Design Tokens

| Element | Hex Color | Usage |
| --- | --- | --- |
| Primary Navy | `#1E293B` | Document title, table header fill |
| Accent Blue | `#2563EB` | Section headings, accent borders |
| Slate Text | `#334155` | Body paragraphs, table cells |
| Muted Slate | `#64748B` | Captions, footers, metadata labels |
| Zebra Tint | `#F8FAFC` | Alternating table rows |
| Severity Critical | `#FEE2E2` bg / `#991B1B` fg | `SEV-1` / `Critical` |
| Severity High | `#FFEDD5` bg / `#9A3412` fg | `SEV-2` / `High` |
| Severity Medium | `#FEF3C7` bg / `#92400E` fg | `SEV-3` / `Medium` |
| Severity Low | `#DCFCE7` bg / `#166534` fg | `SEV-4` / `Low` / `Pass` |

## 2. Postmortem JSON Schema (`generate_postmortem_docx.py`)

```json
{
  "incident_id": "INC-2026-1213",
  "title": "API Worker CrashLoopBackOff in prod-us-east",
  "severity": "SEV-2",
  "status": "Mitigated",
  "started_at": "2026-12-13T04:12:00Z",
  "resolved_at": "2026-12-13T04:49:00Z",
  "duration": "37m",
  "owner": "Platform SRE",
  "affected_services": ["checkout-worker", "order-events"],
  "executive_summary": "Worker pods entered CrashLoopBackOff (OOMKilled) after batch size doubled in release v2.14.0.",
  "root_cause": "Memory limit remained at 512Mi while peak heap grew to 620Mi under retry bursts.",
  "five_whys": [
    "Pods crashed with Exit 137 (OOMKilled).",
    "Container RSS exceeded the 512Mi cgroup v2 limit.",
    "Batch consumer concurrency doubled without updating memory limits."
  ],
  "timeline": [
    { "time": "04:12Z", "actor": "ArgoCD", "event": "Deployed checkout-worker v2.14.0" },
    { "time": "04:18Z", "actor": "Alertmanager", "event": "Paged on-call for PodCrashLooping" },
    { "time": "04:49Z", "actor": "On-Call SRE", "event": "Applied approved memory limit increase to 1Gi; pods stabilized" }
  ],
  "action_items": [
    { "priority": "P0", "action": "Add GOMEMLIMIT=850MiB and load-test peak queue depth", "owner": "Checkout Team", "due": "2026-12-16", "status": "Open" }
  ]
}
```

## 3. Audit Workbook JSON Schema (`generate_audit_xlsx.py`)

```json
{
  "title": "Production Cluster Security & Reliability Audit",
  "generated_at": "2026-12-13T09:00:00Z",
  "scope": "prod-us-east-1 (12 nodes, 8 namespaces)",
  "findings": [
    {
      "id": "AUD-001",
      "severity": "High",
      "category": "Resources",
      "target": "prod/worker-5d8b",
      "summary": "Missing memory limit risks node-level OOM eviction",
      "remediation": "Set requests.memory=512Mi and limits.memory=1Gi",
      "status": "Open"
    }
  ],
  "inventory": [
    { "name": "node-east-01", "type": "K8s Node", "version": "v1.31.2", "status": "Ready", "notes": "CPU 42% / Mem 61%" }
  ]
}
```
