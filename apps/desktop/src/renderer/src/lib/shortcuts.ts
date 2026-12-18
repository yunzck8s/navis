export type AppShortcutActionId =
  | "newSession"
  | "commandPalette"
  | "toggleSidebar"
  | "openSettings"
  | "focusComposer"
  | "workspaceCowork"
  | "workspaceK8s"
  | "workspaceSsh"
  | "workspaceSkillsMcp"
  | "workspaceSchedules"
  | "focusNotifications";

export type KeyboardShortcutScope =
  | "k8s-main-view"
  | "k8s-table"
  | "k8s-dock"
  | "ssh-main-view"
  | "ssh-sftp"
  | "ssh-dock";

export type ScopedShortcutHandler = (e: KeyboardEvent) => boolean | void;

const VALID_SHORTCUT_SCOPES = new Set<KeyboardShortcutScope>([
  "k8s-main-view",
  "k8s-table",
  "k8s-dock",
  "ssh-main-view",
  "ssh-sftp",
  "ssh-dock",
]);

const scopedHandlers = new Map<
  KeyboardShortcutScope,
  Set<ScopedShortcutHandler>
>();

export function isShortcutSuppressedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if ((target as HTMLElement).isContentEditable) return true;
  return Boolean(
    target.closest(
      "input, textarea, select, [contenteditable='true'], [data-shortcut-recorder='true'], .xterm, .monaco-editor",
    ),
  );
}

export function getActiveShortcutScopes(
  target: EventTarget | null,
): KeyboardShortcutScope[] {
  const startEl =
    target instanceof Element
      ? target
      : typeof document !== "undefined"
        ? document.activeElement
        : null;
  if (!(startEl instanceof Element)) return [];

  const scopes: KeyboardShortcutScope[] = [];
  let cursor: Element | null = startEl;
  while (cursor) {
    const scopeEl: Element | null = cursor.closest("[data-keyboard-shortcut-scope]");
    if (!scopeEl) break;
    const raw = scopeEl.getAttribute("data-keyboard-shortcut-scope");
    if (
      raw &&
      VALID_SHORTCUT_SCOPES.has(raw as KeyboardShortcutScope) &&
      !scopes.includes(raw as KeyboardShortcutScope)
    ) {
      scopes.push(raw as KeyboardShortcutScope);
    }
    cursor = scopeEl.parentElement;
  }
  return scopes;
}

export function registerScopedShortcutHandler(
  scope: KeyboardShortcutScope,
  handler: ScopedShortcutHandler,
): () => void {
  let set = scopedHandlers.get(scope);
  if (!set) {
    set = new Set();
    scopedHandlers.set(scope, set);
  }
  set.add(handler);
  return () => {
    set?.delete(handler);
    if (set && set.size === 0) {
      scopedHandlers.delete(scope);
    }
  };
}

export function dispatchScopedShortcut(e: KeyboardEvent): boolean {
  if (isShortcutSuppressedTarget(e.target)) return false;
  const scopes = getActiveShortcutScopes(e.target);
  for (const scope of scopes) {
    const handlers = scopedHandlers.get(scope);
    if (!handlers) continue;
    for (const handler of handlers) {
      const handled = handler(e);
      if (handled === true || e.defaultPrevented) {
        return true;
      }
    }
  }
  return false;
}

export interface AppShortcutActionSpec {
  id: AppShortcutActionId;
  label: string;
  description: string;
  defaultAccelerator: string;
}

export const APP_SHORTCUT_ACTIONS: AppShortcutActionSpec[] = [
  {
    id: "newSession",
    label: "新建任务",
    description: "创建一个新的 Cowork 会话并聚焦输入框",
    defaultAccelerator: "Mod+N",
  },
  {
    id: "commandPalette",
    label: "全局搜索与命令面板",
    description: "快速跳转历史会话、切换视图或运行快捷操作",
    defaultAccelerator: "Mod+K",
  },
  {
    id: "toggleSidebar",
    label: "收起 / 展开侧边栏",
    description: "切换左侧任务导航栏显示状态",
    defaultAccelerator: "Mod+B",
  },
  {
    id: "openSettings",
    label: "打开设置",
    description: "打开或关闭 Navis 设置窗口",
    defaultAccelerator: "Mod+,",
  },
  {
    id: "focusComposer",
    label: "聚焦任务输入框",
    description: "将键盘焦点快速定位到当前对话输入框",
    defaultAccelerator: "Mod+L",
  },
  {
    id: "workspaceCowork",
    label: "切换至 Cowork 工作区",
    description: "无损切换至 Cowork AI 协作工作区",
    defaultAccelerator: "Mod+1",
  },
  {
    id: "workspaceK8s",
    label: "切换至 K8s 工作区",
    description: "无损切换至 Kubernetes 多集群工作台",
    defaultAccelerator: "Mod+2",
  },
  {
    id: "workspaceSsh",
    label: "切换至 SSH 工作区",
    description: "无损切换至 Linux SSH / SFTP 运维工作台",
    defaultAccelerator: "Mod+3",
  },
  {
    id: "workspaceSkillsMcp",
    label: "切换至技能与 MCP",
    description: "打开协作技能与外部 MCP 工具配置视图",
    defaultAccelerator: "Mod+4",
  },
  {
    id: "workspaceSchedules",
    label: "切换至定时任务",
    description: "打开定时巡检与计划任务视图",
    defaultAccelerator: "Mod+5",
  },
  {
    id: "focusNotifications",
    label: "聚焦 / 展开通知中心",
    description: "将焦点移至 Sonner 通知栈并展开未读通知",
    defaultAccelerator: "Alt+T",
  },
];

