import type { SshHostSummary } from "@navis/ipc-contract";
import { flexRender, type SortingState } from "@tanstack/react-table";
import {
  getCoreRowModel,
  getSortedRowModel,
  type LegacyColumnDef,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  Check,
  Copy,
  CopyPlus,
  MoreVertical,
  Pencil,
  Plug,
  PowerOff,
  Server,
  Star,
  Terminal,
  Trash2,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { getEnvTag, isProdEnv, resolveOpsAccent } from "../../lib/opsTheme";
import { cn } from "../../lib/utils";
import { useSshStore } from "../../store/useSshStore";
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  type DropdownMenuItem,
  IconButton,
} from "../ui";
import { openEditHostModal } from "./sshUiEvents";

export interface SshHostTableProps {
  hosts: SshHostSummary[];
}

function getOsBadgeLabel(host: SshHostSummary): string {
  const raw = `${host.osInfo?.distro ?? ""} ${host.osInfo?.name ?? ""}`
    .trim()
    .toLowerCase();
  if (raw.includes("ubuntu")) return "UBU";
  if (raw.includes("debian")) return "DEB";
  if (raw.includes("centos") || raw.includes("rhel") || raw.includes("rocky"))
    return "RHL";
  if (raw.includes("alpine")) return "ALP";
  if (raw.includes("arch")) return "ARC";
  if (raw.includes("darwin") || raw.includes("mac")) return "MAC";
  return "LNX";
}

