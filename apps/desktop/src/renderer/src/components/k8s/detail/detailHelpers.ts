import type { K8sCompactItem } from "@navis/ipc-contract";
import { formatBytes } from "../../../lib/utils";
import type { K8sResourceRef } from "../../../store/useK8sStore";

export const KIND_TO_GVR: Record<string, string> = {
  Pod: "v1/pods",
  Node: "v1/nodes",
  Namespace: "v1/namespaces",
  Service: "v1/services",
  Endpoints: "v1/endpoints",
  ConfigMap: "v1/configmaps",
  Secret: "v1/secrets",
  ServiceAccount: "v1/serviceaccounts",
  PersistentVolumeClaim: "v1/persistentvolumeclaims",
  PersistentVolume: "v1/persistentvolumes",
  StorageClass: "storage.k8s.io/v1/storageclasses",
  Deployment: "apps/v1/deployments",
  StatefulSet: "apps/v1/statefulsets",
  DaemonSet: "apps/v1/daemonsets",
  ReplicaSet: "apps/v1/replicasets",
  Job: "batch/v1/jobs",
  CronJob: "batch/v1/cronjobs",
  Ingress: "networking.k8s.io/v1/ingresses",
  HorizontalPodAutoscaler: "autoscaling/v2/horizontalpodautoscalers",
  PodDisruptionBudget: "policy/v1/poddisruptionbudgets",
  Role: "rbac.authorization.k8s.io/v1/roles",
  ClusterRole: "rbac.authorization.k8s.io/v1/clusterroles",
  RoleBinding: "rbac.authorization.k8s.io/v1/rolebindings",
  ClusterRoleBinding: "rbac.authorization.k8s.io/v1/clusterrolebindings",
  CustomResourceDefinition:
    "apiextensions.k8s.io/v1/customresourcedefinitions",
  Event: "v1/events",
};

/** Resolve a Kubernetes Kind name to its canonical GVR string. */
export function resolveGvrForKind(kind: string): string {
  return KIND_TO_GVR[kind] ?? `v1/${kind.toLowerCase()}s`;
}

/** Build a ready-to-paste `kubectl get` command for a resource item. */
export function getKubectlGetCommand(
  item: Pick<K8sCompactItem, "kind" | "name" | "namespace">,
): string {
  const kindToken = (item.kind || "resource").toLowerCase();
  const base = `kubectl get ${kindToken} ${item.name}`;
  return item.namespace ? `${base} -n ${item.namespace}` : base;
}

export function asRecord(val: unknown): Record<string, unknown> | null {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    return val as Record<string, unknown>;
  }
  return null;
}

export function asRecordArray(val: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(val)) return [];
  return val.filter(
    (entry): entry is Record<string, unknown> =>
      Boolean(entry) && typeof entry === "object" && !Array.isArray(entry),
  );
}

export function asString(val: unknown): string | undefined {
  return typeof val === "string" ? val : undefined;
}

export function asNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

export function asBoolean(val: unknown): boolean | undefined {
  return typeof val === "boolean" ? val : undefined;
}

export interface SelectorPill {
  key: string;
  operator: string;
  value: string;
  raw: string;
}

/**
 * Extract structured selector pills from either a flat map (`spec.selector` on Service)
 * or a Kubernetes LabelSelector (`matchLabels` + `matchExpressions`).
 */
export function formatSelectorPills(selector: unknown): SelectorPill[] {
  const rec = asRecord(selector);
  if (!rec) return [];

  const pills: SelectorPill[] = [];
  const matchLabels = asRecord(rec.matchLabels);
  const matchExpressions = asRecordArray(rec.matchExpressions);

  if (matchLabels || matchExpressions.length > 0) {
    if (matchLabels) {
      for (const [k, v] of Object.entries(matchLabels)) {
        const val = String(v ?? "");
        pills.push({ key: k, operator: "=", value: val, raw: `${k}=${val}` });
      }
    }
    for (const expr of matchExpressions) {
      const k = asString(expr.key) ?? "";
      const op = asString(expr.operator) ?? "In";
      const vals = Array.isArray(expr.values)
        ? expr.values.map((v) => String(v))
        : [];
      if (!k) continue;
      const valText = vals.length > 0 ? `(${vals.join(", ")})` : "";
      pills.push({
        key: k,
        operator: op,
        value: valText,
        raw: valText ? `${k} ${op} ${valText}` : `${k} ${op}`,
      });
    }
    return pills;
  }

  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      const val = String(v);
      pills.push({ key: k, operator: "=", value: val, raw: `${k}=${val}` });
    }
  }
  return pills;
}

