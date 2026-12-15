import { Check, ChevronDown, Layers, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../../lib/utils";
import { useK8sStore } from "../../store/useK8sStore";
import { Popover } from "../ui";

export interface NamespaceFilterProps {
  clusterId: string;
  namespaces?: string[];
  selectedNamespaces?: string[];
  onChange?: (namespaces: string[]) => void;
  disabled?: boolean;
  className?: string;
}

const EMPTY_LIST: string[] = [];

export function NamespaceFilter({
  clusterId,
  namespaces: namespacesProp,
  selectedNamespaces: selectedProp,
  onChange,
  disabled = false,
  className,
}: NamespaceFilterProps) {
  const storeNamespaces = useK8sStore(
    (s) => s.namespacesByCluster[clusterId] ?? EMPTY_LIST,
  );
  const storeSelected = useK8sStore(
    (s) => s.selectedNamespacesByCluster[clusterId] ?? EMPTY_LIST,
  );
  const cluster = useK8sStore((s) =>
    s.clusters.find((c) => c.id === clusterId),
  );
  const setSelectedNamespaces = useK8sStore((s) => s.setSelectedNamespaces);
  const fetchNamespaces = useK8sStore((s) => s.fetchNamespaces);

  const selected = selectedProp ?? storeSelected;
  const availableNamespaces = useMemo(() => {
    const base = namespacesProp ?? storeNamespaces;
    const accessible = cluster?.accessibleNamespaces ?? EMPTY_LIST;
    const merged = Array.from(new Set([...base, ...accessible, ...selected]));
    return merged.sort((a, b) => a.localeCompare(b));
  }, [namespacesProp, storeNamespaces, cluster?.accessibleNamespaces, selected]);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    if (availableNamespaces.length === 0 && clusterId) {
      void fetchNamespaces(clusterId);
    }
    const raf = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open, availableNamespaces.length, clusterId, fetchNamespaces]);

  const commit = (next: string[]) => {
    if (onChange) {
      onChange(next);
    } else {
      setSelectedNamespaces(clusterId, next);
    }
  };

  const handleSelectAll = () => {
    commit([]);
    setOpen(false);
  };

  const handleSelectNamespace = (
    ns: string,
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    const isMulti = e.ctrlKey || e.metaKey;
    if (!isMulti) {
      commit([ns]);
      setOpen(false);
      return;
    }
    if (selected.includes(ns)) {
      commit(selected.filter((item) => item !== ns));
    } else {
      commit([...selected, ns]);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return availableNamespaces;
    return availableNamespaces.filter((ns) => ns.toLowerCase().includes(q));
  }, [availableNamespaces, query]);

  const label =
    selected.length === 0
      ? "All namespaces"
      : selected.length === 1
        ? selected[0]
        : `${selected.length} namespaces`;

  const isFiltered = selected.length > 0;

  return (
    <div className={cn("relative inline-block shrink-0", className)}>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="k8s-namespace-filter"
        className="cds-btn-secondary flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[12px] font-medium disabled:opacity-50"
        style={{
          backgroundColor: isFiltered
            ? "var(--accent-soft)"
            : "var(--bg-elevated)",
          color: isFiltered ? "var(--accent)" : "var(--text-primary)",
        }}
        title="点击单选，Ctrl/Cmd+点击多选"
      >
        <Layers
          className="size-3.5 shrink-0"
          style={{ color: isFiltered ? "var(--accent)" : "var(--text-muted)" }}
        />
        <span className="max-w-[140px] truncate">{label}</span>
        <ChevronDown
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150",
            open && "rotate-180",
          )}
          style={{ color: isFiltered ? "var(--accent)" : "var(--text-muted)" }}
        />
      </button>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        align="start"
        ariaLabel="命名空间过滤"
        className="flex w-64 flex-col p-1.5"
      >
        <div
          className="mb-1.5 flex items-center gap-1.5 rounded-lg border px-2 py-1"
          style={{
            backgroundColor: "var(--bg-code)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <Search
            className="size-3.5 shrink-0"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤 Namespace..."
            className="w-full bg-transparent text-[12px] outline-none placeholder:text-[var(--text-muted)]"
            style={{ color: "var(--text-primary)" }}
          />
        </div>

        <button
          type="button"
          onClick={handleSelectAll}
          className="navis-row-hover flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium"
          style={{
            color:
              selected.length === 0 ? "var(--accent)" : "var(--text-primary)",
            backgroundColor:
              selected.length === 0 ? "var(--accent-soft)" : "transparent",
          }}
        >
          <span>All namespaces</span>
          {selected.length === 0 && <Check className="size-3.5 shrink-0" />}
        </button>

        <div className="mt-1.5 max-h-60 space-y-0.5 overflow-y-auto">
          {filtered.length === 0 ? (
            <div
              className="px-2.5 py-3 text-center text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              无匹配命名空间
            </div>
          ) : (
            filtered.map((ns) => {
              const active = selected.includes(ns);
              return (
                <button
                  key={ns}
                  type="button"
                  onClick={(e) => handleSelectNamespace(ns, e)}
                  className="navis-row-hover flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12px]"
                  style={{
                    color: active ? "var(--accent)" : "var(--text-primary)",
                    backgroundColor: active
                      ? "var(--accent-soft)"
                      : "transparent",
                    fontWeight: active ? 500 : 400,
                  }}
                >
                  <span className="truncate">{ns}</span>
                  {active && <Check className="size-3.5 shrink-0" />}
                </button>
              );
            })
          )}
        </div>

        <div
          className="mt-1.5 px-2.5 py-0.5 text-[10.5px]"
          style={{
            color: "var(--text-muted)",
          }}
        >
          单击直达单选 · Ctrl/Cmd+单击多选
        </div>
      </Popover>
    </div>
  );
}
