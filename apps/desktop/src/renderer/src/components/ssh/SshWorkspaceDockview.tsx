import type {
  DockviewApi,
  IDockviewHeaderActionsProps,
  IDockviewPanelHeaderProps,
  IDockviewPanelProps,
  IWatermarkPanelProps,
} from "dockview-react";
import { Code2, Columns2, Laptop, Terminal, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import { isProdEnv, resolveOpsAccent } from "../../lib/opsTheme";
import { cn } from "../../lib/utils";
import { useSshStore } from "../../store/useSshStore";
import { Button } from "../ui";
import { SshLocalTerminalPane } from "./SshLocalTerminalPane";
import { SshRemoteEditorTab } from "./SshRemoteEditorTab";
import { SshTerminalPane } from "./SshTerminalPane";

export interface SshPanelParams {
  tabId: string;
}

export interface SshEditorTabRecord {
  tabId: string;
  hostId: string;
  path: string;
  title: string;
  dirty: boolean;
}

export interface SshLocalTerminalTabRecord {
  tabId: string;
  shellId?: string;
  label: string;
  cwd?: string;
}

export interface SshWorkspaceCtxValue {
  visible: boolean;
  isDark: boolean;
  editorTabs: Record<string, SshEditorTabRecord>;
  localTerminalTabs: Record<string, SshLocalTerminalTabRecord>;
  setEditorDirty: (tabId: string, dirty: boolean) => void;
  requestClosePanel: (panelId: string) => void;
}

export const SshWorkspaceContext = createContext<SshWorkspaceCtxValue>({
  visible: true,
  isDark: true,
  editorTabs: {},
  localTerminalTabs: {},
  setEditorDirty: () => undefined,
  requestClosePanel: () => undefined,
});

export function makeEditorTabId(hostId: string, path: string): string {
  return `ssh-edit::${hostId}::${path}`;
}

export function splitActiveSshPanelRight(api: DockviewApi): void {
  const st = useSshStore.getState();
  const activePanel = api.activePanel ?? api.panels[0];
  const sourceTab = activePanel
    ? st.openTabs.find((t) => t.tabId === activePanel.id)
    : st.openTabs.find((t) => t.tabId === st.activeTabId) ?? st.openTabs[0];
  const fallbackHostId = sourceTab?.hostId ?? st.openTabs[0]?.hostId;
  if (!fallbackHostId) return;

  const created = st.openHostTerminal(fallbackHostId, { forceNew: true });
  if (!created) return;

  if (!api.getPanel(created.tabId)) {
    api.addPanel({
      id: created.tabId,
      component: "sshPanel",
      tabComponent: "sshTab",
      title: created.title,
      params: { tabId: created.tabId },
      ...(activePanel
        ? { position: { referencePanel: activePanel, direction: "right" } }
        : {}),
    });
  }
}

function SshPanelTab({
  api,
  params,
}: IDockviewPanelHeaderProps<SshPanelParams>) {
  const tab = useSshStore((s) =>
    s.openTabs.find((t) => t.tabId === params.tabId),
  );
  const host = useSshStore((s) =>
    tab ? s.hosts.find((h) => h.id === tab.hostId) : undefined,
  );
  const { requestClosePanel } = useContext(SshWorkspaceContext);
  const [isActive, setIsActive] = useState(api.isActive);

  useEffect(() => {
    setIsActive(api.isActive);
    const d = api.onDidActiveChange((ev) => setIsActive(ev.isActive));
    return () => d.dispose();
  }, [api]);

  const title = tab?.title ?? api.title ?? "SSH";
  const accent = resolveOpsAccent(host);
  const prod = host ? isProdEnv(host) : false;

  const handleToggleMaximize = () => {
    const groupApi = api.group?.api;
    if (!groupApi) return;
    if (groupApi.isMaximized()) groupApi.exitMaximized();
    else groupApi.maximize();
  };

  return (
    <div
      onDoubleClick={handleToggleMaximize}
      title="双击最大化 / 还原终端面板"
      className={cn(
        "group relative flex h-full max-w-[240px] items-center gap-1.5 px-2.5 text-[12px] select-none transition-colors duration-[60ms]",
        !isActive && "hover:bg-[var(--bg-hover)]",
      )}
      style={{
        backgroundColor: isActive ? "var(--bg-canvas)" : undefined,
        color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
      }}
    >
      {isActive && (
        <span
          className="absolute right-0 bottom-0 left-0 h-[1.5px]"
          style={{ backgroundColor: prod ? "var(--danger)" : accent }}
        />
      )}
      <span
        className="size-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: accent }}
      />
      <span className="truncate font-medium">{title}</span>
      {prod && (
        <span
          className="shrink-0 rounded px-1 py-0.2 text-[9.5px] font-semibold"
          style={{
            backgroundColor: "var(--danger-soft)",
            color: "var(--danger)",
          }}
        >
          PROD
        </span>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          requestClosePanel(params.tabId);
        }}
        className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
        title="关闭终端标签"
        aria-label={`关闭 ${title}`}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

function SshEditorTabHeader({
  api,
  params,
}: IDockviewPanelHeaderProps<SshPanelParams>) {
  const { editorTabs, requestClosePanel } = useContext(SshWorkspaceContext);
  const record = editorTabs[params.tabId];
  const [isActive, setIsActive] = useState(api.isActive);

  useEffect(() => {
    setIsActive(api.isActive);
    const d = api.onDidActiveChange((ev) => setIsActive(ev.isActive));
    return () => d.dispose();
  }, [api]);

  const title = record?.title ?? api.title ?? "File";

  return (
    <div
      className={cn(
        "group relative flex h-full max-w-[240px] items-center gap-1.5 px-2.5 text-[12px] select-none transition-colors duration-[60ms]",
        !isActive && "hover:bg-[var(--bg-hover)]",
      )}
      style={{
        backgroundColor: isActive ? "var(--bg-canvas)" : undefined,
        color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
      }}
      title={record?.path ?? title}
    >
      {isActive && (
        <span
          className="absolute right-0 bottom-0 left-0 h-[1.5px]"
          style={{ backgroundColor: "var(--accent)" }}
        />
      )}
      <Code2
        className="size-3.5 shrink-0"
        style={{ color: "var(--text-muted)" }}
      />
      <span className="truncate font-mono text-[11.5px] font-medium">
        {title}
      </span>
      {record?.dirty && (
        <span
          data-testid={`ssh-editor-tab-dirty-${params.tabId}`}
          className="size-1.5 shrink-0 rounded-full"
          style={{ backgroundColor: "var(--warning)" }}
          title="存在未保存修改"
        />
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          requestClosePanel(params.tabId);
        }}
        className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
        title="关闭编辑器标签"
        aria-label={`关闭 ${title}`}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

export function SshGroupHeaderActions({
  containerApi,
}: IDockviewHeaderActionsProps) {
  return (
    <div className="flex h-full items-center px-1.5">
      <button
        type="button"
        onClick={() => splitActiveSshPanelRight(containerApi)}
        className="cds-ghost-btn cds-icon-press flex size-6 cursor-pointer items-center justify-center rounded"
        title="向右分屏新终端 (Ctrl/Cmd+\)"
        aria-label="向右分屏"
      >
        <Columns2 className="size-3.5" />
      </button>
    </div>
  );
}

export function SshWatermark(_props: IWatermarkPanelProps) {
  const setWorkspaceMode = useSshStore((s) => s.setWorkspaceMode);
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
      style={{
        backgroundColor: "var(--bg-canvas)",
        color: "var(--text-secondary)",
      }}
    >
      <Terminal className="size-10 opacity-40" />
      <div className="space-y-1">
        <p
          className="text-[14px] font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          SSH 运维工作区
        </p>
        <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
          返回连接中心选择主机，或在左侧快速切换已保存服务器。
        </p>
      </div>
      <Button
        variant="primary"
        size="sm"
        onClick={() => setWorkspaceMode("home")}
      >
        打开连接中心
      </Button>
    </div>
  );
}

function SshPanelContent({
  api,
  params,
}: IDockviewPanelProps<SshPanelParams>) {
  const tab = useSshStore((s) =>
    s.openTabs.find((t) => t.tabId === params.tabId),
  );
  const workspaceMode = useSshStore((s) => s.workspaceMode);
  const { visible, isDark } = useContext(SshWorkspaceContext);
  const [isPanelActive, setIsPanelActive] = useState(api.isActive);

  useEffect(() => {
    setIsPanelActive(api.isActive);
    const d = api.onDidActiveChange((ev) => setIsPanelActive(ev.isActive));
    return () => d.dispose();
  }, [api]);

  if (!tab) return null;
  return (
    <SshTerminalPane
      tab={tab}
      active={visible && workspaceMode === "workspace" && isPanelActive}
      isDark={isDark}
    />
  );
}

function SshEditorPanelContent({
  api,
  params,
}: IDockviewPanelProps<SshPanelParams>) {
  const { visible, isDark, editorTabs, setEditorDirty } =
    useContext(SshWorkspaceContext);
  const record = editorTabs[params.tabId];
  const [isPanelActive, setIsPanelActive] = useState(api.isActive);

  useEffect(() => {
    setIsPanelActive(api.isActive);
    const d = api.onDidActiveChange((ev) => setIsPanelActive(ev.isActive));
    return () => d.dispose();
  }, [api]);

  const handleDirty = useCallback(
    (dirty: boolean) => setEditorDirty(params.tabId, dirty),
    [params.tabId, setEditorDirty],
  );

  if (!record) return null;
  return (
    <SshRemoteEditorTab
      tabId={record.tabId}
      hostId={record.hostId}
      path={record.path}
      active={visible && isPanelActive}
      isDark={isDark}
      onDirtyChange={handleDirty}
    />
  );
}

function SshLocalTerminalTabHeader({
  api,
  params,
}: IDockviewPanelHeaderProps<SshPanelParams>) {
  const { localTerminalTabs, requestClosePanel } =
    useContext(SshWorkspaceContext);
  const record = localTerminalTabs[params.tabId];
  const [isActive, setIsActive] = useState(api.isActive);

  useEffect(() => {
    setIsActive(api.isActive);
    const d = api.onDidActiveChange((ev) => setIsActive(ev.isActive));
    return () => d.dispose();
  }, [api]);

  const title = record?.label ?? api.title ?? "本机终端";

  return (
    <div
      className={cn(
        "group relative flex h-full max-w-[220px] items-center gap-1.5 px-2.5 text-[12px] select-none transition-colors duration-[60ms]",
        !isActive && "hover:bg-[var(--bg-hover)]",
      )}
      style={{
        backgroundColor: isActive ? "var(--bg-canvas)" : undefined,
        color: isActive ? "var(--text-primary)" : "var(--text-secondary)",
      }}
    >
      {isActive && (
        <span
          className="absolute right-0 bottom-0 left-0 h-[1.5px]"
          style={{ backgroundColor: "var(--accent)" }}
        />
      )}
      <Laptop
        className="size-3.5 shrink-0"
        style={{ color: "var(--accent)" }}
      />
      <span className="truncate font-medium">{title}</span>
      <span
        className="shrink-0 rounded px-1 py-0.2 font-mono text-[9.5px]"
        style={{
          backgroundColor: "var(--bg-hover)",
          color: "var(--text-muted)",
        }}
      >
        LOCAL
      </span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          requestClosePanel(params.tabId);
        }}
        className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded opacity-60 hover:bg-[var(--bg-hover)] hover:opacity-100"
        title="关闭本机终端"
        aria-label={`关闭 ${title}`}
      >
        <X className="size-3" />
      </button>
    </div>
  );
}

function SshLocalTerminalPanelContent({
  api,
  params,
}: IDockviewPanelProps<SshPanelParams>) {
  const workspaceMode = useSshStore((s) => s.workspaceMode);
  const { visible, isDark, localTerminalTabs } =
    useContext(SshWorkspaceContext);
  const record = localTerminalTabs[params.tabId];
  const [isPanelActive, setIsPanelActive] = useState(api.isActive);

  useEffect(() => {
    setIsPanelActive(api.isActive);
    const d = api.onDidActiveChange((ev) => setIsPanelActive(ev.isActive));
    return () => d.dispose();
  }, [api]);

  if (!record) return null;
  return (
    <SshLocalTerminalPane
      tabId={record.tabId}
      shellId={record.shellId}
      label={record.label}
      initialCwd={record.cwd}
      active={visible && workspaceMode === "workspace" && isPanelActive}
      isDark={isDark}
    />
  );
}

export const DOCKVIEW_COMPONENTS = {
  sshPanel: SshPanelContent,
  sshEditorPanel: SshEditorPanelContent,
  sshLocalTerminalPanel: SshLocalTerminalPanelContent,
};

export const DOCKVIEW_TAB_COMPONENTS = {
  sshTab: SshPanelTab,
  sshEditorTab: SshEditorTabHeader,
  sshLocalTerminalTab: SshLocalTerminalTabHeader,
};