function RowMoreMenu({
  host,
  onDeleteRequest,
}: {
  host: SshHostSummary;
  onDeleteRequest: (host: SshHostSummary) => void;
}) {
  const duplicateHost = useSshStore((s) => s.duplicateHost);
  const toggleFavorite = useSshStore((s) => s.toggleFavorite);
  const disconnectHost = useSshStore((s) => s.disconnectHost);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const items: DropdownMenuItem[] = [
    {
      id: "duplicate",
      label: "复制副本",
      icon: <CopyPlus className="size-3.5" />,
      onSelect: () => void duplicateHost(host.id),
    },
    {
      id: "favorite",
      label: host.favorite ? "取消收藏" : "加入收藏",
      icon: <Star className="size-3.5" />,
      onSelect: () => void toggleFavorite(host.id),
    },
    {
      id: "disconnect",
      label: "断开连接",
      icon: <PowerOff className="size-3.5" />,
      disabled: host.status === "disconnected",
      onSelect: () => void disconnectHost(host.id),
    },
    {
      id: "delete",
      label: "删除主机",
      icon: <Trash2 className="size-3.5" />,
      danger: true,
      separator: true,
      onSelect: () => onDeleteRequest(host),
    },
  ];

  return (
    <>
      <IconButton
        ref={triggerRef}
        size="xs"
        variant="ghost"
        aria-label={`更多操作 ${host.title}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        icon={<MoreVertical className="size-3.5" />}
      />
      <DropdownMenu
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        align="end"
        closeOnScroll
        ariaLabel={`${host.title} 主机操作`}
        items={items}
      />
    </>
  );
}

export function SshHostTable({ hosts }: SshHostTableProps) {
  const selectedHostIds = useSshStore((s) => s.selectedHostIds);
  const latenciesByHostId = useSshStore((s) => s.latenciesByHostId);
  const lastMutatedHostId = useSshStore((s) => s.lastMutatedHostId);
  const toggleHostSelection = useSshStore((s) => s.toggleHostSelection);
  const setSelectedHostIds = useSshStore((s) => s.setSelectedHostIds);
  const toggleFavorite = useSshStore((s) => s.toggleFavorite);
  const openHostTerminal = useSshStore((s) => s.openHostTerminal);
  const deleteHost = useSshStore((s) => s.deleteHost);

  const [sorting, setSorting] = useState<SortingState>([]);
  const [copiedHostId, setCopiedHostId] = useState<string | null>(null);
  const [pendingDeleteHost, setPendingDeleteHost] =
    useState<SshHostSummary | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const selectedSet = useMemo(() => new Set(selectedHostIds), [selectedHostIds]);
  const allVisibleSelected =
    hosts.length > 0 && hosts.every((h) => selectedSet.has(h.id));

  const copyAddr = (host: SshHostSummary) => {
    const addr = `${host.username}@${host.host}${host.port !== 22 ? `:${host.port}` : ""}`;
    void navigator.clipboard?.writeText?.(addr);
    setCopiedHostId(host.id);
    setTimeout(() => {
      setCopiedHostId((prev) => (prev === host.id ? null : prev));
    }, 1500);
  };

  const columns = useMemo<LegacyColumnDef<SshHostSummary, unknown>[]>(
    () => [
      {
        id: "select",
        size: 34,
        enableSorting: false,
        header: () => (
          <input
            type="checkbox"
            checked={allVisibleSelected}
            aria-label="全选当前主机"
            onChange={(e) => {
              if (e.target.checked) {
                setSelectedHostIds(hosts.map((h) => h.id));
              } else {
                setSelectedHostIds([]);
              }
            }}
            className="size-3.5 cursor-pointer accent-[var(--accent)]"
          />
        ),
        cell: ({ row }) => {
          const host = row.original;
          return (
            <input
              type="checkbox"
              checked={selectedSet.has(host.id)}
              aria-label={`选择主机 ${host.title}`}
              onClick={(e) => e.stopPropagation()}
              onChange={() => toggleHostSelection(host.id)}
              className="size-3.5 cursor-pointer accent-[var(--accent)]"
            />
          );
        },
      },
      {
        id: "favorite",
        size: 30,
        enableSorting: false,
        header: () => null,
        cell: ({ row }) => {
          const host = row.original;
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void toggleFavorite(host.id);
              }}
              aria-label={
                host.favorite ? `取消收藏 ${host.title}` : `收藏 ${host.title}`
              }
              className="flex size-5 cursor-pointer items-center justify-center rounded hover:bg-[var(--bg-hover)]"
              style={{
                color: host.favorite ? "var(--warning)" : "var(--text-muted)",
              }}
            >
              <Star
                className="size-3.5"
                fill={host.favorite ? "currentColor" : "none"}
              />
            </button>
          );
        },
      },
      {
        id: "os",
        size: 48,
        enableSorting: false,
        header: () => <span>系统</span>,
        cell: ({ row }) => {
          const badge = getOsBadgeLabel(row.original);
          return (
            <span
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px]"
              style={{ backgroundColor: "var(--bg-hover)", color: "var(--text-secondary)" }}
              title={row.original.osInfo?.name || "Linux"}
            >
              <Server className="size-2.5 shrink-0" />
              <span>{badge}</span>
            </span>
          );
        },
      },
      {
        id: "latency",
        size: 74,
        accessorFn: (row) =>
          latenciesByHostId[row.id]?.latencyMs ?? row.latencyMs ?? 999_999,
        header: () => <span>延迟</span>,
        cell: ({ row }) => {
          const host = row.original;
          const probe = latenciesByHostId[host.id];
          const ms = probe ? probe.latencyMs : host.latencyMs;
          const unreachable = probe && !probe.reachable;

          if (unreachable) {
            return (
              <span
                className="rounded-full px-1.5 py-0.5 font-mono text-[10.5px]"
                style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}
              >
                超时
              </span>
            );
          }
          if (ms === null || ms === undefined) {
            return <span className="font-mono text-[11px]" style={{ color: "var(--text-muted)" }}>—</span>;
          }
          const rounded = Math.round(ms);
          const tone =
            rounded < 60
              ? { bg: "var(--success-soft)", fg: "var(--success)" }
              : rounded < 180
                ? { bg: "var(--warning-soft)", fg: "var(--warning)" }
                : { bg: "var(--danger-soft)", fg: "var(--danger)" };
          return (
            <span
              className="rounded-full px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums"
              style={{ backgroundColor: tone.bg, color: tone.fg }}
            >
              {rounded}ms
            </span>
          );
        },
      },
      {
        id: "title",
        accessorKey: "title",
        size: 210,
        header: () => <span>主机名称</span>,
        cell: ({ row }) => {
          const host = row.original;
          const accent = resolveOpsAccent(host);
          const envTag = getEnvTag(host);
          return (
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: accent }}
              />
              <span
                className="truncate text-[12.5px] font-medium"
                style={{ color: "var(--text-primary)" }}
                title={host.title}
              >
                {host.title}
              </span>
              {envTag && (
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wide"
                  style={{
                    backgroundColor:
                      envTag.tone === "danger"
                        ? "var(--danger-soft)"
                        : envTag.tone === "warning"
                          ? "var(--warning-soft)"
                          : "var(--bg-hover)",
                    color:
                      envTag.tone === "danger"
                        ? "var(--danger)"
                        : envTag.tone === "warning"
                          ? "var(--warning)"
                          : "var(--text-secondary)",
                  }}
                >
                  {envTag.label}
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "address",
        accessorFn: (row) => `${row.username}@${row.host}:${row.port}`,
        size: 210,
        header: () => <span>地址</span>,
        cell: ({ row }) => {
          const host = row.original;
          const addr = `${host.username}@${host.host}:${host.port}`;
          const copied = copiedHostId === host.id;
          return (
            <div className="group/addr flex min-w-0 items-center gap-1">
              <span
                className="truncate font-mono text-[11.5px]"
                style={{ color: "var(--text-secondary)" }}
                title={addr}
              >
                {addr}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  copyAddr(host);
                }}
                aria-label={`复制地址 ${addr}`}
                className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded opacity-0 transition-opacity hover:bg-[var(--bg-hover)] group-hover/addr:opacity-100"
                style={{ color: "var(--text-muted)" }}
                title="复制地址"
              >
                {copied ? (
                  <Check className="size-3" style={{ color: "var(--success)" }} />
                ) : (
                  <Copy className="size-3" />
                )}
              </button>
            </div>
          );
        },
      },
      {
        id: "source",
        size: 96,
        accessorKey: "source",
        header: () => <span>来源</span>,
        cell: ({ row }) => (
          <span
            className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
            style={{
              backgroundColor: "var(--bg-hover)",
              color: "var(--text-muted)",
            }}
          >
            {row.original.source === "ssh_config" ? "~/.ssh/config" : "手动"}
          </span>
        ),
      },
      {
        id: "note",
        size: 160,
        accessorKey: "note",
        header: () => <span>备注</span>,
        cell: ({ row }) => (
          <span
            className="block truncate text-[11.5px]"
            style={{ color: "var(--text-muted)" }}
            title={row.original.note || undefined}
          >
            {row.original.note || "—"}
          </span>
        ),
      },
      {
        id: "actions",
        size: 138,
        enableSorting: false,
        header: () => <span className="sr-only">操作</span>,
        cell: ({ row }) => {
          const host = row.original;
          return (
            <div className="flex items-center justify-end gap-1">
              <Button
                variant="secondary"
                size="xs"
                leftIcon={
                  host.status === "connected" ? (
                    <Terminal className="size-3" />
                  ) : (
                    <Plug className="size-3" />
                  )
                }
                onClick={(e) => {
                  e.stopPropagation();
                  openHostTerminal(host.id);
                }}
                data-testid={`ssh-connect-host-${host.id}`}
              >
                连接
              </Button>
              <IconButton
                size="xs"
                variant="ghost"
                aria-label={`编辑主机 ${host.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  openEditHostModal(host);
                }}
                icon={<Pencil className="size-3.5" />}
              />
              <RowMoreMenu host={host} onDeleteRequest={setPendingDeleteHost} />
            </div>
          );
        },
      },
    ],
    [
      allVisibleSelected,
      hosts,
      selectedSet,
      latenciesByHostId,
      copiedHostId,
      setSelectedHostIds,
      toggleHostSelection,
      toggleFavorite,
      openHostTerminal,
    ],
  );

  const table = useLegacyTable({
    data: hosts,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const rows = table.getRowModel().rows;

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => 36,
    overscan: 5,
    initialRect: { width: 960, height: 540 },
  });

  const virtualRows = rowVirtualizer.getVirtualItems();
  const renderedRows =
    virtualRows.length > 0
      ? virtualRows
      : rows.slice(0, 50).map((_, idx) => ({
          index: idx,
          start: idx * 36,
          size: 36,
        }));
  const isDeleteProd = pendingDeleteHost ? isProdEnv(pendingDeleteHost) : false;

  return (
    <div
      data-testid="ssh-host-table"
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {/* Sticky Header */}
      <div
        className="grid shrink-0 items-center border-b px-4 py-1.5 text-[11px] font-medium select-none"
        style={{
          gridTemplateColumns:
            "34px 30px 56px 76px minmax(180px, 1.3fr) minmax(180px, 1.2fr) 104px minmax(110px, 0.9fr) 142px",
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
          color: "var(--text-muted)",
        }}
      >
        {table.getHeaderGroups()[0]?.headers.map((header) => (
          <div
            key={header.id}
            onClick={
              header.column.getCanSort()
                ? header.column.getToggleSortingHandler()
                : undefined
            }
            className={cn(
              "truncate pr-2",
              header.column.getCanSort() &&
                "cursor-pointer hover:text-[var(--text-primary)]",
            )}
          >
            {header.isPlaceholder
              ? null
              : flexRender(header.column.columnDef.header, header.getContext())}
          </div>
        ))}
      </div>

      {/* Virtualized Scroll Body */}
      <div
        ref={scrollContainerRef}
        className="min-h-0 flex-1 overflow-y-auto"
        style={{ backgroundColor: "var(--bg-canvas)" }}
      >
        <div
          className="relative w-full"
          style={{ height: `${Math.max(rowVirtualizer.getTotalSize(), renderedRows.length * 36)}px` }}
        >
          {renderedRows.map((virtualRow) => {
            const row = rows[virtualRow.index];
            if (!row) return null;
            const host = row.original;
            const isSelected = selectedSet.has(host.id);
            const isMutated = lastMutatedHostId === host.id;
            return (
              <div
                key={row.id}
                data-testid={`ssh-host-row-${host.id}`}
                onDoubleClick={() => openHostTerminal(host.id)}
                className={cn(
                  "navis-row-hover absolute top-0 left-0 grid w-full items-center border-b px-4",
                  isMutated && "cds-anchor-washed",
                )}
                style={{
                  height: `${virtualRow.size}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                  gridTemplateColumns:
                    "34px 30px 56px 76px minmax(180px, 1.3fr) minmax(180px, 1.2fr) 104px minmax(110px, 0.9fr) 142px",
                  borderColor: "var(--border-hairline)",
                  backgroundColor: isSelected ? "var(--accent-soft)" : undefined,
                }}
              >
                {row.getVisibleCells().map((cell) => (
                  <div key={cell.id} className="min-w-0 pr-2">
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      </div>

      {/* Single Host Delete Confirmation (L2 normal / L3 confirmPhrase for PROD) */}
      <ConfirmDialog
        open={pendingDeleteHost !== null}
        onClose={() => setPendingDeleteHost(null)}
        onConfirm={async () => {
          if (!pendingDeleteHost) return;
          const res = await deleteHost(pendingDeleteHost.id);
          if (!res.ok) return { ok: false, error: res.error };
          return { ok: true };
        }}
        tone="danger"
        title={isDeleteProd ? "删除生产环境 (PROD) 主机" : "删除 SSH 主机"}
        description={
          isDeleteProd
            ? "该主机已标记为生产环境 (PROD)，删除后将同步清除其加密托管凭据与隧道配置。"
            : "删除后将从连接中心移除该主机配置及其独立保存的加密凭据。"
        }
        target={
          pendingDeleteHost
            ? {
                kind: isDeleteProd ? "PROD SSH Host" : "SSH Host",
                name: `${pendingDeleteHost.title} (${pendingDeleteHost.username}@${pendingDeleteHost.host})`,
              }
            : undefined
        }
        confirmPhrase={isDeleteProd ? pendingDeleteHost?.title : undefined}
        confirmLabel="确认删除"
      />
    </div>
  );
}
