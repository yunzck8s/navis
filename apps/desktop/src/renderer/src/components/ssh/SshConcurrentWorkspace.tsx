import type { SshHostSummary } from "@navis/ipc-contract";
import { CheckSquare, Radio, RefreshCw, Send, ShieldAlert, Square, Terminal, Upload, X } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { getEnvTag, isProdEnv, resolveOpsAccent } from "../../lib/opsTheme";
import { parseSshError } from "../../lib/sshError";
import { type SshPtyHandle, sshWsClient } from "../../lib/sshWsClient";
import { useSshStore } from "../../store/useSshStore";
import { Button, ConfirmDialog, IconButton, SegmentedControl } from "../ui";

export interface SshConcurrentWorkspaceProps {
  initialHostIds: string[];
  onClose?: () => void;
  renderTerminal?: (
    hostId: string,
    opts: {
      active: boolean;
      onRegisterSender: (fn: (data: string) => void) => void;
    },
  ) => ReactNode;
}

type InputDispatchMode = "single" | "broadcast";

const MODE_OPTIONS = [
  { value: "single" as const, label: "单终端独立" },
  { value: "broadcast" as const, label: "多终端广播" },
];

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function decodeBase64(b64: string): string {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

function BuiltinTiledTerminal({
  host,
  reconnectNonce,
  onRegisterSender,
}: {
  host: SshHostSummary;
  reconnectNonce: number;
  onRegisterSender: (fn: (data: string) => void) => void;
}) {
  const [status, setStatus] = useState<"connecting" | "connected" | "error">("connecting");
  const [outputTail, setOutputTail] = useState("");
  const handleRef = useRef<SshPtyHandle | null>(null);

  useEffect(() => {
    let active = true;
    setStatus("connecting");
    const handle = sshWsClient.openPty(
      { hostId: host.id, cols: 80, rows: 24 },
      {
        onOpened: () => { if (active) setStatus("connected"); },
        onOut: (b64) => { if (active) setOutputTail((p) => `${p}${decodeBase64(b64)}`.slice(-4000)); },
        onExit: () => { if (active) setStatus("error"); },
        onError: (_code, msg) => { if (active) { setStatus("error"); setOutputTail((p) => `${p}\n[error] ${msg}`.slice(-4000)); } },
      },
    );
    handleRef.current = handle;
    onRegisterSender((data: string) => handle.sendInput(utf8ToBase64(data)));
    return () => {
      active = false;
      handle.close();
      handleRef.current = null;
    };
  }, [host.id, onRegisterSender, reconnectNonce]);

  return (
    <div className="flex h-full min-h-[140px] flex-col overflow-hidden font-mono text-[11.5px]" style={{ backgroundColor: "var(--bg-code)", color: "var(--text-primary)" }}>
      <div className="flex items-center justify-between px-2.5 py-1 text-[10.5px]" style={{ color: "var(--text-muted)" }}>
        <span>{host.username}@{host.host}:{host.port}</span>
        <span style={{ color: status === "connected" ? "var(--success)" : status === "error" ? "var(--danger)" : "var(--warning)" }}>{status}</span>
      </div>
      <pre className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-2 whitespace-pre-wrap break-all">{outputTail || "正在建立并发终端会话…"}</pre>
    </div>
  );
}

export function SshConcurrentWorkspace({ initialHostIds, onClose, renderTerminal }: SshConcurrentWorkspaceProps) {
  const hosts = useSshStore((s) => s.hosts);

  const [selectedHostIds, setSelectedHostIds] = useState<string[]>(() => {
    const unique = Array.from(new Set(initialHostIds));
    return unique.length > 0 ? unique : hosts.slice(0, 2).map((h) => h.id);
  });
  const [focusedHostId, setFocusedHostId] = useState<string | null>(() => initialHostIds[0] ?? hosts[0]?.id ?? null);
  const [dispatchMode, setDispatchMode] = useState<InputDispatchMode>("single");
  const [prodBroadcastAuthorized, setProdBroadcastAuthorized] = useState(false);
  const [prodConfirmOpen, setProdConfirmOpen] = useState(false);
  const [pendingPayload, setPendingPayload] = useState<string | null>(null);
  const [composerText, setComposerText] = useState("");
  const [remoteUploadDir, setRemoteUploadDir] = useState("/tmp");
  const [uploading, setUploading] = useState(false);
  const [reconnectNonces, setReconnectNonces] = useState<Record<string, number>>({});

  const sendersRef = useRef<Map<string, (data: string) => void>>(new Map());
  const hostById = useMemo(() => new Map(hosts.map((h) => [h.id, h])), [hosts]);
  const selectedHosts = useMemo(
    () => selectedHostIds.map((id) => hostById.get(id)).filter((h): h is SshHostSummary => Boolean(h)),
    [hostById, selectedHostIds],
  );
  const prodSelectedHosts = useMemo(() => selectedHosts.filter((h) => isProdEnv(h)), [selectedHosts]);
  const hasProdTarget = prodSelectedHosts.length > 0;
  const prodConfirmPhrase = prodSelectedHosts.length === 1 ? prodSelectedHosts[0].title || "PROD" : "PROD";

  const registerSender = useCallback((hostId: string) => (fn: (data: string) => void) => {
    sendersRef.current.set(hostId, fn);
  }, []);

  const toggleHostChecked = (hostId: string) => {
    setSelectedHostIds((prev) => {
      const removing = prev.includes(hostId);
      const next = removing ? prev.filter((id) => id !== hostId) : [...prev, hostId];
      if (!removing) {
        const added = hostById.get(hostId);
        if (added && isProdEnv(added)) {
          setProdBroadcastAuthorized(false);
          if (dispatchMode === "broadcast") setDispatchMode("single");
        }
      } else {
        sendersRef.current.delete(hostId);
      }
      return next;
    });
  };

  const handleModeChange = (nextMode: InputDispatchMode) => {
    if (nextMode === "single") {
      setDispatchMode("single");
      return;
    }
    if (hasProdTarget && !prodBroadcastAuthorized) {
      setPendingPayload(null);
      setProdConfirmOpen(true);
      return;
    }
    setDispatchMode("broadcast");
  };

  const deliverInput = (rawData: string) => {
    if (dispatchMode === "broadcast") {
      if (hasProdTarget && !prodBroadcastAuthorized) {
        setPendingPayload(rawData);
        setProdConfirmOpen(true);
        return;
      }
      for (const id of selectedHostIds) sendersRef.current.get(id)?.(rawData);
      return;
    }
    const targetId = focusedHostId ?? selectedHostIds[0];
    if (targetId) sendersRef.current.get(targetId)?.(rawData);
  };

  const handleSendComposer = () => {
    if (!composerText) return;
    deliverInput(`${composerText}\r`);
    setComposerText("");
  };

  const handleBatchUpload = async () => {
    if (selectedHostIds.length === 0) return;
    const api = getNavisApi();
    const files = await api.window.selectFiles({ title: "选择要批量上传至已勾选主机的本地文件", multiple: true });
    if (!files || files.length === 0) return;
    setUploading(true);
    let okCount = 0;
    const failedNames: string[] = [];
    try {
      for (const id of selectedHostIds) {
        try {
          await api.ssh.sftpStartUpload({
            hostId: id,
            localPaths: files,
            remoteDir: remoteUploadDir.trim() || "/tmp",
            mode: "file",
            conflictPolicy: "ask",
            symlinkPolicy: "reject",
          });
          okCount += 1;
        } catch (err) {
          failedNames.push(`${hostById.get(id)?.title ?? id}: ${parseSshError(err).message}`);
        }
      }
      const batchTitle = `批量上传已投递至 ${okCount}/${selectedHostIds.length} 台主机`;
      if (failedNames.length > 0) {
        navisToast.warning(batchTitle, {
          id: "navis:sftp:batch:concurrent",
          description: failedNames.join("；"),
        });
      } else {
        navisToast.success(batchTitle, {
          id: "navis:sftp:batch:concurrent",
          duration: 3500,
        });
      }
    } finally {
      setUploading(false);
    }
  };

  const gridColsClass = selectedHosts.length <= 1 ? "grid-cols-1" : selectedHosts.length <= 4 ? "grid-cols-2" : "grid-cols-3";

  return (
    <div data-testid="ssh-concurrent-workspace" className="flex h-full min-h-0 flex-col" style={{ backgroundColor: "var(--bg-canvas)" }}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2" style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-hairline)" }}>
        <div className="flex items-center gap-2">
          <Terminal className="size-4" style={{ color: "var(--accent)" }} />
          <span className="text-[13px] font-semibold" style={{ color: "var(--text-primary)" }}>多机并发运维工作区</span>
          <span className="rounded-full px-2 py-0.5 font-mono text-[11px]" style={{ backgroundColor: "var(--bg-hover)", color: "var(--text-secondary)" }}>{selectedHosts.length} 台已选</span>
        </div>
        <div className="flex items-center gap-2">
          <input type="text" aria-label="批量上传目标目录" value={remoteUploadDir} onChange={(e) => setRemoteUploadDir(e.target.value)} className="h-7 w-[140px] rounded-lg border px-2 font-mono text-[11.5px] outline-none" style={{ backgroundColor: "var(--bg-canvas)", borderColor: "var(--border-subtle)", color: "var(--text-primary)" }} title="批量上传目标远端目录" />
          <Button size="xs" variant="secondary" data-testid="ssh-concurrent-batch-upload-btn" loading={uploading} disabled={selectedHostIds.length === 0} onClick={() => void handleBatchUpload()} leftIcon={<Upload className="size-3" />}>批量文件上传</Button>
          {onClose && <IconButton size="xs" variant="ghost" aria-label="退出并发模式" onClick={onClose} icon={<X className="size-3.5" />} />}
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <aside className="w-[210px] shrink-0 overflow-y-auto border-r p-2" style={{ backgroundColor: "var(--bg-sidebar)", borderColor: "var(--border-hairline)" }}>
          <div className="px-1.5 pb-1.5 text-[11px] font-medium" style={{ color: "var(--text-muted)" }}>目标主机列表</div>
          <div className="space-y-1">
            {hosts.map((host) => {
              const checked = selectedHostIds.includes(host.id);
              const envTag = getEnvTag(host);
              return (
                <button
                  key={host.id}
                  type="button"
                  data-testid={`ssh-concurrent-host-toggle-${host.id}`}
                  onClick={() => toggleHostChecked(host.id)}
                  className="flex w-full items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] transition-colors"
                  style={{ backgroundColor: checked ? "var(--bg-active)" : undefined, color: "var(--text-primary)" }}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {checked ? <CheckSquare className="size-3.5 shrink-0" style={{ color: "var(--accent)" }} /> : <Square className="size-3.5 shrink-0" style={{ color: "var(--text-muted)" }} />}
                    <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: resolveOpsAccent(host) }} />
                    <span className="truncate">{host.title}</span>
                  </span>
                  {envTag && (
                    <span className="shrink-0 rounded px-1 py-0.5 text-[9.5px] font-semibold" style={envTag.tone === "danger" ? { backgroundColor: "var(--danger-soft)", color: "var(--danger)" } : { backgroundColor: "var(--bg-hover)", color: "var(--text-secondary)" }}>
                      {envTag.label}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </aside>

        <div className={`grid min-h-0 flex-1 gap-2 overflow-y-auto p-2 ${gridColsClass}`}>
          {selectedHosts.map((host) => {
            const focused = (focusedHostId ?? selectedHostIds[0]) === host.id;
            const prod = isProdEnv(host);
            return (
              <div key={host.id} data-testid={`ssh-concurrent-pane-${host.id}`} onClick={() => setFocusedHostId(host.id)} className="flex min-h-[180px] flex-col overflow-hidden rounded-xl border" style={{ backgroundColor: "var(--bg-elevated)", borderColor: focused ? "var(--accent)" : "var(--border-subtle)" }}>
                <div className="flex shrink-0 items-center justify-between gap-2 border-b px-2.5 py-1.5" style={{ borderColor: "var(--border-hairline)" }}>
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: resolveOpsAccent(host) }} />
                    <span className="truncate text-[12px] font-medium" style={{ color: "var(--text-primary)" }}>{host.title}</span>
                    {prod && <span className="rounded px-1 py-0.5 text-[10px] font-semibold" style={{ backgroundColor: "var(--danger-soft)", color: "var(--danger)" }}>PROD</span>}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <IconButton size="xs" variant="ghost" aria-label={`重连 ${host.title}`} onClick={(e) => { e.stopPropagation(); setReconnectNonces((p) => ({ ...p, [host.id]: (p[host.id] ?? 0) + 1 })); }} icon={<RefreshCw className="size-3" />} />
                    <IconButton size="xs" variant="ghost" aria-label={`移除 ${host.title}`} onClick={(e) => { e.stopPropagation(); toggleHostChecked(host.id); }} icon={<X className="size-3" />} />
                  </div>
                </div>
                <div className="min-h-0 flex-1">
                  {renderTerminal
                    ? renderTerminal(host.id, { active: focused, onRegisterSender: registerSender(host.id) })
                    : <BuiltinTiledTerminal host={host} reconnectNonce={reconnectNonces[host.id] ?? 0} onRegisterSender={registerSender(host.id)} />}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {hasProdTarget && (
        <div data-testid="ssh-concurrent-prod-banner" className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-1.5 text-[12px]" style={{ backgroundColor: "var(--danger-soft)", borderColor: "color-mix(in srgb, var(--danger) 35%, transparent)", color: "var(--danger)" }}>
          <span className="flex min-w-0 items-center gap-1.5 font-medium">
            <ShieldAlert className="size-3.5 shrink-0" />
            <span className="truncate">当前包含 PROD 生产主机：{prodSelectedHosts.map((h) => h.title).join("、")}</span>
          </span>
          <span className="shrink-0 text-[11px]">
            {dispatchMode === "broadcast" && prodBroadcastAuthorized ? "已二次确认 · 广播中" : "开启广播需输入确认词解锁"}
          </span>
        </div>
      )}

      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t px-3 py-2" style={{ backgroundColor: "var(--bg-elevated)", borderColor: "var(--border-hairline)" }}>
        <SegmentedControl options={MODE_OPTIONS} value={dispatchMode} onChange={handleModeChange} size="sm" ariaLabel="并发终端输入分发模式" />
        <div className="flex min-w-[200px] flex-1 items-center gap-2 rounded-lg border px-2.5 py-1" style={{ backgroundColor: "var(--bg-canvas)", borderColor: dispatchMode === "broadcast" ? "var(--accent)" : "var(--border-default)" }}>
          {dispatchMode === "broadcast" && <Radio className="size-3.5 shrink-0" style={{ color: "var(--accent)" }} />}
          <input
            type="text"
            aria-label="并发终端命令输入"
            data-testid="ssh-concurrent-composer-input"
            value={composerText}
            onChange={(e) => setComposerText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleSendComposer(); } }}
            placeholder={dispatchMode === "broadcast" ? `向全部 ${selectedHostIds.length} 台主机广播命令并回车执行…` : "向当前选中终端发送命令…"}
            className="w-full bg-transparent font-mono text-[12px] outline-none"
            style={{ color: "var(--text-primary)" }}
          />
        </div>
        <Button size="sm" variant="primary" data-testid="ssh-concurrent-send-btn" disabled={!composerText || selectedHostIds.length === 0} onClick={handleSendComposer} leftIcon={<Send className="size-3" />}>发送</Button>
        <Button size="sm" variant="danger-ghost" data-testid="ssh-concurrent-ctrl-c-btn" disabled={selectedHostIds.length === 0} onClick={() => deliverInput("\x03")}>^C</Button>
        <Button size="sm" variant="secondary" data-testid="ssh-concurrent-esc-btn" disabled={selectedHostIds.length === 0} onClick={() => deliverInput("\x1b")}>ESC</Button>
      </div>

      <ConfirmDialog
        open={prodConfirmOpen}
        onClose={() => { setProdConfirmOpen(false); setPendingPayload(null); }}
        tone="danger"
        title="开启包含 PROD 生产主机的多终端广播"
        description="启用后，您在底部输入的命令、^C 与 ESC 将同步发送至所有已勾选终端（包含生产环境主机）。"
        target={{ kind: "PROD Broadcast", name: prodSelectedHosts.map((h) => h.title).join(", ") }}
        impactNote="批量广播命令可能导致多台生产主机同时中断或配置变更，请确认您已核对目标主机列表。"
        confirmPhrase={prodConfirmPhrase}
        confirmLabel="确认开启广播"
        onConfirm={() => {
          setProdBroadcastAuthorized(true);
          setDispatchMode("broadcast");
          if (pendingPayload !== null) {
            for (const id of selectedHostIds) sendersRef.current.get(id)?.(pendingPayload);
            setPendingPayload(null);
          }
          return { ok: true };
        }}
      />
    </div>
  );
}