/**
 * Convert a Kubernetes selector object into a comma-separated `labelSelector` query string.
 */
export function formatSelectorString(selector: unknown): string | null {
  const rec = asRecord(selector);
  if (!rec) return null;

  const parts: string[] = [];
  const matchLabels = asRecord(rec.matchLabels);
  const matchExpressions = asRecordArray(rec.matchExpressions);

  if (matchLabels || matchExpressions.length > 0) {
    if (matchLabels) {
      for (const [k, v] of Object.entries(matchLabels)) {
        parts.push(`${k}=${String(v ?? "")}`);
      }
    }
    for (const expr of matchExpressions) {
      const k = asString(expr.key);
      const op = asString(expr.operator);
      const vals = Array.isArray(expr.values)
        ? expr.values.map((v) => String(v))
        : [];
      if (!k || !op) continue;
      if (op === "In" && vals.length > 0) {
        parts.push(`${k} in (${vals.join(",")})`);
      } else if (op === "NotIn" && vals.length > 0) {
        parts.push(`${k} notin (${vals.join(",")})`);
      } else if (op === "Exists") {
        parts.push(k);
      } else if (op === "DoesNotExist") {
        parts.push(`!${k}`);
      }
    }
  } else {
    for (const [k, v] of Object.entries(rec)) {
      if (
        typeof v === "string" ||
        typeof v === "number" ||
        typeof v === "boolean"
      ) {
        parts.push(`${k}=${String(v)}`);
      }
    }
  }

  return parts.length > 0 ? parts.join(",") : null;
}

/** Parse Kubernetes CPU quantity strings (e.g. `500m`, `2`, `250000n`) into cores. */
export function parseCpuCores(val: unknown): number | null {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val !== "string") return null;
  const s = val.trim();
  if (!s) return null;
  if (s.endsWith("m")) {
    const n = Number.parseFloat(s.slice(0, -1));
    return Number.isFinite(n) ? n / 1000 : null;
  }
  if (s.endsWith("u")) {
    const n = Number.parseFloat(s.slice(0, -1));
    return Number.isFinite(n) ? n / 1_000_000 : null;
  }
  if (s.endsWith("n")) {
    const n = Number.parseFloat(s.slice(0, -1));
    return Number.isFinite(n) ? n / 1_000_000_000 : null;
  }
  const n = Number.parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

export function formatCpuCores(cores: number): string {
  if (!Number.isFinite(cores)) return "--";
  if (cores < 1) return `${Math.round(cores * 1000)}m`;
  return Number.isInteger(cores) ? `${cores} cores` : `${cores.toFixed(2)} cores`;
}

const MEMORY_SUFFIX_MULTIPLIERS: Record<string, number> = {
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  Ei: 1024 ** 6,
  K: 1000,
  k: 1000,
  M: 1000 ** 2,
  G: 1000 ** 3,
  T: 1000 ** 4,
  P: 1000 ** 5,
  E: 1000 ** 6,
};

/** Parse Kubernetes memory/storage quantity strings (e.g. `512Mi`, `4Gi`) into bytes. */
export function parseMemoryBytes(val: unknown): number | null {
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  if (typeof val !== "string") return null;
  const s = val.trim();
  if (!s) return null;
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]*)$/.exec(s);
  if (!match) return null;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;
  const suffix = match[2];
  if (!suffix) return num;
  const mult = MEMORY_SUFFIX_MULTIPLIERS[suffix];
  return mult ? num * mult : null;
}

export function formatQuantityBytes(val: unknown): string {
  const bytes = parseMemoryBytes(val);
  if (bytes !== null) return formatBytes(bytes);
  return val !== undefined && val !== null ? String(val) : "--";
}

