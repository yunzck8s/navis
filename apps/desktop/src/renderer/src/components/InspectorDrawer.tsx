import {
  Blocks,
  Download,
  Eye,
  FileText,
  Folder,
  FolderPlus,
  Image,
  Plug,
  X,
} from "lucide-react";
import type { MountMode } from "@navis/ipc-contract";
import { formatBytes } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

const MOUNT_MODES: Array<{ id: MountMode; label: string; title: string }> = [
  { id: "ro", label: "RO", title: "Read-Only" },
  { id: "rw", label: "RW", title: "Read/Write (Delete blocked)" },
  { id: "rwd", label: "RWD", title: "Read/Write/Delete" },
  { id: "off", label: "OFF", title: "Temporarily unmounted" },
];

export function InspectorDrawer() {
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const activeSession = useAppStore((s) => s.activeSession);
  const skills = useAppStore((s) => s.skills);
  const mcpServers = useAppStore((s) => s.mcpServers);
  const previewArtifact = useAppStore((s) => s.previewArtifact);

  const addFolderMount = useAppStore((s) => s.addFolderMount);
  const updateFolderMountMode = useAppStore((s) => s.updateFolderMountMode);
  const openArtifactPreview = useAppStore((s) => s.openArtifactPreview);
  const exportArtifact = useAppStore((s) => s.exportArtifact);
  const closePreview = useAppStore((s) => s.closePreview);
  const toggleSkill = useAppStore((s) => s.toggleSkill);

  if (!inspectorOpen) return null;

  return (
    <>
      <aside
        className="flex w-[308px] shrink-0 flex-col border-l text-xs"
        style={{
          backgroundColor: "var(--bg-sidebar)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3.5">
          {/* 1. Workspace Folders */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3
                className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider uppercase"
                style={{ color: "var(--fg-muted)" }}
              >
                <Folder className="size-3.5" />
                Workspace Folders
              </h3>
              <button
                type="button"
                onClick={() => void addFolderMount()}
                className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium hover:bg-black/5 dark:hover:bg-white/10"
                style={{ color: "var(--accent)" }}
              >
                <FolderPlus className="size-3" />
                Add
              </button>
            </div>

            {!activeSession || activeSession.mounts.length === 0 ? (
              <div
                className="rounded-lg border border-dashed p-3 text-[11px]"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--fg-muted)",
                }}
              >
                No folders mounted. Add a host directory with RO, RW (No Delete), or RWD access.
              </div>
            ) : (
              <div className="space-y-2">
                {activeSession.mounts.map((m) => (
                  <div
                    key={m.id}
                    className="rounded-lg border p-2.5"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="truncate font-medium">{m.name}</div>
                    <div
                      className="mt-0.5 truncate font-mono text-[10px]"
                      style={{ color: "var(--fg-muted)" }}
                      title={m.hostPath}
                    >
                      {m.hostPath}
                    </div>
                    <div className="mt-2 flex items-center gap-1">
                      {MOUNT_MODES.map((mode) => {
                        const active = m.mode === mode.id;
                        return (
                          <button
                            key={mode.id}
                            type="button"
                            title={mode.title}
                            onClick={() => void updateFolderMountMode(m.id, mode.id)}
                            className="flex-1 rounded py-0.5 text-[10px] font-semibold transition-colors"
                            style={
                              active
                                ? {
                                    backgroundColor:
                                      mode.id === "rwd"
                                        ? "rgba(229, 100, 100, 0.18)"
                                        : mode.id === "off"
                                          ? "var(--bg-elevated)"
                                          : "var(--accent-soft)",
                                    color:
                                      mode.id === "rwd"
                                        ? "var(--danger)"
                                        : mode.id === "off"
                                          ? "var(--fg-muted)"
                                          : "var(--accent)",
                                  }
                                : { color: "var(--fg-muted)" }
                            }
                          >
                            {mode.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 2. Outputs & Artifacts */}
          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3
                className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider uppercase"
                style={{ color: "var(--fg-muted)" }}
              >
                <FileText className="size-3.5" />
                Outputs &amp; Artifacts
              </h3>
              <span
                className="rounded px-1.5 py-0.5 text-[10px]"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--fg-muted)",
                }}
              >
                {activeSession?.outputs.length ?? 0}
              </span>
            </div>

            {!activeSession || activeSession.outputs.length === 0 ? (
              <div
                className="rounded-lg border border-dashed p-3 text-[11px]"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--fg-muted)",
                }}
              >
                Files generated in <code className="font-mono">outputs/</code> appear here automatically for preview &amp; export.
              </div>
            ) : (
              <div className="space-y-1.5">
                {activeSession.outputs.map((art) => (
                  <div
                    key={art.relativePath}
                    className="flex items-center gap-2 rounded-lg border p-2"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    {art.isPreviewableImage ? (
                      <Image className="size-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    ) : (
                      <FileText className="size-3.5 shrink-0" style={{ color: "var(--accent)" }} />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium" title={art.relativePath}>
                        {art.name}
                      </div>
                      <div className="text-[10px]" style={{ color: "var(--fg-muted)" }}>
                        {formatBytes(art.sizeBytes)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void openArtifactPreview(art.relativePath)}
                      className="rounded p-1 hover:bg-black/5 dark:hover:bg-white/10"
                      title="Preview artifact"
                    >
                      <Eye className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void exportArtifact(art.relativePath)}
                      className="rounded p-1 hover:bg-black/5 dark:hover:bg-white/10"
                      title="Export to host folder"
                    >
                      <Download className="size-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* 3. Active Skills & MCP */}
          <section>
            <h3
              className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wider uppercase"
              style={{ color: "var(--fg-muted)" }}
            >
              <Blocks className="size-3.5" />
              Active Skills &amp; MCP
            </h3>

            <div className="space-y-1.5">
              {skills.map((skill) => (
                <label
                  key={skill.id}
                  className="flex cursor-pointer items-center justify-between rounded-lg border px-2.5 py-2"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="min-w-0 pr-2">
                    <div className="truncate font-medium">{skill.name}</div>
                    <div className="text-[10px]" style={{ color: "var(--fg-muted)" }}>
                      {skill.category} · {skill.tier}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={skill.enabled}
                    onChange={(e) => void toggleSkill(skill.id, e.target.checked)}
                    className="accent-[#df7d5b]"
                  />
                </label>
              ))}

              <div className="pt-1">
                {mcpServers.map((srv) => (
                  <div
                    key={srv.id}
                    className="mt-1 flex items-center justify-between rounded-lg border px-2.5 py-1.5"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      <Plug className="size-3" style={{ color: "var(--fg-muted)" }} />
                      <span className="truncate">{srv.name}</span>
                    </span>
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{
                        backgroundColor:
                          srv.status === "connected"
                            ? "var(--success)"
                            : srv.status === "error"
                              ? "var(--danger)"
                              : "var(--fg-muted)",
                      }}
                      title={srv.status}
                    />
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
      </aside>

      {/* Artifact Preview Modal */}
      {previewArtifact && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-xs"
          onClick={closePreview}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center justify-between border-b px-4 py-3"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <div>
                <h4 className="text-sm font-semibold">{previewArtifact.name}</h4>
                <div className="text-[11px]" style={{ color: "var(--fg-muted)" }}>
                  {previewArtifact.mimeType} · {formatBytes(previewArtifact.sizeBytes)}
                  {previewArtifact.truncated && " · Preview truncated"}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void exportArtifact(previewArtifact.relativePath)}
                  className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  <Download className="size-3.5" />
                  Export
                </button>
                <button
                  type="button"
                  onClick={closePreview}
                  className="rounded-lg p-1.5 hover:bg-black/10 dark:hover:bg-white/10"
                  aria-label="Close preview"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-auto p-4">
              {previewArtifact.mimeType.startsWith("image/") &&
              previewArtifact.encoding === "base64" ? (
                <img
                  src={`data:${previewArtifact.mimeType};base64,${previewArtifact.content}`}
                  alt={previewArtifact.name}
                  className="mx-auto max-h-[65vh] rounded-lg"
                />
              ) : previewArtifact.encoding === "utf8" ? (
                <pre
                  className="overflow-x-auto rounded-lg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap select-text"
                  style={{ backgroundColor: "var(--bg-canvas)" }}
                >
                  {previewArtifact.content}
                </pre>
              ) : (
                <div className="py-10 text-center text-xs" style={{ color: "var(--fg-muted)" }}>
                  Binary file ({previewArtifact.mimeType}). Click Export to open on host.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
