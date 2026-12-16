import { useMemo } from "react";
import { ArrowRight, Cpu, GitBranch, Layers, Route } from "lucide-react";
import type {
  AgentModelConfig,
  ModelProfile,
  SubagentModelSelection,
  SubagentRole,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";
import {
  EFFORT_LABELS_ZH,
  formatContextWindow,
  getEnabledModelsForProfile,
  getModelSpecForProfile,
  getProfileShortName,
} from "../lib/modelConfig";
import { ToggleSwitch } from "./ToggleSwitch";

const SUBAGENT_ROLES: Array<{
  role: SubagentRole;
  title: string;
  desc: string;
  badgeColor: string;
}> = [
  {
    role: "Explore",
    title: "Explore · 快速检索探索",
    desc: "高频只读文件定位、搜索符号与目录结构分析，建议选用快速高性价比模型。",
    badgeColor: "#6DC997",
  },
  {
    role: "Plan",
    title: "Plan · 架构与方案规划",
    desc: "拆解需求、设计实施路线图与重构步骤，建议均衡或高思考模型。",
    badgeColor: "#7BA7F7",
  },
  {
    role: "Review",
    title: "Review · 审校与安全审计",
    desc: "深层并发与边界漏洞审校，建议开启较高推理强度的旗舰模型。",
    badgeColor: "#B18CFF",
  },
  {
    role: "General",
    title: "General · 通用后台任务",
    desc: "未标明专门角色的常规子任务委派，默认回退全局子 Agent 设定。",
    badgeColor: "var(--accent)",
  },
];

interface AgentRoutingTabProps {
  configuredProfiles: ModelProfile[];
  activeProfile: ModelProfile | null;
  activeModelId: string;
  thinkingEnabled: boolean;
  thinkingEffort: string;
  agentModelConfig: AgentModelConfig;
  onSaveConfig: (next: AgentModelConfig) => Promise<AgentModelConfig>;
}

function encodeOptionValue(profileId: string, modelId: string): string {
  return `${profileId}::${modelId}`;
}

function decodeOptionValue(raw: string): { profileId?: string; modelId?: string } {
  const idx = raw.indexOf("::");
  if (idx < 0) return {};
  return {
    profileId: raw.slice(0, idx),
    modelId: raw.slice(idx + 2),
  };
}

export function AgentRoutingTab({
  configuredProfiles,
  activeProfile,
  activeModelId,
  thinkingEnabled,
  thinkingEffort,
  agentModelConfig,
  onSaveConfig,
}: AgentRoutingTabProps) {
  const mainSpec = useMemo(
    () => getModelSpecForProfile(activeProfile, activeModelId || activeProfile?.model || ""),
    [activeProfile, activeModelId],
  );

  const findModelSpec = (profileId?: string, modelId?: string) => {
    const prof = configuredProfiles.find((p) => p.id === profileId) ?? activeProfile;
    const targetId = modelId || prof?.model || "";
    return getModelSpecForProfile(prof, targetId);
  };

  const updateGlobalSelection = (patch: Partial<SubagentModelSelection>) => {
    const prev = agentModelConfig.subagentDefault;
    const nextSel: SubagentModelSelection = {
      ...prev,
      ...patch,
    };
    if (!nextSel.followMain && nextSel.profileId && nextSel.modelId) {
      const spec = findModelSpec(nextSel.profileId, nextSel.modelId);
      const supported = spec.supportedEfforts ?? ["off", "low", "med", "high"];
      if (!nextSel.effort || !supported.includes(nextSel.effort)) {
        nextSel.effort = spec.defaultEffort ?? supported[0];
      }
    }
    void onSaveConfig({
      ...agentModelConfig,
      subagentDefault: nextSel,
    });
  };

  const updateRoleSelection = (
    role: SubagentRole,
    nextSel: SubagentModelSelection | undefined,
  ) => {
    const nextOverrides = { ...(agentModelConfig.roleOverrides ?? {}) };
    if (!nextSel) {
      delete nextOverrides[role];
    } else {
      nextOverrides[role] = nextSel;
    }
    void onSaveConfig({
      ...agentModelConfig,
      roleOverrides: nextOverrides,
    });
  };

  const globalDef = agentModelConfig.subagentDefault;
  const globalSpec = globalDef.followMain
    ? mainSpec
    : findModelSpec(globalDef.profileId, globalDef.modelId);
  const globalSupportedEfforts: ThinkingEffortLevel[] =
    globalSpec.supportedEfforts ?? ["off", "low", "med", "high"];

  // Real-time Role -> Profile / Model / Effort routing resolution preview
  const resolvedRoutes = useMemo(() => {
    const resolveProfileById = (profileId?: string) =>
      configuredProfiles.find((p) => p.id === profileId) ?? activeProfile;
    const mainEffortLabel = thinkingEnabled
      ? (EFFORT_LABELS_ZH[thinkingEffort as ThinkingEffortLevel] ??
        thinkingEffort)
      : EFFORT_LABELS_ZH.off;
    const mainModelName = activeModelId || activeProfile?.model || "未选择";

    return SUBAGENT_ROLES.map((item) => {
      const ov = agentModelConfig.enableRoleOverrides
        ? agentModelConfig.roleOverrides?.[item.role]
        : undefined;
      if (ov && !ov.followMain && ov.modelId) {
        const prof = resolveProfileById(ov.profileId);
        const spec = getModelSpecForProfile(prof, ov.modelId);
        const eff = ov.effort ?? spec.defaultEffort ?? "med";
        return {
          role: item.role,
          badgeColor: item.badgeColor,
          profileName: prof ? getProfileShortName(prof) : (ov.profileId ?? "默认"),
          modelId: ov.modelId,
          effortLabel: EFFORT_LABELS_ZH[eff] ?? eff,
          source: "角色覆写",
          crossProvider:
            Boolean(prof && activeProfile && prof.id !== activeProfile.id),
        };
      }
      if (!globalDef.followMain && globalDef.modelId) {
        const prof = resolveProfileById(globalDef.profileId);
        const spec = getModelSpecForProfile(prof, globalDef.modelId);
        const eff = globalDef.effort ?? spec.defaultEffort ?? "med";
        return {
          role: item.role,
          badgeColor: item.badgeColor,
          profileName: prof
            ? getProfileShortName(prof)
            : (globalDef.profileId ?? "默认"),
          modelId: globalDef.modelId,
          effortLabel: EFFORT_LABELS_ZH[eff] ?? eff,
          source: "全局子 Agent",
          crossProvider:
            Boolean(prof && activeProfile && prof.id !== activeProfile.id),
        };
      }
      return {
        role: item.role,
        badgeColor: item.badgeColor,
        profileName: activeProfile ? getProfileShortName(activeProfile) : "默认",
        modelId: mainModelName,
        effortLabel: mainEffortLabel,
        source: "跟随主模型",
        crossProvider: false,
      };
    });
  }, [
    agentModelConfig.enableRoleOverrides,
    agentModelConfig.roleOverrides,
    globalDef,
    configuredProfiles,
    activeProfile,
    activeModelId,
    thinkingEnabled,
    thinkingEffort,
  ]);

  return (
    <div data-testid="agent-routing-tab" className="space-y-6">
      {/* Main Agent Current Context Summary */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Cpu className="size-4" style={{ color: "var(--accent)" }} />
          <h3
            className="text-[13.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            主 Agent 默认模型
          </h3>
        </div>
        <div
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3"
          style={{
            backgroundColor: "var(--bg-elevated)",
            boxShadow: "inset 0 0 0 1px var(--border-hairline)",
          }}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="font-mono text-[13px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                {activeModelId || activeProfile?.model || "尚未配置主模型"}
              </span>
              {activeProfile && (
                <span
                  className="rounded-md px-1.5 py-0.5 text-[10.5px]"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {getProfileShortName(activeProfile)}
                </span>
              )}
              <span
                className="rounded-md px-1.5 py-0.5 font-mono text-[10.5px]"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                上下文 {formatContextWindow(mainSpec.maxContextSize)}
              </span>
            </div>
            <div
              className="mt-1 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              主会话思考策略：{thinkingEnabled ? `开启（${thinkingEffort}）` : "关闭"} · 可在底部对话框随时一键切换
            </div>
          </div>
        </div>
      </section>

      {/* Layer 1: Kimi-style Global Subagent Default Model + Filtered Thinking Effort */}
      <section className="space-y-3">
        <div>
          <div className="flex items-center gap-2">
            <GitBranch className="size-4" style={{ color: "var(--accent)" }} />
            <h3
              className="text-[13.5px] font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              第 1 层 · 全局子 Agent 默认模型
            </h3>
          </div>
          <p
            className="mt-0.5 text-[12px]"
            style={{ color: "var(--text-muted)" }}
          >
            决定 Explore / Plan / Review / General 等后台子 Agent 默认使用的模型与思考强度，原生支持跨供应商自由混搭路由。
          </p>
        </div>

        <div
          className="space-y-3.5 rounded-xl p-4"
          style={{
            backgroundColor: "var(--bg-elevated)",
            boxShadow: "inset 0 0 0 1px var(--border-hairline)",
          }}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                className="mb-1.5 block text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                子 Agent 模型
              </label>
              <select
                data-testid="subagent-default-model-select"
                value={
                  globalDef.followMain || !globalDef.profileId || !globalDef.modelId
                    ? "__follow_main__"
                    : encodeOptionValue(globalDef.profileId, globalDef.modelId)
                }
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === "__follow_main__") {
                    updateGlobalSelection({
                      followMain: true,
                      profileId: undefined,
                      modelId: undefined,
                      effort: undefined,
                    });
                  } else {
                    const { profileId, modelId } = decodeOptionValue(val);
                    updateGlobalSelection({
                      followMain: false,
                      profileId,
                      modelId,
                    });
                  }
                }}
                className="w-full rounded-lg px-3 py-2 text-[12.5px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  boxShadow: "inset 0 0 0 1px var(--border-default)",
                  color: "var(--text-primary)",
                }}
              >
                <option value="__follow_main__">
                  跟随主模型（当前：{activeModelId || activeProfile?.model || "自动"}）
                </option>
                {configuredProfiles.map((prof) => {
                  const models = getEnabledModelsForProfile(prof);
                  return (
                    <optgroup key={prof.id} label={getProfileShortName(prof)}>
                      {models.map((m) => {
                        const spec = getModelSpecForProfile(prof, m);
                        return (
                          <option
                            key={`${prof.id}:${m}`}
                            value={encodeOptionValue(prof.id, m)}
                          >
                            {m}（{formatContextWindow(spec.maxContextSize)}）
                          </option>
                        );
                      })}
                    </optgroup>
                  );
                })}
              </select>
            </div>

            <div>
              <label
                className="mb-1.5 block text-[11.5px] font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                子 Agent 思考强度{globalDef.followMain ? "（跟随主模型设定）" : ""}
              </label>
              <div
                className="flex flex-wrap items-center gap-1.5 rounded-lg p-1"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  boxShadow: "inset 0 0 0 1px var(--border-hairline)",
                  opacity: globalDef.followMain ? 0.6 : 1,
                }}
              >
                {globalSupportedEfforts.map((ef) => {
                  const selected =
                    !globalDef.followMain &&
                    (globalDef.effort ?? globalSpec.defaultEffort ?? "med") === ef;
                  return (
                    <button
                      key={ef}
                      type="button"
                      disabled={globalDef.followMain}
                      onClick={() => updateGlobalSelection({ effort: ef })}
                      className="rounded-md px-2.5 py-1 font-mono text-[11.5px] font-medium transition-colors"
                      style={
                        selected
                          ? {
                              backgroundColor: "var(--accent)",
                              color: "#ffffff",
                            }
                          : {
                              color: "var(--text-secondary)",
                            }
                      }
                    >
                      {EFFORT_LABELS_ZH[ef] ?? ef}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Layer 2: Expandable Per-Role Model Pool Overrides */}
      <section className="space-y-3">
        <div
          className="flex items-center justify-between rounded-xl px-4 py-3"
          style={{
            backgroundColor: "var(--bg-elevated)",
            boxShadow: "inset 0 0 0 1px var(--border-hairline)",
          }}
        >
          <div className="flex items-center gap-2.5">
            <Layers className="size-4" style={{ color: "var(--accent)" }} />
            <div>
              <div
                className="text-[13px] font-semibold"
                style={{ color: "var(--text-primary)" }}
              >
                第 2 层 · 按子 Agent 角色覆写（高级）
              </div>
              <div
                className="text-[11.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                按 Explore / Plan / Review / General 独立分配低成本快模型或深度推理模型
              </div>
            </div>
          </div>
          <ToggleSwitch
            checked={agentModelConfig.enableRoleOverrides}
            onChange={(enabled) =>
              void onSaveConfig({
                ...agentModelConfig,
                enableRoleOverrides: enabled,
              })
            }
            ariaLabel="启用按角色覆写子 Agent 模型"
          />
        </div>

        {agentModelConfig.enableRoleOverrides && (
          <div
            data-testid="role-overrides-grid"
            className="grid grid-cols-1 gap-2.5 sm:grid-cols-2"
          >
            {SUBAGENT_ROLES.map((item) => {
              const ov = agentModelConfig.roleOverrides?.[item.role];
              const isInherit = !ov || ov.followMain || !ov.modelId;
              const roleSpec = isInherit
                ? globalSpec
                : findModelSpec(ov.profileId, ov.modelId);
              const supported = roleSpec.supportedEfforts ?? ["off", "low", "med", "high"];

              return (
                <div
                  key={item.role}
                  className="space-y-2.5 rounded-xl p-3.5"
                  style={{
                    backgroundColor: "var(--bg-elevated)",
                    boxShadow: "inset 0 0 0 1px var(--border-hairline)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                      style={{
                        backgroundColor: "var(--bg-hover)",
                        color: item.badgeColor,
                      }}
                    >
                      {item.role}
                    </span>
                    <span
                      className="font-mono text-[10.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {formatContextWindow(roleSpec.maxContextSize)}
                    </span>
                  </div>

                  <div
                    className="text-[11.5px] leading-relaxed"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {item.desc}
                  </div>

                  <select
                    value={
                      isInherit || !ov?.profileId || !ov?.modelId
                        ? "__inherit__"
                        : encodeOptionValue(ov.profileId, ov.modelId)
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === "__inherit__") {
                        updateRoleSelection(item.role, undefined);
                      } else {
                        const { profileId, modelId } = decodeOptionValue(val);
                        const spec = findModelSpec(profileId, modelId);
                        updateRoleSelection(item.role, {
                          followMain: false,
                          profileId,
                          modelId,
                          effort: spec.defaultEffort ?? "med",
                        });
                      }
                    }}
                    aria-label={`${item.role} 角色模型`}
                    className="w-full rounded-lg px-2.5 py-1.5 text-[12px] outline-none"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      boxShadow: "inset 0 0 0 1px var(--border-default)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="__inherit__">继承全局子 Agent 设置</option>
                    {configuredProfiles.map((prof) => (
                      <optgroup key={prof.id} label={getProfileShortName(prof)}>
                        {getEnabledModelsForProfile(prof).map((m) => (
                          <option
                            key={`${prof.id}:${m}`}
                            value={encodeOptionValue(prof.id, m)}
                          >
                            {m}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>

                  {!isInherit && ov && (
                    <div className="flex flex-wrap gap-1">
                      {supported.map((ef) => {
                        const active = (ov.effort ?? roleSpec.defaultEffort ?? "med") === ef;
                        return (
                          <button
                            key={ef}
                            type="button"
                            onClick={() =>
                              updateRoleSelection(item.role, { ...ov, effort: ef })
                            }
                            className="rounded px-2 py-0.5 font-mono text-[10.5px]"
                            style={
                              active
                                ? {
                                    backgroundColor: "var(--accent)",
                                    color: "#ffffff",
                                  }
                                : {
                                    backgroundColor: "var(--bg-canvas)",
                                    color: "var(--text-secondary)",
                                  }
                            }
                          >
                            {EFFORT_LABELS_ZH[ef] ?? ef}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Live Role -> Profile / Model / Effort Routing Resolution Preview */}
      <section className="space-y-2.5" data-testid="agent-routing-preview">
        <div className="flex items-center gap-2">
          <Route className="size-4" style={{ color: "var(--accent)" }} />
          <h3
            className="text-[13px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            实时路由解析预览
          </h3>
        </div>

        <div
          className="divide-y rounded-xl px-3.5 py-1.5"
          style={{
            backgroundColor: "var(--bg-elevated)",
            boxShadow: "inset 0 0 0 1px var(--border-hairline)",
            borderColor: "var(--border-hairline)",
          }}
        >
          {resolvedRoutes.map((row) => (
            <div
              key={row.role}
              data-testid={`routing-preview-${row.role}`}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12px]"
              style={{ borderColor: "var(--border-hairline)" }}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold"
                  style={{
                    backgroundColor: "var(--bg-hover)",
                    color: row.badgeColor,
                  }}
                >
                  {row.role}
                </span>
                <ArrowRight
                  className="size-3 shrink-0"
                  style={{ color: "var(--text-muted)" }}
                />
                <span
                  className="truncate text-[11.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {row.profileName}
                </span>
                <span style={{ color: "var(--text-muted)" }}>·</span>
                <span
                  className="truncate font-mono text-[11.5px] font-medium"
                  style={{ color: "var(--text-primary)" }}
                >
                  {row.modelId}
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {row.crossProvider && (
                  <span
                    className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                    style={{
                      backgroundColor: "var(--success-soft)",
                      color: "var(--success)",
                    }}
                  >
                    跨供应商直连
                  </span>
                )}
                <span
                  className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  {row.effortLabel}
                </span>
                <span
                  className="text-[10.5px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {row.source}
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
