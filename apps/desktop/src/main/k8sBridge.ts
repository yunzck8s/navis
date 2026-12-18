import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type DiagnosticContextAttachment,
  DiagnosticContextAttachmentSchema,
  type DiagnosticContextBadge,
  type DiagnosticContextSection,
  EIPC_CHANNELS,
  type K8sActiveContext,
  type K8sClusterStateEvent,
  type K8sCompactItem,
  type K8sDiagnosisRequest,
  type K8sDiagnosisResult,
  type K8sWsLogEntry,
} from "@navis/ipc-contract";
import { type BrowserWindow, powerMonitor } from "electron";
import type { CoworkManager } from "./coworkManager.js";
import type { OpsDaemonClient } from "./opsDaemonClient.js";

export interface PowerMonitorLike {
  on(event: "resume", listener: () => void): unknown;
  removeListener(event: "resume", listener: () => void): unknown;
}

export interface K8sBridgeDeps {
  opsDaemon: OpsDaemonClient;
  cowork: CoworkManager;
  getMainWindow: () => BrowserWindow | null;
  powerMonitor?: PowerMonitorLike;
  resumeDebounceMs?: number;
}

const DEFAULT_RESUME_DEBOUNCE_MS = 5000;
const MAX_DIAGNOSIS_YAML_CHARS = 10_000;
const MAX_DIAGNOSIS_LOG_LINES = 200;

const KIND_TO_GVR: Record<string, string> = {
  pod: "v1/pods",
  pods: "v1/pods",
  node: "v1/nodes",
  nodes: "v1/nodes",
  namespace: "v1/namespaces",
  namespaces: "v1/namespaces",
  event: "v1/events",
  events: "v1/events",
  service: "v1/services",
  services: "v1/services",
  configmap: "v1/configmaps",
  configmaps: "v1/configmaps",
  secret: "v1/secrets",
  secrets: "v1/secrets",
  persistentvolumeclaim: "v1/persistentvolumeclaims",
  persistentvolumeclaims: "v1/persistentvolumeclaims",
  pvc: "v1/persistentvolumeclaims",
  serviceaccount: "v1/serviceaccounts",
  serviceaccounts: "v1/serviceaccounts",
  deployment: "apps/v1/deployments",
  deployments: "apps/v1/deployments",
  statefulset: "apps/v1/statefulsets",
  statefulsets: "apps/v1/statefulsets",
  daemonset: "apps/v1/daemonsets",
  daemonsets: "apps/v1/daemonsets",
  replicaset: "apps/v1/replicasets",
  replicasets: "apps/v1/replicasets",
  job: "batch/v1/jobs",
  jobs: "batch/v1/jobs",
  cronjob: "batch/v1/cronjobs",
  cronjobs: "batch/v1/cronjobs",
  ingress: "networking.k8s.io/v1/ingresses",
  ingresses: "networking.k8s.io/v1/ingresses",
};

function inferGvrFromKind(kind: string): string | undefined {
  return KIND_TO_GVR[kind.trim().toLowerCase()];
}

function formatYamlScalar(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  const str = String(value);
  if (str === "") return '""';
  if (
    /^(true|false|null|yes|no|on|off|~)$/i.test(str) ||
    /^-?\d+(\.\d+)?$/.test(str) ||
    /[:#{}[\],&*!|>'\"%@`?]/.test(str) ||
    /^\s|\s$/.test(str)
  ) {
    return JSON.stringify(str);
  }
  return str;
}

function toSimpleYaml(value: unknown, indent = 0): string {
  const pad = " ".repeat(indent);
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value === "string") {
    if (value.includes("\n")) {
      const lines = value.split(/\r?\n/);
      return `|\n${lines.map((l) => `${" ".repeat(indent + 2)}${l}`).join("\n")}`;
    }
    return formatYamlScalar(value);
  }
  if (typeof value !== "object") {
    return String(value);
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return value
      .map((item) => {
        if (item !== null && typeof item === "object" && !Array.isArray(item)) {
          const entries = Object.entries(item as Record<string, unknown>);
          if (entries.length === 0) return `${pad}- {}`;
          const [firstKey, firstVal] = entries[0];
          const firstRendered = toSimpleYaml(firstVal, indent + 4);
          const firstLine =
            firstVal !== null &&
            typeof firstVal === "object" &&
            (!Array.isArray(firstVal) || firstVal.length > 0) &&
            !(
              !Array.isArray(firstVal) &&
              Object.keys(firstVal as Record<string, unknown>).length === 0
            )
              ? `${pad}- ${firstKey}:\n${firstRendered}`
              : `${pad}- ${firstKey}: ${firstRendered}`;
          const rest = entries
            .slice(1)
            .map(([k, v]) => {
              const rendered = toSimpleYaml(v, indent + 4);
              const isBlock =
                v !== null &&
                typeof v === "object" &&
                ((Array.isArray(v) && v.length > 0) ||
                  (!Array.isArray(v) &&
                    Object.keys(v as Record<string, unknown>).length > 0));
              return isBlock
                ? `${" ".repeat(indent + 2)}${k}:\n${rendered}`
                : `${" ".repeat(indent + 2)}${k}: ${rendered}`;
            })
            .join("\n");
          return rest ? `${firstLine}\n${rest}` : firstLine;
        }
        return `${pad}- ${toSimpleYaml(item, indent + 2)}`;
      })
      .join("\n");
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "{}";
  return entries
    .map(([key, val]) => {
      const isBlock =
        val !== null &&
        typeof val === "object" &&
        ((Array.isArray(val) && val.length > 0) ||
          (!Array.isArray(val) &&
            Object.keys(val as Record<string, unknown>).length > 0));
      if (isBlock) {
        return `${pad}${key}:\n${toSimpleYaml(val, indent + 2)}`;
      }
      return `${pad}${key}: ${toSimpleYaml(val, indent + 2)}`;
    })
    .join("\n");
}

function deepCloneJson<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T;
}

