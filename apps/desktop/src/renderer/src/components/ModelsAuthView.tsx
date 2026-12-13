import { useState } from "react";
import {
  Activity,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Router,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import type { ModelProfile, TestModelProfileResult } from "@navis/ipc-contract";
import { useAppStore } from "../store/useAppStore";

function ProfileEditorRow({
  profile,
  onSave,
  onDelete,
  onTest,
}: {
  profile: ModelProfile;
  onSave: (
    p: ModelProfile,
    updates: { baseUrl: string; model: string; apiKey: string },
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onTest: (id: string) => Promise<TestModelProfileResult>;
}) {
  const [baseUrl, setBaseUrl] = useState(profile.baseUrl);
  const [model, setModel] = useState(profile.model);
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestModelProfileResult | null>(
    null,
  );

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(profile, { baseUrl, model, apiKey });
      setApiKey("");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await onTest(profile.id);
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      className="rounded-xl border p-4"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold">{profile.name}</span>
            {profile.codingPlanTag && (
              <span
                className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                {profile.codingPlanTag}
              </span>
            )}
            <span
              className="rounded px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: "var(--bg-elevated)",
                color: "var(--fg-muted)",
              }}
            >
              {profile.protocol}
            </span>
          </div>
          {profile.description && (
            <p className="mt-1 text-xs" style={{ color: "var(--fg-secondary)" }}>
              {profile.description}
            </p>
          )}
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <span
            className="rounded-full px-2 py-0.5 font-medium"
            style={
              profile.hasApiKey
                ? {
                    backgroundColor: "rgba(76, 195, 138, 0.14)",
                    color: "var(--success)",
                  }
                : {
                    backgroundColor: "var(--bg-elevated)",
                    color: "var(--fg-muted)",
                  }
            }
          >
            {profile.hasApiKey ? "Configured" : "Key required"}
          </span>
          {!profile.isPreset && (
            <button
              type="button"
              onClick={() => void onDelete(profile.id)}
              className="rounded p-1 hover:bg-red-500/15 hover:text-red-400"
              title="Delete custom profile"
            >
              <Trash2 className="size-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-3">
        <div>
          <label className="mb-1 block text-[10px] uppercase" style={{ color: "var(--fg-muted)" }}>
            Base URL
          </label>
          <input
            type="text"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none select-text"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          />
        </div>
        <div>
          <label className="mb-1 block text-[10px] uppercase" style={{ color: "var(--fg-muted)" }}>
            Default Model
          </label>
          <input
            type="text"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none select-text"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          />
        </div>
        <div>
          <label className="mb-1 block text-[10px] uppercase" style={{ color: "var(--fg-muted)" }}>
            {profile.track === "external-gateway" ? "Virtual Key" : "API Key (DPAPI / Ephemeral Lease)"}
          </label>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={
              profile.hasApiKey
                ? "•••••••• (leave empty to keep)"
                : "sk-..."
            }
            className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none select-text"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          />
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving}
          className="rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          style={{ backgroundColor: "var(--accent)" }}
        >
          {saving ? "Saving…" : "Save"}
        </button>
        <button
          type="button"
          onClick={() => void handleTest()}
          disabled={testing}
          className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
          style={{
            borderColor: "var(--border-strong)",
            backgroundColor: "var(--bg-elevated)",
          }}
        >
          <Activity className="size-3.5" />
          {testing ? "Testing…" : "Test Connectivity"}
        </button>

        {testResult && (
          <span
            className="flex items-center gap-1.5 text-xs"
            style={{ color: testResult.ok ? "var(--success)" : "var(--danger)" }}
          >
            {testResult.ok ? (
              <CheckCircle2 className="size-3.5" />
            ) : (
              <XCircle className="size-3.5" />
            )}
            <span>
              {testResult.message} ({testResult.latencyMs}ms)
            </span>
          </span>
        )}
      </div>
    </div>
  );
}

