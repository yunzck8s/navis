import { useState } from "react";
import {
  Check,
  CheckCheck,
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

interface ApprovalCardProps {
  approval: PendingApproval;
  onDecide: (approvalId: string, decision: ApprovalDecision, reason?: string) => void;
}

export function ApprovalCard({ approval, onDecide }: ApprovalCardProps) {
  const [denyReason, setDenyReason] = useState("");
  const isRwdUpgrade = approval.kind === "upgrade_rwd";

  return (
    <div
      data-testid={`approval-card-${approval.id}`}
      className="rounded-xl border p-4 shadow-sm"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor:
          approval.riskLevel === "high" ? "var(--danger)" : "var(--warning)",
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div
            className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg"
            style={{
              backgroundColor:
                approval.riskLevel === "high"
                  ? "rgba(229, 100, 100, 0.14)"
                  : "rgba(230, 162, 60, 0.16)",
              color:
                approval.riskLevel === "high"
                  ? "var(--danger)"
                  : "var(--warning)",
            }}
          >
            {approval.riskLevel === "high" ? (
              <TriangleAlert className="size-4" />
            ) : (
              <ShieldAlert className="size-4" />
            )}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h4 className="text-[13px] font-semibold">{approval.title}</h4>
              <span
                className="rounded px-1.5 py-0.5 font-mono text-[10px] uppercase"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--fg-secondary)",
                }}
              >
                {approval.kind === "mcp_mutating"
                  ? "MCP Mutating"
                  : isRwdUpgrade
                    ? "RW → RWD Upgrade"
                    : approval.toolName}
              </span>
            </div>
            <p
              className="mt-1 text-xs select-text"
              style={{ color: "var(--fg-secondary)" }}
            >
              {approval.summary}
            </p>
          </div>
        </div>
      </div>

      {approval.diffPreview ? (
        <pre
          className="mt-3 max-h-44 overflow-auto rounded-lg border p-2.5 font-mono text-[11px] select-text"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: "var(--border-subtle)",
          }}
        >
          {approval.diffPreview}
        </pre>
      ) : (
        <pre
          className="mt-3 max-h-36 overflow-auto rounded-lg border p-2.5 font-mono text-[11px] select-text"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: "var(--border-subtle)",
            color: "var(--fg-secondary)",
          }}
        >
          {JSON.stringify(approval.input, null, 2)}
        </pre>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {isRwdUpgrade ? (
          <button
            type="button"
            onClick={() => onDecide(approval.id, "upgrade_rwd")}
            className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
            style={{ backgroundColor: "var(--warning)" }}
          >
            <Check className="size-3.5" />
            Upgrade Folder to RWD &amp; Allow
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onDecide(approval.id, "allow")}
              className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Check className="size-3.5" />
              Approve Once
            </button>
            <button
              type="button"
              onClick={() => onDecide(approval.id, "allow_always")}
              className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-elevated)",
              }}
            >
              <CheckCheck className="size-3.5" />
              Allow for Session
            </button>
          </>
        )}

        <button
          type="button"
          onClick={() => onDecide(approval.id, "deny", denyReason || undefined)}
          className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium hover:bg-red-500/10"
          style={{
            borderColor: "var(--border-strong)",
            color: "var(--danger)",
          }}
        >
          <ShieldOff className="size-3.5" />
          Deny
        </button>

        <input
          type="text"
          value={denyReason}
          onChange={(e) => setDenyReason(e.target.value)}
          placeholder="Optional note / deny reason…"
          className="ml-auto min-w-[180px] flex-1 rounded-lg border px-2.5 py-1.5 text-xs outline-none select-text"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: "var(--border-subtle)",
          }}
        />
      </div>
    </div>
  );
}

interface ElicitationCardProps {
  dialog: PendingDialog;
  onAnswer: (
    dialogId: string,
    answer: { selectedValues?: string[]; customText?: string; cancelled?: boolean },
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
      className="rounded-xl border p-4 shadow-sm"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--accent)",
      }}
    >
      <div className="flex items-start gap-2.5">
        <div
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg"
          style={{
            backgroundColor: "var(--accent-soft)",
            color: "var(--accent)",
          }}
        >
          <HelpCircle className="size-4" />
        </div>
        <div className="flex-1">
          <h4 className="text-[13px] font-semibold">{dialog.title}</h4>
          <p
            className="mt-1 text-xs select-text"
            style={{ color: "var(--fg-secondary)" }}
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
                    className="rounded-lg border px-3 py-1.5 text-left text-xs transition-colors"
                    style={
                      isSelected
                        ? {
                            borderColor: "var(--accent)",
                            backgroundColor: "var(--accent-soft)",
                            color: "var(--accent)",
                          }
                        : {
                            borderColor: "var(--border-subtle)",
                            backgroundColor: "var(--bg-canvas)",
                          }
                    }
                  >
                    <div className="font-medium">{opt.label}</div>
                    {opt.description && (
                      <div
                        className="text-[11px]"
                        style={{ color: "var(--fg-muted)" }}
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
              placeholder="Or type a custom response…"
              className="mt-3 w-full rounded-lg border px-3 py-1.5 text-xs outline-none select-text"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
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
              className="rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              style={{ backgroundColor: "var(--accent)" }}
            >
              Submit Answer
            </button>
            <button
              type="button"
              onClick={() => onAnswer(dialog.id, { cancelled: true })}
              className="rounded-lg border px-3 py-1.5 text-xs"
              style={{
                borderColor: "var(--border-subtle)",
                color: "var(--fg-secondary)",
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