/**
 * Produces a stripped, credential-safe YAML representation of a K8s object
 * (removing `metadata.managedFields` and redacting Secret payloads).
 */
export function sanitizeK8sResourceToYaml(item: K8sCompactItem): string {
  const baseObj: Record<string, unknown> = item.raw
    ? deepCloneJson(item.raw)
    : {
        apiVersion: item.apiVersion,
        kind: item.kind,
        metadata: {
          name: item.name,
          ...(item.namespace ? { namespace: item.namespace } : {}),
          uid: item.uid,
          creationTimestamp: item.creationTimestamp,
          labels: item.labels,
          annotations: item.annotations,
        },
        status: item.status || item.summary,
      };

  const meta = baseObj.metadata;
  if (meta && typeof meta === "object" && !Array.isArray(meta)) {
    const metaObj = meta as Record<string, unknown>;
    delete metaObj.managedFields;
    if (
      metaObj.annotations &&
      typeof metaObj.annotations === "object" &&
      !Array.isArray(metaObj.annotations)
    ) {
      delete (metaObj.annotations as Record<string, unknown>)[
        "kubectl.kubernetes.io/last-applied-configuration"
      ];
    }
  }

  const kind = String(baseObj.kind ?? item.kind ?? "").toLowerCase();
  if (kind === "secret") {
    for (const secretField of ["data", "stringData"]) {
      const section = baseObj[secretField];
      if (section && typeof section === "object" && !Array.isArray(section)) {
        const masked: Record<string, string> = {};
        for (const k of Object.keys(section as Record<string, unknown>)) {
          masked[k] = "[REDACTED]";
        }
        baseObj[secretField] = masked;
      }
    }
  }

  // Serialize apiVersion, kind, metadata, and status BEFORE spec so 10,000-char
  // truncation never clips status.conditions, containerStatuses, or lastState.
  const orderedObj: Record<string, unknown> = {};
  for (const priorityKey of ["apiVersion", "kind", "metadata", "status"]) {
    if (baseObj[priorityKey] !== undefined) {
      orderedObj[priorityKey] = baseObj[priorityKey];
    }
  }
  for (const [k, v] of Object.entries(baseObj)) {
    if (
      k !== "apiVersion" &&
      k !== "kind" &&
      k !== "metadata" &&
      k !== "status" &&
      k !== "spec"
    ) {
      orderedObj[k] = v;
    }
  }
  if (baseObj.spec !== undefined) {
    orderedObj.spec = baseObj.spec;
  }

  const yaml = toSimpleYaml(orderedObj);
  if (yaml.length > MAX_DIAGNOSIS_YAML_CHARS) {
    return `${yaml.slice(0, MAX_DIAGNOSIS_YAML_CHARS)}\n# ... truncated`;
  }
  return yaml;
}

/**
 * Formats the active K8s context into a concise read-only summary for Cowork
 * system context without leaking any cluster credentials.
 */
export function formatK8sActiveContextPrompt(
  ctx: K8sActiveContext | null | undefined,
): string | null {
  if (!ctx) return null;
  const hasContent = Boolean(
    ctx.clusterId ||
      ctx.clusterName ||
      ctx.selectedResource ||
      ctx.activeNamespaces.length > 0,
  );
  if (!hasContent) return null;

  const lines: string[] = ["## Active Kubernetes Context (Read-Only Summary)"];
  if (ctx.clusterName || ctx.clusterId) {
    const namePart = ctx.clusterName || ctx.clusterId;
    const idPart =
      ctx.clusterId && ctx.clusterName && ctx.clusterName !== ctx.clusterId
        ? ` (clusterId: ${ctx.clusterId})`
        : ctx.clusterId && !ctx.clusterName
          ? ""
          : ctx.clusterId
            ? ` (clusterId: ${ctx.clusterId})`
            : "";
    lines.push(`- Active Cluster: ${namePart}${idPart}`);
  }
  lines.push(
    `- Active Namespaces: ${
      ctx.activeNamespaces.length > 0
        ? ctx.activeNamespaces.join(", ")
        : "All namespaces"
    }`,
  );
  if (ctx.selectedResource) {
    const res = ctx.selectedResource;
    const nsPart = res.namespace ? `${res.namespace}/` : "";
    const statusPart = res.status ? ` [${res.status}]` : "";
    const gvrPart = res.gvr ? ` (gvr: ${res.gvr})` : "";
    lines.push(
      `- Selected Resource: ${res.kind} ${nsPart}${res.name}${statusPart}${gvrPart}`,
    );
  }
  lines.push(
    "Note: Use the built-in `navis` MCP Kubernetes tools (`k8s_list_clusters`, `k8s_get_resource`, `k8s_get_pod_logs`, `k8s_get_events`, `k8s_apply_yaml_diff`, etc.) to inspect or propose changes. Host kubeconfig files are never mounted in the workspace.",
  );
  return lines.join("\n");
}