export function ModelsAuthView() {
  const profiles = useAppStore((s) => s.profiles);
  const authStatus = useAppStore((s) => s.authStatus);
  const usageSummary = useAppStore((s) => s.usageSummary);
  const refreshModelsAndAuth = useAppStore((s) => s.refreshModelsAndAuth);
  const saveModelProfile = useAppStore((s) => s.saveModelProfile);
  const deleteModelProfile = useAppStore((s) => s.deleteModelProfile);
  const testModelProfile = useAppStore((s) => s.testModelProfile);
  const triggerOfficialLogin = useAppStore((s) => s.triggerOfficialLogin);

  const [newGwName, setNewGwName] = useState("");
  const [newGwUrl, setNewGwUrl] = useState("http://127.0.0.1:4000");
  const [newGwModel, setNewGwModel] = useState("claude-sonnet-4-5");
  const [newGwKey, setNewGwKey] = useState("");

  const apiKeyProfiles = profiles.filter((p) => p.track === "api-key");
  const gatewayProfiles = profiles.filter((p) => p.track === "external-gateway");

  const handleSaveRow = async (
    p: ModelProfile,
    updates: { baseUrl: string; model: string; apiKey: string },
  ) => {
    await saveModelProfile({
      id: p.id,
      name: p.name,
      track: p.track,
      provider: p.provider,
      harness: p.harness,
      protocol: p.protocol,
      baseUrl: updates.baseUrl,
      model: updates.model,
      authHeader: p.authHeader,
      apiKey: updates.apiKey || undefined,
      description: p.description,
      codingPlanTag: p.codingPlanTag,
    });
  };

  const handleAddGateway = async () => {
    if (!newGwName.trim() || !newGwUrl.trim()) return;
    await saveModelProfile({
      name: newGwName.trim(),
      track: "external-gateway",
      provider: "custom-gateway",
      harness: "claude",
      protocol: "anthropic",
      baseUrl: newGwUrl.trim(),
      model: newGwModel.trim() || "claude-sonnet-4-5",
      authHeader: "bearer",
      apiKey: newGwKey.trim() || undefined,
      description: "Custom External Proxy Gateway",
    });
    setNewGwName("");
    setNewGwKey("");
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-8 py-6"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      <div className="mx-auto max-w-4xl space-y-8">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              Models &amp; Subscriptions
            </h1>
            <p className="mt-1 text-xs" style={{ color: "var(--fg-secondary)" }}>
              Three-Track AI Routing: Official CLI Subscriptions, API Keys / Coding Plans via Bifrost Ephemeral Leases, or Custom External Gateways.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshModelsAndAuth()}
            className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <RefreshCw className="size-3.5" />
            Refresh Status
          </button>
        </div>

        {/* Track 1: Official Subscriptions */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4" style={{ color: "var(--accent)" }} />
            <h2 className="text-sm font-semibold">
              Track 1 · Official Subscriptions (Zero OAuth Scraping)
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {/* Claude Code CLI */}
            <div
              className="rounded-xl border p-4"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold">
                  Claude Pro / Max (Claude Code CLI)
                </span>
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={
                    authStatus?.claude.authenticated
                      ? {
                          backgroundColor: "rgba(76, 195, 138, 0.14)",
                          color: "var(--success)",
                        }
                      : {
                          backgroundColor: "rgba(230, 162, 60, 0.16)",
                          color: "var(--warning)",
                        }
                  }
                >
                  {authStatus?.claude.authenticated
                    ? "Signed In"
                    : authStatus?.claude.installed
                      ? "Login Needed"
                      : "CLI Not Found"}
                </span>
              </div>
              <p className="mt-1.5 text-xs" style={{ color: "var(--fg-secondary)" }}>
                {authStatus?.claude.note}
              </p>
              <div
                className="mt-2.5 space-y-0.5 font-mono text-[11px]"
                style={{ color: "var(--fg-muted)" }}
              >
                {authStatus?.claude.version && <div>Version: {authStatus.claude.version}</div>}
                {authStatus?.claude.accountLabel && (
                  <div>Account: {authStatus.claude.accountLabel}</div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void triggerOfficialLogin("claude")}
                className="mt-3 flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-elevated)",
                }}
              >
                <ExternalLink className="size-3.5" />
                Launch `claude /login`
              </button>
            </div>

            {/* Codex CLI */}
            <div
              className="rounded-xl border p-4"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold">
                  ChatGPT Plus / Pro (Codex CLI)
                </span>
                <span
                  className="rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={
                    authStatus?.codex.authenticated
                      ? {
                          backgroundColor: "rgba(76, 195, 138, 0.14)",
                          color: "var(--success)",
                        }
                      : {
                          backgroundColor: "rgba(230, 162, 60, 0.16)",
                          color: "var(--warning)",
                        }
                  }
                >
                  {authStatus?.codex.authenticated
                    ? "Signed In"
                    : authStatus?.codex.installed
                      ? "Login Needed"
                      : "CLI Not Found"}
                </span>
              </div>
              <p className="mt-1.5 text-xs" style={{ color: "var(--fg-secondary)" }}>
                {authStatus?.codex.note}
              </p>
              <div
                className="mt-2.5 space-y-0.5 font-mono text-[11px]"
                style={{ color: "var(--fg-muted)" }}
              >
                {authStatus?.codex.version && <div>Version: {authStatus.codex.version}</div>}
                {authStatus?.codex.accountLabel && (
                  <div>Status: {authStatus.codex.accountLabel}</div>
                )}
              </div>
              <button
                type="button"
                onClick={() => void triggerOfficialLogin("codex")}
                className="mt-3 flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                style={{
                  borderColor: "var(--border-strong)",
                  backgroundColor: "var(--bg-elevated)",
                }}
              >
                <ExternalLink className="size-3.5" />
                Launch `codex login`
              </button>
            </div>
          </div>
        </section>

        {/* Track 2: API Keys & Coding Plans via Bifrost */}
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <KeyRound className="size-4" style={{ color: "var(--accent)" }} />
              <h2 className="text-sm font-semibold">
                Track 2 · API Keys &amp; Coding Plans (Bifrost Gateway)
              </h2>
            </div>
            <span
              className="flex items-center gap-1.5 text-[11px]"
              style={{
                color: authStatus?.opsDaemonConnected
                  ? "var(--success)"
                  : "var(--fg-muted)",
              }}
            >
              <ShieldCheck className="size-3.5" />
              {authStatus?.opsDaemonConnected
                ? `ops-daemon connected (${authStatus.opsDaemonAddr})`
                : "ops-daemon standby (local encrypted fallback)"}
            </span>
          </div>

          <div className="space-y-3">
            {apiKeyProfiles.map((p) => (
              <ProfileEditorRow
                key={p.id}
                profile={p}
                onSave={handleSaveRow}
                onDelete={deleteModelProfile}
                onTest={testModelProfile}
              />
            ))}
          </div>
        </section>

        {/* Track 3: External Proxy Gateway */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Router className="size-4" style={{ color: "var(--accent)" }} />
            <h2 className="text-sm font-semibold">
              Track 3 · External Proxy Gateways (CLIProxyAPI / LiteLLM / New API / CC Switch)
            </h2>
          </div>

          <div className="space-y-3">
            {gatewayProfiles.map((p) => (
              <ProfileEditorRow
                key={p.id}
                profile={p}
                onSave={handleSaveRow}
                onDelete={deleteModelProfile}
                onTest={testModelProfile}
              />
            ))}

            <div
              className="rounded-xl border border-dashed p-4"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-surface)",
              }}
            >
              <div className="mb-3 text-xs font-semibold">
                Add Custom External Gateway
              </div>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-4">
                <input
                  type="text"
                  value={newGwName}
                  onChange={(e) => setNewGwName(e.target.value)}
                  placeholder="Name (e.g. Local LiteLLM)"
                  className="rounded-lg border px-2.5 py-1.5 text-xs outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-subtle)",
                  }}
                />
                <input
                  type="text"
                  value={newGwUrl}
                  onChange={(e) => setNewGwUrl(e.target.value)}
                  placeholder="http://127.0.0.1:4000"
                  className="rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-subtle)",
                  }}
                />
                <input
                  type="text"
                  value={newGwModel}
                  onChange={(e) => setNewGwModel(e.target.value)}
                  placeholder="Default model"
                  className="rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-subtle)",
                  }}
                />
                <input
                  type="password"
                  value={newGwKey}
                  onChange={(e) => setNewGwKey(e.target.value)}
                  placeholder="Virtual Key"
                  className="rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none select-text"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-subtle)",
                  }}
                />
              </div>
              <button
                type="button"
                onClick={() => void handleAddGateway()}
                disabled={!newGwName.trim() || !newGwUrl.trim()}
                className="mt-3 flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
              >
                <Plus className="size-3.5" />
                Add Gateway Profile
              </button>
            </div>
          </div>
        </section>

        {/* Usage & Cost Ledger */}
        <section className="space-y-2.5 pb-6">
          <h2 className="text-sm font-semibold">Usage &amp; Estimated Cost Ledger</h2>
          <div
            className="overflow-hidden rounded-xl border text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="grid grid-cols-4 border-b px-4 py-2.5 font-semibold" style={{ borderColor: "var(--border-subtle)", color: "var(--fg-muted)" }}>
              <span>Profile</span>
              <span className="text-right">Requests</span>
              <span className="text-right">Tokens (In / Out)</span>
              <span className="text-right">Est. Cost</span>
            </div>
            {!usageSummary || usageSummary.byProfile.length === 0 ? (
              <div className="px-4 py-6 text-center" style={{ color: "var(--fg-muted)" }}>
                No metered API usage recorded yet.
              </div>
            ) : (
              usageSummary.byProfile.map((row) => (
                <div
                  key={row.profileId}
                  className="grid grid-cols-4 border-b px-4 py-2 last:border-b-0"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  <span className="font-medium">{row.profileName}</span>
                  <span className="text-right font-mono">{row.requests}</span>
                  <span className="text-right font-mono">
                    {row.inputTokens.toLocaleString()} / {row.outputTokens.toLocaleString()}
                  </span>
                  <span className="text-right font-mono">
                    ${row.estimatedCostUsd.toFixed(4)}
                  </span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
