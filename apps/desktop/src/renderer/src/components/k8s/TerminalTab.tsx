import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type K8sPtyHandle,
  type K8sPtyOpenOptions,
  k8sWsClient,
} from "../../lib/k8sWsClient";
import { getNavisApi } from "../../lib/navisClient";
import {
  sharedTerminalPool,
  type TerminalPool,
} from "../../lib/terminalPool";
import { useK8sStore } from "../../store/useK8sStore";
import {
  BaseTerminalPane,
  type BaseTerminalPaneHandle,
  type TerminalConnectionStatus,
  type TerminalDiagnosePayload,
  type TerminalTransport,
  type TerminalTransportCallbacks,
} from "../shared/BaseTerminalPane";

const K8S_NODE_SHELL_IMAGE_KEY = "navis.k8s.defaultNodeShellImage";
const K8S_TERM_SHELL_KEY = "navis.k8s.terminalDefaultShell";
const K8S_TERM_FONT_SIZE_KEY = "navis.k8s.terminalFontSize";
const K8S_TERM_SCROLLBACK_KEY = "navis.k8s.terminalScrollback";

const DEFAULT_SHELL_OPTIONS = [
  "/bin/bash",
  "/bin/sh",
  "/bin/ash",
  "/bin/zsh",
] as const;

