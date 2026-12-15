import type { SshEnvTag, SshHostSummary } from "@navis/ipc-contract";
import {
  Activity,
  FileCode2,
  KeyRound,
  LayoutGrid,
  Plus,
  RefreshCw,
  Search,
  Server,
  Trash2,
  Zap,
} from "lucide-react";
import { useMemo, useState } from "react";
import { getEnvTag, isProdEnv } from "../../lib/opsTheme";
import {
  parseQuickConnectExpr,
  type SshSearchScope,
  useSshStore,
} from "../../store/useSshStore";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  SegmentedControl,
  type SegmentedControlOption,
  TableSkeleton,
} from "../ui";
import { SshHostTable } from "./SshHostTable";
import { SshLocalShellPicker } from "./SshLocalShellPicker";
import { SshTunnelsView } from "./SshTunnelsView";
import {
  openConcurrentWorkspace,
  openCredentialsDialog,
  openCreateHostModal,
  openImportExportModal,
} from "./sshUiEvents";

type SshCenterTab = "hosts" | "tunnels";

const CENTER_TAB_OPTIONS: readonly SegmentedControlOption<SshCenterTab>[] = [
  { value: "hosts", label: "主机列表" },
  { value: "tunnels", label: "SSH 隧道" },
];

const SCOPE_OPTIONS: readonly SegmentedControlOption<SshSearchScope>[] = [
  { value: "group", label: "当前分组" },
  { value: "global", label: "全局" },
];

const ENV_FILTERS: readonly { value: SshEnvTag; label: string }[] = [
  { value: "", label: "全部" },
  { value: "prod", label: "PROD" },
  { value: "staging", label: "STAGING" },
  { value: "dev", label: "DEV" },
];

function matchesEnvFilter(host: SshHostSummary, filter: SshEnvTag): boolean {
  if (!filter) return true;
  const tag = getEnvTag(host);
  if (!tag) return false;
  if (filter === "prod") return tag.label === "PROD";
  if (filter === "staging") {
    return (
      tag.label === "STAGING" || tag.label === "STAGE" || tag.label === "UAT"
    );
  }
  return tag.label === "DEV" || tag.label === "TEST";
}

function collectDescendantGroupIds(
  rootGroupId: string,
  groups: Array<{ id: string; parentId?: string | null }>,
): Set<string> {
  const result = new Set<string>([rootGroupId]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const g of groups) {
      if (g.parentId && result.has(g.parentId) && !result.has(g.id)) {
        result.add(g.id);
        expanded = true;
      }
    }
  }
  return result;
}

