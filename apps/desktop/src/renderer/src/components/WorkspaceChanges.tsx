import type { CoworkSession, WorkspaceDiffRequest } from "@navis/ipc-contract";
import { ChevronDown, ChevronRight, FileDiff, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { getNavisApi } from "../lib/navisClient";
import {
  parseMultiFileUnifiedDiff,
  UnifiedDiffView,
} from "./turnStatus/UnifiedDiffView";
import { NavisIcon } from "./ui/NavisIcon";

const SCOPE_OPTIONS: Array<{
  id: WorkspaceDiffRequest["scope"];
  label: string;
}> = [
  { id: "unstaged", label: "未暂存" },
  { id: "staged", label: "已暂存" },
  { id: "turn", label: "本轮编辑" },
];

export function WorkspaceChanges({
  session,
}: {
  session: CoworkSession | null;
}) {
  const mounts = session?.mounts.filter((item) => item.mode !== "off") ?? [];
  const [selected, setSelected] = useState("");
  const mountId =
    mounts.find((item) => item.id === selected)?.id ?? mounts[0]?.id;
  const [scope, setScope] = useState<WorkspaceDiffRequest["scope"]>("unstaged");
  const [refresh, setRefresh] = useState(0);
  const [diff, setDiff] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>(
    {},
  );
  const sessionId = session?.id;

  useEffect(() => {
    if (!sessionId || !mountId) return;
    let active = true;
    setDiff(null);
    setError("");
    void getNavisApi()
      .cowork.workspaceDiff({ sessionId, mountId, scope })
      .then(
        (text) => {
          if (active) setDiff(text);
        },
        (err) => {
          if (active) setError(String(err.message ?? err));
        },
      );
    return () => {
      active = false;
    };
  }, [sessionId, mountId, scope, refresh, session?.status]);

  const parsedFiles = useMemo(
    () => (diff ? parseMultiFileUnifiedDiff(diff) : []),
    [diff],
  );

  if (!mountId || !sessionId) {
    return (
      <div
        className="mt-2 rounded-xl border border-dashed px-4 py-8 text-center text-[12px]"
        style={{
          borderColor: "var(--border-default)",
          color: "var(--ink-tertiary)",
        }}
      >
        添加 Git 工作目录并开始对话后可查看变更
      </div>
    );
  }

  return (
    <div
      data-testid="workspace-changes-panel"
      className="space-y-3 pt-2 text-[12px]"
      style={{ color: "var(--ink-primary)" }}
    >
      {/* Styled mount selector + refresh */}
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <select
            aria-label="工作目录"
            value={mountId}
            onChange={(e) => setSelected(e.target.value)}
            className="w-full appearance-none rounded-lg border py-1.5 pr-7 pl-2.5 text-[12px] font-medium outline-none focus-visible:border-[var(--border-focus)]"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--ink-primary)",
            }}
          >
            {mounts.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <ChevronDown
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2"
            style={{ color: "var(--ink-tertiary)" }}
          />
        </div>

        <button
          type="button"
          className="navis-row-hover flex size-7 shrink-0 items-center justify-center rounded-lg border"
          style={{
            borderColor: "var(--border-subtle)",
            color: "var(--ink-secondary)",
          }}
          aria-label="刷新变更"
          title="刷新变更"
          onClick={() => setRefresh((i) => i + 1)}
        >
          <NavisIcon icon={RefreshCw} scale="xs" />
        </button>
      </div>

      {/* Segmented scope filter */}
      <div
        role="group"
        aria-label="变更范围"
        className="grid grid-cols-3 gap-1 rounded-lg p-0.5 text-[11px]"
        style={{ backgroundColor: "var(--bg-hover)" }}
      >
        {SCOPE_OPTIONS.map((opt) => {
          const active = scope === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => setScope(opt.id)}
              className="rounded-md py-1 font-medium transition-colors"
              style={
                active
                  ? {
                      backgroundColor: "var(--bg-elevated)",
                      color: "var(--ink-primary)",
                      boxShadow: "var(--shadow-xs)",
                    }
                  : { color: "var(--ink-secondary)" }
              }
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <p className="text-[11px]" style={{ color: "var(--ink-tertiary)" }}>
        {scope === "turn"
          ? "按编辑工具记录筛选，含文件中其他未提交的修改。"
          : "显示目录内已跟踪文件的 Git 差异。"}
      </p>

      {error ? (
        <div
          className="rounded-xl border px-3 py-2.5 text-[11.5px]"
          style={{
            backgroundColor: "var(--sem-danger-soft)",
            borderColor: "var(--sem-danger-border)",
            color: "var(--sem-danger)",
          }}
        >
          {error}
        </div>
      ) : diff === null ? (
        <div
          className="py-6 text-center text-[11.5px]"
          style={{ color: "var(--ink-tertiary)" }}
        >
          读取中…
        </div>
      ) : parsedFiles.length === 0 ? (
        <div
          className="rounded-xl border border-dashed px-3.5 py-6 text-center text-[11.5px]"
          style={{
            borderColor: "var(--border-default)",
            color: "var(--ink-tertiary)",
          }}
        >
          暂无变更
        </div>
      ) : (
        <div className="space-y-2.5">
          {parsedFiles.map((fileDiff) => {
            const collapsed = Boolean(collapsedFiles[fileDiff.filePath]);
            return (
              <div
                key={fileDiff.filePath}
                className="overflow-hidden rounded-xl border"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <button
                  type="button"
                  aria-expanded={!collapsed}
                  onClick={() =>
                    setCollapsedFiles((prev) => ({
                      ...prev,
                      [fileDiff.filePath]: !prev[fileDiff.filePath],
                    }))
                  }
                  className="flex w-full items-center gap-2 px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                >
                  {collapsed ? (
                    <ChevronRight
                      className="size-3.5 shrink-0"
                      style={{ color: "var(--ink-tertiary)" }}
                    />
                  ) : (
                    <ChevronDown
                      className="size-3.5 shrink-0"
                      style={{ color: "var(--ink-tertiary)" }}
                    />
                  )}
                  <NavisIcon
                    icon={FileDiff}
                    scale="xs"
                    style={{ color: "var(--accent)" }}
                  />
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-[11.5px] font-medium"
                    style={{ color: "var(--ink-primary)" }}
                    title={fileDiff.filePath}
                  >
                    {fileDiff.filePath}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] font-medium tabular-nums">
                    <span style={{ color: "var(--sem-success)" }}>
                      +{fileDiff.added}
                    </span>
                    <span style={{ color: "var(--sem-danger)" }}>
                      -{fileDiff.removed}
                    </span>
                  </span>
                </button>

                {!collapsed && (
                  <div
                    className="border-t p-1.5"
                    style={{ borderColor: "var(--border-hairline)" }}
                  >
                    <UnifiedDiffView
                      filePath={fileDiff.filePath}
                      unifiedDiff={fileDiff.rawDiff}
                      compact
                      maxHeight={260}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