const WORKLOAD_KINDS = new Set([
  "deployment",
  "statefulset",
  "daemonset",
  "replicaset",
  "job",
  "cronjob",
]);

const WORKLOAD_GVRS = new Set([
  "apps/v1/deployments",
  "apps/v1/statefulsets",
  "apps/v1/daemonsets",
  "apps/v1/replicasets",
  "batch/v1/jobs",
  "batch/v1/cronjobs",
]);

interface PodContainerInspection {
  hasRestarting: boolean;
  isUnhealthy: boolean;
  crashedContainer?: string;
  totalRestarts: number;
  containerSummaries: string[];
}

function isUnhealthyStatus(status?: string): boolean {
  const normalized = (status ?? "").trim();
  if (!normalized) return false;
  return (
    normalized !== "Running" &&
    normalized !== "Succeeded" &&
    normalized !== "Completed"
  );
}

function inspectPodContainers(item: K8sCompactItem | null): PodContainerInspection {
  const raw = (item?.raw ?? {}) as Record<string, unknown>;
  const statusObj =
    raw.status && typeof raw.status === "object"
      ? (raw.status as Record<string, unknown>)
      : undefined;
  const allStatuses: Array<Record<string, unknown>> = [];
  for (const field of ["initContainerStatuses", "containerStatuses"]) {
    const arr = statusObj?.[field];
    if (Array.isArray(arr)) {
      for (const entry of arr) {
        if (entry && typeof entry === "object") {
          allStatuses.push(entry as Record<string, unknown>);
        }
      }
    }
  }

  let hasRestarting = false;
  let isUnhealthy = false;
  let crashedContainer: string | undefined;
  let totalRestarts = 0;
  const containerSummaries: string[] = [];

  for (const cs of allStatuses) {
    const name = typeof cs.name === "string" ? cs.name : "container";
    const restarts = Number(cs.restartCount ?? 0) || 0;
    totalRestarts += restarts;
    const ready = cs.ready === true;
    const state =
      cs.state && typeof cs.state === "object"
        ? (cs.state as Record<string, unknown>)
        : undefined;
    const lastState =
      cs.lastState && typeof cs.lastState === "object"
        ? (cs.lastState as Record<string, unknown>)
        : undefined;

    const waiting =
      state?.waiting && typeof state.waiting === "object"
        ? (state.waiting as Record<string, unknown>)
        : undefined;
    const terminated =
      state?.terminated && typeof state.terminated === "object"
        ? (state.terminated as Record<string, unknown>)
        : undefined;
    const lastTerminated =
      lastState?.terminated && typeof lastState.terminated === "object"
        ? (lastState.terminated as Record<string, unknown>)
        : undefined;

    if (restarts > 0 || lastTerminated) {
      hasRestarting = true;
      isUnhealthy = true;
      if (!crashedContainer) {
        crashedContainer = name;
      }
    }
    if (!ready || waiting || terminated) {
      isUnhealthy = true;
    }

    const parts: string[] = [`${name}(ready=${String(ready)},restarts=${restarts})`];
    if (waiting?.reason) {
      parts.push(`waiting:${String(waiting.reason)}`);
    } else if (terminated?.reason) {
      parts.push(
        `terminated:${String(terminated.reason)}(exit=${String(terminated.exitCode ?? "")})`,
      );
    } else if (lastTerminated?.reason) {
      parts.push(
        `lastTerminated:${String(lastTerminated.reason)}(exit=${String(lastTerminated.exitCode ?? "")})`,
      );
    }
    containerSummaries.push(parts.join(" "));
  }

  const summary = (item?.summary ?? {}) as Record<string, unknown>;
  const summaryRestarts = Number(summary.restarts ?? 0) || 0;
  if (totalRestarts === 0 && summaryRestarts > 0) {
    totalRestarts = summaryRestarts;
  }
  if (Boolean(summary.restarting) || summaryRestarts > 0) {
    hasRestarting = true;
    isUnhealthy = true;
  }
  if (!crashedContainer && Array.isArray(summary.containers)) {
    const firstContainer = summary.containers.find(
      (c): c is string => typeof c === "string" && c.trim().length > 0,
    );
    if (firstContainer) {
      crashedContainer = firstContainer;
    }
  }
  if (typeof summary.ready === "string") {
    const [readyRaw, totalRaw] = summary.ready.split("/");
    const readyNum = Number(readyRaw);
    const totalNum = Number(totalRaw);
    if (
      Number.isFinite(readyNum) &&
      Number.isFinite(totalNum) &&
      totalNum > 0 &&
      readyNum < totalNum
    ) {
      isUnhealthy = true;
    }
  }

  const phase = String(
    statusObj?.phase ?? item?.status ?? summary.phase ?? "",
  );
  if (isUnhealthyStatus(phase) || isUnhealthyStatus(item?.status)) {
    isUnhealthy = true;
  }
  if ((item?.warnings?.length ?? 0) > 0) {
    isUnhealthy = true;
  }

  return {
    hasRestarting,
    isUnhealthy,
    crashedContainer,
    totalRestarts,
    containerSummaries,
  };
}