export function SshConnectionCenter() {
  const hosts = useSshStore((s) => s.hosts);
  const groups = useSshStore((s) => s.groups);
  const loading = useSshStore((s) => s.loading);
  const error = useSshStore((s) => s.error);
  const selectedGroupId = useSshStore((s) => s.selectedGroupId);
  const quickView = useSshStore((s) => s.quickView);
  const envFilter = useSshStore((s) => s.envFilter);
  const searchQuery = useSshStore((s) => s.searchQuery);
  const searchScope = useSshStore((s) => s.searchScope);
  const selectedHostIds = useSshStore((s) => s.selectedHostIds);

  const setEnvFilter = useSshStore((s) => s.setEnvFilter);
  const setSearchQuery = useSshStore((s) => s.setSearchQuery);
  const setSearchScope = useSshStore((s) => s.setSearchScope);
  const clearSelectedHosts = useSshStore((s) => s.clearSelectedHosts);
  const refreshHosts = useSshStore((s) => s.refreshHosts);
  const rescanSshConfig = useSshStore((s) => s.rescanSshConfig);
  const pingVisibleHosts = useSshStore((s) => s.pingVisibleHosts);
  const quickConnect = useSshStore((s) => s.quickConnect);
  const deleteHostsBatch = useSshStore((s) => s.deleteHostsBatch);

  const [centerTab, setCenterTab] = useState<SshCenterTab>("hosts");
  const [pinging, setPinging] = useState(false);
  const [connectingQuick, setConnectingQuick] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const parsedQuick = useMemo(
    () => parseQuickConnectExpr(searchQuery),
    [searchQuery],
  );

  const groupNameById = useMemo(
    () => new Map(groups.map((g) => [g.id, g.name])),
    [groups],
  );

  const filteredHosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const allowedGroups =
      selectedGroupId && (searchScope === "group" || !q)
        ? collectDescendantGroupIds(selectedGroupId, groups)
        : null;

    let list = hosts.filter((h) => {
      if (allowedGroups && (!h.groupId || !allowedGroups.has(h.groupId))) {
        return false;
      }
      if (!matchesEnvFilter(h, envFilter)) {
        return false;
      }
      if (quickView === "favorites" && !h.favorite) return false;
      if (quickView === "recent" && !h.lastConnectedAt) return false;
      if (quickView === "frequent" && h.connectCount <= 0) return false;

      if (q) {
        const groupName = h.groupId ? (groupNameById.get(h.groupId) ?? "") : "";
        const haystack =
          `${h.title} ${h.username}@${h.host}:${h.port} ${h.note} ${h.source} ${groupName}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    if (quickView === "recent") {
      list = [...list].sort((a, b) =>
        (b.lastConnectedAt ?? "").localeCompare(a.lastConnectedAt ?? ""),
      );
    } else if (quickView === "frequent") {
      list = [...list].sort((a, b) => b.connectCount - a.connectCount);
    }

    return list;
  }, [
    hosts,
    groups,
    selectedGroupId,
    searchScope,
    envFilter,
    quickView,
    searchQuery,
    groupNameById,
  ]);

  const selectedHosts = useMemo(() => {
    const set = new Set(selectedHostIds);
    return hosts.filter((h) => set.has(h.id));
  }, [hosts, selectedHostIds]);

  const selectedProdHosts = useMemo(
    () => selectedHosts.filter((h) => isProdEnv(h)),
    [selectedHosts],
  );

  const handleQuickConnectKeyDown = async (
    e: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (e.key !== "Enter" || !parsedQuick) return;
    e.preventDefault();
    setConnectingQuick(true);
    try {
      const res = await quickConnect(searchQuery);
      if (res.ok) {
        setSearchQuery("");
      }
    } finally {
      setConnectingQuick(false);
    }
  };

  const handlePing = async () => {
    setPinging(true);
    try {
      await pingVisibleHosts(filteredHosts.map((h) => h.id));
    } finally {
      setPinging(false);
    }
  };

  return (
    <div
      data-testid="ssh-connection-center"
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      {/* Single-Row Non-Wrapping Top Toolbar */}
      <div
        className="flex shrink-0 flex-nowrap items-center gap-2 overflow-x-auto border-b px-4 py-2.5 whitespace-nowrap"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <SegmentedControl
          options={CENTER_TAB_OPTIONS}
          value={centerTab}
          onChange={setCenterTab}
          ariaLabel="连接中心子视图"
        />

        {centerTab === "hosts" ? (
          <>
            {/* Unified Quick Connect / Search Input */}
            <div className="relative min-w-[220px] flex-1">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => void handleQuickConnectKeyDown(e)}
            placeholder="ssh user@host[:port] / 搜索主机…"
            aria-label="速连或搜索 SSH 主机"
            data-testid="ssh-quick-connect-input"
            className="h-7 w-full rounded-lg border pr-20 pl-8 font-mono text-[12px] outline-none"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: parsedQuick
                ? "var(--accent)"
                : "var(--border-default)",
              color: "var(--text-primary)",
            }}
          />
          {parsedQuick && (
            <button
              type="button"
              disabled={connectingQuick}
              onClick={() => {
                void quickConnect(searchQuery).then((res) => {
                  if (res.ok) setSearchQuery("");
                });
              }}
              data-testid="ssh-quick-connect-submit"
              className="absolute top-1/2 right-1.5 inline-flex h-5 -translate-y-1/2 cursor-pointer items-center gap-1 rounded px-1.5 text-[10.5px] font-medium"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              <Zap className="size-2.5" />
              <span>Enter 速连</span>
            </button>
          )}
        </div>

        {/* Scope Toggle */}
        <SegmentedControl
          options={SCOPE_OPTIONS}
          value={searchScope}
          onChange={setSearchScope}
          ariaLabel="搜索范围"
        />

        {/* Environment Filter Pills */}
        <div
          className="inline-flex shrink-0 items-center rounded-xl border p-0.5"
          style={{
            backgroundColor: "var(--bg-sidebar)",
            borderColor: "var(--border-subtle)",
          }}
        >
          {ENV_FILTERS.map((opt) => {
            const active = envFilter === opt.value;
            return (
              <button
                key={opt.value || "all"}
                type="button"
                onClick={() => setEnvFilter(opt.value)}
                className="h-6 cursor-pointer rounded-lg px-2 text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: active
                    ? opt.value === "prod"
                      ? "var(--danger-soft)"
                      : "var(--bg-elevated)"
                    : "transparent",
                  color: active
                    ? opt.value === "prod"
                      ? "var(--danger)"
                      : "var(--text-primary)"
                    : "var(--text-secondary)",
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Action Buttons */}
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="primary"
            size="sm"
            leftIcon={<Plus className="size-3.5" />}
            onClick={() => openCreateHostModal({ groupId: selectedGroupId })}
            data-testid="ssh-new-host-btn"
          >
            新建主机
          </Button>
          <SshLocalShellPicker variant="toolbar" testId="ssh-local-terminal-btn" />
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<FileCode2 className="size-3.5" />}
            onClick={() => openImportExportModal("import")}
            data-testid="ssh-import-export-btn"
          >
            导入/导出
          </Button>
          <Button
            variant="ghost"
            size="sm"
            loading={pinging}
            leftIcon={<Activity className="size-3.5" />}
            onClick={() => void handlePing()}
            title="批量探测当前主机 TCP 延迟"
          >
            刷新延迟
          </Button>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={<KeyRound className="size-3.5" />}
            onClick={() => openCredentialsDialog("identities")}
            data-testid="ssh-credentials-btn"
          >
            凭据库
          </Button>
        </div>
          </>
        ) : (
          <div className="flex flex-1 items-center justify-end gap-1.5">
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<KeyRound className="size-3.5" />}
              onClick={() => openCredentialsDialog("identities")}
            >
              凭据库
            </Button>
          </div>
        )}
      </div>

      {centerTab === "tunnels" ? (
        <SshTunnelsView className="min-h-0 flex-1" />
      ) : (
        <>
      {/* Multi-Select Bulk Action Bar */}
      {selectedHostIds.length > 0 && (
        <div
          data-testid="ssh-bulk-action-bar"
          className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-1.5 text-[12px]"
          style={{
            backgroundColor: "var(--accent-soft)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2">
            <span
              className="font-medium"
              style={{ color: "var(--text-primary)" }}
            >
              已选择 {selectedHostIds.length} 台主机
            </span>
            {selectedProdHosts.length > 0 && (
              <span
                className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold"
                style={{
                  backgroundColor: "var(--danger-soft)",
                  color: "var(--danger)",
                }}
              >
                含 {selectedProdHosts.length} 台 PROD 生产主机
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="primary"
              size="xs"
              leftIcon={<LayoutGrid className="size-3" />}
              onClick={() => openConcurrentWorkspace(selectedHostIds)}
              data-testid="ssh-bulk-concurrent-btn"
            >
              并发会话
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => openImportExportModal("export")}
            >
              导出所选
            </Button>
            <Button
              variant="danger"
              size="xs"
              leftIcon={<Trash2 className="size-3" />}
              onClick={() => setBulkDeleteOpen(true)}
              data-testid="ssh-bulk-delete-btn"
            >
              批量删除
            </Button>
            <Button variant="ghost" size="xs" onClick={clearSelectedHosts}>
              取消选择
            </Button>
          </div>
        </div>
      )}

      {/* Main Content */}
      {error && hosts.length === 0 ? (
        <ErrorState
          title="加载 SSH 主机列表失败"
          message={error}
          onRetry={() => void refreshHosts()}
        />
      ) : loading && hosts.length === 0 ? (
        <TableSkeleton rows={6} columns={6} />
      ) : filteredHosts.length === 0 ? (
        <EmptyState
          icon={<Server className="size-5" />}
          title={
            hosts.length === 0
              ? "尚未配置任何 SSH 主机"
              : "没有符合当前筛选条件的主机"
          }
          description={
            hosts.length === 0
              ? "可直接上方输入 ssh user@host 回车速连，或新建主机 / 扫描本机 ~/.ssh/config。"
              : "尝试清空搜索关键字或切换环境 / 分组筛选条件。"
          }
          action={
            <div className="flex items-center justify-center gap-2">
              <Button
                variant="primary"
                size="sm"
                leftIcon={<Plus className="size-3.5" />}
                onClick={() =>
                  openCreateHostModal({ groupId: selectedGroupId })
                }
              >
                新建 SSH 主机
              </Button>
              {hosts.length === 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  leftIcon={<RefreshCw className="size-3.5" />}
                  onClick={() => void rescanSshConfig()}
                >
                  扫描 ~/.ssh/config
                </Button>
              )}
            </div>
          }
        />
      ) : (
        <SshHostTable hosts={filteredHosts} />
      )}

      {/* Bulk Delete ConfirmDialog (L2 normal / L3 confirmPhrase when PROD hosts included) */}
      <ConfirmDialog
        open={bulkDeleteOpen}
        onClose={() => setBulkDeleteOpen(false)}
        onConfirm={async () => {
          const res = await deleteHostsBatch(selectedHostIds);
          if (!res.ok) return { ok: false, error: res.error };
          return { ok: true };
        }}
        tone="danger"
        title={
          selectedProdHosts.length > 0
            ? `批量删除 ${selectedHostIds.length} 台主机（含 PROD 生产主机）`
            : `批量删除 ${selectedHostIds.length} 台 SSH 主机`
        }
        description={
          selectedProdHosts.length > 0
            ? `所选主机中包含 ${selectedProdHosts.length} 台生产环境 (PROD) 主机：${selectedProdHosts
                .map((h) => h.title)
                .slice(0, 5)
                .join("、")}。请输入 PROD 确认执行批量删除。`
            : "确认永久删除所选主机及其独立加密凭据？此操作不可撤销。"
        }
        confirmPhrase={selectedProdHosts.length > 0 ? "PROD" : undefined}
        confirmLabel={`确认删除 (${selectedHostIds.length})`}
      />
        </>
      )}
    </div>
  );
}
