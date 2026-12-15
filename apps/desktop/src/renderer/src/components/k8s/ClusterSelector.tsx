import { Clock, Search, Server, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { K8sClusterSummary } from "@navis/ipc-contract";
import { useK8sStore } from "../../store/useK8sStore";
import { ClusterStatusLed } from "./ResourceStatusBadge";

export interface ClusterSelectorProps {
  open?: boolean;
  onClose?: () => void;
  onSelectCluster?: (clusterId: string) => void;
}

export function ClusterSelector({
  open: openProp,
  onClose,
  onSelectCluster,
}: ClusterSelectorProps) {
  const storeOpen = useK8sStore((s) => s.clusterSelectorOpen);
  const closeClusterSelector = useK8sStore((s) => s.closeClusterSelector);
  const clusters = useK8sStore((s) => s.clusters);
  const recentClusterIds = useK8sStore((s) => s.recentClusterIds);
  const activeClusterId = useK8sStore((s) => s.activeClusterId);
  const selectCluster = useK8sStore((s) => s.selectCluster);

  const open = openProp ?? storeOpen;
  const close = onClose ?? closeClusterSelector;

  const [query, setQuery] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setHighlightedIndex(0);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const { recentItems, otherItems, flatItems } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = (c: K8sClusterSummary) =>
      !q ||
      c.name.toLowerCase().includes(q) ||
      (c.alias ?? "").toLowerCase().includes(q) ||
      c.contextName.toLowerCase().includes(q) ||
      c.serverUrl.toLowerCase().includes(q);

    const byId = new Map(clusters.map((c) => [c.id, c]));
    const recent: K8sClusterSummary[] = [];
    const seen = new Set<string>();
    for (const id of recentClusterIds) {
      const c = byId.get(id);
      if (c && matches(c)) {
        recent.push(c);
        seen.add(c.id);
      }
    }
    const others = clusters.filter((c) => !seen.has(c.id) && matches(c));
    return {
      recentItems: recent,
      otherItems: others,
      flatItems: [...recent, ...others],
    };
  }, [clusters, recentClusterIds, query]);

  useEffect(() => {
    if (highlightedIndex >= flatItems.length) {
      setHighlightedIndex(Math.max(0, flatItems.length - 1));
    }
  }, [flatItems.length, highlightedIndex]);

  if (!open) return null;

  const choose = (clusterId: string) => {
    close();
    if (onSelectCluster) {
      onSelectCluster(clusterId);
    } else {
      void selectCluster(clusterId, { openOverview: true });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex((i) =>
        flatItems.length === 0 ? 0 : (i + 1) % flatItems.length,
      );
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((i) =>
        flatItems.length === 0
          ? 0
          : (i - 1 + flatItems.length) % flatItems.length,
      );
      return;
    }
    if (e.key === "Enter") {
      const target = flatItems[highlightedIndex];
      if (target) {
        e.preventDefault();
        choose(target.id);
      }
    }
  };

  const renderRow = (c: K8sClusterSummary, idx: number) => {
    const isHighlighted = idx === highlightedIndex;
    const isActive = c.id === activeClusterId;
    const accent = c.colorAccent || "var(--accent)";

    return (
      <button
        key={c.id}
        type="button"
        onMouseEnter={() => setHighlightedIndex(idx)}
        onClick={() => choose(c.id)}
        className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left transition-colors"
        style={{
          backgroundColor: isHighlighted ? "var(--bg-active)" : "transparent",
        }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="h-5 w-1 shrink-0 rounded-full"
            style={{ backgroundColor: accent }}
          />
          <ClusterStatusLed status={c.status} size="sm" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className="truncate text-[13px] font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                {c.alias || c.name}
              </span>
              {isActive && (
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  当前
                </span>
              )}
            </div>
            <div
              className="truncate text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              {c.contextName} · {c.serverUrl}
            </div>
          </div>
        </div>
        <span
          className="shrink-0 font-mono text-[11px]"
          style={{ color: "var(--text-secondary)" }}
        >
          {c.k8sVersion || c.sourceType}
        </span>
      </button>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[14vh]"
      style={{ backgroundColor: "var(--backdrop-scrim)" }}
      onClick={close}
    >
      <div
        data-testid="k8s-cluster-selector"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
        className="w-full max-w-lg overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-default)",
          boxShadow: "var(--shadow-modal)",
        }}
      >
        <div
          className="flex items-center gap-2.5 border-b px-4 py-3"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <Search
            className="size-4 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setHighlightedIndex(0);
            }}
            placeholder="切换 Kubernetes 集群..."
            className="w-full bg-transparent text-[13.5px] outline-none placeholder:text-[var(--text-muted)]"
            style={{ color: "var(--text-primary)" }}
          />
          <button
            type="button"
            onClick={close}
            className="cds-ghost-btn rounded-lg p-1"
            aria-label="关闭集群选择器"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto p-2">
          {flatItems.length === 0 ? (
            <div
              className="flex flex-col items-center py-10 text-center text-[12.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              <Server className="mb-2 size-6" />
              <span>无匹配集群</span>
            </div>
          ) : (
            <>
              {recentItems.length > 0 && (
                <div className="mb-2">
                  <div
                    className="flex items-center gap-1.5 px-3 py-1 text-[10.5px] font-semibold uppercase tracking-wider"
                    style={{ color: "var(--text-muted)" }}
                  >
                    <Clock className="size-3" />
                    <span>最近选择</span>
                  </div>
                  <div className="space-y-0.5">
                    {recentItems.map((c, i) => renderRow(c, i))}
                  </div>
                </div>
              )}

              {otherItems.length > 0 && (
                <div>
                  <div
                    className="px-3 py-1 text-[10.5px] font-semibold uppercase tracking-wider"
                    style={{ color: "var(--text-muted)" }}
                  >
                    全部集群
                  </div>
                  <div className="space-y-0.5">
                    {otherItems.map((c, i) =>
                      renderRow(c, recentItems.length + i),
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