/** Format a Kubernetes container probe into a compact human-readable summary. */
export function formatProbeSummary(probe: Record<string, unknown>): string {
  const parts: string[] = [];
  const httpGet = asRecord(probe.httpGet);
  const tcpSocket = asRecord(probe.tcpSocket);
  const exec = asRecord(probe.exec);
  const grpc = asRecord(probe.grpc);

  if (httpGet) {
    const scheme = String(httpGet.scheme ?? "HTTP").toUpperCase();
    const port = String(httpGet.port ?? "");
    const path = String(httpGet.path ?? "/");
    parts.push(`${scheme} GET :${port}${path}`);
  } else if (tcpSocket) {
    parts.push(`TCP :${String(tcpSocket.port ?? "")}`);
  } else if (exec) {
    const cmd = Array.isArray(exec.command)
      ? exec.command.map((c) => String(c)).join(" ")
      : "";
    parts.push(`Exec: ${cmd}`);
  } else if (grpc) {
    parts.push(
      `gRPC :${String(grpc.port ?? "")}${grpc.service ? `/${String(grpc.service)}` : ""}`,
    );
  }

  const timings: string[] = [];
  if (typeof probe.initialDelaySeconds === "number") {
    timings.push(`delay=${probe.initialDelaySeconds}s`);
  }
  if (typeof probe.periodSeconds === "number") {
    timings.push(`period=${probe.periodSeconds}s`);
  }
  if (typeof probe.timeoutSeconds === "number") {
    timings.push(`timeout=${probe.timeoutSeconds}s`);
  }
  if (typeof probe.failureThreshold === "number") {
    timings.push(`fail=${probe.failureThreshold}`);
  }
  if (timings.length > 0) {
    parts.push(`(${timings.join(", ")})`);
  }
  return parts.join(" ") || "configured";
}

export interface EnvValueInfo {
  text: string;
  refKind?: "Secret" | "ConfigMap";
  refName?: string;
  refKey?: string;
}

/** Extract display text and clickable ConfigMap/Secret reference metadata from a container env entry. */
export function extractEnvInfo(env: Record<string, unknown>): EnvValueInfo {
  if (env.value !== undefined && env.value !== null) {
    return { text: String(env.value) };
  }
  const vf = asRecord(env.valueFrom);
  if (!vf) return { text: '""' };

  const secretRef = asRecord(vf.secretKeyRef);
  if (secretRef) {
    const refName = String(secretRef.name ?? "");
    const refKey = String(secretRef.key ?? "");
    return {
      text: `Secret: ${refName}[${refKey}]`,
      refKind: "Secret",
      refName,
      refKey,
    };
  }

  const cmRef = asRecord(vf.configMapKeyRef);
  if (cmRef) {
    const refName = String(cmRef.name ?? "");
    const refKey = String(cmRef.key ?? "");
    return {
      text: `ConfigMap: ${refName}[${refKey}]`,
      refKind: "ConfigMap",
      refName,
      refKey,
    };
  }

  const fieldRef = asRecord(vf.fieldRef);
  if (fieldRef) {
    return { text: `field:${String(fieldRef.fieldPath ?? "")}` };
  }

  const resRef = asRecord(vf.resourceFieldRef);
  if (resRef) {
    return { text: `resource:${String(resRef.resource ?? "")}` };
  }

  return { text: JSON.stringify(vf) };
}

