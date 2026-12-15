import { useEffect, useState } from "react";
import {
  DEFAULT_HIDE_GLOBS,
  type ProxyMode,
} from "@navis/ipc-contract";
import { FolderPlus, FolderOpen, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { PERMISSION_MODE_OPTIONS } from "../../../lib/modelConfig";
import { getNavisApi } from "../../../lib/navisClient";
import { useAppStore } from "../../../store/useAppStore";
import {
  SettingsRow,
  SettingsSection,
  SettingsSegmentedControl,
} from "../SettingsPrimitives";

export function CoworkTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const defaultPermissionMode = useAppStore((s) => s.defaultPermissionMode);
  const setDefaultPermissionMode = useAppStore(
    (s) => s.setDefaultPermissionMode,
  );
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const showToast = useAppStore((s) => s.showToast);

  const [newGlob, setNewGlob] = useState("");
  const [httpProxy, setHttpProxy] = useState(appSettings.httpProxy);
  const [httpsProxy, setHttpsProxy] = useState(appSettings.httpsProxy);
  const [noProxy, setNoProxy] = useState(appSettings.noProxy);

  useEffect(() => {
    setHttpProxy(appSettings.httpProxy);
    setHttpsProxy(appSettings.httpsProxy);
    setNoProxy(appSettings.noProxy);
  }, [appSettings.httpProxy, appSettings.httpsProxy, appSettings.noProxy]);

  const handleAddTrustedFolder = async () => {
    const picked = await getNavisApi().window.selectFolder({
      title: "添加受信任的工作文件夹",
    });
    if (!picked) return;
    if (
      appSettings.trustedFolders.some(
        (f) => f.toLowerCase() === picked.toLowerCase(),
      )
    ) {
      return;
    }
    await updateAppSettings({
      trustedFolders: [...appSettings.trustedFolders, picked],
    });
  };

  const handleRemoveTrustedFolder = (target: string) => {
    void updateAppSettings({
      trustedFolders: appSettings.trustedFolders.filter((f) => f !== target),
    });
  };

  const handleAddGlob = () => {
    const g = newGlob.trim();
    if (!g) return;
    if (!appSettings.hideGlobs.includes(g)) {
      void updateAppSettings({ hideGlobs: [...appSettings.hideGlobs, g] });
    }
    setNewGlob("");
  };

  const handleRemoveGlob = (glob: string) => {
    void updateAppSettings({
      hideGlobs: appSettings.hideGlobs.filter((item) => item !== glob),
    });
  };

  const handleApplyProxy = async (mode: ProxyMode) => {
    await updateAppSettings({
      proxyMode: mode,
      httpProxy: httpProxy.trim(),
      httpsProxy: httpsProxy.trim(),
      noProxy: noProxy.trim(),
    });
    showToast("已更新 Cowork 网络代理配置");
  };

  return (
    <div>
      <SettingsSection
        id="cowork-permissions"
        title="权限与安全边界"
        highlighted={highlightedAnchor === "cowork-permissions"}
      >
        <SettingsRow
          title="新建任务默认权限模式"
          description="每个会话可在输入栏随时单独覆盖，遵循「默认请求批准 / 自动批准读写 / 完全信任」。"
          below={
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {PERMISSION_MODE_OPTIONS.map((opt) => {
                const active = defaultPermissionMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setDefaultPermissionMode(opt.id)}
                    className="rounded-xl border p-3 text-left transition-colors"
                    style={{
                      backgroundColor: active
                        ? opt.id === "bypass"
                          ? "var(--danger-soft)"
                          : "var(--accent-soft)"
                        : "var(--bg-elevated)",
                      borderColor: active
                        ? opt.id === "bypass"
                          ? "var(--danger)"
                          : "var(--accent)"
                        : "var(--border-subtle)",
                    }}
                  >
                    <div
                      className="text-[12.5px] font-semibold"
                      style={{
                        color: active
                          ? opt.id === "bypass"
                            ? "var(--danger)"
                            : "var(--accent)"
                          : "var(--text-primary)",
                      }}
                    >
                      {opt.label}
                    </div>
                    <div
                      className="mt-1 text-[11px] leading-snug"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {opt.description}
                    </div>
                  </button>
                );
              })}
            </div>
          }
        />
      </SettingsSection>

      <SettingsSection
        id="cowork-trusted-folders"
        title="工作区与敏感文件隔离"
        highlighted={highlightedAnchor === "cowork-trusted-folders"}
      >
        <SettingsRow
          title="受信任文件夹"
          description="常驻白名单目录：方便在任务中快速挂载这些常用项目路径。"
          control={
            <button
              type="button"
              onClick={() => void handleAddTrustedFolder()}
              className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            >
              <FolderPlus className="size-3.5" />
              <span>添加文件夹</span>
            </button>
          }
          below={
            appSettings.trustedFolders.length > 0 ? (
              <div className="space-y-1.5">
                {appSettings.trustedFolders.map((folder) => (
                  <div
                    key={folder}
                    className="flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-hairline)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        void getNavisApi().window.openPath({ path: folder })
                      }
                      className="flex min-w-0 flex-1 items-center gap-2 text-left font-mono hover:underline"
                      style={{ color: "var(--text-primary)" }}
                    >
                      <FolderOpen className="size-3.5 shrink-0 text-[var(--text-muted)]" />
                      <span className="truncate">{folder}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemoveTrustedFolder(folder)}
                      aria-label={`移除受信任文件夹 ${folder}`}
                      className="cds-ghost-btn rounded p-1 text-[var(--text-muted)] hover:text-[var(--danger)]"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                尚未添加常用受信任文件夹。
              </div>
            )
          }
        />

        <SettingsRow
          title="敏感文件隐藏规则 (hideGlobs)"
          description="挂载宿主机目录到 Micro-VM 沙箱时自动屏蔽匹配路径（由 fsguard 强制执行）。"
          control={
            <button
              type="button"
              onClick={() =>
                void updateAppSettings({ hideGlobs: [...DEFAULT_HIDE_GLOBS] })
              }
              className="cds-ghost-btn inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11.5px]"
              style={{
                borderColor: "var(--border-hairline)",
                color: "var(--text-secondary)",
              }}
            >
              <RotateCcw className="size-3" />
              <span>恢复默认</span>
            </button>
          }
          below={
            <div className="space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {appSettings.hideGlobs.map((glob) => (
                  <span
                    key={glob}
                    className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-[11.5px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <span>{glob}</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveGlob(glob)}
                      aria-label={`删除规则 ${glob}`}
                      className="opacity-60 hover:opacity-100"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={newGlob}
                  onChange={(e) => setNewGlob(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      handleAddGlob();
                    }
                  }}
                  placeholder="新增 glob 规则（如 *.keystore 或 secrets/**）"
                  className="h-8 flex-1 rounded-lg border px-2.5 font-mono text-[12px] outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
                <button
                  type="button"
                  disabled={!newGlob.trim()}
                  onClick={handleAddGlob}
                  className="cds-ghost-btn inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12px] disabled:opacity-40"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                >
                  <Plus className="size-3.5" />
                  <span>添加</span>
                </button>
              </div>
            </div>
          }
        />

        <SettingsRow
          title="沙箱网络代理"
          description="配置 Micro-VM 沙箱对外访问时使用的 HTTP/HTTPS 代理策略。"
          control={
            <SettingsSegmentedControl<ProxyMode>
              value={appSettings.proxyMode}
              onChange={(mode) => void handleApplyProxy(mode)}
              options={[
                { value: "system", label: "跟随系统" },
                { value: "custom", label: "自定义" },
                { value: "direct", label: "直连" },
              ]}
            />
          }
          below={
            appSettings.proxyMode === "custom" ? (
              <div className="space-y-2 rounded-xl border p-3" style={{ borderColor: "var(--border-hairline)", backgroundColor: "var(--bg-elevated)" }}>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    value={httpProxy}
                    onChange={(e) => setHttpProxy(e.target.value)}
                    placeholder="HTTP Proxy (如 http://127.0.0.1:7890)"
                    className="h-8 rounded-lg border px-2.5 font-mono text-[12px] outline-none select-text"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <input
                    type="text"
                    value={httpsProxy}
                    onChange={(e) => setHttpsProxy(e.target.value)}
                    placeholder="HTTPS Proxy (如 http://127.0.0.1:7890)"
                    className="h-8 rounded-lg border px-2.5 font-mono text-[12px] outline-none select-text"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={noProxy}
                    onChange={(e) => setNoProxy(e.target.value)}
                    placeholder="No Proxy 绕过列表（逗号分隔，如 localhost,127.0.0.1）"
                    className="h-8 flex-1 rounded-lg border px-2.5 font-mono text-[12px] outline-none select-text"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleApplyProxy("custom")}
                    className="navis-accent-btn h-8 rounded-lg px-3 text-[12px] font-medium"
                  >
                    应用代理
                  </button>
                </div>
              </div>
            ) : undefined
          }
        />
      </SettingsSection>
    </div>
  );
}
