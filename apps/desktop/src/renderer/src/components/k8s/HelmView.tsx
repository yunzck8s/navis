import type {
  K8sHelmChart,
  K8sHelmDiffResult,
  K8sHelmRelease,
  K8sHelmReleaseDetail,
  K8sHelmRepo,
  K8sHelmRevisionDetail,
} from "@navis/ipc-contract";
import {
  ArrowUpCircle,
  Check,
  Database,
  FileDiff,
  GitCompare,
  History,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type NavisToastAction,
  navisToast,
} from "../../lib/feedback/toast";
import { parseK8sError } from "../../lib/k8sError";
import { isProdCluster } from "../../lib/k8sTheme";
import { getNavisApi } from "../../lib/navisClient";
import { cn, formatShortTime } from "../../lib/utils";
import { type K8sHelmSubTab, useK8sStore } from "../../store/useK8sStore";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  FormDialog,
  IconButton,
  SegmentedControl,
  SplitHandle,
} from "../ui";

export interface HelmDockTriggerPayload {
  mode: "install" | "upgrade";
  clusterId: string;
  chart: string;
  version?: string;
  versions?: string[];
  releaseName?: string;
  namespace?: string;
  valuesYaml?: string;
}

export interface HelmViewProps {
  clusterId: string;
  namespaces?: string[];
  initialTab?: K8sHelmSubTab;
  onOpenHelmDockTab?: (payload: HelmDockTriggerPayload) => void;
}

interface DiffLine {
  kind: "add" | "del" | "ctx" | "meta";
  text: string;
}

function parseUnifiedDiffLines(unifiedDiff: string): DiffLine[] {
  if (!unifiedDiff) return [];
  return unifiedDiff.split(/\r?\n/).map((line) => {
    if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("@@")) {
      return { kind: "meta", text: line };
    }
    if (line.startsWith("+")) {
      return { kind: "add", text: line };
    }
    if (line.startsWith("-")) {
      return { kind: "del", text: line };
    }
    return { kind: "ctx", text: line };
  });
}

function computeLineDiff(beforeText: string, afterText: string): DiffLine[] {
  if (beforeText === afterText) return [];
  const a = beforeText ? beforeText.split(/\r?\n/) : [];
  const b = afterText ? afterText.split(/\r?\n/) : [];

  if (a.length * b.length > 250_000) {
    let prefix = 0;
    while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
      prefix += 1;
    }
    let suffix = 0;
    while (
      suffix < a.length - prefix &&
      suffix < b.length - prefix &&
      a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
      suffix += 1;
    }
    const result: DiffLine[] = [];
    for (let i = Math.max(0, prefix - 2); i < prefix; i++) {
      result.push({ kind: "ctx", text: `  ${a[i]}` });
    }
    for (let i = prefix; i < a.length - suffix; i++) {
      result.push({ kind: "del", text: `-${a[i]}` });
    }
    for (let i = prefix; i < b.length - suffix; i++) {
      result.push({ kind: "add", text: `+${b[i]}` });
    }
    for (let i = a.length - suffix; i < Math.min(a.length, a.length - suffix + 2); i++) {
      result.push({ kind: "ctx", text: `  ${a[i]}` });
    }
    return result;
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ kind: "ctx", text: ` ${a[i]}` });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ kind: "del", text: `-${a[i]}` });
      i += 1;
    } else {
      lines.push({ kind: "add", text: `+${b[j]}` });
      j += 1;
    }
  }
  while (i < m) {
    lines.push({ kind: "del", text: `-${a[i]}` });
    i += 1;
  }
  while (j < n) {
    lines.push({ kind: "add", text: `+${b[j]}` });
    j += 1;
  }
  return lines;
}

function DiffLinesView({
  lines,
  emptyText = "无变更差异",
}: {
  lines: DiffLine[];
  emptyText?: string;
}) {
  if (lines.length === 0) {
    return (
      <div
        className="py-6 text-center text-[12px]"
        style={{ color: "var(--text-muted)" }}
      >
        {emptyText}
      </div>
    );
  }
  return (
    <pre className="font-mono text-[11.5px] leading-relaxed select-text">
      {lines.map((line, idx) => (
        <div
          key={idx}
          className="rounded-sm px-2 whitespace-pre-wrap break-all"
          style={
            line.kind === "add"
              ? {
                  backgroundColor: "var(--diff-add-bg)",
                  color: "var(--success)",
                }
              : line.kind === "del"
                ? {
                    backgroundColor: "var(--diff-del-bg)",
                    color: "var(--danger)",
                  }
                : line.kind === "meta"
                  ? { color: "var(--text-muted)" }
                  : { color: "var(--text-secondary)" }
          }
        >
          {line.text || " "}
        </div>
      ))}
    </pre>
  );
}

function getReleaseStatusBadge(status: string): { bg: string; fg: string } {
  const s = status.toLowerCase();
  if (s === "deployed") {
    return { bg: "var(--success-soft)", fg: "var(--success)" };
  }
  if (s === "failed") {
    return { bg: "var(--danger-soft)", fg: "var(--danger)" };
  }
  if (s.startsWith("pending") || s === "uninstalling") {
    return { bg: "var(--warning-soft)", fg: "var(--warning)" };
  }
  return { bg: "var(--bg-hover)", fg: "var(--text-secondary)" };
}

function buildHelmFailureToastAction(params: {
  clusterId: string;
  clusterLabel: string;
  action: "helm_install" | "helm_upgrade" | "helm_rollback" | "helm_uninstall";
  releaseName: string;
  namespace: string;
  revision?: number;
  status?: string;
  chart?: string;
  notes?: string;
  parsed: ReturnType<typeof parseK8sError>;
}): NavisToastAction {
  const {
    clusterId,
    clusterLabel,
    action,
    releaseName,
    namespace,
    revision,
    status,
    chart,
    notes,
    parsed,
  } = params;
  return {
    label: "AI 诊断",
    onClick: () => {
      void useK8sStore.getState().sendToCoworkDiagnosis({
        clusterId,
        clusterName: clusterLabel,
        gvr: "helm.sh/v3/releases",
        kind: "HelmRelease",
        name: releaseName,
        namespace,
        warningSummary: parsed.message,
        triggerSource: "helm_failure",
        helmContext: {
          releaseName,
          namespace,
          revision,
          status,
          chart,
          notes,
        },
        failedOperation: {
          action,
          errorCode: parsed.code,
          errorMessage: parsed.rawMessage || parsed.message,
        },
      });
    },
  };
}

export interface HelmInstallUpgradeTabProps {
  clusterId: string;
  mode: "install" | "upgrade";
  initialChart: string;
  initialVersion?: string;
  availableVersions?: string[];
  initialReleaseName?: string;
  initialNamespace?: string;
  initialValuesYaml?: string;
  onSuccess?: () => void;
  onClose?: () => void;
}