function extractWorkloadLabelSelector(
  item: K8sCompactItem | null,
  normKind: string,
  resolvedGvr?: string,
): string | undefined {
  if (!item?.raw || typeof item.raw !== "object") return undefined;
  const raw = item.raw as Record<string, unknown>;
  const spec =
    raw.spec && typeof raw.spec === "object"
      ? (raw.spec as Record<string, unknown>)
      : undefined;
  if (!spec) return undefined;

  let labelsObj: Record<string, unknown> | undefined;
  if (normKind === "service" || resolvedGvr === "v1/services") {
    if (spec.selector && typeof spec.selector === "object" && !Array.isArray(spec.selector)) {
      labelsObj = spec.selector as Record<string, unknown>;
    }
  } else if (normKind === "cronjob" || resolvedGvr === "batch/v1/cronjobs") {
    const jobTemplate =
      spec.jobTemplate && typeof spec.jobTemplate === "object"
        ? (spec.jobTemplate as Record<string, unknown>)
        : undefined;
    const jobSpec =
      jobTemplate?.spec && typeof jobTemplate.spec === "object"
        ? (jobTemplate.spec as Record<string, unknown>)
        : undefined;
    const sel =
      jobSpec?.selector && typeof jobSpec.selector === "object"
        ? (jobSpec.selector as Record<string, unknown>)
        : undefined;
    if (sel?.matchLabels && typeof sel.matchLabels === "object") {
      labelsObj = sel.matchLabels as Record<string, unknown>;
    } else {
      const tpl =
        jobSpec?.template && typeof jobSpec.template === "object"
          ? (jobSpec.template as Record<string, unknown>)
          : undefined;
      const meta =
        tpl?.metadata && typeof tpl.metadata === "object"
          ? (tpl.metadata as Record<string, unknown>)
          : undefined;
      if (meta?.labels && typeof meta.labels === "object") {
        labelsObj = meta.labels as Record<string, unknown>;
      }
    }
  } else {
    const sel =
      spec.selector && typeof spec.selector === "object"
        ? (spec.selector as Record<string, unknown>)
        : undefined;
    if (sel?.matchLabels && typeof sel.matchLabels === "object") {
      labelsObj = sel.matchLabels as Record<string, unknown>;
    }
  }

  if (!labelsObj) return undefined;
  const pairs = Object.entries(labelsObj)
    .filter(([, v]) => typeof v === "string" && v.length > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${String(v)}`);
  return pairs.length > 0 ? pairs.join(",") : undefined;
}

function formatPodLogEntries(
  entries: K8sWsLogEntry[],
  maxLines = MAX_DIAGNOSIS_LOG_LINES,
): string {
  return entries
    .slice(-maxLines)
    .map((entry) => {
      const ts = entry.tsMs ? `${new Date(entry.tsMs).toISOString()} ` : "";
      const container = entry.container ? `[${entry.container}] ` : "";
      return `${ts}${container}${entry.line}`;
    })
    .join("\n")
    .trim();
}

function extractMatchingWarningEvents(
  events: K8sCompactItem[],
  targetName: string,
  targetNamespace?: string,
  targetKind?: string,
): string[] {
  const matched: string[] = [];
  for (const ev of events) {
    const raw = (ev.raw ?? {}) as Record<string, unknown>;
    const summary = (ev.summary ?? {}) as Record<string, unknown>;
    const rawInvolved =
      raw.involvedObject && typeof raw.involvedObject === "object"
        ? (raw.involvedObject as Record<string, unknown>)
        : raw.regarding && typeof raw.regarding === "object"
          ? (raw.regarding as Record<string, unknown>)
          : undefined;
    const summaryInvolvedObj =
      summary.involvedObject && typeof summary.involvedObject === "object"
        ? (summary.involvedObject as Record<string, unknown>)
        : undefined;
    const involvedStr =
      typeof summary.involvedObject === "string"
        ? summary.involvedObject.trim()
        : "";
    const slashIdx = involvedStr.indexOf("/");
    const parsedKind = slashIdx > 0 ? involvedStr.slice(0, slashIdx) : "";
    const parsedName =
      slashIdx >= 0 ? involvedStr.slice(slashIdx + 1) : involvedStr;

    const invName =
      (typeof rawInvolved?.name === "string" && rawInvolved.name) ||
      (typeof summaryInvolvedObj?.name === "string" && summaryInvolvedObj.name) ||
      (typeof summary.involvedName === "string" && summary.involvedName) ||
      (typeof summary.objectName === "string" && summary.objectName) ||
      parsedName ||
      undefined;
    const invKind =
      (typeof rawInvolved?.kind === "string" && rawInvolved.kind) ||
      (typeof summaryInvolvedObj?.kind === "string" && summaryInvolvedObj.kind) ||
      (typeof summary.involvedKind === "string" && summary.involvedKind) ||
      parsedKind ||
      undefined;
    const invNs =
      (typeof rawInvolved?.namespace === "string" && rawInvolved.namespace) ||
      (typeof summaryInvolvedObj?.namespace === "string" &&
        summaryInvolvedObj.namespace) ||
      ev.namespace;

    if (invName && invName !== targetName) continue;
    if (
      targetKind &&
      invKind &&
      invKind.toLowerCase() !== targetKind.toLowerCase()
    ) {
      continue;
    }
    if (targetNamespace && invNs && invNs !== targetNamespace) continue;
    if (!invName && !ev.name.startsWith(`${targetName}.`)) continue;

    const evType = String(raw.type ?? summary.type ?? ev.status ?? "");
    const reason = String(raw.reason ?? summary.reason ?? "");
    const message = String(
      raw.message ?? summary.message ?? ev.warnings.join("; ") ?? "",
    );
    const count = raw.count ?? summary.count;
    const lastSeen = String(
      raw.lastTimestamp ??
        raw.eventTime ??
        summary.lastTimestamp ??
        summary.lastSeen ??
        ev.creationTimestamp ??
        "",
    );
    const isWarning =
      evType.toLowerCase() === "warning" || ev.warnings.length > 0;
    if (!isWarning && matched.length >= 5) continue;

    const prefix = [evType || "Event", reason].filter(Boolean).join(" / ");
    const suffix = [
      count !== undefined ? `x${String(count)}` : "",
      lastSeen ? `@ ${lastSeen}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    matched.push(`- [${prefix}] ${message}${suffix ? ` (${suffix})` : ""}`);
    if (matched.length >= 15) break;
  }
  return matched;
}

