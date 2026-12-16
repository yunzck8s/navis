import type {
  ApprovalDecision,
  PendingApproval,
  PendingDialog,
} from "@navis/ipc-contract";
import {
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  FileDiff,
  HelpCircle,
  Hexagon,
  Pencil,
  ShieldAlert,
  ShieldOff,
  TriangleAlert,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { formatToolAction } from "../lib/modelConfig";
import { useAppStore } from "../store/useAppStore";

const LazyMonacoDiffModal = lazy(() =>
  import("./k8s/YamlEditorTab").then((m) => ({
    default: m.MonacoDiffModal,
  })),
);

interface ApprovalCardProps {
  approval: PendingApproval;
  isPrimary?: boolean;
  onDecide: (
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string,
    updatedInput?: Record<string, unknown>,
  ) => void;
}

function isInteractiveFocusedElement(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    tag === "BUTTON" ||
    tag === "A" ||
    el.isContentEditable
  );
}

export function ApprovalCard({
  approval,
  isPrimary = true,
  onDecide,
}: ApprovalCardProps) {
  const [denyReason, setDenyReason] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(Boolean(approval.diffPreview));
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [editInputOpen, setEditInputOpen] = useState(false);
  const [editedInputText, setEditedInputText] = useState(() =>
    JSON.stringify(approval.input ?? {}, null, 2),
  );
  const [editInputError, setEditInputError] = useState<string | null>(null);
  const isRwdUpgrade = approval.kind === "upgrade_rwd";
  const isCanUseTool = approval.kind === "can_use_tool";
  const isDestructive = approval.riskLevel === "destructive";
  const isHigh = approval.riskLevel === "high" || isDestructive;

  useEffect(() => {
    setEditInputOpen(false);
    setEditedInputText(JSON.stringify(approval.input ?? {}, null, 2));
    setEditInputError(null);
  }, [approval.id, approval.input]);

  const resolveUpdatedInput = (): {
    ok: boolean;
    value?: Record<string, unknown>;
  } => {
    if (!editInputOpen || !isCanUseTool) return { ok: true };
    try {
      const parsed: unknown = JSON.parse(editedInputText);
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        setEditInputError("参数必须是有效的 JSON 对象");
        return { ok: false };
      }
      setEditInputError(null);
      return { ok: true, value: parsed as Record<string, unknown> };
    } catch {
      setEditInputError("JSON 语法无效，请检查后重试");
      return { ok: false };
    }
  };

  const handleAllow = (decision: "allow" | "allow_always") => {
    const resolved = resolveUpdatedInput();
    if (!resolved.ok) return;
    if (resolved.value) {
      onDecide(approval.id, decision, undefined, resolved.value);
    } else {
      onDecide(approval.id, decision);
    }
  };

  const latestShortcutHandlersRef = useRef<{
    handleAllow: (decision: "allow" | "allow_always") => void;
    onDeny: () => void;
  }>({
    handleAllow: () => undefined,
    onDeny: () => undefined,
  });
  latestShortcutHandlersRef.current = {
    handleAllow,
    onDeny: () => onDecide(approval.id, "deny", denyReason.trim() || undefined),
  };

  useEffect(() => {
    if (!isPrimary || isRwdUpgrade || diffModalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const { settingsOpen, commandPaletteOpen, previewModalOpen } =
        useAppStore.getState();
      if (settingsOpen || commandPaletteOpen || previewModalOpen) return;
      if (document.querySelector('[role="dialog"]')) return;

      if (e.key === "Escape") {
        e.preventDefault();
        latestShortcutHandlersRef.current.onDeny();
        return;
      }
      if (isInteractiveFocusedElement(document.activeElement)) {
        return;
      }
      if (e.key === "1" || e.key === "Enter") {
        e.preventDefault();
        latestShortcutHandlersRef.current.handleAllow("allow");
      } else if (e.key === "2" && !isDestructive) {
        e.preventDefault();
        latestShortcutHandlersRef.current.handleAllow("allow_always");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [diffModalOpen, isDestructive, isPrimary, isRwdUpgrade]);

  const kindLabel =
    approval.kind === "mcp_mutating"
      ? "MCP 写入操作"
      : isRwdUpgrade
        ? "目录权限升级"
        : formatToolAction(approval.toolName, approval.input).label;

  return (
    <div
      role="alertdialog"
      aria-label={approval.title}
      data-testid={`approval-card-${approval.id}`}
      className="rounded-xl border p-4 transition-all"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: isHigh ? "var(--danger)" : "var(--border-machined)",
        boxShadow: "var(--specular-top), var(--shadow-popover)",
      }}
    >
      <div className="flex items-start gap-3">
        <div
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg"
          style={{
            backgroundColor: isHigh
              ? "var(--danger-soft)"
              : "var(--claude-soft)",
            color: isHigh ? "var(--danger)" : "var(--claude)",
          }}
        >
          {isHigh ? (
            <TriangleAlert className="size-4" />
          ) : (
            <ShieldAlert className="size-4" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h4
              className="text-[13.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {approval.title}
            </h4>
            {isHigh && (
              <span
                className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                style={{
                  backgroundColor: "var(--danger-soft)",
                  color: "var(--danger)",
                }}
              >
                {isDestructive ? "破坏性操作" : "高风险"}
              </span>
            )}
            {approval.clusterId && (
              <span
                data-testid="approval-cluster-pill"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                <Hexagon className="size-3" />
                <span>{approval.clusterId}</span>
              </span>
            )}
            <span
              className="rounded-md px-1.5 py-0.5 text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              {kindLabel}
            </span>
          </div>

          <p
            className="mt-1 text-[12.5px] leading-relaxed select-text"
            style={{ color: "var(--text-secondary)" }}
          >
            {approval.summary}
          </p>

          {/* Collapsible Diff / Input Preview */}
          <div className="mt-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setDetailsOpen((v) => !v)}
                className="flex items-center gap-1 text-[11.5px] font-medium transition-opacity hover:opacity-80"
                style={{ color: "var(--text-muted)" }}
              >
                {detailsOpen ? (
                  <ChevronDown className="size-3.5" />
                ) : (
                  <ChevronRight className="size-3.5" />
                )}
                <span>
                  {approval.diffPreview
                    ? detailsOpen
                      ? "收起变更预览"
                      : "查看变更预览"
                    : detailsOpen
                      ? "收起调用参数"
                      : "查看调用参数"}
                </span>
              </button>

              <div className="flex items-center gap-2">
                {isCanUseTool && (
                  <button
                    type="button"
                    data-testid="approval-edit-input-toggle"
                    onClick={() => {
                      setEditInputOpen((v) => !v);
                      setEditInputError(null);
                    }}
                    className="cds-ghost-btn inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      borderColor: editInputOpen
                        ? "var(--accent)"
                        : "var(--border-default)",
                      color: editInputOpen
                        ? "var(--accent)"
                        : "var(--text-secondary)",
                    }}
                  >
                    <Pencil className="size-3" />
                    <span>{editInputOpen ? "取消编辑" : "编辑参数"}</span>
                  </button>
                )}

                {approval.diffPreview && (
                  <button
                    type="button"
                    onClick={() => setDiffModalOpen(true)}
                    className="cds-ghost-btn inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                    style={{
                      borderColor: "var(--border-default)",
                      color: "var(--accent)",
                    }}
                  >
                    <FileDiff className="size-3" />
                    <span>查看完整对比 (Monaco)</span>
                  </button>
                )}
              </div>
            </div>

            {editInputOpen && isCanUseTool && (
              <div className="mt-2 space-y-1.5">
                <textarea
                  data-testid="approval-edit-input-textarea"
                  value={editedInputText}
                  onChange={(e) => {
                    setEditedInputText(e.target.value);
                    if (editInputError) setEditInputError(null);
                  }}
                  rows={5}
                  spellCheck={false}
                  className="w-full rounded-xl border p-2.5 font-mono text-[11.5px] leading-relaxed outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    borderColor: editInputError
                      ? "var(--danger)"
                      : "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                />
                {editInputError && (
                  <p
                    className="text-[11px] font-medium"
                    style={{ color: "var(--danger)" }}
                  >
                    {editInputError}
                  </p>
                )}
              </div>
            )}

            {detailsOpen && (
              <pre
                className="mt-2 max-h-40 overflow-auto rounded-xl border p-3 font-mono text-[11.5px] leading-relaxed select-text"
                style={{
                  backgroundColor: "var(--bg-code)",
                  borderColor: "var(--border-hairline)",
                  color: "var(--text-secondary)",
                }}
              >
                {approval.diffPreview
                  ? approval.diffPreview.split(/\r?\n/).map((line, idx) => {
                      const isAdd =
                        line.startsWith("+") && !line.startsWith("+++");
                      const isDel =
                        line.startsWith("-") && !line.startsWith("---");
                      return (
                        <div
                          key={idx}
                          className="rounded-sm px-1"
                          style={
                            isAdd
                              ? {
                                  backgroundColor: "var(--diff-add-bg)",
                                  color: "var(--success)",
                                }
                              : isDel
                                ? {
                                    backgroundColor: "var(--diff-del-bg)",
                                    color: "var(--danger)",
                                  }
                                : undefined
                          }
                        >
                          {line || " "}
                        </div>
                      );
                    })
                  : JSON.stringify(approval.input, null, 2)}
              </pre>
            )}
          </div>

          {/* Action bar */}
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {isRwdUpgrade ? (
              <button
                type="button"
                onClick={() => onDecide(approval.id, "upgrade_rwd")}
                className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium text-white transition-opacity hover:opacity-90"
                style={{ backgroundColor: "var(--warning)" }}
              >
                <Check className="size-3.5" />
                <span>升级为可写可删并允许</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => handleAllow("allow")}
                  className="navis-accent-btn flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                >
                  <Check className="size-3.5" />
                  <span>允许本次</span>
                  {isPrimary && (
                    <kbd className="rounded bg-white/20 px-1 font-mono text-[10px]">
                      1
                    </kbd>
                  )}
                </button>
                {!isDestructive && (
                  <button
                    type="button"
                    onClick={() => handleAllow("allow_always")}
                    className="cds-ghost-btn flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                    style={{
                      borderColor: "var(--border-machined)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <CheckCheck className="size-3.5" />
                    <span>本会话允许</span>
                    {isPrimary && (
                      <kbd
                        className="rounded px-1 font-mono text-[10px]"
                        style={{
                          backgroundColor: "var(--bg-hover)",
                          color: "var(--text-muted)",
                        }}
                      >
                        2
                      </kbd>
                    )}
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() =>
                onDecide(approval.id, "deny", denyReason.trim() || undefined)
              }
              className="cds-ghost-btn flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
              style={{
                borderColor: "var(--border-hairline)",
                color: "var(--text-secondary)",
              }}
            >
              <ShieldOff className="size-3.5" />
              <span>拒绝</span>
              {isPrimary && !isRwdUpgrade && (
                <kbd
                  className="rounded px-1 font-mono text-[10px]"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--text-muted)",
                  }}
                >
                  Esc
                </kbd>
              )}
            </button>

            <input
              type="text"
              value={denyReason}
              onChange={(e) => setDenyReason(e.target.value)}
              placeholder="告诉助手改为如何处理（可选，拒绝时一并发送）…"
              className="ml-auto min-w-[180px] flex-1 rounded-lg border px-2.5 py-1.5 text-[12px] outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-hairline)",
                color: "var(--text-primary)",
              }}
            />
          </div>
        </div>
      </div>

      {diffModalOpen && approval.diffPreview && (
        <Suspense fallback={null}>
          <LazyMonacoDiffModal
            open={diffModalOpen}
            onClose={() => setDiffModalOpen(false)}
            title={approval.title}
            subtitle={
              approval.clusterId
                ? `集群: ${approval.clusterId} · ${approval.summary}`
                : approval.summary
            }
            unifiedDiff={approval.diffPreview}
          />
        </Suspense>
      )}
    </div>
  );
}

