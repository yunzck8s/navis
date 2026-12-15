import type { K8sCompactItem } from "@navis/ipc-contract";
import { Copy, FileCode2, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useK8sStore } from "../../../store/useK8sStore";
import { Button, IconButton, SegmentedControl } from "../../ui";
import { isRbacVerbAllowed } from "../ResourceActionMenu";
import { objectToYaml } from "../YamlEditorTab";

export interface YamlJsonTabProps {
  clusterId: string;
  item: K8sCompactItem;
  rawObj: Record<string, unknown>;
}

export function YamlJsonTab({ clusterId, item, rawObj }: YamlJsonTabProps) {
  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const openDockTab = useK8sStore((s) => s.openDockTab);

  const [format, setFormat] = useState<"yaml" | "json">("yaml");
  const [searchQuery, setSearchQuery] = useState("");
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const canEditYaml =
    isRbacVerbAllowed(capabilities, item.gvr, "patch") ||
    isRbacVerbAllowed(capabilities, item.gvr, "update");

  const formattedText = useMemo(() => {
    if (format === "json") {
      return JSON.stringify(rawObj, null, 2);
    }
    return objectToYaml(rawObj, 0, { showManagedFields: false });
  }, [format, rawObj]);

  const { lines, matchCount } = useMemo(() => {
    const allLines = formattedText.split("\n");
    const needle = searchQuery.trim().toLowerCase();
    if (!needle) {
      return { lines: allLines, matchCount: 0 };
    }
    let count = 0;
    for (const line of allLines) {
      const lower = line.toLowerCase();
      let idx = 0;
      while ((idx = lower.indexOf(needle, idx)) !== -1) {
        count += 1;
        idx += needle.length;
      }
    }
    return { lines: allLines, matchCount: count };
  }, [formattedText, searchQuery]);

  const handleCopy = async () => {
    if (!formattedText) return;
    try {
      await navigator.clipboard?.writeText(formattedText);
      setCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopied(false), 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleOpenInEditor = () => {
    openDockTab({
      type: "yaml-editor",
      clusterId,
      title: `YAML: ${item.kind}/${item.name}`,
      gvr: item.gvr,
      namespace: item.namespace,
      resourceName: item.name,
    });
  };

  const trimmedQuery = searchQuery.trim();

  return (
    <div className="flex h-full flex-col space-y-2.5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          size="sm"
          value={format}
          onChange={setFormat}
          ariaLabel="Manifest 格式切换"
          options={[
            { value: "yaml", label: "YAML" },
            { value: "json", label: "JSON" },
          ]}
        />

        <div className="flex items-center gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            success={copied}
            successLabel="已复制"
            leftIcon={<Copy className="size-3" />}
            onClick={() => void handleCopy()}
          >
            复制 {format.toUpperCase()}
          </Button>
          <Button
            size="xs"
            variant="secondary"
            disabled={!canEditYaml}
            leftIcon={<FileCode2 className="size-3" />}
            onClick={handleOpenInEditor}
          >
            在编辑器中打开
          </Button>
        </div>
      </div>

      {/* Search bar */}
      <div
        className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <Search className="size-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="搜索 YAML / JSON 内容..."
          aria-label="搜索 Manifest 内容"
          className="min-w-0 flex-1 bg-transparent text-[12px] outline-none"
          style={{ color: "var(--text-primary)" }}
        />
        {trimmedQuery && (
          <>
            <span
              className="shrink-0 font-mono text-[11px] tabular-nums"
              style={{
                color:
                  matchCount > 0 ? "var(--accent)" : "var(--text-muted)",
              }}
            >
              {matchCount} 处匹配
            </span>
            <IconButton
              size="xs"
              variant="ghost"
              aria-label="清除搜索"
              onClick={() => setSearchQuery("")}
              icon={<X className="size-3" />}
            />
          </>
        )}
      </div>

      {/* Code viewport */}
      <div
        className="min-h-0 flex-1 overflow-auto rounded-xl border p-3 font-mono text-[11.5px] leading-relaxed select-text"
        style={{
          backgroundColor: "var(--bg-code)",
          borderColor: "var(--border-subtle)",
          color: "var(--text-primary)",
        }}
      >
        {lines.map((line, idx) => {
          if (!trimmedQuery) {
            return (
              <div key={idx} className="whitespace-pre">
                {line || " "}
              </div>
            );
          }
          const lower = line.toLowerCase();
          const needle = trimmedQuery.toLowerCase();
          if (!lower.includes(needle)) {
            return (
              <div
                key={idx}
                className="whitespace-pre opacity-55"
              >
                {line || " "}
              </div>
            );
          }
          const segments: Array<{ text: string; hit: boolean }> = [];
          let cursor = 0;
          let pos = lower.indexOf(needle, cursor);
          while (pos !== -1) {
            if (pos > cursor) {
              segments.push({ text: line.slice(cursor, pos), hit: false });
            }
            segments.push({
              text: line.slice(pos, pos + needle.length),
              hit: true,
            });
            cursor = pos + needle.length;
            pos = lower.indexOf(needle, cursor);
          }
          if (cursor < line.length) {
            segments.push({ text: line.slice(cursor), hit: false });
          }

          return (
            <div key={idx} className="whitespace-pre">
              {segments.map((seg, sIdx) =>
                seg.hit ? (
                  <mark
                    key={sIdx}
                    className="rounded-xs px-0.5"
                    style={{
                      backgroundColor: "var(--warning-soft)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {seg.text}
                  </mark>
                ) : (
                  <span key={sIdx}>{seg.text}</span>
                ),
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