function inferK8sEnvTag(
  clusterName?: string,
  clusterId?: string,
  namespace?: string,
): string | undefined {
  const haystack = [clusterName, clusterId, namespace]
    .filter(Boolean)
    .join(" ");
  if (/(?:^|[-_/\s])prod(?:uction)?(?:$|[-_/\s0-9])/i.test(haystack)) {
    return "prod";
  }
  if (/(?:^|[-_/\s])stag(?:ing|e)?(?:$|[-_/\s0-9])/i.test(haystack)) {
    return "staging";
  }
  if (/(?:^|[-_/\s])dev(?:elopment)?(?:$|[-_/\s0-9])/i.test(haystack)) {
    return "dev";
  }
  return undefined;
}

function mapK8sTriggerSource(
  req: K8sDiagnosisRequest,
): DiagnosticContextAttachment["triggerSource"] {
  if (req.triggerSource === "logs" || req.triggerSource === "terminal_error") {
    return "pod_logs";
  }
  if (
    req.triggerSource === "yaml_conflict" ||
    req.triggerSource === "mutation_error" ||
    req.failedOperation?.ssaDiff ||
    (req.failedOperation?.conflicts?.length ?? 0) > 0
  ) {
    return "yaml_ssa_conflict";
  }
  if (req.triggerSource === "helm_failure" || req.helmContext) {
    return "helm_release";
  }
  return "pod_status_badge";
}

function mapK8sReturnTab(
  req: K8sDiagnosisRequest,
): "overview" | "logs" | "events" | "yaml" {
  if (req.triggerSource === "logs" || req.triggerSource === "terminal_error") {
    return "logs";
  }
  if (
    req.triggerSource === "yaml_conflict" ||
    req.triggerSource === "mutation_error" ||
    req.failedOperation?.ssaDiff
  ) {
    return "yaml";
  }
  if (req.triggerSource === "overview_event") {
    return "events";
  }
  return "overview";
}

function countNonEmptyLines(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\r?\n/).length;
}

function writeDiagnosticSnapshotFile(
  workspaceDir: string | undefined,
  snapshotRelativePath: string,
  document: Record<string, unknown>,
): void {
  if (!workspaceDir || !workspaceDir.trim()) return;
  const fullPath = path.join(workspaceDir, ...snapshotRelativePath.split("/"));
  const dir = path.dirname(fullPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(document, null, 2), "utf8");
  fs.renameSync(tmpPath, fullPath);
}

interface RelatedPodSnapshot {
  name: string;
  phase: string;
  restarts: number;
  isUnhealthy: boolean;
  containers: string[];
  logTail?: string;
}

/**
 * Bridges Electron main-process lifecycle events (`powerMonitor.resume`),
 * ops-daemon K8s EventBus updates, active Cowork K8s context snapshots,
 * and one-click AI Diagnosis workflows.
 */
export class K8sBridge {
  private readonly deps: K8sBridgeDeps;
  private readonly resumeDebounceMs: number;
  private resumeTimer: NodeJS.Timeout | null = null;
  private unsubDaemonEvents: (() => void) | null = null;
  private started = false;
  private activeContext: K8sActiveContext | null = null;

