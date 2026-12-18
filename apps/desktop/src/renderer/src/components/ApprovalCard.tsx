import type {
  ApprovalDecision,
  ApprovalResolvedOutcome,
  PendingDialog,
} from "@navis/ipc-contract";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock,
  FileDiff,
  Globe,
  Hexagon,
  Loader2,
  Lock,
  LockOpen,
  Pencil,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Square,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { formatToolAction } from "../lib/modelConfig";
import {
  type DecideApprovalOptions,
  type StorePendingApproval,
  useAppStore,
} from "../store/useAppStore";
import { extractCanonicalWebFetchOrigin } from "./turnStatus/ToolStepView";
import { UnifiedDiffView } from "./turnStatus/UnifiedDiffView";
import { NavisIcon } from "./ui/NavisIcon";

const LazyMonacoDiffModal = lazy(() =>
  import("./k8s/YamlEditorTab").then((m) => ({
    default: m.MonacoDiffModal,
  })),
);

export interface ApprovalCardCommandHandle {
  approvalId: string;
  isRwdUpgrade: boolean;
  isDestructive: boolean;
  canRemember: boolean;
  canEditInput: boolean;
  allow: () => void;
  allowAlways: () => void;
  deny: () => void;
  toggleEditInput: () => void;
  toggleDetails: () => void;
}

export interface ApprovalArbiterContextValue {
  activeApprovalId: string | null;
  resolveActiveApprovalIdNow: () => string | null;
  editingApprovalInputId: string | null;
  setApprovalDrawerOpen: (source: "k8s" | "ssh", open: boolean) => void;
  setEditingApprovalInputId: (approvalId: string | null) => void;
  armHandoffLock: () => void;
  registerApprovalCard: (handle: ApprovalCardCommandHandle) => () => void;
}

export const ApprovalArbiterContext =
  createContext<ApprovalArbiterContextValue | null>(null);

export function useApprovalArbiter(): ApprovalArbiterContextValue | null {
  return useContext(ApprovalArbiterContext);
}

export type ApprovalCardApproval = StorePendingApproval & {
  outcome?: ApprovalResolvedOutcome;
  resolvedOutcome?: ApprovalResolvedOutcome;
  resolvedReason?: string;
  isElevated?: boolean;
};

export interface ApprovalCardProps {
  approval: ApprovalCardApproval;
  /** Centralized shortcut-target flag supplied by shell arbiter (falls back to context). */
  isActiveShortcutTarget?: boolean;
  /** Explicit terminal outcome override for settled cards (`approved | rejected | cancelled | timed_out`). */
  outcome?: ApprovalResolvedOutcome;
  resolvedReason?: string;
  submitting?: boolean;
  onDowngradeRwd?: (mountId?: string) => void;
  onDecide: (
    approvalId: string,
    decision: ApprovalDecision,
    reasonOrOptions?: string | DecideApprovalOptions,
    updatedInput?: Record<string, unknown>,
  ) => void;
}

const isMacPlatform =
  typeof navigator !== "undefined" &&
  /mac/i.test(navigator.platform || navigator.userAgent);

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function stableJson(val: unknown): string {
  try {
    return JSON.stringify(val ?? {});
  } catch {
    return "";
  }
}

function detectProdApproval(approval: ApprovalCardApproval): boolean {
  if (approval.isProdTarget) return true;
  if (
    approval.clusterId &&
    /(^|[-_/])(prod|production)($|[-_/])/i.test(approval.clusterId)
  ) {
    return true;
  }
  const inputObj = asRecord(approval.input);
  for (const key of ["clusterId", "hostId", "env", "envTag"]) {
    const val = inputObj?.[key];
    if (
      typeof val === "string" &&
      /(^|[-_/])(prod|production)($|[-_/])/i.test(val)
    ) {
      return true;
    }
  }
  return false;
}

