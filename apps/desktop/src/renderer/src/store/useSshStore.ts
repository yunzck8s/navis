import type {
  SshActiveContext,
  SshConfigSource,
  SshDiagnosisRequest,
  SshDiagnosisResult,
  SshEnvTag,
  SshExportHostsRequest,
  SshExportHostsResult,
  SshGenerateKeyPairRequest,
  SshGroup,
  SshGroupReorderRequest,
  SshGroupSaveInput,
  SshHostSaveInput,
  SshHostStateEvent,
  SshHostStatus,
  SshHostSummary,
  SshIdentitySaveInput,
  SshIdentitySummary,
  SshImportHostsRequest,
  SshImportHostsResult,
  SshKeyPairResult,
  SshKnownHost,
  SshPingHostItem,
  SshTestConnectionRequest,
  SshTestConnectionResult,
  SshTunnel,
} from "@navis/ipc-contract";
import { create } from "zustand";
import { navisToast } from "../lib/feedback/toast";
import { getNavisApi } from "../lib/navisClient";
import { type ParsedSshError, parseSshError } from "../lib/sshError";
import {
  type SshAuth2faPromptEvent,
  type SshHostKeyPromptEvent,
  type SshWsConnectionState,
  sshWsClient,
} from "../lib/sshWsClient";
import { useAppStore } from "./useAppStore";

export type SshQuickView = "all" | "favorites" | "recent" | "frequent";
export type SshSearchScope = "group" | "global";
export type SshWorkspaceMode = "home" | "workspace";
export type SshLeftRailTab =
  | null
  | "sftp"
  | "commands"
  | "history"
  | "bookmarks";
export type SshRightRailTab = null | "monitor" | "transfers" | "tunnels";
export type SshTerminalTabStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "error";

export interface SshTerminalTab {
  tabId: string;
  hostId: string;
  title: string;
  cwd?: string;
  agentForwarded: boolean;
  shellIntegrationActive?: boolean;
  status: SshTerminalTabStatus;
  lastError?: string;
  createdAt: number;
}

export interface SshReturnRef {
  hostId: string;
  hostAlias: string;
  tabId?: string;
  cwd?: string;
}

export interface ParsedQuickConnect {
  host: string;
  port: number;
  username?: string;
  raw: string;
}

export interface SshStoreResult<T = void> {
  ok: boolean;
  data?: T;
  error?: string;
  parsedError?: ParsedSshError;
}

const SSH_RETURN_REFS_KEY = "navis.ssh.returnRefs";
const MAX_RETURN_REFS = 30;

function readJsonStorage<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage?.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key: string, value: unknown): void {
  try {
    window.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage errors
  }
}

function capReturnRefs(
  map: Record<string, SshReturnRef>,
): Record<string, SshReturnRef> {
  const entries = Object.entries(map);
  if (entries.length <= MAX_RETURN_REFS) return map;
  return Object.fromEntries(entries.slice(entries.length - MAX_RETURN_REFS));
}

/**
 * Parses quick-connect expressions such as:
 * - `ssh root@10.0.1.10`
 * - `ssh -p 2222 deploy@prod.example.com`
 * - `ssh -l ops -p 2200 [2001:db8::1]`
 * - `root@10.0.1.10:2222`
 */
export function parseQuickConnectExpr(expr: string): ParsedQuickConnect | null {
  const raw = expr.trim();
  if (!raw) return null;

  const hasSshPrefix = /^ssh\s+/i.test(raw);
  const body = hasSshPrefix ? raw.replace(/^ssh\s+/i, "").trim() : raw;
  if (!body) return null;

  const tokens = body.split(/\s+/).filter(Boolean);
  let port: number | undefined;
  let username: string | undefined;
  let target: string | undefined;

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok === "-p" || tok === "--port") {
      const next = tokens[i + 1];
      if (!next || !/^\d+$/.test(next)) return null;
      const parsedPort = Number.parseInt(next, 10);
      if (parsedPort < 1 || parsedPort > 65535) return null;
      port = parsedPort;
      i += 1;
      continue;
    }
    if (/^-p\d+$/.test(tok)) {
      const parsedPort = Number.parseInt(tok.slice(2), 10);
      if (parsedPort < 1 || parsedPort > 65535) return null;
      port = parsedPort;
      continue;
    }
    if (tok === "-l") {
      const next = tokens[i + 1];
      if (!next) return null;
      username = next;
      i += 1;
      continue;
    }
    if (tok.startsWith("-")) {
      return null;
    }
    if (target !== undefined) return null;
    target = tok;
  }

  if (!target) return null;
  if (!hasSshPrefix && !target.includes("@")) {
    return null;
  }

  let hostPart = target;
  const atIdx = target.lastIndexOf("@");
  if (atIdx !== -1) {
    const userCandidate = target.slice(0, atIdx).trim();
    if (!userCandidate) return null;
    username = username ?? userCandidate;
    hostPart = target.slice(atIdx + 1).trim();
  }
  if (!hostPart) return null;

  let host = hostPart;
  if (hostPart.startsWith("[")) {
    const closeBracket = hostPart.indexOf("]");
    if (closeBracket === -1) return null;
    host = hostPart.slice(1, closeBracket).trim();
    const rest = hostPart.slice(closeBracket + 1);
    if (rest) {
      if (!rest.startsWith(":")) return null;
      const pStr = rest.slice(1);
      if (!/^\d+$/.test(pStr)) return null;
      const parsedPort = Number.parseInt(pStr, 10);
      if (parsedPort < 1 || parsedPort > 65535) return null;
      port = port ?? parsedPort;
    }
  } else {
    const firstColon = hostPart.indexOf(":");
    const lastColon = hostPart.lastIndexOf(":");
    if (firstColon !== -1 && firstColon === lastColon) {
      const pStr = hostPart.slice(lastColon + 1);
      if (!/^\d+$/.test(pStr)) return null;
      const parsedPort = Number.parseInt(pStr, 10);
      if (parsedPort < 1 || parsedPort > 65535) return null;
      port = port ?? parsedPort;
      host = hostPart.slice(0, lastColon).trim();
    }
  }

  if (!host || /\s/.test(host)) return null;
  return {
    host,
    port: port ?? 22,
    ...(username ? { username } : {}),
    raw,
  };
}

