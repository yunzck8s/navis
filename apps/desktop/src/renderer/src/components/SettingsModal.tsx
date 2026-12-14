import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowLeft,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  GitBranch,
  HardDrive,
  KeyRound,
  Palette,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Router,
  Search,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Table2,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type {
  CliAuthState,
  FetchProfileModelsResult,
  ModelCapabilitySpec,
  ModelProfile,
  TestModelProfileResult,
} from "@navis/ipc-contract";
import {
  formatContextWindow,
  getConfiguredProfiles,
  getEnabledModelsForProfile,
  getModelSpecForProfile,
  getProfileBadge,
  getProfileDescription,
  getProfileDisplayName,
  getProtocolLabel,
  getTrackLabel,
  PERMISSION_MODE_OPTIONS,
  PROVIDER_REGION_ENDPOINTS,
} from "../lib/modelConfig";
import { formatBytes } from "../lib/utils";
import { useAppStore, type SettingsTab } from "../store/useAppStore";
import { AgentRoutingTab } from "./AgentRoutingTab";
import { ModelSpecsTable } from "./ModelSpecsTable";

type EditableProtocol = "anthropic" | "openai-chat" | "openai-responses";

const EDITABLE_PROTOCOL_OPTIONS: Array<{
  value: EditableProtocol;
  label: string;
}> = [
  { value: "anthropic", label: "Anthropic 协议" },
  { value: "openai-chat", label: "OpenAI Chat 兼容" },
  { value: "openai-responses", label: "OpenAI Responses" },
];

function toEditableProtocol(
  protocol: ModelProfile["protocol"],
): EditableProtocol {
  return protocol === "cli-native" ? "anthropic" : protocol;
}

function inferProtocolFromBaseUrl(
  rawUrl: string,
  current: EditableProtocol,
): EditableProtocol {
  const norm = rawUrl.trim().replace(/\/+$/, "").toLowerCase();
  if (norm.endsWith("/anthropic") || norm.endsWith("/anthropic/v1")) {
    return "anthropic";
  }
  if (norm.endsWith("/v1") && current === "anthropic") {
    return "openai-chat";
  }
  return current;
}

function localizeCliNote(
  provider: "claude" | "codex",
  state?: CliAuthState,
): string {
  if (!state) return "正在检测本机 CLI 登录状态…";
  if (state.authenticated) {
    return provider === "claude"
      ? "已检测到本机 Claude Code CLI 有效登录态，可直接用于对话。"
      : "已检测到本机 Codex CLI 有效登录态，可直接用于对话。";
  }
  if (state.installed) {
    return provider === "claude"
      ? "已安装 Claude Code CLI，请在终端执行 `claude /login` 完成官方订阅授权。"
      : "已安装 Codex CLI，请在终端执行 `codex login` 完成 ChatGPT 官方授权。";
  }
  return provider === "claude"
    ? "尚未检测到 Claude Code CLI，可通过 `npm install -g @anthropic-ai/claude-code` 安装。"
    : "尚未检测到 OpenAI Codex CLI，可通过 `npm install -g @openai/codex` 安装。";
}

function localizeVmHint(detail?: string, fallback = "由 Navis 自动托管运行环境"): string {
  if (!detail) return fallback;
  // Preserve already-Chinese strings from backend-ux; cleanly translate common pre-merge English strings
  if (/[\u4e00-\u9fa5]/.test(detail)) return detail;
  const lower = detail.toLowerCase();
  if (lower.includes("vmcompute") && lower.includes("running")) {
    return "Hyper-V 虚拟化服务运行正常";
  }
  if (lower.includes("standby")) return "守护服务待机中";
  if (lower.includes("not connected") || lower.includes("disconnected")) {
    return "未连接";
  }
  if (lower.includes("unavailable") || lower.includes("not found")) {
    return "当前不可用";
  }
  if (lower.includes("preview")) return "当前为预览模式";
  if (lower.includes("local execution") || lower.includes("start navis-cowork-svc")) {
    return "未检测到运行中的 Micro-VM 守护服务，当前由隔离工作区自动透明托管。";
  }
  return detail;
}

const SHORTCUTS = [
  { keys: "Ctrl + N", label: "新建任务" },
  { keys: "Ctrl + K", label: "全局搜索与命令面板" },
  { keys: "Ctrl + B", label: "收起 / 展开侧边栏" },
  { keys: "Ctrl + ,", label: "打开设置" },
  { keys: "Enter", label: "发送消息" },
  { keys: "Shift + Enter", label: "输入框换行" },
];

const SETTINGS_NAV: Array<{
  id: SettingsTab;
  label: string;
  icon: typeof KeyRound;
}> = [
  { id: "models", label: "模型与订阅", icon: KeyRound },
  { id: "agents", label: "Agent 调度", icon: GitBranch },
  { id: "general", label: "外观与通用", icon: Palette },
  { id: "advanced", label: "高级", icon: Sliders },
];

const SETTINGS_SEARCH_INDEX: Array<{
  id: string;
  tab: SettingsTab;
  title: string;
  keywords: string;
}> = [
  {
    id: "enabled-models",
    tab: "models",
    title: "已启用模型与能力表",
    keywords: "models enabled active 模型 已启用 上下文 能力",
  },
  {
    id: "official-subs",
    tab: "models",
    title: "官方订阅（Claude / Codex CLI）",
    keywords: "claude codex oauth cli 订阅 登录",
  },
  {
    id: "api-templates",
    tab: "models",
    title: "API 密钥与编程套餐模板（DeepSeek / Kimi / GLM / MiniMax）",
    keywords: "api key deepseek kimi glm qwen minimax openrouter ollama",
  },
  {
    id: "agent-routing",
    tab: "agents",
    title: "主 / 子 Agent 模型分层调度",
    keywords: "subagent agent explore plan review 子agent 调度 分层",
  },
  {
    id: "theme-appearance",
    tab: "general",
    title: "界面主题（暖炭曜石 / 象牙纸韵）",
    keywords: "theme dark light 主题 外观 深色 浅色",
  },
  {
    id: "default-permission",
    tab: "general",
    title: "新建任务默认权限模式",
    keywords: "permission ask auto-edit plan 权限 自动编辑",
  },
  {
    id: "shortcuts",
    tab: "general",
    title: "键盘快捷键",
    keywords: "shortcut ctrl+n ctrl+k 快捷键",
  },
  {
    id: "vm-diagnostics",
    tab: "advanced",
    title: "运行环境与沙箱诊断（Micro-VM）",
    keywords: "vm sandbox hyper-v 沙箱 诊断 镜像",
  },
];