function useApprovalCountdown(
  createdAt?: string,
  expiresAt?: string,
  timeoutMs?: number,
  disabled?: boolean,
): { remainingMs: number; totalMs: number } | null {
  const targetInfo = useMemo(() => {
    if (disabled) return null;
    const createdMs = createdAt ? Date.parse(createdAt) : NaN;
    if (expiresAt) {
      const expMs = Date.parse(expiresAt);
      if (Number.isFinite(expMs)) {
        const total =
          timeoutMs ??
          (Number.isFinite(createdMs) && expMs > createdMs
            ? expMs - createdMs
            : 300_000);
        return { expMs, totalMs: total };
      }
    }
    if (timeoutMs && Number.isFinite(createdMs)) {
      return { expMs: createdMs + timeoutMs, totalMs: timeoutMs };
    }
    return null;
  }, [createdAt, expiresAt, timeoutMs, disabled]);

  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!targetInfo) return undefined;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [targetInfo]);

  if (!targetInfo) return null;
  return {
    remainingMs: Math.max(0, targetInfo.expMs - nowMs),
    totalMs: Math.max(1, targetInfo.totalMs),
  };
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, "0")}`;
}

function getTerminalOutcomeMeta(outcome: ApprovalResolvedOutcome): {
  label: string;
  color: string;
  bg: string;
  border: string;
} {
  switch (outcome) {
    case "approved":
      return {
        label: "已批准",
        color: "var(--sem-success)",
        bg: "var(--sem-success-soft)",
        border: "var(--sem-success-border)",
      };
    case "rejected":
      return {
        label: "已拒绝",
        color: "var(--sem-danger)",
        bg: "var(--sem-danger-soft)",
        border: "var(--sem-danger-border)",
      };
    case "cancelled":
      return {
        label: "已取消",
        color: "var(--ink-tertiary)",
        bg: "var(--bg-hover)",
        border: "var(--border-subtle)",
      };
    case "timed_out":
      return {
        label: "已超时",
        color: "var(--sem-warning)",
        bg: "var(--sem-warning-soft)",
        border: "var(--sem-warning-border)",
      };
  }
}

export function ApprovalCard({
  approval,
  isActiveShortcutTarget,
  outcome: outcomeProp,
  resolvedReason: resolvedReasonProp,
  submitting: submittingProp,
  onDowngradeRwd,
  onDecide,
}: ApprovalCardProps) {
  const arbiter = useApprovalArbiter();
  const storeSubmitting = useAppStore(
    (s) => s.submittingApprovalIds?.[approval.id] ?? false,
  );
  const storeResolved = useAppStore(
    (s) => s.resolvedApprovalsById?.[approval.id],
  );
  const mountRecord = useAppStore((s) =>
    approval.mountId
      ? s.activeSession?.mounts.find((m) => m.id === approval.mountId)
      : undefined,
  );

  const effectiveOutcome =
    outcomeProp ??
    approval.outcome ??
    approval.resolvedOutcome ??
    storeResolved?.outcome;
  const effectiveResolvedReason =
    resolvedReasonProp ?? approval.resolvedReason ?? storeResolved?.reason;
  const isSubmitting = Boolean(submittingProp ?? storeSubmitting) && !effectiveOutcome;

  const isRwdUpgrade = approval.kind === "upgrade_rwd";
  const isCanUseTool = approval.kind === "can_use_tool";
  const canEditChannelB = isCanUseTool && approval.editableInput !== false;
  const requiresReconfirm = Boolean(
    approval.requiresReconfirmation || approval.requiresReconfirm,
  );
  const isDestructive = approval.riskLevel === "destructive";
  const isProd = detectProdApproval(approval);
  const isHigh = approval.riskLevel === "high" || isDestructive || isProd;
  const isMutating =
    isRwdUpgrade ||
    approval.kind === "mcp_mutating" ||
    approval.riskLevel === "medium";
  const isShell = /^(bash|shell|run_command)$/i.test(approval.toolName);
  const isWebFetch = /^web_?fetch$/i.test(approval.toolName);

  const [denyReason, setDenyReason] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(Boolean(approval.diffPreview));
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [editInputOpen, setEditInputOpen] = useState(false);
  const [editedInputText, setEditedInputText] = useState(() =>
    JSON.stringify(approval.editedInput ?? approval.input ?? {}, null, 2),
  );
  const [editInputError, setEditInputError] = useState<string | null>(null);
  const [returnedToEditFromReconfirm, setReturnedToEditFromReconfirm] =
    useState(false);
  const [downgradingRwd, setDowngradingRwd] = useState(false);

  const activeReconfirmView = requiresReconfirm && !returnedToEditFromReconfirm;

  const currentEffectiveInput = approval.editedInput ?? approval.input ?? {};
  const baselineOriginalInput = approval.originalInput ?? approval.input ?? {};
  const hasServerEditedArgs =
    approval.editedInput !== undefined ||
    (approval.originalInput !== undefined &&
      stableJson(approval.originalInput) !== stableJson(currentEffectiveInput));

  const isEditingModified = useMemo(() => {
    if (!editInputOpen) return false;
    try {
      const parsed: unknown = JSON.parse(editedInputText);
      return stableJson(parsed) !== stableJson(baselineOriginalInput);
    } catch {
      return true;
    }
  }, [editInputOpen, editedInputText, baselineOriginalInput]);

  // Ban allow_always when edited, reconfirming, destructive, PROD, or explicitly disallowed
  const allowAlwaysBlockedReason =
    editInputOpen || hasServerEditedArgs || requiresReconfirm
      ? "安全策略：修改参数后的审批禁止记入自动授权，仅对本次执行生效"
      : isDestructive || isProd || approval.allowAlwaysAllowed === false
        ? "安全策略：破坏性操作与 PROD 生产变更禁止自动授权（仅支持逐次确认）"
        : null;

  const canRemember = allowAlwaysBlockedReason === null && !isRwdUpgrade;

  const isActiveTarget =
    !effectiveOutcome &&
    (isActiveShortcutTarget ??
      (arbiter ? arbiter.activeApprovalId === approval.id : false));

  const isVersionedChannelB =
    isCanUseTool &&
    (approval.revision !== undefined ||
      approval.confirmToken !== undefined ||
      requiresReconfirm ||
      approval.validationError !== undefined);

  const countdown = useApprovalCountdown(
    approval.createdAt,
    approval.expiresAt,
    approval.timeoutMs,
    Boolean(effectiveOutcome),
  );

  // Sync edit buffer when approval identity, revision, or server input changes
  useEffect(() => {
    setReturnedToEditFromReconfirm(false);
    setEditedInputText(
      JSON.stringify(approval.editedInput ?? approval.input ?? {}, null, 2),
    );
    setEditInputError(null);
    if (requiresReconfirm) {
      setEditInputOpen(false);
    }
  }, [approval.id, approval.revision, approval.input, approval.editedInput, requiresReconfirm]);

  useEffect(() => {
    if (!arbiter) return undefined;
    if (editInputOpen) {
      arbiter.setEditingApprovalInputId(approval.id);
      return () => {
        arbiter.setEditingApprovalInputId(null);
      };
    }
    return undefined;
  }, [arbiter, approval.id, editInputOpen]);

  const inputObj = asRecord(currentEffectiveInput);
  const webFetchUrl =
    isWebFetch && typeof inputObj?.url === "string" ? inputObj.url : undefined;
  const webFetchOrigin = isWebFetch
    ? extractCanonicalWebFetchOrigin(webFetchUrl).origin
    : null;
  const webFetchRedirectFrom =
    isWebFetch && typeof inputObj?.redirectFrom === "string"
      ? inputObj.redirectFrom
      : undefined;

  const resolveUpdatedInput = (): {
    ok: boolean;
    value?: Record<string, unknown>;
  } => {
    if (!editInputOpen || !canEditChannelB) return { ok: true };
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
    if (isSubmitting || effectiveOutcome) return;

    // Channel B reconfirm path (explicit confirmToken + revision, banning allow_always)
    if (activeReconfirmView) {
      arbiter?.armHandoffLock();
      onDecide(approval.id, "allow", {
        action: "reconfirm",
        revision: approval.revision ?? 1,
        confirmToken: approval.confirmToken,
      });
      return;
    }

    const resolved = resolveUpdatedInput();
    if (!resolved.ok) return;

    // Hard guard: ban allow_always whenever edited or disallowed
    const safeDecision: "allow" | "allow_always" =
      resolved.value || !canRemember ? "allow" : decision;

    arbiter?.armHandoffLock();

    if (isVersionedChannelB) {
      if (resolved.value) {
        onDecide(
          approval.id,
          "allow",
          {
            action: "edit_and_approve",
            revision: approval.revision ?? 1,
            confirmToken: approval.confirmToken,
            editedInput: resolved.value,
          },
          resolved.value,
        );
      } else {
        onDecide(approval.id, safeDecision, {
          action: "approve",
          revision: approval.revision ?? 1,
          confirmToken: approval.confirmToken,
        });
      }
      return;
    }

    // Legacy backward-compatible calling pattern (Channel A/C & unversioned Channel B tests)
    if (resolved.value) {
      onDecide(approval.id, "allow", undefined, resolved.value);
    } else {
      onDecide(approval.id, safeDecision);
    }
  };

  const handleDeny = () => {
    if (isSubmitting || effectiveOutcome) return;
    arbiter?.armHandoffLock();
    const trimmedReason = denyReason.trim() || undefined;
    if (isVersionedChannelB) {
      onDecide(approval.id, "deny", {
        action: "deny",
        revision: approval.revision ?? 1,
        confirmToken: approval.confirmToken,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
      });
      return;
    }
    onDecide(approval.id, "deny", trimmedReason);
  };

  const handleUpgradeRwd = () => {
    if (isSubmitting || effectiveOutcome) return;
    arbiter?.armHandoffLock();
    onDecide(approval.id, "upgrade_rwd");
  };

  const handleReturnToEdit = () => {
    setReturnedToEditFromReconfirm(true);
    setEditInputOpen(true);
    setEditInputError(null);
  };

  const handleDowngradeRwd = () => {
    setDowngradingRwd(true);
    if (onDowngradeRwd) {
      onDowngradeRwd(approval.mountId);
      setDowngradingRwd(false);
      return;
    }
    if (approval.mountId) {
      void useAppStore
        .getState()
        .updateFolderMountMode(approval.mountId, "rw")
        .finally(() => setDowngradingRwd(false));
    } else {
      setDowngradingRwd(false);
    }
  };

  const latestActionsRef = useRef({
    allow: () => handleAllow("allow"),
    allowAlways: () => handleAllow("allow_always"),
    deny: handleDeny,
    toggleEditInput: () => {
      if (!canEditChannelB || activeReconfirmView) return;
      setEditInputOpen((v) => !v);
      setEditInputError(null);
    },
    toggleDetails: () => setDetailsOpen((v) => !v),
  });
  latestActionsRef.current = {
    allow: () => handleAllow("allow"),
    allowAlways: () => handleAllow("allow_always"),
    deny: handleDeny,
    toggleEditInput: () => {
      if (!canEditChannelB || activeReconfirmView) return;
      setEditInputOpen((v) => !v);
      setEditInputError(null);
    },
    toggleDetails: () => setDetailsOpen((v) => !v),
  };

  useEffect(() => {
    if (!arbiter || effectiveOutcome) return undefined;
    return arbiter.registerApprovalCard({
      approvalId: approval.id,
      isRwdUpgrade,
      isDestructive,
      canRemember,
      canEditInput: canEditChannelB && !activeReconfirmView,
      allow: () => latestActionsRef.current.allow(),
      allowAlways: () => latestActionsRef.current.allowAlways(),
      deny: () => latestActionsRef.current.deny(),
      toggleEditInput: () => latestActionsRef.current.toggleEditInput(),
      toggleDetails: () => latestActionsRef.current.toggleDetails(),
    });
  }, [
    arbiter,
    approval.id,
    canRemember,
    canEditChannelB,
    activeReconfirmView,
    isDestructive,
    isRwdUpgrade,
    effectiveOutcome,
  ]);

  const kindLabel =
    approval.kind === "mcp_mutating"
      ? "MCP 写入操作"
      : isRwdUpgrade
        ? "目录权限升级"
        : formatToolAction(approval.toolName, approval.input).label;

  // Left 3px semantic rail: --sem-info / --sem-warning / --sem-danger by riskLevel / PROD
  const railColor = isHigh
    ? "var(--sem-danger)"
    : isMutating
      ? "var(--sem-warning)"
      : "var(--sem-info)";
  const badgeBg = isHigh
    ? "var(--sem-danger-soft)"
    : isMutating
      ? "var(--sem-warning-soft)"
      : "var(--sem-info-soft)";
  const modSymbol = isMacPlatform ? "⌘" : "Ctrl+";

  const isElevatedRwd =
    isRwdUpgrade &&
    Boolean(
      approval.isElevated ||
        mountRecord?.mode === "rwd" ||
        effectiveOutcome === "approved",
    );

  // Terminal outcome rendering (approved | rejected | cancelled | timed_out)
  if (effectiveOutcome) {
    const meta = getTerminalOutcomeMeta(effectiveOutcome);
    return (
      <div
        role="status"
        data-testid={`approval-card-${approval.id}`}
        data-approval-card-id={approval.id}
        data-approval-id={approval.id}
        data-approval-outcome={effectiveOutcome}
        className="rounded-xl border border-l-[3px] px-4 py-3"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: meta.border,
          borderLeftColor: meta.color,
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              data-testid={`approval-outcome-badge-${effectiveOutcome}`}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold"
              style={{ backgroundColor: meta.bg, color: meta.color }}
            >
              {effectiveOutcome === "approved" ? (
                <NavisIcon icon={ShieldCheck} scale="xs" />
              ) : effectiveOutcome === "rejected" ? (
                <NavisIcon icon={XCircle} scale="xs" />
              ) : effectiveOutcome === "timed_out" ? (
                <NavisIcon icon={Clock} scale="xs" />
              ) : (
                <NavisIcon icon={Square} scale="xs" />
              )}
              <span>{meta.label}</span>
            </span>
            <span
              className="truncate text-[13px] font-medium"
              style={{ color: "var(--ink-primary)" }}
            >
              {approval.title}
            </span>
          </div>

          {isElevatedRwd && (
            <button
              type="button"
              data-testid="approval-downgrade-rwd-btn"
              disabled={downgradingRwd}
              onClick={handleDowngradeRwd}
              className="cds-ghost-btn inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium"
              style={{
                borderColor: "var(--sem-warning-border)",
                color: "var(--sem-warning)",
              }}
            >
              <NavisIcon icon={Lock} scale="xs" />
              <span>降回禁删 (rw)</span>
            </button>
          )}
        </div>

        {(effectiveResolvedReason || effectiveOutcome === "timed_out") && (
          <p
            className="mt-1.5 text-[12px]"
            style={{ color: "var(--ink-secondary)" }}
          >
            {effectiveResolvedReason ||
              `审批已超时，已安全拒绝执行 ${approval.toolName}`}
          </p>
        )}
      </div>
    );
  }

  const countdownSec = countdown ? Math.ceil(countdown.remainingMs / 1000) : null;
  const countdownUrgent = countdownSec !== null && countdownSec <= 15;
  const countdownWarn = countdownSec !== null && countdownSec <= 60;

  return (
    <div
      role="alertdialog"
      aria-label={approval.title}
      tabIndex={-1}
      data-testid={`approval-card-${approval.id}`}
      data-approval-card-id={approval.id}
      data-approval-id={approval.id}
      data-approval-rail={isHigh ? "danger" : isMutating ? "warning" : "info"}
      data-active-shortcut-target={isActiveTarget ? "true" : "false"}
      onClick={(e) => {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          !target.closest("button, input, textarea, select, a, [contenteditable='true']")
        ) {
          e.currentTarget.focus({ preventScroll: true });
        }
      }}
      className="overflow-hidden rounded-xl border border-l-[3px] outline-none transition-[border-color,box-shadow,background-color] duration-150 focus-within:border-[var(--border-focus)]"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: isHigh
          ? "var(--sem-danger-border)"
          : isMutating
            ? "var(--sem-warning-border)"
            : "var(--border-subtle)",
        borderLeftColor: railColor,
        boxShadow: "var(--specular-top), var(--shadow-md)",
      }}
    >
      {/* Tier C / PROD or Reconfirm top banner */}
      {(isHigh || activeReconfirmView) && (
        <div
          data-testid="approval-top-banner"
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 text-[11px] font-medium"
          style={{
            backgroundColor: "var(--sem-danger-soft)",
            borderColor: "var(--sem-danger-border)",
            color: "var(--sem-danger)",
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <NavisIcon icon={TriangleAlert} scale="xs" />
            <span>
              {activeReconfirmView
                ? "改参后风险已升级 · 需基于新版本再次确认"
                : isProd && isDestructive
                  ? "破坏性操作 · PROD 生产环境"
                  : isProd
                    ? "PROD 生产环境变更 · 逐次确认"
                    : isDestructive
                      ? "破坏性操作 · 请谨慎核对影响范围"
                      : "高风险操作 · 请仔细核对变更内容"}
            </span>
          </span>
          <div className="flex items-center gap-2 font-mono text-[10.5px] tabular-nums">
            {approval.revision !== undefined && (
              <span data-testid="approval-revision-badge">
                rev #{approval.revision}
              </span>
            )}
            {countdown && (
              <span
                data-testid="approval-countdown"
                style={{
                  color: countdownUrgent
                    ? "var(--sem-danger)"
                    : countdownWarn
                      ? "var(--sem-warning)"
                      : "var(--ink-secondary)",
                }}
              >
                ⏱ {formatCountdown(countdown.remainingMs)}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="p-4">
        <div className="flex items-start gap-3">
          <div
            className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg"
            style={{
              backgroundColor: badgeBg,
              color: railColor,
            }}
          >
            {isHigh ? (
              <NavisIcon icon={TriangleAlert} scale="md" />
            ) : isRwdUpgrade ? (
              <NavisIcon icon={LockOpen} scale="md" />
            ) : isWebFetch ? (
              <NavisIcon icon={Globe} scale="md" />
            ) : (
              <NavisIcon icon={ShieldAlert} scale="md" />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h4
                className="text-[13.5px] font-semibold"
                style={{ color: "var(--ink-primary)" }}
              >
                {approval.title}
              </h4>
              {isHigh && (
                <span
                  className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                  style={{
                    backgroundColor: "var(--sem-danger-soft)",
                    color: "var(--sem-danger)",
                  }}
                >
                  {isDestructive ? "破坏性操作" : "高风险"}
                </span>
              )}
              {isProd && (
                <span
                  data-testid="approval-prod-pill"
                  className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-semibold"
                  style={{
                    backgroundColor: "var(--sem-danger-soft)",
                    color: "var(--sem-danger)",
                  }}
                >
                  PROD
                </span>
              )}
              {approval.clusterId && (
                <span
                  data-testid="approval-cluster-pill"
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium"
                  style={{
                    backgroundColor: "var(--ws-k8s-soft)",
                    color: "var(--ws-k8s)",
                  }}
                >
                  <NavisIcon icon={Hexagon} scale="xs" />
                  <span>{approval.clusterId}</span>
                </span>
              )}
              {webFetchOrigin && (
                <span
                  data-testid="approval-webfetch-origin"
                  className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px] font-medium"
                  style={{
                    backgroundColor: "var(--sem-info-soft)",
                    color: "var(--sem-info)",
                  }}
                >
                  源站：{webFetchOrigin}
                </span>
              )}
              {!isHigh && approval.revision !== undefined && (
                <span
                  data-testid="approval-revision-badge"
                  className="rounded-md px-1.5 py-0.5 font-mono text-[10px]"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--ink-tertiary)",
                  }}
                >
                  rev #{approval.revision}
                </span>
              )}
              {(editInputOpen || hasServerEditedArgs) && isCanUseTool && (
                <span
                  data-testid="approval-edited-badge"
                  className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  已编辑参数
                </span>
              )}
              {!isShell && !isWebFetch && (
                <span
                  className="rounded-md px-1.5 py-0.5 text-[10.5px]"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--ink-secondary)",
                  }}
                >
                  {kindLabel}
                </span>
              )}
              {!isHigh && countdown && (
                <span
                  data-testid="approval-countdown"
                  className="ml-auto font-mono text-[10.5px] tabular-nums"
                  style={{
                    color: countdownUrgent
                      ? "var(--sem-danger)"
                      : countdownWarn
                        ? "var(--sem-warning)"
                        : "var(--ink-tertiary)",
                  }}
                >
                  ⏱ {formatCountdown(countdown.remainingMs)}
                </span>
              )}
            </div>

            <p
              className="mt-1 text-[12.5px] leading-relaxed whitespace-pre-wrap break-all select-text"
              style={{ color: "var(--ink-secondary)" }}
            >
              {approval.summary}
            </p>
            {approval.riskReason && (
              <p
                className="mt-1 text-xs"
                style={{ color: "var(--ink-secondary)" }}
              >
                {approval.riskReason}
              </p>
            )}

            {/* WebFetch cross-origin redirect hop notice (R05) */}
            {isWebFetch && webFetchRedirectFrom && webFetchOrigin && (
              <div
                data-testid="approval-webfetch-redirect-notice"
                className="mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px]"
                style={{
                  backgroundColor: "var(--sem-warning-soft)",
                  borderColor: "var(--sem-warning-border)",
                  color: "var(--sem-warning)",
                }}
              >
                <span className="font-mono">{webFetchRedirectFrom}</span>
                <NavisIcon icon={ArrowRight} scale="xs" />
                <span className="font-mono font-semibold">{webFetchOrigin}</span>
                <span className="w-full text-[11px]" style={{ color: "var(--ink-secondary)" }}>
                  跳转至新域名 {webFetchOrigin}，需确认是否继续；拒绝后不向该源站发起请求。
                </span>
              </div>
            )}

            {/* Channel C: fsguard upgrade_rwd explanation card */}
            {isRwdUpgrade && (
              <div
                data-testid="approval-rwd-explanation"
                className="mt-2 space-y-1.5 rounded-lg border p-2.5 text-[11.5px]"
                style={{
                  backgroundColor: "var(--sem-warning-soft)",
                  borderColor: "var(--sem-warning-border)",
                }}
              >
                <div
                  className="font-semibold"
                  style={{ color: "var(--sem-warning)" }}
                >
                  沙箱守卫 (fsguard) 已拦截删除操作 · 当前权限：可写（禁删 rw）
                </div>
                {approval.targetPath && (
                  <div
                    className="truncate font-mono text-[11px]"
                    style={{ color: "var(--ink-primary)" }}
                    title={approval.targetPath}
                  >
                    被拦截路径：{approval.targetPath}
                  </div>
                )}
                <p style={{ color: "var(--ink-secondary)" }}>
                  升级为「可写可删 (rwd)」仅在当前会话生效，任务完成后可随时一键降回「禁删 (rw)」。
                </p>
              </div>
            )}

            {/* Channel B in-place validationError alert (card stays interactive!) */}
            {approval.validationError && (
              <div
                role="alert"
                data-testid="approval-validation-error"
                className="mt-2.5 flex items-start gap-2 rounded-lg border px-3 py-2 text-[11.5px]"
                style={{
                  backgroundColor: "var(--sem-danger-soft)",
                  borderColor: "var(--sem-danger-border)",
                  color: "var(--sem-danger)",
                }}
              >
                <NavisIcon icon={XCircle} scale="sm" className="mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="font-semibold">参数校验未通过，请修正后重试</div>
                  <div className="mt-0.5">{approval.validationError}</div>
                </div>
              </div>
            )}

            {/* Channel B in-place requiresReconfirm dual-arg audit view */}
            {activeReconfirmView && (
              <div
                data-testid="approval-reconfirm-audit"
                className="mt-2.5 space-y-2 rounded-lg border p-2.5"
                style={{
                  backgroundColor: "var(--bg-surface-1)",
                  borderColor: "var(--sem-warning-border)",
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className="text-[11.5px] font-semibold"
                    style={{ color: "var(--sem-warning)" }}
                  >
                    双参审计对比（原参数 → 修改后参数）
                  </span>
                  {canEditChannelB && (
                    <button
                      type="button"
                      data-testid="approval-return-edit-btn"
                      onClick={handleReturnToEdit}
                      className="cds-ghost-btn inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                      style={{
                        borderColor: "var(--border-default)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      <NavisIcon icon={ArrowLeft} scale="xs" />
                      <span>返回修改</span>
                    </button>
                  )}
                </div>

                <UnifiedDiffView
                  filePath={`${approval.toolName} · 原参数 → 修改后参数`}
                  hunks={[
                    {
                      oldText: JSON.stringify(baselineOriginalInput, null, 2),
                      newText: JSON.stringify(currentEffectiveInput, null, 2),
                    },
                  ]}
                  compact
                  maxHeight={180}
                />
              </div>
            )}

            {/* Collapsible Diff / Input Preview + Channel B Editor */}
            {!activeReconfirmView && (
              <div className="mt-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    data-testid="approval-details-toggle"
                    onClick={() => setDetailsOpen((v) => !v)}
                    className="flex cursor-pointer items-center gap-1 text-[11.5px] font-medium transition-opacity hover:opacity-80"
                    style={{ color: "var(--ink-tertiary)" }}
                  >
                    {detailsOpen ? (
                      <NavisIcon icon={ChevronDown} scale="sm" />
                    ) : (
                      <NavisIcon icon={ChevronRight} scale="sm" />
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
                    {isActiveTarget && (
                      <kbd
                        className="ml-0.5 rounded px-1 py-0.5 font-mono text-[10px]"
                        style={{
                          backgroundColor: "var(--bg-hover)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        D
                      </kbd>
                    )}
                  </button>

                  <div className="flex items-center gap-2">
                    {canEditChannelB && (
                      <button
                        type="button"
                        data-testid="approval-edit-input-toggle"
                        onClick={() => {
                          setEditInputOpen((v) => !v);
                          setEditInputError(null);
                        }}
                        className="cds-ghost-btn inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          borderColor: editInputOpen
                            ? "var(--accent)"
                            : "var(--border-default)",
                          color: editInputOpen
                            ? "var(--accent)"
                            : "var(--ink-secondary)",
                        }}
                      >
                        <NavisIcon icon={Pencil} scale="xs" />
                        <span>{editInputOpen ? "取消编辑" : "编辑参数"}</span>
                        {isActiveTarget && !editInputOpen && (
                          <kbd
                            className="rounded px-1 font-mono text-[10px]"
                            style={{
                              backgroundColor: "var(--bg-hover)",
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            E
                          </kbd>
                        )}
                      </button>
                    )}

                    {approval.diffPreview && (
                      <button
                        type="button"
                        onClick={() => setDiffModalOpen(true)}
                        className="cds-ghost-btn inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium"
                        style={{
                          borderColor: "var(--border-default)",
                          color: "var(--accent)",
                        }}
                      >
                        <NavisIcon icon={FileDiff} scale="xs" />
                        <span>查看完整对比 (Monaco)</span>
                      </button>
                    )}
                  </div>
                </div>

                {editInputOpen && canEditChannelB && (
                  <div className="mt-2 space-y-1.5">
                    <textarea
                      data-testid="approval-edit-input-textarea"
                      value={editedInputText}
                      onChange={(e) => {
                        setEditedInputText(e.target.value);
                        if (editInputError) setEditInputError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditInputOpen(false);
                          setEditInputError(null);
                        } else if (
                          (e.ctrlKey || e.metaKey) &&
                          !e.shiftKey &&
                          !e.altKey &&
                          e.key === "Enter"
                        ) {
                          e.preventDefault();
                          e.stopPropagation();
                          handleAllow("allow");
                        }
                      }}
                      rows={5}
                      spellCheck={false}
                      className="w-full rounded-lg border p-2.5 font-mono text-[11.5px] leading-relaxed outline-none select-text focus-visible:border-[var(--border-focus)]"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: editInputError
                          ? "var(--sem-danger)"
                          : "var(--border-default)",
                        color: "var(--ink-primary)",
                      }}
                    />
                    {editInputError && (
                      <p
                        className="text-[11px] font-medium"
                        style={{ color: "var(--sem-danger)" }}
                      >
                        {editInputError}
                      </p>
                    )}
                  </div>
                )}

                {detailsOpen && (
                  <pre
                    data-testid="approval-details-panel"
                    className="mt-2 max-h-40 overflow-auto rounded-lg border p-3 font-mono text-[11.5px] leading-relaxed select-text"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-hairline)",
                      color: "var(--ink-secondary)",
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
                                      color: "var(--sem-success)",
                                    }
                                  : isDel
                                    ? {
                                        backgroundColor: "var(--diff-del-bg)",
                                        color: "var(--sem-danger)",
                                      }
                                    : undefined
                              }
                            >
                              {line || " "}
                            </div>
                          );
                        })
                      : JSON.stringify(currentEffectiveInput, null, 2)}
                  </pre>
                )}
              </div>
            )}

            {/* Action bar */}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {isRwdUpgrade ? (
                <>
                  <button
                    type="button"
                    data-testid="approval-upgrade-rwd-btn"
                    disabled={isSubmitting}
                    onClick={handleUpgradeRwd}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--sem-warning-solid)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-on-accent)] transition-[background-color,transform] duration-120 hover:bg-[var(--sem-warning-solid-hover)] active:scale-[0.97] disabled:opacity-60"
                  >
                    <NavisIcon icon={Check} scale="sm" />
                    <span>升级为可写可删并允许</span>
                  </button>
                  {isElevatedRwd && (
                    <button
                      type="button"
                      data-testid="approval-downgrade-rwd-btn"
                      disabled={downgradingRwd}
                      onClick={handleDowngradeRwd}
                      className="cds-ghost-btn inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium"
                      style={{
                        borderColor: "var(--sem-warning-border)",
                        color: "var(--sem-warning)",
                      }}
                    >
                      <NavisIcon icon={Lock} scale="sm" />
                      <span>降回禁删 (rw)</span>
                    </button>
                  )}
                </>
              ) : activeReconfirmView ? (
                <button
                  type="button"
                  data-approval-primary-btn="true"
                  data-testid="approval-reconfirm-btn"
                  disabled={isSubmitting}
                  onClick={() => handleAllow("allow")}
                  className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--sem-danger-solid)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-on-accent)] transition-[background-color,transform] duration-120 hover:bg-[var(--sem-danger-solid-hover)] active:scale-[0.97] disabled:opacity-60"
                >
                  {isSubmitting ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <NavisIcon icon={Check} scale="sm" />
                  )}
                  <span>{isSubmitting ? "提交中…" : "确认并执行"}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    data-approval-primary-btn="true"
                    data-testid={`approval-allow-btn-${approval.id}`}
                    disabled={isSubmitting}
                    onClick={() => handleAllow("allow")}
                    className={
                      isHigh
                        ? "flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--sem-danger-solid)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-on-accent)] transition-[background-color,transform] duration-120 hover:bg-[var(--sem-danger-solid-hover)] active:scale-[0.97] disabled:opacity-60"
                        : "navis-accent-btn flex cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--accent-solid)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-on-accent)] hover:bg-[var(--accent-solid-hover)] active:scale-[0.97] disabled:opacity-60"
                    }
                  >
                    {isSubmitting ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <NavisIcon icon={Check} scale="sm" />
                    )}
                    <span>
                      {isSubmitting
                        ? "校验提交中…"
                        : editInputOpen && isEditingModified
                          ? "以修改参数允许本次"
                          : "允许本次"}
                    </span>
                    {isActiveTarget && !isSubmitting && (
                      <kbd className="rounded bg-white/20 px-1 py-0.5 font-mono text-[10px]">
                        {`${modSymbol}↵`}
                      </kbd>
                    )}
                  </button>

                  {canRemember ? (
                    <button
                      type="button"
                      data-testid={`approval-allow-always-btn-${approval.id}`}
                      disabled={isSubmitting}
                      onClick={() => handleAllow("allow_always")}
                      title={
                        isShell
                          ? "仅限本会话内相同命令、工作目录和运行方式"
                          : isWebFetch
                            ? "仅对本会话内同源站（scheme://host，默认端口 80/443）生效；跨源重定向仍会暂停确认"
                            : approval.clusterId
                              ? `仅限本会话对集群 ${approval.clusterId} 的 ${approval.toolName}，绝不跨集群或适用于 PROD`
                              : undefined
                      }
                      className="cds-ghost-btn flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium active:scale-[0.97] disabled:opacity-60"
                      style={{
                        borderColor: "var(--border-default)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      <NavisIcon icon={CheckCheck} scale="sm" />
                      <span>
                        {isShell
                          ? "本会话允许此命令"
                          : isWebFetch
                            ? webFetchOrigin
                              ? `本会话允许访问 ${webFetchOrigin}`
                              : "本会话允许此来源"
                            : "本会话允许"}
                      </span>
                      {isActiveTarget && (
                        <kbd
                          className="rounded px-1 py-0.5 font-mono text-[10px]"
                          style={{
                            backgroundColor: "var(--bg-hover)",
                            color: "var(--ink-tertiary)",
                          }}
                        >
                          {`${modSymbol}⇧↵`}
                        </kbd>
                      )}
                    </button>
                  ) : (
                    allowAlwaysBlockedReason && (
                      <span
                        data-testid="approval-allow-always-banned"
                        title={allowAlwaysBlockedReason}
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px]"
                        style={{
                          borderColor: "var(--border-hairline)",
                          backgroundColor: "var(--bg-surface-1)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        <NavisIcon icon={Lock} scale="xs" />
                        <span>仅限本次</span>
                      </span>
                    )
                  )}
                </>
              )}

              <button
                type="button"
                data-testid={`approval-deny-btn-${approval.id}`}
                disabled={isSubmitting}
                onClick={handleDeny}
                className="cds-ghost-btn flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium active:scale-[0.97] disabled:opacity-60"
                style={{
                  borderColor: "var(--border-subtle)",
                  color: "var(--ink-secondary)",
                }}
              >
                <NavisIcon icon={ShieldOff} scale="sm" />
                <span>拒绝</span>
                {isActiveTarget && !isRwdUpgrade && (
                  <kbd
                    className="rounded px-1 py-0.5 font-mono text-[10px]"
                    style={{
                      backgroundColor: "var(--bg-hover)",
                      color: "var(--ink-tertiary)",
                    }}
                  >
                    Esc
                  </kbd>
                )}
              </button>

              <input
                type="text"
                value={denyReason}
                disabled={isSubmitting}
                onChange={(e) => setDenyReason(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    e.currentTarget.blur();
                  } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.stopPropagation();
                    handleDeny();
                  }
                }}
                placeholder="拒绝原因或替代建议（可选）"
                className="ml-auto min-w-[180px] flex-1 rounded-lg border px-2.5 py-1.5 text-[12px] outline-none select-text focus-visible:border-[var(--border-focus)]"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--ink-primary)",
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Countdown progress strip for blocking approvals */}
      {countdown && (
        <div
          className="h-0.5 w-full"
          style={{ backgroundColor: "var(--bg-hover)" }}
        >
          <div
            className="h-full transition-[width] duration-300"
            style={{
              width: `${Math.min(100, Math.max(0, (countdown.remainingMs / countdown.totalMs) * 100))}%`,
              backgroundColor: countdownUrgent
                ? "var(--sem-danger)"
                : countdownWarn
                  ? "var(--sem-warning)"
                  : railColor,
            }}
          />
        </div>
      )}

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
      className="rounded-xl border border-l-[3px] p-4"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-subtle)",
        borderLeftColor: "var(--sem-info)",
        boxShadow: "var(--specular-top), var(--shadow-md)",
      }}
    >
      <div className="flex items-start gap-3">
        <div
          className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg"
          style={{
            backgroundColor: "var(--sem-info-soft)",
            color: "var(--sem-info)",
          }}
        >
          <NavisIcon icon={CircleHelp} scale="md" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h4
              className="text-[13.5px] font-semibold"
              style={{ color: "var(--ink-primary)" }}
            >
              {dialog.title}
            </h4>
            <span
              className="rounded px-1.5 py-0.5 text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--ink-tertiary)",
              }}
            >
              {dialog.multiSelect ? "多选" : "单选"}
            </span>
          </div>
          <p
            className="mt-1 text-[12.5px] leading-relaxed whitespace-pre-wrap break-all select-text"
            style={{ color: "var(--ink-secondary)" }}
          >
            {dialog.prompt}
          </p>

          {dialog.options.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {dialog.options.map((opt, idx) => {
                const isSelected = selected.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => toggleOption(opt.value)}
                    className="cursor-pointer rounded-xl border px-3 py-1.5 text-left text-[12.5px] transition-colors duration-120 active:scale-[0.98]"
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
                            color: "var(--ink-primary)",
                          }
                    }
                  >
                    <div className="flex items-center gap-1.5 font-medium">
                      <span
                        className="rounded px-1 font-mono text-[10px]"
                        style={{
                          backgroundColor: "var(--bg-hover)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        {idx + 1}
                      </span>
                      <span>{opt.label}</span>
                    </div>
                    {opt.description && (
                      <div
                        className="mt-0.5 text-[11px]"
                        style={{ color: "var(--ink-tertiary)" }}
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
              className="mt-3 w-full rounded-lg border px-3 py-2 text-[12.5px] outline-none select-text focus-visible:border-[var(--border-focus)]"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--ink-primary)",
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
              className="navis-accent-btn cursor-pointer rounded-lg bg-[var(--accent-solid)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-on-accent)] hover:bg-[var(--accent-solid-hover)] active:not-disabled:scale-[0.97]"
            >
              提交回复
            </button>
            <button
              type="button"
              onClick={() => onAnswer(dialog.id, { cancelled: true })}
              className="navis-row-hover cursor-pointer rounded-lg border px-3 py-1.5 text-[12px] active:scale-[0.97]"
              style={{
                borderColor: "var(--border-default)",
                color: "var(--ink-secondary)",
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