interface ElicitationCardProps {
  dialog: PendingDialog;
  onAnswer: (
    dialogId: string,
    answer: {
      selectedValues?: string[];
      customText?: string;
      cancelled?: boolean;
    },
  ) => void;
}

export function ElicitationCard({ dialog, onAnswer }: ElicitationCardProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [customText, setCustomText] = useState("");

  const toggleOption = (val: string) => {
    if (dialog.multiSelect) {
      setSelected((prev) =>
        prev.includes(val) ? prev.filter((v) => v !== val) : [...prev, val],
      );
    } else {
      setSelected([val]);
    }
  };

  return (
    <div
      data-testid={`dialog-card-${dialog.id}`}
      className="rounded-2xl border p-4"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-machined)",
        boxShadow: "var(--specular-top), var(--shadow-popover)",
      }}
    >
      <div className="flex items-start gap-3">
        <div
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg"
          style={{
            backgroundColor: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          <HelpCircle className="size-4" />
        </div>

        <div className="min-w-0 flex-1">
          <h4
            className="text-[13.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            {dialog.title}
          </h4>
          <p
            className="mt-1 text-[12.5px] leading-relaxed select-text"
            style={{ color: "var(--text-secondary)" }}
          >
            {dialog.prompt}
          </p>

          {dialog.options.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {dialog.options.map((opt) => {
                const isSelected = selected.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => toggleOption(opt.value)}
                    className="rounded-xl border px-3 py-1.5 text-left text-[12.5px] transition-colors"
                    style={
                      isSelected
                        ? {
                            borderColor: "var(--accent)",
                            backgroundColor: "var(--accent-soft)",
                            color: "var(--accent)",
                          }
                        : {
                            borderColor: "var(--border-default)",
                            backgroundColor: "var(--bg-canvas)",
                            color: "var(--text-primary)",
                          }
                    }
                  >
                    <div className="font-medium">{opt.label}</div>
                    {opt.description && (
                      <div
                        className="mt-0.5 text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {opt.description}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {dialog.allowCustomText && (
            <input
              type="text"
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder="或输入自定义回复…"
              className="mt-3 w-full rounded-xl border px-3 py-2 text-[12.5px] outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          )}

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onAnswer(dialog.id, {
                  selectedValues: selected,
                  customText: customText.trim() || undefined,
                })
              }
              disabled={selected.length === 0 && !customText.trim()}
              className="navis-accent-btn rounded-lg px-3.5 py-1.5 text-[12px] font-medium"
            >
              提交回复
            </button>
            <button
              type="button"
              onClick={() => onAnswer(dialog.id, { cancelled: true })}
              className="navis-row-hover rounded-lg border px-3 py-1.5 text-[12px]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--text-secondary)",
              }}
            >
              取消
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
