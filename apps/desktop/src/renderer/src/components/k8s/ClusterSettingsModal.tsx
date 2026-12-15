import type { K8sKubeconfigSource } from "@navis/ipc-contract";
import {
  AlertTriangle,
  CheckCircle2,
  FileCode2,
  FilePlus2,
  FolderPlus,
  RefreshCw,
  Settings,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  CLUSTER_ACCENT_PALETTE,
  resolveClusterAccent,
} from "../../lib/k8sTheme";
import { getNavisApi } from "../../lib/navisClient";
import { cn } from "../../lib/utils";
import { useK8sStore } from "../../store/useK8sStore";
import { useToastStore } from "../../store/useToastStore";
import {
  Button,
  ConfirmDialog,
  FormDialog,
  IconButton,
  SegmentedControl,
  type SegmentedControlOption,
} from "../ui";

export interface ClusterSettingsModalProps {
  clusterId?: string | null;
  open?: boolean;
  onClose?: () => void;
}

type SettingsTab = "cluster" | "sources";

export function ClusterSettingsModal({
  clusterId: clusterIdProp,
  open: openProp,
  onClose,
}: ClusterSettingsModalProps) {
  const storeOpen = useK8sStore((s) => s.clusterSettingsOpen);
  const storeClusterId = useK8sStore((s) => s.clusterSettingsClusterId);
  const closeClusterSettings = useK8sStore((s) => s.closeClusterSettings);
  const clusters = useK8sStore((s) => s.clusters);
  const kubeconfigSources = useK8sStore((s) => s.kubeconfigSources);
  const updateClusterPrefs = useK8sStore((s) => s.updateClusterPrefs);
  const addKubeconfigSource = useK8sStore((s) => s.addKubeconfigSource);
  const removeKubeconfigSource = useK8sStore((s) => s.removeKubeconfigSource);
  const rescanKubeconfigSources = useK8sStore(
    (s) => s.rescanKubeconfigSources,
  );
  const importKubeconfigYaml = useK8sStore((s) => s.importKubeconfigYaml);

  const open = openProp ?? storeOpen;
  const close = onClose ?? closeClusterSettings;
  const targetClusterId =
    clusterIdProp !== undefined ? clusterIdProp : storeClusterId;
  const cluster = clusters.find((c) => c.id === targetClusterId) ?? null;

  const [tab, setTab] = useState<SettingsTab>(cluster ? "cluster" : "sources");

  // Cluster preferences form state
  const [alias, setAlias] = useState("");
  const [colorAccent, setColorAccent] = useState(
    CLUSTER_ACCENT_PALETTE[0].hex,
  );
  const [pinned, setPinned] = useState(false);
  const [keepAlive, setKeepAlive] = useState(false);
  const [defaultNamespace, setDefaultNamespace] = useState("");
  const [accessibleNamespacesText, setAccessibleNamespacesText] = useState("");
  const [nodeShellImage, setNodeShellImage] = useState("");
  const [metricsOverride, setMetricsOverride] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [skipRulesReview, setSkipRulesReview] = useState(false);
  const [insecureSkipVerify, setInsecureSkipVerify] = useState(false);

  // Manual source input state
  const [manualKind, setManualKind] = useState<"file" | "directory">("file");
  const [manualPath, setManualPath] = useState("");
  const [manualLabel, setManualLabel] = useState("");
  const [rescanning, setRescanning] = useState(false);
  const [addingManual, setAddingManual] = useState(false);
  const [sourceToRemove, setSourceToRemove] =
    useState<K8sKubeconfigSource | null>(null);

  // Direct YAML paste import state
  const [yamlName, setYamlName] = useState("");
  const [yamlContent, setYamlContent] = useState("");
  const [yamlImporting, setYamlImporting] = useState(false);
  const [yamlError, setYamlError] = useState<string | null>(null);
  const [yamlSuccess, setYamlSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setYamlError(null);
    setYamlSuccess(null);
    if (cluster) {
      setTab("cluster");
      setAlias(cluster.alias ?? "");
      setColorAccent(resolveClusterAccent(cluster));
      setPinned(cluster.pinned);
      setKeepAlive(cluster.keepAlive);
      setDefaultNamespace(cluster.defaultNamespace ?? "");
      setAccessibleNamespacesText(
        (cluster.accessibleNamespaces ?? []).join(", "),
      );
      setNodeShellImage(cluster.nodeShellImage ?? "");
      setMetricsOverride(cluster.metricsOverride ?? "");
      setProxyUrl(cluster.proxyUrl ?? "");
      setSkipRulesReview(cluster.skipRulesReview);
      setInsecureSkipVerify(cluster.insecureSkipVerify);
    } else {
      setTab("sources");
    }
  }, [open, cluster]);

  const tabOptions: SegmentedControlOption<SettingsTab>[] = [
    ...(cluster
      ? [{ value: "cluster" as const, label: "集群偏好" }]
      : []),
    {
      value: "sources" as const,
      label: "新增 / Kubeconfig 源",
      badge: kubeconfigSources.length,
    },
  ];

  const handleSaveCluster = async () => {
    if (!cluster) return;
    const accessibleNamespaces = accessibleNamespacesText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const updated = await updateClusterPrefs({
      clusterId: cluster.id,
      alias: alias.trim() || undefined,
      colorAccent,
      pinned,
      keepAlive,
      defaultNamespace: defaultNamespace.trim() || undefined,
      accessibleNamespaces,
      nodeShellImage: nodeShellImage.trim() || undefined,
      metricsOverride: metricsOverride.trim() || undefined,
      proxyUrl: proxyUrl.trim() || undefined,
      skipRulesReview,
      insecureSkipVerify,
    });
    if (!updated) {
      return {
        ok: false,
        error: "保存集群配置失败，请检查参数后重试",
      };
    }
    useToastStore.getState().push({
      tone: "success",
      title: "已保存集群配置",
      meta: updated.alias || updated.name,
    });
    return { ok: true };
  };

  const handlePickFile = async () => {
    const files = await getNavisApi().window.selectFiles({
      title: "选择 Kubeconfig 文件",
      multiple: false,
    });
    const path = files[0];
    if (path) {
      await addKubeconfigSource({ kind: "file", path });
    }
  };

  const handlePickFolder = async () => {
    const folder = await getNavisApi().window.selectFolder({
      title: "选择 Kubeconfig 同步目录",
    });
    if (folder) {
      await addKubeconfigSource({ kind: "directory", path: folder });
    }
  };

  const handleRescanSources = async () => {
    setRescanning(true);
    try {
      await rescanKubeconfigSources();
    } finally {
      setRescanning(false);
    }
  };

  const handleAddManualSource = async () => {
    const trimmed = manualPath.trim();
    if (!trimmed) return;
    setAddingManual(true);
    try {
      await addKubeconfigSource({
        kind: manualKind,
        path: trimmed,
        label: manualLabel.trim() || undefined,
      });
      setManualPath("");
      setManualLabel("");
    } finally {
      setAddingManual(false);
    }
  };

  const handleImportYaml = async () => {
    const name = yamlName.trim();
    const yaml = yamlContent.trim();
    if (!name) {
      setYamlError("请输入配置名称");
      setYamlSuccess(null);
      return;
    }
    if (!yaml) {
      setYamlError("请粘贴 Kubeconfig YAML 内容");
      setYamlSuccess(null);
      return;
    }
    setYamlImporting(true);
    setYamlError(null);
    setYamlSuccess(null);
    try {
      const res = await importKubeconfigYaml({ name, yaml });
      if (!res.ok) {
        setYamlError(res.error || "导入 Kubeconfig YAML 失败");
        return;
      }
      setYamlSuccess(
        `已成功导入「${name}」（发现 ${res.clusterCount ?? 0} 个集群）`,
      );
      setYamlName("");
      setYamlContent("");
    } finally {
      setYamlImporting(false);
    }
  };

  const removeConfirmPhrase = sourceToRemove
    ? sourceToRemove.label ||
      sourceToRemove.path.split(/[/\\]/).pop() ||
      sourceToRemove.id
    : undefined;

  return (
    <>
      <FormDialog
        open={open}
        onClose={close}
        maxWidthClass="max-w-2xl"
        icon={
          <span
            className="flex size-7 items-center justify-center rounded-lg"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-secondary)",
            }}
          >
            <Settings className="size-4" />
          </span>
        }
        title={
          cluster
            ? `集群设置 · ${cluster.alias || cluster.name}`
            : "新增集群配置 / Kubeconfig 源"
        }
        subtitle={
          cluster
            ? `${cluster.contextName} · ${cluster.serverUrl}`
            : "通过文件、同步目录或直接粘贴 Kubeconfig YAML 导入集群"
        }
        submitLabel={tab === "cluster" && cluster ? "保存配置" : "完成"}
        cancelLabel="关闭"
        onSubmit={async () => {
          if (tab === "cluster" && cluster) {
            return handleSaveCluster();
          }
          return { ok: true };
        }}
      >
        <div data-testid="k8s-cluster-settings-modal" className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <SegmentedControl
              options={tabOptions}
              value={tab}
              onChange={setTab}
              size="sm"
              ariaLabel="集群设置标签页"
            />
          </div>

          {tab === "cluster" && cluster && (
            <div className="space-y-4 text-[12.5px]">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    className="mb-1 block font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    显示别名 (Alias)
                  </label>
                  <input
                    type="text"
                    value={alias}
                    onChange={(e) => setAlias(e.target.value)}
                    placeholder={cluster.name}
                    className="w-full rounded-lg border px-3 py-1.5 outline-none"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>

                <div>
                  <label
                    className="mb-1 block font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    侧栏标识色条
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {CLUSTER_ACCENT_PALETTE.map((swatch) => (
                      <button
                        key={swatch.hex}
                        type="button"
                        onClick={() => setColorAccent(swatch.hex)}
                        className={cn(
                          "size-5 cursor-pointer rounded-full border-2 transition-transform",
                          colorAccent === swatch.hex && "scale-110",
                        )}
                        style={{
                          backgroundColor: swatch.hex,
                          borderColor:
                            colorAccent === swatch.hex
                              ? "var(--text-primary)"
                              : "transparent",
                        }}
                        title={`${swatch.name} (${swatch.hex})`}
                        aria-label={swatch.name}
                      />
                    ))}
                    <input
                      type="text"
                      value={colorAccent}
                      onChange={(e) => setColorAccent(e.target.value)}
                      className="ml-1 w-20 rounded-md border px-2 py-1 font-mono text-[11px] outline-none"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: "var(--border-default)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-5 pt-1">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={pinned}
                    onChange={(e) => setPinned(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>固定到左侧 Cluster Rail</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={keepAlive}
                    onChange={(e) => setKeepAlive(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>保持连接保活 (KeepAlive)</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={skipRulesReview}
                    onChange={(e) => setSkipRulesReview(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>跳过 RBAC RulesReview（受限托管集群）</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    className="mb-1 block font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    默认 Namespace
                  </label>
                  <input
                    type="text"
                    value={defaultNamespace}
                    onChange={(e) => setDefaultNamespace(e.target.value)}
                    placeholder="default"
                    className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div>
                  <label
                    className="mb-1 block font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    可见 Namespaces（逗号分隔）
                  </label>
                  <input
                    type="text"
                    value={accessibleNamespacesText}
                    onChange={(e) =>
                      setAccessibleNamespacesText(e.target.value)
                    }
                    placeholder="留空自动发现全部"
                    className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    className="mb-1 block font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Node Shell 镜像
                  </label>
                  <input
                    type="text"
                    value={nodeShellImage}
                    onChange={(e) => setNodeShellImage(e.target.value)}
                    placeholder="docker.io/library/alpine:3.20"
                    className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div>
                  <label
                    className="mb-1 block font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Prometheus Service 覆盖 (ns/svc:port)
                  </label>
                  <input
                    type="text"
                    value={metricsOverride}
                    onChange={(e) => setMetricsOverride(e.target.value)}
                    placeholder="monitoring/prometheus-k8s:9090"
                    className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
              </div>

              <div>
                <label
                  className="mb-1 block font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  专用代理 URL（HTTP/HTTPS/SOCKS5，留空跟随系统代理）
                </label>
                <input
                  type="text"
                  value={proxyUrl}
                  onChange={(e) => setProxyUrl(e.target.value)}
                  placeholder="socks5://127.0.0.1:1080"
                  className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
              </div>

              <div
                className="rounded-xl border p-3"
                style={{
                  backgroundColor: insecureSkipVerify
                    ? "var(--warning-soft)"
                    : "var(--bg-code)",
                  borderColor: insecureSkipVerify
                    ? "var(--warning)"
                    : "var(--border-subtle)",
                }}
              >
                <label className="flex cursor-pointer items-center gap-2 font-medium">
                  <input
                    type="checkbox"
                    checked={insecureSkipVerify}
                    onChange={(e) => setInsecureSkipVerify(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>跳过 TLS 证书校验 (InsecureSkipVerify)</span>
                </label>
                {insecureSkipVerify && (
                  <p
                    className="mt-1 flex items-center gap-1.5 text-[11.5px]"
                    style={{ color: "var(--warning)" }}
                  >
                    <AlertTriangle className="size-3.5 shrink-0" />
                    <span>仅建议在受信任的内网测试环境启用，生产集群请配置正确 CA。</span>
                  </p>
                )}
              </div>
            </div>
          )}

          {tab === "sources" && (
            <div className="space-y-4 text-[12.5px]">
              {/* Import Methods */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handlePickFile()}
                    leftIcon={
                      <FilePlus2
                        className="size-3.5"
                        style={{ color: "var(--text-secondary)" }}
                      />
                    }
                  >
                    ① 选择本地文件
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handlePickFolder()}
                    leftIcon={
                      <FolderPlus
                        className="size-3.5"
                        style={{ color: "var(--text-secondary)" }}
                      />
                    }
                  >
                    ② 选择同步目录
                  </Button>
                </div>

                <Button
                  variant="secondary"
                  size="sm"
                  loading={rescanning}
                  onClick={() => void handleRescanSources()}
                  leftIcon={<RefreshCw className="size-3.5" />}
                >
                  立即重扫
                </Button>
              </div>

              {/* ③ Paste Kubeconfig YAML Direct Import */}
              <div
                className="space-y-2.5 rounded-xl border p-3.5"
                style={{
                  backgroundColor: "var(--bg-code)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="flex size-6 items-center justify-center rounded-md"
                      style={{
                        backgroundColor: "var(--bg-hover)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <FileCode2 className="size-3.5" />
                    </span>
                    <span
                      className="text-[12.5px] font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      ③ 粘贴 Kubeconfig YAML 直接导入
                    </span>
                  </div>
                  <span
                    className="text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    自动校验上下文并保存至安全配置目录
                  </span>
                </div>

                <input
                  type="text"
                  data-testid="k8s-yaml-import-name"
                  value={yamlName}
                  onChange={(e) => setYamlName(e.target.value)}
                  placeholder="配置名称（例如：prod-east 或 staging-eks）"
                  className="w-full rounded-lg border px-3 py-1.5 text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />

                <textarea
                  data-testid="k8s-yaml-import-content"
                  value={yamlContent}
                  onChange={(e) => setYamlContent(e.target.value)}
                  rows={5}
                  placeholder={
                    "apiVersion: v1\nkind: Config\nclusters: ...\ncontexts: ...\nusers: ..."
                  }
                  className="w-full resize-y rounded-lg border px-3 py-2 font-mono text-[11.5px] leading-relaxed outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />

                {yamlError && (
                  <div
                    data-testid="k8s-yaml-import-error"
                    className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      backgroundColor: "var(--danger-soft)",
                      borderColor:
                        "color-mix(in srgb, var(--danger) 30%, transparent)",
                      color: "var(--danger)",
                    }}
                  >
                    <AlertTriangle className="size-3.5 shrink-0" />
                    <span>{yamlError}</span>
                  </div>
                )}

                {yamlSuccess && (
                  <div
                    data-testid="k8s-yaml-import-success"
                    className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
                    style={{
                      backgroundColor: "var(--success-soft)",
                      borderColor:
                        "color-mix(in srgb, var(--success) 30%, transparent)",
                      color: "var(--success)",
                    }}
                  >
                    <CheckCircle2 className="size-3.5 shrink-0" />
                    <span>{yamlSuccess}</span>
                  </div>
                )}

                <div className="flex justify-end">
                  <Button
                    variant="primary"
                    size="sm"
                    data-testid="k8s-yaml-import-submit"
                    loading={yamlImporting}
                    loadingLabel="正在导入校验..."
                    disabled={!yamlName.trim() || !yamlContent.trim()}
                    onClick={() => void handleImportYaml()}
                  >
                    导入 Kubeconfig YAML
                  </Button>
                </div>
              </div>

              {/* Manual path add */}
              <div
                className="flex flex-wrap items-center gap-2 rounded-xl border p-2.5"
                style={{
                  backgroundColor: "var(--bg-code)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <select
                  value={manualKind}
                  onChange={(e) =>
                    setManualKind(e.target.value as "file" | "directory")
                  }
                  className="rounded-lg border px-2 py-1.5 text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value="file">文件</option>
                  <option value="directory">目录</option>
                </select>
                <input
                  type="text"
                  value={manualPath}
                  onChange={(e) => setManualPath(e.target.value)}
                  placeholder="输入本地或 \\wsl.localhost\ 路径..."
                  className="min-w-[180px] flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
                <input
                  type="text"
                  value={manualLabel}
                  onChange={(e) => setManualLabel(e.target.value)}
                  placeholder="标签（可选）"
                  className="w-28 rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
                <Button
                  variant="primary"
                  size="sm"
                  loading={addingManual}
                  disabled={!manualPath.trim()}
                  onClick={() => void handleAddManualSource()}
                >
                  添加
                </Button>
              </div>

              {/* Sources list */}
              <div className="space-y-2">
                {kubeconfigSources.length === 0 ? (
                  <div
                    className="rounded-xl border py-8 text-center text-[12px]"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-muted)",
                    }}
                  >
                    暂无自定义 Kubeconfig 源（默认监听 ~/.kube/config）
                  </div>
                ) : (
                  kubeconfigSources.map((src) => (
                    <div
                      key={src.id}
                      className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span
                            className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold uppercase"
                            style={{
                              backgroundColor: "var(--bg-active)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {src.kind}
                          </span>
                          {src.label && (
                            <span
                              className="font-medium"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {src.label}
                            </span>
                          )}
                          <span
                            className="font-mono text-[11px] tabular-nums"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {src.clusterCount} 个集群
                          </span>
                        </div>
                        <div
                          className="mt-1 truncate font-mono text-[11.5px] select-text"
                          style={{ color: "var(--text-secondary)" }}
                          title={src.path}
                        >
                          {src.path}
                        </div>
                        {src.lastError && (
                          <div
                            className="mt-1 text-[11px]"
                            style={{ color: "var(--danger)" }}
                          >
                            {src.lastError}
                          </div>
                        )}
                      </div>
                      {src.kind !== "default" && src.kind !== "env" && (
                        <IconButton
                          size="sm"
                          variant="danger-ghost"
                          data-testid={`k8s-remove-source-${src.id}`}
                          onClick={() => setSourceToRemove(src)}
                          title="移除源"
                          aria-label={`移除源 ${src.label || src.path}`}
                          icon={<Trash2 className="size-4" />}
                        />
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </FormDialog>

      <ConfirmDialog
        open={sourceToRemove !== null}
        onClose={() => setSourceToRemove(null)}
        tone="danger"
        title="移除 Kubeconfig 源"
        description="确认移除该自定义 Kubeconfig 配置源？"
        target={
          sourceToRemove
            ? {
                kind: sourceToRemove.kind.toUpperCase(),
                name: sourceToRemove.label || sourceToRemove.path,
              }
            : undefined
        }
        impactNote="移除后将不再从此配置源同步集群上下文，磁盘上的原始文件不会被删除。"
        confirmPhrase={removeConfirmPhrase}
        confirmLabel="确认移除"
        onConfirm={async () => {
          if (!sourceToRemove) return;
          await removeKubeconfigSource(sourceToRemove.id);
        }}
      />
    </>
  );
}