/**
 * Matches Alt+1..9 (without Ctrl/Meta/Shift) for workspace-internal tab switching
 * in K8s and SSH Dockview groups, freeing Mod+1/2/3 for global workspace switching.
 */
export function matchesAltTabIndex(e: KeyboardEvent): number | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (/^[1-9]$/.test(e.key)) {
    return Number.parseInt(e.key, 10) - 1;
  }
  const codeMatch = /^Digit([1-9])$/.exec(e.code);
  if (codeMatch) {
    return Number.parseInt(codeMatch[1], 10) - 1;
  }
  return null;
}

export function resolveShortcut(
  actionId: AppShortcutActionId,
  overrides?: Record<string, string>,
): string {
  const override = overrides?.[actionId]?.trim();
  if (override) return override;
  return (
    APP_SHORTCUT_ACTIONS.find((a) => a.id === actionId)?.defaultAccelerator ?? ""
  );
}

export function normalizeAccelerator(accel: string): string {
  const parts = accel
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return "";
  const mods = new Set<string>();
  let key = "";
  for (const part of parts) {
    const low = part.toLowerCase();
    if (low === "ctrl" || low === "control" || low === "cmd" || low === "meta" || low === "mod" || low === "commandorcontrol") {
      mods.add("Mod");
    } else if (low === "shift") {
      mods.add("Shift");
    } else if (low === "alt" || low === "option") {
      mods.add("Alt");
    } else {
      key = part.length === 1 ? part.toUpperCase() : part;
    }
  }
  const ordered: string[] = [];
  if (mods.has("Mod")) ordered.push("Mod");
  if (mods.has("Alt")) ordered.push("Alt");
  if (mods.has("Shift")) ordered.push("Shift");
  if (key) ordered.push(key);
  return ordered.join("+");
}

export function matchesShortcut(e: KeyboardEvent, accelerator: string): boolean {
  const norm = normalizeAccelerator(accelerator);
  if (!norm) return false;
  const parts = norm.split("+");
  const wantMod = parts.includes("Mod");
  const wantAlt = parts.includes("Alt");
  const wantShift = parts.includes("Shift");
  const targetKey = parts[parts.length - 1]?.toLowerCase() ?? "";

  const hasMod = e.ctrlKey || e.metaKey;
  if (hasMod !== wantMod || e.altKey !== wantAlt || e.shiftKey !== wantShift) {
    return false;
  }
  return e.key.toLowerCase() === targetKey;
}

export function eventToAccelerator(e: KeyboardEvent): string | null {
  const ignored = new Set([
    "Control",
    "Shift",
    "Alt",
    "Meta",
    "OS",
    "CapsLock",
    "Tab",
    "Escape",
  ]);
  if (ignored.has(e.key)) return null;
  if (!e.ctrlKey && !e.metaKey && !e.altKey) {
    // Require at least one modifier for global/window shortcuts (except F-keys)
    if (!/^F([1-9]|1[0-2])$/i.test(e.key)) {
      return null;
    }
  }

  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push("Mod");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  const key =
    e.key === " "
      ? "Space"
      : e.key.length === 1
        ? e.key.toUpperCase()
        : e.key;
  parts.push(key);
  return parts.join("+");
}

export function toElectronAccelerator(accel: string): string {
  const norm = normalizeAccelerator(accel);
  if (!norm) return "";
  return norm
    .split("+")
    .map((p) => (p === "Mod" ? "CommandOrControl" : p))
    .join("+");
}

export function formatShortcutForDisplay(accel: string): string {
  const norm = normalizeAccelerator(accel);
  if (!norm) return "未设置";
  const isMac =
    typeof navigator !== "undefined" &&
    /mac/i.test(navigator.platform || navigator.userAgent);
  return norm
    .split("+")
    .map((part) => {
      if (part === "Mod") return isMac ? "⌘" : "Ctrl";
      if (part === "Alt") return isMac ? "⌥" : "Alt";
      if (part === "Shift") return isMac ? "⇧" : "Shift";
      if (part === "CommandOrControl") return isMac ? "⌘" : "Ctrl";
      return part;
    })
    .join(" + ");
}
