import {
  Check,
  Code2,
  Copy,
  Eye,
  EyeOff,
  Hexagon,
  Info,
  KeyRound,
  Layers,
  Lock,
  Plug,
  Radio,
  Search,
  Square,
  Terminal as TerminalIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { cn } from "../../lib/utils";
import { NavisIcon } from "../ui/NavisIcon";
import { type WorkEntry } from "./hooks";
import { UnifiedDiffView } from "./UnifiedDiffView";

export type OpsMcpDomain = "workspace" | "k8s" | "ssh" | "external";
export type OpsMcpRisk = "readonly" | "mutating" | "destructive";

export interface OpsMcpToolMeta {
  name: string;
  domain: OpsMcpDomain;
  risk: OpsMcpRisk;
  label: string;
  liveLabel: string;
  primaryParamKeys: readonly string[];
  serverName?: string;
}

/**
 * Complete 1:1 UI registry for all 33 `ops-daemon /mcp` tools + internal
 * `k8s_read_secret_values` rule (34 entries total).
 */
export const OPS_MCP_UI_REGISTRY: Record<string, OpsMcpToolMeta> = {
  // Workspace (3 · readonly)
  navis_workspace_info: {
    name: "navis_workspace_info",
    domain: "workspace",
    risk: "readonly",
    label: "读取工作区信息",
    liveLabel: "正在读取工作区信息…",
    primaryParamKeys: ["sessionId", "scope"],
  },
  navis_list_outputs: {
    name: "navis_list_outputs",
    domain: "workspace",
    risk: "readonly",
    label: "列举工作区产出物",
    liveLabel: "正在列举工作区产出物…",
    primaryParamKeys: ["sessionId", "prefix"],
  },
  navis_read_context: {
    name: "navis_read_context",
    domain: "workspace",
    risk: "readonly",
    label: "读取工作区上下文",
    liveLabel: "正在读取工作区上下文…",
    primaryParamKeys: ["sessionId", "scope", "path"],
  },

  // K8s Read-Only (7)
  k8s_list_clusters: {
    name: "k8s_list_clusters",
    domain: "k8s",
    risk: "readonly",
    label: "列举 K8s 集群",
    liveLabel: "正在列举 K8s 集群…",
    primaryParamKeys: ["status", "env"],
  },
  k8s_list_resources: {
    name: "k8s_list_resources",
    domain: "k8s",
    risk: "readonly",
    label: "查询 K8s 资源列表",
    liveLabel: "正在查询 K8s 资源列表…",
    primaryParamKeys: ["clusterId", "namespace", "gvr", "labelSelector", "limit"],
  },
  k8s_get_resource: {
    name: "k8s_get_resource",
    domain: "k8s",
    risk: "readonly",
    label: "查看 K8s 资源详情",
    liveLabel: "正在查看 K8s 资源详情…",
    primaryParamKeys: ["clusterId", "namespace", "gvr", "name"],
  },
  k8s_get_pod_logs: {
    name: "k8s_get_pod_logs",
    domain: "k8s",
    risk: "readonly",
    label: "拉取 Pod 日志",
    liveLabel: "正在拉取 Pod 日志…",
    primaryParamKeys: ["clusterId", "namespace", "pod", "name", "container", "tailLines"],
  },
  k8s_get_events: {
    name: "k8s_get_events",
    domain: "k8s",
    risk: "readonly",
    label: "查询 K8s 事件",
    liveLabel: "正在查询 K8s 事件…",
    primaryParamKeys: ["clusterId", "namespace", "involvedObjectName", "limit"],
  },
  k8s_explain_crd: {
    name: "k8s_explain_crd",
    domain: "k8s",
    risk: "readonly",
    label: "解析 CRD 结构",
    liveLabel: "正在解析 CRD 结构…",
    primaryParamKeys: ["clusterId", "gvr", "name", "fieldPath"],
  },
  k8s_get_metrics: {
    name: "k8s_get_metrics",
    domain: "k8s",
    risk: "readonly",
    label: "查询集群监控指标",
    liveLabel: "正在查询集群监控指标…",
    primaryParamKeys: ["clusterId", "namespace", "kind", "name"],
  },

  // K8s Mutating (5 + 1 internal secret read rule)
  k8s_read_secret_values: {
    name: "k8s_read_secret_values",
    domain: "k8s",
    risk: "mutating",
    label: "读取 Secret 明文键值",
    liveLabel: "正在读取 Secret 明文键值…",
    primaryParamKeys: ["clusterId", "namespace", "name"],
  },
  k8s_apply_yaml_diff: {
    name: "k8s_apply_yaml_diff",
    domain: "k8s",
    risk: "mutating",
    label: "应用 YAML 变更 (SSA)",
    liveLabel: "正在应用 K8s YAML 变更…",
    primaryParamKeys: ["clusterId", "namespace", "name", "gvr"],
  },
  k8s_scale: {
    name: "k8s_scale",
    domain: "k8s",
    risk: "mutating",
    label: "扩缩容工作负载",
    liveLabel: "正在扩缩容 K8s 工作负载…",
    primaryParamKeys: ["clusterId", "namespace", "kind", "name", "replicas"],
  },
  k8s_rollout_restart: {
    name: "k8s_rollout_restart",
    domain: "k8s",
    risk: "mutating",
    label: "滚动重启工作负载",
    liveLabel: "正在滚动重启 K8s 工作负载…",
    primaryParamKeys: ["clusterId", "namespace", "kind", "name"],
  },
  k8s_cordon: {
    name: "k8s_cordon",
    domain: "k8s",
    risk: "mutating",
    label: "隔离 / 恢复节点调度",
    liveLabel: "正在变更 K8s 节点调度状态…",
    primaryParamKeys: ["clusterId", "nodeName", "name", "unschedulable"],
  },
  k8s_helm_upgrade: {
    name: "k8s_helm_upgrade",
    domain: "k8s",
    risk: "mutating",
    label: "Helm 升级发布",
    liveLabel: "正在执行 Helm 升级…",
    primaryParamKeys: ["clusterId", "namespace", "releaseName", "chart", "version"],
  },

  // K8s Destructive (4)
  k8s_delete_resource: {
    name: "k8s_delete_resource",
    domain: "k8s",
    risk: "destructive",
    label: "删除 K8s 资源",
    liveLabel: "正在删除 K8s 资源…",
    primaryParamKeys: ["clusterId", "namespace", "gvr", "name"],
  },
  k8s_drain_node: {
    name: "k8s_drain_node",
    domain: "k8s",
    risk: "destructive",
    label: "驱逐 K8s 节点",
    liveLabel: "正在驱逐 K8s 节点…",
    primaryParamKeys: ["clusterId", "nodeName", "name", "gracePeriodSeconds"],
  },
  k8s_exec_command: {
    name: "k8s_exec_command",
    domain: "k8s",
    risk: "destructive",
    label: "容器内执行命令",
    liveLabel: "正在容器内执行命令…",
    primaryParamKeys: ["clusterId", "namespace", "pod", "container", "command"],
  },
  k8s_helm_uninstall: {
    name: "k8s_helm_uninstall",
    domain: "k8s",
    risk: "destructive",
    label: "卸载 Helm Release",
    liveLabel: "正在卸载 Helm Release…",
    primaryParamKeys: ["clusterId", "namespace", "releaseName"],
  },

  // SSH Read-Only (7)
  ssh_list_hosts: {
    name: "ssh_list_hosts",
    domain: "ssh",
    risk: "readonly",
    label: "列举 SSH 主机",
    liveLabel: "正在列举 SSH 主机…",
    primaryParamKeys: ["group", "env", "status"],
  },
  ssh_get_host_metrics: {
    name: "ssh_get_host_metrics",
    domain: "ssh",
    risk: "readonly",
    label: "查看主机监控",
    liveLabel: "正在采集主机监控指标…",
    primaryParamKeys: ["hostId", "host"],
  },
  ssh_systemd_status: {
    name: "ssh_systemd_status",
    domain: "ssh",
    risk: "readonly",
    label: "查询 systemd 状态",
    liveLabel: "正在查询 systemd 服务状态…",
    primaryParamKeys: ["hostId", "unit", "service"],
  },
  ssh_journal_query: {
    name: "ssh_journal_query",
    domain: "ssh",
    risk: "readonly",
    label: "查询 Journal 日志",
    liveLabel: "正在查询 Journal 日志…",
    primaryParamKeys: ["hostId", "unit", "since", "lines"],
  },
  ssh_sftp_list: {
    name: "ssh_sftp_list",
    domain: "ssh",
    risk: "readonly",
    label: "浏览远程目录",
    liveLabel: "正在浏览远程目录…",
    primaryParamKeys: ["hostId", "path"],
  },
  ssh_sftp_read_text: {
    name: "ssh_sftp_read_text",
    domain: "ssh",
    risk: "readonly",
    label: "读取远程文件",
    liveLabel: "正在读取远程文件…",
    primaryParamKeys: ["hostId", "path", "maxBytes"],
  },
  ssh_exec_readonly: {
    name: "ssh_exec_readonly",
    domain: "ssh",
    risk: "readonly",
    label: "只读执行远程命令",
    liveLabel: "正在只读执行远程命令…",
    primaryParamKeys: ["hostId", "command", "cwd"],
  },

  // SSH Mutating (3)
  ssh_sftp_write_diff: {
    name: "ssh_sftp_write_diff",
    domain: "ssh",
    risk: "mutating",
    label: "写入远程文件 Diff",
    liveLabel: "正在写入远程文件变更…",
    primaryParamKeys: ["hostId", "path"],
  },
  ssh_systemd_reload_or_restart: {
    name: "ssh_systemd_reload_or_restart",
    domain: "ssh",
    risk: "mutating",
    label: "重载 / 重启远程服务",
    liveLabel: "正在变更远程服务状态…",
    primaryParamKeys: ["hostId", "unit", "action"],
  },
  ssh_sftp_chmod_chown: {
    name: "ssh_sftp_chmod_chown",
    domain: "ssh",
    risk: "mutating",
    label: "修改远程文件权限",
    liveLabel: "正在修改远程文件权限…",
    primaryParamKeys: ["hostId", "path", "mode", "owner", "recursive"],
  },

  // SSH Destructive (4)
  ssh_exec_command: {
    name: "ssh_exec_command",
    domain: "ssh",
    risk: "destructive",
    label: "远程执行命令",
    liveLabel: "正在远程执行命令…",
    primaryParamKeys: ["hostId", "command", "cwd"],
  },
  ssh_sudo_exec: {
    name: "ssh_sudo_exec",
    domain: "ssh",
    risk: "destructive",
    label: "Sudo 特权执行",
    liveLabel: "正在执行 Sudo 特权命令…",
    primaryParamKeys: ["hostId", "command", "cwd"],
  },
  ssh_sftp_delete: {
    name: "ssh_sftp_delete",
    domain: "ssh",
    risk: "destructive",
    label: "删除远程文件",
    liveLabel: "正在删除远程文件…",
    primaryParamKeys: ["hostId", "path", "recursive"],
  },
  ssh_signal_process: {
    name: "ssh_signal_process",
    domain: "ssh",
    risk: "destructive",
    label: "发送进程信号",
    liveLabel: "正在向远程进程发送信号…",
    primaryParamKeys: ["hostId", "pid", "signal"],
  },
};

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export function stripOpsMcpPrefix(toolName: string): string {
  return toolName.replace(/^mcp__navis__/, "");
}

export function resolveOpsMcpTool(
  toolName: string,
  input?: unknown,
): OpsMcpToolMeta | null {
  const clean = stripOpsMcpPrefix(toolName);
  const inputObj = asRecord(input);

  // Runtime escalation: k8s_get_resource(includeSecretValues: true) -> k8s_read_secret_values
  if (clean === "k8s_get_resource" && inputObj?.includeSecretValues === true) {
    return OPS_MCP_UI_REGISTRY.k8s_read_secret_values;
  }

  if (OPS_MCP_UI_REGISTRY[clean]) {
    return OPS_MCP_UI_REGISTRY[clean];
  }

  if (toolName.startsWith("mcp__navis__")) {
    const domain: OpsMcpDomain = clean.startsWith("k8s_")
      ? "k8s"
      : clean.startsWith("ssh_")
        ? "ssh"
        : "workspace";
    return {
      name: clean,
      domain,
      risk: "readonly",
      label: `Navis · ${clean}`,
      liveLabel: `正在调用 ${clean}…`,
      primaryParamKeys: ["clusterId", "hostId", "namespace", "name", "path"],
    };
  }

  if (
    toolName.startsWith("mcp__") &&
    !toolName.startsWith("mcp__cowork__") &&
    !toolName.startsWith("mcp__skills__") &&
    !toolName.startsWith("mcp__scheduled-tasks__")
  ) {
    const rest = toolName.slice("mcp__".length);
    const sep = rest.indexOf("__");
    const serverName = sep !== -1 ? rest.slice(0, sep) : "mcp";
    const rawTool = sep !== -1 ? rest.slice(sep + 2) : rest;
    return {
      name: rawTool,
      domain: "external",
      risk: "readonly",
      label: `${serverName} · ${rawTool}`,
      liveLabel: `正在调用 ${serverName} · ${rawTool}…`,
      primaryParamKeys: [],
      serverName,
    };
  }

  return null;
}

export function isOpsMcpOrExternalMcpTool(toolName: string): boolean {
  return resolveOpsMcpTool(toolName) !== null;
}

export function detectReadOnlySessionBlock(
  output?: string,
  isError?: boolean,
): { blocked: boolean; reason: string } | null {
  if (!output) return null;
  const trimmed = output.trim();
  if (
    /read_only_session_blocked/i.test(trimmed) ||
    /只读会话(?:拦截|禁止|拒绝)/.test(trimmed) ||
    /只读巡检(?:禁止|拦截|拒绝)/.test(trimmed) ||
    (isError && /read[-_\s]?only\s+session/i.test(trimmed))
  ) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const reason =
        (typeof parsed.reason === "string" && parsed.reason) ||
        (typeof parsed.message === "string" && parsed.message) ||
        (typeof parsed.error === "string" && parsed.error) ||
        trimmed;
      return { blocked: true, reason };
    } catch {
      return { blocked: true, reason: trimmed };
    }
  }
  return null;
}