let hostStateUnsubscribe: (() => void) | null = null;
let wsStateUnsubscribe: (() => void) | null = null;
let wsBackpressureUnsubscribe: (() => void) | null = null;
let hostKeyPromptUnsubscribe: (() => void) | null = null;
let auth2faPromptUnsubscribe: (() => void) | null = null;
let bootstrapInFlight: Promise<void> | null = null;
let tabSeq = 0;

function nextTabId(hostId: string): string {
  tabSeq += 1;
  return `ssh-tab-${hostId}-${Date.now().toString(36)}-${tabSeq}`;
}

function deriveHostStateMap(
  hosts: SshHostSummary[],
): Record<string, SshHostStatus> {
  const map: Record<string, SshHostStatus> = {};
  for (const h of hosts) {
    map[h.id] = h.status;
  }
  return map;
}

function pushErrorToast(
  title: string,
  err: unknown,
  opts?: { id?: string; meta?: string },
): ParsedSshError {
  const parsed = parseSshError(err);
  const desc = opts?.meta
    ? `${parsed.message} · ${opts.meta}`
    : parsed.message;
  navisToast.error(title || parsed.title, {
    id: opts?.id,
    description: desc,
  });
  return parsed;
}

export interface SshState {
  initialized: boolean;
  loading: boolean;
  error: string | null;
  vaultUnlocked: boolean;

  hosts: SshHostSummary[];
  groups: SshGroup[];
  identities: SshIdentitySummary[];
  knownHosts: SshKnownHost[];
  configSources: SshConfigSource[];
  tunnels: SshTunnel[];

  selectedGroupId: string | null;
  quickView: SshQuickView;
  envFilter: SshEnvTag;
  searchQuery: string;
  searchScope: SshSearchScope;
  selectedHostIds: string[];

  workspaceMode: SshWorkspaceMode;
  openTabs: SshTerminalTab[];
  activeTabId: string | null;
  leftRailTab: SshLeftRailTab;
  rightRailTab: SshRightRailTab;
  wsConnectionState: SshWsConnectionState;
  backpressureCount: number;
  latenciesByHostId: Record<string, SshPingHostItem>;
  hostStateById: Record<string, SshHostStatus>;
  lastMutatedHostId: string | null;
  sshReturnRefBySessionId: Record<string, SshReturnRef>;

  hostKeyPromptQueue: SshHostKeyPromptEvent[];
  pendingHostKeyPrompt: SshHostKeyPromptEvent | null;
  auth2faPromptQueue: SshAuth2faPromptEvent[];
  pendingAuth2faPrompt: SshAuth2faPromptEvent | null;

  bootstrap(): Promise<void>;
  refreshHosts(): Promise<void>;
  refreshGroups(): Promise<void>;
  refreshIdentities(): Promise<void>;
  refreshKnownHosts(): Promise<void>;
  refreshConfigSources(): Promise<void>;
  applyHostStateEvent(event: SshHostStateEvent): void;

  setSelectedGroupId(groupId: string | null): void;
  setQuickView(view: SshQuickView): void;
  setEnvFilter(env: SshEnvTag): void;
  setSearchQuery(query: string): void;
  setSearchScope(scope: SshSearchScope): void;
  toggleHostSelection(hostId: string): void;
  setSelectedHostIds(hostIds: string[]): void;
  clearSelectedHosts(): void;

  setWorkspaceMode(mode: SshWorkspaceMode): void;
  setLeftRailTab(tab: SshLeftRailTab): void;
  setRightRailTab(tab: SshRightRailTab): void;
  openHostTerminal(
    hostId: string,
    opts?: { forceNew?: boolean; initialCwd?: string },
  ): SshTerminalTab | null;
  closeTab(tabId: string): void;
  setActiveTab(tabId: string | null): void;
  updateTabState(
    tabId: string,
    patch: Partial<
      Pick<
        SshTerminalTab,
        | "title"
        | "cwd"
        | "agentForwarded"
        | "shellIntegrationActive"
        | "status"
        | "lastError"
      >
    >,
  ): void;

  enqueueHostKeyPrompt(prompt: SshHostKeyPromptEvent): void;
  submitHostKeyDecision(
    promptId: string,
    decision: "accept_save" | "accept_once" | "reject",
  ): void;
  enqueueAuth2faPrompt(prompt: SshAuth2faPromptEvent): void;
  submitAuth2faReply(
    promptId: string,
    answers: string[],
    cancelled?: boolean,
  ): void;

  saveHost(input: SshHostSaveInput): Promise<SshStoreResult<SshHostSummary>>;
  deleteHost(hostId: string): Promise<SshStoreResult>;
  deleteHostsBatch(
    hostIds: string[],
  ): Promise<SshStoreResult<{ deletedCount: number; failedIds: string[] }>>;
  duplicateHost(
    hostId: string,
    title?: string,
  ): Promise<SshStoreResult<SshHostSummary>>;
  toggleFavorite(hostId: string): Promise<SshStoreResult<SshHostSummary>>;
  testConnection(
    req: SshTestConnectionRequest,
  ): Promise<SshTestConnectionResult & { parsedError?: ParsedSshError }>;
  pingVisibleHosts(hostIds?: string[]): Promise<SshPingHostItem[]>;
  quickConnect(
    expr: string,
  ): Promise<SshStoreResult<{ host: SshHostSummary; tab: SshTerminalTab }>>;
  disconnectHost(hostId: string): Promise<SshStoreResult>;

