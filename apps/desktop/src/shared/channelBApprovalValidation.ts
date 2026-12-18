/**
 * R06 + Round 5 shared Channel B approval decision validator.
 *
 * Single canonical source of truth imported by BOTH the Main IPC boundary
 * (`coworkManager.decideApproval`) and the Worker (`navisApprovalExtension`).
 *
 * Invariants:
 * - Strict `action`-discriminated union (`approve` | `reconfirm` | `edit_and_approve` | `reject`)
 * - Single canonical scope field `decision`:
 *   - `approve`: `"allow" | "allow_always"` (never `updatedInput`)
 *   - `reconfirm`: STRICTLY `"allow"` (never `updatedInput`, never `"allow_always"`, never missing/unknown)
 *   - `edit_and_approve`: STRICTLY `"allow"` + plain-object `updatedInput` (never `"allow_always"`, never missing/unknown)
 *   - `reject`: STRICTLY `"deny"` (never `updatedInput`, never `approved: true`)
 * - Mandatory positive integer `revision` and non-empty `confirmToken`
 * - Legacy `allowAlways` is normalized & stripped ONCE at the Main IPC boundary
 *   via `normalizeChannelBDecisionAtIpcBoundary()`; any contradiction with `decision`
 *   is rejected immediately, and the Worker rejects any un-normalized `allowAlways`.
 */

export type ChannelBDecisionAction =
  | "approve"
  | "reconfirm"
  | "edit_and_approve"
  | "reject";

export type ChannelBDecisionScope = "allow" | "allow_always" | "deny";

export type ChannelBValidationErrorCode =
  | "stale_revision"
  | "already_resolved"
  | "validation_error"
  | "reconfirm_required"
  | "invalid_confirm_token"
  | "invalid_action";

export type ChannelBDecisionAck = (res: {
  ok: boolean;
  errorCode?: ChannelBValidationErrorCode;
  message?: string;
}) => void;

export interface ChannelBBaseUserDecision {
  approvalId: string;
  revision: number;
  confirmToken: string;
  approved?: boolean;
  ackDecision?: ChannelBDecisionAck;
}

export type CanonicalChannelBDecision =
  | (ChannelBBaseUserDecision & {
      action: "approve";
      decision: "allow" | "allow_always";
      updatedInput?: never;
    })
  | (ChannelBBaseUserDecision & {
      action: "reconfirm";
      decision: "allow";
      updatedInput?: never;
    })
  | (ChannelBBaseUserDecision & {
      action: "edit_and_approve";
      decision: "allow";
      updatedInput: Record<string, unknown>;
    })
  | (ChannelBBaseUserDecision & {
      action: "reject";
      decision: "deny";
      reason?: string;
      updatedInput?: never;
    });

export type ChannelBUserDecision = CanonicalChannelBDecision;

/** System non-user termination path (Stop cancellation / timeout), kept strictly separate from user actions. */
export interface ChannelBSystemTermination {
  approvalId: string;
  cancelled?: boolean;
  timedOut?: boolean;
  reason?: string;
  approved?: false;
  ackDecision?: ChannelBDecisionAck;
}

export type ChannelBDecisionInput =
  | ChannelBUserDecision
  | ChannelBSystemTermination;

export interface ChannelBDecisionExpectation {
  expectedApprovalId?: string;
  expectedRevision?: number;
  expectedConfirmToken?: string;
  isReconfirmation?: boolean;
}

export type ChannelBNormalizeResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; errorCode: "validation_error"; message: string };

export type ChannelBValidationResult =
  | { ok: true; value: CanonicalChannelBDecision }
  | { ok: false; errorCode: ChannelBValidationErrorCode; message: string };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isChannelBDecisionAction(
  value: unknown,
): value is ChannelBDecisionAction {
  return (
    value === "approve" ||
    value === "reconfirm" ||
    value === "edit_and_approve" ||
    value === "reject"
  );
}

/**
 * Single-pass legacy `allowAlways` compatibility normalizer for the Main IPC boundary.
 *
 * - Converts legacy boolean `allowAlways` into canonical `decision` and strips `allowAlways`.
 * - Rejects any contradiction between `decision` and `allowAlways` (e.g.
 *   `decision="allow", allowAlways=true`, `decision="allow_always", allowAlways=false`,
 *   or `action="reject", allowAlways=true`) with `validation_error`.
 * - Always follow with `validateCanonicalChannelBDecision()` (or call
 *   `validateAndNormalizeChannelBDecisionAtIpcBoundary()`).
 */
