import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Blocks,
  ChevronRight,
  Code2,
  RefreshCw,
  Search,
} from "lucide-react";
import type { K8sCrdDescriptor } from "@navis/ipc-contract";
import { cn } from "../../lib/utils";
import { useK8sStore } from "../../store/useK8sStore";
import { ResourceTable } from "./ResourceTable";

export function crdToGvr(crd: K8sCrdDescriptor): string {
  return crd.group
    ? `${crd.group}/${crd.version}/${crd.plural}`
    : `${crd.version}/${crd.plural}`;
}

export interface CustomResourcesViewProps {
  clusterId: string;
  tabId: string;
  initialCrd?: K8sCrdDescriptor;
  className?: string;
}

export function CustomResourcesView({
  clusterId,
  tabId,
  initialCrd,
  className,
}: CustomResourcesViewProps) {
  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const fetchCapabilities = useK8sStore((s) => s.fetchCapabilities);
  const openDockTab = useK8sStore((s) => s.openDockTab);

  const [selectedCrd, setSelectedCrd] = useState<K8sCrdDescriptor | null>(
    initialCrd ?? null,
  );
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    setSelectedCrd(initialCrd ?? null);
  }, [initialCrd, clusterId]);

  useEffect(() => {
    if (!capabilities && clusterId) {
      void fetchCapabilities(clusterId);
    }
  }, [capabilities, clusterId, fetchCapabilities]);

  const crds = useMemo(() => capabilities?.crds ?? [], [capabilities?.crds]);

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const c of crds) {
      if (c.group) set.add(c.group);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [crds]);

  const filteredCrds = useMemo(() => {
    const q = query.trim().toLowerCase();
    return crds.filter((c) => {
      if (groupFilter !== "all" && c.group !== groupFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.kind.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        c.plural.toLowerCase().includes(q) ||
        c.shortNames.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [crds, groupFilter, query]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await fetchCapabilities(clusterId, true);
    } finally {
      setRefreshing(false);
    }
  };

  if (selectedCrd) {
    const gvr = crdToGvr(selectedCrd);
    return (
      <div
        className={cn("flex h-full flex-col", className)}
        style={{ backgroundColor: "var(--bg-canvas)" }}
      >
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2"
          style={{
            backgroundColor: "var(--bg-elevated)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex min-w-0 items-center gap-2 text-[12px]">
            <button
              type="button"
              onClick={() => setSelectedCrd(null)}
              className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px]"
              style={{ borderColor: "var(--border-subtle)" }}
            >
              <ArrowLeft className="size-3.5" />
              <span>CRDs</span>
            </button>
            <ChevronRight
              className="size-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
            <span
              className="truncate font-semibold"
              style={{ color: "var(--text-primary)" }}
            >
              {selectedCrd.kind}
            </span>
            <span
              className="truncate font-mono text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              {selectedCrd.group}/{selectedCrd.version}
            </span>
            <span
              className="rounded px-1.5 py-0.5 text-[10.5px]"
              style={{
                backgroundColor: "var(--bg-hover)",
                color: "var(--text-secondary)",
              }}
            >
              {selectedCrd.scope}
            </span>
            {selectedCrd.printerColumns.length > 0 && (
              <span
                className="rounded px-1.5 py-0.5 text-[10.5px]"
                style={{
                  backgroundColor: "var(--accent-soft)",
                  color: "var(--accent)",
                }}
              >
                {selectedCrd.printerColumns.length} Printer Columns
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              openDockTab({
                type: "yaml-editor",
                clusterId,
                gvr: "apiextensions.k8s.io/v1/customresourcedefinitions",
                resourceName: selectedCrd.name,
                title: `CRD: ${selectedCrd.kind}`,
              })
            }
            className="cds-ghost-btn flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11.5px]"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <Code2 className="size-3.5" />
            <span>查看 CRD YAML</span>
          </button>
        </div>

        <div className="min-h-0 flex-1">
          <ResourceTable
            clusterId={clusterId}
            gvr={gvr}
            tabId={tabId}
            title={`${selectedCrd.kind} (${selectedCrd.group})`}
            namespaced={selectedCrd.scope === "Namespaced"}
            printerColumns={selectedCrd.printerColumns}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn("flex h-full flex-col", className)}
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-2">
          <Blocks className="size-4" style={{ color: "var(--accent)" }} />
          <h2
            className="text-[13.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            Custom Resource Definitions
          </h2>
          <span
            className="rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-secondary)",
            }}
          >
            {filteredCrds.length} / {crds.length}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
            aria-label="筛选 API Group"
            className="max-w-[200px] rounded-lg border px-2 py-1 text-[11.5px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-default)",
              color: "var(--text-primary)",
            }}
          >
            <option value="all">All API Groups ({groups.length})</option>
            {groups.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索 Kind / Group / ShortName…"
              className="w-56 rounded-lg border py-1 pr-2.5 pl-8 text-[11.5px] outline-none"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-default)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg border"
            style={{ borderColor: "var(--border-subtle)" }}
            title="刷新 CRD 列表"
          >
            <RefreshCw
              className={cn("size-3.5", refreshing && "animate-spin")}
            />
          </button>
        </div>
      </div>

      {/* Definitions Table */}
      <div className="min-h-0 flex-1 overflow-auto">
        {filteredCrds.length === 0 ? (
          <div
            className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center"
            style={{ color: "var(--text-muted)" }}
          >
            <Blocks className="size-8 opacity-40" />
            <p
              className="text-[13px]"
              style={{ color: "var(--text-secondary)" }}
            >
              {crds.length === 0
                ? "当前集群暂未发现 CustomResourceDefinition"
                : "没有匹配的 CRD"}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr
                className="sticky top-0 z-10 border-b text-[11px] font-medium"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-muted)",
                }}
              >
                <th className="px-3 py-2">Kind</th>
                <th className="px-3 py-2">Group</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2">Scope</th>
                <th className="px-3 py-2">Short Names</th>
                <th className="px-3 py-2">Additional Printer Columns</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredCrds.map((crd) => (
                <tr
                  key={crd.name}
                  onClick={() => setSelectedCrd(crd)}
                  className="navis-row-hover cursor-pointer border-b"
                  style={{ borderColor: "var(--border-hairline)" }}
                >
                  <td
                    className="px-3 py-2 font-semibold"
                    style={{ color: "var(--accent)" }}
                  >
                    {crd.kind}
                  </td>
                  <td
                    className="px-3 py-2 font-mono text-[11.5px]"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {crd.group}
                  </td>
                  <td
                    className="px-3 py-2 font-mono text-[11.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {crd.version}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className="rounded px-1.5 py-0.5 text-[10.5px]"
                      style={{
                        backgroundColor: "var(--bg-hover)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {crd.scope}
                    </span>
                  </td>
                  <td
                    className="px-3 py-2 font-mono text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {crd.shortNames.length > 0
                      ? crd.shortNames.join(", ")
                      : "—"}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap gap-1">
                      {crd.printerColumns.length === 0 ? (
                        <span style={{ color: "var(--text-muted)" }}>—</span>
                      ) : (
                        crd.printerColumns.slice(0, 5).map((col) => (
                          <span
                            key={col.name}
                            className="rounded px-1.5 py-0.5 text-[10.5px]"
                            style={{
                              backgroundColor: "var(--bg-hover)",
                              color: "var(--text-secondary)",
                            }}
                            title={`${col.name}: ${col.jsonPath}`}
                          >
                            {col.name}
                          </span>
                        ))
                      )}
                      {crd.printerColumns.length > 5 && (
                        <span
                          className="text-[10.5px]"
                          style={{ color: "var(--text-muted)" }}
                        >
                          +{crd.printerColumns.length - 5}
                        </span>
                      )}
                    </div>
                  </td>
                  <td
                    className="px-3 py-2 text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setSelectedCrd(crd)}
                        className="cds-ghost-btn rounded-md border px-2 py-1 text-[11px]"
                        style={{
                          borderColor: "var(--border-subtle)",
                          color: "var(--accent)",
                        }}
                      >
                        打开列表
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          openDockTab({
                            type: "yaml-editor",
                            clusterId,
                            gvr: "apiextensions.k8s.io/v1/customresourcedefinitions",
                            resourceName: crd.name,
                            title: `CRD: ${crd.kind}`,
                          })
                        }
                        className="cds-ghost-btn flex size-6 items-center justify-center rounded-md border"
                        style={{ borderColor: "var(--border-subtle)" }}
                        title="查看 CRD YAML"
                      >
                        <Code2 className="size-3" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
