import type { SshTunnel, SshTunnelDirection, SshTunnelSaveInput } from "@navis/ipc-contract";
import { ArrowRightLeft, Check, Copy, Edit3, Play, Plus, RefreshCw, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { parseSshError } from "../../lib/sshError";
import { cn } from "../../lib/utils";
import { useSshStore } from "../../store/useSshStore";
import { ToggleSwitch } from "../ToggleSwitch";
import { Button, ConfirmDialog, EmptyState, ErrorState, FormDialog, IconButton, SegmentedControl } from "../ui";

export interface SshTunnelsViewProps {
  hostId?: string;
  compact?: boolean;
  className?: string;
}

interface TunnelTemplate {
  id: string;
  label: string;
  name: string;
  direction: SshTunnelDirection;
  localAddr: string;
  localPort: number;
  remoteAddr: string;
  remotePort: number;
}

const TUNNEL_TEMPLATES: readonly TunnelTemplate[] = [
  { id: "socks5", label: "SOCKS5 1080", name: "SOCKS5 Proxy (1080)", direction: "dynamic", localAddr: "127.0.0.1", localPort: 1080, remoteAddr: "", remotePort: 0 },
  { id: "mysql", label: "MySQL 3306→3307", name: "MySQL Local Forward", direction: "local", localAddr: "127.0.0.1", localPort: 3307, remoteAddr: "127.0.0.1", remotePort: 3306 },
  { id: "web", label: "Web 80→8080", name: "Web Local Forward", direction: "local", localAddr: "127.0.0.1", localPort: 8080, remoteAddr: "127.0.0.1", remotePort: 80 },
  { id: "remote-dev", label: "Remote 9000→3000", name: "Remote Callback (9000)", direction: "remote", localAddr: "127.0.0.1", localPort: 3000, remoteAddr: "127.0.0.1", remotePort: 9000 },
];

const DIRECTION_OPTIONS = [
  { value: "local" as const, label: "本地 (-L)" },
  { value: "remote" as const, label: "远程 (-R)" },
  { value: "dynamic" as const, label: "动态 SOCKS5 (-D)" },
];

interface TunnelFormState {
  id?: string;
  hostId: string;
  name: string;
  direction: SshTunnelDirection;
  localAddr: string;
  localPort: string;
  remoteAddr: string;
  remotePort: string;
  autoStart: boolean;
  autoReconnect: boolean;
}

function formatEndpointForCopy(t: SshTunnel): string {
  return t.direction === "dynamic" ? `socks5://${t.localAddr}:${t.localPort}` : `${t.localAddr}:${t.localPort}`;
}

function formatTunnelMapping(t: SshTunnel): string {
  if (t.direction === "dynamic") return `-D ${t.localAddr}:${t.localPort}`;
  if (t.direction === "remote") return `-R ${t.remoteAddr || "127.0.0.1"}:${t.remotePort} → ${t.localAddr}:${t.localPort}`;
  return `-L ${t.localAddr}:${t.localPort} → ${t.remoteAddr || "127.0.0.1"}:${t.remotePort}`;
}

function statusDotColor(status: SshTunnel["status"]): string {
  if (status === "active") return "var(--success)";
  if (status === "starting" || status === "reconnecting") return "var(--warning)";
  if (status === "error") return "var(--danger)";
  return "var(--text-muted)";
}

export function SshTunnelsView({ hostId, compact = false, className }: SshTunnelsViewProps) {
  const hosts = useSshStore((s) => s.hosts);

  const [tunnels, setTunnels] = useState<SshTunnel[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [batchPending, setBatchPending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);
  const [form, setForm] = useState<TunnelFormState>(() => ({
    hostId: hostId ?? hosts[0]?.id ?? "",
    name: "",
    direction: "local",
    localAddr: "127.0.0.1",
    localPort: "8080",
    remoteAddr: "127.0.0.1",
    remotePort: "80",
    autoStart: false,
    autoReconnect: true,
  }));
  const [confirmTarget, setConfirmTarget] = useState<{ action: "delete" | "stop"; tunnel: SshTunnel } | null>(null);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hostById = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);

  const loadTunnels = useCallback(async () => {
    const api = getNavisApi().ssh;
    if (!api?.listTunnels) {
      setTunnels([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await api.listTunnels(hostId ? { hostId } : undefined);
      setTunnels(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(parseSshError(err).message);
    } finally {
      setLoading(false);
    }
  }, [hostId]);

  useEffect(() => {
    void loadTunnels();
  }, [loadTunnels]);

  useEffect(() => () => { if (copyTimerRef.current) clearTimeout(copyTimerRef.current); }, []);

  const markBusy = (id: string, busy: boolean) => {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const openCreateModal = (tpl?: TunnelTemplate) => {
    setForm({
      hostId: hostId ?? hosts[0]?.id ?? "",
      name: tpl?.name ?? "",
      direction: tpl?.direction ?? "local",
      localAddr: tpl?.localAddr ?? "127.0.0.1",
      localPort: String(tpl?.localPort ?? 8080),
      remoteAddr: tpl?.remoteAddr ?? "127.0.0.1",
      remotePort: String(tpl?.remotePort ?? 80),
      autoStart: false,
      autoReconnect: true,
    });
    setEditOpen(true);
  };

  const openEditModal = (t: SshTunnel) => {
    setForm({
      id: t.id,
      hostId: t.hostId,
      name: t.name,
      direction: t.direction,
      localAddr: t.localAddr,
      localPort: String(t.localPort),
      remoteAddr: t.remoteAddr,
      remotePort: String(t.remotePort),
      autoStart: t.autoStart,
      autoReconnect: t.autoReconnect,
    });
    setEditOpen(true);
  };

  const handleSave = async () => {
    const targetHostId = hostId ?? form.hostId;
    if (!targetHostId) return { ok: false, error: "请选择关联的 SSH 主机" };
    const name = form.name.trim();
    if (!name) return { ok: false, error: "请输入隧道名称" };
    const localPort = Number.parseInt(form.localPort, 10);
    if (Number.isNaN(localPort) || localPort < 1 || localPort > 65535) return { ok: false, error: "本地端口必须在 1 – 65535 之间" };
    const remotePort = form.direction === "dynamic" ? 0 : Number.parseInt(form.remotePort, 10);
    if (form.direction !== "dynamic" && (Number.isNaN(remotePort) || remotePort < 1 || remotePort > 65535)) {
      return { ok: false, error: "目标端口必须在 1 – 65535 之间" };
    }
    const input: SshTunnelSaveInput = {
      ...(form.id ? { id: form.id } : {}),
      hostId: targetHostId,
      name,
      direction: form.direction,
      localAddr: form.localAddr.trim() || "127.0.0.1",
      localPort,
      remoteAddr: form.direction === "dynamic" ? "" : form.remoteAddr.trim() || "127.0.0.1",
      remotePort,
      autoStart: form.autoStart,
      autoReconnect: form.autoReconnect,
    };
    try {
      const saved = await getNavisApi().ssh.saveTunnel(input);
      setTunnels((prev) => (prev.some((x) => x.id === saved.id) ? prev.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...prev]));
      navisToast.success(`已保存隧道「${saved.name}」`, {
        id: `navis:ssh:tunnel:${saved.id}`,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: parseSshError(err).message };
    }
  };

  const handleToggleRun = async (t: SshTunnel, action: "start" | "stop") => {
    markBusy(t.id, true);
    const toastId = `navis:ssh:tunnel:${t.id}`;
    try {
      const api = getNavisApi().ssh;
      const updated = action === "start" ? await api.startTunnel({ tunnelId: t.id }) : await api.stopTunnel({ tunnelId: t.id });
      setTunnels((prev) => prev.map((x) => (x.id === t.id ? updated : x)));
      if (action === "start") {
        const endpoint = formatEndpointForCopy(updated);
        navisToast.success(`隧道已就绪 ${endpoint}`, {
          id: toastId,
          description: updated.name,
          duration: 4500,
          action: {
            label: "复制地址",
            onClick: () => void handleCopyEndpoint(updated),
          },
        });
      }
    } catch (err) {
      const parsed = parseSshError(err);
      navisToast.error(parsed.title, {
        id: toastId,
        description: parsed.message,
        action:
          action === "start"
            ? {
                label: "重建隧道",
                onClick: () => void handleToggleRun(t, "start"),
              }
            : undefined,
      });
    } finally {
      markBusy(t.id, false);
    }
  };

  const handleToggleFlag = async (t: SshTunnel, flag: "autoStart" | "autoReconnect", checked: boolean) => {
    try {
      const saved = await getNavisApi().ssh.saveTunnel({
        id: t.id,
        hostId: t.hostId,
        name: t.name,
        direction: t.direction,
        localAddr: t.localAddr,
        localPort: t.localPort,
        remoteAddr: t.remoteAddr,
        remotePort: t.remotePort,
        autoStart: flag === "autoStart" ? checked : t.autoStart,
        autoReconnect: flag === "autoReconnect" ? checked : t.autoReconnect,
      });
      setTunnels((prev) => prev.map((x) => (x.id === saved.id ? saved : x)));
    } catch (err) {
      const parsed = parseSshError(err);
      navisToast.error(parsed.title, {
        id: `navis:ssh:tunnel:${t.id}`,
        description: parsed.message,
      });
    }
  };

  const handleBatch = async (action: "start" | "stop") => {
    setBatchPending(true);
    try {
      for (const t of tunnels.filter((x) => (action === "start" ? x.status !== "active" : x.status === "active"))) {
        await handleToggleRun(t, action);
      }
    } finally {
      setBatchPending(false);
    }
  };

  const handleCopyEndpoint = async (t: SshTunnel) => {
    try {
      await navigator.clipboard?.writeText(formatEndpointForCopy(t));
    } catch {
      // clipboard unavailable
    }
    setCopiedId(t.id);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedId((cur) => (cur === t.id ? null : cur)), 1400);
  };

  const activeCount = tunnels.filter((t) => t.status === "active").length;
  const inputStyle = { backgroundColor: "var(--bg-canvas)", borderColor: "var(--border-default)", color: "var(--text-primary)" };

  return (
    <div data-testid="ssh-tunnels-view" className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2" style={{ borderColor: "var(--border-hairline)" }}>
        <div className="flex min-w-0 items-center gap-2">
          <ArrowRightLeft className="size-3.5 shrink-0" style={{ color: "var(--accent)" }} />
          <span className="truncate text-[12.5px] font-semibold" style={{ color: "var(--text-primary)" }}>SSH 端口转发隧道</span>
          <span className="rounded-full px-1.5 py-0.5 font-mono text-[10.5px]" style={{ backgroundColor: "var(--bg-hover)", color: "var(--text-secondary)" }}>
            {activeCount}/{tunnels.length}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {tunnels.length > 0 && (
            <>
              <Button size="xs" variant="secondary" data-testid="ssh-tunnels-start-all" disabled={batchPending || activeCount === tunnels.length} onClick={() => void handleBatch("start")} leftIcon={<Play className="size-3" />}>全部启动</Button>
              <Button size="xs" variant="ghost" data-testid="ssh-tunnels-stop-all" disabled={batchPending || activeCount === 0} onClick={() => void handleBatch("stop")} leftIcon={<Square className="size-3" />}>全部停止</Button>
            </>
          )}
          <IconButton size="xs" variant="ghost" aria-label="刷新隧道列表" loading={loading} onClick={() => void loadTunnels()} icon={<RefreshCw className="size-3" />} />
          <Button size="xs" variant="primary" data-testid="ssh-tunnels-new-btn" onClick={() => openCreateModal()} leftIcon={<Plus className="size-3" />}>新建</Button>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-2" style={{ borderColor: "var(--border-hairline)", backgroundColor: "var(--bg-sidebar)" }}>
        <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>模板快填：</span>
        {TUNNEL_TEMPLATES.map((tpl) => (
          <button
            key={tpl.id}
            type="button"
            data-testid={`ssh-tunnel-tpl-${tpl.id}`}
            onClick={() => openCreateModal(tpl)}
            className="cds-ghost-btn rounded-md border px-2 py-0.5 font-mono text-[11px]"
            style={{ borderColor: "var(--border-subtle)", backgroundColor: "var(--bg-elevated)", color: "var(--text-secondary)" }}
          >
            {tpl.label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {error ? (
          <ErrorState title="隧道列表加载失败" message={error} onRetry={() => void loadTunnels()} />
        ) : tunnels.length === 0 ? (
          <EmptyState
            icon={<ArrowRightLeft className="size-5" aria-hidden="true" />}
            title="暂无端口转发隧道"
            description="支持本地 (-L)、远程 (-R) 与动态 SOCKS5 (-D) 转发，关闭终端标签后隧道仍保持运行。"
            action={<Button size="sm" variant="primary" onClick={() => openCreateModal()} leftIcon={<Plus className="size-3.5" />}>新建隧道</Button>}
          />
        ) : (
          <div className="space-y-2" data-testid="ssh-tunnels-list">
            {tunnels.map((t) => {
              const isBusy = busyIds.has(t.id);
              const isActive = t.status === "active";
              const hostTitle = hostById.get(t.hostId)?.title ?? t.hostId;
              return (
                <div key={t.id} data-testid={`ssh-tunnel-row-${t.id}`} className="rounded-xl border p-2.5" style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-subtle)" }}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: statusDotColor(t.status) }} title={t.status} />
                        <span className="truncate text-[12.5px] font-medium" style={{ color: "var(--text-primary)" }}>{t.name}</span>
                        {!hostId && <span className="truncate text-[11px]" style={{ color: "var(--text-muted)" }}>· {hostTitle}</span>}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] select-text" style={{ color: "var(--text-secondary)" }}>{formatTunnelMapping(t)}</div>
                      {t.error && <div className="mt-1 truncate text-[11px]" style={{ color: "var(--danger)" }}>{t.error}</div>}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <IconButton size="xs" variant="ghost" aria-label="复制本地地址" data-testid={`ssh-tunnel-copy-${t.id}`} onClick={() => void handleCopyEndpoint(t)} icon={copiedId === t.id ? <Check className="size-3" style={{ color: "var(--success)" }} /> : <Copy className="size-3" />} />
                      {isActive ? (
                        <IconButton size="xs" variant="danger-ghost" aria-label="停止隧道" data-testid={`ssh-tunnel-stop-${t.id}`} loading={isBusy} onClick={() => setConfirmTarget({ action: "stop", tunnel: t })} icon={<Square className="size-3" />} />
                      ) : (
                        <IconButton size="xs" variant="ghost" aria-label="启动隧道" data-testid={`ssh-tunnel-start-${t.id}`} loading={isBusy} onClick={() => void handleToggleRun(t, "start")} icon={<Play className="size-3" />} />
                      )}
                      <IconButton size="xs" variant="ghost" aria-label="编辑隧道" onClick={() => openEditModal(t)} icon={<Edit3 className="size-3" />} />
                      <IconButton size="xs" variant="danger-ghost" aria-label="删除隧道" data-testid={`ssh-tunnel-delete-${t.id}`} onClick={() => setConfirmTarget({ action: "delete", tunnel: t })} icon={<Trash2 className="size-3" />} />
                    </div>
                  </div>
                  {!compact && (
                    <div className="mt-2 flex flex-wrap items-center gap-4 border-t pt-2 text-[11px]" style={{ borderColor: "var(--border-hairline)", color: "var(--text-secondary)" }}>
                      <label className="inline-flex items-center gap-1.5">
                        <ToggleSwitch size="sm" checked={t.autoStart} ariaLabel={`自动启动 ${t.name}`} onChange={(v) => void handleToggleFlag(t, "autoStart", v)} />
                        <span>连主机自启</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <ToggleSwitch size="sm" checked={t.autoReconnect} ariaLabel={`断线重连 ${t.name}`} onChange={(v) => void handleToggleFlag(t, "autoReconnect", v)} />
                        <span>断线自动重连</span>
                      </label>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <FormDialog open={editOpen} onClose={() => setEditOpen(false)} onSubmit={handleSave} title={form.id ? "编辑 SSH 隧道" : "新建 SSH 隧道"} subtitle="支持本地 (-L)、远程 (-R) 与动态 SOCKS5 (-D) 端口转发" submitLabel="保存隧道">
        <div className="space-y-3 text-[12.5px]">
          {!hostId && (
            <label className="block space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>关联主机</span>
              <select aria-label="关联主机" value={form.hostId} onChange={(e) => setForm((f) => ({ ...f, hostId: e.target.value }))} className="h-8 w-full rounded-lg border px-2.5 text-[12.5px] outline-none" style={inputStyle}>
                <option value="">请选择主机…</option>
                {hosts.map((h) => <option key={h.id} value={h.id}>{h.title} ({h.username}@{h.host})</option>)}
              </select>
            </label>
          )}
          <label className="block space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>隧道名称</span>
            <input type="text" aria-label="隧道名称" data-testid="ssh-tunnel-name-input" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="例如：MySQL 转发 / SOCKS5 代理" className="h-8 w-full rounded-lg border px-2.5 text-[12.5px] outline-none" style={inputStyle} />
          </label>
          <div className="space-y-1">
            <span style={{ color: "var(--text-secondary)" }}>转发方向</span>
            <div><SegmentedControl options={DIRECTION_OPTIONS} value={form.direction} onChange={(d) => setForm((f) => ({ ...f, direction: d }))} ariaLabel="隧道转发方向" /></div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <label className="block space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>本地监听地址</span>
              <input type="text" aria-label="本地监听地址" value={form.localAddr} onChange={(e) => setForm((f) => ({ ...f, localAddr: e.target.value }))} className="h-8 w-full rounded-lg border px-2.5 font-mono text-[12px] outline-none" style={inputStyle} />
            </label>
            <label className="block space-y-1">
              <span style={{ color: "var(--text-secondary)" }}>本地端口</span>
              <input type="number" aria-label="本地端口" data-testid="ssh-tunnel-local-port-input" value={form.localPort} onChange={(e) => setForm((f) => ({ ...f, localPort: e.target.value }))} className="h-8 w-full rounded-lg border px-2.5 font-mono text-[12px] outline-none" style={inputStyle} />
            </label>
          </div>
          {form.direction !== "dynamic" && (
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span style={{ color: "var(--text-secondary)" }}>远端目标地址</span>
                <input type="text" aria-label="远端目标地址" value={form.remoteAddr} onChange={(e) => setForm((f) => ({ ...f, remoteAddr: e.target.value }))} className="h-8 w-full rounded-lg border px-2.5 font-mono text-[12px] outline-none" style={inputStyle} />
              </label>
              <label className="block space-y-1">
                <span style={{ color: "var(--text-secondary)" }}>远端端口</span>
                <input type="number" aria-label="远端端口" data-testid="ssh-tunnel-remote-port-input" value={form.remotePort} onChange={(e) => setForm((f) => ({ ...f, remotePort: e.target.value }))} className="h-8 w-full rounded-lg border px-2.5 font-mono text-[12px] outline-none" style={inputStyle} />
              </label>
            </div>
          )}
          <div className="flex items-center gap-5 pt-1">
            <label className="inline-flex items-center gap-2"><ToggleSwitch size="sm" checked={form.autoStart} ariaLabel="连接主机时自动启动" onChange={(v) => setForm((f) => ({ ...f, autoStart: v }))} /><span style={{ color: "var(--text-secondary)" }}>连接主机时自动启动</span></label>
            <label className="inline-flex items-center gap-2"><ToggleSwitch size="sm" checked={form.autoReconnect} ariaLabel="断线自动重连" onChange={(v) => setForm((f) => ({ ...f, autoReconnect: v }))} /><span style={{ color: "var(--text-secondary)" }}>断线自动重连</span></label>
          </div>
        </div>
      </FormDialog>

      <ConfirmDialog
        open={confirmTarget !== null}
        onClose={() => setConfirmTarget(null)}
        tone={confirmTarget?.action === "delete" ? "danger" : "warning"}
        title={confirmTarget?.action === "delete" ? "删除 SSH 隧道" : "停止运行中的隧道"}
        description={confirmTarget?.action === "delete" ? "删除后若隧道正在运行将被立即终止并移除配置。" : "停止隧道会中断当前通过该端口转发的 TCP 连接。"}
        target={confirmTarget ? { kind: "SSH Tunnel", name: confirmTarget.tunnel.name } : undefined}
        confirmLabel={confirmTarget?.action === "delete" ? "确认删除" : "确认停止"}
        onConfirm={async () => {
          if (!confirmTarget) return;
          if (confirmTarget.action === "stop") {
            await handleToggleRun(confirmTarget.tunnel, "stop");
            return { ok: true };
          }
          try {
            await getNavisApi().ssh.deleteTunnel({ tunnelId: confirmTarget.tunnel.id });
            setTunnels((prev) => prev.filter((x) => x.id !== confirmTarget.tunnel.id));
            navisToast.success(`已删除隧道「${confirmTarget.tunnel.name}」`, {
              id: `navis:ssh:tunnel:${confirmTarget.tunnel.id}`,
            });
            return { ok: true };
          } catch (err) {
            return { ok: false, error: parseSshError(err).message };
          }
        }}
      />
    </div>
  );
}