export function normalizeChannelBDecisionAtIpcBoundary(
  raw: unknown,
): ChannelBNormalizeResult {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "审批决策载荷必须为非空对象，已拒绝执行。",
    };
  }

  const hasLegacyAllowAlways =
    "allowAlways" in raw && raw.allowAlways !== undefined;
  if (!hasLegacyAllowAlways) {
    return { ok: true, payload: { ...raw } };
  }

  if (typeof raw.allowAlways !== "boolean") {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "旧版 allowAlways 字段必须为布尔值，已拒绝执行。",
    };
  }

  if (raw.action === "reject") {
    if (raw.allowAlways) {
      return {
        ok: false,
        errorCode: "validation_error",
        message: "reject 动作与 allowAlways=true 矛盾，已拒绝执行。",
      };
    }
    if (
      "decision" in raw &&
      raw.decision !== undefined &&
      raw.decision !== "deny"
    ) {
      return {
        ok: false,
        errorCode: "validation_error",
        message: `reject 动作与 decision="${String(raw.decision)}" 矛盾，已拒绝执行。`,
      };
    }
    const { allowAlways: _stripped, ...rest } = raw;
    return { ok: true, payload: rest };
  }

  const legacyScope: "allow" | "allow_always" = raw.allowAlways
    ? "allow_always"
    : "allow";

  if ("decision" in raw && raw.decision !== undefined) {
    if (raw.decision !== legacyScope) {
      return {
        ok: false,
        errorCode: "validation_error",
        message: `授权范围字段矛盾（decision="${String(raw.decision)}" 与 allowAlways=${String(raw.allowAlways)} 冲突），已拒绝执行。`,
      };
    }
  }

  const { allowAlways: _stripped, ...rest } = raw;
  if (rest.decision === undefined) {
    rest.decision = legacyScope;
  }

  return { ok: true, payload: rest };
}

/**
 * Canonical runtime validator used directly in the Worker (`navisApprovalExtension`)
 * and after boundary normalization in Main (`coworkManager`).
 */
