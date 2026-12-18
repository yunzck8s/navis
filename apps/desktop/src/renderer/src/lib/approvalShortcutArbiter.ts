import { isShortcutSuppressedTarget } from "./shortcuts";

export const APPROVAL_HANDOFF_LOCK_MS = 220;

export type ApprovalDrawerFocusLocation =
  | "drawer-card"
  | "drawer-body"
  | "drawer-chrome"
  | "outside";

export interface ActiveApprovalArbiterInput {
  activeView: string;
  approvalDrawerOpen: boolean;
  /**
   * 当前 DOM 焦点所在审批卡 ID（Cowork 审批栈与跨工作区抽屉共用，修复 R13-1）。
   * 若省略或为 null 且传入了真实 activeElement，将自动从 DOM `[data-approval-card-id]` 派生。
   */
  focusedApprovalId?: string | null;
  /**
   * 审批抽屉打开时的显式焦点位置（修复 R13-2）：
   * - "drawer-card"：焦点在某张抽屉卡片内 -> 返回该聚焦卡片 ID
   * - "drawer-body"：焦点在抽屉内容区或已选定卡片容器 -> 返回选中卡或抽屉首卡
   * - "drawer-chrome"：焦点在关闭按钮 [data-drawer-chrome="close"] / 标题栏 / 背板 -> 强制返回 null，让 Esc 仅关抽屉
   * - "outside"：焦点在抽屉外 -> 返回 null，防止抽屉外误触
   */
  focusLocation?: ApprovalDrawerFocusLocation;
  /** 抽屉内容区显式选中的目标卡 ID（未指定且 focusLocation === "drawer-body" 时回退抽屉首卡） */
  drawerSelectedApprovalId?: string | null;
  coworkVisibleApprovalIds: readonly string[];
  drawerVisibleApprovalIds: readonly string[];
  /**
   * 全局 220ms 快捷键交接冷却截止时间戳（毫秒，修复 R13-3）：
   * 任意审批决策解析或卡片移除时置为 `now + APPROVAL_HANDOFF_LOCK_MS`；
   * 即使上一张卡 A 已移出列表、B 顺位升至索引 0，在 `now < handoffLockUntil` 期间仍强制返回 null。
   */
  handoffLockUntil: number;
  /** 可选：仍处于 220ms 原位决策落印态中的特定审批 ID 集合（与全局 handoffLockUntil 双保险） */
  settlingApprovalIds?: ReadonlySet<string>;
  /** 可注入当前时间戳（毫秒，默认 Date.now()），用于确定性测试 */
  now?: number;
  editingApprovalInputId: string | null;
  hasHigherOverlayOpen: boolean;
  activeElement: Element | null;
}

export function resolveApprovalFocusFromDom(activeElement: Element | null): {
  focusedApprovalId: string | null;
  focusLocation: ApprovalDrawerFocusLocation;
} {
  if (!activeElement || typeof activeElement.closest !== "function") {
    return { focusedApprovalId: null, focusLocation: "outside" };
  }
  if (activeElement.closest("[inert]")) {
    return { focusedApprovalId: null, focusLocation: "outside" };
  }
  if (activeElement.closest("[data-drawer-chrome]")) {
    return { focusedApprovalId: null, focusLocation: "drawer-chrome" };
  }
  const cardEl = activeElement.closest("[data-approval-card-id]");
  const cardId = cardEl?.getAttribute("data-approval-card-id") ?? null;
  const inDrawer = Boolean(activeElement.closest("[data-approval-drawer]"));
  if (cardId) {
    return {
      focusedApprovalId: cardId,
      focusLocation: inDrawer ? "drawer-card" : "outside",
    };
  }
  if (activeElement.closest("[data-approval-drawer-body]")) {
    return { focusedApprovalId: null, focusLocation: "drawer-body" };
  }
  if (inDrawer) {
    return { focusedApprovalId: null, focusLocation: "drawer-chrome" };
  }
  return { focusedApprovalId: null, focusLocation: "outside" };
}

export function resolveActiveApprovalId(
  input: ActiveApprovalArbiterInput,
): string | null {
  if (input.hasHigherOverlayOpen) return null;
  if (input.editingApprovalInputId !== null) return null;
  // Keep-Alive 隐藏子树（inert）若残留焦点则立即拒权
  if (
    input.activeElement &&
    typeof input.activeElement.closest === "function" &&
    input.activeElement.closest("[inert]")
  ) {
    return null;
  }
  // xterm.js (.xterm)、Monaco (.monaco-editor)、Composer/表单输入等受保护表面持有焦点时立即让权
  if (isShortcutSuppressedTarget(input.activeElement)) return null;

  // R13-3: 全局 220ms 交接冷却锁（不依赖上一张卡 A 仍存在于可见列表中）
  const now = input.now ?? Date.now();
  if (now < input.handoffLockUntil) return null;

  const domDerived =
    input.activeElement &&
    (input.focusedApprovalId == null || input.focusLocation === undefined)
      ? resolveApprovalFocusFromDom(input.activeElement)
      : null;
  const focusedApprovalId =
    input.focusedApprovalId ?? domDerived?.focusedApprovalId ?? null;
  const focusLocation: ApprovalDrawerFocusLocation =
    input.focusLocation ??
    domDerived?.focusLocation ??
    (focusedApprovalId && input.approvalDrawerOpen
      ? "drawer-card"
      : "drawer-body");

  // 1. 显式打开跨工作区审批抽屉（K8s / SSH）
  if (input.approvalDrawerOpen) {
    // R13-2: 焦点在抽屉关闭按钮/标题栏/背板（"drawer-chrome"）或抽屉外部时返回 null，让 Esc 仅关闭抽屉
    if (focusLocation === "drawer-chrome" || focusLocation === "outside") {
      return null;
    }

    let candidate: string | null = null;
    if (
      focusLocation === "drawer-card" &&
      focusedApprovalId &&
      input.drawerVisibleApprovalIds.includes(focusedApprovalId)
    ) {
      candidate = focusedApprovalId;
    } else if (focusLocation === "drawer-body") {
      candidate =
        input.drawerSelectedApprovalId &&
        input.drawerVisibleApprovalIds.includes(input.drawerSelectedApprovalId)
          ? input.drawerSelectedApprovalId
          : (input.drawerVisibleApprovalIds[0] ?? null);
    }

    return candidate && !input.settlingApprovalIds?.has(candidate)
      ? candidate
      : null;
  }

  // 2. Cowork 处于 Keep-Alive 隐藏态（inert）且审批抽屉未打开 -> 强制为 null
  if (input.activeView !== "cowork") return null;

  // 3. R13-1: Cowork 可见时优先命中当前 DOM 聚焦的可见审批卡（如卡片 B），
  //    仅当焦点不在其他可见审批卡内时才回退至首张可见审批卡（卡片 A）
  const candidate =
    focusedApprovalId &&
    input.coworkVisibleApprovalIds.includes(focusedApprovalId)
      ? focusedApprovalId
      : (input.coworkVisibleApprovalIds[0] ?? null);

  return candidate && !input.settlingApprovalIds?.has(candidate)
    ? candidate
    : null;
}