  private readonly handleResume = (): void => {
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
    }
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      void this.deps.opsDaemon.reestablishK8s().catch(() => undefined);
    }, this.resumeDebounceMs);
    this.resumeTimer.unref?.();
  };

  constructor(deps: K8sBridgeDeps) {
    this.deps = deps;
    this.resumeDebounceMs = deps.resumeDebounceMs ?? DEFAULT_RESUME_DEBOUNCE_MS;
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    this.unsubDaemonEvents = this.deps.opsDaemon.onK8sStateEvent((ev) => {
      this.broadcastClusterState(ev);
    });

    const pm = this.deps.powerMonitor ?? powerMonitor;
    if (pm && typeof pm.on === "function") {
      pm.on("resume", this.handleResume);
    }
  }

  dispose(): void {
    this.started = false;
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
    if (this.unsubDaemonEvents) {
      this.unsubDaemonEvents();
      this.unsubDaemonEvents = null;
    }
    const pm = this.deps.powerMonitor ?? powerMonitor;
    if (pm && typeof pm.removeListener === "function") {
      pm.removeListener("resume", this.handleResume);
    }
  }

  broadcastClusterState(event: K8sClusterStateEvent): void {
    const win = this.deps.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(EIPC_CHANNELS.k8s.onClusterStateChanged, event);
    }
  }

  syncCoworkContext(ctx: K8sActiveContext): { ok: boolean } {
    const hasContent = Boolean(
      ctx.clusterId ||
        ctx.clusterName ||
        ctx.selectedResource ||
        (ctx.activeNamespaces && ctx.activeNamespaces.length > 0),
    );
    this.activeContext = hasContent
      ? {
          ...ctx,
          activeNamespaces: [...(ctx.activeNamespaces ?? [])],
          selectedResource: ctx.selectedResource
            ? { ...ctx.selectedResource }
            : undefined,
        }
      : null;
    return { ok: true };
  }

  getActiveK8sContext(): K8sActiveContext | null {
    if (!this.activeContext) return null;
    return {
      ...this.activeContext,
      activeNamespaces: [...this.activeContext.activeNamespaces],
      selectedResource: this.activeContext.selectedResource
        ? { ...this.activeContext.selectedResource }
        : undefined,
    };
  }

  async sendToCoworkDiagnosis(
    req: K8sDiagnosisRequest,
  ): Promise<K8sDiagnosisResult> {
    const resolvedGvr = req.gvr || inferGvrFromKind(req.kind);
    const normKind = req.kind.trim().toLowerCase();
    const isPod = normKind === "pod" || resolvedGvr === "v1/pods";
    const isWorkloadOrService =
      WORKLOAD_KINDS.has(normKind) ||
      normKind === "service" ||
      (resolvedGvr ? WORKLOAD_GVRS.has(resolvedGvr) || resolvedGvr === "v1/services" : false);
    const providedLogSnippet =
      req.logSnippet?.trim() || req.logExcerpt?.trim() || "";
    const shouldAutoFetchLogs =
      isPod && !providedLogSnippet && Boolean(req.namespace);

    const [resourceItem, rawEvents, currentPodLogs] = await Promise.all([
      resolvedGvr
        ? this.deps.opsDaemon
            .getK8sResource({
              clusterId: req.clusterId,
              gvr: resolvedGvr,
              name: req.name,
              namespace: req.namespace,
            })
            .catch(() => null)
        : Promise.resolve(null),
      this.deps.opsDaemon
        .listK8sResources({
          clusterId: req.clusterId,
          gvr: "v1/events",
          namespaces: req.namespace ? [req.namespace] : undefined,
          fieldSelector: `involvedObject.name=${req.name}`,
        })
        .catch(() => [] as K8sCompactItem[]),
      shouldAutoFetchLogs
        ? this.deps.opsDaemon
            .getK8sPodLogs(req.clusterId, req.namespace!, req.name, {
              container: req.container,
              tailLines: MAX_DIAGNOSIS_LOG_LINES,
              previous: false,
            })
            .catch(() => ({ entries: [] as K8sWsLogEntry[] }))
        : Promise.resolve({ entries: [] as K8sWsLogEntry[] }),
    ]);

    let effectiveCurrentLog = providedLogSnippet;
    let effectivePreviousLog = "";
    let usedPreviousOnlyFallback = false;

    const podInspection = isPod ? inspectPodContainers(resourceItem) : null;
    if (shouldAutoFetchLogs && podInspection) {
      if (podInspection.hasRestarting) {
        const targetContainer = req.container ?? podInspection.crashedContainer;
        const prevLogs = await this.deps.opsDaemon
          .getK8sPodLogs(req.clusterId, req.namespace!, req.name, {
            container: targetContainer,
            tailLines: 100,
            previous: true,
          })
          .catch(() => ({ entries: [] as K8sWsLogEntry[] }));
        if (currentPodLogs.entries.length > 0) {
          effectiveCurrentLog = formatPodLogEntries(currentPodLogs.entries, 100);
        }
        if (prevLogs.entries.length > 0) {
          const formattedPrev = formatPodLogEntries(prevLogs.entries, 100);
          if (effectiveCurrentLog) {
            effectivePreviousLog = formattedPrev;
          } else {
            effectiveCurrentLog = formattedPrev;
            usedPreviousOnlyFallback = true;
          }
        }
      } else {
        let entries = currentPodLogs.entries;
        if (entries.length === 0) {
          const prevLogs = await this.deps.opsDaemon
            .getK8sPodLogs(req.clusterId, req.namespace!, req.name, {
              container: req.container,
              tailLines: MAX_DIAGNOSIS_LOG_LINES,
              previous: true,
            })
            .catch(() => ({ entries: [] as K8sWsLogEntry[] }));
          if (prevLogs.entries.length > 0) {
            entries = prevLogs.entries;
            usedPreviousOnlyFallback = true;
          }
        }
        if (entries.length > 0) {
          effectiveCurrentLog = formatPodLogEntries(
            entries,
            MAX_DIAGNOSIS_LOG_LINES,
          );
        }
      }
    }

    // Related child Pods for Workloads and Services
    const relatedPods: RelatedPodSnapshot[] = [];
    if (
      isWorkloadOrService &&
      req.includeRelatedPods !== false &&
      req.namespace &&
      resourceItem
    ) {
      const labelSelector = extractWorkloadLabelSelector(
        resourceItem,
        normKind,
        resolvedGvr,
      );
      if (labelSelector) {
        const childPods = await this.deps.opsDaemon
          .listK8sResources({
            clusterId: req.clusterId,
            gvr: "v1/pods",
            namespaces: [req.namespace],
            labelSelector,
          })
          .catch(() => [] as K8sCompactItem[]);

        if (childPods.length > 0) {
          const inspected = childPods.map((pod) => ({
            pod,
            info: inspectPodContainers(pod),
          }));
          const unhealthy = inspected.filter((x) => x.info.isUnhealthy);
          const selected =
            unhealthy.length > 0
              ? unhealthy.slice(0, 3)
              : inspected.slice(0, 2);

          for (const { pod, info } of selected) {
            const phase = pod.status || "Unknown";
            let logTail: string | undefined;

            if (info.isUnhealthy) {
              let logEntries: K8sWsLogEntry[] = [];
              if (info.hasRestarting) {
                const prev = await this.deps.opsDaemon
                  .getK8sPodLogs(req.clusterId, req.namespace, pod.name, {
                    container: info.crashedContainer,
                    tailLines: 60,
                    previous: true,
                  })
                  .catch(() => ({ entries: [] as K8sWsLogEntry[] }));
                logEntries = prev.entries;
              }
              if (logEntries.length === 0) {
                const cur = await this.deps.opsDaemon
                  .getK8sPodLogs(req.clusterId, req.namespace, pod.name, {
                    container: info.crashedContainer,
                    tailLines: 60,
                    previous: false,
                  })
                  .catch(() => ({ entries: [] as K8sWsLogEntry[] }));
                logEntries = cur.entries;
              }
              if (logEntries.length > 0) {
                logTail = formatPodLogEntries(logEntries, 60);
              }
            }

            relatedPods.push({
              name: pod.name,
              phase,
              restarts: info.totalRestarts,
              isUnhealthy: info.isUnhealthy,
              containers: info.containerSummaries,
              ...(logTail ? { logTail } : {}),
            });
          }
        }
      }
    }

    const warningLines = extractMatchingWarningEvents(
      rawEvents,
      req.name,
      req.namespace,
      req.kind,
    );

    // Decision 2A: Always create a fresh diagnostic session unless mode === "current_session".
    let session =
      req.mode === "current_session" && req.sessionId
        ? this.deps.cowork.getSession(req.sessionId)
        : null;
    if (!session) {
      const nsPrefix = req.namespace ? `${req.namespace}/` : "";
      const clusterLabel = req.clusterName || req.clusterId;
      session = await this.deps.cowork.createSession({
        title: `K8s 诊断: ${clusterLabel} · ${req.kind}/${nsPrefix}${req.name}`.slice(
          0,
          120,
        ),
      });
    }

    this.syncCoworkContext({
      clusterId: req.clusterId,
      clusterName: req.clusterName,
      activeNamespaces: req.namespace ? [req.namespace] : [],
      selectedResource: {
        kind: req.kind,
        apiVersion: resourceItem?.apiVersion,
        gvr: resolvedGvr,
        name: req.name,
        namespace: req.namespace,
        status: resourceItem?.status,
      },
      sessionId: session.id,
    });

    const clusterLabel = req.clusterName || req.clusterId;
    const envTag = inferK8sEnvTag(req.clusterName, req.clusterId, req.namespace);
    const attachmentId = `diag-k8s-${randomUUID().slice(0, 8)}`;
    const snapshotFilePath = `uploads/.context/${attachmentId}.json`;

    const strippedYaml = resourceItem
      ? sanitizeK8sResourceToYaml(resourceItem)
      : undefined;
    const prevLogTail = effectivePreviousLog
      ? effectivePreviousLog.split(/\r?\n/).slice(-100).join("\n")
      : undefined;
    const curLogLimit = prevLogTail ? 100 : MAX_DIAGNOSIS_LOG_LINES;
    const curLogTail = effectiveCurrentLog
      ? effectiveCurrentLog.split(/\r?\n/).slice(-curLogLimit).join("\n")
      : undefined;

    const badges: DiagnosticContextBadge[] = [];
    if (envTag === "prod") {
      badges.push({ label: "PROD", tone: "danger" });
    } else if (envTag) {
      badges.push({ label: envTag.toUpperCase(), tone: "info" });
    }
    if (resourceItem?.status) {
      const statusTone: DiagnosticContextBadge["tone"] =
        /crash|oom|error|fail|backoff|evict/i.test(resourceItem.status)
          ? "danger"
          : isUnhealthyStatus(resourceItem.status)
            ? "warning"
            : "info";
      badges.push({ label: resourceItem.status, tone: statusTone });
    }
    if (podInspection && podInspection.totalRestarts > 0) {
      badges.push({
        label: `Restarts: ${podInspection.totalRestarts}`,
        tone: "warning",
      });
    }
    if (req.failedOperation?.errorCode) {
      badges.push({ label: req.failedOperation.errorCode, tone: "danger" });
    }
    if (req.helmContext?.status) {
      badges.push({
        label: `Helm: ${req.helmContext.status}`,
        tone:
          req.helmContext.status.toLowerCase() === "failed" ? "danger" : "info",
      });
    }

    const includedSections: DiagnosticContextSection[] = [];
    if (warningLines.length > 0) {
      includedSections.push({
        kind: "events",
        label: `Kubernetes Events (${warningLines.length} 条)`,
        lineCount: warningLines.length,
      });
    }
    if (prevLogTail) {
      const lineCount = countNonEmptyLines(prevLogTail);
      includedSections.push({
        kind: "previous_logs",
        label: `崩溃前日志 (${lineCount} 行)`,
        lineCount,
      });
    }
    if (curLogTail) {
      const lineCount = countNonEmptyLines(curLogTail);
      includedSections.push({
        kind: usedPreviousOnlyFallback ? "previous_logs" : "logs",
        label: usedPreviousOnlyFallback
          ? `上一退出容器日志 (${lineCount} 行)`
          : `容器日志 (${lineCount} 行)`,
        lineCount,
      });
    }
    if (req.failedOperation?.ssaDiff || strippedYaml) {
      const diffLines = req.failedOperation?.ssaDiff
        ? countNonEmptyLines(req.failedOperation.ssaDiff)
        : 0;
      const yamlLines = strippedYaml ? countNonEmptyLines(strippedYaml) : 0;
      includedSections.push({
        kind: "yaml_diff",
        label: req.failedOperation?.ssaDiff
          ? "SSA Diff 与资源 Manifest"
          : "资源 Manifest YAML",
        lineCount: diffLines + yamlLines,
      });
    }
    if (relatedPods.length > 0) {
      const relatedLogLines = relatedPods.reduce(
        (sum, pod) => sum + (pod.logTail ? countNonEmptyLines(pod.logTail) : 0),
        0,
      );
      includedSections.push({
        kind: "logs",
        label: `关联子 Pod (${relatedPods.length} 个)`,
        lineCount: relatedLogLines,
      });
    }

    const attachment: DiagnosticContextAttachment =
      DiagnosticContextAttachmentSchema.parse({
        id: attachmentId,
        domain: "k8s",
        ...(envTag ? { envTag } : {}),
        title: `${req.kind}/${req.name}`,
        subtitle: `${clusterLabel} / ${req.namespace || "cluster-scoped"}`,
        triggerSource: mapK8sTriggerSource(req),
        badges,
        snapshotFilePath,
        includedSections,
        returnAnchor: {
          domain: "k8s",
          clusterId: req.clusterId,
          gvr: resolvedGvr || req.kind.toLowerCase(),
          kind: req.kind,
          name: req.name,
          ...(req.namespace ? { namespace: req.namespace } : {}),
          tab: mapK8sReturnTab(req),
        },
      });

    writeDiagnosticSnapshotFile(session.workspaceDir, snapshotFilePath, {
      ...attachment,
      createdAt: new Date().toISOString(),
      payload: {
        clusterId: req.clusterId,
        clusterName: req.clusterName,
        kind: req.kind,
        name: req.name,
        namespace: req.namespace || "cluster-scoped",
        gvr: resolvedGvr,
        container: req.container,
        rawTriggerSource: req.triggerSource,
        warningSummary: req.warningSummary?.trim() || undefined,
        events: warningLines,
        failedOperation: req.failedOperation,
        helmContext: req.helmContext,
        resourceYaml: strippedYaml,
        previousLogs: prevLogTail,
        currentLogs: curLogTail,
        usedPreviousOnlyFallback,
        relatedPods,
      },
    });

    const sectionSummary =
      includedSections.length > 0
        ? includedSections.map((s) => s.label).join("、")
        : "基础资源上下文";
    const badgeSummary =
      badges.length > 0
        ? ` | 状态：${badges.map((b) => b.label).join(" / ")}`
        : "";
    const concisePrompt = [
      `请诊断 Kubernetes 资源 ${attachment.title}（${attachment.subtitle}${badgeSummary}）的异常根因，优先只读取证并给出可验证的分步修复方案。`,
      `结构化诊断快照已写入 \`${snapshotFilePath}\`（包含：${sectionSummary}），请先用 \`read\` 按需读取该快照，再结合 \`navis\` 只读 K8s MCP 工具（\`k8s_get_resource\`、\`k8s_get_pod_logs\`、\`k8s_get_events\`、\`k8s_get_metrics\`）补充取证；任何变更请通过 \`k8s_apply_yaml_diff\` 走人工审批。`,
    ].join("\n\n");

    try {
      const sendRes = await this.deps.cowork.sendMessage({
        sessionId: session.id,
        text: concisePrompt,
        attachments: [snapshotFilePath],
      });
      if (!sendRes.ok) {
        return {
          ok: false,
          sessionId: session.id,
          error:
            "未能启动 AI 诊断：请先在「设置 → 模型供应商」配置可用模型后重试。",
        };
      }
      return { ok: true, sessionId: session.id };
    } catch (err) {
      return {
        ok: false,
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
