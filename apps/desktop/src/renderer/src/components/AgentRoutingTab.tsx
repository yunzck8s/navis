import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronRight,
  Cpu,
  GitBranch,
  Layers,
  Terminal,
} from "lucide-react";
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
  envVar: string;
  badgeColor: string;
}> = [
  {
    role: "Explore",
    title: "Explore · 快速检索探索",
    desc: "高频只读文件定位、搜索符号与目录结构分析，建议选用快速高性价比模型。",
    envVar: "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    badgeColor: "#6DC997",
  },
  {
    role: "Plan",
    title: "Plan · 架构与方案规划",
    desc: "拆解需求、设计实施路线图与重构步骤，建议均衡或高思考模型。",
    envVar: "ANTHROPIC_DEFAULT_SONNET_MODEL",
    badgeColor: "#7BA7F7",
  },
  {
    role: "Review",
    title: "Review · 审校与安全审计",
    desc: "深层并发与边界漏洞审校，建议开启较高推理强度的旗舰模型。",
    envVar: "ANTHROPIC_DEFAULT_OPUS_MODEL",
    badgeColor: "#B18CFF",
  },
  {
    role: "General",
    title: "General · 通用后台任务",
    desc: "未标明专门角色的常规子任务委派，默认回退全局子 Agent 设定。",
    envVar: "CLAUDE_CODE_SUBAGENT_MODEL",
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
  const [showEnvPreview, setShowEnvPreview] = useState(false);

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

  const isCrossProvider =
    !globalDef.followMain &&
    Boolean(globalDef.profileId) &&
    Boolean(activeProfile) &&
    globalDef.profileId !== activeProfile?.id &&
    activeProfile?.track !== "external-gateway";

  // Live CLI environment mapping preview
  const envPreviewLines = useMemo(() => {
    const lines: Array<{ key: string; value: string; note?: string }> = [];
    if (!globalDef.followMain && globalDef.modelId) {
      lines.push({
        key: "CLAUDE_CODE_SUBAGENT_MODEL",
        value: globalDef.modelId,
        note: isCrossProvider ? "跨供应商需经外部网关转发" : "当前通道直连生效",
      });
    } else {
      lines.push({
        key: "CLAUDE_CODE_SUBAGENT_MODEL",
        value: `(跟随主模型: ${activeModelId || activeProfile?.model || "未选择"})`,
      });
    }
    if (agentModelConfig.enableRoleOverrides) {
      for (const r of SUBAGENT_ROLES) {
        if (r.role === "General") continue;
        const ov = agentModelConfig.roleOverrides?.[r.role];
        if (ov && !ov.followMain && ov.modelId) {
          lines.push({
            key: r.envVar,
            value: ov.modelId,
          });
        }
      }
    }
    return lines;
  }, [agentModelConfig, globalDef, activeModelId, activeProfile, isCrossProvider]);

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
            决定 Explore / Task 等后台子 Agent 默认使用的模型与思考强度；选定模型后仅显示其实际支持的推理档位。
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

          {isCrossProvider && (
            <div
              className="flex items-start gap-2 rounded-lg px-3 py-2 text-[11.5px]"
              style={{
                backgroundColor: "var(--warning-soft)",
                color: "var(--warning)",
              }}
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                所选子 Agent 模型来自另一供应商（{globalDef.profileId}），当主会话未运行在外部聚合网关上时，CLI 子进程无法跨密钥直连，运行时将自动提示并回退到当前通道模型。
              </span>
            </div>
          )}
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

      {/* Collapsible CLI Env Mapping Preview */}
      <section>
        <button
          type="button"
          onClick={() => setShowEnvPreview((v) => !v)}
          className="cds-ghost-btn flex items-center gap-1.5 rounded-lg px-2 py-1 text-[12px]"
          style={{ color: "var(--text-secondary)" }}
        >
          <ChevronRight
            className={`size-3.5 transition-transform ${showEnvPreview ? "rotate-90" : ""}`}
          />
          <Terminal className="size-3.5" />
          <span>查看运行时 CLI 环境变量映射预览</span>
        </button>

        {showEnvPreview && (
          <div
            className="mt-2 space-y-1.5 rounded-xl p-3 font-mono text-[11.5px]"
            style={{
              backgroundColor: "var(--bg-code)",
              boxShadow: "inset 0 0 0 1px var(--border-hairline)",
            }}
          >
            {envPreviewLines.map((row) => (
              <div
                key={row.key}
                className="flex flex-wrap items-center justify-between gap-2"
              >
                <span style={{ color: "var(--accent)" }}>{row.key}</span>
                <span style={{ color: "var(--text-primary)" }}>{row.value}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
