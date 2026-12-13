import { useState } from "react";
import {
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  HelpCircle,
  ShieldAlert,
  ShieldOff,
  TriangleAlert,
} from "lucide-react";
import type {
  ApprovalDecision,
  PendingApproval,
  PendingDialog,
} from "@navis/ipc-contract";
import { formatToolAction } from "../lib/modelConfig";

interface ApprovalCardProps {
  approval: PendingApproval;
  onDecide: (
    approvalId: string,
    decision: ApprovalDecision,
    reason?: string,
  ) => void;
}

export function ApprovalCard({ approval, onDecide }: ApprovalCardProps) {
  const [denyReason, setDenyReason] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(Boolean(approval.diffPreview));
  const isRwdUpgrade = approval.kind === "upgrade_rwd";
  const isHigh = approval.riskLevel === "high";

  const riskLabel =
    approval.riskLevel === "high"
      ? "高风险"
      : approval.riskLevel === "medium"
        ? "中风险"
        : "低风险";

  const kindLabel =
    approval.kind === "mcp_mutating"
      ? "MCP 写入操作"
      : isRwdUpgrade
        ? "目录权限升级"
        : formatToolAction(approval.toolName, approval.input).label;

  return (
    <div
      data-testid={`approval-card-${approval.id}`}
      className="rounded-2xl border p-4 transition-all"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: isHigh
          ? "rgba(224, 108, 101, 0.42)"
          : "rgba(229, 169, 59, 0.36)",
        boxShadow: "var(--shadow-composer)",
      }}
    >
      <div className="flex items-start gap-3">
        <div
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg"
          style={{
            backgroundColor: isHigh
              ? "var(--danger-soft)"
              : "var(--warning-soft)",
            color: isHigh ? "var(--danger)" : "var(--warning)",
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
            <span
              className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
              style={{
                backgroundColor: isHigh
                  ? "var(--danger-soft)"
                  : "var(--warning-soft)",
                color: isHigh ? "var(--danger)" : "var(--warning)",
              }}
            >
              {riskLabel}
            </span>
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

            {detailsOpen && (
              <pre
                className="mt-2 max-h-40 overflow-auto rounded-xl border p-3 font-mono text-[11.5px] leading-relaxed select-text"
                style={{
                  backgroundColor: "var(--bg-code)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                {approval.diffPreview ??
                  JSON.stringify(approval.input, null, 2)}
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
                升级为可写可删并允许
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onDecide(approval.id, "allow")}
                  className="navis-accent-btn flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                >
                  <Check className="size-3.5" />
                  允许本次
                </button>
                <button
                  type="button"
                  onClick={() => onDecide(approval.id, "allow_always")}
                  className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium"
                  style={{
                    borderColor: "var(--border-default)",
                    color: "var(--text-primary)",
                  }}
                >
                  <CheckCheck className="size-3.5" />
                  本会话允许
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() =>
                onDecide(approval.id, "deny", denyReason.trim() || undefined)
              }
              className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors hover:bg-red-500/10"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--danger)",
              }}
            >
              <ShieldOff className="size-3.5" />
              拒绝
            </button>

            <input
              type="text"
              value={denyReason}
              onChange={(e) => setDenyReason(e.target.value)}
              placeholder="可选：填写备注或拒绝原因…"
              className="ml-auto min-w-[160px] flex-1 rounded-lg border px-2.5 py-1.5 text-[12px] outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>
        </div>
      </div>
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
        borderColor: "rgba(91, 141, 239, 0.35)",
        boxShadow: "var(--shadow-composer)",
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