  saveGroup(input: SshGroupSaveInput): Promise<SshStoreResult<SshGroup>>;
  deleteGroup(groupId: string): Promise<SshStoreResult>;
  reorderGroups(
    req: SshGroupReorderRequest,
  ): Promise<SshStoreResult<SshGroup[]>>;

  saveIdentity(
    input: SshIdentitySaveInput,
  ): Promise<SshStoreResult<SshIdentitySummary>>;
  deleteIdentity(identityId: string): Promise<SshStoreResult>;
  generateKeyPair(
    req: SshGenerateKeyPairRequest,
  ): Promise<SshStoreResult<SshKeyPairResult>>;
  removeKnownHost(hostPort: string): Promise<SshStoreResult>;

  rescanSshConfig(): Promise<SshStoreResult<SshHostSummary[]>>;
  importHosts(
    req: SshImportHostsRequest,
  ): Promise<SshStoreResult<SshImportHostsResult>>;
  exportHosts(
    req?: SshExportHostsRequest,
  ): Promise<SshStoreResult<SshExportHostsResult>>;

  syncCoworkContext(ctx?: Partial<SshActiveContext>): Promise<void>;
  sendToCoworkDiagnosis(
    req: SshDiagnosisRequest,
  ): Promise<SshDiagnosisResult & { parsedError?: ParsedSshError }>;
  returnToSshFromSession(sessionId: string): Promise<void>;
}

const INITIAL_STATE = {
  initialized: false,
  loading: false,
  error: null as string | null,
  vaultUnlocked: true,

  hosts: [] as SshHostSummary[],
  groups: [] as SshGroup[],
  identities: [] as SshIdentitySummary[],
  knownHosts: [] as SshKnownHost[],
  configSources: [] as SshConfigSource[],
  tunnels: [] as SshTunnel[],

  selectedGroupId: null as string | null,
  quickView: "all" as SshQuickView,
  envFilter: "" as SshEnvTag,
  searchQuery: "",
  searchScope: "global" as SshSearchScope,
  selectedHostIds: [] as string[],

  workspaceMode: "home" as SshWorkspaceMode,
  openTabs: [] as SshTerminalTab[],
  activeTabId: null as string | null,
  leftRailTab: null as SshLeftRailTab,
  rightRailTab: null as SshRightRailTab,
  wsConnectionState: "disconnected" as SshWsConnectionState,
  backpressureCount: 0,
  latenciesByHostId: {} as Record<string, SshPingHostItem>,
  hostStateById: {} as Record<string, SshHostStatus>,
  lastMutatedHostId: null as string | null,
  sshReturnRefBySessionId: readJsonStorage<Record<string, SshReturnRef>>(
    SSH_RETURN_REFS_KEY,
    {},
  ),

  hostKeyPromptQueue: [] as SshHostKeyPromptEvent[],
  pendingHostKeyPrompt: null as SshHostKeyPromptEvent | null,
  auth2faPromptQueue: [] as SshAuth2faPromptEvent[],
  pendingAuth2faPrompt: null as SshAuth2faPromptEvent | null,
};