/** Provide a concise Chinese schedule description for standard Kubernetes CronJob expressions. */
export function describeCronSchedule(schedule: string): string {
  const s = schedule.trim();
  if (!s) return "";
  const macros: Record<string, string> = {
    "@yearly": "每年执行一次 (0 0 1 1 *)",
    "@annually": "每年执行一次 (0 0 1 1 *)",
    "@monthly": "每月执行一次 (0 0 1 * *)",
    "@weekly": "每周执行一次 (0 0 * * 0)",
    "@daily": "每天 00:00 执行",
    "@midnight": "每天 00:00 执行",
    "@hourly": "每小时整点执行",
  };
  if (macros[s]) return macros[s];

  const parts = s.split(/\s+/);
  if (parts.length !== 5) return "自定义 Cron 表达式";
  const [min, hour, dom, mon, dow] = parts;

  if (min === "*" && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return "每分钟执行一次";
  }
  if (/^\*\/(\d+)$/.test(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return `每 ${min.slice(2)} 分钟执行一次`;
  }
  if (/^\d+$/.test(min) && hour === "*" && dom === "*" && mon === "*" && dow === "*") {
    return `每小时第 ${min} 分钟执行`;
  }
  if (/^\d+$/.test(min) && /^\*\/(\d+)$/.test(hour) && dom === "*" && mon === "*" && dow === "*") {
    return `每 ${hour.slice(2)} 小时 (第 ${min} 分) 执行`;
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && mon === "*" && dow === "*") {
    const hh = hour.padStart(2, "0");
    const mm = min.padStart(2, "0");
    return `每天 ${hh}:${mm} 执行`;
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && dom === "*" && mon === "*" && /^\d+$/.test(dow)) {
    const weekdays = ["日", "一", "二", "三", "四", "五", "六", "日"];
    const dayLabel = weekdays[Number(dow)] ?? dow;
    return `每周${dayLabel} ${hour.padStart(2, "0")}:${min.padStart(2, "0")} 执行`;
  }
  if (/^\d+$/.test(min) && /^\d+$/.test(hour) && /^\d+$/.test(dom) && mon === "*" && dow === "*") {
    return `每月 ${dom} 日 ${hour.padStart(2, "0")}:${min.padStart(2, "0")} 执行`;
  }
  return "自定义 Cron 调度";
}

/** Format human-readable elapsed duration between two ISO timestamps. */
export function formatDurationBetween(
  startIso?: string,
  endIso?: string,
): string | null {
  if (!startIso) return null;
  const startMs = Date.parse(startIso);
  if (Number.isNaN(startMs)) return null;
  const endMs = endIso ? Date.parse(endIso) : Date.now();
  if (Number.isNaN(endMs) || endMs < startMs) return null;

  const totalSec = Math.floor((endMs - startMs) / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

/** Safely decode a Base64 string into UTF-8 text, falling back cleanly for binary payloads. */
export function decodeBase64Utf8(b64: string): {
  text: string;
  isBinary: boolean;
  byteLength: number;
} {
  const clean = b64.replace(/\s+/g, "");
  try {
    const binStr = atob(clean);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i += 1) {
      bytes[i] = binStr.charCodeAt(i);
    }
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const hasControlBytes = /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(text);
      if (hasControlBytes) {
        return {
          text: `[二进制数据，共 ${bytes.length} 字节]\n${formatHexPreview(bytes)}`,
          isBinary: true,
          byteLength: bytes.length,
        };
      }
      return { text, isBinary: false, byteLength: bytes.length };
    } catch {
      return {
        text: `[二进制数据（非 UTF-8 文本），共 ${bytes.length} 字节]\n${formatHexPreview(bytes)}`,
        isBinary: true,
        byteLength: bytes.length,
      };
    }
  } catch {
    return { text: b64, isBinary: false, byteLength: b64.length };
  }
}

function formatHexPreview(bytes: Uint8Array, maxBytes = 64): string {
  const slice = bytes.slice(0, maxBytes);
  const hex = Array.from(slice, (b) => b.toString(16).padStart(2, "0")).join(
    " ",
  );
  return bytes.length > maxBytes ? `${hex} …` : hex;
}

function parseDerDateBytes(tag: number, bytes: Uint8Array): Date | null {
  const raw = new TextDecoder("ascii").decode(bytes);
  if (tag === 0x17) {
    // UTCTime: YYMMDDHHMMSSZ
    const m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
    if (!m) return null;
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return new Date(
      Date.UTC(
        year,
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6]),
      ),
    );
  }
  if (tag === 0x18) {
    // GeneralizedTime: YYYYMMDDHHMMSSZ
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(raw);
    if (!m) return null;
    return new Date(
      Date.UTC(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        Number(m[4]),
        Number(m[5]),
        Number(m[6]),
      ),
    );
  }
  return null;
}

function readDerLength(
  buf: Uint8Array,
  offset: number,
): { length: number; next: number } | null {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if (first < 0x80) {
    return { length: first, next: offset + 1 };
  }
  const numBytes = first & 0x7f;
  if (numBytes === 0 || numBytes > 4 || offset + 1 + numBytes > buf.length) {
    return null;
  }
  let len = 0;
  for (let i = 0; i < numBytes; i += 1) {
    len = (len << 8) | buf[offset + 1 + i];
  }
  return { length: len, next: offset + 1 + numBytes };
}

/**
 * Inspect decoded PEM text for an X.509 certificate and extract validity dates from DER.
 */
