import { useId, useState } from "react";
import { Plus, Star, Trash2 } from "lucide-react";
import type {
  ModelCapabilitySpec,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";
import {
  CAPABILITY_LABELS_ZH,
  CONTEXT_WINDOW_PRESETS,
  EFFORT_LABELS_ZH,
  formatContextWindow,
  parseContextWindowInput,
} from "../lib/modelConfig";

const EFFORT_ORDER: ThinkingEffortLevel[] = ["off", "low", "med", "high", "max"];

const EFFORT_BADGE_STYLE: Record<
  ThinkingEffortLevel,
  { bg: string; fg: string }
> = {
  off: { bg: "var(--bg-hover)", fg: "var(--text-muted)" },
  min: { bg: "rgba(91, 141, 239, 0.14)", fg: "#7BA7F7" },
  low: { bg: "rgba(91, 168, 128, 0.16)", fg: "#6DC997" },
  med: { bg: "rgba(91, 141, 239, 0.18)", fg: "#7BA7F7" },
  high: { bg: "rgba(139, 92, 246, 0.20)", fg: "#B18CFF" },
  max: { bg: "rgba(218, 119, 86, 0.22)", fg: "#EA8F70" },
};

interface ModelSpecsTableProps {
  specs: ModelCapabilitySpec[];
  defaultModel: string;
  readOnly?: boolean;
  onChangeSpecs?: (nextSpecs: ModelCapabilitySpec[]) => void;
  onChangeDefaultModel?: (modelId: string) => void;
}

function ContextWindowInput({
  value,
  disabled,
  datalistId,
  onCommit,
}: {
  value?: number;
  disabled?: boolean;
  datalistId: string;
  onCommit: (nextTokens: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const formatted = formatContextWindow(value);

  return (
    <input
      type="text"
      list={datalistId}
      disabled={disabled}
      value={draft ?? formatted}
      onFocus={(e) => {
        setDraft(formatted);
        e.currentTarget.select();
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null) {
          const parsed = parseContextWindowInput(draft);
          if (parsed && parsed > 0) {
            onCommit(parsed);
          }
          setDraft(null);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
      aria-label="上下文窗口大小"
      placeholder="如 256K / 1M"
      className="w-[72px] shrink-0 rounded-md px-2 py-1 text-center font-mono text-[11.5px] outline-none transition-colors select-text"
      style={{
        backgroundColor: "var(--bg-canvas)",
        boxShadow: "inset 0 0 0 1px var(--border-hairline)",
        color: "var(--text-primary)",
      }}
    />
  );
}

export function ModelSpecsTable({
  specs,
  defaultModel,
  readOnly = false,
  onChangeSpecs,
  onChangeDefaultModel,
}: ModelSpecsTableProps) {
  const datalistId = useId();
  const [addingRow, setAddingRow] = useState(false);
  const [newModelId, setNewModelId] = useState("");
  const [newCtxText, setNewCtxText] = useState("256K");

  const enabledCount = specs.filter((spec) => spec.enabled !== false).length;
  const handleToggleEnabled = (id: string) => {
    if (readOnly || !onChangeSpecs) return;
    onChangeSpecs(
      specs.map((item) =>
        item.id === id ? { ...item, enabled: item.enabled === false } : item,
      ),
    );
  };

  const handleUpdateContext = (id: string, tokens: number) => {
    if (readOnly || !onChangeSpecs) return;
    onChangeSpecs(
      specs.map((item) =>
        item.id === id ? { ...item, maxContextSize: tokens } : item,
      ),
    );
  };

  const handleToggleEffort = (id: string, effort: ThinkingEffortLevel) => {
    if (readOnly || !onChangeSpecs) return;
    onChangeSpecs(
      specs.map((item) => {
        if (item.id !== id) return item;
        const current = new Set(item.supportedEfforts ?? ["off", "low", "med", "high"]);
        if (current.has(effort)) {
          if (current.size > 1) current.delete(effort);
        } else {
          current.add(effort);
        }
        return {
          ...item,
          supportedEfforts: EFFORT_ORDER.filter((e) => current.has(e)),
        };
      }),
    );
  };

  const handleDeleteRow = (id: string) => {
    if (readOnly || !onChangeSpecs || specs.length <= 1) return;
    onChangeSpecs(specs.filter((item) => item.id !== id));
  };

  const handleAddRow = () => {
    if (!onChangeSpecs) return;
    const trimmed = newModelId.trim();
    if (!trimmed) return;
    if (specs.some((s) => s.id === trimmed)) {
      setAddingRow(false);
      setNewModelId("");
      return;
    }
    const ctx = parseContextWindowInput(newCtxText) ?? 256_000;
    onChangeSpecs([
      ...specs,
      {
        id: trimmed,
        displayName: trimmed,
        maxContextSize: ctx,
        supportedEfforts: ["off", "low", "med", "high"],
        defaultEffort: "med",
        capabilities: ["thinking", "tools"],
        enabled: true,
      },
    ]);
    setNewModelId("");
    setNewCtxText("256K");
    setAddingRow(false);
  };

  return (
    <div
      data-testid="model-specs-table"
      className="overflow-hidden rounded-xl"
      style={{
        backgroundColor: "var(--bg-canvas)",
        boxShadow: "inset 0 0 0 1px var(--border-hairline)",
      }}
    >
      <datalist id={datalistId}>
        {CONTEXT_WINDOW_PRESETS.map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>

      {/* Header row with single hairline border (NO white divide-y borders anywhere) */}
      <div
        className="flex items-center justify-between px-3.5 py-2.5"
        style={{ borderBottom: "1px solid var(--border-hairline)" }}
      >
        <div className="flex items-center gap-2">
          <span
            className="text-[12px] font-medium"
            style={{ color: "var(--text-primary)" }}
          >
            可用模型与能力表
          </span>
          <span
            className="rounded-full px-2 py-0.5 text-[10.5px]"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-muted)",
            }}
          >
            {specs.length} 个模型
          </span>
        </div>

        {!readOnly && onChangeSpecs && (
          <button
            type="button"
            onClick={() => setAddingRow((v) => !v)}
            className="cds-ghost-btn flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px]"
            style={{
              boxShadow: "inset 0 0 0 1px var(--border-hairline)",
              color: "var(--text-secondary)",
            }}
          >
            <Plus className="size-3" />
            <span>手动追加模型行</span>
          </button>
        )}
      </div>

      {addingRow && !readOnly && (
        <div
          className="flex flex-wrap items-center gap-2 px-3.5 py-2.5"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderBottom: "1px solid var(--border-hairline)",
          }}
        >
          <input
            type="text"
            value={newModelId}
            onChange={(e) => setNewModelId(e.target.value)}
            placeholder="输入模型 ID（如 MiniMax-M2.7）"
            className="min-w-[180px] flex-1 rounded-md px-2.5 py-1 font-mono text-[12px] outline-none select-text"
            style={{
              backgroundColor: "var(--bg-canvas)",
              boxShadow: "inset 0 0 0 1px var(--border-default)",
              color: "var(--text-primary)",
            }}
          />
          <input
            type="text"
            list={datalistId}
            value={newCtxText}
            onChange={(e) => setNewCtxText(e.target.value)}
            placeholder="256K"
            className="w-[84px] rounded-md px-2 py-1 text-center font-mono text-[12px] outline-none select-text"
            style={{
              backgroundColor: "var(--bg-canvas)",
              boxShadow: "inset 0 0 0 1px var(--border-default)",
              color: "var(--text-primary)",
            }}
          />
          <button
            type="button"
            onClick={handleAddRow}
            className="navis-accent-btn rounded-md px-2.5 py-1 text-[11.5px] font-medium"
          >
            添加
          </button>
          <button
            type="button"
            onClick={() => setAddingRow(false)}
            className="cds-ghost-btn rounded-md px-2 py-1 text-[11.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            取消
          </button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[12px]">
          <thead>
            <tr
              style={{
                color: "var(--text-muted)",
                borderBottom: "1px solid var(--border-hairline)",
              }}
            >
              <th className="w-10 py-2 pl-3.5 whitespace-nowrap font-medium">启用</th>
              <th className="py-2 pr-3 whitespace-nowrap font-medium">模型 ID</th>
              <th className="w-[88px] py-2 pr-3 whitespace-nowrap font-medium">上下文</th>
              <th className="py-2 pr-3 whitespace-nowrap font-medium">思考强度</th>
              <th className="py-2 pr-3 whitespace-nowrap font-medium">能力标签</th>
              <th className="w-16 py-2 pr-3 text-right whitespace-nowrap font-medium">默认</th>
            </tr>
          </thead>
          <tbody>
            {specs.map((spec) => {
              const isEnabled = spec.enabled !== false;
              const lastEnabled = isEnabled && enabledCount === 1;
              const isDefault = spec.id === defaultModel;
              const efforts = spec.supportedEfforts ?? ["off", "low", "med", "high"];
              const caps = spec.capabilities ?? ["tools"];
              const showDistinctDisplayName =
                Boolean(spec.displayName) &&
                spec.displayName!.replace(/[\s\-_]+/g, "").toLowerCase() !==
                  spec.id.replace(/[\s\-_]+/g, "").toLowerCase();

              return (
                <tr
                  key={spec.id}
                  className="navis-row-hover transition-colors"
                  style={{ opacity: isEnabled ? 1 : 0.55 }}
                >
                  <td className="py-2.5 pl-3.5 align-middle whitespace-nowrap">
                    <input
                      type="checkbox"
                      checked={isEnabled}
                      disabled={readOnly || lastEnabled}
                      title={lastEnabled ? "至少保留一个启用的模型" : undefined}
                      onChange={() => handleToggleEnabled(spec.id)}
                      aria-label={`启用 ${spec.id}`}
                      className="size-3.5 cursor-pointer accent-[var(--accent)]"
                    />
                  </td>

                  <td className="py-2.5 pr-3 align-middle whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <span
                        className="font-mono text-[12px] font-medium"
                        style={{ color: "var(--text-primary)" }}
                      >
                        {spec.id}
                      </span>
                      {showDistinctDisplayName && (
                        <span
                          className="text-[11px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {spec.displayName}
                        </span>
                      )}
                    </div>
                  </td>

                  <td className="py-2.5 pr-3 align-middle whitespace-nowrap">
                    {readOnly ? (
                      <span
                        className="inline-block rounded-md px-2 py-0.5 font-mono text-[11.5px]"
                        style={{
                          backgroundColor: "var(--bg-elevated)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        {formatContextWindow(spec.maxContextSize)}
                      </span>
                    ) : (
                      <ContextWindowInput
                        value={spec.maxContextSize}
                        datalistId={datalistId}
                        onCommit={(tokens) => handleUpdateContext(spec.id, tokens)}
                      />
                    )}
                  </td>

                  <td className="py-2.5 pr-3 align-middle whitespace-nowrap">
                    <div className="flex items-center gap-1">
                      {efforts.map((ef) => {
                        const st = EFFORT_BADGE_STYLE[ef] ?? EFFORT_BADGE_STYLE.med;
                        return (
                          <button
                            key={ef}
                            type="button"
                            disabled={readOnly}
                            onClick={() => handleToggleEffort(spec.id, ef)}
                            title={readOnly ? undefined : "点击切换是否支持该强度"}
                            className="rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium transition-opacity"
                            style={{ backgroundColor: st.bg, color: st.fg }}
                          >
                            {EFFORT_LABELS_ZH[ef] ?? ef}
                          </button>
                        );
                      })}
                    </div>
                  </td>

                  <td className="py-2.5 pr-3 align-middle whitespace-nowrap">
                    <div className="flex items-center gap-1">
                      {caps.filter((cap) => readOnly || cap !== "vision").map((cap) => (
                        <span
                          key={cap}
                          className="rounded px-1.5 py-0.5 text-[10.5px]"
                          style={{
                            backgroundColor: "var(--bg-hover)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {CAPABILITY_LABELS_ZH[cap] ?? cap}
                        </span>
                      ))}
                      {!readOnly && onChangeSpecs && (
                        <button
                          type="button"
                          aria-label={`${spec.id} 视觉`}
                          aria-pressed={caps.includes("vision")}
                          title="切换图片输入支持，请确认模型具备视觉能力"
                          className="rounded border border-dashed px-1.5 py-0.5 text-[10.5px] aria-pressed:border-solid aria-pressed:text-[var(--accent)]"
                          onClick={() => onChangeSpecs(specs.map((item) =>
                            item.id !== spec.id ? item : {
                              ...item,
                              capabilities: caps.includes("vision")
                                ? caps.filter((cap) => cap !== "vision")
                                : [...caps, "vision"],
                            },
                          ))}
                        >
                          {caps.includes("vision") ? "视觉 ✓" : "+ 视觉"}
                        </button>
                      )}
                    </div>
                  </td>

                  <td className="py-2.5 pr-3 text-right align-middle whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        disabled={!onChangeDefaultModel || !isEnabled}
                        onClick={() => onChangeDefaultModel?.(spec.id)}
                        title={isDefault ? "当前默认模型" : "设为默认模型"}
                        aria-label={`设 ${spec.id} 为默认模型`}
                        className="rounded p-1 transition-colors"
                        style={{
                          color: isDefault ? "var(--warning)" : "var(--text-muted)",
                        }}
                      >
                        <Star
                          className="size-3.5"
                          fill={isDefault ? "currentColor" : "none"}
                        />
                      </button>
                      {!readOnly && specs.length > 1 && onChangeSpecs && (
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(spec.id)}
                          disabled={lastEnabled}
                          title={lastEnabled ? "至少保留一个启用的模型" : "删除该模型行"}
                          aria-label={`删除 ${spec.id}`}
                          className="rounded p-1 transition-colors hover:bg-red-500/10"
                          style={{ color: "var(--text-muted)" }}
                        >
                          <Trash2 className="size-3" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
