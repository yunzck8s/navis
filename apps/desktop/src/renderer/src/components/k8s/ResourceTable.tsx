import type {
  K8sCapabilities,
  K8sCompactItem,
  K8sMetricsSnapshotItem,
  K8sPrinterColumn,
} from "@navis/ipc-contract";
import {
  type ColumnOrderState,
  type ColumnSizingState,
  type ColumnVisibilityState,
  flexRender,
  type RowSelectionState,
  type SortingState,
} from "@tanstack/react-table";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  type LegacyColumnDef,
  type LegacyRow,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Box,
  ChevronDown,
  Clock,
  Columns3,
  Copy,
  Cpu,
  Database,
  Download,
  Eye,
  FileCode2,
  FileJson,
  FileKey,
  FileSpreadsheet,
  FileText,
  Filter,
  Gauge,
  Globe,
  HardDrive,
  Hexagon,
  KeyRound,
  Layers,
  Minus,
  Network,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCw,
  Scaling,
  ScrollText,
  Search,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Users,
  Workflow,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getGvrCategoryAccentVar, isProdCluster } from "../../lib/k8sTheme";
import { makeWatchSubKey } from "../../lib/k8sWsClient";
import { cn, formatShortTime } from "../../lib/utils";
import { useAppStore } from "../../store/useAppStore";
import {
  makeResourceMutationKey,
  useK8sStore,
} from "../../store/useK8sStore";
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  type DropdownMenuItem,
  EmptyState,
  ErrorState,
  FormDialog,
  IconButton,
  Popover,
  TableSkeleton,
  Tooltip,
} from "../ui";
import { NamespaceFilter } from "./NamespaceFilter";
import { isRbacVerbAllowed, ResourceActionMenu } from "./ResourceActionMenu";
import {
  classifyK8sStatusTone,
  ResourceStatusBadge,
} from "./ResourceStatusBadge";

const EMPTY_ITEMS_MAP: Record<string, K8sCompactItem> = {};
const EMPTY_NS_LIST: string[] = [];

const CLUSTER_SCOPED_GVRS = new Set([
  "v1/nodes",
  "v1/namespaces",
  "v1/persistentvolumes",
  "storage.k8s.io/v1/storageclasses",
  "networking.k8s.io/v1/ingressclasses",
  "rbac.authorization.k8s.io/v1/clusterroles",
  "rbac.authorization.k8s.io/v1/clusterrolebindings",
  "apiextensions.k8s.io/v1/customresourcedefinitions",
]);

const WORKLOAD_RESTART_GVRS = new Set([
  "apps/v1/deployments",
  "apps/v1/statefulsets",
  "apps/v1/daemonsets",
]);

const QUANTITY_MULTIPLIERS: Record<string, number> = {
  n: 1e-9,
  u: 1e-6,
  "µ": 1e-6,
  m: 1e-3,
  k: 1e3,
  K: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
  Pi: 1024 ** 5,
  Ei: 1024 ** 6,
};

/**
 * Parses a Kubernetes quantity string (CPU like "250m"/"1" or memory/storage like "512Mi"/"2Gi"/"10G"/"1Ti")
 * into a comparable numeric value, returning NaN for empty or unparseable inputs.
 */
export function parseK8sQuantity(raw: unknown): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : Number.NaN;
  if (raw === null || raw === undefined) return Number.NaN;
  const s = String(raw).trim();
  if (!s || s === "—" || s === "<none>") return Number.NaN;
  const match = s.match(/^([+-]?\d+(?:\.\d+)?)\s*([a-zA-Zµ]+)?$/);
  if (!match) return Number.NaN;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num)) return Number.NaN;
  const suffix = match[2] ?? "";
  if (!suffix) return num;
  const mult = QUANTITY_MULTIPLIERS[suffix];
  return mult !== undefined ? num * mult : Number.NaN;
}

/**
 * Parses a "num/den" fraction string (e.g. "1/3") into `[ratio, denominator]`
 * for deterministic sorting, returning `[NaN, 0]` when unparseable.
 */
export function parseFractionRatio(raw: unknown): [number, number] {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? [raw, 1] : [Number.NaN, 0];
  }
  if (raw === null || raw === undefined) return [Number.NaN, 0];
  const s = String(raw).trim();
  if (!s || s === "—" || s === "<none>") return [Number.NaN, 0];
  const fracMatch = s.match(/^(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)$/);
  if (fracMatch) {
    const num = Number.parseFloat(fracMatch[1]);
    const den = Number.parseFloat(fracMatch[2]);
    if (!Number.isFinite(num) || !Number.isFinite(den)) return [Number.NaN, 0];
    const ratio = den === 0 ? (num > 0 ? 1 : 0) : num / den;
    return [ratio, den];
  }
  const single = Number.parseFloat(s);
  return Number.isFinite(single) ? [single, 1] : [Number.NaN, 0];
}

function formatCpuQuantity(cores: number): string {
  if (!Number.isFinite(cores) || cores < 0) return "—";
  if (cores < 1) return `${Math.round(cores * 1000)}m`;
  return cores.toFixed(2);
}

function formatMemoryQuantity(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const ki = 1024;
  const mi = 1024 ** 2;
  const gi = 1024 ** 3;
  const ti = 1024 ** 4;
  if (bytes >= ti) return `${(bytes / ti).toFixed(1).replace(/\.0$/, "")}Ti`;
  if (bytes >= gi) return `${(bytes / gi).toFixed(1).replace(/\.0$/, "")}Gi`;
  if (bytes >= mi) return `${Math.round(bytes / mi)}Mi`;
  if (bytes >= ki) return `${Math.round(bytes / ki)}Ki`;
  return `${Math.round(bytes)}`;
}

function compareNullableNumbers(a: number, b: number): number {
  const aValid = Number.isFinite(a);
  const bValid = Number.isFinite(b);
  if (!aValid && !bValid) return 0;
  if (!aValid) return 1;
  if (!bValid) return -1;
  return a === b ? 0 : a < b ? -1 : 1;
}

function sortByInteger(
  rowA: LegacyRow<K8sCompactItem>,
  rowB: LegacyRow<K8sCompactItem>,
  columnId: string,
): number {
  const va = Number.parseFloat(String(rowA.getValue(columnId) ?? ""));
  const vb = Number.parseFloat(String(rowB.getValue(columnId) ?? ""));
  return compareNullableNumbers(va, vb);
}

function sortByQuantity(
  rowA: LegacyRow<K8sCompactItem>,
  rowB: LegacyRow<K8sCompactItem>,
  columnId: string,
): number {
  const va = parseK8sQuantity(rowA.getValue(columnId));
  const vb = parseK8sQuantity(rowB.getValue(columnId));
  return compareNullableNumbers(va, vb);
}

function sortByFraction(
  rowA: LegacyRow<K8sCompactItem>,
  rowB: LegacyRow<K8sCompactItem>,
  columnId: string,
): number {
  const [ra, da] = parseFractionRatio(rowA.getValue(columnId));
  const [rb, db] = parseFractionRatio(rowB.getValue(columnId));
  const cmp = compareNullableNumbers(ra, rb);
  if (cmp !== 0) return cmp;
  return compareNullableNumbers(da, db);
}

function sortByTimestamp(
  rowA: LegacyRow<K8sCompactItem>,
  rowB: LegacyRow<K8sCompactItem>,
  columnId: string,
): number {
  const rawA = rowA.getValue(columnId);
  const rawB = rowB.getValue(columnId);
  const ta = rawA ? Date.parse(String(rawA)) : Number.NaN;
  const tb = rawB ? Date.parse(String(rawB)) : Number.NaN;
  return compareNullableNumbers(ta, tb);
}

function getIconForGvr(gvr: string): typeof Box {
  const g = gvr.toLowerCase();
  if (g === "v1/nodes") return Server;
  if (g === "v1/namespaces") return Layers;
  if (g === "v1/events" || g === "events.k8s.io/v1/events") return Activity;
  if (g === "v1/configmaps") return FileText;
  if (g === "v1/secrets") return FileKey;
  if (g === "autoscaling/v2/horizontalpodautoscalers" || g === "autoscaling/v1/horizontalpodautoscalers") {
    return Gauge;
  }
  if (g === "policy/v1/poddisruptionbudgets") return ShieldCheck;
  if (g === "v1/resourcequotas" || g === "v1/limitranges") return SlidersHorizontal;
  if (g === "v1/services" || g === "v1/endpoints" || g === "discovery.k8s.io/v1/endpointslices") {
    return Network;
  }
  if (g === "networking.k8s.io/v1/networkpolicies") return Shield;
  if (g === "networking.k8s.io/v1/ingresses" || g === "networking.k8s.io/v1/ingressclasses") {
    return Globe;
  }
  if (
    g === "v1/persistentvolumeclaims" ||
    g === "v1/persistentvolumes" ||
    g === "storage.k8s.io/v1/storageclasses"
  ) {
    return HardDrive;
  }
  if (g === "v1/serviceaccounts") return Users;
  if (
    g === "rbac.authorization.k8s.io/v1/roles" ||
    g === "rbac.authorization.k8s.io/v1/rolebindings" ||
    g === "rbac.authorization.k8s.io/v1/clusterroles" ||
    g === "rbac.authorization.k8s.io/v1/clusterrolebindings"
  ) {
    return KeyRound;
  }
  if (g === "apps/v1/deployments" || g === "apps/v1/replicasets") return Layers;
  if (g === "apps/v1/statefulsets") return Database;
  if (g === "apps/v1/daemonsets") return Cpu;
  if (g === "batch/v1/jobs") return Workflow;
  if (g === "batch/v1/cronjobs") return Clock;
  if (g === "v1/pods") return Box;
  return Hexagon;
}

function getPodContainers(item: K8sCompactItem): string[] {
  const raw = item.raw as
    | {
        spec?: {
          containers?: Array<{ name?: string }>;
          initContainers?: Array<{ name?: string }>;
        };
      }
    | undefined;
  const fromSpec = [
    ...(raw?.spec?.containers ?? []).map((c) => c.name).filter(Boolean),
    ...(raw?.spec?.initContainers ?? []).map((c) => c.name).filter(Boolean),
  ] as string[];
  if (fromSpec.length > 0) return fromSpec;
  const summaryContainers = item.summary?.containers;
  if (Array.isArray(summaryContainers)) {
    return summaryContainers
      .map((c) => (typeof c === "string" ? c : (c as { name?: string })?.name))
      .filter((n): n is string => Boolean(n));
  }
  return [];
}

function getCurrentReplicas(item: K8sCompactItem): number {
  const raw = item.raw as { spec?: { replicas?: number } } | undefined;
  if (typeof raw?.spec?.replicas === "number") return raw.spec.replicas;
  if (typeof item.summary?.replicas === "number") return item.summary.replicas;
  if (typeof item.summary?.desired === "number") return item.summary.desired;
  return 1;
}

function isNodeUnschedulable(item: K8sCompactItem): boolean {
  const raw = item.raw as { spec?: { unschedulable?: boolean } } | undefined;
  if (typeof raw?.spec?.unschedulable === "boolean") {
    return raw.spec.unschedulable;
  }
  return (
    item.status.toLowerCase().includes("schedulingdisabled") ||
    item.status.toLowerCase().includes("cordoned")
  );
}

function buildKubectlCommand(item: K8sCompactItem): string {
  const parts = item.gvr.split("/");
  const resource = parts[parts.length - 1] || item.kind.toLowerCase();
  const group = parts.length === 3 ? parts[0] : "";
  const target =
    group && !["apps", "batch", "networking.k8s.io", "storage.k8s.io", "rbac.authorization.k8s.io", "autoscaling", "policy"].includes(group)
      ? `${resource}.${group}`
      : resource;
  return item.namespace
    ? `kubectl get ${target} ${item.name} -n ${item.namespace}`
    : `kubectl get ${target} ${item.name}`;
}

type StatusFilterValue = "all" | "healthy" | "warning" | "error";

function getRowStatusBucket(item: K8sCompactItem): Exclude<StatusFilterValue, "all"> {
  const tone = classifyK8sStatusTone(item.status || summaryStr(item, "type", ""));
  if (tone === "danger") return "error";
  if (tone === "warning" || item.warnings.length > 0) return "warning";
  return "healthy";
}