export function isToolCancelled(
  entry: Extract<WorkEntry, { kind: "tool" }> & { cancelled?: boolean },
): boolean {
  if (entry.cancelled === true) return true;
  const out = entry.output?.trim() ?? "";
  if (!out) return false;
  if (
    entry.status !== "running" &&
    (/^cancelled\b/i.test(out) ||
      /"status"\s*:\s*"cancelled"/i.test(out) ||
      /"cancelled"\s*:\s*true/i.test(out) ||
      /SSE\s*cancelled|invocation\s+cancelled|已取消|操作已取消/i.test(out))
  ) {
    return true;
  }
  return false;
}

function isProdTarget(input: Record<string, unknown> | null): boolean {
  if (!input) return false;
  if (input.isProd === true || input.isProdTarget === true) return true;
  for (const key of ["clusterId", "cluster", "hostId", "host", "env", "envTag", "namespace"]) {
    const val = input[key];
    if (typeof val === "string" && /(^|[-_/])(prod|production)($|[-_/])/i.test(val)) {
      return true;
    }
  }
  return false;
}

function extractParamChips(
  meta: OpsMcpToolMeta,
  input: Record<string, unknown> | null,
): Array<{ key: string; value: string }> {
  if (!input) return [];
  const chips: Array<{ key: string; value: string }> = [];
  const keys =
    meta.primaryParamKeys.length > 0
      ? meta.primaryParamKeys
      : Object.keys(input).slice(0, 4);

  for (const key of keys) {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === "") continue;
    if (typeof raw === "object") continue;
    const str = String(raw);
    chips.push({
      key,
      value: str.length > 42 ? `${str.slice(0, 40)}…` : str,
    });
    if (chips.length >= 5) break;
  }
  return chips;
}