export function inspectTlsCertPem(pemText: string): {
  validFrom?: string;
  validTo?: string;
  daysRemaining?: number;
  expired: boolean;
  hint: string;
} | null {
  const match =
    /-----BEGIN CERTIFICATE-----\s*([\s\S]+?)\s*-----END CERTIFICATE-----/.exec(
      pemText,
    );
  if (!match) return null;
  try {
    const b64 = match[1].replace(/\s+/g, "");
    const binStr = atob(b64);
    const der = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i += 1) {
      der[i] = binStr.charCodeAt(i);
    }
    const foundDates: Date[] = [];
    for (let i = 0; i < der.length - 15; i += 1) {
      const tag = der[i];
      if (tag !== 0x17 && tag !== 0x18) continue;
      const lenInfo = readDerLength(der, i + 1);
      if (!lenInfo) continue;
      const expectedLen = tag === 0x17 ? 13 : 15;
      if (
        lenInfo.length !== expectedLen ||
        lenInfo.next + lenInfo.length > der.length
      ) {
        continue;
      }
      const parsed = parseDerDateBytes(
        tag,
        der.slice(lenInfo.next, lenInfo.next + lenInfo.length),
      );
      if (parsed && !Number.isNaN(parsed.getTime())) {
        foundDates.push(parsed);
        if (foundDates.length >= 2) break;
      }
    }
    if (foundDates.length >= 2) {
      const [notBefore, notAfter] = foundDates;
      const daysRemaining = Math.floor(
        (notAfter.getTime() - Date.now()) / 86_400_000,
      );
      const expired = daysRemaining < 0;
      const validFrom = notBefore.toISOString().slice(0, 10);
      const validTo = notAfter.toISOString().slice(0, 10);
      const hint = expired
        ? `TLS 证书已过期 (${validFrom} ~ ${validTo})`
        : `TLS 证书有效：${validFrom} ~ ${validTo}（剩余 ${daysRemaining} 天）`;
      return { validFrom, validTo, daysRemaining, expired, hint };
    }
    return { expired: false, hint: "检测到 X.509 PEM 证书" };
  } catch {
    return { expired: false, hint: "检测到 PEM 证书格式" };
  }
}

export interface PodSpecData {
  containers: Array<Record<string, unknown>>;
  initContainers: Array<Record<string, unknown>>;
  ephemeralContainers: Array<Record<string, unknown>>;
  volumes: Array<Record<string, unknown>>;
  nodeSelector: Record<string, string>;
  tolerations: Array<Record<string, unknown>>;
  serviceAccountName?: string;
  restartPolicy?: string;
  priorityClassName?: string;
  nodeName?: string;
}

/** Extract normalized container, volume, scheduling, and metadata fields from a PodSpec object. */
export function extractPodSpecData(
  podSpec: Record<string, unknown> | null,
): PodSpecData {
  if (!podSpec) {
    return {
      containers: [],
      initContainers: [],
      ephemeralContainers: [],
      volumes: [],
      nodeSelector: {},
      tolerations: [],
    };
  }
  const nsRaw = asRecord(podSpec.nodeSelector);
  const nodeSelector: Record<string, string> = {};
  if (nsRaw) {
    for (const [k, v] of Object.entries(nsRaw)) {
      nodeSelector[k] = String(v ?? "");
    }
  }
  return {
    containers: asRecordArray(podSpec.containers),
    initContainers: asRecordArray(podSpec.initContainers),
    ephemeralContainers: asRecordArray(podSpec.ephemeralContainers),
    volumes: asRecordArray(podSpec.volumes),
    nodeSelector,
    tolerations: asRecordArray(podSpec.tolerations),
    serviceAccountName:
      asString(podSpec.serviceAccountName) ?? asString(podSpec.serviceAccount),
    restartPolicy: asString(podSpec.restartPolicy),
    priorityClassName: asString(podSpec.priorityClassName),
    nodeName: asString(podSpec.nodeName),
  };
}

/** Determine whether a Kubernetes Event belongs to the target resource. */
export function doesEventMatchResource(
  ev: K8sCompactItem,
  ref: K8sResourceRef,
  resourceKind: string,
  resourceUid: string,
): boolean {
  const rawInv = (
    ev.raw as
      | {
          involvedObject?: {
            kind?: string;
            name?: string;
            namespace?: string;
            uid?: string;
          };
        }
      | undefined
  )?.involvedObject;
  if (rawInv?.uid && resourceUid && rawInv.uid === resourceUid) {
    return true;
  }

  let evKind = rawInv?.kind ?? "";
  let evName = rawInv?.name ?? "";
  const evNs = rawInv?.namespace ?? ev.namespace;
  let parsedNs = evNs;

  if (!evName && typeof ev.summary?.involvedObject === "string") {
    const parts = ev.summary.involvedObject.split("/");
    if (parts.length === 2) {
      [evKind, evName] = parts;
    } else if (parts.length >= 3) {
      [evKind, parsedNs, evName] = parts;
    } else {
      evName = ev.summary.involvedObject;
    }
  }
  if (!evKind && typeof ev.summary?.involvedKind === "string") {
    evKind = ev.summary.involvedKind;
  }
  if (!evName && typeof ev.summary?.involvedName === "string") {
    evName = ev.summary.involvedName;
  }

  if (evName !== ref.name) return false;
  if (
    evKind &&
    resourceKind &&
    evKind.toLowerCase() !== resourceKind.toLowerCase()
  ) {
    return false;
  }
  if (ref.namespace && parsedNs && parsedNs !== ref.namespace) {
    return false;
  }
  return true;
}