export function validateCanonicalChannelBDecision(
  input: unknown,
  expectation?: ChannelBDecisionExpectation,
): ChannelBValidationResult {
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "审批决策载荷必须为非空对象，已拒绝执行。",
    };
  }

  const rawApprovalId = input.approvalId;
  if (typeof rawApprovalId !== "string" || rawApprovalId.trim().length === 0) {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "审批决策缺少必填 approvalId，已拒绝执行。",
    };
  }
  const approvalId = rawApprovalId;
  if (
    expectation?.expectedApprovalId !== undefined &&
    approvalId !== expectation.expectedApprovalId
  ) {
    return {
      ok: false,
      errorCode: "validation_error",
      message: `审批 ID 不匹配（收到 ${approvalId}，期望 ${expectation.expectedApprovalId}），已拒绝执行。`,
    };
  }

  const rawToken = input.confirmToken;
  if (typeof rawToken !== "string" || rawToken.trim().length === 0) {
    return {
      ok: false,
      errorCode: "invalid_confirm_token",
      message: "审批决策缺少必填 confirmToken，已拒绝执行。",
    };
  }
  const confirmToken = rawToken;

  const rawRevision = input.revision;
  if (
    typeof rawRevision !== "number" ||
    !Number.isInteger(rawRevision) ||
    rawRevision < 1
  ) {
    return {
      ok: false,
      errorCode: "validation_error",
      message: `审批决策缺少或包含非法正整数 revision（收到 ${String(rawRevision)}），已拒绝执行。`,
    };
  }
  const revision = rawRevision;

  if (
    expectation?.expectedRevision !== undefined &&
    revision !== expectation.expectedRevision
  ) {
    return {
      ok: false,
      errorCode: "stale_revision",
      message: `审批版本已过期（收到 rev=${revision}，当前 rev=${expectation.expectedRevision}），已拒绝执行。`,
    };
  }

  if (
    expectation?.expectedConfirmToken !== undefined &&
    confirmToken !== expectation.expectedConfirmToken
  ) {
    return {
      ok: false,
      errorCode: "invalid_confirm_token",
      message: "审批确认令牌 confirmToken 无效或已失效，已拒绝执行。",
    };
  }

  const rawAction = input.action;
  if (!isChannelBDecisionAction(rawAction)) {
    return {
      ok: false,
      errorCode: "invalid_action",
      message: `审批决策缺少或包含非法显式动作 action（收到 ${String(rawAction)}），已拒绝执行。`,
    };
  }

  if ("allowAlways" in input && input.allowAlways !== undefined) {
    return {
      ok: false,
      errorCode: "validation_error",
      message:
        "仅接受单一规范授权范围字段 decision，拒绝携带旧版或未归一化 allowAlways 字段的载荷。",
    };
  }

  const rawApproved = input.approved;
  if (rawApproved !== undefined && typeof rawApproved !== "boolean") {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "审批决策 approved 字段必须为布尔值，已拒绝执行。",
    };
  }
  const approved: boolean | undefined = rawApproved;

  const rawAckDecision = input.ackDecision;
  if (rawAckDecision !== undefined && typeof rawAckDecision !== "function") {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "审批决策 ackDecision 字段必须为函数，已拒绝执行。",
    };
  }
  const ackDecision = rawAckDecision as ChannelBDecisionAck | undefined;

  const hasUpdatedInput =
    "updatedInput" in input && input.updatedInput !== undefined;
  const rawDecision = input.decision;

  const base: ChannelBBaseUserDecision = {
    approvalId,
    revision,
    confirmToken,
    ...(approved !== undefined ? { approved } : {}),
    ...(ackDecision !== undefined ? { ackDecision } : {}),
  };

  if (rawAction === "reject") {
    if (hasUpdatedInput || approved === true) {
      return {
        ok: false,
        errorCode: "validation_error",
        message: "reject 动作禁止携带 updatedInput 或 approved=true，已拒绝执行。",
      };
    }
    if (rawDecision !== "deny") {
      return {
        ok: false,
        errorCode: "validation_error",
        message: `reject 动作必须显式携带 decision="deny"（收到 ${String(rawDecision)}），已拒绝执行。`,
      };
    }
    if (input.reason !== undefined && typeof input.reason !== "string") {
      return {
        ok: false,
        errorCode: "validation_error",
        message: "reject 动作的 reason 字段必须为字符串，已拒绝执行。",
      };
    }
    return {
      ok: true,
      value: {
        ...base,
        action: "reject",
        decision: "deny",
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
      },
    };
  }

  if (rawAction === "approve") {
    if (approved === false) {
      return {
        ok: false,
        errorCode: "validation_error",
        message: "approve 动作与 approved=false 矛盾，已拒绝执行。",
      };
    }
    if (rawDecision !== "allow" && rawDecision !== "allow_always") {
      return {
        ok: false,
        errorCode: "validation_error",
        message: `approve 动作必须显式携带 decision="allow" 或 "allow_always"（收到 ${String(rawDecision)}），已拒绝执行。`,
      };
    }
    if (hasUpdatedInput) {
      return {
        ok: false,
        errorCode: "validation_error",
        message:
          '动作 "approve" 禁止携带 updatedInput（仅 edit_and_approve 允许修改参数），已拒绝执行。',
      };
    }
    if (expectation?.isReconfirmation === true) {
      return {
        ok: false,
        errorCode: "reconfirm_required",
        message: "参数变更已触发风险二次确认，请核对最新参数后点击确认执行。",
      };
    }
    return {
      ok: true,
      value: {
        ...base,
        action: "approve",
        decision: rawDecision,
      },
    };
  }

  if (rawAction === "reconfirm") {
    if (approved === false) {
      return {
        ok: false,
        errorCode: "validation_error",
        message: "reconfirm 动作与 approved=false 矛盾，已拒绝执行。",
      };
    }
    if (rawDecision !== "allow") {
      return {
        ok: false,
        errorCode: "validation_error",
        message:
          rawDecision === "allow_always"
            ? '带参数修改的二次确认禁止设为"本次会话总是允许"，仅接受 decision="allow"。'
            : `reconfirm 动作必须显式携带 decision="allow"（收到 ${String(rawDecision)}），已拒绝执行。`,
      };
    }
    if (hasUpdatedInput) {
      return {
        ok: false,
        errorCode: "validation_error",
        message:
          '动作 "reconfirm" 禁止携带 updatedInput（仅 edit_and_approve 允许修改参数），已拒绝执行。',
      };
    }
    if (expectation?.isReconfirmation === false) {
      return {
        ok: false,
        errorCode: "validation_error",
        message: '当前审批未处于二次确认态，禁止提交 action: "reconfirm"。',
      };
    }
    return {
      ok: true,
      value: {
        ...base,
        action: "reconfirm",
        decision: "allow",
      },
    };
  }

  // rawAction === "edit_and_approve"
  if (approved === false) {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "edit_and_approve 动作与 approved=false 矛盾，已拒绝执行。",
    };
  }
  if (rawDecision !== "allow") {
    return {
      ok: false,
      errorCode: "validation_error",
      message:
        rawDecision === "allow_always"
          ? '带参数修改的审批禁止设为"本次会话总是允许"，仅接受 decision="allow"。'
          : `edit_and_approve 动作必须显式携带 decision="allow"（收到 ${String(rawDecision)}），已拒绝执行。`,
    };
  }
  if (!hasUpdatedInput || !isPlainRecord(input.updatedInput)) {
    return {
      ok: false,
      errorCode: "validation_error",
      message: "edit_and_approve 缺少合法对象类型的修改后参数 updatedInput，已拒绝执行。",
    };
  }

  return {
    ok: true,
    value: {
      ...base,
      action: "edit_and_approve",
      decision: "allow",
      updatedInput: input.updatedInput,
    },
  };
}

/**
 * Convenience composition for the Main IPC boundary: normalizes legacy `allowAlways`
 * once and runs the identical canonical validator enforced by the Worker.
 */
export function validateAndNormalizeChannelBDecisionAtIpcBoundary(
  raw: unknown,
  expectation?: ChannelBDecisionExpectation,
): ChannelBValidationResult {
  const normalized = normalizeChannelBDecisionAtIpcBoundary(raw);
  if (!normalized.ok) {
    return normalized;
  }
  return validateCanonicalChannelBDecision(normalized.payload, expectation);
}
