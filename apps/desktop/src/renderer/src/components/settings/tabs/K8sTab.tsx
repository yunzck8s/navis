import { useEffect, useState } from "react";
import { FilePlus2, FolderPlus, RefreshCw, Trash2 } from "lucide-react";
import { getNavisApi } from "../../../lib/navisClient";
import { useAppStore } from "../../../store/useAppStore";
import { useK8sStore } from "../../../store/useK8sStore";
import {
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from "../SettingsPrimitives";

const K8S_NODE_SHELL_IMAGE_KEY = "navis.k8s.defaultNodeShellImage";
const K8S_TERM_SHELL_KEY = "navis.k8s.terminalDefaultShell";
const K8S_TERM_FONT_SIZE_KEY = "navis.k8s.terminalFontSize";
const K8S_TERM_SCROLLBACK_KEY = "navis.k8s.terminalScrollback";

function readPref(key: string, fallback: string): string {
  try {
    return window.localStorage?.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writePref(key: string, value: string): void {
  try {
    window.localStorage?.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

export function K8sTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const showToast = useAppStore((s) => s.showToast);

  const kubeconfigSources = useK8sStore((s) => s.kubeconfigSources);
  const refreshKubeconfigSources = useK8sStore(
    (s) => s.refreshKubeconfigSources,
  );
  const addKubeconfigSource = useK8sStore((s) => s.addKubeconfigSource);
  const removeKubeconfigSource = useK8sStore((s) => s.removeKubeconfigSource);
  const rescanKubeconfigSources = useK8sStore((s) => s.rescanKubeconfigSources);

  const [manualKind, setManualKind] = useState<"file" | "directory">("file");
  const [manualPath, setManualPath] = useState("");
  const [manualLabel, setManualLabel] = useState("");
  const [rescanning, setRescanning] = useState(false);

  const [defaultNodeShellImage, setDefaultNodeShellImage] = useState(() =>
    readPref(K8S_NODE_SHELL_IMAGE_KEY, "alpine:3.20"),
  );
  const [terminalShell, setTerminalShell] = useState(() =>
    readPref(K8S_TERM_SHELL_KEY, "/bin/sh"),
  );
  const [terminalFontSize, setTerminalFontSize] = useState(() =>
    readPref(K8S_TERM_FONT_SIZE_KEY, "12"),
  );
  const [terminalScrollback, setTerminalScrollback] = useState(() =>
    readPref(K8S_TERM_SCROLLBACK_KEY, "10000"),
  );

  useEffect(() => {
    void refreshKubeconfigSources();
  }, [refreshKubeconfigSources]);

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

  const handleAddManualSource = async () => {
    const trimmed = manualPath.trim();
    if (!trimmed) return;
    await addKubeconfigSource({
      kind: manualKind,
      path: trimmed,
      label: manualLabel.trim() || undefined,
    });
    setManualPath("");
    setManualLabel("");
  };

  const handleRescan = async () => {
    setRescanning(true);
    try {
      await rescanKubeconfigSources();
      showToast("已重新扫描 Kubeconfig 同步源");
    } finally {
      setRescanning(false);
    }
  };

  const handleSaveNodeShellImage = () => {
    const trimmed = defaultNodeShellImage.trim() || "alpine:3.20";
    setDefaultNodeShellImage(trimmed);
    writePref(K8S_NODE_SHELL_IMAGE_KEY, trimmed);
    showToast("已保存默认 Node Shell 镜像");
  };

  return (
    <div data-testid="settings-k8s-tab">
      <SettingsSection
        id="k8s-kubeconfig-sources"
        title="Kubeconfig 同步源"
        description="管理用于自动发现与热重载 Kubernetes 集群的本地或 WSL Kubeconfig 文件与目录。"
        highlighted={highlightedAnchor === "k8s-kubeconfig-sources"}
        rightSlot={
          <button
            type="button"
            data-testid="k8s-rescan-sources-btn"
            disabled={rescanning}
            onClick={() => void handleRescan()}
            className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] font-medium"
            style={{
              borderColor: "var(--border-default)",
              color: "var(--text-secondary)",
            }}
          >
            <RefreshCw
              className={`size-3.5 ${rescanning ? "animate-spin" : ""}`}
            />
            <span>{rescanning ? "扫描中…" : "立即重扫"}</span>
          </button>
        }
      >
        <SettingsRow
          title="添加同步源"
          description="支持单个 kubeconfig 文件、目录扫描或 \\wsl.localhost\ UNC 路径。"
          control={
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="k8s-add-file-source-btn"
                onClick={() => void handlePickFile()}
                className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
                style={{ borderColor: "var(--border-default)" }}
              >
                <FilePlus2 className="size-3.5" />
                <span>选择文件</span>
              </button>
              <button
                type="button"
                data-testid="k8s-add-dir-source-btn"
                onClick={() => void handlePickFolder()}
                className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
                style={{ borderColor: "var(--border-default)" }}
              >
                <FolderPlus className="size-3.5" />
                <span>选择目录</span>
              </button>
            </div>
          }
          below={
            <div className="space-y-3">
              <div
                className="flex flex-wrap items-center gap-2 rounded-xl border p-2.5"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-hairline)",
                }}
              >
                <select
                  aria-label="同步源类型"
                  value={manualKind}
                  onChange={(e) =>
                    setManualKind(e.target.value as "file" | "directory")
                  }
                  className="h-8 rounded-lg border px-2 text-[12px] outline-none"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                >
                  <option value="file">文件</option>
                  <option value="directory">目录</option>
                </select>
                <input
                  type="text"
                  data-testid="k8s-manual-source-path"
                  value={manualPath}
                  onChange={(e) => setManualPath(e.target.value)}
                  placeholder="输入本地或 \\wsl.localhost\ 路径…"
                  className="h-8 min-w-[180px] flex-1 rounded-lg border px-2.5 font-mono text-[12px] outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
                <input
                  type="text"
                  value={manualLabel}
                  onChange={(e) => setManualLabel(e.target.value)}
                  placeholder="标签（可选）"
                  className="h-8 w-28 rounded-lg border px-2.5 text-[12px] outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="button"
                  data-testid="k8s-add-manual-source-btn"
                  disabled={!manualPath.trim()}
                  onClick={() => void handleAddManualSource()}
                  className="navis-accent-btn h-8 rounded-lg px-3 text-[12px] font-medium"
                >
                  添加
                </button>
              </div>

              <div className="space-y-2">
                {kubeconfigSources.length === 0 ? (
                  <div
                    className="rounded-xl border py-6 text-center text-[12.5px]"
                    style={{
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-muted)",
                    }}
                  >
                    暂无自定义 Kubeconfig 源（默认监听 ~/.kube/config）
                  </div>
                ) : (
                  kubeconfigSources.map((src) => (
                    <div
                      key={src.id}
                      data-testid={`k8s-source-${src.id}`}
                      className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-hairline)",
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
                              className="text-[13px] font-medium"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {src.label}
                            </span>
                          )}
                          <span
                            className="text-[11.5px]"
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
                            className="mt-1 text-[11.5px]"
                            style={{ color: "var(--danger)" }}
                          >
                            {src.lastError}
                          </div>
                        )}
                      </div>
                      {src.kind !== "default" && src.kind !== "env" && (
                        <button
                          type="button"
                          onClick={() => void removeKubeconfigSource(src.id)}
                          data-testid={`k8s-remove-source-${src.id}`}
                          className="cds-ghost-btn rounded-lg p-1.5"
                          style={{ color: "var(--danger)" }}
                          title="移除源"
                          aria-label={`移除源 ${src.path}`}
                        >
                          <Trash2 className="size-4" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="k8s-node-shell"
        title="Node Shell 默认配置"
        description="未在集群设置中单独覆盖时，开启节点调试 Shell 默认使用的调试镜像。"
        highlighted={highlightedAnchor === "k8s-node-shell"}
      >
        <SettingsRow
          title="默认 Node Shell 镜像"
          description="例如 alpine:3.20、busybox:1.36 或 nicolaka/netshoot。"
          control={
            <div className="flex items-center gap-2">
              <input
                type="text"
                data-testid="k8s-default-node-shell-image"
                value={defaultNodeShellImage}
                onChange={(e) => setDefaultNodeShellImage(e.target.value)}
                placeholder="alpine:3.20"
                className="h-8 w-52 rounded-lg border px-2.5 font-mono text-[12px] outline-none select-text"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              />
              <button
                type="button"
                data-testid="k8s-save-node-shell-image-btn"
                onClick={handleSaveNodeShellImage}
                className="cds-ghost-btn h-8 rounded-lg border px-3 text-[12px] font-medium"
                style={{
                  borderColor: "var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                保存
              </button>
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="k8s-terminal-defaults"
        title="终端默认选项"
        description="应用于 Pod Exec 与 Node Shell 终端会话的默认配置。"
        highlighted={highlightedAnchor === "k8s-terminal-defaults"}
      >
        <SettingsRow
          title="默认交互 Shell"
          description="打开 Pod Exec 时优先尝试启动的 Shell 可执行路径。"
          control={
            <SettingsSelect
              ariaLabel="默认交互 Shell"
              testId="k8s-terminal-shell-select"
              value={terminalShell}
              onChange={(val) => {
                setTerminalShell(val);
                writePref(K8S_TERM_SHELL_KEY, val);
              }}
              options={[
                { value: "/bin/sh", label: "/bin/sh" },
                { value: "/bin/bash", label: "/bin/bash" },
                { value: "/bin/ash", label: "/bin/ash" },
                { value: "/bin/zsh", label: "/bin/zsh" },
              ]}
            />
          }
        />
        <SettingsRow
          title="终端字号"
          description="新打开的 xterm.js 终端面板字体大小。"
          control={
            <SettingsSelect
              ariaLabel="终端字号"
              testId="k8s-terminal-fontsize-select"
              value={terminalFontSize}
              onChange={(val) => {
                setTerminalFontSize(val);
                writePref(K8S_TERM_FONT_SIZE_KEY, val);
              }}
              options={[
                { value: "11", label: "11 px" },
                { value: "12", label: "12 px（默认）" },
                { value: "13", label: "13 px" },
                { value: "14", label: "14 px" },
                { value: "16", label: "16 px" },
              ]}
            />
          }
        />
        <SettingsRow
          title="回滚缓冲行数 (Scrollback)"
          description="每个终端标签页保留的最大历史输出行数。"
          control={
            <SettingsSelect
              ariaLabel="回滚缓冲行数"
              testId="k8s-terminal-scrollback-select"
              value={terminalScrollback}
              onChange={(val) => {
                setTerminalScrollback(val);
                writePref(K8S_TERM_SCROLLBACK_KEY, val);
              }}
              options={[
                { value: "2000", label: "2,000 行" },
                { value: "5000", label: "5,000 行" },
                { value: "10000", label: "10,000 行（默认）" },
                { value: "20000", label: "20,000 行" },
              ]}
            />
          }
        />
      </SettingsSection>
    </div>
  );
}