export function HelmInstallUpgradeTab({
  clusterId,
  mode,
  initialChart,
  initialVersion,
  availableVersions = [],
  initialReleaseName = "",
  initialNamespace = "default",
  initialValuesYaml = "",
  onSuccess,
  onClose,
}: HelmInstallUpgradeTabProps) {
  const [releaseName, setReleaseName] = useState(
    initialReleaseName ||
      initialChart.split("/").pop()?.replace(/[^a-z0-9-]/gi, "-").toLowerCase() ||
      "release",
  );
  const [namespace, setNamespace] = useState(initialNamespace);
  const [chart, setChart] = useState(initialChart);
  const [version, setVersion] = useState(initialVersion ?? "");
  const [repoUrl, setRepoUrl] = useState("");
  const [valuesYaml, setValuesYaml] = useState(initialValuesYaml);
  const [createNamespace, setCreateNamespace] = useState(true);
  const [reuseValues, setReuseValues] = useState(false);
  const [wait, setWait] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffPreview, setDiffPreview] = useState<K8sHelmDiffResult | null>(
    null,
  );
  const [diffViewMode, setDiffViewMode] = useState<"unified" | "raw">(
    "unified",
  );
  const [resultBanner, setResultBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!diffPreview) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        e.stopPropagation();
        setDiffPreview(null);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [diffPreview, submitting]);

  const executeSubmit = async (): Promise<boolean> => {
    const k8sApi = getNavisApi().k8s;
    const cluster = useK8sStore
      .getState()
      .clusters.find((c) => c.id === clusterId);
    const clusterLabel = cluster?.alias || cluster?.name || clusterId;

    if (!k8sApi) {
      navisToast.error("Helm 操作失败", {
        id: `navis:helm:${clusterId}:unavailable`,
        description: `Helm 通道尚未就绪 · ${clusterLabel}`,
      });
      return false;
    }
    if (!releaseName.trim() || !namespace.trim() || !chart.trim()) {
      setResultBanner({
        type: "error",
        text: "请填写 Release Name、Namespace 与 Chart",
      });
      return false;
    }

    const trimmedRelease = releaseName.trim();
    const trimmedNs = namespace.trim();
    const trimmedRepoUrl = repoUrl.trim() || undefined;
    const toastId = `navis:helm:${mode}:${clusterId}:${trimmedNs}:${trimmedRelease}`;

    setSubmitting(true);
    setResultBanner(null);
    try {
      await navisToast.runAsync(
        toastId,
        mode === "install"
          ? `正在安装 Helm Chart ${chart.trim()}…`
          : `正在升级 Release ${trimmedRelease}…`,
        async () => {
          if (mode === "install") {
            const res = await k8sApi.installHelmChart({
              clusterId,
              releaseName: trimmedRelease,
              namespace: trimmedNs,
              chart: chart.trim(),
              version: version.trim() || undefined,
              repoUrl: trimmedRepoUrl,
              valuesYaml: valuesYaml || undefined,
              createNamespace,
              wait,
            });
            const msg = `已安装 ${res.name} (rev ${res.revision}, ${res.status})`;
            setResultBanner({ type: "success", text: msg });
            return { title: "Helm 安装成功", msg };
          }
          const res = await k8sApi.upgradeHelmRelease({
            clusterId,
            releaseName: trimmedRelease,
            namespace: trimmedNs,
            chart: chart.trim(),
            version: version.trim() || undefined,
            repoUrl: trimmedRepoUrl,
            valuesYaml: valuesYaml || undefined,
            reuseValues,
            wait,
          });
          const msg = `已升级 ${res.name} 至 rev ${res.revision} (${res.status})`;
          setResultBanner({ type: "success", text: msg });
          return { title: "Helm 升级成功", msg };
        },
        {
          onSuccess: ({ title, msg }) => ({
            title,
            opts: { description: msg, duration: 4500 },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            setResultBanner({
              type: "error",
              text: parsed.message,
            });
            return {
              title: parsed.title,
              opts: {
                description: parsed.message,
                action: buildHelmFailureToastAction({
                  clusterId,
                  clusterLabel,
                  action: mode === "install" ? "helm_install" : "helm_upgrade",
                  releaseName: trimmedRelease,
                  namespace: trimmedNs,
                  status: "failed",
                  chart: chart.trim() || undefined,
                  parsed,
                }),
              },
            };
          },
        },
      );
      onSuccess?.();
      return true;
    } catch {
      return false;
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeSubmit();
  };

  const handlePreviewDiff = async () => {
    const k8sApi = getNavisApi().k8s;
    const cluster = useK8sStore
      .getState()
      .clusters.find((c) => c.id === clusterId);
    const clusterLabel = cluster?.alias || cluster?.name || clusterId;

    if (!k8sApi?.previewHelmUpgradeDiff) {
      navisToast.error("预览 Diff 失败", {
        id: `navis:helm:diff:${clusterId}`,
        description: `Helm Diff 通道尚未就绪 · ${clusterLabel}`,
      });
      return;
    }
    if (!releaseName.trim() || !namespace.trim() || !chart.trim()) {
      setResultBanner({
        type: "error",
        text: "请填写 Release Name、Namespace 与 Chart",
      });
      return;
    }
    setDiffLoading(true);
    setResultBanner(null);
    try {
      const res = await k8sApi.previewHelmUpgradeDiff({
        clusterId,
        releaseName: releaseName.trim(),
        namespace: namespace.trim(),
        chart: chart.trim(),
        version: version.trim() || undefined,
        repoUrl: repoUrl.trim() || undefined,
        valuesYaml: valuesYaml || undefined,
        reuseValues,
        wait,
      });
      setDiffViewMode("unified");
      setDiffPreview(res);
    } catch (err) {
      const parsed = parseK8sError(err);
      setResultBanner({ type: "error", text: parsed.message });
      navisToast.error(parsed.title, {
        id: `navis:helm:diff:${clusterId}:${namespace.trim()}:${releaseName.trim()}`,
        description: parsed.message,
      });
    } finally {
      setDiffLoading(false);
    }
  };

  const diffPreviewLines = useMemo(() => {
    if (!diffPreview) return [];
    const parsed = parseUnifiedDiffLines(diffPreview.unifiedDiff);
    if (parsed.length > 0) return parsed;
    return computeLineDiff(diffPreview.beforeManifest, diffPreview.afterManifest);
  }, [diffPreview]);

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="flex h-full flex-col"
      style={{ backgroundColor: "var(--bg-code)" }}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-2 text-[11.5px]">
          <Package className="size-3.5" style={{ color: "var(--accent)" }} />
          <span
            className="font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            Helm {mode === "install" ? "Install" : "Upgrade"}
          </span>
          <span style={{ color: "var(--text-muted)" }}>{chart}</span>
        </div>

        <div className="flex items-center gap-2">
          {mode === "upgrade" && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              loading={diffLoading}
              disabled={submitting}
              leftIcon={<FileDiff className="size-3" />}
              onClick={() => void handlePreviewDiff()}
            >
              预览升级 Diff
            </Button>
          )}
          <Button
            type="submit"
            variant="primary"
            size="xs"
            loading={submitting}
            leftIcon={<Check className="size-3" />}
          >
            {mode === "install" ? "Install" : "Upgrade"}
          </Button>
          {onClose && (
            <Button type="button" variant="ghost" size="xs" onClick={onClose}>
              取消
            </Button>
          )}
        </div>
      </div>

      {resultBanner && (
        <div
          className="border-b px-3 py-1.5 text-[11.5px]"
          style={{
            backgroundColor:
              resultBanner.type === "success"
                ? "var(--success-soft)"
                : "var(--danger-soft)",
            borderColor: "var(--border-subtle)",
            color:
              resultBanner.type === "success"
                ? "var(--success)"
                : "var(--danger)",
          }}
        >
          {resultBanner.text}
        </div>
      )}

      <div
        className="grid grid-cols-2 gap-2.5 border-b px-3 py-2 md:grid-cols-5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div>
          <label
            className="mb-1 block text-[10.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            Release Name
          </label>
          <input
            type="text"
            value={releaseName}
            disabled={mode === "upgrade"}
            onChange={(e) => setReleaseName(e.target.value)}
            className="w-full rounded-md border px-2 py-1 text-[11.5px] outline-none disabled:opacity-60"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          />
        </div>
        <div>
          <label
            className="mb-1 block text-[10.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            Namespace
          </label>
          <input
            type="text"
            value={namespace}
            disabled={mode === "upgrade"}
            onChange={(e) => setNamespace(e.target.value)}
            className="w-full rounded-md border px-2 py-1 text-[11.5px] outline-none disabled:opacity-60"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          />
        </div>
        <div>
          <label
            className="mb-1 block text-[10.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            Chart
          </label>
          <input
            type="text"
            value={chart}
            onChange={(e) => setChart(e.target.value)}
            className="w-full rounded-md border px-2 py-1 text-[11.5px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          />
        </div>
        <div>
          <label
            className="mb-1 block text-[10.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            Version
          </label>
          {availableVersions.length > 0 ? (
            <select
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              className="w-full rounded-md border px-2 py-1 text-[11.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">Latest</option>
              {availableVersions.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          ) : (
            <input
              type="text"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              placeholder="留空使用默认版本"
              className="w-full rounded-md border px-2 py-1 text-[11.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          )}
        </div>
        <div>
          <label
            htmlFor="helm-repo-url-input"
            className="mb-1 block text-[10.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            Repo URL (可选)
          </label>
          <input
            id="helm-repo-url-input"
            type="text"
            value={repoUrl}
            onChange={(e) => setRepoUrl(e.target.value)}
            placeholder="https://charts.example.com"
            className="w-full rounded-md border px-2 py-1 text-[11.5px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          />
        </div>
      </div>

      <div
        className="flex flex-wrap items-center gap-4 border-b px-3 py-1.5 text-[11px]"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
          color: "var(--text-secondary)",
        }}
      >
        <span className="font-medium" style={{ color: "var(--text-muted)" }}>
          values.yaml
        </span>
        {mode === "install" ? (
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={createNamespace}
              onChange={(e) => setCreateNamespace(e.target.checked)}
            />
            <span>Create Namespace</span>
          </label>
        ) : (
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={reuseValues}
              onChange={(e) => setReuseValues(e.target.checked)}
            />
            <span>Reuse Values</span>
          </label>
        )}
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={wait}
            onChange={(e) => setWait(e.target.checked)}
          />
          <span>Wait</span>
        </label>
      </div>

      <textarea
        aria-label="Helm values.yaml"
        value={valuesYaml}
        onChange={(e) => setValuesYaml(e.target.value)}
        placeholder="# 输入自定义 values.yaml..."
        spellCheck={false}
        className="min-h-0 flex-1 resize-none border-0 p-3 font-mono text-[12px] leading-relaxed outline-none select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          color: "var(--text-primary)",
        }}
      />

      {diffPreview &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="cds-dialog-backdrop fixed inset-0 z-[80] flex items-center justify-center p-4"
            onMouseDown={(e) => {
              if (!submitting && e.target === e.currentTarget) {
                setDiffPreview(null);
              }
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Helm 升级 Diff 预览"
              className="cds-dialog-panel flex max-h-[85vh] w-[min(860px,94vw)] flex-col overflow-hidden rounded-2xl border"
              style={{
                backgroundColor: "var(--bg-elevated)",
                borderColor: "var(--border-machined)",
                boxShadow: "var(--shadow-modal)",
                color: "var(--text-primary)",
              }}
            >
              <div
                className="flex items-center justify-between gap-3 px-5 py-3.5"
                style={{ borderBottom: "1px solid var(--border-hairline)" }}
              >
                <div className="min-w-0">
                  <h3 className="text-[14.5px] font-semibold">
                    升级变更预览 (Helm Upgrade Diff)
                  </h3>
                  <p
                    className="mt-0.5 truncate font-mono text-[11.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {namespace}/{releaseName} · {chart}
                    {version ? `@${version}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <SegmentedControl
                    value={diffViewMode}
                    onChange={setDiffViewMode}
                    options={[
                      { value: "unified", label: "Unified Diff" },
                      { value: "raw", label: "Before / After" },
                    ]}
                    ariaLabel="Diff 视图模式"
                  />
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setDiffPreview(null)}
                    aria-label="关闭 Diff 预览"
                    className="cds-ghost-btn rounded-lg p-1"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <X className="size-4" />
                  </button>
                </div>
              </div>

              <div
                className="min-h-0 flex-1 overflow-auto p-4"
                style={{ backgroundColor: "var(--bg-code)" }}
              >
                {diffViewMode === "unified" ? (
                  <DiffLinesView
                    lines={diffPreviewLines}
                    emptyText="当前参数下 Manifest 无差异"
                  />
                ) : (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div
                      className="rounded-lg border p-2.5"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="mb-1.5 text-[11px] font-semibold"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Before Manifest
                      </div>
                      <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all select-text">
                        {diffPreview.beforeManifest || "# (空)"}
                      </pre>
                    </div>
                    <div
                      className="rounded-lg border p-2.5"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="mb-1.5 text-[11px] font-semibold"
                        style={{ color: "var(--text-muted)" }}
                      >
                        After Manifest
                      </div>
                      <pre className="font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all select-text">
                        {diffPreview.afterManifest || "# (空)"}
                      </pre>
                    </div>
                  </div>
                )}
              </div>

              <div
                className="flex items-center justify-end gap-2 px-5 py-3.5"
                style={{ borderTop: "1px solid var(--border-hairline)" }}
              >
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={submitting}
                  onClick={() => setDiffPreview(null)}
                >
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={submitting}
                  leftIcon={<Check className="size-3.5" />}
                  onClick={() => {
                    void executeSubmit().then((ok) => {
                      if (ok) {
                        setDiffPreview(null);
                      }
                    });
                  }}
                >
                  确认执行升级
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </form>
  );
}

export function HelmView({
  clusterId,
  namespaces = [],
  initialTab,
  onOpenHelmDockTab,
}: HelmViewProps) {
  const cluster = useK8sStore((s) =>
    s.clusters.find((c) => c.id === clusterId),
  );
  const helmRefreshSeq = useK8sStore((s) => s.helmRefreshSeq);
  const storeSubTab = useK8sStore((s) => s.helmInitialSubTab);
  const setStoreSubTab = useK8sStore((s) => s.setHelmInitialSubTab);
  const selectedStoreNamespaces = useK8sStore(
    (s) => s.selectedNamespacesByCluster[clusterId],
  );
  const setSelectedNamespaces = useK8sStore((s) => s.setSelectedNamespaces);
  const notifyHelmChanged = useK8sStore((s) => s.notifyHelmChanged);
  const clusterLabel = cluster?.alias || cluster?.name || clusterId;

  const [activeSubView, setActiveSubView] = useState<K8sHelmSubTab>(
    initialTab ?? storeSubTab,
  );
  const prevStoreSubTabRef = useRef<K8sHelmSubTab>(storeSubTab);

  useEffect(() => {
    if (initialTab !== undefined) {
      setActiveSubView(initialTab);
    }
  }, [initialTab]);

  useEffect(() => {
    if (storeSubTab !== prevStoreSubTabRef.current) {
      prevStoreSubTabRef.current = storeSubTab;
      setActiveSubView(storeSubTab);
    }
  }, [storeSubTab]);

  const handleSubViewChange = useCallback(
    (next: K8sHelmSubTab) => {
      setActiveSubView(next);
      prevStoreSubTabRef.current = next;
      setStoreSubTab(next);
    },
    [setStoreSubTab],
  );

  const storeDefaultNs =
    selectedStoreNamespaces && selectedStoreNamespaces.length === 1
      ? selectedStoreNamespaces[0]
      : "";
  const [selectedNs, setSelectedNs] = useState<string>(storeDefaultNs);

  useEffect(() => {
    setSelectedNs(storeDefaultNs);
  }, [clusterId, storeDefaultNs]);

  const [searchQuery, setSearchQuery] = useState("");
  const [releases, setReleases] = useState<K8sHelmRelease[]>([]);
  const [charts, setCharts] = useState<K8sHelmChart[]>([]);
  const [repos, setRepos] = useState<K8sHelmRepo[]>([]);
  const [reposLoaded, setReposLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  // Repositories CRUD state
  const [addRepoOpen, setAddRepoOpen] = useState(false);
  const [repoName, setRepoName] = useState("");
  const [repoUrlInput, setRepoUrlInput] = useState("");
  const [repoUsername, setRepoUsername] = useState("");
  const [repoPassword, setRepoPassword] = useState("");
  const [repoInsecureTls, setRepoInsecureTls] = useState(false);
  const [updatingRepos, setUpdatingRepos] = useState(false);
  const [confirmRemoveRepo, setConfirmRemoveRepo] =
    useState<K8sHelmRepo | null>(null);

  // Release Detail state
  const [drawerWidth, setDrawerWidth] = useState(480);
  const [selectedReleaseKey, setSelectedReleaseKey] = useState<string | null>(
    null,
  );
  const [releaseDetail, setReleaseDetail] =
    useState<K8sHelmReleaseDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailTab, setDetailTab] = useState<
    "values" | "manifest" | "notes" | "history"
  >("values");
  const [confirmUninstall, setConfirmUninstall] =
    useState<K8sHelmRelease | null>(null);
  const [confirmRollback, setConfirmRollback] = useState<{
    rel: K8sHelmReleaseDetail;
    revision: number;
  } | null>(null);
  const [rollingBackRev, setRollingBackRev] = useState<number | null>(null);

  // Revision-to-Revision Diff state
  const [compareFromRev, setCompareFromRev] = useState<number | null>(null);
  const [compareToRev, setCompareToRev] = useState<number | null>(null);
  const [revDiffLoading, setRevDiffLoading] = useState(false);
  const [revDiffError, setRevDiffError] = useState<string | null>(null);
  const [revDiffData, setRevDiffData] = useState<{
    from: K8sHelmRevisionDetail;
    to: K8sHelmRevisionDetail;
  } | null>(null);
  const [revDiffSection, setRevDiffSection] = useState<"manifest" | "values">(
    "manifest",
  );

  // Fallback inline dock modal when onOpenHelmDockTab is not supplied
  const [inlineDockPayload, setInlineDockPayload] =
    useState<HelmDockTriggerPayload | null>(null);

  const loadReleases = useCallback(async () => {
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.listHelmReleases) return;
    setLoading(true);
    setErrorText(null);
    try {
      const list = await k8sApi.listHelmReleases({
        clusterId,
        namespace: selectedNs || undefined,
      });
      setReleases(list);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "获取 Helm Releases 失败",
      );
    } finally {
      setLoading(false);
    }
  }, [clusterId, selectedNs]);

  const loadCharts = useCallback(async () => {
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.listHelmCharts) return;
    setLoading(true);
    setErrorText(null);
    try {
      const list = await k8sApi.listHelmCharts({
        clusterId,
        query: searchQuery.trim() || undefined,
      });
      setCharts(list);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "获取 Helm Charts 失败",
      );
    } finally {
      setLoading(false);
    }
  }, [clusterId, searchQuery]);

  const loadRepos = useCallback(async () => {
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.listHelmRepos) return;
    setLoading(true);
    setErrorText(null);
    try {
      const list = await k8sApi.listHelmRepos();
      setRepos(list);
      setReposLoaded(true);
    } catch (err) {
      setErrorText(
        err instanceof Error ? err.message : "获取 Helm 仓库列表失败",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeSubView === "releases") {
      void loadReleases();
    } else if (activeSubView === "charts") {
      void loadCharts();
    } else {
      void loadRepos();
    }
  }, [activeSubView, loadReleases, loadCharts, loadRepos, helmRefreshSeq]);

  const openReleaseDetail = useCallback(
    async (rel: K8sHelmRelease) => {
      const key = `${rel.namespace}/${rel.name}`;
      setSelectedReleaseKey(key);
      setRevDiffData(null);
      setRevDiffError(null);
      const k8sApi = getNavisApi().k8s;
      if (!k8sApi?.getHelmReleaseDetail) return;
      setDetailLoading(true);
      try {
        const detail = await k8sApi.getHelmReleaseDetail({
          clusterId,
          releaseName: rel.name,
          namespace: rel.namespace,
        });
        setReleaseDetail(detail);
        const sortedRevs = [...detail.history]
          .map((h) => h.revision)
          .sort((a, b) => b - a);
        if (sortedRevs.length >= 2) {
          setCompareToRev(sortedRevs[0]);
          setCompareFromRev(sortedRevs[1]);
        } else if (sortedRevs.length === 1) {
          setCompareToRev(sortedRevs[0]);
          setCompareFromRev(sortedRevs[0]);
        } else {
          setCompareToRev(null);
          setCompareFromRev(null);
        }
      } catch (err) {
        setErrorText(
          err instanceof Error ? err.message : "获取 Release 详情失败",
        );
      } finally {
        setDetailLoading(false);
      }
    },
    [clusterId],
  );

  const handleCompareRevisions = useCallback(
    async (fromRev: number, toRev: number) => {
      if (!releaseDetail) return;
      const k8sApi = getNavisApi().k8s;
      if (!k8sApi?.getHelmRevisionDetail) return;
      setCompareFromRev(fromRev);
      setCompareToRev(toRev);
      setRevDiffLoading(true);
      setRevDiffError(null);
      try {
        const [fromDetail, toDetail] = await Promise.all([
          k8sApi.getHelmRevisionDetail({
            clusterId,
            releaseName: releaseDetail.name,
            namespace: releaseDetail.namespace,
            revision: fromRev,
          }),
          k8sApi.getHelmRevisionDetail({
            clusterId,
            releaseName: releaseDetail.name,
            namespace: releaseDetail.namespace,
            revision: toRev,
          }),
        ]);
        setRevDiffData({ from: fromDetail, to: toDetail });
      } catch (err) {
        setRevDiffError(parseK8sError(err).message);
      } finally {
        setRevDiffLoading(false);
      }
    },
    [clusterId, releaseDetail],
  );

  const handleOpenAddRepo = () => {
    setRepoName("");
    setRepoUrlInput("");
    setRepoUsername("");
    setRepoPassword("");
    setRepoInsecureTls(false);
    setAddRepoOpen(true);
  };

  const handleAddRepoSubmit = async () => {
    const trimmedName = repoName.trim();
    const trimmedUrl = repoUrlInput.trim();
    if (!trimmedName || !trimmedUrl) {
      return { ok: false, error: "请填写仓库名称与 URL" };
    }
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.addHelmRepo) {
      return { ok: false, error: "Helm 仓库通道尚未就绪" };
    }
    try {
      await navisToast.runAsync(
        `navis:helm:repo:add:${trimmedName}`,
        `正在添加 Helm 仓库 ${trimmedName}…`,
        () =>
          k8sApi.addHelmRepo({
            name: trimmedName,
            url: trimmedUrl,
            username: repoUsername.trim() || undefined,
            password: repoPassword || undefined,
            insecureSkipTls: repoInsecureTls || undefined,
          }),
        {
          onSuccess: (added) => ({
            title: "已添加 Helm 仓库",
            opts: { description: `${added.name} (${added.url})` },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            return { title: parsed.title, opts: { description: parsed.message } };
          },
        },
      );
      await loadRepos();
      notifyHelmChanged();
      return { ok: true };
    } catch (err) {
      const parsed = parseK8sError(err);
      return { ok: false, error: parsed.message };
    }
  };

  const handleUpdateAllRepos = async () => {
    const k8sApi = getNavisApi().k8s;
    const toastId = "navis:helm:repo:update";
    if (!k8sApi?.updateHelmRepos) {
      navisToast.error("更新仓库索引失败", {
        id: toastId,
        description: "Helm 仓库通道尚未就绪",
      });
      return;
    }
    setUpdatingRepos(true);
    navisToast.loading("正在更新全部 Helm 仓库索引…", { id: toastId });
    try {
      const res = await k8sApi.updateHelmRepos();
      const errCount = res.errors ? Object.keys(res.errors).length : 0;
      if (res.ok && errCount === 0) {
        navisToast.success("Helm 仓库索引已更新", {
          id: toastId,
          description:
            res.updated.length > 0
              ? `已更新 ${res.updated.length} 个仓库：${res.updated.join(", ")}`
              : "所有仓库均已是最新索引",
        });
      } else {
        const firstErr = res.errors
          ? Object.entries(res.errors)
              .map(([k, v]) => `${k}: ${v}`)
              .join("; ")
          : "部分仓库更新失败";
        if (res.updated.length > 0) {
          navisToast.warning("Helm 仓库索引更新存在异常", {
            id: toastId,
            description: firstErr,
          });
        } else {
          navisToast.error("Helm 仓库索引更新存在异常", {
            id: toastId,
            description: firstErr,
          });
        }
      }
      await loadRepos();
      notifyHelmChanged();
    } catch (err) {
      const parsed = parseK8sError(err);
      navisToast.error(parsed.title, {
        id: toastId,
        description: parsed.message,
      });
    } finally {
      setUpdatingRepos(false);
    }
  };

  const handleConfirmRemoveRepo = async () => {
    if (!confirmRemoveRepo) return { ok: true };
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.removeHelmRepo) {
      return { ok: false, error: "Helm 仓库通道尚未就绪" };
    }
    const repoNameToRemove = confirmRemoveRepo.name;
    try {
      await navisToast.runAsync(
        `navis:helm:repo:remove:${repoNameToRemove}`,
        `正在移除仓库 ${repoNameToRemove}…`,
        () => k8sApi.removeHelmRepo({ name: repoNameToRemove }),
        {
          onSuccess: () => ({
            title: "已移除 Helm 仓库",
            opts: { description: repoNameToRemove },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            return { title: parsed.title, opts: { description: parsed.message } };
          },
        },
      );
      await loadRepos();
      notifyHelmChanged();
      return { ok: true };
    } catch (err) {
      const parsed = parseK8sError(err);
      return { ok: false, error: parsed.message };
    }
  };

  const triggerDockAction = (payload: HelmDockTriggerPayload) => {
    if (onOpenHelmDockTab) {
      onOpenHelmDockTab(payload);
    } else {
      setInlineDockPayload(payload);
    }
  };

  const handleConfirmRollback = async () => {
    if (!confirmRollback) return { ok: true };
    const { rel, revision } = confirmRollback;
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.rollbackHelmRelease) {
      return { ok: false, error: "Helm 回滚通道尚未就绪" };
    }
    setRollingBackRev(revision);
    setErrorText(null);
    const toastId = `navis:helm:rollback:${clusterId}:${rel.namespace}:${rel.name}`;
    try {
      await navisToast.runAsync(
        toastId,
        `正在回滚 ${rel.name} 至 Rev #${revision}…`,
        () =>
          k8sApi.rollbackHelmRelease({
            clusterId,
            releaseName: rel.name,
            namespace: rel.namespace,
            revision,
            wait: false,
          }),
        {
          onSuccess: () => ({
            title: "Helm 回滚成功",
            opts: {
              description: `${rel.name} 已回滚至 Rev #${revision}`,
              duration: 4500,
            },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            setErrorText(parsed.message);
            return {
              title: parsed.title,
              opts: {
                description: parsed.message,
                action: buildHelmFailureToastAction({
                  clusterId,
                  clusterLabel,
                  action: "helm_rollback",
                  releaseName: rel.name,
                  namespace: rel.namespace,
                  revision,
                  status: rel.status,
                  chart: rel.chart,
                  notes: rel.notes || undefined,
                  parsed,
                }),
              },
            };
          },
        },
      );
      await loadReleases();
      await openReleaseDetail(rel);
      return { ok: true };
    } catch (err) {
      const parsed = parseK8sError(err);
      return { ok: false, error: parsed.message };
    } finally {
      setRollingBackRev(null);
    }
  };

  const handleConfirmUninstall = async () => {
    if (!confirmUninstall) return { ok: true };
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.uninstallHelmRelease) {
      return { ok: false, error: "Helm 卸载通道尚未就绪" };
    }
    const target = confirmUninstall;
    setErrorText(null);
    const toastId = `navis:helm:uninstall:${clusterId}:${target.namespace}:${target.name}`;
    try {
      await navisToast.runAsync(
        toastId,
        `正在卸载 ${target.name}…`,
        () =>
          k8sApi.uninstallHelmRelease({
            clusterId,
            releaseName: target.name,
            namespace: target.namespace,
          }),
        {
          onSuccess: () => ({
            title: "Helm Release 已卸载",
            opts: {
              description: `${target.namespace}/${target.name}`,
              duration: 4500,
            },
          }),
          onError: (err) => {
            const parsed = parseK8sError(err);
            setErrorText(parsed.message);
            const activeDetail =
              releaseDetail &&
              releaseDetail.name === target.name &&
              releaseDetail.namespace === target.namespace
                ? releaseDetail
                : null;
            return {
              title: parsed.title,
              opts: {
                description: parsed.message,
                action: buildHelmFailureToastAction({
                  clusterId,
                  clusterLabel,
                  action: "helm_uninstall",
                  releaseName: target.name,
                  namespace: target.namespace,
                  revision: target.revision,
                  status: target.status,
                  chart: target.chart,
                  notes: activeDetail?.notes || undefined,
                  parsed,
                }),
              },
            };
          },
        },
      );
      if (selectedReleaseKey === `${target.namespace}/${target.name}`) {
        setSelectedReleaseKey(null);
        setReleaseDetail(null);
      }
      await loadReleases();
      return { ok: true };
    } catch (err) {
      const parsed = parseK8sError(err);
      return { ok: false, error: parsed.message };
    }
  };

  const filteredReleases = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return releases;
    return releases.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.namespace.toLowerCase().includes(q) ||
        r.chart.toLowerCase().includes(q) ||
        r.status.toLowerCase().includes(q),
    );
  }, [releases, searchQuery]);

  const filteredCharts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return charts;
    return charts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.repo.toLowerCase().includes(q) ||
        (c.description ?? "").toLowerCase().includes(q),
    );
  }, [charts, searchQuery]);

  const filteredRepos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return repos;
    return repos.filter(
      (r) =>
        r.name.toLowerCase().includes(q) || r.url.toLowerCase().includes(q),
    );
  }, [repos, searchQuery]);

  const sortedHistoryDesc = useMemo(() => {
    if (!releaseDetail) return [];
    return [...releaseDetail.history].sort((a, b) => b.revision - a.revision);
  }, [releaseDetail]);

  const revDiffLines = useMemo(() => {
    if (!revDiffData) return [];
    if (revDiffSection === "manifest") {
      return computeLineDiff(
        revDiffData.from.manifest ?? "",
        revDiffData.to.manifest ?? "",
      );
    }
    return computeLineDiff(
      revDiffData.from.valuesYaml ?? "",
      revDiffData.to.valuesYaml ?? "",
    );
  }, [revDiffData, revDiffSection]);

  return (
    <div
      className="relative flex h-full flex-col"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Top Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <Package className="size-4" style={{ color: "var(--accent)" }} />
            <h2
              className="text-[13.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              Helm
            </h2>
          </div>

          <SegmentedControl
            value={activeSubView}
            onChange={handleSubViewChange}
            options={[
              { value: "releases", label: "Releases", badge: releases.length },
              { value: "charts", label: "Charts", badge: charts.length },
              {
                value: "repos",
                label: "Repositories",
                badge: reposLoaded ? repos.length : undefined,
              },
            ]}
            ariaLabel="Helm 视图切换"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeSubView === "releases" && (
            <select
              value={selectedNs}
              onChange={(e) => {
                const next = e.target.value;
                setSelectedNs(next);
                setSelectedNamespaces(clusterId, next ? [next] : []);
              }}
              aria-label="筛选 Namespace"
              className="rounded-lg border px-2 py-1 text-[11.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <option value="">All namespaces</option>
              {namespaces.map((ns) => (
                <option key={ns} value={ns}>
                  {ns}
                </option>
              ))}
            </select>
          )}

          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                activeSubView === "releases"
                  ? "过滤 Release / Chart…"
                  : activeSubView === "charts"
                    ? "搜索 Chart…"
                    : "过滤仓库名称 / URL…"
              }
              className="w-48 rounded-lg border py-1 pr-2.5 pl-8 text-[11.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          {activeSubView === "repos" ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                loading={updatingRepos}
                leftIcon={
                  <RefreshCw
                    className={cn("size-3.5", updatingRepos && "animate-spin")}
                  />
                }
                onClick={() => void handleUpdateAllRepos()}
              >
                更新全部索引
              </Button>
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Plus className="size-3.5" />}
                onClick={handleOpenAddRepo}
              >
                + 添加仓库
              </Button>
            </>
          ) : (
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Plus className="size-3.5" />}
              onClick={() =>
                triggerDockAction({
                  mode: "install",
                  clusterId,
                  chart: "",
                  namespace: selectedNs || "default",
                })
              }
            >
              Install Chart
            </Button>
          )}

          <IconButton
            size="sm"
            variant="ghost"
            aria-label="刷新"
            title="刷新"
            disabled={loading}
            onClick={() =>
              void (activeSubView === "releases"
                ? loadReleases()
                : activeSubView === "charts"
                  ? loadCharts()
                  : loadRepos())
            }
            icon={<RefreshCw className={cn("size-3.5", loading && "animate-spin")} />}
          />
        </div>
      </div>

      {errorText && (
        <div
          className="border-b px-4 py-1.5 text-[11.5px]"
          style={{
            backgroundColor: "var(--danger-soft)",
            borderColor: "var(--border-subtle)",
            color: "var(--danger)",
          }}
        >
          {errorText}
        </div>
      )}

      {/* Main Split Content */}
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-auto">
          {errorText && activeSubView === "releases" && releases.length === 0 ? (
            <ErrorState
              title="获取 Helm Releases 失败"
              message={errorText}
              onRetry={() => void loadReleases()}
            />
          ) : activeSubView === "releases" ? (
            filteredReleases.length === 0 ? (
              <EmptyState
                icon={<Package className="size-5" />}
                title="暂无 Helm Releases"
                description="当前集群或命名空间下尚未部署任何 Helm Release。"
              />
            ) : (
              <table className="w-full border-collapse text-left text-[12px]">
                <thead>
                  <tr
                    className="sticky top-0 z-10 border-b text-[11px] font-medium"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-muted)",
                    }}
                  >
                    <th className="px-3 py-2">Name</th>
                    <th className="px-3 py-2">Namespace</th>
                    <th className="px-3 py-2">Revision</th>
                    <th className="px-3 py-2">Chart</th>
                    <th className="px-3 py-2">App Version</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Updated</th>
                    <th className="px-3 py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredReleases.map((rel) => {
                    const key = `${rel.namespace}/${rel.name}`;
                    const isSelected = selectedReleaseKey === key;
                    const badge = getReleaseStatusBadge(rel.status);
                    return (
                      <tr
                        key={key}
                        onClick={() => void openReleaseDetail(rel)}
                        className="navis-row-hover cursor-pointer border-b"
                        style={{
                          borderColor: "var(--border-hairline)",
                          backgroundColor: isSelected
                            ? "var(--bg-active)"
                            : undefined,
                        }}
                      >
                        <td
                          className="px-3 py-2 font-medium"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {rel.name}
                        </td>
                        <td
                          className="px-3 py-2 font-mono text-[11.5px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {rel.namespace}
                        </td>
                        <td
                          className="px-3 py-2 font-mono tabular-nums"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {rel.revision}
                        </td>
                        <td
                          className="px-3 py-2 font-mono text-[11.5px]"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {rel.chart}-{rel.chartVersion}
                        </td>
                        <td
                          className="px-3 py-2 font-mono text-[11.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {rel.appVersion ?? "--"}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className="inline-block rounded-md px-1.5 py-0.5 text-[11px] font-medium"
                            style={{ backgroundColor: badge.bg, color: badge.fg }}
                          >
                            {rel.status}
                          </span>
                        </td>
                        <td
                          className="px-3 py-2 text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {formatShortTime(rel.updated)}
                        </td>
                        <td
                          className="px-3 py-2 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                triggerDockAction({
                                  mode: "upgrade",
                                  clusterId,
                                  chart: rel.chart,
                                  version: rel.chartVersion,
                                  releaseName: rel.name,
                                  namespace: rel.namespace,
                                })
                              }
                              className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
                              style={{ borderColor: "var(--border-subtle)" }}
                              title="在 Bottom Dock 中升级"
                            >
                              <ArrowUpCircle className="size-3" />
                              <span>Upgrade</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmUninstall(rel)}
                              className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
                              style={{
                                borderColor: "var(--border-subtle)",
                                color: "var(--danger)",
                              }}
                              title="卸载 Release"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          ) : activeSubView === "charts" ? (
            filteredCharts.length === 0 ? (
              <div
                className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center"
                style={{ color: "var(--text-muted)" }}
              >
                <Package className="size-8 opacity-40" />
                <p
                  className="text-[13px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  未发现本地已配置的 Helm Charts
                </p>
                <p className="text-[11.5px]">
                  你也可以点击「Install Chart」直接输入 OCI/Repo Chart 地址进行安装。
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 lg:grid-cols-3">
                {filteredCharts.map((c) => (
                  <div
                    key={`${c.repo}/${c.name}:${c.version}`}
                    className="flex flex-col justify-between gap-3 rounded-xl border p-3.5"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div
                            className="truncate text-[13px] font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {c.name}
                          </div>
                          <div
                            className="truncate text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {c.repo}
                          </div>
                        </div>
                        <span
                          className="shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[10.5px]"
                          style={{
                            backgroundColor: "var(--accent-soft)",
                            color: "var(--accent)",
                          }}
                        >
                          {c.version}
                        </span>
                      </div>
                      {c.description && (
                        <p
                          className="line-clamp-2 text-[11.5px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {c.description}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <span
                        className="font-mono text-[10.5px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        App {c.appVersion ?? "--"}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          triggerDockAction({
                            mode: "install",
                            clusterId,
                            chart: `${c.repo}/${c.name}`,
                            version: c.version,
                            versions: c.versions,
                            namespace: selectedNs || "default",
                          })
                        }
                        className="navis-accent-btn rounded-md px-2.5 py-1 text-[11px] font-medium"
                      >
                        Install in Dock
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : filteredRepos.length === 0 ? (
            <EmptyState
              icon={<Database className="size-5" />}
              title="暂无 Helm Repositories"
              description="添加 Helm Chart 仓库（如 bitnami、ingress-nginx）后即可搜索并安装 Chart。"
              action={
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Plus className="size-3.5" />}
                  onClick={handleOpenAddRepo}
                >
                  + 添加仓库
                </Button>
              }
            />
          ) : (
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr
                  className="sticky top-0 z-10 border-b text-[11px] font-medium"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-muted)",
                  }}
                >
                  <th className="px-4 py-2">Name</th>
                  <th className="px-4 py-2">URL</th>
                  <th className="px-4 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRepos.map((repo) => (
                  <tr
                    key={repo.name}
                    className="navis-row-hover border-b"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    <td
                      className="px-4 py-2.5 font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {repo.name}
                    </td>
                    <td
                      className="px-4 py-2.5 font-mono text-[11.5px] select-text"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {repo.url}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Button
                        size="xs"
                        variant="danger-ghost"
                        leftIcon={<Trash2 className="size-3" />}
                        onClick={() => setConfirmRemoveRepo(repo)}
                      >
                        移除
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* Release Detail Drawer */}
        {selectedReleaseKey && activeSubView === "releases" && (
          <>
            <SplitHandle
              orientation="vertical"
              ariaLabel="调整 Release 详情面板宽度"
              onResizeDelta={(delta) =>
                setDrawerWidth((w) => Math.max(320, Math.min(820, w - delta)))
              }
              onReset={() => setDrawerWidth(480)}
            />
            <div
              className="cds-side-panel-in flex max-w-[65%] shrink-0 flex-col"
              style={{
                width: `${drawerWidth}px`,
                backgroundColor: "var(--bg-elevated)",
              }}
            >
            <div
              className="flex items-center justify-between gap-2 border-b px-4 py-2.5"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <div className="min-w-0">
                <h3
                  className="truncate text-[13px] font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {releaseDetail?.name ?? selectedReleaseKey}
                </h3>
                {releaseDetail && (
                  <p
                    className="truncate text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    ns:{releaseDetail.namespace} · rev {releaseDetail.revision}{" "}
                    · {releaseDetail.chart}-{releaseDetail.chartVersion}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1">
                {releaseDetail && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        triggerDockAction({
                          mode: "upgrade",
                          clusterId,
                          chart: releaseDetail.chart,
                          version: releaseDetail.chartVersion,
                          releaseName: releaseDetail.name,
                          namespace: releaseDetail.namespace,
                          valuesYaml: releaseDetail.valuesYaml,
                        })
                      }
                      className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
                      style={{
                        borderColor: "var(--border-subtle)",
                        color: "var(--accent)",
                      }}
                    >
                      <ArrowUpCircle className="size-3" />
                      <span>Upgrade</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmUninstall(releaseDetail)}
                      className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11px]"
                      style={{
                        borderColor: "var(--border-subtle)",
                        color: "var(--danger)",
                      }}
                    >
                      <Trash2 className="size-3" />
                      <span>Uninstall</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedReleaseKey(null);
                    setReleaseDetail(null);
                  }}
                  className="cds-ghost-btn flex size-7 items-center justify-center rounded-md"
                  aria-label="关闭 Release 详情"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            <div
              className="flex items-center border-b px-3 py-1.5"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <SegmentedControl
                value={detailTab}
                onChange={setDetailTab}
                options={[
                  { value: "values", label: "Values" },
                  { value: "manifest", label: "Manifest" },
                  { value: "notes", label: "Notes" },
                  { value: "history", label: "History" },
                ]}
                ariaLabel="Release 详情标签"
              />
            </div>

            <div
              className="min-h-0 flex-1 overflow-auto p-3"
              style={{ backgroundColor: "var(--bg-code)" }}
            >
              {detailLoading ? (
                <div
                  className="flex h-full items-center justify-center gap-2 text-[12px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Loader2 className="size-4 animate-spin" />
                  <span>正在加载 Release 详情…</span>
                </div>
              ) : !releaseDetail ? null : detailTab === "values" ? (
                <pre className="font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all select-text">
                  {releaseDetail.valuesYaml || "# 无用户覆盖 Values"}
                </pre>
              ) : detailTab === "manifest" ? (
                <pre className="font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all select-text">
                  {releaseDetail.manifest || "# 空 Manifest"}
                </pre>
              ) : detailTab === "notes" ? (
                <pre className="font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap break-all select-text">
                  {releaseDetail.notes || "无 Release Notes"}
                </pre>
              ) : (
                <div className="space-y-3">
                  {sortedHistoryDesc.length >= 2 && (
                    <div
                      className="flex flex-wrap items-center gap-2 rounded-lg border px-2.5 py-2"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <span
                        className="text-[11px] font-medium"
                        style={{ color: "var(--text-muted)" }}
                      >
                        版本对比
                      </span>
                      <select
                        aria-label="基准版本"
                        value={compareFromRev ?? ""}
                        onChange={(e) =>
                          setCompareFromRev(Number.parseInt(e.target.value, 10))
                        }
                        className="rounded border px-1.5 py-0.5 font-mono text-[11px] outline-none"
                        style={{
                          backgroundColor: "var(--bg-canvas)",
                          borderColor: "var(--border-default)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {sortedHistoryDesc.map((h) => (
                          <option key={h.revision} value={h.revision}>
                            Rev #{h.revision}
                          </option>
                        ))}
                      </select>
                      <span
                        className="text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        →
                      </span>
                      <select
                        aria-label="目标版本"
                        value={compareToRev ?? ""}
                        onChange={(e) =>
                          setCompareToRev(Number.parseInt(e.target.value, 10))
                        }
                        className="rounded border px-1.5 py-0.5 font-mono text-[11px] outline-none"
                        style={{
                          backgroundColor: "var(--bg-canvas)",
                          borderColor: "var(--border-default)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {sortedHistoryDesc.map((h) => (
                          <option key={h.revision} value={h.revision}>
                            Rev #{h.revision}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="xs"
                        variant="secondary"
                        loading={revDiffLoading}
                        disabled={
                          compareFromRev === null ||
                          compareToRev === null ||
                          compareFromRev === compareToRev
                        }
                        leftIcon={<GitCompare className="size-3" />}
                        onClick={() => {
                          if (compareFromRev !== null && compareToRev !== null) {
                            void handleCompareRevisions(
                              compareFromRev,
                              compareToRev,
                            );
                          }
                        }}
                      >
                        对比
                      </Button>
                    </div>
                  )}

                  {revDiffError && (
                    <div
                      className="rounded-lg border px-2.5 py-1.5 text-[11.5px]"
                      style={{
                        backgroundColor: "var(--danger-soft)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--danger)",
                      }}
                    >
                      {revDiffError}
                    </div>
                  )}

                  {(revDiffLoading || revDiffData) && (
                    <div
                      className="overflow-hidden rounded-lg border"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 border-b px-2.5 py-1.5"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11.5px] font-semibold">
                            Rev #{compareFromRev} → Rev #{compareToRev}
                          </span>
                          <SegmentedControl
                            value={revDiffSection}
                            onChange={setRevDiffSection}
                            options={[
                              { value: "manifest", label: "Manifest" },
                              { value: "values", label: "Values" },
                            ]}
                            ariaLabel="版本对比内容"
                          />
                        </div>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          aria-label="关闭版本对比"
                          onClick={() => setRevDiffData(null)}
                          icon={<X className="size-3.5" />}
                        />
                      </div>
                      <div
                        className="max-h-72 overflow-auto p-2.5"
                        style={{ backgroundColor: "var(--bg-code)" }}
                      >
                        {revDiffLoading ? (
                          <div
                            className="flex items-center justify-center gap-2 py-6 text-[11.5px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <Loader2 className="size-3.5 animate-spin" />
                            <span>正在加载版本对比…</span>
                          </div>
                        ) : (
                          <DiffLinesView
                            lines={revDiffLines}
                            emptyText={
                              revDiffSection === "manifest"
                                ? "两个版本 Manifest 无差异"
                                : "两个版本 Values 无差异"
                            }
                          />
                        )}
                      </div>
                    </div>
                  )}

                  {sortedHistoryDesc.length === 0 ? (
                    <div
                      className="py-8 text-center text-[12px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      暂无历史版本
                    </div>
                  ) : (
                    sortedHistoryDesc.map((rev) => {
                      const isCurrent = rev.revision === releaseDetail.revision;
                      const badge = getReleaseStatusBadge(rev.status);
                      const prevRevision = sortedHistoryDesc.find(
                        (h) => h.revision < rev.revision,
                      );
                      return (
                        <div
                          key={rev.revision}
                          className="flex items-center justify-between gap-2 rounded-lg border p-2.5"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 text-[12px]">
                              <History
                                className="size-3.5"
                                style={{ color: "var(--text-muted)" }}
                              />
                              <span className="font-mono font-semibold">
                                Rev #{rev.revision}
                              </span>
                              <span
                                className="rounded px-1.5 py-0.5 text-[10.5px] font-medium"
                                style={{
                                  backgroundColor: badge.bg,
                                  color: badge.fg,
                                }}
                              >
                                {rev.status}
                              </span>
                            </div>
                            <div
                              className="truncate text-[11px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {rev.chart}-{rev.chartVersion} ·{" "}
                              {formatShortTime(rev.updated)}
                            </div>
                            {rev.description && (
                              <div
                                className="truncate text-[10.5px]"
                                style={{ color: "var(--text-muted)" }}
                              >
                                {rev.description}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {prevRevision && (
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() =>
                                  void handleCompareRevisions(
                                    prevRevision.revision,
                                    rev.revision,
                                  )
                                }
                                leftIcon={<GitCompare className="size-3" />}
                              >
                                对比上一版本
                              </Button>
                            )}
                            {!isCurrent && (
                              <Button
                                size="xs"
                                variant="secondary"
                                loading={rollingBackRev === rev.revision}
                                onClick={() =>
                                  setConfirmRollback({
                                    rel: releaseDetail,
                                    revision: rev.revision,
                                  })
                                }
                                leftIcon={<RotateCcw className="size-3" />}
                              >
                                Rollback
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>
            </div>
          </>
        )}
      </div>

      {/* Inline Install/Upgrade Fallback Dialog if no Dock handler wired */}
      {inlineDockPayload && (
        <div
          role="dialog"
          aria-modal="true"
          className="cds-dialog-backdrop fixed inset-0 z-[80] flex items-center justify-center p-6"
        >
          <div
            className="cds-dialog-panel h-[70vh] w-[min(780px,92vw)] overflow-hidden rounded-2xl border"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-machined)",
              boxShadow: "var(--shadow-modal)",
            }}
          >
            <HelmInstallUpgradeTab
              clusterId={inlineDockPayload.clusterId}
              mode={inlineDockPayload.mode}
              initialChart={inlineDockPayload.chart}
              initialVersion={inlineDockPayload.version}
              availableVersions={inlineDockPayload.versions}
              initialReleaseName={inlineDockPayload.releaseName}
              initialNamespace={inlineDockPayload.namespace}
              initialValuesYaml={inlineDockPayload.valuesYaml}
              onSuccess={() => {
                void loadReleases();
              }}
              onClose={() => setInlineDockPayload(null)}
            />
          </div>
        </div>
      )}

      {/* L1: Rollback Confirmation Dialog */}
      <ConfirmDialog
        open={confirmRollback !== null}
        onClose={() => setConfirmRollback(null)}
        onConfirm={handleConfirmRollback}
        tone="warning"
        title="确认回滚 Helm Release"
        target={
          confirmRollback
            ? {
                cluster: clusterLabel,
                namespace: confirmRollback.rel.namespace,
                kind: "HelmRelease",
                name: confirmRollback.rel.name,
              }
            : undefined
        }
        impactNote={
          confirmRollback
            ? `将把 ${confirmRollback.rel.name} 从 Rev #${confirmRollback.rel.revision} 回滚至 Rev #${confirmRollback.revision}，可能触发关联工作负载重建。`
            : undefined
        }
        confirmLabel="确认回滚"
      />

      {/* L3: Uninstall Confirmation Dialog */}
      <ConfirmDialog
        open={confirmUninstall !== null}
        onClose={() => setConfirmUninstall(null)}
        onConfirm={handleConfirmUninstall}
        tone="danger"
        title="确认卸载 Helm Release？"
        target={
          confirmUninstall
            ? {
                cluster: clusterLabel,
                namespace: confirmUninstall.namespace,
                kind: "HelmRelease",
                name: confirmUninstall.name,
              }
            : undefined
        }
        impactNote={
          confirmUninstall
            ? `即将从命名空间 ${confirmUninstall.namespace} 卸载 ${confirmUninstall.name}（当前 Revision ${confirmUninstall.revision}），该操作将删除对应 Release 管理的所有资源。`
            : undefined
        }
        confirmPhrase={
          confirmUninstall && isProdCluster(cluster)
            ? confirmUninstall.name
            : undefined
        }
        confirmLabel="确认卸载"
      />

      {/* Add Helm Repository FormDialog */}
      <FormDialog
        open={addRepoOpen}
        onClose={() => setAddRepoOpen(false)}
        onSubmit={handleAddRepoSubmit}
        title="添加 Helm 仓库"
        subtitle="配置用于搜索和安装 Chart 的 Helm Repository"
        icon={<Database className="size-4" style={{ color: "var(--accent)" }} />}
        submitLabel="添加仓库"
      >
        <div className="space-y-3">
          <div>
            <label
              htmlFor="helm-add-repo-name"
              className="mb-1 block text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              仓库名称 *
            </label>
            <input
              id="helm-add-repo-name"
              type="text"
              value={repoName}
              onChange={(e) => setRepoName(e.target.value)}
              placeholder="例如 bitnami"
              className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </div>
          <div>
            <label
              htmlFor="helm-add-repo-url"
              className="mb-1 block text-[11.5px] font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              仓库 URL *
            </label>
            <input
              id="helm-add-repo-url"
              type="text"
              value={repoUrlInput}
              onChange={(e) => setRepoUrlInput(e.target.value)}
              placeholder="https://charts.bitnami.com/bitnami"
              className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="helm-add-repo-user"
                className="mb-1 block text-[11.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                用户名 (可选)
              </label>
              <input
                id="helm-add-repo-user"
                type="text"
                value={repoUsername}
                onChange={(e) => setRepoUsername(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
            <div>
              <label
                htmlFor="helm-add-repo-pass"
                className="mb-1 block text-[11.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                密码 (可选)
              </label>
              <input
                id="helm-add-repo-pass"
                type="password"
                value={repoPassword}
                onChange={(e) => setRepoPassword(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
            </div>
          </div>
          <label
            className="flex items-center gap-2 text-[12px]"
            style={{ color: "var(--text-secondary)" }}
          >
            <input
              type="checkbox"
              checked={repoInsecureTls}
              onChange={(e) => setRepoInsecureTls(e.target.checked)}
            />
            <span>跳过 TLS 证书校验 (InsecureSkipTLS)</span>
          </label>
        </div>
      </FormDialog>

      {/* L3: Remove Helm Repository Confirmation Dialog */}
      <ConfirmDialog
        open={confirmRemoveRepo !== null}
        onClose={() => setConfirmRemoveRepo(null)}
        onConfirm={handleConfirmRemoveRepo}
        tone="danger"
        title="确认移除 Helm 仓库？"
        target={
          confirmRemoveRepo
            ? {
                kind: "HelmRepository",
                name: confirmRemoveRepo.name,
              }
            : undefined
        }
        impactNote={
          confirmRemoveRepo
            ? `移除仓库 ${confirmRemoveRepo.name} (${confirmRemoveRepo.url}) 后，本地索引中来自该仓库的 Chart 将不可见（不会影响已部署的 Release）。`
            : undefined
        }
        confirmLabel="确认移除"
      />
    </div>
  );
}