function readPref(key: string, fallback: string): string {
  try {
    return window.localStorage?.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function extractContainersFromRaw(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return [];
  const spec = (raw as { spec?: Record<string, unknown> }).spec;
  if (!spec || typeof spec !== "object") return [];
  const collect = (list: unknown): string[] =>
    Array.isArray(list)
      ? list
          .map((c) => (c as { name?: unknown })?.name)
          .filter((n): n is string => typeof n === "string" && n.length > 0)
      : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of [
    ...collect(spec.containers),
    ...collect(spec.initContainers),
    ...collect(spec.ephemeralContainers),
  ]) {
    if (!seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

interface ManagedPtySession {
  handle: K8sPtyHandle;
  exited: boolean;
  exitCode: number | null;
  exitReason?: string;
  errorCode?: string;
  errorMessage?: string;
  status: TerminalConnectionStatus;
  callbacks: TerminalTransportCallbacks | null;
}

const activePtySessions = new Map<string, ManagedPtySession>();

function utf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function disposeTerminalSession(
  tabId: string,
  pool: TerminalPool = sharedTerminalPool,
): void {
  const session = activePtySessions.get(tabId);
  if (session) {
    try {
      session.handle.close();
    } catch {
      // ignore
    }
    session.callbacks = null;
    activePtySessions.delete(tabId);
  }
  pool.close(tabId);
}

export interface TerminalTabProps {
  tabId: string;
  mode: "pod_exec" | "node_shell";
  clusterId: string;
  namespace?: string;
  pod?: string;
  container?: string;
  nodeName?: string;
  shell?: string;
  active: boolean;
  isDark?: boolean;
  pool?: TerminalPool;
}

export function TerminalTab({
  tabId,
  mode,
  clusterId,
  namespace,
  pod,
  container,
  nodeName,
  shell,
  active,
  isDark,
  pool = sharedTerminalPool,
}: TerminalTabProps) {
  const paneRef = useRef<BaseTerminalPaneHandle | null>(null);

  const clusterNodeShellImage = useK8sStore(
    (s) => s.clusters.find((c) => c.id === clusterId)?.nodeShellImage,
  );
  const podDetailCacheKey =
    mode === "pod_exec" && pod
      ? `${clusterId}::v1/pods::${namespace ?? "default"}::${pod}`
      : "";
  const cachedPodItem = useK8sStore((s) =>
    podDetailCacheKey ? s.detailItemsCache[podDetailCacheKey] : undefined,
  );

  const [selectedShell, setSelectedShell] = useState(
    () => shell ?? (readPref(K8S_TERM_SHELL_KEY, "/bin/sh") || "/bin/sh"),
  );
  const [selectedContainer, setSelectedContainer] = useState(container ?? "");
  const [fetchedContainers, setFetchedContainers] = useState<string[]>([]);

  const selectedShellRef = useRef(selectedShell);
  selectedShellRef.current = selectedShell;
  const selectedContainerRef = useRef(selectedContainer);
  selectedContainerRef.current = selectedContainer;
  const clusterNodeShellImageRef = useRef(clusterNodeShellImage);
  clusterNodeShellImageRef.current = clusterNodeShellImage;

  const cachedContainers = useMemo(
    () => extractContainersFromRaw(cachedPodItem?.raw),
    [cachedPodItem?.raw],
  );

  useEffect(() => {
    if (mode !== "pod_exec" || !pod || cachedContainers.length > 0) return;
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.getResource) return;

    let cancelled = false;
    void k8sApi
      .getResource({
        clusterId,
        gvr: "v1/pods",
        name: pod,
        namespace: namespace ?? "default",
      })
      .then((item) => {
        if (cancelled || !item?.raw) return;
        const discovered = extractContainersFromRaw(item.raw);
        if (discovered.length > 0) {
          setFetchedContainers(discovered);
        }
      })
      .catch(() => {
        // ignore container discovery failures
      });

    return () => {
      cancelled = true;
    };
  }, [mode, clusterId, namespace, pod, cachedContainers.length]);

  const availableContainers = useMemo(() => {
    const base =
      cachedContainers.length > 0 ? cachedContainers : fetchedContainers;
    const merged = new Set<string>(base);
    if (selectedContainer) merged.add(selectedContainer);
    if (container) merged.add(container);
    return Array.from(merged);
  }, [cachedContainers, fetchedContainers, selectedContainer, container]);

  useEffect(() => {
    if (!selectedContainer && availableContainers.length > 0) {
      setSelectedContainer(availableContainers[0]);
      selectedContainerRef.current = availableContainers[0];
    }
  }, [selectedContainer, availableContainers]);

  const shellOptions = useMemo(() => {
    const set = new Set<string>(DEFAULT_SHELL_OPTIONS);
    if (selectedShell) set.add(selectedShell);
    return Array.from(set);
  }, [selectedShell]);

  // Sync K8s WebSocket connection state with the active PTY session
  useEffect(() => {
    return k8sWsClient.subscribeConnectionState((wsState) => {
      const current = activePtySessions.get(tabId);
      if (!current) return;
      if (current.exited || current.errorMessage) {
        current.status = "disconnected";
        current.callbacks?.onStatus?.("disconnected");
        return;
      }
      if (wsState === "connected") {
        current.status = "connected";
        current.callbacks?.onStatus?.("connected");
      } else if (wsState === "connecting" || wsState === "reconnecting") {
        current.status = "connecting";
        current.callbacks?.onStatus?.("connecting");
      }
    });
  }, [tabId]);

  const transport = useMemo<TerminalTransport>(
    () => ({
      connect: ({ cols, rows, forceReconnect, callbacks }) => {
        const existing = activePtySessions.get(tabId);
        if (existing && !forceReconnect) {
          existing.callbacks = callbacks;
          if (existing.exited) {
            callbacks.onExit?.(existing.exitCode, existing.exitReason, {
              silent: true,
            });
          } else if (existing.errorMessage) {
            callbacks.onError?.(existing.errorMessage, existing.errorCode, {
              silent: true,
            });
          } else {
            callbacks.onStatus?.(existing.status);
          }
          return {
            sendInput: (data) => {
              if (!existing.exited) {
                existing.handle.sendInput(utf8ToBase64(data));
              }
            },
            resize: (c, r) => {
              if (!existing.exited) {
                existing.handle.resize(c, r);
              }
            },
            detach: () => {
              if (existing.callbacks === callbacks) {
                existing.callbacks = null;
              }
            },
            close: () => {
              disposeTerminalSession(tabId, pool);
            },
          };
        }

        if (existing) {
          existing.callbacks = null;
          try {
            existing.handle.close();
          } catch {
            // ignore
          }
          activePtySessions.delete(tabId);
        }

        const session: ManagedPtySession = {
          exited: false,
          exitCode: null,
          status: "connecting",
          callbacks,
          handle: null as unknown as K8sPtyHandle,
        };
        activePtySessions.set(tabId, session);

        const defaultNodeImage = readPref(K8S_NODE_SHELL_IMAGE_KEY, "").trim();
        const clusterOverridesImage = Boolean(
          clusterNodeShellImageRef.current?.trim(),
        );

        const openOpts: K8sPtyOpenOptions & { nodeShellImage?: string } = {
          kind: mode,
          clusterId,
          namespace,
          pod,
          container: selectedContainerRef.current || undefined,
          nodeName,
          shell: selectedShellRef.current,
          cols,
          rows,
          ...(mode === "node_shell" &&
          !clusterOverridesImage &&
          defaultNodeImage
            ? { nodeShellImage: defaultNodeImage }
            : {}),
        };

        const handle = k8sWsClient.openPty(openOpts, {
          onOut: (dataBase64) => {
            if (!session.exited && session.status !== "connected") {
              session.status = "connected";
              session.callbacks?.onStatus?.("connected");
            }
            try {
              const bytes = base64ToBytes(dataBase64);
              if (session.callbacks) {
                session.callbacks.onData(bytes);
              } else {
                pool.get(tabId)?.term.write(bytes);
              }
            } catch {
              // ignore decode errors
            }
          },
          onExit: (code, reason) => {
            session.exited = true;
            session.exitCode = code;
            session.exitReason = reason;
            session.status = "disconnected";
            if (session.callbacks) {
              session.callbacks.onExit?.(code, reason);
            } else {
              const msg = reason
                ? `会话已结束 (exit ${code}: ${reason})`
                : `会话已结束 (exit ${code})`;
              pool.get(tabId)?.term.writeln(`\r\n\x1b[33m[${msg}]\x1b[0m`);
            }
          },
          onError: (code, message) => {
            session.errorCode = code;
            session.errorMessage = message;
            session.status = "disconnected";
            if (session.callbacks) {
              session.callbacks.onError?.(message, code);
              session.callbacks.onStatus?.("disconnected");
            } else {
              pool
                .get(tabId)
                ?.term.writeln(`\r\n\x1b[31m[错误] ${code}: ${message}\x1b[0m`);
            }
          },
        });

        if (k8sWsClient.getState() === "connected" && !session.exited) {
          session.status = "connected";
          callbacks.onStatus?.("connected");
        }

        session.handle = handle;

        return {
          sendInput: (data) => {
            if (!session.exited) {
              session.handle.sendInput(utf8ToBase64(data));
            }
          },
          resize: (c, r) => {
            if (!session.exited) {
              session.handle.resize(c, r);
            }
          },
          detach: () => {
            if (session.callbacks === callbacks) {
              session.callbacks = null;
            }
          },
          close: () => {
            disposeTerminalSession(tabId, pool);
          },
        };
      },
    }),
    [tabId, mode, clusterId, namespace, pod, nodeName, pool],
  );

  const handleShellSwitch = useCallback((nextShell: string) => {
    setSelectedShell(nextShell);
    selectedShellRef.current = nextShell;
    paneRef.current?.reconnect();
  }, []);

  const handleContainerSwitch = useCallback((nextContainer: string) => {
    setSelectedContainer(nextContainer);
    selectedContainerRef.current = nextContainer;
    paneRef.current?.reconnect();
  }, []);

  const handleDiagnose = useCallback(
    async ({ snippet, exitMessage, errorMessage }: TerminalDiagnosePayload) => {
      await useK8sStore.getState().sendToCoworkDiagnosis({
        clusterId,
        gvr: mode === "node_shell" ? "v1/nodes" : "v1/pods",
        kind: mode === "node_shell" ? "Node" : "Pod",
        name: mode === "node_shell" ? (nodeName ?? "node") : (pod ?? "pod"),
        namespace: mode === "pod_exec" ? namespace : undefined,
        container:
          mode === "pod_exec" ? selectedContainerRef.current || undefined : undefined,
        warningSummary:
          [errorMessage, exitMessage].filter(Boolean).join(" | ") || undefined,
        logSnippet: snippet || undefined,
      });
    },
    [clusterId, mode, nodeName, pod, namespace],
  );

  const targetTitle =
    mode === "node_shell"
      ? `Node Shell · ${nodeName ?? "node"}`
      : `Exec · ${namespace ?? "default"}/${pod ?? "pod"}${selectedContainer ? ` (${selectedContainer})` : ""}`;

  const k8sToolbarControls = (
    <>
      {mode === "pod_exec" && availableContainers.length > 0 && (
        <select
          value={selectedContainer}
          onChange={(e) => handleContainerSwitch(e.target.value)}
          aria-label="Container"
          title="切换目标容器"
          className="rounded border px-1.5 py-0.5 font-mono text-[11px] outline-none"
          style={{
            backgroundColor: "var(--bg-canvas)",
            borderColor: "var(--border-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {availableContainers.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      )}

      <select
        value={selectedShell}
        onChange={(e) => handleShellSwitch(e.target.value)}
        aria-label="Shell"
        title="切换 Shell 并自动重连"
        className="rounded border px-1.5 py-0.5 font-mono text-[11px] outline-none"
        style={{
          backgroundColor: "var(--bg-canvas)",
          borderColor: "var(--border-subtle)",
          color: "var(--text-secondary)",
        }}
      >
        {shellOptions.map((sh) => (
          <option key={sh} value={sh}>
            {sh}
          </option>
        ))}
      </select>
    </>
  );

  return (
    <BaseTerminalPane
      ref={paneRef}
      terminalId={tabId}
      title={targetTitle}
      active={active}
      isDark={isDark}
      pool={pool}
      transport={transport}
      toolbarRight={k8sToolbarControls}
      fontSizeStorageKey={K8S_TERM_FONT_SIZE_KEY}
      scrollbackStorageKey={K8S_TERM_SCROLLBACK_KEY}
      preserveBufferOnReconnect
      statusOnError="disconnected"
      onDiagnose={handleDiagnose}
      showDiagnoseButton="auto"
    />
  );
}