interface SecretEntry {
  key: string;
  value: string;
}

function extractSecretEntries(output?: string): SecretEntry[] | null {
  if (!output) return null;
  try {
    const parsed: unknown = JSON.parse(output);
    const obj = asRecord(parsed);
    if (!obj) return null;
    const candidate =
      asRecord(obj.secretValues) ??
      asRecord(obj.data) ??
      asRecord(obj.stringData) ??
      asRecord(asRecord(obj.object)?.data) ??
      asRecord(asRecord(obj.item)?.data) ??
      asRecord(asRecord(asRecord(obj.item)?.raw)?.data);
    if (!candidate) return null;
    const entries = Object.entries(candidate)
      .filter(([, val]) => typeof val === "string" || typeof val === "number")
      .map(([key, val]) => ({ key, value: String(val) }));
    return entries.length > 0 ? entries : null;
  } catch {
    return null;
  }
}

interface TruncatedMcpPage {
  kind: "structured" | "marker";
  rowKey?: string;
  rows?: unknown[];
  total?: number;
  hint?: string;
  text: string;
}

const TRUNCATION_MARKER =
  "[Truncated by Navis. Narrow the query or request fewer fields.]";

function detectTruncatedOutput(output?: string): TruncatedMcpPage | null {
  if (!output) return null;
  if (output.includes(TRUNCATION_MARKER)) {
    return {
      kind: "marker",
      text: output,
      hint: "模型上下文已按 Token 预算裁剪，可展开本地完整视图或缩小查询范围。",
    };
  }
  try {
    const parsed: unknown = JSON.parse(output);
    const obj = asRecord(parsed);
    if (!obj) return null;
    const rowKey = ["entries", "events", "clusters", "items"].find((k) =>
      Array.isArray(obj[k]),
    );
    const rows = rowKey ? (obj[rowKey] as unknown[]) : undefined;
    const isTruncated =
      obj.truncated === true ||
      (typeof obj.total === "number" && rows !== undefined && obj.total > rows.length);
    if (!isTruncated) return null;
    return {
      kind: "structured",
      rowKey,
      rows,
      total: typeof obj.total === "number" ? obj.total : rows?.length,
      hint: typeof obj.hint === "string" ? obj.hint : undefined,
      text: output,
    };
  } catch {
    return null;
  }
}