export const useSshStore = create<SshState>((set, get) => ({
  ...INITIAL_STATE,

  bootstrap: async () => {
    const api = getNavisApi();
    if (!wsStateUnsubscribe) {
      wsStateUnsubscribe = sshWsClient.subscribeConnectionState((wsState) => {
        set({ wsConnectionState: wsState });
      });
    }
    if (!wsBackpressureUnsubscribe) {
      wsBackpressureUnsubscribe = sshWsClient.subscribeBackpressure((ev) => {
        set({ backpressureCount: ev.totalDropped });
      });
    }
    if (!hostKeyPromptUnsubscribe) {
      hostKeyPromptUnsubscribe = sshWsClient.onHostKeyPrompt((prompt) => {
        get().enqueueHostKeyPrompt(prompt);
      });
    }
    if (!auth2faPromptUnsubscribe) {
      auth2faPromptUnsubscribe = sshWsClient.onAuth2faPrompt((prompt) => {
        get().enqueueAuth2faPrompt(prompt);
      });
    }
    if (!hostStateUnsubscribe && api.ssh?.onHostStateChanged) {
      hostStateUnsubscribe = api.ssh.onHostStateChanged((event) => {
        get().applyHostStateEvent(event);
      });
    }

    if (get().initialized) return;
    if (bootstrapInFlight) return bootstrapInFlight;

    set({ initialized: true, loading: true, error: null });
    bootstrapInFlight = (async () => {
      try {
        await Promise.allSettled([
          get().refreshHosts(),
          get().refreshGroups(),
          get().refreshIdentities(),
          get().refreshKnownHosts(),
          get().refreshConfigSources(),
        ]);
      } finally {
        set({ loading: false });
      }
    })().finally(() => {
      bootstrapInFlight = null;
    });
    return bootstrapInFlight;
  },

  refreshHosts: async () => {
    set({ loading: true, error: null });
    try {
      const hosts = await getNavisApi().ssh.listHosts();
      set({
        hosts,
        hostStateById: deriveHostStateMap(hosts),
        loading: false,
      });
    } catch (err) {
      const parsed = parseSshError(err);
      set({ error: parsed.message, loading: false });
    }
  },

  refreshGroups: async () => {
    try {
      const groups = await getNavisApi().ssh.listGroups();
      set({ groups });
    } catch {
      // non-fatal during background bootstrap
    }
  },

  refreshIdentities: async () => {
    try {
      const identities = await getNavisApi().ssh.listIdentities();
      set({ identities });
    } catch {
      // non-fatal during background bootstrap
    }
  },

  refreshKnownHosts: async () => {
    try {
      const knownHosts = await getNavisApi().ssh.listKnownHosts();
      set({ knownHosts });
    } catch {
      // non-fatal during background bootstrap
    }
  },

  refreshConfigSources: async () => {
    try {
      const configSources = await getNavisApi().ssh.listSshConfigSources();
      set({ configSources });
    } catch {
      // non-fatal during background bootstrap
    }
  },

  applyHostStateEvent: (event) => {
    switch (event.type) {
      case "host.status": {
        const prevStatus = get().hostStateById[event.host.id];
        set((s) => ({
          hosts: s.hosts.some((h) => h.id === event.host.id)
            ? s.hosts.map((h) => (h.id === event.host.id ? event.host : h))
            : [...s.hosts, event.host],
          hostStateById: {
            ...s.hostStateById,
            [event.host.id]: event.host.status,
          },
        }));
        const hasOpenTab = get().openTabs.some(
          (t) => t.hostId === event.host.id,
        );
        if (hasOpenTab && prevStatus && prevStatus !== event.host.status) {
          const toastId = `navis:ssh:conn:${event.host.id}`;
          if (event.host.status === "connected") {
            navisToast.success(`SSH 已连接（${event.host.title}）`, {
              id: toastId,
              duration: 3000,
            });
          } else if (
            prevStatus === "connected" &&
            (event.host.status === "disconnected" ||
              event.host.status === "unreachable" ||
              event.host.status === "auth_failed")
          ) {
            navisToast.warning(`SSH 连接已断开（${event.host.title}）`, {
              id: toastId,
              duration: 6000,
              action: {
                label: "重新连接",
                onClick: () => {
                  get().openHostTerminal(event.host.id);
                },
              },
            });
          }
        }
        break;
      }
      case "hosts.reloaded": {
        set({
          hosts: event.hosts,
          hostStateById: deriveHostStateMap(event.hosts),
        });
        break;
      }
      case "sources.updated": {
        set({ configSources: event.sources });
        break;
      }
      case "tunnel.updated": {
        set({ tunnels: event.tunnels });
        break;
      }
      case "vault.status": {
        set({ vaultUnlocked: event.unlocked });
        break;
      }
    }
  },

  setSelectedGroupId: (groupId) => set({ selectedGroupId: groupId }),
  setQuickView: (view) => set({ quickView: view }),
  setEnvFilter: (env) => set({ envFilter: env }),
  setSearchQuery: (query) => set({ searchQuery: query }),
  setSearchScope: (scope) => set({ searchScope: scope }),

  toggleHostSelection: (hostId) =>
    set((s) => ({
      selectedHostIds: s.selectedHostIds.includes(hostId)
        ? s.selectedHostIds.filter((id) => id !== hostId)
        : [...s.selectedHostIds, hostId],
    })),

  setSelectedHostIds: (hostIds) => set({ selectedHostIds: [...hostIds] }),
  clearSelectedHosts: () => set({ selectedHostIds: [] }),

  setWorkspaceMode: (mode) => set({ workspaceMode: mode }),
  setLeftRailTab: (tab) =>
    set((s) => ({ leftRailTab: s.leftRailTab === tab ? null : tab })),
  setRightRailTab: (tab) =>
    set((s) => ({ rightRailTab: s.rightRailTab === tab ? null : tab })),

  openHostTerminal: (hostId, opts) => {
    const host = get().hosts.find((h) => h.id === hostId);
    if (!host) return null;

    if (!opts?.forceNew) {
      // Keep ended tabs for scrollback, but never route Connect to a dead PTY.
      const existing = get().openTabs.find(
        (t) =>
          t.hostId === hostId &&
          t.status !== "disconnected" &&
          t.status !== "error",
      );
      if (existing) {
        set({ activeTabId: existing.tabId, workspaceMode: "workspace" });
        void get().syncCoworkContext({
          hostId: host.id,
          hostAlias: host.title,
          hostAddr: `${host.host}:${host.port}`,
          username: host.username,
          envTag: host.envTag,
          currentCwd: existing.cwd,
        });
        return existing;
      }
    }

    const tab: SshTerminalTab = {
      tabId: nextTabId(host.id),
      hostId: host.id,
      title: host.title || `${host.username}@${host.host}`,
      cwd: opts?.initialCwd ?? host.options?.initialCwd,
      agentForwarded: Boolean(host.forwardAgent),
      status: "connecting",
      createdAt: Date.now(),
    };

    set((s) => ({
      openTabs: [...s.openTabs, tab],
      activeTabId: tab.tabId,
      workspaceMode: "workspace",
    }));

    void get().syncCoworkContext({
      hostId: host.id,
      hostAlias: host.title,
      hostAddr: `${host.host}:${host.port}`,
      username: host.username,
      envTag: host.envTag,
      currentCwd: tab.cwd,
    });

    return tab;
  },

  closeTab: (tabId) =>
    set((s) => {
      const idx = s.openTabs.findIndex((t) => t.tabId === tabId);
      if (idx === -1) return s;
      const nextTabs = s.openTabs.filter((t) => t.tabId !== tabId);
      let nextActive = s.activeTabId;
      if (s.activeTabId === tabId) {
        nextActive =
          nextTabs[Math.min(idx, nextTabs.length - 1)]?.tabId ?? null;
      }
      return {
        openTabs: nextTabs,
        activeTabId: nextActive,
        workspaceMode: nextTabs.length === 0 ? "home" : s.workspaceMode,
      };
    }),

  setActiveTab: (tabId) => {
    set({ activeTabId: tabId });
    const tab = get().openTabs.find((t) => t.tabId === tabId);
    const host = tab ? get().hosts.find((h) => h.id === tab.hostId) : undefined;
    if (tab && host) {
      void get().syncCoworkContext({
        hostId: host.id,
        hostAlias: host.title,
        hostAddr: `${host.host}:${host.port}`,
        username: host.username,
        envTag: host.envTag,
        currentCwd: tab.cwd,
      });
    }
  },

  updateTabState: (tabId, patch) =>
    set((s) => ({
      openTabs: s.openTabs.map((t) =>
        t.tabId === tabId ? { ...t, ...patch } : t,
      ),
    })),

  enqueueHostKeyPrompt: (prompt) =>
    set((s) => {
      if (s.hostKeyPromptQueue.some((p) => p.promptId === prompt.promptId)) {
        return s;
      }
      const next = [...s.hostKeyPromptQueue, prompt];
      return {
        hostKeyPromptQueue: next,
        pendingHostKeyPrompt: next[0] ?? null,
      };
    }),

  submitHostKeyDecision: (promptId, decision) => {
    sshWsClient.decideHostKey(promptId, decision);
    set((s) => {
      const next = s.hostKeyPromptQueue.filter((p) => p.promptId !== promptId);
      return {
        hostKeyPromptQueue: next,
        pendingHostKeyPrompt: next[0] ?? null,
      };
    });
    if (decision === "accept_save") {
      void get().refreshKnownHosts();
    }
  },

  enqueueAuth2faPrompt: (prompt) =>
    set((s) => {
      if (s.auth2faPromptQueue.some((p) => p.promptId === prompt.promptId)) {
        return s;
      }
      const next = [...s.auth2faPromptQueue, prompt];
      return {
        auth2faPromptQueue: next,
        pendingAuth2faPrompt: next[0] ?? null,
      };
    }),

  submitAuth2faReply: (promptId, answers, cancelled) => {
    sshWsClient.replyAuth2fa(promptId, answers, cancelled);
    set((s) => {
      const next = s.auth2faPromptQueue.filter((p) => p.promptId !== promptId);
      return {
        auth2faPromptQueue: next,
        pendingAuth2faPrompt: next[0] ?? null,
      };
    });
  },

  saveHost: async (input) => {
    const isUpdate = Boolean(input.id);
    try {
      const saved = await getNavisApi().ssh.saveHost(input);
      set((s) => {
        const exists = s.hosts.some((h) => h.id === saved.id);
        return {
          hosts: exists
            ? s.hosts.map((h) => (h.id === saved.id ? saved : h))
            : [...s.hosts, saved],
          hostStateById: { ...s.hostStateById, [saved.id]: saved.status },
          lastMutatedHostId: saved.id,
        };
      });
      navisToast.success(isUpdate ? "主机配置已更新" : "已新增 SSH 主机", {
        id: `navis:ssh:host:save:${saved.id}`,
        description: `${saved.title} (${saved.username}@${saved.host}:${saved.port})`,
      });
      return { ok: true, data: saved };
    } catch (err) {
      const parsed = pushErrorToast(
        isUpdate ? "更新主机失败" : "保存主机失败",
        err,
        { id: `navis:ssh:host:save:${input.id ?? "new"}`, meta: input.title },
      );
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  deleteHost: async (hostId) => {
    const target = get().hosts.find((h) => h.id === hostId);
    try {
      await getNavisApi().ssh.deleteHost({ hostId });
      set((s) => {
        const { [hostId]: _removedState, ...restStates } = s.hostStateById;
        const { [hostId]: _removedLatency, ...restLatencies } =
          s.latenciesByHostId;
        return {
          hosts: s.hosts.filter((h) => h.id !== hostId),
          selectedHostIds: s.selectedHostIds.filter((id) => id !== hostId),
          hostStateById: restStates,
          latenciesByHostId: restLatencies,
          lastMutatedHostId: hostId,
        };
      });
      navisToast.success("已删除 SSH 主机", {
        id: `navis:ssh:host:delete:${hostId}`,
        description: target?.title ?? hostId,
      });
      return { ok: true };
    } catch (err) {
      const parsed = pushErrorToast("删除主机失败", err, {
        id: `navis:ssh:host:delete:${hostId}`,
        meta: target?.title,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  deleteHostsBatch: async (hostIds) => {
    const uniqueIds = Array.from(new Set(hostIds)).filter(Boolean);
    if (uniqueIds.length === 0) {
      return { ok: true, data: { deletedCount: 0, failedIds: [] } };
    }
    const deletedIds: string[] = [];
    const failedIds: string[] = [];
    let lastErr: unknown = null;

    for (const hostId of uniqueIds) {
      try {
        await getNavisApi().ssh.deleteHost({ hostId });
        deletedIds.push(hostId);
      } catch (err) {
        failedIds.push(hostId);
        lastErr = err;
      }
    }

    if (deletedIds.length > 0) {
      const removed = new Set(deletedIds);
      set((s) => ({
        hosts: s.hosts.filter((h) => !removed.has(h.id)),
        selectedHostIds: s.selectedHostIds.filter((id) => !removed.has(id)),
      }));
    }

    if (failedIds.length > 0) {
      const parsed = pushErrorToast(
        `批量删除部分失败 (${deletedIds.length}/${uniqueIds.length})`,
        lastErr,
        { id: "navis:ssh:host:batch-delete" },
      );
      return {
        ok: false,
        data: { deletedCount: deletedIds.length, failedIds },
        error: parsed.message,
        parsedError: parsed,
      };
    }

    navisToast.success(`已删除 ${deletedIds.length} 台 SSH 主机`, {
      id: "navis:ssh:host:batch-delete",
    });
    return { ok: true, data: { deletedCount: deletedIds.length, failedIds: [] } };
  },

  duplicateHost: async (hostId, title) => {
    try {
      const cloned = await getNavisApi().ssh.duplicateHost({ hostId, title });
      set((s) => ({
        hosts: [...s.hosts, cloned],
        hostStateById: { ...s.hostStateById, [cloned.id]: cloned.status },
        lastMutatedHostId: cloned.id,
      }));
      navisToast.success("已复制主机副本", {
        id: `navis:ssh:host:dup:${hostId}`,
        description: cloned.title,
      });
      return { ok: true, data: cloned };
    } catch (err) {
      const parsed = pushErrorToast("复制主机失败", err, {
        id: `navis:ssh:host:dup:${hostId}`,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  toggleFavorite: async (hostId) => {
    const existing = get().hosts.find((h) => h.id === hostId);
    if (!existing) {
      return { ok: false, error: "主机不存在" };
    }
    try {
      const updated = await getNavisApi().ssh.saveHost({
        id: existing.id,
        groupId: existing.groupId,
        source: existing.source,
        title: existing.title,
        host: existing.host,
        port: existing.port,
        username: existing.username,
        authType: existing.authType,
        identityId: existing.identityId,
        externalCred: existing.externalCred,
        proxyJumpChain: existing.proxyJumpChain,
        proxyUrl: existing.proxyUrl,
        disableProxy: existing.disableProxy,
        forwardAgent: existing.forwardAgent,
        verifyHostKey: existing.verifyHostKey,
        envTag: existing.envTag,
        colorAccent: existing.colorAccent,
        favorite: !existing.favorite,
        options: existing.options,
        note: existing.note,
      });
      set((s) => ({
        hosts: s.hosts.map((h) => (h.id === updated.id ? updated : h)),
        lastMutatedHostId: updated.id,
      }));
      navisToast.info(updated.favorite ? "已加入收藏" : "已取消收藏", {
        id: `navis:ssh:host:fav:${hostId}`,
        description: updated.title,
      });
      return { ok: true, data: updated };
    } catch (err) {
      const parsed = pushErrorToast("更新收藏状态失败", err, {
        id: `navis:ssh:host:fav:${hostId}`,
        meta: existing.title,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  testConnection: async (req) => {
    const toastId = `navis:ssh:conn:test:${req.hostId ?? req.host ?? "draft"}`;
    try {
      // The HTTP probe can immediately trigger a host key or 2FA prompt over WS.
      await sshWsClient.ensureConnected();
      if (sshWsClient.getState() !== "connected") {
        const parsedError = pushErrorToast(
          "连接测试失败",
          { code: "DAEMON_DISCONNECTED", message: "SSH 验证通道未连接，请重试" },
          { id: toastId },
        );
        return { ok: false, parsedError };
      }
      const res = await getNavisApi().ssh.testConnection(req);
      if (res.ok) {
        navisToast.success("SSH 连接测试通过", {
          id: toastId,
          description:
            res.latencyMs !== undefined
              ? `延迟 ${Math.round(res.latencyMs)} ms${res.serverVersion ? ` · ${res.serverVersion}` : ""}`
              : res.serverVersion,
        });
        return res;
      }
      const parsed = parseSshError(res.error ?? "连接测试失败");
      navisToast.error(parsed.title, {
        id: toastId,
        description: parsed.message,
      });
      return { ...res, parsedError: parsed };
    } catch (err) {
      const parsed = pushErrorToast("连接测试失败", err, { id: toastId });
      return { ok: false, parsedError: parsed };
    }
  },

  pingVisibleHosts: async (hostIds) => {
    const ids =
      hostIds && hostIds.length > 0
        ? hostIds
        : get().hosts.map((h) => h.id);
    if (ids.length === 0) return [];
    try {
      const res = await getNavisApi().ssh.pingHosts({ hostIds: ids });
      set((s) => {
        const nextLatencies = { ...s.latenciesByHostId };
        for (const item of res.results) {
          nextLatencies[item.hostId] = item;
        }
        return {
          latenciesByHostId: nextLatencies,
          hosts: s.hosts.map((h) => {
            const probe = nextLatencies[h.id];
            return probe ? { ...h, latencyMs: probe.latencyMs ?? null } : h;
          }),
        };
      });
      return res.results;
    } catch (err) {
      pushErrorToast("主机延迟探测失败", err, { id: "navis:ssh:ping" });
      return [];
    }
  },

  quickConnect: async (expr) => {
    const parsed = parseQuickConnectExpr(expr);
    if (!parsed) {
      const msg = "无效的速连地址，请输入如 ssh root@10.0.1.10 或 ssh -p 2222 user@host";
      navisToast.warning("速连表达式无效", {
        id: "navis:ssh:quick-connect",
        description: msg,
      });
      return { ok: false, error: msg };
    }

    const existing = get().hosts.find((h) => {
      if (
        !parsed.username &&
        parsed.port === 22 &&
        h.title.toLowerCase() === parsed.host.toLowerCase()
      ) {
        return true;
      }
      return (
        h.host.toLowerCase() === parsed.host.toLowerCase() &&
        h.port === parsed.port &&
        (!parsed.username || h.username === parsed.username)
      );
    });

    if (existing) {
      const tab = get().openHostTerminal(existing.id);
      if (!tab) return { ok: false, error: "无法打开主机终端" };
      return { ok: true, data: { host: existing, tab } };
    }

    const username = parsed.username || "root";
    const saved = await get().saveHost({
      groupId: get().selectedGroupId,
      title: `${username}@${parsed.host}${parsed.port !== 22 ? `:${parsed.port}` : ""}`,
      host: parsed.host,
      port: parsed.port,
      username,
      authType: "agent",
      verifyHostKey: true,
    });
    if (!saved.ok || !saved.data) {
      return {
        ok: false,
        error: saved.error,
        parsedError: saved.parsedError,
      };
    }

    const tab = get().openHostTerminal(saved.data.id);
    if (!tab) return { ok: false, error: "无法打开主机终端" };
    return { ok: true, data: { host: saved.data, tab } };
  },

  disconnectHost: async (hostId) => {
    const target = get().hosts.find((h) => h.id === hostId);
    const toastId = `navis:ssh:conn:${hostId}`;
    try {
      await getNavisApi().ssh.disconnectHost({ hostId });
      set((s) => ({
        hostStateById: { ...s.hostStateById, [hostId]: "disconnected" },
        hosts: s.hosts.map((h) =>
          h.id === hostId ? { ...h, status: "disconnected" } : h,
        ),
        openTabs: s.openTabs.map((t) =>
          t.hostId === hostId ? { ...t, status: "disconnected" } : t,
        ),
      }));
      navisToast.info("已断开 SSH 连接", {
        id: toastId,
        description: target?.title ?? hostId,
      });
      return { ok: true };
    } catch (err) {
      const parsed = pushErrorToast("断开连接失败", err, {
        id: toastId,
        meta: target?.title,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  saveGroup: async (input) => {
    try {
      const saved = await getNavisApi().ssh.saveGroup(input);
      set((s) => ({
        groups: s.groups.some((g) => g.id === saved.id)
          ? s.groups.map((g) => (g.id === saved.id ? saved : g))
          : [...s.groups, saved],
      }));
      navisToast.success(input.id ? "分组已更新" : "已新建分组", {
        id: `navis:ssh:group:save:${saved.id}`,
        description: saved.name,
      });
      return { ok: true, data: saved };
    } catch (err) {
      const parsed = pushErrorToast("保存分组失败", err, {
        id: `navis:ssh:group:save:${input.id ?? "new"}`,
        meta: input.name,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  deleteGroup: async (groupId) => {
    try {
      await getNavisApi().ssh.deleteGroup({ groupId });
      set((s) => ({
        groups: s.groups.filter((g) => g.id !== groupId),
        selectedGroupId:
          s.selectedGroupId === groupId ? null : s.selectedGroupId,
      }));
      navisToast.success("已删除分组", {
        id: `navis:ssh:group:delete:${groupId}`,
      });
      return { ok: true };
    } catch (err) {
      const parsed = pushErrorToast("删除分组失败", err, {
        id: `navis:ssh:group:delete:${groupId}`,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  reorderGroups: async (req) => {
    try {
      const groups = await getNavisApi().ssh.reorderGroups(req);
      set({ groups });
      return { ok: true, data: groups };
    } catch (err) {
      const parsed = pushErrorToast("分组排序保存失败", err, {
        id: "navis:ssh:group:reorder",
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  saveIdentity: async (input) => {
    try {
      const saved = await getNavisApi().ssh.saveIdentity(input);
      set((s) => ({
        identities: s.identities.some((i) => i.id === saved.id)
          ? s.identities.map((i) => (i.id === saved.id ? saved : i))
          : [...s.identities, saved],
      }));
      navisToast.success(input.id ? "凭据已更新" : "已新增 SSH 凭据", {
        id: `navis:ssh:identity:save:${saved.id}`,
        description: saved.name,
      });
      return { ok: true, data: saved };
    } catch (err) {
      const parsed = pushErrorToast("保存凭据失败", err, {
        id: `navis:ssh:identity:save:${input.id ?? "new"}`,
        meta: input.name,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  deleteIdentity: async (identityId) => {
    try {
      await getNavisApi().ssh.deleteIdentity({ identityId });
      set((s) => ({
        identities: s.identities.filter((i) => i.id !== identityId),
      }));
      navisToast.success("已删除 SSH 凭据", {
        id: `navis:ssh:identity:delete:${identityId}`,
      });
      return { ok: true };
    } catch (err) {
      const parsed = pushErrorToast("删除凭据失败", err, {
        id: `navis:ssh:identity:delete:${identityId}`,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  generateKeyPair: async (req) => {
    try {
      const res = await getNavisApi().ssh.generateKeyPair(req);
      set((s) => ({
        identities: [...s.identities, res.identity],
      }));
      navisToast.success("已生成 SSH 密钥对并加密入库", {
        id: `navis:ssh:keypair:${res.identity.id}`,
        description: `${res.identity.name} (${res.algorithm})`,
      });
      return { ok: true, data: res };
    } catch (err) {
      const parsed = pushErrorToast("生成 SSH 密钥失败", err, {
        id: "navis:ssh:keypair",
        meta: req.name,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  removeKnownHost: async (hostPort) => {
    try {
      await getNavisApi().ssh.removeKnownHost({ hostPort });
      set((s) => ({
        knownHosts: s.knownHosts.filter((k) => k.hostPort !== hostPort),
      }));
      navisToast.success("已移除信任主机指纹", {
        id: `navis:ssh:known-host:${hostPort}`,
        description: hostPort,
      });
      return { ok: true };
    } catch (err) {
      const parsed = pushErrorToast("移除主机指纹失败", err, {
        id: `navis:ssh:known-host:${hostPort}`,
        meta: hostPort,
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  rescanSshConfig: async () => {
    try {
      const hosts = await getNavisApi().ssh.rescanSshConfig();
      const sources = await getNavisApi()
        .ssh.listSshConfigSources()
        .catch(() => get().configSources);
      set({
        hosts,
        configSources: sources,
        hostStateById: deriveHostStateMap(hosts),
      });
      navisToast.success("已重新扫描 ~/.ssh/config", {
        id: "navis:ssh:config:rescan",
        description: `共发现 ${hosts.length} 台主机`,
      });
      return { ok: true, data: hosts };
    } catch (err) {
      const parsed = pushErrorToast("扫描 ~/.ssh/config 失败", err, {
        id: "navis:ssh:config:rescan",
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  importHosts: async (req) => {
    try {
      const res = await getNavisApi().ssh.importHosts(req);
      await get().refreshHosts();
      navisToast.success(`已导入 ${res.imported.length} 台 SSH 主机`, {
        id: "navis:ssh:hosts:import",
        description:
          res.skipped > 0 ? `已跳过 ${res.skipped} 条重复项` : undefined,
      });
      return { ok: true, data: res };
    } catch (err) {
      const parsed = pushErrorToast("导入 SSH 主机失败", err, {
        id: "navis:ssh:hosts:import",
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  exportHosts: async (req) => {
    try {
      const res = await getNavisApi().ssh.exportHosts(req);
      navisToast.success(`已导出 ${res.hostCount} 台主机配置（已自动脱敏凭据）`, {
        id: "navis:ssh:hosts:export",
      });
      return { ok: true, data: res };
    } catch (err) {
      const parsed = pushErrorToast("导出 SSH 主机失败", err, {
        id: "navis:ssh:hosts:export",
      });
      return { ok: false, error: parsed.message, parsedError: parsed };
    }
  },

  syncCoworkContext: async (ctx) => {
    try {
      const tab = get().openTabs.find((t) => t.tabId === get().activeTabId);
      const host = tab
        ? get().hosts.find((h) => h.id === tab.hostId)
        : undefined;
      await getNavisApi().ssh.syncCoworkContext({
        hostId: ctx?.hostId ?? host?.id,
        hostAlias: ctx?.hostAlias ?? host?.title,
        hostAddr:
          ctx?.hostAddr ?? (host ? `${host.host}:${host.port}` : undefined),
        username: ctx?.username ?? host?.username,
        envTag: ctx?.envTag ?? host?.envTag,
        currentCwd: ctx?.currentCwd ?? tab?.cwd,
        selectedFilePath: ctx?.selectedFilePath,
        sessionId: ctx?.sessionId ?? useAppStore.getState().activeSessionId ?? undefined,
      });
    } catch {
      // non-fatal background sync
    }
  },

  sendToCoworkDiagnosis: async (req) => {
    const host = get().hosts.find((h) => h.id === req.hostId);
    const alias = req.hostAlias ?? host?.title ?? req.hostId;
    const toastId = `navis:ssh:diagnose:${req.hostId}`;
    navisToast.loading("正在发送至 Cowork AI 诊断…", {
      id: toastId,
      description: alias,
    });
    const appStore = useAppStore.getState();
    const mode = req.mode ?? "new_session";
    const resolvedSessionId =
      mode === "current_session"
        ? (req.sessionId ?? appStore.activeSessionId ?? undefined)
        : undefined;

    try {
      const result = await getNavisApi().ssh.sendToCoworkDiagnosis({
        ...req,
        hostAlias: alias,
        mode,
        sessionId: resolvedSessionId,
      });
      if (result.ok && result.sessionId) {
        const activeTab = get().openTabs.find(
          (t) => t.tabId === get().activeTabId && t.hostId === req.hostId,
        );
        const returnRef: SshReturnRef = {
          hostId: req.hostId,
          hostAlias: alias,
          tabId: activeTab?.tabId,
          cwd: req.currentCwd ?? activeTab?.cwd,
        };
        set((s) => {
          const updated = capReturnRefs({
            ...s.sshReturnRefBySessionId,
            [result.sessionId]: returnRef,
          });
          writeJsonStorage(SSH_RETURN_REFS_KEY, updated);
          return { sshReturnRefBySessionId: updated };
        });
        appStore.setActiveView("cowork");
        await appStore.selectSession(result.sessionId);
        navisToast.success("已发送至 Cowork AI 诊断", {
          id: toastId,
          description: alias,
        });
        return result;
      }
      const parsed = parseSshError(result.error || "发起诊断失败");
      navisToast.error("发起诊断失败", {
        id: toastId,
        description: result.error || parsed.message,
      });
      return { ...result, parsedError: parsed };
    } catch (err) {
      const parsed = parseSshError(err);
      navisToast.error(parsed.title, {
        id: toastId,
        description: parsed.message,
      });
      return {
        ok: false,
        sessionId: "",
        error: parsed.message,
        parsedError: parsed,
      };
    }
  },

  returnToSshFromSession: async (sessionId) => {
    const ref = get().sshReturnRefBySessionId[sessionId];
    if (!ref) return;

    useAppStore.getState().setActiveView("ssh");
    if (!get().initialized) {
      await get().bootstrap();
    }

    if (ref.tabId && get().openTabs.some((t) => t.tabId === ref.tabId)) {
      set({ activeTabId: ref.tabId, workspaceMode: "workspace" });
      return;
    }

    const opened = get().openHostTerminal(ref.hostId, {
      initialCwd: ref.cwd,
    });
    if (!opened) {
      set({ workspaceMode: "home" });
    }
  },
}));

export function resetSshStoreForTests(): void {
  hostStateUnsubscribe?.();
  hostStateUnsubscribe = null;
  wsStateUnsubscribe?.();
  wsStateUnsubscribe = null;
  wsBackpressureUnsubscribe?.();
  wsBackpressureUnsubscribe = null;
  hostKeyPromptUnsubscribe?.();
  hostKeyPromptUnsubscribe = null;
  auth2faPromptUnsubscribe?.();
  auth2faPromptUnsubscribe = null;
  bootstrapInFlight = null;
  useSshStore.setState({
    ...INITIAL_STATE,
    sshReturnRefBySessionId: {},
  });
}
