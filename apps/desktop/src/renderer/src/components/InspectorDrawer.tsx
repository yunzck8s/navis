import {
  ArrowLeft,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Image,
  Maximize2,
  Paperclip,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { MountMode } from "@navis/ipc-contract";
import { MOUNT_MODE_OPTIONS } from "../lib/modelConfig";
import { formatBytes, formatShortTime } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { MarkdownView } from "./MarkdownView";

function isMarkdownArtifact(name: string, mimeType: string): boolean {
  return (
    mimeType === "text/markdown" ||
    name.toLowerCase().endsWith(".md") ||
    name.toLowerCase().endsWith(".markdown")
  );
}

export function InspectorDrawer() {
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const setInspectorOpen = useAppStore((s) => s.setInspectorOpen);
  const inspectorTab = useAppStore((s) => s.inspectorTab);
  const setInspectorTab = useAppStore((s) => s.setInspectorTab);
  const activeSession = useAppStore((s) => s.activeSession);
  const previewArtifact = useAppStore((s) => s.previewArtifact);
  const previewModalOpen = useAppStore((s) => s.previewModalOpen);

  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const updateFolderMountMode = useAppStore((s) => s.updateFolderMountMode);
  const uploadFiles = useAppStore((s) => s.uploadFiles);
  const openArtifactPreview = useAppStore((s) => s.openArtifactPreview);
  const exportArtifact = useAppStore((s) => s.exportArtifact);
  const revealPath = useAppStore((s) => s.revealPath);
  const revealOutputArtifact = useAppStore((s) => s.revealOutputArtifact);
  const closePreview = useAppStore((s) => s.closePreview);
  const setPreviewModalOpen = useAppStore((s) => s.setPreviewModalOpen);

  const activeMounts = (activeSession?.mounts ?? []).filter(
    (m) => m.mode !== "off",
  );
  const uploads = activeSession?.uploads ?? [];
  const outputs = activeSession?.outputs ?? [];

  return (
    <>
      {inspectorOpen && (
        <aside
          data-testid="inspector-drawer"
          className="cds-side-panel-in flex h-full w-[360px] shrink-0 flex-col border-l"
          style={{
            backgroundColor: "var(--bg-sidebar)",
            borderColor: "var(--border-hairline)",
          }}
        >
          {/* Drawer Header */}
          <div
            className="flex h-11 shrink-0 items-center justify-between border-b px-4"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <span
              className="text-[13px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              文件与产出物
            </span>
            <button
              type="button"
              onClick={() => setInspectorOpen(false)}
              className="navis-row-hover flex size-7 items-center justify-center rounded-md"
              style={{ color: "var(--text-muted)" }}
              aria-label="收起文件与产出物抽屉"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Segmented Tabs: 工作区 / 产出物 (with sliding thumb) */}
          <div className="shrink-0 px-3.5 pt-3 pb-2">
            <div
              className="relative grid grid-cols-2 rounded-xl p-1 text-[12.5px]"
              style={{ backgroundColor: "var(--bg-hover)" }}
            >
              <div
                aria-hidden="true"
                className="cds-seg-thumb absolute top-1 bottom-1 left-1 rounded-lg"
                style={{
                  width: "calc(50% - 4px)",
                  transform:
                    inspectorTab === "outputs"
                      ? "translateX(100%)"
                      : "translateX(0%)",
                  backgroundColor: "var(--bg-elevated)",
                  boxShadow: "0 1px 2px rgba(0,0,0,0.08), var(--specular-top)",
                }}
              />
              <button
                type="button"
                onClick={() => setInspectorTab("workspace")}
                data-testid="inspector-tab-workspace"
                className="relative z-[1] flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition-colors"
                style={{
                  color:
                    inspectorTab === "workspace"
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                }}
              >
                <span>工作区</span>
                {activeMounts.length + uploads.length > 0 && (
                  <span
                    className="text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {activeMounts.length + uploads.length}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setInspectorTab("outputs")}
                data-testid="inspector-tab-outputs"
                className="relative z-[1] flex items-center justify-center gap-1.5 rounded-lg py-1.5 font-medium transition-colors"
                style={{
                  color:
                    inspectorTab === "outputs"
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                }}
              >
                <span>产出物</span>
                {outputs.length > 0 && (
                  <span
                    className="text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {outputs.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Drawer Content */}
          <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-4">
            {inspectorTab === "workspace" ? (
              <div className="space-y-5 pt-2">
                {/* Authorized Folders */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <span
                      className="text-[11.5px] font-medium"
                      style={{ color: "var(--text-muted)" }}
                    >
                      已授权文件夹
                    </span>
                    <button
                      type="button"
                      onClick={() => void addFolderMount()}
                      className="navis-row-hover flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      <FolderPlus className="size-3.5" />
                      <span>添加文件夹</span>
                    </button>
                  </div>

                  {activeMounts.length === 0 ? (
                    <div
                      className="rounded-xl border border-dashed px-3.5 py-5 text-center text-[12px] leading-relaxed"
                      style={{
                        borderColor: "var(--border-default)",
                        color: "var(--text-muted)",
                      }}
                    >
                      尚未挂载本地目录。添加后可按「只读 / 禁删 / 可删」精细控制访问权限。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {activeMounts.map((m) => (
                        <div
                          key={m.id}
                          className="rounded-xl border p-3"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <Folder
                                className="size-4 shrink-0"
                                style={{ color: "var(--accent)" }}
                              />
                              <span
                                className="truncate text-[13px] font-medium"
                                style={{ color: "var(--text-primary)" }}
                              >
                                {m.name}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => void revealPath(m.hostPath)}
                                className="navis-row-hover rounded p-1"
                                style={{ color: "var(--text-muted)" }}
                                title="在文件夹中显示"
                                aria-label={`在文件夹中显示 ${m.name}`}
                              >
                                <FolderOpen className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void updateFolderMountMode(m.id, "off")
                                }
                                className="rounded p-1 transition-colors hover:bg-red-500/10"
                                style={{ color: "var(--text-muted)" }}
                                title="移除挂载"
                                aria-label={`移除挂载 ${m.name}`}
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          </div>

                          <div
                            className="mt-1 truncate font-mono text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                            title={m.hostPath}
                          >
                            {m.hostPath}
                          </div>

                          <div
                            className="mt-2.5 grid grid-cols-3 gap-1 rounded-lg p-0.5"
                            style={{ backgroundColor: "var(--bg-canvas)" }}
                          >
                            {MOUNT_MODE_OPTIONS.map((opt) => {
                              const active = m.mode === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  title={opt.description}
                                  onClick={() =>
                                    void updateFolderMountMode(
                                      m.id,
                                      opt.id as MountMode,
                                    )
                                  }
                                  className="rounded-md py-1 text-[11px] font-medium transition-colors"
                                  style={
                                    active
                                      ? {
                                          backgroundColor:
                                            opt.id === "rwd"
                                              ? "var(--danger-soft)"
                                              : "var(--accent-soft)",
                                          color:
                                            opt.id === "rwd"
                                              ? "var(--danger)"
                                              : "var(--accent)",
                                        }
                                      : { color: "var(--text-muted)" }
                                  }
                                >
                                  {opt.shortLabel}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Uploaded Files */}
                <section>
                  <div className="mb-2 flex items-center justify-between">
                    <span
                      className="text-[11.5px] font-medium"
                      style={{ color: "var(--text-muted)" }}
                    >
                      已上传文件（uploads/）
                    </span>
                    <button
                      type="button"
                      onClick={() => void uploadFiles()}
                      className="navis-row-hover flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium"
                      style={{ color: "var(--accent)" }}
                    >
                      <Upload className="size-3.5" />
                      <span>上传文件</span>
                    </button>
                  </div>

                  {uploads.length === 0 ? (
                    <div
                      className="rounded-xl border border-dashed px-3.5 py-4 text-center text-[12px]"
                      style={{
                        borderColor: "var(--border-default)",
                        color: "var(--text-muted)",
                      }}
                    >
                      可直接将文件拖入对话窗口，或点击上方上传。
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {uploads.map((file) => (
                        <div
                          key={file.id}
                          className="flex items-center gap-2.5 rounded-xl border px-3 py-2"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <Paperclip
                            className="size-3.5 shrink-0"
                            style={{ color: "var(--text-muted)" }}
                          />
                          <div className="min-w-0 flex-1">
                            <div
                              className="truncate text-[12.5px] font-medium"
                              style={{ color: "var(--text-primary)" }}
                              title={file.relativePath}
                            >
                              {file.name}
                            </div>
                            <div
                              className="text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {formatBytes(file.sizeBytes)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : (
              /* Outputs Tab: List or Inline Preview */
              <div className="pt-2">
                {previewArtifact && !previewModalOpen ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={closePreview}
                        className="navis-row-hover flex items-center gap-1 rounded-md px-2 py-1 text-[12px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <ArrowLeft className="size-3.5" />
                        <span>返回列表</span>
                      </button>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setPreviewModalOpen(true)}
                          className="navis-row-hover rounded-md p-1.5"
                          style={{ color: "var(--text-secondary)" }}
                          title="大视窗预览"
                          aria-label="大视窗预览"
                        >
                          <Maximize2 className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void revealOutputArtifact(
                              previewArtifact.relativePath,
                            )
                          }
                          className="navis-row-hover rounded-md p-1.5"
                          style={{ color: "var(--text-secondary)" }}
                          title="在文件夹中显示"
                          aria-label="在文件夹中显示"
                        >
                          <FolderOpen className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void exportArtifact(previewArtifact.relativePath)
                          }
                          className="navis-accent-btn flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-medium"
                        >
                          <Download className="size-3" />
                          <span>导出</span>
                        </button>
                      </div>
                    </div>

                    <div
                      className="rounded-xl border p-3"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="truncate text-[13px] font-semibold"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {previewArtifact.name}
                      </div>
                      <div
                        className="mt-0.5 text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {formatBytes(previewArtifact.sizeBytes)}
                        {previewArtifact.truncated ? " · 已截断预览" : ""}
                      </div>

                      <div
                        className="mt-3 max-h-[58vh] overflow-auto border-t pt-3"
                        style={{ borderColor: "var(--border-subtle)" }}
                      >
                        {previewArtifact.mimeType.startsWith("image/") &&
                        previewArtifact.encoding === "base64" ? (
                          <img
                            src={`data:${previewArtifact.mimeType};base64,${previewArtifact.content}`}
                            alt={previewArtifact.name}
                            className="mx-auto max-h-[52vh] rounded-lg"
                          />
                        ) : previewArtifact.encoding === "utf8" ? (
                          isMarkdownArtifact(
                            previewArtifact.name,
                            previewArtifact.mimeType,
                          ) ? (
                            <MarkdownView content={previewArtifact.content} />
                          ) : (
                            <pre
                              className="overflow-x-auto rounded-lg p-2.5 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap select-text"
                              style={{
                                backgroundColor: "var(--bg-code)",
                                color: "var(--text-primary)",
                              }}
                            >
                              {previewArtifact.content}
                            </pre>
                          )
                        ) : (
                          <div
                            className="py-8 text-center text-[12px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            二进制文件暂不支持直接预览，请导出或在文件夹中打开。
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                ) : outputs.length === 0 ? (
                  <div
                    className="rounded-xl border border-dashed px-4 py-8 text-center text-[12px] leading-relaxed"
                    style={{
                      borderColor: "var(--border-default)",
                      color: "var(--text-muted)",
                    }}
                  >
                    任务生成的报告、表格、图片或代码产物（outputs/）将自动显示在这里，支持实时预览与一键导出。
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {outputs.map((art) => {
                      const isMd = isMarkdownArtifact(art.name, art.mimeType);
                      return (
                        <div
                          key={art.relativePath}
                          onClick={() =>
                            void openArtifactPreview(art.relativePath, false)
                          }
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              void openArtifactPreview(art.relativePath, false);
                            }
                          }}
                          className="navis-elevated-hover group flex cursor-pointer items-center gap-2.5 rounded-xl border p-2.5"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <div
                            className="flex size-8 shrink-0 items-center justify-center rounded-lg"
                            style={{
                              backgroundColor: "var(--accent-soft)",
                              color: "var(--accent)",
                            }}
                          >
                            {art.isPreviewableImage ? (
                              <Image className="size-4" />
                            ) : isMd ? (
                              <FileText className="size-4" />
                            ) : (
                              <FileCode2 className="size-4" />
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div
                              className="truncate text-[13px] font-medium"
                              style={{ color: "var(--text-primary)" }}
                              title={art.relativePath}
                            >
                              {art.name}
                            </div>
                            <div
                              className="mt-0.5 text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {formatBytes(art.sizeBytes)} ·{" "}
                              {formatShortTime(art.modifiedAt)}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void revealOutputArtifact(art.relativePath);
                              }}
                              className="navis-row-hover rounded p-1.5"
                              style={{ color: "var(--text-muted)" }}
                              title="在文件夹中显示"
                              aria-label={`在文件夹中显示 ${art.name}`}
                            >
                              <ExternalLink className="size-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void exportArtifact(art.relativePath);
                              }}
                              className="navis-row-hover rounded p-1.5"
                              style={{ color: "var(--text-muted)" }}
                              title="导出到本地"
                              aria-label={`导出 ${art.name}`}
                            >
                              <Download className="size-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Large Artifact Preview Modal */}
      {previewArtifact && previewModalOpen && (
        <div
          className="cds-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-6"
          onClick={() => setPreviewModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={previewArtifact.name}
            className="cds-dialog-panel flex max-h-[84vh] w-full max-w-3xl flex-col overflow-hidden rounded-[18px]"
            style={{
              backgroundColor: "var(--bg-elevated)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center justify-between border-b px-5 py-3.5"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="min-w-0">
                <h4
                  className="truncate text-[14px] font-semibold"
                  style={{ color: "var(--text-primary)" }}
                >
                  {previewArtifact.name}
                </h4>
                <div
                  className="mt-0.5 text-[11.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {previewArtifact.mimeType} ·{" "}
                  {formatBytes(previewArtifact.sizeBytes)}
                  {previewArtifact.truncated ? " · 内容已截断" : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void revealOutputArtifact(previewArtifact.relativePath)
                  }
                  className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px]"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <FolderOpen className="size-3.5" />
                  <span>在文件夹中显示</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void exportArtifact(previewArtifact.relativePath)
                  }
                  className="navis-accent-btn flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                >
                  <Download className="size-3.5" />
                  <span>导出</span>
                </button>
                <button
                  type="button"
                  onClick={closePreview}
                  className="navis-row-hover rounded-lg p-1.5"
                  style={{ color: "var(--text-muted)" }}
                  aria-label="关闭预览"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto p-6">
              {previewArtifact.mimeType.startsWith("image/") &&
              previewArtifact.encoding === "base64" ? (
                <img
                  src={`data:${previewArtifact.mimeType};base64,${previewArtifact.content}`}
                  alt={previewArtifact.name}
                  className="mx-auto max-h-[68vh] rounded-xl"
                />
              ) : previewArtifact.encoding === "utf8" ? (
                isMarkdownArtifact(
                  previewArtifact.name,
                  previewArtifact.mimeType,
                ) ? (
                  <MarkdownView content={previewArtifact.content} />
                ) : (
                  <pre
                    className="overflow-x-auto rounded-xl p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre-wrap select-text"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {previewArtifact.content}
                  </pre>
                )
              ) : (
                <div
                  className="py-12 text-center text-[13px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  二进制文件（{previewArtifact.mimeType}），请点击「导出」后使用本地程序打开。
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