export function SettingsModal() {
  const initialized = useAppStore((s) => s.initialized);
  const open = useAppStore((s) => s.settingsOpen);
  const closeSettings = useAppStore((s) => s.closeSettings);
  const settingsTab = useAppStore((s) => s.settingsTab);
  const setSettingsTab = useAppStore((s) => s.setSettingsTab);
  const prewarmSettings = useAppStore((s) => s.prewarmSettings);

  const profiles = useAppStore((s) => s.profiles);
  const authStatus = useAppStore((s) => s.authStatus);
  const agentModelConfig = useAppStore((s) => s.agentModelConfig);
  const activeSession = useAppStore((s) => s.activeSession);
  const thinkingEnabled = useAppStore((s) => s.thinkingEnabled);
  const thinkingEffort = useAppStore((s) => s.thinkingEffort);
  const usageSummary = useAppStore((s) => s.usageSummary);
  const vmStatus = useAppStore((s) => s.vmStatus);
  const theme = useAppStore((s) => s.theme);
  const defaultPermissionMode = useAppStore((s) => s.defaultPermissionMode);

  const setTheme = useAppStore((s) => s.setTheme);
  const setDefaultPermissionMode = useAppStore(
    (s) => s.setDefaultPermissionMode,
  );
  const refreshModelsAndAuth = useAppStore((s) => s.refreshModelsAndAuth);
  const saveModelProfile = useAppStore((s) => s.saveModelProfile);
  const deleteModelProfile = useAppStore((s) => s.deleteModelProfile);
  const testModelProfile = useAppStore((s) => s.testModelProfile);
  const fetchProfileModels = useAppStore((s) => s.fetchProfileModels);
  const saveAgentModelConfig = useAppStore((s) => s.saveAgentModelConfig);
  const triggerOfficialLogin = useAppStore((s) => s.triggerOfficialLogin);
  const refreshVmStatus = useAppStore((s) => s.refreshVmStatus);
  const startVm = useAppStore((s) => s.startVm);
  const stopVm = useAppStore((s) => s.stopVm);

  // Edit state for an existing configured profile
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBaseUrl, setEditBaseUrl] = useState("");
  const [editProtocol, setEditProtocol] =
    useState<EditableProtocol>("anthropic");
  const [editModel, setEditModel] = useState("");
  const [editApiKey, setEditApiKey] = useState("");
  const [editSpecs, setEditSpecs] = useState<ModelCapabilitySpec[] | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [expandedSpecsId, setExpandedSpecsId] = useState<string | null>(null);

  // Connectivity test & dynamic model fetch results keyed by profile ID
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, TestModelProfileResult>
  >({});
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [fetchResults, setFetchResults] = useState<
    Record<string, FetchProfileModelsResult>
  >({});

  // Template setup form state (for unconfigured API Key / Coding Plan presets)
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(
    null,
  );
  const [tplBaseUrl, setTplBaseUrl] = useState("");
  const [tplProtocol, setTplProtocol] =
    useState<EditableProtocol>("anthropic");
  const [tplModel, setTplModel] = useState("");
  const [tplApiKey, setTplApiKey] = useState("");
  const [tplSaving, setTplSaving] = useState(false);
  const [tplFetching, setTplFetching] = useState(false);
  const [tplFetchedSpecs, setTplFetchedSpecs] = useState<
    ModelCapabilitySpec[] | null
  >(null);
  const [tplFetchResult, setTplFetchResult] =
    useState<FetchProfileModelsResult | null>(null);

  // Custom External Gateway form
  const [showGatewayForm, setShowGatewayForm] = useState(false);
  const [gwName, setGwName] = useState("");
  const [gwUrl, setGwUrl] = useState("http://127.0.0.1:4000");
  const [gwModel, setGwModel] = useState("claude-sonnet-4-5");
  const [gwProtocol, setGwProtocol] = useState<
    "anthropic" | "openai-chat" | "openai-responses"
  >("anthropic");
  const [gwKey, setGwKey] = useState("");
  const [gwSaving, setGwSaving] = useState(false);

  // Add-Provider subview toggle in "models" tab (default false: show only configured providers)
  const [showAddProvider, setShowAddProvider] = useState(false);

  // Search, Settle Slot & scroll sync
  const [settingsSearch, setSettingsSearch] = useState("");
  const [highlightedAnchor, setHighlightedAnchor] = useState<string | null>(null);
  const [settleTimedOut, setSettleTimedOut] = useState(false);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [refreshingVm, setRefreshingVm] = useState(false);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setShowAddProvider(false);
      setEditingId(null);
      setSelectedTemplateId(null);
      setShowGatewayForm(false);
      setSettingsSearch("");
      setHighlightedAnchor(null);
      setSettleTimedOut(false);
      return;
    }
    prewarmSettings();
  }, [open, prewarmSettings]);

  useEffect(() => {
    if (settingsTab !== "models") {
      setShowAddProvider(false);
    }
  }, [settingsTab]);

  // 500ms Settle Slot threshold: avoid skeleton flash on fast startup (<500ms)
  useEffect(() => {
    if (!open || initialized) {
      setSettleTimedOut(false);
      return;
    }
    const timer = setTimeout(() => setSettleTimedOut(true), 500);
    return () => clearTimeout(timer);
  }, [open, initialized]);

  // Reset scrollTop on tab change
  useEffect(() => {
    if (bodyScrollRef.current && !highlightedAnchor) {
      bodyScrollRef.current.scrollTop = 0;
    }
  }, [settingsTab, highlightedAnchor]);

  // Ctrl+F focuses Settings search inside open dialog
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const searchMatches = useMemo(() => {
    const q = settingsSearch.trim().toLowerCase();
    if (!q) return [];
    return SETTINGS_SEARCH_INDEX.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q),
    );
  }, [settingsSearch]);

  const jumpToAnchor = (tab: SettingsTab, anchorId: string) => {
    setSettingsTab(tab);
    if (tab === "models") {
      setShowAddProvider(
        anchorId === "official-subs" || anchorId === "api-templates",
      );
    }
    setSettingsSearch("");
    setHighlightedAnchor(anchorId);
    requestAnimationFrame(() => {
      const target = document.getElementById(`settings-anchor-${anchorId}`);
      target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    });
    setTimeout(() => {
      setHighlightedAnchor((cur) => (cur === anchorId ? null : cur));
    }, 2000);
  };

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles, authStatus),
    [profiles, authStatus],
  );
  const configuredIds = useMemo(
    () => new Set(configuredProfiles.map((p) => p.id)),
    [configuredProfiles],
  );

  const unconfiguredApiTemplates = useMemo(
    () =>
      profiles.filter(
        (p) => p.track === "api-key" && !configuredIds.has(p.id),
      ),
    [profiles, configuredIds],
  );

  const selectedTemplate = useMemo(
    () =>
      unconfiguredApiTemplates.find((p) => p.id === selectedTemplateId) ?? null,
    [unconfiguredApiTemplates, selectedTemplateId],
  );

  const claudeSubProfile = profiles.find((p) => p.id === "claude-subscription");
  const codexSubProfile = profiles.find(
    (p) => p.id === "chatgpt-codex-subscription",
  );
  const activeMainProfile =
    configuredProfiles.find((p) => p.id === activeSession?.profileId) ??
    configuredProfiles[0] ??
    null;
  const activeMainModelId =
    activeSession?.model || activeMainProfile?.model || "";

  if (!open) return null;

  const resolveInitialSpecs = (p: ModelProfile): ModelCapabilitySpec[] => {
    if (p.modelSpecs && p.modelSpecs.length > 0) return p.modelSpecs;
    return getEnabledModelsForProfile(p).map((m) => getModelSpecForProfile(p, m));
  };

  const openEditForm = (p: ModelProfile) => {
    setEditingId(p.id);
    setEditBaseUrl(p.baseUrl);
    setEditProtocol(toEditableProtocol(p.protocol));
    setEditModel(p.model);
    setEditApiKey("");
    setEditSpecs(resolveInitialSpecs(p));
    setExpandedSpecsId(null);
  };

  const handleSaveEdit = async (p: ModelProfile) => {
    setSavingId(p.id);
    try {
      const nextSpecs = editSpecs ?? p.modelSpecs;
      const enabledIds = nextSpecs
        ?.filter((s) => s.enabled !== false)
        .map((s) => s.id);
      const nextModel = editModel.trim() || p.model;
      await saveModelProfile({
        id: p.id,
        name: p.name,
        track: p.track,
        provider: p.provider,
        harness: p.harness,
        protocol: editProtocol,
        baseUrl: editBaseUrl.trim(),
        model: nextModel,
        availableModels:
          enabledIds && enabledIds.length > 0 ? enabledIds : p.availableModels,
        modelSpecs: nextSpecs,
        authHeader: p.authHeader,
        apiKey: editApiKey.trim() || undefined,
        description: p.description,
        codingPlanTag: p.codingPlanTag,
      });
      setEditingId(null);
      setEditApiKey("");
      setEditSpecs(null);
    } finally {
      setSavingId(null);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const res = await testModelProfile(id);
      setTestResults((prev) => ({ ...prev, [id]: res }));
    } finally {
      setTestingId(null);
    }
  };

  const handleFetchModels = async (p: ModelProfile) => {
    setFetchingId(p.id);
    try {
      const res = await fetchProfileModels({
        id: p.id,
        track: p.track,
        harness: p.harness,
        provider: p.provider,
        protocol: editingId === p.id ? editProtocol : p.protocol,
        authHeader: p.authHeader,
        ...(editingId === p.id && editBaseUrl.trim()
          ? { baseUrl: editBaseUrl.trim() }
          : {}),
        ...(editingId === p.id && editApiKey.trim()
          ? { apiKey: editApiKey.trim() }
          : {}),
        persist: true,
      });
      setFetchResults((prev) => ({ ...prev, [p.id]: res }));
      if (res.ok && res.models.length > 0) {
        if (editingId === p.id) {
          setEditSpecs(res.models);
          if (!res.models.some((m) => m.id === editModel)) {
            setEditModel(res.models[0].id);
          }
        } else {
          setExpandedSpecsId(p.id);
        }
      }
    } finally {
      setFetchingId(null);
    }
  };

  const handleOpenTemplate = (p: ModelProfile) => {
    if (selectedTemplateId === p.id) {
      setSelectedTemplateId(null);
      return;
    }
    setSelectedTemplateId(p.id);
    setTplBaseUrl(p.baseUrl);
    setTplProtocol(toEditableProtocol(p.protocol));
    setTplModel(p.model);
    setTplApiKey("");
    setTplFetchedSpecs(resolveInitialSpecs(p));
    setTplFetchResult(null);
  };

  const handleFetchTemplateModels = async () => {
    if (!selectedTemplate) return;
    setTplFetching(true);
    try {
      const res = await fetchProfileModels({
        id: selectedTemplate.id,
        track: selectedTemplate.track,
        harness: selectedTemplate.harness,
        provider: selectedTemplate.provider,
        protocol: tplProtocol,
        authHeader: selectedTemplate.authHeader,
        baseUrl: tplBaseUrl.trim() || selectedTemplate.baseUrl,
        apiKey: tplApiKey.trim() || undefined,
        persist: false,
      });
      setTplFetchResult(res);
      if (res.ok && res.models.length > 0) {
        setTplFetchedSpecs(res.models);
        if (!res.models.some((m) => m.id === tplModel)) {
          setTplModel(res.models[0].id);
        }
      }
    } finally {
      setTplFetching(false);
    }
  };

  const handleSaveTemplate = async () => {
    if (!selectedTemplate) return;
    if (selectedTemplate.authHeader !== "none" && !tplApiKey.trim()) return;
    setTplSaving(true);
    try {
      const specs = tplFetchedSpecs ?? selectedTemplate.modelSpecs;
      const enabledIds = specs
        ?.filter((s) => s.enabled !== false)
        .map((s) => s.id);
      await saveModelProfile({
        id: selectedTemplate.id,
        name: selectedTemplate.name,
        track: selectedTemplate.track,
        provider: selectedTemplate.provider,
        harness: selectedTemplate.harness,
        protocol: tplProtocol,
        baseUrl: tplBaseUrl.trim() || selectedTemplate.baseUrl,
        model: tplModel.trim() || selectedTemplate.model,
        availableModels:
          enabledIds && enabledIds.length > 0
            ? enabledIds
            : selectedTemplate.availableModels,
        modelSpecs: specs,
        syncedAt: tplFetchResult?.syncedAt,
        authHeader: selectedTemplate.authHeader,
        apiKey: tplApiKey.trim() || undefined,
        description: selectedTemplate.description,
        codingPlanTag: selectedTemplate.codingPlanTag,
      });
      setSelectedTemplateId(null);
      setTplApiKey("");
      setTplFetchedSpecs(null);
      setTplFetchResult(null);
      setShowAddProvider(false);
    } finally {
      setTplSaving(false);
    }
  };

  const handleReenableSubscription = async (p: ModelProfile) => {
    setSavingId(p.id);
    try {
      await saveModelProfile({
        id: p.id,
        name: p.name,
        track: "subscription",
        provider: p.provider,
        harness: p.harness,
        protocol: p.protocol,
        baseUrl: p.baseUrl,
        model: p.model,
        availableModels: p.availableModels,
        authHeader: p.authHeader,
        description: p.description,
      });
      setShowAddProvider(false);
    } finally {
      setSavingId(null);
    }
  };

  const handleAddGateway = async () => {
    if (!gwName.trim() || !gwUrl.trim()) return;
    setGwSaving(true);
    try {
      await saveModelProfile({
        name: gwName.trim(),
        track: "external-gateway",
        provider: "custom-gateway",
        harness: gwProtocol === "anthropic" ? "claude" : "codex",
        protocol: gwProtocol,
        baseUrl: gwUrl.trim(),
        model: gwModel.trim() || "claude-sonnet-4-5",
        authHeader: gwKey.trim() ? "bearer" : "none",
        apiKey: gwKey.trim() || undefined,
        description: "自定义外部聚合网关",
      });
      setGwName("");
      setGwKey("");
      setShowGatewayForm(false);
      setShowAddProvider(false);
    } finally {
      setGwSaving(false);
    }
  };

  const isVmActive = Boolean(vmStatus?.vmRunning && vmStatus?.guestConnected);

  const handleRefreshModels = async () => {
    setRefreshingModels(true);
    try {
      await refreshModelsAndAuth();
    } finally {
      setRefreshingModels(false);
    }
  };

  const handleRefreshVm = async () => {
    setRefreshingVm(true);
    try {
      await refreshVmStatus();
    } finally {
      setRefreshingVm(false);
    }
  };

  const waitingColdSettle = !initialized && profiles.length === 0;

  return (
    <div
      data-testid="settings-modal"
      className="cds-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={closeSettings}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        className="cds-dialog-panel flex h-[700px] max-h-[90vh] w-[94vw] max-w-[1020px] overflow-hidden rounded-[18px]"
        style={{
          backgroundColor: "var(--bg-canvas)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Navigation Rail */}
        <nav
          className="flex w-[184px] shrink-0 flex-col border-r p-3"
          style={{
            backgroundColor: "var(--bg-sidebar)",
            borderColor: "var(--border-hairline)",
          }}
          aria-label="设置分类"
        >
          <div
            className="px-2.5 pt-1 pb-2.5 text-[14px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            设置
          </div>

          {/* Settings Search (Ctrl+F) */}
          <div className="relative mb-2.5">
            <Search
              className="pointer-events-none absolute top-2.5 left-2.5 size-3.5"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              ref={searchInputRef}
              type="text"
              value={settingsSearch}
              onChange={(e) => setSettingsSearch(e.target.value)}
              placeholder="搜索设置 (Ctrl+F)"
              aria-label="搜索设置项"
              className="h-8 w-full rounded-lg pr-2 pl-8 text-[12px] outline-none"
              style={{
                backgroundColor: "var(--bg-elevated)",
                boxShadow: "inset 0 0 0 1px var(--border-hairline)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <div className="space-y-0.5">
            {SETTINGS_NAV.map((item) => {
              const Icon = item.icon;
              const active = settingsTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSettingsTab(item.id)}
                  data-testid={`settings-tab-${item.id}`}
                  className="cds-ghost-btn flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px]"
                  style={
                    active
                      ? {
                          backgroundColor: "var(--bg-active)",
                          color: "var(--text-primary)",
                          fontWeight: 500,
                        }
                      : { color: "var(--text-secondary)" }
                  }
                >
                  <Icon className="size-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Right Content Pane */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top bar with contextual Add Provider CTA and close button */}
          <div
            className="flex h-12 shrink-0 items-center justify-between border-b px-6"
            style={{ borderColor: "var(--border-hairline)" }}
          >
            <div className="flex items-center gap-2.5">
              {settingsTab === "models" && showAddProvider && (
                <button
                  type="button"
                  data-testid="back-to-providers-btn"
                  onClick={() => setShowAddProvider(false)}
                  className="cds-ghost-btn flex items-center gap-1 rounded-lg px-2 py-1 text-[12px]"
                  style={{
                    boxShadow: "inset 0 0 0 1px var(--border-hairline)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <ArrowLeft className="size-3.5" />
                  <span>返回</span>
                </button>
              )}
              <h2
                className="text-[14.5px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {settingsTab === "models"
                  ? showAddProvider
                    ? "添加供应商与订阅"
                    : "已添加的供应商与订阅"
                  : settingsTab === "agents"
                    ? "Agent 调度"
                    : settingsTab === "general"
                      ? "外观与通用"
                      : "高级 · 运行环境"}
              </h2>
            </div>

            <div className="flex items-center gap-2">
              {settingsTab === "models" && !showAddProvider && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleRefreshModels()}
                    disabled={refreshingModels}
                    className="cds-ghost-btn flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] whitespace-nowrap"
                    style={{
                      boxShadow: "inset 0 0 0 1px var(--border-hairline)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <RefreshCw
                      className={`size-3.5 ${refreshingModels ? "animate-spin" : ""}`}
                    />
                    <span>{refreshingModels ? "刷新中…" : "刷新状态"}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="add-provider-btn"
                    onClick={() => setShowAddProvider(true)}
                    className="navis-accent-btn flex items-center gap-1 rounded-lg px-3 py-1 text-[12px] font-medium whitespace-nowrap"
                  >
                    <Plus className="size-3.5" />
                    <span>添加供应商</span>
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={closeSettings}
                data-testid="close-settings-btn"
                className="cds-ghost-btn cds-icon-press flex size-7 items-center justify-center rounded-md"
                style={{ color: "var(--text-muted)" }}
                aria-label="关闭设置"
              >
                <X className="size-4" />
              </button>
            </div>
          </div>

          {/* Search Matches Strip */}
          {settingsSearch.trim() && (
            <div
              className="max-h-44 space-y-1 overflow-y-auto border-b px-5 py-2"
              style={{
                backgroundColor: "var(--bg-sidebar)",
                borderColor: "var(--border-hairline)",
              }}
            >
              {searchMatches.length === 0 ? (
                <div
                  className="px-2 py-1.5 text-[12px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  未找到匹配的设置项
                </div>
              ) : (
                searchMatches.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => jumpToAnchor(m.tab, m.id)}
                    className="navis-row-hover flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12px]"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <span>{m.title}</span>
                    <span
                      className="text-[11px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {SETTINGS_NAV.find((n) => n.id === m.tab)?.label}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}

          {/* Scrollable Tab Body with Settle Slot & cds-arrive */}
          <div
            ref={bodyScrollRef}
            key={settingsTab}
            className="cds-arrive min-h-0 flex-1 overflow-y-auto px-6 py-5"
          >
            {waitingColdSettle ? (
              settleTimedOut ? (
                <div className="space-y-4">
                  <div className="cds-skel h-20 w-full" />
                  <div className="cds-skel h-28 w-full" />
                  <div className="cds-skel h-24 w-full" />
                </div>
              ) : (
                <div className="h-40" aria-busy="true" />
              )
            ) : (
              <>
            {/* ============================================================ */}
            {/*  TAB 1: 模型与订阅（默认只展示已添加；右上角点击添加供应商）      */}
            {/* ============================================================ */}
            {settingsTab === "models" && !showAddProvider && (
              <div className="space-y-6">
                {/* 1. Enabled / Configured Providers Section */}
                <section
                  id="settings-anchor-enabled-models"
                  data-testid="enabled-models-section"
                  className={`space-y-3 rounded-xl transition-colors ${highlightedAnchor === "enabled-models" ? "cds-anchor-washed p-2 -m-2" : ""}`}
                >
                  <p
                    className="text-[12px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    仅以下已添加并启用的供应商与模型会出现在对话模型选择器中，可随时同步模型或编辑上下文窗口。
                  </p>

                  {configuredProfiles.length === 0 ? (
                    <div
                      className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center"
                      style={{
                        borderColor: "var(--border-default)",
                      }}
                    >
                      <p
                        className="text-[13px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        尚未启用任何模型。
                      </p>
                      <p
                        className="text-[12px]"
                        style={{ color: "var(--text-muted)" }}
                      >
                        点击右上角或下方按钮添加官方订阅、API 密钥、编程套餐或聚合网关。
                      </p>
                      <button
                        type="button"
                        onClick={() => setShowAddProvider(true)}
                        className="navis-accent-btn mt-1 inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-[12.5px] font-medium"
                      >
                        <Plus className="size-3.5" />
                        <span>添加供应商</span>
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {configuredProfiles.map((p) => {
                        const isSub = p.track === "subscription";
                        const isEditing = editingId === p.id;
                        const isExpandedSpecs = expandedSpecsId === p.id;
                        const testRes = testResults[p.id];
                        const fetchRes = fetchResults[p.id];
                        const isFetching = fetchingId === p.id;
                        const specsList = resolveInitialSpecs(p);
                        const enabledCount = specsList.filter(
                          (m) => m.enabled !== false,
                        ).length;
                        const defaultSpec = getModelSpecForProfile(p, p.model);
                        const regions = PROVIDER_REGION_ENDPOINTS[p.id];

                        return (
                          <div
                            key={p.id}
                            className="rounded-xl border p-4"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              borderColor: "var(--border-subtle)",
                            }}
                          >
                            {/* Clean two-line provider header */}
                            <div className="flex items-center justify-between gap-3">
                              <div className="flex min-w-0 items-center gap-2">
                                <span
                                  className="truncate text-[14px] font-semibold"
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  {getProfileDisplayName(p)}
                                </span>
                                <span
                                  className="shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap"
                                  style={{
                                    backgroundColor: isSub
                                      ? "var(--accent-soft)"
                                      : "var(--bg-hover)",
                                    color: isSub
                                      ? "var(--accent)"
                                      : "var(--text-secondary)",
                                  }}
                                >
                                  {getTrackLabel(p.track)}
                                </span>
                                {getProfileBadge(p) && (
                                  <span
                                    className="shrink-0 rounded-md px-1.5 py-0.5 text-[10.5px] whitespace-nowrap"
                                    style={{
                                      backgroundColor: "var(--bg-hover)",
                                      color: "var(--text-muted)",
                                    }}
                                  >
                                    {getProfileBadge(p)}
                                  </span>
                                )}
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                                <button
                                  type="button"
                                  data-testid={`fetch-models-${p.id}`}
                                  onClick={() => void handleFetchModels(p)}
                                  disabled={isFetching}
                                  className="navis-row-hover flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] whitespace-nowrap"
                                  style={{
                                    borderColor: "var(--border-default)",
                                    color: "var(--accent)",
                                  }}
                                >
                                  <Download
                                    className={`size-3.5 ${isFetching ? "animate-pulse" : ""}`}
                                  />
                                  <span>
                                    {isFetching
                                      ? "同步中…"
                                      : isSub
                                        ? "同步模型"
                                        : "拉取模型"}
                                  </span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedSpecsId(isExpandedSpecs ? null : p.id)
                                  }
                                  className="navis-row-hover flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] whitespace-nowrap"
                                  style={{
                                    borderColor: "var(--border-default)",
                                    color: "var(--text-secondary)",
                                  }}
                                >
                                  <Table2 className="size-3.5" />
                                  <span>
                                    {isExpandedSpecs
                                      ? "收起能力表"
                                      : `能力表 (${enabledCount})`}
                                  </span>
                                </button>

                                {!isSub && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => void handleTest(p.id)}
                                      disabled={testingId === p.id}
                                      className="navis-row-hover flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] whitespace-nowrap"
                                      style={{
                                        borderColor: "var(--border-default)",
                                        color: "var(--text-secondary)",
                                      }}
                                    >
                                      <Activity className="size-3.5" />
                                      <span>
                                        {testingId === p.id ? "测试中…" : "测试"}
                                      </span>
                                    </button>

                                    <button
                                      type="button"
                                      onClick={() =>
                                        isEditing
                                          ? setEditingId(null)
                                          : openEditForm(p)
                                      }
                                      className="navis-row-hover flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] whitespace-nowrap"
                                      style={{
                                        borderColor: "var(--border-default)",
                                        color: "var(--text-secondary)",
                                      }}
                                    >
                                      <Pencil className="size-3" />
                                      <span>编辑</span>
                                    </button>
                                  </>
                                )}

                                <button
                                  type="button"
                                  onClick={() => void deleteModelProfile(p.id)}
                                  title={isSub ? "停用该官方订阅" : "移除该供应商"}
                                  aria-label={isSub ? "停用" : "移除"}
                                  className="flex size-7 items-center justify-center rounded-lg border transition-colors hover:bg-red-500/10"
                                  style={{
                                    borderColor: "var(--border-subtle)",
                                    color: "var(--danger)",
                                  }}
                                >
                                  <Trash2 className="size-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* Line 2: full-width clean metadata strip */}
                            <div
                              className="mt-1.5 flex items-center gap-2 font-mono text-[11.5px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              <span
                                className="shrink-0"
                                style={{ color: "var(--text-secondary)" }}
                              >
                                {p.model}
                              </span>
                              <span className="shrink-0">·</span>
                              <span className="shrink-0">
                                {formatContextWindow(defaultSpec.maxContextSize)}
                              </span>
                              {!isSub && (
                                <>
                                  <span className="shrink-0">·</span>
                                  <span className="shrink-0">
                                    {getProtocolLabel(p.protocol)}
                                  </span>
                                </>
                              )}
                              {p.baseUrl && (
                                <>
                                  <span className="shrink-0">·</span>
                                  <span className="min-w-0 truncate">{p.baseUrl}</span>
                                </>
                              )}
                            </div>

                            {fetchRes && (
                              <div
                                className="mt-2.5 flex items-center gap-1.5 text-[12px]"
                                style={{
                                  color: fetchRes.ok
                                    ? "var(--success)"
                                    : "var(--danger)",
                                }}
                              >
                                {fetchRes.ok ? (
                                  <CheckCircle2 className="size-3.5 shrink-0" />
                                ) : (
                                  <XCircle className="size-3.5 shrink-0" />
                                )}
                                <span>{fetchRes.message}</span>
                              </div>
                            )}

                            {testRes && (
                              <div
                                className="mt-2 flex items-center gap-1.5 text-[12px]"
                                style={{
                                  color: testRes.ok
                                    ? "var(--success)"
                                    : "var(--danger)",
                                }}
                              >
                                {testRes.ok ? (
                                  <CheckCircle2 className="size-3.5 shrink-0" />
                                ) : (
                                  <XCircle className="size-3.5 shrink-0" />
                                )}
                                <span>
                                  {testRes.ok ? "连通正常" : "连通失败"}
                                  {testRes.message &&
                                  testRes.message.toUpperCase() !== "OK"
                                    ? `：${testRes.message}`
                                    : ""}
                                  （{testRes.latencyMs}ms）
                                </span>
                              </div>
                            )}

                            {isExpandedSpecs && !isEditing && (
                              <div className="mt-3">
                                <ModelSpecsTable
                                  specs={specsList}
                                  defaultModel={p.model}
                                  onChangeSpecs={(nextSpecs) => {
                                    const enabledIds = nextSpecs
                                      .filter((s) => s.enabled !== false)
                                      .map((s) => s.id);
                                    void saveModelProfile({
                                      id: p.id,
                                      name: p.name,
                                      track: p.track,
                                      provider: p.provider,
                                      harness: p.harness,
                                      protocol: p.protocol,
                                      baseUrl: p.baseUrl,
                                      model: p.model,
                                      availableModels:
                                        enabledIds.length > 0
                                          ? enabledIds
                                          : p.availableModels,
                                      modelSpecs: nextSpecs,
                                      authHeader: p.authHeader,
                                      description: p.description,
                                      codingPlanTag: p.codingPlanTag,
                                    });
                                  }}
                                  onChangeDefaultModel={(nextDefault) => {
                                    void saveModelProfile({
                                      id: p.id,
                                      name: p.name,
                                      track: p.track,
                                      provider: p.provider,
                                      harness: p.harness,
                                      protocol: p.protocol,
                                      baseUrl: p.baseUrl,
                                      model: nextDefault,
                                      availableModels: p.availableModels,
                                      modelSpecs: specsList,
                                      authHeader: p.authHeader,
                                      description: p.description,
                                      codingPlanTag: p.codingPlanTag,
                                    });
                                  }}
                                />
                              </div>
                            )}

                            {isEditing && (
                              <div
                                className="mt-3 space-y-3 border-t pt-3"
                                style={{ borderColor: "var(--border-hairline)" }}
                              >
                                {regions && regions.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span
                                      className="text-[11px]"
                                      style={{ color: "var(--text-muted)" }}
                                    >
                                      区域节点：
                                    </span>
                                    {regions.map((rg) => {
                                      const active = editBaseUrl.trim() === rg.baseUrl;
                                      return (
                                        <button
                                          key={rg.id}
                                          type="button"
                                          onClick={() => {
                                            setEditBaseUrl(rg.baseUrl);
                                            setEditProtocol((cur) =>
                                              inferProtocolFromBaseUrl(
                                                rg.baseUrl,
                                                cur,
                                              ),
                                            );
                                          }}
                                          className="rounded-md px-2 py-0.5 text-[11px] transition-colors"
                                          style={{
                                            boxShadow: active
                                              ? "inset 0 0 0 1px var(--accent)"
                                              : "inset 0 0 0 1px var(--border-hairline)",
                                            backgroundColor: active
                                              ? "var(--accent-soft)"
                                              : "transparent",
                                            color: active
                                              ? "var(--accent)"
                                              : "var(--text-secondary)",
                                          }}
                                        >
                                          {rg.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}

                                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                  <div>
                                    <label
                                      className="mb-1 block text-[11px]"
                                      style={{ color: "var(--text-muted)" }}
                                    >
                                      接口地址（Base URL）
                                    </label>
                                    <input
                                      type="text"
                                      data-testid={`edit-baseurl-input-${p.id}`}
                                      value={editBaseUrl}
                                      onChange={(e) => {
                                        const nextUrl = e.target.value;
                                        setEditBaseUrl(nextUrl);
                                        setEditProtocol((cur) =>
                                          inferProtocolFromBaseUrl(nextUrl, cur),
                                        );
                                      }}
                                      className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none select-text"
                                      style={{
                                        backgroundColor: "var(--bg-canvas)",
                                        borderColor: "var(--border-default)",
                                        color: "var(--text-primary)",
                                      }}
                                    />
                                  </div>
                                  <div>
                                    <label
                                      className="mb-1 block text-[11px]"
                                      style={{ color: "var(--text-muted)" }}
                                    >
                                      接口协议
                                    </label>
                                    <select
                                      data-testid={`edit-protocol-select-${p.id}`}
                                      value={editProtocol}
                                      onChange={(e) =>
                                        setEditProtocol(
                                          e.target.value as EditableProtocol,
                                        )
                                      }
                                      className="w-full rounded-lg border px-2.5 py-1.5 text-[12px] outline-none"
                                      style={{
                                        backgroundColor: "var(--bg-canvas)",
                                        borderColor: "var(--border-default)",
                                        color: "var(--text-primary)",
                                      }}
                                    >
                                      {EDITABLE_PROTOCOL_OPTIONS.map((opt) => (
                                        <option
                                          key={opt.value}
                                          value={opt.value}
                                        >
                                          {opt.label}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                  <div>
                                    <label
                                      className="mb-1 block text-[11px]"
                                      style={{ color: "var(--text-muted)" }}
                                    >
                                      默认模型
                                    </label>
                                    <input
                                      type="text"
                                      value={editModel}
                                      onChange={(e) =>
                                        setEditModel(e.target.value)
                                      }
                                      className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none select-text"
                                      style={{
                                        backgroundColor: "var(--bg-canvas)",
                                        borderColor: "var(--border-default)",
                                        color: "var(--text-primary)",
                                      }}
                                    />
                                  </div>
                                  <div>
                                    <label
                                      className="mb-1 block text-[11px]"
                                      style={{ color: "var(--text-muted)" }}
                                    >
                                      {p.track === "external-gateway"
                                        ? "访问令牌 Token"
                                        : "API Key"}
                                    </label>
                                    <input
                                      type="password"
                                      value={editApiKey}
                                      onChange={(e) =>
                                        setEditApiKey(e.target.value)
                                      }
                                      placeholder="留空则保持原密钥不变"
                                      className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-[12px] outline-none select-text"
                                      style={{
                                        backgroundColor: "var(--bg-canvas)",
                                        borderColor: "var(--border-default)",
                                        color: "var(--text-primary)",
                                      }}
                                    />
                                  </div>
                                </div>

                                {editSpecs && (
                                  <ModelSpecsTable
                                    specs={editSpecs}
                                    defaultModel={editModel}
                                    onChangeSpecs={setEditSpecs}
                                    onChangeDefaultModel={(id) => setEditModel(id)}
                                  />
                                )}

                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => void handleSaveEdit(p)}
                                    disabled={savingId === p.id}
                                    className="navis-accent-btn rounded-lg px-3 py-1.5 text-[12px] font-medium"
                                  >
                                    {savingId === p.id ? "保存中…" : "保存修改"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingId(null);
                                      setEditSpecs(null);
                                    }}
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
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* Lightweight Usage Summary (only when requests > 0) */}
                {usageSummary && usageSummary.totalRequests > 0 && (
                  <section className="space-y-2.5">
                    <h3
                      className="text-[13.5px] font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      用量统计
                    </h3>
                    <div
                      className="overflow-hidden rounded-xl border text-[12px]"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div
                        className="grid grid-cols-4 border-b px-3.5 py-2 font-medium"
                        style={{
                          borderColor: "var(--border-hairline)",
                          color: "var(--text-muted)",
                        }}
                      >
                        <span>模型配置</span>
                        <span className="text-right">请求次数</span>
                        <span className="text-right">Token（入 / 出）</span>
                        <span className="text-right">估算费用</span>
                      </div>
                      {usageSummary.byProfile.map((row) => (
                        <div
                          key={row.profileId}
                          className="navis-row-hover grid grid-cols-4 px-3.5 py-2"
                        >
                          <span className="truncate font-medium">
                            {row.profileName}
                          </span>
                          <span className="text-right font-mono">
                            {row.requests}
                          </span>
                          <span className="text-right font-mono">
                            {row.inputTokens.toLocaleString()} /{" "}
                            {row.outputTokens.toLocaleString()}
                          </span>
                          <span className="text-right font-mono">
                            ${row.estimatedCostUsd.toFixed(4)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}

            {/* ============================================================ */}
            {/*  TAB 1 SUBVIEW: 添加供应商与订阅（点击右上角「添加供应商」进入）  */}
            {/* ============================================================ */}
            {settingsTab === "models" && showAddProvider && (
              <div data-testid="add-provider-view" className="space-y-6">
                <section className="space-y-5">

                  {/* Track 1: Official Subscriptions */}
                  <div
                    id="settings-anchor-official-subs"
                    className={`space-y-2.5 rounded-xl ${highlightedAnchor === "official-subs" ? "cds-anchor-washed p-2 -m-2" : ""}`}
                  >
                    <div
                      className="flex items-center gap-1.5 text-[12px] font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Sparkles className="size-3.5" style={{ color: "var(--accent)" }} />
                      <span>官方订阅（复用本机 CLI 登录态，零密钥提取）</span>
                    </div>

                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {/* Claude CLI card */}
                      <div
                        className="rounded-xl border p-3.5"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="text-[13px] font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            Claude Pro / Max
                          </span>
                          <span
                            className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                            style={
                              authStatus?.claude.authenticated
                                ? claudeSubProfile?.hasApiKey === false
                                  ? {
                                      backgroundColor: "var(--bg-hover)",
                                      color: "var(--text-muted)",
                                    }
                                  : {
                                      backgroundColor: "var(--success-soft)",
                                      color: "var(--success)",
                                    }
                                : {
                                    backgroundColor: "var(--warning-soft)",
                                    color: "var(--warning)",
                                  }
                            }
                          >
                            {authStatus?.claude.authenticated
                              ? claudeSubProfile?.hasApiKey === false
                                ? "已停用"
                                : "已登录"
                              : authStatus?.claude.installed
                                ? "待登录"
                                : "未安装 CLI"}
                          </span>
                        </div>
                        <p
                          className="mt-1.5 text-[12px] leading-relaxed"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {localizeCliNote("claude", authStatus?.claude)}
                        </p>
                        {(authStatus?.claude.accountLabel ||
                          authStatus?.claude.version) && (
                          <div
                            className="mt-2 truncate font-mono text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {authStatus?.claude.accountLabel ??
                              authStatus?.claude.version}
                          </div>
                        )}
                        <div className="mt-3 flex items-center gap-2">
                          {authStatus?.claude.authenticated &&
                          claudeSubProfile?.hasApiKey === false ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handleReenableSubscription(
                                  claudeSubProfile,
                                )
                              }
                              className="navis-accent-btn rounded-lg px-3 py-1.5 text-[12px] font-medium"
                            >
                              重新启用
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void triggerOfficialLogin("claude")
                              }
                              className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px]"
                              style={{
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            >
                              <ExternalLink className="size-3.5" />
                              <span>
                                {authStatus?.claude.authenticated
                                  ? "切换账号"
                                  : "一键登录引导"}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Codex CLI card */}
                      <div
                        className="rounded-xl border p-3.5"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          borderColor: "var(--border-subtle)",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="text-[13px] font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            ChatGPT Plus / Pro（Codex）
                          </span>
                          <span
                            className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                            style={
                              authStatus?.codex.authenticated
                                ? codexSubProfile?.hasApiKey === false
                                  ? {
                                      backgroundColor: "var(--bg-hover)",
                                      color: "var(--text-muted)",
                                    }
                                  : {
                                      backgroundColor: "var(--success-soft)",
                                      color: "var(--success)",
                                    }
                                : {
                                    backgroundColor: "var(--warning-soft)",
                                    color: "var(--warning)",
                                  }
                            }
                          >
                            {authStatus?.codex.authenticated
                              ? codexSubProfile?.hasApiKey === false
                                ? "已停用"
                                : "已登录"
                              : authStatus?.codex.installed
                                ? "待登录"
                                : "未安装 CLI"}
                          </span>
                        </div>
                        <p
                          className="mt-1.5 text-[12px] leading-relaxed"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {localizeCliNote("codex", authStatus?.codex)}
                        </p>
                        {authStatus?.codex.version && (
                          <div
                            className="mt-2 truncate font-mono text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {authStatus.codex.version}
                          </div>
                        )}
                        <div className="mt-3 flex items-center gap-2">
                          {authStatus?.codex.authenticated &&
                          codexSubProfile?.hasApiKey === false ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handleReenableSubscription(codexSubProfile)
                              }
                              className="navis-accent-btn rounded-lg px-3 py-1.5 text-[12px] font-medium"
                            >
                              重新启用
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void triggerOfficialLogin("codex")}
                              className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px]"
                              style={{
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            >
                              <ExternalLink className="size-3.5" />
                              <span>
                                {authStatus?.codex.authenticated
                                  ? "切换账号"
                                  : "一键登录引导"}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Track 2: API Keys / Coding Plans Template Grid */}
                  <div
                    id="settings-anchor-api-templates"
                    className={`space-y-2.5 rounded-xl ${highlightedAnchor === "api-templates" ? "cds-anchor-washed p-2 -m-2" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div
                        className="flex items-center gap-1.5 text-[12px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <KeyRound
                          className="size-3.5"
                          style={{ color: "var(--accent)" }}
                        />
                        <span>API 密钥与编程套餐</span>
                      </div>
                      <span
                        className="flex items-center gap-1 text-[11px]"
                        style={{
                          color: authStatus?.opsDaemonConnected
                            ? "var(--success)"
                            : "var(--text-muted)",
                        }}
                      >
                        <ShieldCheck className="size-3.5" />
                        <span>
                          {authStatus?.opsDaemonConnected
                            ? "密钥受本地代理隔离保护"
                            : "密钥本地加密存储"}
                        </span>
                      </span>
                    </div>

                    {unconfiguredApiTemplates.length === 0 ? (
                      <div
                        className="rounded-xl border border-dashed px-4 py-4 text-center text-[12px]"
                        style={{
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-muted)",
                        }}
                      >
                        所有内置模型模板均已配置启用。
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {unconfiguredApiTemplates.map((tpl) => {
                          const active = selectedTemplateId === tpl.id;
                          const badge = getProfileBadge(tpl);
                          return (
                            <button
                              key={tpl.id}
                              type="button"
                              onClick={() => handleOpenTemplate(tpl)}
                              data-testid={`template-${tpl.id}`}
                              className="navis-elevated-hover flex flex-col items-start rounded-xl border p-3 text-left transition-colors"
                              style={{
                                backgroundColor: "var(--bg-elevated)",
                                borderColor: active
                                  ? "var(--accent)"
                                  : "var(--border-subtle)",
                              }}
                            >
                              <div className="flex w-full items-center justify-between gap-1">
                                <span
                                  className="truncate text-[13px] font-medium"
                                  style={{ color: "var(--text-primary)" }}
                                >
                                  {getProfileDisplayName(tpl)}
                                </span>
                                {badge && (
                                  <span
                                    className="shrink-0 rounded px-1.5 py-0.5 text-[10px]"
                                    style={{
                                      backgroundColor: "var(--accent-soft)",
                                      color: "var(--accent)",
                                    }}
                                  >
                                    {badge}
                                  </span>
                                )}
                              </div>
                              <span
                                className="mt-1 line-clamp-2 text-[11px] leading-snug"
                                style={{ color: "var(--text-muted)" }}
                              >
                                {getProfileDescription(tpl)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Focused Template Configuration Form */}
                    {selectedTemplate && (
                      <div
                        data-testid="template-config-form"
                        className="space-y-3 rounded-xl border p-4"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          borderColor: "var(--accent)",
                        }}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <div
                              className="text-[13.5px] font-semibold"
                              style={{ color: "var(--text-primary)" }}
                            >
                              配置 {getProfileDisplayName(selectedTemplate)}
                            </div>
                            <div
                              className="mt-0.5 text-[11.5px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {getProfileDescription(selectedTemplate)} ·{" "}
                              {getProtocolLabel(tplProtocol)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => setSelectedTemplateId(null)}
                            className="navis-row-hover rounded p-1"
                            style={{ color: "var(--text-muted)" }}
                            aria-label="收起配置表单"
                          >
                            <X className="size-4" />
                          </button>
                        </div>

                        {PROVIDER_REGION_ENDPOINTS[selectedTemplate.id] && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className="text-[11px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              区域端点：
                            </span>
                            {PROVIDER_REGION_ENDPOINTS[selectedTemplate.id].map(
                              (rg) => {
                                const active = tplBaseUrl.trim() === rg.baseUrl;
                                return (
                                  <button
                                    key={rg.id}
                                    type="button"
                                    onClick={() => {
                                      setTplBaseUrl(rg.baseUrl);
                                      setTplProtocol((cur) =>
                                        inferProtocolFromBaseUrl(
                                          rg.baseUrl,
                                          cur,
                                        ),
                                      );
                                    }}
                                    className="rounded-md px-2 py-0.5 text-[11px] transition-colors"
                                    style={{
                                      boxShadow: active
                                        ? "inset 0 0 0 1px var(--accent)"
                                        : "inset 0 0 0 1px var(--border-hairline)",
                                      backgroundColor: active
                                        ? "var(--accent-soft)"
                                        : "transparent",
                                      color: active
                                        ? "var(--accent)"
                                        : "var(--text-secondary)",
                                    }}
                                  >
                                    {rg.label}
                                  </button>
                                );
                              },
                            )}
                          </div>
                        )}

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div>
                            <label
                              className="mb-1 block text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              接口地址（Base URL）
                            </label>
                            <input
                              type="text"
                              value={tplBaseUrl}
                              onChange={(e) => {
                                const nextUrl = e.target.value;
                                setTplBaseUrl(nextUrl);
                                setTplProtocol((cur) =>
                                  inferProtocolFromBaseUrl(nextUrl, cur),
                                );
                              }}
                              className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text"
                              style={{
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            />
                          </div>

                          <div>
                            <label
                              className="mb-1 block text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              接口协议
                            </label>
                            <select
                              data-testid="template-protocol-select"
                              value={tplProtocol}
                              onChange={(e) =>
                                setTplProtocol(
                                  e.target.value as EditableProtocol,
                                )
                              }
                              className="w-full rounded-lg border px-3 py-1.5 text-[12px] outline-none"
                              style={{
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            >
                              {EDITABLE_PROTOCOL_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div>
                            <label
                              className="mb-1 block text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              默认模型 ID
                            </label>
                            <input
                              type="text"
                              value={tplModel}
                              onChange={(e) => setTplModel(e.target.value)}
                              className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text"
                              style={{
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            />
                          </div>
                        </div>

                        {selectedTemplate.authHeader !== "none" ? (
                          <div>
                            <label
                              className="mb-1 block text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              API Key / 订阅密钥
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="password"
                                value={tplApiKey}
                                onChange={(e) => setTplApiKey(e.target.value)}
                                placeholder="粘贴你的 API Key 或 Coding Plan Key（如 sk-...）"
                                data-testid="template-api-key-input"
                                className="min-w-[200px] flex-1 rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text"
                                style={{
                                  backgroundColor: "var(--bg-canvas)",
                                  borderColor: "var(--border-default)",
                                  color: "var(--text-primary)",
                                }}
                              />
                              <button
                                type="button"
                                data-testid="template-fetch-models-btn"
                                disabled={tplFetching || !tplApiKey.trim()}
                                onClick={() => void handleFetchTemplateModels()}
                                className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px]"
                                style={{
                                  borderColor: "var(--border-default)",
                                  color: "var(--accent)",
                                }}
                              >
                                <Download
                                  className={`size-3.5 ${tplFetching ? "animate-pulse" : ""}`}
                                />
                                <span>
                                  {tplFetching ? "探测拉取中…" : "拉取模型列表"}
                                </span>
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p
                              className="text-[12px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              本地模型服务无需 API Key，可直接拉取本地已安装的模型列表。
                            </p>
                            <button
                              type="button"
                              disabled={tplFetching}
                              onClick={() => void handleFetchTemplateModels()}
                              className="navis-row-hover flex items-center gap-1.5 rounded-lg border px-3 py-1 text-[12px]"
                              style={{
                                borderColor: "var(--border-default)",
                                color: "var(--accent)",
                              }}
                            >
                              <Download className="size-3.5" />
                              <span>{tplFetching ? "探测中…" : "拉取本地模型"}</span>
                            </button>
                          </div>
                        )}

                        {tplFetchResult && (
                          <div
                            className="flex items-center gap-1.5 text-[12px]"
                            style={{
                              color: tplFetchResult.ok
                                ? "var(--success)"
                                : "var(--danger)",
                            }}
                          >
                            {tplFetchResult.ok ? (
                              <CheckCircle2 className="size-3.5 shrink-0" />
                            ) : (
                              <XCircle className="size-3.5 shrink-0" />
                            )}
                            <span>{tplFetchResult.message}</span>
                          </div>
                        )}

                        {tplFetchedSpecs && tplFetchedSpecs.length > 0 && (
                          <ModelSpecsTable
                            specs={tplFetchedSpecs}
                            defaultModel={tplModel}
                            onChangeSpecs={setTplFetchedSpecs}
                            onChangeDefaultModel={(id) => setTplModel(id)}
                          />
                        )}

                        <div className="flex items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => void handleSaveTemplate()}
                            disabled={
                              tplSaving ||
                              (selectedTemplate.authHeader !== "none" &&
                                !tplApiKey.trim())
                            }
                            data-testid="template-save-btn"
                            className="navis-accent-btn rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium"
                          >
                            {tplSaving ? "保存中…" : "保存并启用"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedTemplateId(null)}
                            className="navis-row-hover rounded-lg border px-3 py-1.5 text-[12.5px]"
                            style={{
                              borderColor: "var(--border-default)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Track 3: External Proxy Gateway */}
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div
                        className="flex items-center gap-1.5 text-[12px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <Router
                          className="size-3.5"
                          style={{ color: "var(--accent)" }}
                        />
                        <span>外部聚合网关</span>
                      </div>
                      {!showGatewayForm && (
                        <button
                          type="button"
                          onClick={() => setShowGatewayForm(true)}
                          className="navis-row-hover flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[12px] font-medium"
                          style={{
                            borderColor: "var(--border-default)",
                            color: "var(--text-primary)",
                          }}
                        >
                          <Plus className="size-3.5" />
                          <span>添加外部网关</span>
                        </button>
                      )}
                    </div>

                    <p
                      className="text-[12px] leading-relaxed"
                      style={{ color: "var(--text-muted)" }}
                    >
                      支持接入自建的 CLIProxyAPI、LiteLLM、New API、CC Switch 等聚合代理端点。
                    </p>

                    {showGatewayForm && (
                      <div
                        className="rounded-xl border p-4"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          borderColor: "var(--border-default)",
                        }}
                      >
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <div>
                            <label
                              className="mb-1 block text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              配置名称
                            </label>
                            <input
                              type="text"
                              value={gwName}
                              onChange={(e) => setGwName(e.target.value)}
                              placeholder="例如：本机 LiteLLM 网关"
                              className="w-full rounded-lg border px-3 py-1.5 text-[12.5px] outline-none select-text"
                              style={{
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            />
                          </div>
                          <div>
                            <label
                              className="mb-1 block text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              网关地址（Base URL）
                            </label>
                            <input
                              type="text"
                              value={gwUrl}
                              onChange={(e) => setGwUrl(e.target.value)}
                              placeholder="http://127.0.0.1:4000"
                              className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text"
                              style={{
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            />
                          </div>
                          <div>
                            <label
                              className="mb-1 block text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              默认模型
                            </label>
                            <input
                              type="text"
                              value={gwModel}
                              onChange={(e) => setGwModel(e.target.value)}
                              placeholder="claude-sonnet-4-5"
                              className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text"
                              style={{
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            />
                          </div>
                          <div>
                            <label
                              className="mb-1 block text-[11.5px]"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              接口协议
                            </label>
                            <select
                              value={gwProtocol}
                              onChange={(e) =>
                                setGwProtocol(
                                  e.target.value as
                                    | "anthropic"
                                    | "openai-chat"
                                    | "openai-responses",
                                )
                              }
                              className="w-full rounded-lg border px-3 py-1.5 text-[12.5px] outline-none"
                              style={{
                                backgroundColor: "var(--bg-canvas)",
                                borderColor: "var(--border-default)",
                                color: "var(--text-primary)",
                              }}
                            >
                              {EDITABLE_PROTOCOL_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="mt-3">
                          <label
                            className="mb-1 block text-[11.5px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            访问令牌 Token（可选）
                          </label>
                          <input
                            type="password"
                            value={gwKey}
                            onChange={(e) => setGwKey(e.target.value)}
                            placeholder="虚拟密钥或访问 Token"
                            className="w-full rounded-lg border px-3 py-1.5 font-mono text-[12px] outline-none select-text"
                            style={{
                              backgroundColor: "var(--bg-canvas)",
                              borderColor: "var(--border-default)",
                              color: "var(--text-primary)",
                            }}
                          />
                        </div>

                        <div className="mt-4 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleAddGateway()}
                            disabled={
                              gwSaving || !gwName.trim() || !gwUrl.trim()
                            }
                            className="navis-accent-btn rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium"
                          >
                            {gwSaving ? "保存中…" : "保存并启用"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowGatewayForm(false)}
                            className="navis-row-hover rounded-lg border px-3 py-1.5 text-[12.5px]"
                            style={{
                              borderColor: "var(--border-default)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </section>
              </div>
            )}

            {/* ============================================================ */}
            {/*  TAB 2: Agent 调度（主 / 子 Agent 两层模型路由）              */}
            {/* ============================================================ */}
            {settingsTab === "agents" && (
              <div id="settings-anchor-agent-routing">
                <AgentRoutingTab
                  configuredProfiles={configuredProfiles}
                  activeProfile={activeMainProfile}
                  activeModelId={activeMainModelId}
                  thinkingEnabled={thinkingEnabled}
                  thinkingEffort={thinkingEffort}
                  agentModelConfig={agentModelConfig}
                  onSaveConfig={saveAgentModelConfig}
                />
              </div>
            )}

            {/* ============================================================ */}
            {/*  TAB 3: 外观与通用                                            */}
            {/* ============================================================ */}
            {settingsTab === "general" && (
              <div className="space-y-7">
                {/* Theme Selector */}
                <section
                  id="settings-anchor-theme-appearance"
                  className={`space-y-3 rounded-xl ${highlightedAnchor === "theme-appearance" ? "cds-anchor-washed p-2 -m-2" : ""}`}
                >
                  <div>
                    <h3
                      className="text-[13.5px] font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      界面主题
                    </h3>
                    <p
                      className="mt-0.5 text-[12px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      选择最舒适的阅读与工作配色方案。
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setTheme("dark")}
                      data-testid="theme-option-dark"
                      className="rounded-xl border p-3.5 text-left transition-colors"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor:
                          theme === "dark"
                            ? "var(--accent)"
                            : "var(--border-subtle)",
                      }}
                    >
                      <div className="mb-3 flex h-16 overflow-hidden rounded-lg border border-white/10">
                        <div className="w-1/3 bg-[#151514] p-2">
                          <div className="h-1.5 w-8 rounded bg-white/15" />
                          <div className="mt-1.5 h-1.5 w-10 rounded bg-white/10" />
                        </div>
                        <div className="flex flex-1 flex-col justify-between bg-[#1B1B1A] p-2">
                          <div className="h-1.5 w-14 rounded bg-white/20" />
                          <div className="flex items-center justify-between rounded bg-[#242422] px-2 py-1">
                            <div className="h-1.5 w-10 rounded bg-white/15" />
                            <div className="size-2.5 rounded-full bg-[#5B8DEF]" />
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between">
                        <div>
                          <div
                            className="text-[13px] font-medium"
                            style={{ color: "var(--text-primary)" }}
                          >
                            暖炭曜石（深色）
                          </div>
                          <div
                            className="text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            默认 · 低对比护眼深色
                          </div>
                        </div>
                        {theme === "dark" && (
                          <Check
                            className="size-4"
                            style={{ color: "var(--accent)" }}
                          />
                        )}
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setTheme("light")}
                      data-testid="theme-option-light"
                      className="rounded-xl border p-3.5 text-left transition-colors"
                      style={{
                        backgroundColor: "var(--bg-elevated)",
                        borderColor:
                          theme === "light"
                            ? "var(--accent)"
                            : "var(--border-subtle)",
                      }}
                    >
                      <div className="mb-3 flex h-16 overflow-hidden rounded-lg border border-black/10">
                        <div className="w-1/3 bg-[#F2F0E9] p-2">
                          <div className="h-1.5 w-8 rounded bg-black/15" />
                          <div className="mt-1.5 h-1.5 w-10 rounded bg-black/10" />
                        </div>
                        <div className="flex flex-1 flex-col justify-between bg-[#FAF9F5] p-2">
                          <div className="h-1.5 w-14 rounded bg-black/20" />
                          <div className="flex items-center justify-between rounded bg-white px-2 py-1 shadow-xs">
                            <div className="h-1.5 w-10 rounded bg-black/15" />
                            <div className="size-2.5 rounded-full bg-[#3B66F5]" />
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between">
                        <div>
                          <div
                            className="text-[13px] font-medium"
                            style={{ color: "var(--text-primary)" }}
                          >
                            象牙纸韵（浅色）
                          </div>
                          <div
                            className="text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            柔和米白纸张质感
                          </div>
                        </div>
                        {theme === "light" && (
                          <Check
                            className="size-4"
                            style={{ color: "var(--accent)" }}
                          />
                        )}
                      </div>
                    </button>
                  </div>
                </section>

                {/* Default Permission Mode */}
                <section
                  id="settings-anchor-default-permission"
                  className={`space-y-3 rounded-xl ${highlightedAnchor === "default-permission" ? "cds-anchor-washed p-2 -m-2" : ""}`}
                >
                  <div>
                    <h3
                      className="text-[13.5px] font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      新建任务默认权限模式
                    </h3>
                    <p
                      className="mt-0.5 text-[12px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      可在任意会话输入框右下角随时临时调整。
                    </p>
                  </div>

                  <div className="space-y-2">
                    {PERMISSION_MODE_OPTIONS.map((opt) => {
                      const active = defaultPermissionMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDefaultPermissionMode(opt.id)}
                          className="navis-elevated-hover flex w-full items-center justify-between rounded-xl border px-3.5 py-2.5 text-left"
                          style={{
                            backgroundColor: "var(--bg-elevated)",
                            borderColor: active
                              ? "var(--accent)"
                              : "var(--border-subtle)",
                          }}
                        >
                          <div>
                            <div
                              className="text-[13px] font-medium"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {opt.label}
                            </div>
                            <div
                              className="mt-0.5 text-[11.5px]"
                              style={{ color: "var(--text-muted)" }}
                            >
                              {opt.description}
                            </div>
                          </div>
                          {active && (
                            <Check
                              className="size-4 shrink-0"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Keyboard Shortcuts */}
                <section
                  id="settings-anchor-shortcuts"
                  className={`space-y-3 rounded-xl ${highlightedAnchor === "shortcuts" ? "cds-anchor-washed p-2 -m-2" : ""}`}
                >
                  <h3
                    className="text-[13.5px] font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    快捷键
                  </h3>
                  <div
                    className="rounded-xl"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      boxShadow: "inset 0 0 0 1px var(--border-hairline)",
                    }}
                  >
                    {SHORTCUTS.map((sc) => (
                      <div
                        key={sc.keys}
                        className="navis-row-hover flex items-center justify-between px-3.5 py-2.5 text-[12.5px] transition-colors"
                      >
                        <span style={{ color: "var(--text-secondary)" }}>
                          {sc.label}
                        </span>
                        <kbd
                          className="rounded-md border px-2 py-0.5 font-mono text-[11px]"
                          style={{
                            backgroundColor: "var(--bg-canvas)",
                            borderColor: "var(--border-default)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {sc.keys}
                        </kbd>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            )}

            {/* ============================================================ */}
            {/*  TAB 3: 高级（运行环境，安静收纳 VM 诊断，零打扰）              */}
            {/* ============================================================ */}
            {settingsTab === "advanced" && (
              <div
                id="settings-anchor-vm-diagnostics"
                className={`space-y-5 rounded-xl ${highlightedAnchor === "vm-diagnostics" ? "cds-anchor-washed p-2 -m-2" : ""}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3
                      className="text-[13.5px] font-semibold"
                      style={{ color: "var(--text-primary)" }}
                    >
                      运行环境与沙箱诊断
                    </h3>
                    <p
                      className="mt-0.5 text-[12px] leading-relaxed"
                      style={{ color: "var(--text-muted)" }}
                    >
                      Navis 默认自动托管沙箱运行环境：Micro-VM 就绪时自动使用内核级虚拟化隔离，未安装镜像时自动在独立隔离工作区中透明运行。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRefreshVm()}
                    disabled={refreshingVm}
                    className="cds-ghost-btn flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px]"
                    style={{
                      boxShadow: "inset 0 0 0 1px var(--border-hairline)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <RefreshCw
                      className={`size-3.5 ${refreshingVm ? "animate-spin" : ""}`}
                    />
                    <span>{refreshingVm ? "检测中…" : "重新检测"}</span>
                  </button>
                </div>

                {/* Summary Status Card */}
                {vmStatus && (
                  <div
                    className="rounded-xl border p-4"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: isVmActive
                        ? "rgba(63, 185, 132, 0.35)"
                        : "var(--border-subtle)",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span
                            className="size-2 rounded-full"
                            style={{
                              backgroundColor: isVmActive
                                ? "var(--success)"
                                : "var(--accent)",
                            }}
                          />
                          <span
                            className="text-[13.5px] font-semibold"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {isVmActive
                              ? "Micro-VM 沙箱运行中"
                              : vmStatus.serviceConnected &&
                                  vmStatus.bundleReady
                                ? "Micro-VM 沙箱已就绪"
                                : "自动沙箱托管中"}
                          </span>
                        </div>
                        <p
                          className="mt-1 text-[12px]"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {localizeVmHint(vmStatus.actionableHint)}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        {vmStatus.vmRunning ? (
                          <button
                            type="button"
                            onClick={() => void stopVm()}
                            className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors hover:bg-red-500/10"
                            style={{
                              borderColor: "var(--danger)",
                              color: "var(--danger)",
                            }}
                          >
                            <Square className="size-3" />
                            <span>停止 Micro-VM</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void startVm()}
                            disabled={
                              !vmStatus.serviceConnected ||
                              !vmStatus.bundleReady
                            }
                            className="navis-accent-btn flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-medium"
                          >
                            <Play className="size-3" />
                            <span>启动 Micro-VM</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* 3-Card Diagnostic Strip */}
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div
                    className="rounded-xl border p-3.5 text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        Hyper-V 虚拟化
                      </span>
                      {vmStatus?.hypervisorAvailable ? (
                        <CheckCircle2
                          className="size-4"
                          style={{ color: "var(--success)" }}
                        />
                      ) : (
                        <XCircle
                          className="size-4"
                          style={{ color: "var(--text-muted)" }}
                        />
                      )}
                    </div>
                    <p
                      className="mt-1.5 text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {localizeVmHint(vmStatus?.hypervisorDetail, "检测中…")}
                    </p>
                  </div>

                  <div
                    className="rounded-xl border p-3.5 text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        守护服务连接
                      </span>
                      {vmStatus?.serviceConnected ? (
                        <CheckCircle2
                          className="size-4"
                          style={{ color: "var(--success)" }}
                        />
                      ) : (
                        <XCircle
                          className="size-4"
                          style={{ color: "var(--text-muted)" }}
                        />
                      )}
                    </div>
                    <p
                      className="mt-1.5 text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {localizeVmHint(vmStatus?.serviceDetail, "未连接")}
                    </p>
                  </div>

                  <div
                    className="rounded-xl border p-3.5 text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        沙箱守护进程
                      </span>
                      {vmStatus?.guestConnected ? (
                        <CheckCircle2
                          className="size-4"
                          style={{ color: "var(--success)" }}
                        />
                      ) : (
                        <XCircle
                          className="size-4"
                          style={{ color: "var(--text-muted)" }}
                        />
                      )}
                    </div>
                    <p
                      className="mt-1.5 text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {vmStatus?.guestConnected
                        ? "guestd 通信通道已连接"
                        : "待机中"}
                    </p>
                  </div>
                </div>

                {/* Cowork In-Process SDK MCP Diagnostics */}
                <div
                  className="rounded-xl border px-4 py-3 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className="font-medium"
                      style={{ color: "var(--text-primary)" }}
                    >
                      Cowork 内置工具信道
                    </span>
                    <span
                      className="rounded-full px-2.5 py-0.5 text-[11px] font-medium"
                      style={{
                        backgroundColor: "var(--success-soft)",
                        color: "var(--success)",
                      }}
                    >
                      控制信道进程内托管（cowork · scheduled-tasks · skills）
                    </span>
                  </div>
                  <p
                    className="mt-1.5 text-[11.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    通过 Claude Code 控制流隧道（sdkMcpServers）零端口直连，仅承载工作区交付、目录挂载、定时任务与技能能力。
                  </p>
                </div>

                {/* VM Bundle Disk Status */}
                <div
                  className="rounded-xl border p-4 text-[12px]"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-medium">
                      <HardDrive
                        className="size-4"
                        style={{ color: "var(--accent)" }}
                      />
                      <span style={{ color: "var(--text-primary)" }}>
                        镜像磁盘状态
                      </span>
                    </div>
                    {vmStatus?.bundleDir && (
                      <span
                        className="max-w-[260px] truncate font-mono text-[11px]"
                        style={{ color: "var(--text-muted)" }}
                        title={vmStatus.bundleDir}
                      >
                        {vmStatus.bundleDir}
                      </span>
                    )}
                  </div>

                  {!vmStatus || vmStatus.bundleDisks.length === 0 ? (
                    <div
                      className="mt-3 text-[11.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      暂无镜像磁盘信息。
                    </div>
                  ) : (
                    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {vmStatus.bundleDisks.map((disk) => (
                        <div
                          key={disk.name}
                          className="flex items-center justify-between rounded-lg border px-3 py-2"
                          style={{
                            backgroundColor: "var(--bg-canvas)",
                            borderColor: "var(--border-subtle)",
                          }}
                        >
                          <div className="flex items-center gap-2">
                            {disk.exists ? (
                              <CheckCircle2
                                className="size-3.5"
                                style={{ color: "var(--success)" }}
                              />
                            ) : (
                              <XCircle
                                className="size-3.5"
                                style={{ color: "var(--text-muted)" }}
                              />
                            )}
                            <span className="font-mono text-[11.5px]">
                              {disk.name}
                            </span>
                          </div>
                          <span
                            className="text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {disk.exists ? formatBytes(disk.sizeBytes) : "未安装"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
