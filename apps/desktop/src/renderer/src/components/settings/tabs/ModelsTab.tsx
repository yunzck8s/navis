import { useMemo, useState } from "react";
import {
  Activity,
  CheckCircle2,
  Download,
  ExternalLink,
  KeyRound,
  Pencil,
  Plus,
  Router,
  ShieldCheck,
  Sparkles,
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
  type EditableProtocol,
  formatContextWindow,
  getConfiguredProfiles,
  getEnabledModelsForProfile,
  getModelSpecForProfile,
  getProfileBadge,
  getProfileDescription,
  getProfileDisplayName,
  getProtocolLabel,
  getTrackLabel,
  inferProtocolFromBaseUrl,
  PROVIDER_REGION_ENDPOINTS,
} from "../../../lib/modelConfig";
import { useAppStore } from "../../../store/useAppStore";
import { ModelSpecsTable } from "../../ModelSpecsTable";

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

export function ModelsTab({
  showAddProvider,
  setShowAddProvider,
  highlightedAnchor,
}: {
  showAddProvider: boolean;
  setShowAddProvider: (show: boolean) => void;
  highlightedAnchor: string | null;
}) {
  const profiles = useAppStore((s) => s.profiles);
  const authStatus = useAppStore((s) => s.authStatus);
  const saveModelProfile = useAppStore((s) => s.saveModelProfile);
  const deleteModelProfile = useAppStore((s) => s.deleteModelProfile);
  const testModelProfile = useAppStore((s) => s.testModelProfile);
  const fetchProfileModels = useAppStore((s) => s.fetchProfileModels);
  const triggerOfficialLogin = useAppStore((s) => s.triggerOfficialLogin);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBaseUrl, setEditBaseUrl] = useState("");
  const [editProtocol, setEditProtocol] =
    useState<EditableProtocol>("anthropic");
  const [editModel, setEditModel] = useState("");
  const [editApiKey, setEditApiKey] = useState("");
  const [editSpecs, setEditSpecs] = useState<ModelCapabilitySpec[] | null>(
    null,
  );
  const [savingId, setSavingId] = useState<string | null>(null);
  const [expandedSpecsId, setExpandedSpecsId] = useState<string | null>(null);

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<
    Record<string, TestModelProfileResult>
  >({});
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [fetchResults, setFetchResults] = useState<
    Record<string, FetchProfileModelsResult>
  >({});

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

  const [showGatewayForm, setShowGatewayForm] = useState(false);
  const [gwName, setGwName] = useState("");
  const [gwUrl, setGwUrl] = useState("http://127.0.0.1:4000");
  const [gwModel, setGwModel] = useState("claude-sonnet-4-5");
  const [gwProtocol, setGwProtocol] = useState<
    "anthropic" | "openai-chat" | "openai-responses"
  >("anthropic");
  const [gwKey, setGwKey] = useState("");
  const [gwSaving, setGwSaving] = useState(false);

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

  const resolveInitialSpecs = (p: ModelProfile): ModelCapabilitySpec[] => {
    if (p.modelSpecs && p.modelSpecs.length > 0) return p.modelSpecs;
    return getEnabledModelsForProfile(p).map((m) =>
      getModelSpecForProfile(p, m),
    );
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

  if (!showAddProvider) {
    return (
      <div className="space-y-6">
        <section
          id="settings-anchor-enabled-models"
          data-testid="enabled-models-section"
          className={`space-y-3 rounded-xl transition-colors ${highlightedAnchor === "enabled-models" ? "cds-anchor-washed -m-2 p-2" : ""}`}
        >
          <p className="text-[12.5px]" style={{ color: "var(--text-secondary)" }}>
            仅以下已添加并启用的供应商与模型会出现在对话模型选择器中，可随时同步模型或编辑上下文窗口。
          </p>

          {configuredProfiles.length === 0 ? (
            <div
              className="flex flex-col items-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center"
              style={{ borderColor: "var(--border-default)" }}
            >
              <p className="text-[13px]" style={{ color: "var(--text-secondary)" }}>
                尚未启用任何模型。
              </p>
              <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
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
                                isEditing ? setEditingId(null) : openEditForm(p)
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
                                      inferProtocolFromBaseUrl(rg.baseUrl, cur),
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
                                <option key={opt.value} value={opt.value}>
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
                              onChange={(e) => setEditModel(e.target.value)}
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
                              onChange={(e) => setEditApiKey(e.target.value)}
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
      </div>
    );
  }

  return (
    <div data-testid="add-provider-view" className="space-y-6">
      <section className="space-y-5">
        {/* Track 1: Official Subscriptions */}
        <div
          id="settings-anchor-official-subs"
          className={`space-y-2.5 rounded-xl ${highlightedAnchor === "official-subs" ? "cds-anchor-washed -m-2 p-2" : ""}`}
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
              {(authStatus?.claude.accountLabel || authStatus?.claude.version) && (
                <div
                  className="mt-2 truncate font-mono text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {authStatus?.claude.accountLabel ?? authStatus?.claude.version}
                </div>
              )}
              <div className="mt-3 flex items-center gap-2">
                {authStatus?.claude.authenticated &&
                claudeSubProfile?.hasApiKey === false ? (
                  <button
                    type="button"
                    onClick={() =>
                      void handleReenableSubscription(claudeSubProfile)
                    }
                    className="navis-accent-btn rounded-lg px-3 py-1.5 text-[12px] font-medium"
                  >
                    重新启用
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void triggerOfficialLogin("claude")}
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
          className={`space-y-2.5 rounded-xl ${highlightedAnchor === "api-templates" ? "cds-anchor-washed -m-2 p-2" : ""}`}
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
                  {PROVIDER_REGION_ENDPOINTS[selectedTemplate.id].map((rg) => {
                    const active = tplBaseUrl.trim() === rg.baseUrl;
                    return (
                      <button
                        key={rg.id}
                        type="button"
                        onClick={() => {
                          setTplBaseUrl(rg.baseUrl);
                          setTplProtocol((cur) =>
                            inferProtocolFromBaseUrl(rg.baseUrl, cur),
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
                      setTplProtocol(e.target.value as EditableProtocol)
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
                      <span>{tplFetching ? "探测拉取中…" : "拉取模型列表"}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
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
              <Router className="size-3.5" style={{ color: "var(--accent)" }} />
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
                  disabled={gwSaving || !gwName.trim() || !gwUrl.trim()}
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
  );
}