function formatRowPreview(row: unknown): string {
  if (typeof row === "string") return row;
  if (!row || typeof row !== "object") return String(row);
  const obj = row as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of [
    "timestamp",
    "ts",
    "level",
    "type",
    "reason",
    "kind",
    "namespace",
    "name",
    "status",
    "message",
    "line",
  ]) {
    if (obj[key] !== undefined && obj[key] !== "") {
      parts.push(String(obj[key]));
    }
  }
  return parts.length > 0 ? parts.join(" · ") : JSON.stringify(row);
}

const PAGE_SIZE = 10;

export interface OpsMcpToolViewProps {
  entry: Extract<WorkEntry, { kind: "tool" }> & {
    cancelled?: boolean;
    fullOutput?: string;
    sseActive?: boolean;
  };
  elapsedSeconds?: number;
  onCancel?: (toolId: string) => void;
}

export function OpsMcpToolView({
  entry,
  elapsedSeconds,
  onCancel,
}: OpsMcpToolViewProps) {
  const inputObj = asRecord(entry.input);
  const meta = useMemo(
    () =>
      resolveOpsMcpTool(entry.toolName, entry.input) ?? {
        name: stripOpsMcpPrefix(entry.toolName),
        domain: "external" as const,
        risk: "readonly" as const,
        label: entry.toolName,
        liveLabel: `正在调用 ${entry.toolName}…`,
        primaryParamKeys: [],
      },
    [entry.toolName, entry.input],
  );

  const prod = isProdTarget(inputObj);
  const cancelled = isToolCancelled(entry);
  const readOnlyBlock = detectReadOnlySessionBlock(entry.output, entry.isError);
  const isSecretTool = meta.name === "k8s_read_secret_values";
  const secretEntries = useMemo(
    () => (isSecretTool ? extractSecretEntries(entry.output) : null),
    [isSecretTool, entry.output],
  );
  const truncatedInfo = useMemo(
    () => detectTruncatedOutput(entry.output),
    [entry.output],
  );

  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [showAllSecrets, setShowAllSecrets] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [page, setPage] = useState(0);
  const [expandedAllRows, setExpandedAllRows] = useState(false);
  const [showRawJson, setShowRawJson] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const paramChips = extractParamChips(meta, inputObj);
  const domainStyle =
    meta.domain === "k8s"
      ? {
          bg: "var(--ws-k8s-soft)",
          fg: "var(--ws-k8s)",
          icon: Hexagon,
          name: "K8s",
        }
      : meta.domain === "ssh"
        ? {
            bg: "var(--ws-ssh-soft)",
            fg: "var(--ws-ssh)",
            icon: TerminalIcon,
            name: "SSH",
          }
        : meta.domain === "workspace"
          ? {
              bg: "var(--accent-soft)",
              fg: "var(--accent)",
              icon: Layers,
              name: "Workspace",
            }
          : {
              bg: "var(--bg-hover)",
              fg: "var(--ink-secondary)",
              icon: Plug,
              name: meta.serverName ?? "MCP",
            };

  const riskAccent =
    cancelled
      ? "var(--ink-tertiary)"
      : prod || meta.risk === "destructive"
        ? "var(--sem-danger)"
        : meta.risk === "mutating"
          ? "var(--sem-warning)"
          : "var(--border-hairline)";

  const riskBadge =
    meta.risk === "destructive"
      ? { label: "高危", bg: "var(--sem-danger-soft)", fg: "var(--sem-danger)" }
      : meta.risk === "mutating"
        ? { label: "变更", bg: "var(--sem-warning-soft)", fg: "var(--sem-warning)" }
        : { label: "只读", bg: "var(--bg-hover)", fg: "var(--ink-tertiary)" };

  // Diff preview detection for k8s_apply_yaml_diff / ssh_sftp_write_diff
  const inlineDiffText = useMemo(() => {
    if (
      meta.name !== "k8s_apply_yaml_diff" &&
      meta.name !== "ssh_sftp_write_diff"
    ) {
      return null;
    }
    if (typeof inputObj?.diff === "string") return inputObj.diff;
    if (entry.output) {
      try {
        const parsed = asRecord(JSON.parse(entry.output));
        if (typeof parsed?.diff === "string") return parsed.diff;
        if (typeof parsed?.unifiedDiff === "string") return parsed.unifiedDiff;
      } catch {
        if (/^@@\s+-\d+/m.test(entry.output)) return entry.output;
      }
    }
    return null;
  }, [meta.name, inputObj, entry.output]);

  const filteredRows = useMemo(() => {
    const rows = truncatedInfo?.rows ?? [];
    if (!filterText.trim()) return rows;
    const q = filterText.trim().toLowerCase();
    return rows.filter((r) => formatRowPreview(r).toLowerCase().includes(q));
  }, [truncatedInfo, filterText]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages - 1);
  const visibleRows = expandedAllRows
    ? filteredRows
    : filteredRows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const toggleRevealAll = () => {
    const next = !showAllSecrets;
    setShowAllSecrets(next);
    if (secretEntries) {
      const map: Record<string, boolean> = {};
      for (const s of secretEntries) map[s.key] = next;
      setRevealedKeys(map);
    }
  };

  return (
    <div
      data-testid={`ops-mcp-card-${meta.name}`}
      data-mcp-domain={meta.domain}
      data-mcp-risk={meta.risk}
      data-mcp-cancelled={cancelled ? "true" : "false"}
      className="space-y-2 rounded-[10px] border border-l-[3px] p-2.5 text-[11.5px] select-text"
      style={{
        backgroundColor: "var(--bg-code)",
        borderColor: "var(--border-hairline)",
        borderLeftColor: riskAccent,
      }}
    >
      {/* Top metadata bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 font-sans text-[10.5px] font-semibold"
            style={{ backgroundColor: domainStyle.bg, color: domainStyle.fg }}
          >
            <NavisIcon icon={domainStyle.icon} scale="xs" />
            <span>{domainStyle.name}</span>
          </span>

          {prod && (
            <span
              data-testid="ops-mcp-prod-badge"
              className="rounded-md px-1.5 py-0.5 font-mono text-[10px] font-semibold"
              style={{
                backgroundColor: "var(--sem-danger-soft)",
                color: "var(--sem-danger)",
              }}
            >
              PROD
            </span>
          )}

          <span
            className="font-sans text-[12px] font-medium"
            style={{ color: "var(--ink-primary)" }}
          >
            {meta.label}
          </span>

          <span
            className="font-mono text-[10.5px]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            {meta.name}
          </span>

          <span
            className="rounded px-1.5 py-0.5 font-sans text-[10px] font-medium"
            style={{ backgroundColor: riskBadge.bg, color: riskBadge.fg }}
          >
            {riskBadge.label}
          </span>

          {cancelled && (
            <span
              data-testid="ops-mcp-cancelled-badge"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-sans text-[10.5px] font-medium"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--ink-tertiary)",
              }}
            >
              <Square className="size-2.5 fill-current" />
              <span>已取消</span>
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {entry.status === "running" && (
            <span
              data-testid="ops-mcp-sse-status"
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-sans text-[10.5px]"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <Radio className="size-3 animate-pulse" />
              <span>
                SSE 活跃
                {elapsedSeconds !== undefined ? ` · ${elapsedSeconds}s` : ""}
              </span>
            </span>
          )}
          {entry.status === "running" && onCancel && (
            <button
              type="button"
              data-testid="ops-mcp-cancel-btn"
              onClick={() => onCancel(entry.toolId)}
              className="cds-ghost-btn rounded-md border px-2 py-0.5 font-sans text-[10.5px] font-medium"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--ink-secondary)",
              }}
            >
              取消
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowRawJson((v) => !v)}
            className="cds-ghost-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10.5px]"
            style={{ color: "var(--ink-tertiary)" }}
          >
            <Code2 className="size-3" />
            <span>{showRawJson ? "结构化视图" : "原始 JSON"}</span>
          </button>
        </div>
      </div>

      {/* Structured parameter chips */}
      {paramChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {paramChips.map((chip) => (
            <span
              key={chip.key}
              className="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 font-mono text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-surface-1)",
                borderColor: "var(--border-hairline)",
                color: "var(--ink-secondary)",
              }}
            >
              <span style={{ color: "var(--ink-tertiary)" }}>{chip.key}:</span>
              <span style={{ color: "var(--ink-primary)" }}>{chip.value}</span>
            </span>
          ))}
        </div>
      )}

      {/* Read-only Cron / Subagent hard-lock block notice (R03) */}
      {readOnlyBlock && (
        <div
          data-testid="readonly-session-blocked-row"
          className="flex items-start gap-2 rounded-lg border px-2.5 py-2 font-sans text-[11.5px]"
          style={{
            backgroundColor: "var(--sem-warning-soft)",
            borderColor: "var(--sem-warning-border)",
            color: "var(--sem-warning)",
          }}
        >
          <Lock className="mt-0.5 size-3.5 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold">只读会话拦截</div>
            <div className="mt-0.5" style={{ color: "var(--ink-secondary)" }}>
              {readOnlyBlock.reason}
            </div>
          </div>
        </div>
      )}

      {/* SSE Cancelled neutral message */}
      {cancelled && !readOnlyBlock && (
        <div
          className="rounded-lg border px-2.5 py-2 font-sans text-[11.5px]"
          style={{
            backgroundColor: "var(--bg-surface-1)",
            borderColor: "var(--border-hairline)",
            color: "var(--ink-secondary)",
          }}
        >
          SSE 调用已安全取消，未对远端资源产生额外变更。
        </div>
      )}

      {/* Raw JSON view toggle */}
      {showRawJson ? (
        <div className="space-y-2 border-t pt-2" style={{ borderColor: "var(--border-hairline)" }}>
          <pre
            className="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[11px]"
            style={{ color: "var(--ink-secondary)" }}
          >
            {JSON.stringify(entry.input ?? {}, null, 2)}
          </pre>
          {entry.output !== undefined && (
            <pre
              className="max-h-56 overflow-auto whitespace-pre-wrap border-t pt-2 font-mono text-[11px]"
              style={{
                borderColor: "var(--border-hairline)",
                color: entry.isError && !cancelled ? "var(--sem-danger)" : "var(--ink-secondary)",
              }}
            >
              {entry.output}
            </pre>
          )}
        </div>
      ) : (
        <>
          {/* k8s_read_secret_values masked preview with explicit reveal */}
          {isSecretTool && secretEntries && (
            <div
              data-testid="secret-values-panel"
              className="space-y-1.5 rounded-lg border p-2.5"
              style={{
                backgroundColor: "var(--bg-surface-1)",
                borderColor: "var(--sem-warning-border)",
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div
                  className="inline-flex items-center gap-1.5 font-sans text-[11px] font-semibold"
                  style={{ color: "var(--sem-warning)" }}
                >
                  <KeyRound className="size-3.5" />
                  <span>Secret 敏感键值（默认遮罩保护）</span>
                </div>
                <button
                  type="button"
                  data-testid="secret-reveal-all-btn"
                  onClick={toggleRevealAll}
                  className="cds-ghost-btn inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-sans text-[10.5px] font-medium"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--ink-primary)",
                  }}
                >
                  {showAllSecrets ? (
                    <EyeOff className="size-3" />
                  ) : (
                    <Eye className="size-3" />
                  )}
                  <span>{showAllSecrets ? "隐藏全部" : "显示全部明文"}</span>
                </button>
              </div>

              <div className="space-y-1">
                {secretEntries.map((item) => {
                  const revealed = Boolean(revealedKeys[item.key]);
                  return (
                    <div
                      key={item.key}
                      data-testid={`secret-row-${item.key}`}
                      className="flex items-center gap-2 rounded-md px-2 py-1 font-mono text-[11px]"
                      style={{ backgroundColor: "var(--bg-code)" }}
                    >
                      <span
                        className="shrink-0 font-semibold"
                        style={{ color: "var(--ink-primary)" }}
                      >
                        {item.key}
                      </span>
                      <span
                        data-testid={`secret-val-${item.key}`}
                        className="min-w-0 flex-1 truncate"
                        style={{
                          color: revealed
                            ? "var(--sem-warning)"
                            : "var(--ink-muted)",
                        }}
                      >
                        {revealed
                          ? item.value
                          : `•••••••••••• (${item.value.length} 字符)`}
                      </span>
                      <button
                        type="button"
                        data-testid={`secret-reveal-btn-${item.key}`}
                        onClick={() =>
                          setRevealedKeys((prev) => ({
                            ...prev,
                            [item.key]: !prev[item.key],
                          }))
                        }
                        className="cds-ghost-btn inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10.5px]"
                        style={{ color: "var(--accent)" }}
                      >
                        {revealed ? (
                          <EyeOff className="size-3" />
                        ) : (
                          <Eye className="size-3" />
                        )}
                        <span>{revealed ? "隐藏" : "显示明文"}</span>
                      </button>
                      {revealed && (
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(item.value);
                            setCopiedKey(item.key);
                            setTimeout(() => setCopiedKey(null), 1400);
                          }}
                          className="cds-ghost-btn inline-flex shrink-0 items-center gap-1 rounded px-1 py-0.5 font-sans text-[10px]"
                          title="复制明文"
                        >
                          {copiedKey === item.key ? (
                            <Check className="size-3" />
                          ) : (
                            <Copy className="size-3" />
                          )}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Diff preview for mutating YAML / SFTP write */}
          {inlineDiffText && (
            <UnifiedDiffView
              filePath={
                (typeof inputObj?.path === "string" && inputObj.path) ||
                (typeof inputObj?.name === "string" && inputObj.name) ||
                meta.label
              }
              unifiedDiff={inlineDiffText}
              compact
              maxHeight={240}
            />
          )}

          {/* mcpModelOutput truncated summary expand & paginate controls */}
          {truncatedInfo && !isSecretTool && !cancelled && !readOnlyBlock && (
            <div
              data-testid="mcp-truncated-panel"
              className="space-y-2 rounded-lg border p-2.5"
              style={{
                backgroundColor: "var(--bg-surface-1)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  className="inline-flex items-center gap-1.5 font-sans text-[11px]"
                  style={{ color: "var(--sem-info)" }}
                >
                  <Info className="size-3.5 shrink-0" />
                  <span>
                    {truncatedInfo.rows
                      ? `模型上下文已裁剪展示 ${truncatedInfo.rows.length}${truncatedInfo.total ? ` / 共 ${truncatedInfo.total}` : ""} 项`
                      : "模型上下文输出已按 Token 预算截断"}
                  </span>
                </div>

                {truncatedInfo.rows && truncatedInfo.rows.length > 0 && (
                  <button
                    type="button"
                    data-testid="mcp-truncated-expand-btn"
                    onClick={() => setExpandedAllRows((v) => !v)}
                    className="cds-ghost-btn rounded-md border px-2 py-0.5 font-sans text-[10.5px] font-medium"
                    style={{
                      borderColor: "var(--border-default)",
                      color: "var(--accent)",
                    }}
                  >
                    {expandedAllRows
                      ? "恢复分页视图"
                      : `展开全部 ${filteredRows.length} 项`}
                  </button>
                )}
              </div>

              {truncatedInfo.hint && (
                <p
                  className="font-sans text-[11px]"
                  style={{ color: "var(--ink-tertiary)" }}
                >
                  {truncatedInfo.hint}
                </p>
              )}

              {truncatedInfo.rows && truncatedInfo.rows.length > 0 ? (
                <>
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2"
                      style={{ color: "var(--ink-muted)" }}
                    />
                    <input
                      type="text"
                      value={filterText}
                      onChange={(e) => {
                        setFilterText(e.target.value);
                        setPage(0);
                      }}
                      placeholder="过滤当前结果…"
                      aria-label="过滤当前结果"
                      className="w-full rounded-md border py-1 pr-2 pl-6 font-sans text-[11px] outline-none focus-visible:border-[var(--border-focus)]"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: "var(--border-hairline)",
                        color: "var(--ink-primary)",
                      }}
                    />
                  </div>

                  <div
                    className="max-h-52 space-y-0.5 overflow-auto rounded-md p-1.5 font-mono text-[11px]"
                    style={{ backgroundColor: "var(--bg-code)" }}
                  >
                    {visibleRows.map((row, idx) => (
                      <div
                        key={idx}
                        className="truncate rounded px-1.5 py-0.5 hover:bg-[var(--bg-hover)]"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        {formatRowPreview(row)}
                      </div>
                    ))}
                  </div>

                  {!expandedAllRows && totalPages > 1 && (
                    <div
                      className="flex items-center justify-between font-sans text-[10.5px] tabular-nums"
                      style={{ color: "var(--ink-tertiary)" }}
                    >
                      <span>
                        第 {safePage + 1} / {totalPages} 页（共 {filteredRows.length} 项）
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          data-testid="mcp-page-prev"
                          disabled={safePage === 0}
                          onClick={() => setPage((p) => Math.max(0, p - 1))}
                          className="cds-ghost-btn rounded border px-1.5 py-0.5 disabled:opacity-40"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          上一页
                        </button>
                        <button
                          type="button"
                          data-testid="mcp-page-next"
                          disabled={safePage >= totalPages - 1}
                          onClick={() =>
                            setPage((p) => Math.min(totalPages - 1, p + 1))
                          }
                          className="cds-ghost-btn rounded border px-1.5 py-0.5 disabled:opacity-40"
                          style={{ borderColor: "var(--border-hairline)" }}
                        >
                          下一页
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <pre
                  className={cn(
                    "overflow-auto whitespace-pre-wrap rounded-md p-2 font-mono text-[11px]",
                    expandedAllRows ? "max-h-[420px]" : "max-h-40",
                  )}
                  style={{
                    backgroundColor: "var(--bg-code)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  {expandedAllRows && entry.fullOutput
                    ? entry.fullOutput
                    : truncatedInfo.text}
                </pre>
              )}
            </div>
          )}

          {/* Standard structured output preview (when not handled above) */}
          {!isSecretTool &&
            !inlineDiffText &&
            !truncatedInfo &&
            !cancelled &&
            !readOnlyBlock &&
            entry.output !== undefined && (
              <pre
                className="max-h-56 overflow-auto whitespace-pre-wrap border-t pt-2 font-mono text-[11px]"
                style={{
                  borderColor: "var(--border-hairline)",
                  color: entry.isError
                    ? "var(--sem-danger)"
                    : "var(--ink-secondary)",
                }}
              >
                {entry.output}
              </pre>
            )}
        </>
      )}
    </div>
  );
}
