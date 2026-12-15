import type { SshHostSummary } from "@navis/ipc-contract";

export type SshCredentialsTab = "identities" | "keygen" | "known_hosts";
export type SshImportExportMode = "import" | "export";

export type SshUiEvent =
  | { type: "open_host_create"; groupId?: string | null }
  | { type: "open_host_edit"; host: SshHostSummary }
  | { type: "open_credentials"; tab?: SshCredentialsTab }
  | { type: "open_import_export"; mode?: SshImportExportMode }
  | { type: "request_split_right" }
  | { type: "open_remote_editor"; hostId: string; path: string; name?: string }
  | {
      type: "send_terminal_input";
      hostId?: string;
      tabId?: string;
      data: string;
    }
  | {
      type: "fill_quick_input";
      hostId?: string;
      tabId?: string;
      text: string;
    }
  | { type: "navigate_sftp_path"; hostId: string; path: string }
  | { type: "open_process_manager"; hostId: string }
  | { type: "open_concurrent_workspace"; hostIds: string[] }
  | { type: "open_audit_panel"; hostId?: string }
  | {
      type: "open_local_terminal";
      shellId?: string;
      label?: string;
      cwd?: string;
    };

type SshUiEventListener = (event: SshUiEvent) => void;

const listeners = new Set<SshUiEventListener>();

function emitSshUiEvent(event: SshUiEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeSshUiEvents(
  listener: SshUiEventListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openCreateHostModal(opts?: { groupId?: string | null }): void {
  emitSshUiEvent({ type: "open_host_create", groupId: opts?.groupId });
}

export function openEditHostModal(host: SshHostSummary): void {
  emitSshUiEvent({ type: "open_host_edit", host });
}

export function openCredentialsDialog(tab?: SshCredentialsTab): void {
  emitSshUiEvent({ type: "open_credentials", tab });
}

export function openImportExportModal(mode?: SshImportExportMode): void {
  emitSshUiEvent({ type: "open_import_export", mode });
}

export function requestSshSplitRight(): void {
  emitSshUiEvent({ type: "request_split_right" });
}

export function openRemoteEditorTab(opts: {
  hostId: string;
  path: string;
  name?: string;
}): void {
  emitSshUiEvent({ type: "open_remote_editor", ...opts });
}

export function sendInputToActiveTerminal(opts: {
  hostId?: string;
  tabId?: string;
  data: string;
}): void {
  emitSshUiEvent({ type: "send_terminal_input", ...opts });
}

export function fillActiveQuickInput(opts: {
  hostId?: string;
  tabId?: string;
  text: string;
}): void {
  emitSshUiEvent({ type: "fill_quick_input", ...opts });
}

export function navigateSftpPath(opts: { hostId: string; path: string }): void {
  emitSshUiEvent({ type: "navigate_sftp_path", ...opts });
}

export function openProcessManagerModal(hostId: string): void {
  emitSshUiEvent({ type: "open_process_manager", hostId });
}

export function openConcurrentWorkspace(hostIds: string[]): void {
  emitSshUiEvent({ type: "open_concurrent_workspace", hostIds });
}

export function openSshAuditPanel(hostId?: string): void {
  emitSshUiEvent({ type: "open_audit_panel", hostId });
}

export function openLocalTerminal(opts?: {
  shellId?: string;
  label?: string;
  cwd?: string;
}): void {
  emitSshUiEvent({ type: "open_local_terminal", ...opts });
}