function formatSummaryValue(val: unknown): string | null {
  if (val === undefined || val === null || val === "") return null;
  if (Array.isArray(val)) {
    return val.length > 0 ? val.join(", ") : null;
  }
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if (typeof obj.kind === "string" && typeof obj.name === "string") {
      return `${obj.kind}/${obj.name}`;
    }
    return JSON.stringify(val);
  }
  return String(val);
}

function summaryStr(item: K8sCompactItem, key: string, fallback = "—"): string {
  return formatSummaryValue(item.summary?.[key]) ?? fallback;
}

function summaryAny(
  item: K8sCompactItem,
  keys: string[],
  fallback = "—",
): string {
  for (const key of keys) {
    const formatted = formatSummaryValue(item.summary?.[key]);
    if (formatted !== null) return formatted;
  }
  return fallback;
}

function evalJsonPath(obj: unknown, jsonPath: string): string {
  if (!obj || typeof obj !== "object") return "—";
  const cleaned = jsonPath.replace(/^\$\.?/, "").replace(/^\./, "");
  if (!cleaned) return "—";
  const segments = cleaned.split(".").filter(Boolean);
  let curr: unknown = obj;
  for (const seg of segments) {
    if (curr === null || curr === undefined || typeof curr !== "object") {
      return "—";
    }
    const bracketMatch = seg.match(/^([^[]+)\[(\d+)\]$/);
    if (bracketMatch) {
      const [, key, idxStr] = bracketMatch;
      const arr = (curr as Record<string, unknown>)[key];
      if (!Array.isArray(arr)) return "—";
      curr = arr[Number.parseInt(idxStr, 10)];
    } else {
      curr = (curr as Record<string, unknown>)[seg];
    }
  }
  if (curr === undefined || curr === null) return "—";
  if (typeof curr === "object") return JSON.stringify(curr);
  return String(curr);
}

function normalizeFuzzy(s: string): string {
  return s.toLowerCase().replace(/[-_./:\s]+/g, "");
}

interface TablePrefs {
  visibility?: ColumnVisibilityState;
  order?: ColumnOrderState;
  sizing?: ColumnSizingState;
}

function readTablePrefs(gvr: string): TablePrefs {
  try {
    const raw = window.localStorage?.getItem(`navis.k8s.tablePrefs.${gvr}`);
    if (!raw) return {};
    return JSON.parse(raw) as TablePrefs;
  } catch {
    return {};
  }
}

function writeTablePrefs(gvr: string, prefs: TablePrefs): void {
  try {
    window.localStorage?.setItem(
      `navis.k8s.tablePrefs.${gvr}`,
      JSON.stringify(prefs),
    );
  } catch {
    // ignore
  }
}

function exportRowsAsCsv(
  filename: string,
  headers: string[],
  rows: string[][],
): void {
  const escapeCell = (val: string) => `"${val.replace(/"/g, '""')}"`;
  const csv = [
    headers.map(escapeCell).join(","),
    ...rows.map((r) => r.map(escapeCell).join(",")),
  ].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function exportRowsAsJson(filename: string, items: K8sCompactItem[]): void {
  const blob = new Blob([JSON.stringify(items, null, 2)], {
    type: "application/json;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface QuickRowHandlers {
  capabilities: K8sCapabilities | undefined;
  onQuickLogs: (item: K8sCompactItem) => void;
  onQuickShell: (item: K8sCompactItem) => void;
  onQuickRestart: (item: K8sCompactItem) => void;
  onQuickCopyName: (item: K8sCompactItem) => void;
  nodeMetrics?: Record<string, K8sMetricsSnapshotItem>;
  podMetrics?: Record<string, K8sMetricsSnapshotItem>;
}

function buildColumnsForGvr(
  gvr: string,
  clusterId: string,
  printerColumns: K8sPrinterColumn[] | undefined,
  onDiagnose: (item: K8sCompactItem) => void,
  quickHandlers: QuickRowHandlers,
): LegacyColumnDef<K8sCompactItem>[] {
  const nameCol: LegacyColumnDef<K8sCompactItem> = {
    id: "name",
    accessorFn: (row) => row.name,
    header: "Name",
    size: 220,
    minSize: 120,
    enableHiding: false,
    cell: ({ row }) => (
      <span
        className="block truncate font-medium"
        style={{ color: "var(--text-primary)" }}
        title={row.original.name}
      >
        {row.original.name}
      </span>
    ),
  };

  const nsCol: LegacyColumnDef<K8sCompactItem> = {
    id: "namespace",
    accessorFn: (row) => row.namespace ?? "",
    header: "Namespace",
    size: 130,
    minSize: 80,
    cell: ({ row }) =>
      row.original.namespace ? (
        <span
          className="inline-block max-w-full truncate rounded-md border px-1.5 py-0.5 font-mono text-[11px]"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-hairline)",
            color: "var(--text-secondary)",
          }}
          title={row.original.namespace}
        >
          {row.original.namespace}
        </span>
      ) : (
        <span style={{ color: "var(--text-muted)" }}>—</span>
      ),
  };

  const ageCol: LegacyColumnDef<K8sCompactItem> = {
    id: "age",
    accessorFn: (row) => row.creationTimestamp,
    header: "Age",
    size: 95,
    minSize: 70,
    sortFn: sortByTimestamp,
    cell: ({ row }) => (
      <span
        className="block truncate font-mono text-[11.5px] tabular-nums"
        style={{
          color: "var(--text-muted)",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {formatShortTime(row.original.creationTimestamp) || "—"}
      </span>
    ),
  };

  const statusCol: LegacyColumnDef<K8sCompactItem> = {
    id: "status",
    accessorFn: (row) => row.status || summaryStr(row, "type", ""),
    header: "Status",
    size: 145,
    minSize: 95,
    cell: ({ row }) => (
      <ResourceStatusBadge
        status={row.original.status || summaryStr(row.original, "type", "")}
        warnings={row.original.warnings}
        compact
        onDiagnose={() => onDiagnose(row.original)}
      />
    ),
  };

  const textCol = (
    id: string,
    header: string,
    getter: (item: K8sCompactItem) => string,
    size = 120,
    mono = false,
    monoPill = false,
    sortFn?: LegacyColumnDef<K8sCompactItem>["sortFn"],
  ): LegacyColumnDef<K8sCompactItem> => ({
    id,
    accessorFn: getter,
    header,
    size,
    minSize: 70,
    ...(sortFn ? { sortFn } : {}),
    cell: ({ row }) => {
      const val = getter(row.original);
      if (monoPill && val && val !== "—" && val !== "<none>") {
        return (
          <span
            className="inline-block max-w-full truncate rounded border px-1.5 py-0.5 font-mono text-[11px] tabular-nums"
            style={{
              backgroundColor: "var(--bg-code)",
              borderColor: "var(--border-hairline)",
              color: "var(--text-primary)",
              fontVariantNumeric: "tabular-nums",
            }}
            title={val}
          >
            {val}
          </span>
        );
      }
      return (
        <span
          className={cn(
            "block truncate",
            mono && "font-mono text-[11.5px] tabular-nums",
          )}
          style={{
            color: "var(--text-secondary)",
            ...(mono ? { fontVariantNumeric: "tabular-nums" } : {}),
          }}
          title={val}
        >
          {val}
        </span>
      );
    },
  });

  const timeCol = (
    id: string,
    header: string,
    getter: (item: K8sCompactItem) => string,
    size = 115,
  ): LegacyColumnDef<K8sCompactItem> => ({
    id,
    accessorFn: getter,
    header,
    size,
    minSize: 80,
    sortFn: sortByTimestamp,
    cell: ({ row }) => {
      const ts = getter(row.original);
      const formatted = ts ? formatShortTime(ts) || ts : "—";
      return (
        <span
          className="block truncate font-mono text-[11.5px] tabular-nums"
          style={{
            color: "var(--text-secondary)",
            fontVariantNumeric: "tabular-nums",
          }}
          title={ts || "—"}
        >
          {formatted}
        </span>
      );
    },
  });

  const g = gvr.toLowerCase();

  let middleCols: LegacyColumnDef<K8sCompactItem>[] = [];

  if (g === "v1/pods") {
    middleCols = [
      nsCol,
      textCol("ready", "Ready", (r) => summaryAny(r, ["ready", "containersCount"]), 85, true, false, sortByFraction),
      textCol("restarts", "Restarts", (r) => summaryAny(r, ["restarts"], "0"), 85, true, false, sortByInteger),
      textCol(
        "cpu",
        "CPU",
        (r) => {
          const key = r.namespace ? `${r.namespace}/${r.name}` : r.name;
          const snap = quickHandlers.podMetrics?.[key];
          if (snap) return formatCpuQuantity(snap.cpuCores);
          return summaryAny(r, ["cpu"]);
        },
        85,
        true,
        false,
        sortByQuantity,
      ),
      textCol(
        "memory",
        "Memory",
        (r) => {
          const key = r.namespace ? `${r.namespace}/${r.name}` : r.name;
          const snap = quickHandlers.podMetrics?.[key];
          if (snap) return formatMemoryQuantity(snap.memoryBytes);
          return summaryAny(r, ["memory"]);
        },
        95,
        true,
        false,
        sortByQuantity,
      ),
      textCol("podIp", "Pod IP", (r) => summaryAny(r, ["podIp", "podIP"]), 125, true, true),
      textCol("node", "Node", (r) => summaryAny(r, ["nodeName"]), 140),
      textCol("qos", "QoS", (r) => summaryAny(r, ["qosClass"]), 95),
      statusCol,
    ];
  } else if (g === "apps/v1/deployments") {
    middleCols = [
      nsCol,
      textCol("ready", "Ready", (r) => summaryAny(r, ["ready", "readyReplicas"]), 90, true, false, sortByFraction),
      textCol("upToDate", "Up-to-date", (r) => summaryAny(r, ["upToDate", "replicas"], "0"), 95, true, false, sortByInteger),
      textCol("available", "Available", (r) => summaryAny(r, ["available"], "0"), 90, true, false, sortByInteger),
      textCol("strategy", "Strategy", (r) => summaryAny(r, ["strategy"]), 120),
      statusCol,
    ];
  } else if (g === "apps/v1/statefulsets") {
    middleCols = [
      nsCol,
      textCol("ready", "Ready", (r) => summaryAny(r, ["ready", "readyReplicas"]), 90, true, false, sortByFraction),
      textCol("current", "Current", (r) => summaryAny(r, ["current"], "0"), 90, true, false, sortByInteger),
      textCol("serviceName", "Service", (r) => summaryAny(r, ["serviceName"]), 145),
      statusCol,
    ];
  } else if (g === "apps/v1/daemonsets") {
    middleCols = [
      nsCol,
      textCol("desired", "Desired", (r) => summaryAny(r, ["desired"], "0"), 80, true, false, sortByInteger),
      textCol("current", "Current", (r) => summaryAny(r, ["current"], "0"), 80, true, false, sortByInteger),
      textCol("ready", "Ready", (r) => summaryAny(r, ["ready"], "0"), 80, true, false, sortByInteger),
      textCol("upToDate", "Up-to-date", (r) => summaryAny(r, ["upToDate"], "0"), 90, true, false, sortByInteger),
      textCol("available", "Available", (r) => summaryAny(r, ["available"], "0"), 90, true, false, sortByInteger),
      statusCol,
    ];
  } else if (g === "apps/v1/replicasets") {
    middleCols = [
      nsCol,
      textCol("desired", "Desired", (r) => summaryAny(r, ["desired"], "0"), 85, true, false, sortByInteger),
      textCol("current", "Current", (r) => summaryAny(r, ["current"], "0"), 85, true, false, sortByInteger),
      textCol("ready", "Ready", (r) => summaryAny(r, ["ready"], "0/0"), 90, true, false, sortByFraction),
      textCol("available", "Available", (r) => summaryAny(r, ["available"], "0"), 90, true, false, sortByInteger),
      textCol("controlledBy", "Controlled By", (r) => summaryAny(r, ["controlledBy"]), 165),
      statusCol,
    ];
  } else if (g === "batch/v1/jobs") {
    middleCols = [
      nsCol,
      textCol("completions", "Completions", (r) => summaryAny(r, ["completions"]), 110, true, false, sortByFraction),
      textCol("active", "Active", (r) => summaryAny(r, ["active"], "0"), 75, true, false, sortByInteger),
      textCol("failed", "Failed", (r) => summaryAny(r, ["failed"], "0"), 75, true, false, sortByInteger),
      statusCol,
    ];
  } else if (g === "batch/v1/cronjobs") {
    middleCols = [
      nsCol,
      textCol("schedule", "Schedule", (r) => summaryAny(r, ["schedule"]), 130, true, true),
      textCol("suspend", "Suspend", (r) => (r.summary?.suspend === true ? "True" : "False"), 85),
      textCol("active", "Active", (r) => summaryAny(r, ["active"], "0"), 75, true, false, sortByInteger),
      timeCol("lastScheduleTime", "Last Schedule", (r) => summaryAny(r, ["lastScheduleTime"], "")),
      statusCol,
    ];
  } else if (
    g === "autoscaling/v2/horizontalpodautoscalers" ||
    g === "autoscaling/v1/horizontalpodautoscalers"
  ) {
    middleCols = [
      nsCol,
      textCol("reference", "Reference", (r) => summaryAny(r, ["reference"]), 175, true),
      textCol("minReplicas", "Min Pods", (r) => summaryAny(r, ["minReplicas"], "1"), 85, true, false, sortByInteger),
      textCol("maxReplicas", "Max Pods", (r) => summaryAny(r, ["maxReplicas"], "0"), 85, true, false, sortByInteger),
      textCol(
        "replicas",
        "Replicas",
        (r) => {
          const cur = summaryAny(r, ["currentReplicas"], "0");
          const des = summaryAny(r, ["desiredReplicas"], "0");
          return `${cur}/${des}`;
        },
        95,
        true,
        false,
        sortByFraction,
      ),
      statusCol,
    ];
  } else if (g === "policy/v1/poddisruptionbudgets") {
    middleCols = [
      nsCol,
      textCol("minAvailable", "Min Available", (r) => summaryAny(r, ["minAvailable"]), 110, true),
      textCol("maxUnavailable", "Max Unavailable", (r) => summaryAny(r, ["maxUnavailable"]), 120, true),
      textCol("disruptionsAllowed", "Allowed Disruptions", (r) => summaryAny(r, ["disruptionsAllowed"], "0"), 135, true, false, sortByInteger),
      textCol(
        "healthy",
        "Healthy",
        (r) => {
          const cur = summaryAny(r, ["currentHealthy"], "0");
          const des = summaryAny(r, ["desiredHealthy"], "0");
          return `${cur}/${des}`;
        },
        90,
        true,
        false,
        sortByFraction,
      ),
      statusCol,
    ];
  } else if (g === "v1/resourcequotas") {
    middleCols = [
      nsCol,
      textCol("hardCount", "Resources", (r) => summaryAny(r, ["hardCount"], "0"), 95, true, false, sortByInteger),
      textCol(
        "usage",
        "Used / Hard",
        (r) => {
          const hard = (r.summary?.hard as Record<string, unknown> | undefined) ?? {};
          const used = (r.summary?.used as Record<string, unknown> | undefined) ?? {};
          const keys = Object.keys(hard);
          if (keys.length === 0) return "—";
          return keys
            .slice(0, 3)
            .map((k) => `${k}: ${String(used[k] ?? 0)}/${String(hard[k])}`)
            .join(", ");
        },
        240,
        true,
      ),
      textCol("scopes", "Scopes", (r) => summaryAny(r, ["scopes"]), 140),
      statusCol,
    ];
  } else if (g === "v1/limitranges") {
    middleCols = [
      nsCol,
      textCol("types", "Types", (r) => summaryAny(r, ["types"]), 180),
      textCol("limitsCount", "Limits", (r) => summaryAny(r, ["limitsCount"], "0"), 85, true, false, sortByInteger),
      statusCol,
    ];
  } else if (g === "v1/nodes") {
    middleCols = [
      statusCol,
      textCol("roles", "Roles", (r) => summaryAny(r, ["roles"], "<none>"), 130),
      textCol("version", "Version", (r) => summaryAny(r, ["version", "kubeletVersion"]), 120, true),
      textCol("internalIp", "Internal IP", (r) => summaryAny(r, ["internalIp", "internalIP"]), 130, true, true),
      textCol(
        "cpu",
        "CPU",
        (r) => {
          const snap = quickHandlers.nodeMetrics?.[r.name];
          if (snap) return formatCpuQuantity(snap.cpuCores);
          return summaryAny(r, ["cpu", "cpuCapacity"]);
        },
        85,
        true,
        false,
        sortByQuantity,
      ),
      textCol(
        "memory",
        "Memory",
        (r) => {
          const snap = quickHandlers.nodeMetrics?.[r.name];
          if (snap) return formatMemoryQuantity(snap.memoryBytes);
          return summaryAny(r, ["memory", "memoryCapacity"]);
        },
        100,
        true,
        false,
        sortByQuantity,
      ),
    ];
  } else if (g === "v1/namespaces") {
    middleCols = [
      textCol(
        "labels",
        "Labels",
        (r) => {
          const entries = Object.entries(r.labels);
          return entries.length === 0
            ? "—"
            : entries
                .slice(0, 3)
                .map(([k, v]) => `${k}=${v}`)
                .join(", ");
        },
        220,
      ),
      statusCol,
    ];
  } else if (g === "v1/services") {
    middleCols = [
      nsCol,
      textCol("type", "Type", (r) => summaryAny(r, ["type"], "ClusterIP"), 110),
      textCol("clusterIp", "Cluster IP", (r) => summaryAny(r, ["clusterIp", "clusterIP"]), 125, true, true),
      textCol("externalIps", "External IP", (r) => summaryAny(r, ["externalIps", "externalIP"], "<none>"), 135, true, true),
      textCol("ports", "Ports", (r) => summaryAny(r, ["ports"]), 145, true, true),
      statusCol,
    ];
  } else if (g === "v1/endpoints") {
    middleCols = [
      nsCol,
      textCol("endpoints", "Endpoints", (r) => summaryAny(r, ["endpoints"], "<none>"), 220, true),
      textCol("readyCount", "Ready", (r) => summaryAny(r, ["readyCount"], "0"), 80, true, false, sortByInteger),
      textCol("notReadyCount", "Not Ready", (r) => summaryAny(r, ["notReadyCount"], "0"), 90, true, false, sortByInteger),
      statusCol,
    ];
  } else if (g === "networking.k8s.io/v1/ingresses") {
    middleCols = [
      nsCol,
      textCol("className", "Class", (r) => summaryAny(r, ["className"]), 115),
      textCol("hosts", "Hosts", (r) => summaryAny(r, ["hosts"]), 200),
      textCol("addresses", "Addresses", (r) => summaryAny(r, ["addresses", "loadBalancers"], "<none>"), 150, true),
      textCol("rulesCount", "Rules", (r) => summaryAny(r, ["rulesCount", "rules"], "0"), 75, true, false, sortByInteger),
      statusCol,
    ];
  } else if (g === "networking.k8s.io/v1/networkpolicies") {
    middleCols = [
      nsCol,
      textCol("podSelector", "Pod Selector", (r) => summaryAny(r, ["podSelector"], "<all pods>"), 185, true),
      textCol("policyTypes", "Policy Types", (r) => summaryAny(r, ["policyTypes"]), 130),
      textCol("ingressRules", "Ingress", (r) => summaryAny(r, ["ingressRules"], "0"), 80, true, false, sortByInteger),
      textCol("egressRules", "Egress", (r) => summaryAny(r, ["egressRules"], "0"), 80, true, false, sortByInteger),
      statusCol,
    ];
  } else if (g === "networking.k8s.io/v1/ingressclasses") {
    middleCols = [
      textCol("controller", "Controller", (r) => summaryAny(r, ["controller"]), 230, true),
      textCol("isDefault", "Default", (r) => (r.summary?.isDefault === true ? "Yes" : "No"), 85),
      statusCol,
    ];
  } else if (g === "v1/configmaps") {
    middleCols = [
      nsCol,
      textCol("dataCount", "Data", (r) => summaryAny(r, ["dataCount"], "0"), 75, true, false, sortByInteger),
      textCol("keys", "Keys", (r) => summaryAny(r, ["keys"]), 220),
    ];
  } else if (g === "v1/secrets") {
    middleCols = [
      nsCol,
      textCol("type", "Type", (r) => summaryAny(r, ["type"], "Opaque"), 165),
      textCol("dataCount", "Data", (r) => summaryAny(r, ["dataCount", "keysCount"], "0"), 75, true, false, sortByInteger),
      textCol("keys", "Keys", (r) => summaryAny(r, ["keys"]), 180),
    ];
  } else if (g === "v1/persistentvolumes") {
    middleCols = [
      textCol("capacity", "Capacity", (r) => summaryAny(r, ["capacity"]), 95, true, false, sortByQuantity),
      textCol("accessModes", "Access Modes", (r) => summaryAny(r, ["accessModes"]), 125),
      textCol("reclaimPolicy", "Reclaim Policy", (r) => summaryAny(r, ["reclaimPolicy"]), 120),
      textCol("storageClass", "Storage Class", (r) => summaryAny(r, ["storageClass"]), 135),
      textCol("claim", "Claim", (r) => summaryAny(r, ["claim"]), 165),
      statusCol,
    ];
  } else if (g === "v1/persistentvolumeclaims") {
    middleCols = [
      nsCol,
      textCol("storageClass", "Storage Class", (r) => summaryAny(r, ["storageClass"]), 135),
      textCol("size", "Size", (r) => summaryAny(r, ["capacity", "requested"]), 95, true, false, sortByQuantity),
      textCol("accessModes", "Access Modes", (r) => summaryAny(r, ["accessModes"]), 125),
      textCol("volume", "Volume", (r) => summaryAny(r, ["volumeName"]), 155, true),
      statusCol,
    ];
  } else if (g === "storage.k8s.io/v1/storageclasses") {
    middleCols = [
      textCol("provisioner", "Provisioner", (r) => summaryAny(r, ["provisioner"]), 200, true),
      textCol("reclaimPolicy", "Reclaim Policy", (r) => summaryAny(r, ["reclaimPolicy"]), 120),
      textCol("volumeBindingMode", "Binding Mode", (r) => summaryAny(r, ["volumeBindingMode"]), 155),
      textCol("allowVolumeExpansion", "Expand", (r) => (r.summary?.allowVolumeExpansion === true ? "Yes" : "No"), 80),
      statusCol,
    ];
  } else if (g === "v1/serviceaccounts") {
    middleCols = [
      nsCol,
      textCol("secretsCount", "Secrets", (r) => summaryAny(r, ["secretsCount"], "0"), 85, true, false, sortByInteger),
      textCol("imagePullSecretsCount", "Pull Secrets", (r) => summaryAny(r, ["imagePullSecretsCount"], "0"), 100, true, false, sortByInteger),
      textCol("automountToken", "Automount", (r) => (r.summary?.automountToken === false ? "False" : "True"), 95),
      statusCol,
    ];
  } else if (
    g === "rbac.authorization.k8s.io/v1/roles" ||
    g === "rbac.authorization.k8s.io/v1/clusterroles"
  ) {
    middleCols = [
      ...(g === "rbac.authorization.k8s.io/v1/roles" ? [nsCol] : []),
      textCol("rulesCount", "Rules", (r) => summaryAny(r, ["rulesCount"], "0"), 85, true, false, sortByInteger),
      textCol("aggregated", "Aggregated", (r) => (r.summary?.aggregated === true ? "Yes" : "No"), 100),
      statusCol,
    ];
  } else if (
    g === "rbac.authorization.k8s.io/v1/rolebindings" ||
    g === "rbac.authorization.k8s.io/v1/clusterrolebindings"
  ) {
    middleCols = [
      ...(g === "rbac.authorization.k8s.io/v1/rolebindings" ? [nsCol] : []),
      textCol("roleRef", "Role", (r) => summaryAny(r, ["roleRef"]), 175, true, true),
      textCol("subjectsCount", "Subjects", (r) => summaryAny(r, ["subjectsCount"], "0"), 90, true, false, sortByInteger),
      textCol("subjects", "Subject List", (r) => summaryAny(r, ["subjects"]), 210),
      statusCol,
    ];
  } else if (g === "v1/events" || g === "events.k8s.io/v1/events") {
    middleCols = [
      statusCol,
      textCol("reason", "Reason", (r) => summaryAny(r, ["reason"]), 140),
      textCol("message", "Message", (r) => summaryAny(r, ["message"]), 280),
      nsCol,
      textCol("involvedObject", "Involved Object", (r) => summaryAny(r, ["involvedObject"]), 165),
      textCol("source", "Source", (r) => summaryAny(r, ["source"]), 130),
      textCol("count", "Count", (r) => summaryAny(r, ["count"], "1"), 75, true, false, sortByInteger),
      timeCol("lastTimestamp", "Last Seen", (r) => summaryAny(r, ["lastTimestamp", "lastSeen"], ""), 110),
    ];
  } else {
    // Dynamic CRD columns from additionalPrinterColumns
    const dynamicCols: LegacyColumnDef<K8sCompactItem>[] = (printerColumns ?? [])
      .filter((col) => (col.priority ?? 0) === 0)
      .map((col) =>
        textCol(
          `crd:${col.name}`,
          col.name,
          (r) => {
            const colsMap = r.summary?.columns as
              | Record<string, unknown>
              | undefined;
            const val = colsMap?.[col.name] ?? r.summary?.[col.name];
            if (val !== undefined && val !== null && val !== "") {
              return String(val);
            }
            return evalJsonPath(r.raw, col.jsonPath);
          },
          135,
          col.type === "integer" || col.type === "number",
        ),
      );

    middleCols = [
      ...(!CLUSTER_SCOPED_GVRS.has(g) ? [nsCol] : []),
      ...dynamicCols,
      ...(dynamicCols.length === 0 ? [statusCol] : []),
    ];
  }

  const selectCol: LegacyColumnDef<K8sCompactItem> = {
    id: "__select__",
    size: 38,
    minSize: 38,
    maxSize: 38,
    enableResizing: false,
    enableSorting: false,
    enableHiding: false,
    header: ({ table }) => (
      <input
        type="checkbox"
        checked={table.getIsAllRowsSelected()}
        ref={(input) => {
          if (!input) return;
          input.indeterminate =
            !input.checked &&
            table.getFilteredRowModel().rows.some((row) => row.getIsSelected());
        }}
        onChange={table.getToggleAllRowsSelectedHandler()}
        aria-label="全选"
        className="accent-[var(--accent)]"
      />
    ),
    cell: ({ row }) => (
      <div onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          checked={row.getIsSelected()}
          onChange={row.getToggleSelectedHandler()}
          aria-label={`选择 ${row.original.name}`}
          className="accent-[var(--accent)]"
        />
      </div>
    ),
  };

  const isPodView = g === "v1/pods";
  const isWorkloadRestartView = WORKLOAD_RESTART_GVRS.has(g);
  const canLogs = isPodView && isRbacVerbAllowed(quickHandlers.capabilities, "v1/pods/log", "get");
  const canExec = isPodView && isRbacVerbAllowed(quickHandlers.capabilities, "v1/pods/exec", "create");
  const canWorkloadRestart =
    isWorkloadRestartView &&
    (isRbacVerbAllowed(quickHandlers.capabilities, gvr, "patch") ||
      isRbacVerbAllowed(quickHandlers.capabilities, gvr, "update"));

  const actionsCol: LegacyColumnDef<K8sCompactItem> = {
    id: "__actions__",
    size: 104,
    minSize: 104,
    maxSize: 104,
    enableResizing: false,
    enableSorting: false,
    enableHiding: false,
    header: () => null,
    cell: ({ row }) => (
      <div
        className="flex items-center justify-end gap-0.5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cds-msg-actions flex items-center gap-0.5">
          {isPodView ? (
            <>
              <IconButton
                size="xs"
                variant="ghost"
                disabled={!canLogs}
                aria-label={`Logs ${row.original.name}`}
                title={canLogs ? "查看 Logs" : "缺少 pods/log get 权限"}
                onClick={(e) => {
                  e.stopPropagation();
                  quickHandlers.onQuickLogs(row.original);
                }}
                icon={<ScrollText className="size-3" />}
              />
              <IconButton
                size="xs"
                variant="ghost"
                disabled={!canExec}
                aria-label={`Shell ${row.original.name}`}
                title={canExec ? "打开 Shell" : "缺少 pods/exec create 权限"}
                onClick={(e) => {
                  e.stopPropagation();
                  quickHandlers.onQuickShell(row.original);
                }}
                icon={<Terminal className="size-3" />}
              />
            </>
          ) : isWorkloadRestartView ? (
            <IconButton
              size="xs"
              variant="ghost"
              disabled={!canWorkloadRestart}
              aria-label={`Restart ${row.original.name}`}
              title={canWorkloadRestart ? "滚动重启" : "缺少 patch/update 权限"}
              onClick={(e) => {
                e.stopPropagation();
                quickHandlers.onQuickRestart(row.original);
              }}
              icon={<RotateCw className="size-3" />}
            />
          ) : (
            <IconButton
              size="xs"
              variant="ghost"
              aria-label={`Copy ${row.original.name}`}
              title="复制名称"
              onClick={(e) => {
                e.stopPropagation();
                quickHandlers.onQuickCopyName(row.original);
              }}
              icon={<Copy className="size-3" />}
            />
          )}
        </div>
        <ResourceActionMenu
          clusterId={clusterId}
          item={row.original}
          variant="menu"
        />
      </div>
    ),
  };

  return [selectCol, nameCol, ...middleCols, ageCol, actionsCol];
}

export interface ResourceTableProps {
  clusterId: string;
  gvr: string;
  tabId: string;
  title?: string;
  namespaced?: boolean;
  printerColumns?: K8sPrinterColumn[];
  items?: K8sCompactItem[];
  onRowClick?: (item: K8sCompactItem) => void;
  className?: string;
}

export function ResourceTable({
  clusterId,
  gvr,
  tabId,
  title,
  namespaced: namespacedProp,
  printerColumns,
  items: itemsProp,
  onRowClick,
  className,
}: ResourceTableProps) {
  const cluster = useK8sStore((s) =>
    s.clusters.find((c) => c.id === clusterId),
  );
  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const selectedNamespaces = useK8sStore(
    (s) => s.selectedNamespacesByCluster[clusterId] ?? EMPTY_NS_LIST,
  );
  const lastMutatedResource = useK8sStore((s) => s.lastMutatedResource);
  const clusterMetrics = useK8sStore(
    (s) => s.metricsSnapshotByCluster[clusterId],
  );
  const wsConnectionState = useK8sStore((s) => s.wsConnectionState);
  const acquireWatch = useK8sStore((s) => s.acquireWatch);
  const fetchMetricsSnapshot = useK8sStore((s) => s.fetchMetricsSnapshot);
  const openResourceDetail = useK8sStore((s) => s.openResourceDetail);
  const openDockTab = useK8sStore((s) => s.openDockTab);
  const setSelectedNamespaces = useK8sStore((s) => s.setSelectedNamespaces);
  const executeResourceAction = useK8sStore((s) => s.executeResourceAction);
  const markResourceMutated = useK8sStore((s) => s.markResourceMutated);
  const sendToCoworkDiagnosis = useK8sStore((s) => s.sendToCoworkDiagnosis);

  const isNamespaced = useMemo(() => {
    if (namespacedProp !== undefined) return namespacedProp;
    if (CLUSTER_SCOPED_GVRS.has(gvr.toLowerCase())) return false;
    const capRes = capabilities?.apiResources.find((r) => {
      const full = r.gvr.group
        ? `${r.gvr.group}/${r.gvr.version}/${r.gvr.resource}`
        : `${r.gvr.version}/${r.gvr.resource}`;
      return full === gvr;
    });
    return capRes ? capRes.gvr.namespaced : true;
  }, [namespacedProp, gvr, capabilities]);

  const watchNamespaces = isNamespaced ? selectedNamespaces : undefined;
  const subKey = makeWatchSubKey(clusterId, gvr, watchNamespaces);
  const itemsMap = useK8sStore(
    (s) => s.resourcesBySubKey[subKey] ?? EMPTY_ITEMS_MAP,
  );
  const watchStatus = useK8sStore((s) => s.watchStatusBySubKey[subKey]);

  const [refreshSeq, setRefreshSeq] = useState(0);

  useEffect(() => {
    if (itemsProp !== undefined || !clusterId || !gvr) return;
    return acquireWatch(clusterId, gvr, watchNamespaces);
  }, [itemsProp, clusterId, gvr, watchNamespaces, acquireWatch, refreshSeq]);

  const gvrLowerForMetrics = gvr.toLowerCase();
  const metricsScope =
    gvrLowerForMetrics === "v1/nodes"
      ? "nodes"
      : gvrLowerForMetrics === "v1/pods"
        ? "pods"
        : null;
  useEffect(() => {
    if (!clusterId || !metricsScope) return;
    if (itemsProp !== undefined && refreshSeq === 0) return;
    void fetchMetricsSnapshot(clusterId, metricsScope);
  }, [
    clusterId,
    metricsScope,
    fetchMetricsSnapshot,
    refreshSeq,
    itemsProp,
  ]);

  const data = useMemo(() => {
    const rawList = itemsProp ?? Object.values(itemsMap);
    return rawList;
  }, [itemsProp, itemsMap]);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>("all");
  const [sorting, setSorting] = useState<SortingState>([]);
  const initialPrefs = useMemo(() => readTablePrefs(gvr), [gvr]);
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>(
    () => initialPrefs.visibility ?? {},
  );
  const [columnOrder, setColumnOrder] = useState<ColumnOrderState>(
    () => initialPrefs.order ?? [],
  );
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(
    () => initialPrefs.sizing ?? {},
  );
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [activeRowUid, setActiveRowUid] = useState<string | null>(null);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [colsMenuOpen, setColsMenuOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [bulkActionConfirm, setBulkActionConfirm] = useState<
    "delete" | "restart" | "cordon" | null
  >(null);
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [contextMenuItem, setContextMenuItem] = useState<K8sCompactItem | null>(
    null,
  );
  const [rowConfirmAction, setRowConfirmAction] = useState<{
    type: "restart" | "cordon" | "delete";
    item: K8sCompactItem;
  } | null>(null);
  const [scaleTargetItem, setScaleTargetItem] = useState<K8sCompactItem | null>(
    null,
  );
  const [scaleReplicas, setScaleReplicas] = useState(1);
  const [dragColId, setDragColId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const statusTriggerRef = useRef<HTMLButtonElement | null>(null);
  const colsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const exportTriggerRef = useRef<HTMLButtonElement | null>(null);
  const contextMenuPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number }>(
    { x: 0, y: 0 },
  );
  const contextVirtualAnchorRef = useRef<HTMLElement | null>({
    getBoundingClientRect: () => ({
      width: 0,
      height: 0,
      top: contextMenuPosRef.current.y,
      left: contextMenuPosRef.current.x,
      bottom: contextMenuPosRef.current.y,
      right: contextMenuPosRef.current.x,
      x: contextMenuPosRef.current.x,
      y: contextMenuPosRef.current.y,
      toJSON: () => ({}),
    }),
    contains: () => false,
  } as unknown as HTMLElement);
  const [viewportWidth, setViewportWidth] = useState(0);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const syncWidth = () => {
      const next = el.clientWidth;
      setViewportWidth((prev) => (prev === next ? prev : next));
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const prefs = readTablePrefs(gvr);
    setColumnVisibility(prefs.visibility ?? {});
    setColumnOrder(prefs.order ?? []);
    setColumnSizing(prefs.sizing ?? {});
    setRowSelection({});
    setActiveRowUid(null);
    setStatusFilter("all");
  }, [gvr]);

  useEffect(() => {
    writeTablePrefs(gvr, {
      visibility: columnVisibility,
      order: columnOrder,
      sizing: columnSizing,
    });
  }, [gvr, columnVisibility, columnOrder, columnSizing]);

  const filteredData = useMemo(() => {
    const q = searchQuery.trim();
    const normQ = q ? normalizeFuzzy(q) : "";
    const lowerQ = q.toLowerCase();
    return data.filter((item) => {
      if (statusFilter !== "all" && getRowStatusBucket(item) !== statusFilter) {
        return false;
      }
      if (!q) return true;
      if (
        item.name.toLowerCase().includes(lowerQ) ||
        normalizeFuzzy(item.name).includes(normQ) ||
        (item.namespace ?? "").toLowerCase().includes(lowerQ) ||
        item.status.toLowerCase().includes(lowerQ)
      ) {
        return true;
      }
      for (const [k, v] of Object.entries(item.labels)) {
        if (`${k}=${v}`.toLowerCase().includes(lowerQ)) return true;
      }
      return false;
    });
  }, [data, searchQuery, statusFilter]);

  const handleDiagnoseItem = useCallback(
    (item: K8sCompactItem) => {
      void sendToCoworkDiagnosis({
        clusterId,
        clusterName: cluster?.alias || cluster?.name,
        gvr: item.gvr,
        kind: item.kind,
        name: item.name,
        namespace: item.namespace,
        warningSummary:
          item.warnings.length > 0 ? item.warnings.join("\n") : undefined,
      });
    },
    [clusterId, cluster, sendToCoworkDiagnosis],
  );

  const handleOpenLogs = useCallback(
    (item: K8sCompactItem) => {
      openDockTab({
        type: "pod-logs",
        clusterId,
        title: `Logs: ${item.name}`,
        namespace: item.namespace ?? "default",
        pod: item.name,
        containers: getPodContainers(item),
      });
    },
    [clusterId, openDockTab],
  );

  const handleOpenShell = useCallback(
    (item: K8sCompactItem) => {
      const g = item.gvr.toLowerCase();
      if (g === "v1/nodes" || item.kind.toLowerCase() === "node") {
        openDockTab({
          type: "node-shell",
          clusterId,
          title: `Node Shell: ${item.name}`,
          nodeName: item.name,
        });
        return;
      }
      const containers = getPodContainers(item);
      openDockTab({
        type: "pod-exec",
        clusterId,
        title: `Exec: ${item.name}`,
        namespace: item.namespace ?? "default",
        pod: item.name,
        container: containers[0],
      });
    },
    [clusterId, openDockTab],
  );

  const handleCopyName = useCallback(
    (item: K8sCompactItem) => {
      void navigator.clipboard?.writeText(item.name);
      navisToast.micro("已复制名称", {
        id: `k8s:copy:name:${item.uid}`,
        description: item.name,
      });
    },
    [],
  );

  const handleCopyKubectl = useCallback((item: K8sCompactItem) => {
    const cmd = buildKubectlCommand(item);
    void navigator.clipboard?.writeText(cmd);
    navisToast.micro("已复制 kubectl 命令", {
      id: `k8s:copy:kubectl:${item.uid}`,
      description: cmd,
    });
  }, []);

  const handleQuickRestartPrompt = useCallback((item: K8sCompactItem) => {
    setRowConfirmAction({ type: "restart", item });
  }, []);

  const activeNodeMetrics =
    gvrLowerForMetrics === "v1/nodes" &&
    clusterMetrics?.nodes &&
    clusterMetrics.nodes.source !== "none"
      ? clusterMetrics.nodes.items
      : undefined;
  const activePodMetrics =
    gvrLowerForMetrics === "v1/pods" &&
    clusterMetrics?.pods &&
    clusterMetrics.pods.source !== "none"
      ? clusterMetrics.pods.items
      : undefined;

  const columns = useMemo(
    () =>
      buildColumnsForGvr(gvr, clusterId, printerColumns, handleDiagnoseItem, {
        capabilities,
        onQuickLogs: handleOpenLogs,
        onQuickShell: handleOpenShell,
        onQuickRestart: handleQuickRestartPrompt,
        onQuickCopyName: handleCopyName,
        nodeMetrics: activeNodeMetrics,
        podMetrics: activePodMetrics,
      }),
    [
      gvr,
      clusterId,
      printerColumns,
      handleDiagnoseItem,
      capabilities,
      handleOpenLogs,
      handleOpenShell,
      handleQuickRestartPrompt,
      handleCopyName,
      activeNodeMetrics,
      activePodMetrics,
    ],
  );

  const table = useLegacyTable({
    data: filteredData,
    columns,
    getRowId: (row) => row.uid,
    columnResizeMode: "onChange",
    enableRowSelection: true,
    state: {
      sorting,
      columnVisibility,
      columnOrder,
      columnSizing,
      rowSelection,
    },
    onSortingChange: setSorting,
    onColumnVisibilityChange: setColumnVisibility,
    onColumnOrderChange: setColumnOrder,
    onColumnSizingChange: setColumnSizing,
    onRowSelectionChange: setRowSelection,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const rows = table.getRowModel().rows;
  const visibleLeafCols = table.getVisibleLeafColumns();

  const activeRowIndex = useMemo(() => {
    if (!activeRowUid) return -1;
    return rows.findIndex((r) => r.original.uid === activeRowUid);
  }, [rows, activeRowUid]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 30,
    overscan: 5,
  });

  const workspaceActive = useAppStore((s) => s.activeView === "k8s");
  useLayoutEffect(() => {
    const viewport = scrollRef.current;
    // Capture before the virtualizer's delayed scroll-end callback can read
    // the detached element's zero offset.
    const offset = rowVirtualizer.scrollOffset ?? 0;
    if (!workspaceActive || !viewport || offset <= 0) return;
    // Reattaching a hidden panel can reset scrollTop without a scroll event.
    // Restore the viewport to the range the virtualizer is still rendering.
    const restoreViewport = () => {
      if (viewport.scrollTop !== 0) return;
      viewport.scrollTop = offset;
      if (viewport.scrollTop > 0 && rowVirtualizer.scrollOffset !== viewport.scrollTop) {
        viewport.dispatchEvent(new Event("scroll"));
      }
    };
    restoreViewport();
    // Dockview may finish moving the panel after React's layout effects.
    const frame = requestAnimationFrame(() => {
      viewport.removeEventListener("scroll", cancelRestore);
      restoreViewport();
    });
    const cancelRestore = () => cancelAnimationFrame(frame);
    viewport.addEventListener("scroll", cancelRestore, { once: true });
    return () => {
      cancelRestore();
      viewport.removeEventListener("scroll", cancelRestore);
    };
  }, [workspaceActive, rowVirtualizer]);

  const selectedRows = useMemo(
    () => filteredData.filter((item) => rowSelection[item.uid] === true),
    [rowSelection, filteredData],
  );

  const gvrLower = gvr.toLowerCase();
  const canBulkDelete = isRbacVerbAllowed(capabilities, gvr, "delete");
  const canBulkRestart =
    WORKLOAD_RESTART_GVRS.has(gvrLower) &&
    (isRbacVerbAllowed(capabilities, gvr, "patch") ||
      isRbacVerbAllowed(capabilities, gvr, "update"));
  const canBulkCordon =
    gvrLower === "v1/nodes" &&
    (isRbacVerbAllowed(capabilities, gvr, "patch") ||
      isRbacVerbAllowed(capabilities, gvr, "update"));
  const canCreateYaml = isRbacVerbAllowed(capabilities, gvr, "create");

  const handleRefresh = () => {
    setRefreshSeq((n) => n + 1);
  };

  const handleOpenCreateYaml = () => {
    const kindGuess =
      gvr.split("/").pop()?.replace(/s$/i, "") || "Resource";
    openDockTab({
      type: "yaml-editor",
      clusterId,
      title: `Create ${title || kindGuess}`,
      gvr,
      namespace: isNamespaced ? selectedNamespaces[0] : undefined,
      isNewResource: true,
    });
  };

  const handleAutoFitColumn = (columnId: string, headerLabel: string) => {
    const headerW = Math.max(80, headerLabel.length * 9 + 36);
    const visibleItems = rowVirtualizer
      .getVirtualItems()
      .map((vi) => rows[vi.index])
      .filter(Boolean);

    let maxContentLen = headerLabel.length;
    for (const r of visibleItems) {
      const val = r.getValue(columnId);
      const str = val === undefined || val === null ? "" : String(val);
      if (str.length > maxContentLen) maxContentLen = str.length;
    }
    const contentW = Math.min(480, Math.max(90, maxContentLen * 7.8 + 28));
    const currentW = columnSizing[columnId] ?? headerW;
    const nextW = Math.abs(currentW - contentW) < 8 ? headerW : contentW;

    setColumnSizing((prev) => ({
      ...prev,
      [columnId]: Math.round(nextW),
    }));
  };

  const handleColumnDrop = (targetColId: string) => {
    if (!dragColId || dragColId === targetColId) {
      setDragColId(null);
      return;
    }
    if (
      dragColId === "__select__" ||
      dragColId === "__actions__" ||
      targetColId === "__select__" ||
      targetColId === "__actions__"
    ) {
      setDragColId(null);
      return;
    }
    const currentOrder =
      columnOrder.length > 0
        ? columnOrder
        : table.getAllLeafColumns().map((c) => c.id);
    const fromIdx = currentOrder.indexOf(dragColId);
    const toIdx = currentOrder.indexOf(targetColId);
    if (fromIdx === -1 || toIdx === -1) {
      setDragColId(null);
      return;
    }
    const next = [...currentOrder];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setColumnOrder(next);
    setDragColId(null);
  };

  const handleExportCsv = () => {
    if (rows.length === 0) {
      navisToast.warning("暂无可导出数据", {
        id: `k8s:export:empty:${gvr}`,
        description: `当前列表没有可导出的资源行（${title || gvr}）`,
      });
      return;
    }
    const exportCols = visibleLeafCols.filter(
      (c) => c.id !== "__select__" && c.id !== "__actions__",
    );
    const headers = exportCols.map((c) =>
      typeof c.columnDef.header === "string" ? c.columnDef.header : c.id,
    );
    const csvRows = rows.map((r) =>
      exportCols.map((c) => {
        const v = r.getValue(c.id);
        return v === undefined || v === null ? "" : String(v);
      }),
    );
    const filename = `${gvr.replace(/\//g, "-")}.csv`;
    exportRowsAsCsv(filename, headers, csvRows);
    navisToast.success("已导出 CSV", {
      id: `k8s:export:csv:${gvr}`,
      description: `共导出 ${rows.length} 条记录 · ${filename}`,
    });
  };

  const handleExportJson = () => {
    if (rows.length === 0) {
      navisToast.warning("暂无可导出数据", {
        id: `k8s:export:empty:${gvr}`,
        description: `当前列表没有可导出的资源行（${title || gvr}）`,
      });
      return;
    }
    const filename = `${gvr.replace(/\//g, "-")}.json`;
    exportRowsAsJson(
      filename,
      rows.map((r) => r.original),
    );
    navisToast.success("已导出 JSON", {
      id: `k8s:export:json:${gvr}`,
      description: `共导出 ${rows.length} 条记录 · ${filename}`,
    });
  };

  const exportItems: DropdownMenuItem[] = [
    {
      id: "export-csv",
      label: "导出 CSV",
      icon: <FileSpreadsheet className="size-3.5" />,
      onSelect: handleExportCsv,
    },
    {
      id: "export-json",
      label: "导出 JSON",
      icon: <FileJson className="size-3.5" />,
      onSelect: handleExportJson,
    },
  ];

  const handleExportSelectedJson = () => {
    if (selectedRows.length === 0) return;
    const filename = `${gvr.replace(/\//g, "-")}-selected.json`;
    exportRowsAsJson(filename, selectedRows);
    navisToast.success("已导出选中资源", {
      id: `k8s:export:selected:${gvr}`,
      description: `共导出 ${selectedRows.length} 条记录 · ${filename}`,
    });
  };

  const handleBulkActionConfirm = async () => {
    const action = bulkActionConfirm;
    const targets = [...selectedRows];
    if (!action || targets.length === 0) return { ok: true };

    const actionVerbLabel =
      action === "delete"
        ? "删除"
        : action === "restart"
          ? "重启"
          : "Cordon";
    const clusterMeta = cluster?.alias || cluster?.name || clusterId;
    const toastId = `k8s:bulk:${action}:${clusterId}:${gvr}`;
    navisToast.loading(`正在批量${actionVerbLabel} ${targets.length} 项资源…`, {
      id: toastId,
      description: `${clusterMeta} · ${title || gvr}`,
    });

    const succeededUids: string[] = [];
    const failedItems: Array<{ item: K8sCompactItem; error: string }> = [];

    for (const item of targets) {
      const res = await executeResourceAction(
        {
          clusterId,
          action,
          gvr: item.gvr,
          name: item.name,
          namespace: item.namespace,
        },
        { silentToast: true, uid: item.uid, kind: item.kind },
      );
      if (res.ok) {
        succeededUids.push(item.uid);
        if (action !== "delete") {
          markResourceMutated(
            item.uid,
            makeResourceMutationKey(
              clusterId,
              item.gvr,
              item.namespace,
              item.name,
            ),
          );
        }
      } else {
        failedItems.push({
          item,
          error:
            res.message ||
            res.parsedError?.message ||
            `${actionVerbLabel}失败`,
        });
      }
    }

    if (failedItems.length === 0) {
      setRowSelection({});
      navisToast.success(`已${actionVerbLabel} ${succeededUids.length} 项资源`, {
        id: toastId,
        description: `${clusterMeta} · ${title || gvr}`,
      });
      return { ok: true };
    }

    // Keep only failed UIDs selected so the user can inspect or retry
    const nextSelection: RowSelectionState = {};
    for (const f of failedItems) {
      nextSelection[f.item.uid] = true;
    }
    setRowSelection(nextSelection);

    const summary =
      succeededUids.length > 0
        ? `部分${actionVerbLabel}失败：成功 ${succeededUids.length} 项，失败 ${failedItems.length} 项`
        : `批量${actionVerbLabel}失败：${failedItems.length} 项全部失败`;
    const firstErr = failedItems[0]?.error;
    const detailDesc = firstErr
      ? `${firstErr} · ${clusterMeta} · ${title || gvr}`
      : `${clusterMeta} · ${title || gvr}`;

    if (succeededUids.length > 0) {
      navisToast.warning(summary, {
        id: toastId,
        description: detailDesc,
      });
    } else {
      navisToast.error(summary, {
        id: toastId,
        description: detailDesc,
      });
    }

    return {
      ok: false,
      error: firstErr ? `${summary}（${firstErr}）` : summary,
    };
  };

  const handleRowConfirmAction = async () => {
    if (!rowConfirmAction) return { ok: true };
    const { type, item } = rowConfirmAction;
    const resolvedAction =
      type === "cordon"
        ? isNodeUnschedulable(item)
          ? "uncordon"
          : "cordon"
        : type;
    const res = await executeResourceAction(
      {
        clusterId,
        action: resolvedAction,
        gvr: item.gvr,
        name: item.name,
        namespace: item.namespace,
      },
      { uid: item.uid, kind: item.kind },
    );
    if (!res.ok) {
      return {
        ok: false,
        error: res.message || res.parsedError?.message || "操作失败",
      };
    }
    if (type !== "delete") {
      markResourceMutated(
        item.uid,
        makeResourceMutationKey(clusterId, item.gvr, item.namespace, item.name),
      );
    }
    return { ok: true };
  };

  const handleRowScaleSubmit = async () => {
    if (!scaleTargetItem) return { ok: true };
    const res = await executeResourceAction(
      {
        clusterId,
        action: "scale",
        gvr: scaleTargetItem.gvr,
        name: scaleTargetItem.name,
        namespace: scaleTargetItem.namespace,
        replicas: scaleReplicas,
      },
      { uid: scaleTargetItem.uid, kind: scaleTargetItem.kind },
    );
    if (!res.ok) {
      return {
        ok: false,
        error: res.message || res.parsedError?.message || "扩缩容失败",
      };
    }
    markResourceMutated(
      scaleTargetItem.uid,
      makeResourceMutationKey(
        clusterId,
        scaleTargetItem.gvr,
        scaleTargetItem.namespace,
        scaleTargetItem.name,
      ),
    );
    return { ok: true };
  };

  const handleTableKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      searchInputRef.current?.focus();
      return;
    }
    if (
      document.activeElement?.tagName === "INPUT" ||
      document.activeElement?.tagName === "TEXTAREA"
    ) {
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (rows.length === 0) return;
      const nextIdx =
        activeRowIndex < 0 ? 0 : Math.min(rows.length - 1, activeRowIndex + 1);
      setActiveRowUid(rows[nextIdx]?.original.uid ?? null);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (rows.length === 0) return;
      const nextIdx =
        activeRowIndex < 0 ? rows.length - 1 : Math.max(0, activeRowIndex - 1);
      setActiveRowUid(rows[nextIdx]?.original.uid ?? null);
    } else if (e.key === "Enter" && activeRowIndex >= 0) {
      const target = rows[activeRowIndex];
      if (target) {
        e.preventDefault();
        if (onRowClick) {
          onRowClick(target.original);
        } else {
          void openResourceDetail(tabId, {
            clusterId,
            gvr: target.original.gvr,
            name: target.original.name,
            namespace: target.original.namespace,
            kind: target.original.kind,
            uid: target.original.uid,
          });
        }
      }
    }
  };

  const baseTotalWidth = table.getTotalSize();
  const resolvedColWidths = useMemo(() => {
    const map = new Map<string, number>();
    for (const col of visibleLeafCols) {
      map.set(col.id, col.getSize());
    }
    if (viewportWidth <= baseTotalWidth) {
      return map;
    }

    const FLEX_WEIGHTS: Record<string, number> = {
      name: 3.5,
      message: 2,
      images: 1.4,
      hosts: 1.2,
      namespace: 1,
      node: 1,
      storageClass: 1,
      selector: 1,
      reason: 1,
      podIp: 0.8,
      clusterIp: 0.8,
    };

    const flexCols: Array<{ id: string; weight: number }> = [];
    for (const col of visibleLeafCols) {
      if (col.id === "__select__" || col.id === "__actions__") continue;
      const isUserSized = columnSizing[col.id] !== undefined;
      if (isUserSized) continue;
      const w = FLEX_WEIGHTS[col.id] ?? (col.id.startsWith("crd:") ? 1 : 0);
      if (w > 0) flexCols.push({ id: col.id, weight: w });
    }
    if (flexCols.length === 0) {
      const fallback = visibleLeafCols.find(
        (c) =>
          c.id !== "__select__" &&
          c.id !== "__actions__" &&
          columnSizing[c.id] === undefined,
      );
      if (fallback) flexCols.push({ id: fallback.id, weight: 1 });
    }

    const totalWeight = flexCols.reduce((sum, item) => sum + item.weight, 0);
    if (totalWeight <= 0) return map;

    const extra = Math.floor(viewportWidth - baseTotalWidth);
    let distributed = 0;
    flexCols.forEach((item, idx) => {
      const share =
        idx === flexCols.length - 1
          ? extra - distributed
          : Math.floor((extra * item.weight) / totalWeight);
      distributed += share;
      map.set(item.id, (map.get(item.id) ?? 0) + Math.max(0, share));
    });
    return map;
  }, [visibleLeafCols, viewportWidth, baseTotalWidth, columnSizing]);
  const CategoryIcon = getIconForGvr(gvr);
  const clusterName = cluster?.alias || cluster?.name || clusterId;
  const prodCluster = isProdCluster(cluster);
  const rowDeleteConfirmPhrase = useMemo(() => {
    if (!rowConfirmAction || rowConfirmAction.type !== "delete") {
      return undefined;
    }
    const kindLower = rowConfirmAction.item.kind.toLowerCase();
    const requiresPhrase =
      prodCluster ||
      kindLower === "namespace" ||
      kindLower === "statefulset" ||
      kindLower === "persistentvolumeclaim" ||
      kindLower === "node";
    return requiresPhrase ? rowConfirmAction.item.name : undefined;
  }, [rowConfirmAction, prodCluster]);
  const bulkConfirmPhrase = prodCluster
    ? clusterName
    : selectedRows.length > 5
      ? "DELETE"
      : undefined;

  const hasActiveFilters =
    Boolean(searchQuery.trim()) ||
    statusFilter !== "all" ||
    (isNamespaced && selectedNamespaces.length > 0);

  const statusFilterLabels: Record<StatusFilterValue, string> = {
    all: "全部",
    healthy: "正常",
    warning: "警告",
    error: "异常",
  };

  const statusFilterItems: DropdownMenuItem[] = (
    ["all", "healthy", "warning", "error"] as StatusFilterValue[]
  ).map((val) => ({
    id: `status-${val}`,
    label: statusFilterLabels[val],
    checked: statusFilter === val,
    onSelect: () => setStatusFilter(val),
  }));

  const watchBadge = useMemo(() => {
    const backpressureCount = watchStatus?.backpressureCount ?? 0;
    const watchState = watchStatus?.state;

    if (watchState === "degraded") {
      return {
        tone: "danger" as const,
        label: "Watch 降级",
        elevated: true,
        pulse: false,
      };
    }
    if (wsConnectionState === "disconnected") {
      return {
        tone: "danger" as const,
        label: "离线",
        elevated: true,
        pulse: false,
      };
    }
    if (wsConnectionState === "reconnecting" || watchState === "reconnecting") {
      return {
        tone: "warning" as const,
        label: "重连中",
        elevated: true,
        pulse: true,
      };
    }
    if (wsConnectionState === "connecting") {
      return {
        tone: "warning" as const,
        label: "连接中",
        elevated: true,
        pulse: true,
      };
    }
    if (backpressureCount > 0) {
      return {
        tone: "warning" as const,
        label: `背压 ${backpressureCount}`,
        elevated: true,
        pulse: false,
      };
    }
    if (watchState === "stale") {
      return {
        tone: "warning" as const,
        label: "Watch 过期",
        elevated: true,
        pulse: false,
      };
    }
    return {
      tone: "live" as const,
      label: "Live",
      elevated: false,
      pulse: false,
    };
  }, [wsConnectionState, watchStatus]);

  const contextMenuItems = useMemo<DropdownMenuItem[]>(() => {
    if (!contextMenuItem) return [];
    const item = contextMenuItem;
    const itemGvr = item.gvr.toLowerCase();
    const itemKind = item.kind.toLowerCase();
    const isPod = itemKind === "pod" || itemGvr === "v1/pods";
    const isNode = itemKind === "node" || itemGvr === "v1/nodes";
    const isScalable =
      itemKind === "deployment" ||
      itemKind === "statefulset" ||
      itemKind === "replicaset" ||
      itemGvr === "apps/v1/deployments" ||
      itemGvr === "apps/v1/statefulsets" ||
      itemGvr === "apps/v1/replicasets";
    const isRestartable =
      itemKind === "deployment" ||
      itemKind === "statefulset" ||
      itemKind === "daemonset" ||
      WORKLOAD_RESTART_GVRS.has(itemGvr);

    const canLogs = isPod && isRbacVerbAllowed(capabilities, "v1/pods/log", "get");
    const canExec = isPod && isRbacVerbAllowed(capabilities, "v1/pods/exec", "create");
    const canPatchOrUpdate =
      isRbacVerbAllowed(capabilities, item.gvr, "patch") ||
      isRbacVerbAllowed(capabilities, item.gvr, "update");
    const canScale =
      isScalable &&
      (isRbacVerbAllowed(capabilities, `${item.gvr}/scale`, "patch") ||
        isRbacVerbAllowed(capabilities, `${item.gvr}/scale`, "update"));
    const canDelete = isRbacVerbAllowed(capabilities, item.gvr, "delete");
    const cordoned = isNode && isNodeUnschedulable(item);

    const items: DropdownMenuItem[] = [
      {
        id: "ctx-detail",
        label: "查看详情",
        icon: <Eye className="size-3.5" />,
        onSelect: () => {
          if (onRowClick) {
            onRowClick(item);
          } else {
            void openResourceDetail(tabId, {
              clusterId,
              gvr: item.gvr,
              name: item.name,
              namespace: item.namespace,
              kind: item.kind,
              uid: item.uid,
            });
          }
        },
      },
    ];

    if (isPod) {
      items.push(
        {
          id: "ctx-logs",
          label: "Logs",
          icon: <ScrollText className="size-3.5" />,
          disabled: !canLogs,
          disabledReason: "缺少 pods/log get 权限",
          separator: true,
          onSelect: () => handleOpenLogs(item),
        },
        {
          id: "ctx-shell",
          label: "Shell",
          icon: <Terminal className="size-3.5" />,
          disabled: !canExec,
          disabledReason: "缺少 pods/exec create 权限",
          onSelect: () => handleOpenShell(item),
        },
      );
    }

    if (isScalable || isRestartable) {
      if (isScalable) {
        items.push({
          id: "ctx-scale",
          label: "Scale",
          icon: <Scaling className="size-3.5" />,
          disabled: !canScale,
          disabledReason: "缺少 scale patch/update 权限",
          separator: true,
          onSelect: () => {
            setScaleReplicas(getCurrentReplicas(item));
            setScaleTargetItem(item);
          },
        });
      }
      if (isRestartable) {
        items.push({
          id: "ctx-restart",
          label: "Restart",
          icon: <RotateCw className="size-3.5" />,
          disabled: !canPatchOrUpdate,
          disabledReason: "缺少 patch/update 权限",
          separator: !isScalable,
          onSelect: () => setRowConfirmAction({ type: "restart", item }),
        });
      }
    }

    if (isNode) {
      items.push({
        id: "ctx-cordon",
        label: cordoned ? "Uncordon" : "Cordon",
        icon: cordoned ? (
          <PlayCircle className="size-3.5" />
        ) : (
          <ShieldAlert className="size-3.5" />
        ),
        disabled: !canPatchOrUpdate,
        disabledReason: "缺少 nodes patch/update 权限",
        separator: true,
        onSelect: () => setRowConfirmAction({ type: "cordon", item }),
      });
    }

    items.push(
      {
        id: "ctx-yaml",
        label: "Edit YAML",
        icon: <FileCode2 className="size-3.5" />,
        separator: true,
        onSelect: () =>
          openDockTab({
            type: "yaml-editor",
            clusterId,
            title: `YAML: ${item.kind}/${item.name}`,
            gvr: item.gvr,
            namespace: item.namespace,
            resourceName: item.name,
          }),
      },
      {
        id: "ctx-copy-name",
        label: "复制名称",
        icon: <Copy className="size-3.5" />,
        onSelect: () => handleCopyName(item),
      },
      {
        id: "ctx-copy-kubectl",
        label: "复制 kubectl 命令",
        icon: <Terminal className="size-3.5" />,
        onSelect: () => handleCopyKubectl(item),
      },
      {
        id: "ctx-ai",
        label: "AI 诊断",
        icon: <Sparkles className="size-3.5" />,
        separator: true,
        onSelect: () => handleDiagnoseItem(item),
      },
      {
        id: "ctx-delete",
        label: "删除",
        icon: <Trash2 className="size-3.5" />,
        danger: true,
        disabled: !canDelete,
        disabledReason: "缺少 delete RBAC 权限",
        separator: true,
        onSelect: () => setRowConfirmAction({ type: "delete", item }),
      },
    );

    return items;
  }, [
    contextMenuItem,
    capabilities,
    onRowClick,
    openResourceDetail,
    tabId,
    clusterId,
    handleOpenLogs,
    handleOpenShell,
    openDockTab,
    handleCopyName,
    handleCopyKubectl,
    handleDiagnoseItem,
  ]);

  return (
    <div
      data-testid="k8s-resource-table"
      data-density="compact"
      data-keyboard-shortcut-scope="k8s-table"
      tabIndex={0}
      onKeyDown={handleTableKeyDown}
      className={cn(
        "flex h-full flex-col overflow-hidden outline-none",
        className,
      )}
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Single-Row Non-Wrapping Toolbar */}
      <div
        data-testid="k8s-table-toolbar"
        className="flex h-10 shrink-0 flex-nowrap items-center justify-between gap-1.5 border-b px-3"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        {/* Left group */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            className="flex size-6 shrink-0 items-center justify-center rounded-md"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: getGvrCategoryAccentVar(gvr),
            }}
          >
            <CategoryIcon className="size-3.5" />
          </span>

          <h2
            className="shrink-0 truncate text-[13px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            {title || gvr}
          </h2>

          <span
            className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-secondary)",
            }}
          >
            {rows.length}
            {data.length !== rows.length ? ` / ${data.length}` : ""}
          </span>

          {/* Adaptive search box */}
          <div
            className="flex h-7 min-w-[140px] max-w-[300px] flex-1 items-center gap-1.5 rounded-lg border px-2"
            style={{
              backgroundColor: "var(--bg-code)",
              borderColor: "var(--border-default)",
            }}
          >
            <Search
              className="size-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="过滤名称 / 标签 (Ctrl+F)"
              className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--text-muted)]"
              style={{ color: "var(--text-primary)" }}
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="清空过滤"
                className="cds-ghost-btn rounded p-0.5"
              >
                <X className="size-3" />
              </button>
            )}
          </div>

          {isNamespaced && (
            <NamespaceFilter
              clusterId={clusterId}
              className={
                selectedNamespaces.length > 0
                  ? "k8s-ns-filter-active"
                  : undefined
              }
            />
          )}

          {/* Quick Status Filter */}
          <Button
            ref={statusTriggerRef}
            size="xs"
            variant="secondary"
            data-testid="k8s-table-status-filter-btn"
            aria-expanded={statusMenuOpen}
            onClick={() => setStatusMenuOpen((v) => !v)}
            leftIcon={<Filter className="size-3" />}
            rightIcon={
              <ChevronDown
                className={cn(
                  "size-3 transition-transform duration-150",
                  statusMenuOpen && "rotate-180",
                )}
              />
            }
          >
            {statusFilter === "all"
              ? "状态"
              : `状态: ${statusFilterLabels[statusFilter]}`}
          </Button>
          <DropdownMenu
            open={statusMenuOpen}
            onOpenChange={setStatusMenuOpen}
            anchorRef={statusTriggerRef}
            items={statusFilterItems}
            ariaLabel="按状态过滤"
          />

          {/* Watch Status Pill */}
          <Tooltip
            content={
              <div className="space-y-0.5 font-mono text-[11px]">
                <div>WS: {wsConnectionState}</div>
                <div>
                  State:{" "}
                  {watchStatus?.state ??
                    (wsConnectionState === "connected"
                      ? "live"
                      : wsConnectionState)}
                </div>
                {watchStatus?.attempt !== undefined && (
                  <div>Attempt: {watchStatus.attempt}</div>
                )}
                {(watchStatus?.backpressureCount ?? 0) > 0 && (
                  <div>Backpressure: {watchStatus?.backpressureCount}</div>
                )}
                {watchStatus?.resourceVersion && (
                  <div>RV: {watchStatus.resourceVersion}</div>
                )}
              </div>
            }
          >
            <span
              data-testid="k8s-table-watch-badge"
              data-ws-state={wsConnectionState}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap",
                !watchBadge.elevated && "opacity-85",
              )}
              style={
                watchBadge.tone === "danger"
                  ? {
                      backgroundColor: "var(--sem-danger-soft)",
                      borderColor: "var(--sem-danger-border)",
                      color: "var(--sem-danger)",
                    }
                  : watchBadge.tone === "warning"
                    ? {
                        backgroundColor: "var(--sem-warning-soft)",
                        borderColor: "var(--sem-warning-border)",
                        color: "var(--sem-warning)",
                      }
                    : {
                        backgroundColor: "transparent",
                        borderColor: "var(--border-hairline)",
                        color: "var(--ink-tertiary)",
                      }
              }
            >
              {watchBadge.elevated ? (
                <AlertTriangle
                  className={cn(
                    "size-3 shrink-0",
                    watchBadge.pulse && "animate-pulse",
                  )}
                />
              ) : (
                <span
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: "var(--sem-success)" }}
                />
              )}
              <span>{watchBadge.label}</span>
            </span>
          </Tooltip>

          {/* Bulk selection bar */}
          {selectedRows.length > 0 && (
            <div
              className="flex shrink-0 items-center gap-1.5 rounded-lg border px-2 py-0.5 text-[11.5px] whitespace-nowrap"
              style={{
                backgroundColor: "var(--accent-soft)",
                borderColor:
                  "color-mix(in srgb, var(--accent) 28%, transparent)",
                color: "var(--text-primary)",
              }}
            >
              <span className="font-medium tabular-nums">
                已选 {selectedRows.length} 项
              </span>
              {canBulkRestart && (
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon={<RotateCw className="size-3" />}
                  onClick={() => setBulkActionConfirm("restart")}
                >
                  批量重启
                </Button>
              )}
              {canBulkCordon && (
                <Button
                  size="xs"
                  variant="secondary"
                  leftIcon={<ShieldAlert className="size-3" />}
                  onClick={() => setBulkActionConfirm("cordon")}
                >
                  批量 Cordon
                </Button>
              )}
              <Button
                size="xs"
                variant="secondary"
                leftIcon={<FileJson className="size-3" />}
                onClick={handleExportSelectedJson}
              >
                导出已选
              </Button>
              {canBulkDelete && (
                <Button
                  size="xs"
                  variant="danger"
                  leftIcon={<Trash2 className="size-3" />}
                  onClick={() => setBulkActionConfirm("delete")}
                >
                  批量删除
                </Button>
              )}
              <IconButton
                size="xs"
                variant="ghost"
                aria-label="取消选择"
                title="取消选择"
                onClick={() => setRowSelection({})}
                icon={<X className="size-3" />}
              />
            </div>
          )}
        </div>

        {/* Right group */}
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <Tooltip content="刷新列表">
            <IconButton
              size="sm"
              variant="ghost"
              aria-label="刷新列表"
              onClick={handleRefresh}
              icon={
                <RefreshCw
                  className={cn(
                    "size-3.5",
                    watchStatus?.loading && "animate-spin",
                  )}
                />
              }
            />
          </Tooltip>

          <Button
            size="xs"
            variant="secondary"
            disabled={!canCreateYaml}
            leftIcon={<Plus className="size-3" />}
            onClick={handleOpenCreateYaml}
            title={canCreateYaml ? "新建 YAML 资源" : "缺少 create RBAC 权限"}
          >
            YAML
          </Button>

          {/* Column visibility popover */}
          <Tooltip content="显示/隐藏列">
            <IconButton
              ref={colsTriggerRef}
              size="sm"
              variant="ghost"
              active={colsMenuOpen}
              aria-label="显示/隐藏列"
              onClick={() => setColsMenuOpen((v) => !v)}
              icon={<Columns3 className="size-3.5" />}
            />
          </Tooltip>

          <Popover
            open={colsMenuOpen}
            onOpenChange={setColsMenuOpen}
            anchorRef={colsTriggerRef}
            align="end"
            ariaLabel="可见列设置"
            className="w-52 p-2"
          >
            <div
              className="mb-1.5 px-1.5 text-[11px] font-semibold"
              style={{ color: "var(--text-muted)" }}
            >
              可见列（Name 已锁定）
            </div>
            <div className="max-h-64 space-y-1 overflow-y-auto">
              {table
                .getAllLeafColumns()
                .filter(
                  (c) => c.id !== "__select__" && c.id !== "__actions__",
                )
                .map((col) => {
                  const locked = col.id === "name" || !col.getCanHide();
                  const label =
                    typeof col.columnDef.header === "string"
                      ? col.columnDef.header
                      : col.id;
                  return (
                    <label
                      key={col.id}
                      className={cn(
                        "navis-row-hover flex items-center gap-2 rounded-lg px-2 py-1 text-[12px]",
                        locked ? "opacity-60" : "cursor-pointer",
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={col.getIsVisible()}
                        disabled={locked}
                        onChange={col.getToggleVisibilityHandler()}
                        className="accent-[var(--accent)]"
                      />
                      <span className="truncate">{label}</span>
                    </label>
                  );
                })}
            </div>
          </Popover>

          {/* Merged Export Dropdown */}
          <Button
            ref={exportTriggerRef}
            size="xs"
            variant="secondary"
            aria-expanded={exportMenuOpen}
            onClick={() => setExportMenuOpen((v) => !v)}
            leftIcon={<Download className="size-3" />}
            rightIcon={
              <ChevronDown
                className={cn(
                  "size-3 transition-transform duration-150",
                  exportMenuOpen && "rotate-180",
                )}
              />
            }
          >
            导出
          </Button>

          <DropdownMenu
            open={exportMenuOpen}
            onOpenChange={setExportMenuOpen}
            anchorRef={exportTriggerRef}
            align="end"
            items={exportItems}
            ariaLabel="导出资源列表"
          />
        </div>
      </div>

      {/* Virtualized Table */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
        <div
          style={{
            width: "100%",
            minWidth: `${Math.max(baseTotalWidth, 640)}px`,
          }}
        >
          {/* Sticky Header */}
          <div
            className="sticky top-0 z-10 border-b"
            style={{
              backgroundColor: "var(--bg-surface-1)",
              borderColor: "var(--border-subtle)",
            }}
          >
            {table.getHeaderGroups().map((headerGroup) => (
              <div key={headerGroup.id} className="flex h-8 items-center">
                {headerGroup.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  const canSort = header.column.getCanSort();
                  const canReorder =
                    header.column.id !== "__select__" &&
                    header.column.id !== "__actions__";
                  const headerLabel =
                    typeof header.column.columnDef.header === "string"
                      ? header.column.columnDef.header
                      : header.column.id;

                  const headerWidth =
                    resolvedColWidths.get(header.column.id) ?? header.getSize();
                  const headerContent = header.isPlaceholder
                    ? null
                    : flexRender(
                        header.column.columnDef.header,
                        header.getContext(),
                      );

                  return (
                    <div
                      key={header.id}
                      draggable={canReorder}
                      onDragStart={() => setDragColId(header.column.id)}
                      onDragOver={(e) => {
                        if (canReorder) e.preventDefault();
                      }}
                      onDrop={() => handleColumnDrop(header.column.id)}
                      style={{ width: `${headerWidth}px` }}
                      className={cn(
                        "relative flex h-full shrink-0 items-center px-3 text-[11px] font-semibold uppercase tracking-wider select-none",
                        header.column.id === "__actions__" && "justify-end pr-3",
                      )}
                    >
                      {canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 text-left"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <span className="truncate">{headerContent}</span>
                          {sorted === "asc" && (
                            <ArrowUp className="size-3 shrink-0" />
                          )}
                          {sorted === "desc" && (
                            <ArrowDown className="size-3 shrink-0" />
                          )}
                        </button>
                      ) : (
                        headerContent
                      )}

                      {header.column.getCanResize() && (
                        <div
                          onMouseDown={header.getResizeHandler()}
                          onTouchStart={header.getResizeHandler()}
                          onDoubleClick={() =>
                            handleAutoFitColumn(header.column.id, headerLabel)
                          }
                          title="拖拽调整宽度，双击自适应列宽"
                          className="absolute top-1.5 right-0 bottom-1.5 w-1.5 cursor-col-resize rounded hover:bg-[var(--accent)]"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>

          {/* Table Body / States */}
          {watchStatus?.error && rows.length === 0 ? (
            <ErrorState
              title="资源列表加载失败"
              message={watchStatus.error}
              onRetry={handleRefresh}
              onDiagnose={() =>
                void sendToCoworkDiagnosis({
                  clusterId,
                  clusterName,
                  gvr,
                  kind: title || gvr,
                  name: gvr,
                  warningSummary: watchStatus.error,
                })
              }
            />
          ) : watchStatus?.loading && rows.length === 0 ? (
            <TableSkeleton
              rows={6}
              columns={Math.max(4, visibleLeafCols.length - 2)}
            />
          ) : rows.length === 0 ? (
            <EmptyState
              title={hasActiveFilters ? "暂无匹配资源" : "当前暂无资源"}
              description={
                hasActiveFilters
                  ? "当前搜索关键字或命名空间过滤条件未命中任何资源。"
                  : `${title || gvr} 列表为空。`
              }
              action={
                hasActiveFilters ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setSearchQuery("");
                      setStatusFilter("all");
                      if (isNamespaced && selectedNamespaces.length > 0) {
                        setSelectedNamespaces(clusterId, []);
                      }
                    }}
                  >
                    清除过滤条件
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div
              style={{
                height: `${rowVirtualizer.getTotalSize()}px`,
                position: "relative",
                width: "100%",
              }}
            >
              {rowVirtualizer.getVirtualItems().map((vRow) => {
                const row = rows[vRow.index];
                if (!row) return null;
                const isActive = row.original.uid === activeRowUid;
                const rowMutKey = makeResourceMutationKey(
                  clusterId,
                  row.original.gvr,
                  row.original.namespace,
                  row.original.name,
                );
                const isRecentlyMutated = Boolean(
                  lastMutatedResource &&
                    ((lastMutatedResource.uid &&
                      lastMutatedResource.uid === row.original.uid) ||
                      lastMutatedResource.key === rowMutKey),
                );
                return (
                  <div
                    key={row.id}
                    data-row-uid={row.original.uid}
                    data-active-row={isActive ? "true" : undefined}
                    onClick={() => {
                      setActiveRowUid(row.original.uid);
                      if (onRowClick) {
                        onRowClick(row.original);
                      } else {
                        void openResourceDetail(tabId, {
                          clusterId,
                          gvr: row.original.gvr,
                          name: row.original.name,
                          namespace: row.original.namespace,
                          kind: row.original.kind,
                          uid: row.original.uid,
                        });
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const nextPos = { x: e.clientX, y: e.clientY };
                      contextMenuPosRef.current = nextPos;
                      setContextMenuPos(nextPos);
                      setActiveRowUid(row.original.uid);
                      setContextMenuItem(row.original);
                      setContextMenuOpen(true);
                    }}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      height: `${vRow.size}px`,
                      transform: `translateY(${vRow.start}px)`,
                      borderColor: "var(--border-hairline)",
                      backgroundColor: isActive
                        ? "var(--bg-active)"
                        : row.getIsSelected()
                          ? "var(--accent-soft)"
                          : undefined,
                      boxShadow: isActive
                        ? "inset 2px 0 0 var(--accent)"
                        : undefined,
                    }}
                    className={cn(
                      "cds-msg-group navis-row-hover flex h-[30px] cursor-pointer items-center border-b text-[12px]",
                      isRecentlyMutated && "cds-anchor-washed",
                    )}
                  >
                    {row.getVisibleCells().map((cell) => {
                      const cellWidth =
                        resolvedColWidths.get(cell.column.id) ??
                        cell.column.getSize();
                      return (
                        <div
                          key={cell.id}
                          style={{ width: `${cellWidth}px` }}
                          className={cn(
                            "flex shrink-0 items-center overflow-hidden px-3",
                            cell.column.id === "__actions__" &&
                              "justify-end pr-3",
                          )}
                        >
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right-Click Context Menu */}
      <DropdownMenu
        open={contextMenuOpen}
        onOpenChange={setContextMenuOpen}
        anchorRef={contextVirtualAnchorRef}
        items={contextMenuItems}
        positionKey={`${contextMenuPos.x}:${contextMenuPos.y}`}
        closeOnScroll
        ariaLabel="资源快捷操作菜单"
      />

      {/* Row-level Scale FormDialog */}
      {scaleTargetItem && (
        <FormDialog
          open={Boolean(scaleTargetItem)}
          onClose={() => setScaleTargetItem(null)}
          onSubmit={handleRowScaleSubmit}
          title={`扩缩容 ${scaleTargetItem.name}`}
          subtitle={`${scaleTargetItem.kind} 当前副本数：${getCurrentReplicas(scaleTargetItem)}`}
          submitLabel="确认扩缩容"
        >
          <div className="flex items-center justify-center gap-3 py-2">
            <IconButton
              size="md"
              variant="secondary"
              aria-label="减少副本"
              onClick={() => setScaleReplicas((n) => Math.max(0, n - 1))}
              icon={<Minus className="size-4" />}
            />
            <input
              type="number"
              min={0}
              max={500}
              value={scaleReplicas}
              onChange={(e) =>
                setScaleReplicas(Math.max(0, Number.parseInt(e.target.value, 10) || 0))
              }
              aria-label="目标副本数"
              className="w-20 rounded-xl border px-3 py-1.5 text-center font-mono text-[15px] font-semibold outline-none"
              style={{
                backgroundColor: "var(--bg-code)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
            <IconButton
              size="md"
              variant="secondary"
              aria-label="增加副本"
              onClick={() => setScaleReplicas((n) => n + 1)}
              icon={<Plus className="size-4" />}
            />
          </div>
        </FormDialog>
      )}

      {/* Row-level Restart / Cordon / Delete Confirmation Dialog */}
      {rowConfirmAction && (
        <ConfirmDialog
          open={Boolean(rowConfirmAction)}
          onClose={() => setRowConfirmAction(null)}
          onConfirm={handleRowConfirmAction}
          tone={
            rowConfirmAction.type === "delete"
              ? "danger"
              : rowConfirmAction.type === "restart"
                ? "warning"
                : isNodeUnschedulable(rowConfirmAction.item)
                  ? "info"
                  : "warning"
          }
          title={
            rowConfirmAction.type === "delete"
              ? "确认删除资源"
              : rowConfirmAction.type === "restart"
                ? "确认滚动重启"
                : isNodeUnschedulable(rowConfirmAction.item)
                  ? "确认恢复调度 (Uncordon)"
                  : "确认停止调度 (Cordon)"
          }
          target={{
            cluster: clusterName,
            namespace: rowConfirmAction.item.namespace,
            kind: rowConfirmAction.item.kind,
            name: rowConfirmAction.item.name,
          }}
          impactNote={
            rowConfirmAction.type === "delete"
              ? "删除操作不可撤销，请确认影响范围。"
              : rowConfirmAction.type === "restart"
                ? "将触发 Pod 模板滚动重建，期间可能出现短暂波动。"
                : isNodeUnschedulable(rowConfirmAction.item)
                  ? "节点将重新标记为可调度。"
                  : "节点将标记为 SchedulingDisabled，不会调度新 Pod 到此节点。"
          }
          confirmPhrase={rowDeleteConfirmPhrase}
          confirmLabel={
            rowConfirmAction.type === "delete"
              ? "确认删除"
              : rowConfirmAction.type === "restart"
                ? "确认重启"
                : isNodeUnschedulable(rowConfirmAction.item)
                  ? "确认 Uncordon"
                  : "确认 Cordon"
          }
        />
      )}

      {/* Bulk Mutation Confirmation Dialog (Delete / Restart / Cordon) */}
      <ConfirmDialog
        open={bulkActionConfirm !== null}
        onClose={() => setBulkActionConfirm(null)}
        onConfirm={handleBulkActionConfirm}
        tone={bulkActionConfirm === "delete" ? "danger" : "warning"}
        title={
          bulkActionConfirm === "restart"
            ? `批量重启确认 (${selectedRows.length} 项)`
            : bulkActionConfirm === "cordon"
              ? `批量 Cordon 确认 (${selectedRows.length} 项)`
              : `批量删除确认 (${selectedRows.length} 项)`
        }
        description={
          bulkActionConfirm === "restart"
            ? "即将对以下选中工作负载触发滚动重启："
            : bulkActionConfirm === "cordon"
              ? "即将对以下选中节点标记为 SchedulingDisabled (Cordon)："
              : "即将从集群永久删除以下选中资源："
        }
        impactNote={
          bulkActionConfirm === "delete"
            ? prodCluster
              ? `当前处于生产集群 ${clusterName}，请输入集群名称以确认批量删除。`
              : "删除操作不可撤销，关联 Pod 与数据卷可能会随之受影响。"
            : bulkActionConfirm === "restart"
              ? "将更新 Pod 模板注解并触发滚动重建，期间可能出现短暂服务波动。"
              : "节点将停止接收新 Pod 调度，现有 Pod 不受影响。"
        }
        confirmPhrase={
          bulkActionConfirm === "delete" ? bulkConfirmPhrase : undefined
        }
        confirmLabel={
          bulkActionConfirm === "restart"
            ? `确认重启 (${selectedRows.length})`
            : bulkActionConfirm === "cordon"
              ? `确认 Cordon (${selectedRows.length})`
              : `确认删除 (${selectedRows.length})`
        }
      >
        <ul
          className="max-h-40 space-y-1 overflow-y-auto rounded-xl border p-3 font-mono text-[12px]"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {selectedRows.slice(0, 6).map((item) => (
            <li key={item.uid} className="truncate">
              • {item.namespace ? `${item.namespace}/` : ""}
              {item.name}
            </li>
          ))}
          {selectedRows.length > 6 && (
            <li style={{ color: "var(--text-muted)" }}>
              …以及其他 {selectedRows.length - 6} 个资源
            </li>
          )}
        </ul>
      </ConfirmDialog>
    </div>
  );
}
