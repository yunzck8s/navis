// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type {
  SshHostSummary,
  SshSftpEntry,
  SshTransferJob,
} from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SshTransferConflictEvent,
  SshTransferProgressEvent,
} from "../../lib/sshWsClient";
import { resetSshStoreForTests, useSshStore } from "../../store/useSshStore";

const mocks = vi.hoisted(() => {
  const sftpList = vi.fn();
  const sftpSetPrivilege = vi.fn();
  const sftpChmodChown = vi.fn();
  const sftpReadFile = vi.fn();
  const sftpWriteFile = vi.fn();
  const sftpStartUpload = vi.fn();
  const sftpStartDownload = vi.fn();
  const sftpListTransfers = vi.fn();
  const sftpControlTransfer = vi.fn();
  const selectFolder = vi.fn();
  const selectFiles = vi.fn();
  const getPathForFile = vi.fn<(file: File) => string>();

  const loadMonaco = vi.fn();
  let transferHandlers: {
    onProgress?: (ev: SshTransferProgressEvent) => void;
    onConflict?: (ev: SshTransferConflictEvent) => void;
  } | null = null;
  const subscribeTransfers = vi.fn(
    (
      _hostId: string | undefined,
      handlers: {
        onProgress?: (ev: SshTransferProgressEvent) => void;
        onConflict?: (ev: SshTransferConflictEvent) => void;
      },
    ) => {
      transferHandlers = handlers;
      return { unsubscribe: vi.fn() };
    },
  );
  const decideSftpConflict = vi.fn();

  return {
    sftpList,
    sftpSetPrivilege,
    sftpChmodChown,
    sftpReadFile,
    sftpWriteFile,
    sftpStartUpload,
    sftpStartDownload,
    sftpListTransfers,
    sftpControlTransfer,
    selectFolder,
    selectFiles,
    getPathForFile,
    loadMonaco,
    subscribeTransfers,
    decideSftpConflict,
    getTransferHandlers: () => transferHandlers,
    resetTransferHandlers: () => {
      transferHandlers = null;
    },
  };
});

vi.mock("../../lib/navisClient", () => ({
  getNavisApi: () => ({
    ssh: {
      sftpList: mocks.sftpList,
      sftpSetPrivilege: mocks.sftpSetPrivilege,
      sftpChmodChown: mocks.sftpChmodChown,
      sftpReadFile: mocks.sftpReadFile,
      sftpWriteFile: mocks.sftpWriteFile,
      sftpStartUpload: mocks.sftpStartUpload,
      sftpStartDownload: mocks.sftpStartDownload,
      sftpListTransfers: mocks.sftpListTransfers,
      sftpControlTransfer: mocks.sftpControlTransfer,
    },
    window: {
      selectFolder: mocks.selectFolder,
      selectFiles: mocks.selectFiles,
      getPathForFile: mocks.getPathForFile,
    },
  }),
}));

vi.mock("../../lib/sshWsClient", () => ({
  sshWsClient: {
    subscribeTransfers: mocks.subscribeTransfers,
    decideSftpConflict: mocks.decideSftpConflict,
  },
}));

vi.mock("../k8s/YamlEditorTab", () => ({
  loadMonaco: mocks.loadMonaco,
  MonacoDiffModal: () => null,
}));

import { SshChmodChownDialog } from "./SshChmodChownDialog";
import { SshRemoteEditorTab } from "./SshRemoteEditorTab";
import { SshSftpPanel } from "./SshSftpPanel";
import { SshTransferQueue } from "./SshTransferQueue";
import { subscribeSshUiEvents } from "./sshUiEvents";

function makeHost(overrides: Partial<SshHostSummary> = {}): SshHostSummary {
  return {
    id: "h-1",
    groupId: null,
    source: "manual",
    title: "app-prod-01",
    host: "10.20.0.10",
    port: 22,
    username: "ubuntu",
    authType: "agent",
    identityId: null,
    externalCred: null,
    hasSecret: false,
    hasPassphrase: false,
    proxyJumpChain: [],
    disableProxy: false,
    forwardAgent: false,
    verifyHostKey: true,
    envTag: "prod",
    favorite: false,
    options: {},
    note: "",
    latencyMs: 12,
    status: "connected",
    connectCount: 1,
    ...overrides,
  };
}

const SAMPLE_ENTRIES: SshSftpEntry[] = [
  {
    name: "etc",
    path: "/etc",
    kind: "dir",
    size: 4096,
    mode: 0o755,
    modifiedAt: "2026-12-15T10:00:00Z",
    owner: "root",
    group: "root",
    isHidden: false,
  },
  {
    name: "nginx.conf",
    path: "/etc/nginx.conf",
    kind: "file",
    size: 2048,
    mode: 0o644,
    modifiedAt: "2026-12-15T10:00:00Z",
    owner: "root",
    group: "root",
    isHidden: false,
  },
  {
    name: ".env",
    path: "/.env",
    kind: "file",
    size: 128,
    mode: 0o600,
    modifiedAt: "2026-12-15T10:00:00Z",
    owner: "ubuntu",
    group: "ubuntu",
    isHidden: true,
  },
];

describe("M2 SFTP Panel, Chmod/Chown, Remote Editor, and Transfer Queue", () => {
  beforeEach(() => {
    resetSshStoreForTests();
    vi.clearAllMocks();
    mocks.resetTransferHandlers();
    window.localStorage?.clear();
    useSshStore.setState({
      initialized: true,
      hosts: [makeHost()],
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("switches Tree / List / Dual-Pane modes, emits terminal cd, and toggles dotfiles + sudo", async () => {
    mocks.sftpList.mockResolvedValue({
      path: "/srv/app",
      realPath: "/srv/app",
      elevated: false,
      entries: SAMPLE_ENTRIES,
    });
    mocks.sftpSetPrivilege.mockResolvedValue({
      hostId: "h-1",
      elevated: true,
    });

    const emittedInputs: Array<{ hostId?: string; data: string }> = [];
    const unsub = subscribeSshUiEvents((ev) => {
      if (ev.type === "send_terminal_input") {
        emittedInputs.push({ hostId: ev.hostId, data: ev.data });
      }
    });

    render(<SshSftpPanel hostId="h-1" activeCwd="/srv/app" />);

    expect(await screen.findByTestId("sftp-list-view")).toBeInTheDocument();
    expect(screen.getByTestId("sftp-row-nginx.conf")).toBeInTheDocument();
    expect(screen.queryByTestId("sftp-row-.env")).toBeNull();

    // Toggle dotfiles on
    fireEvent.click(screen.getByLabelText("切换隐藏文件"));
    expect(await screen.findByTestId("sftp-row-.env")).toBeInTheDocument();

    // Switch to Tree view
    fireEvent.click(screen.getByRole("tab", { name: "树形" }));
    expect(screen.getByTestId("sftp-tree-view")).toBeInTheDocument();

    // Switch to Dual-Pane view
    fireEvent.click(screen.getByRole("tab", { name: "双栏" }));
    expect(await screen.findByTestId("sftp-dual-view")).toBeInTheDocument();
    expect(
      screen.getByTestId("sftp-dual-secondary-pane"),
    ).toBeInTheDocument();

    // Reverse terminal cd
    fireEvent.click(screen.getByLabelText("终端 cd 到此目录"));
    expect(emittedInputs).toEqual([
      { hostId: "h-1", data: "cd '/srv/app'\n" },
    ]);

    // Sudo privilege modal flow
    fireEvent.click(screen.getByTestId("sftp-sudo-toggle"));
    const submitBtn = await screen.findByRole("button", {
      name: "验证并提权",
    });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(mocks.sftpSetPrivilege).toHaveBeenCalledWith({
        hostId: "h-1",
        elevated: true,
      });
    });

    unsub();
  });

  it("syncs 3x3 chmod matrix with octal preview and enforces L3 confirmPhrase on PROD recursive -R", async () => {
    mocks.sftpChmodChown.mockResolvedValue({
      hostId: "h-1",
      path: "/var/www",
      appliedMode: 0o755,
    });
    const onClose = vi.fn();
    const onSaved = vi.fn();

    render(
      <SshChmodChownDialog
        open
        hostId="h-1"
        hostTitle="app-prod-01"
        isProd
        entry={{
          name: "www",
          path: "/var/www",
          kind: "dir",
          size: 4096,
          mode: 0o644,
          modifiedAt: "2026-12-15T10:00:00Z",
          owner: "www-data",
          group: "www-data",
          isHidden: false,
        }}
        onClose={onClose}
        onSaved={onSaved}
      />,
    );

    const octalInput = screen.getByTestId("ssh-chmod-octal-input");
    expect(octalInput).toHaveValue("0644");

    fireEvent.change(octalInput, { target: { value: "0755" } });
    fireEvent.click(screen.getByLabelText("递归应用至子目录 (-R)"));
    fireEvent.click(screen.getByLabelText("使用 sudo 提权执行"));

    expect(screen.getByTestId("ssh-chmod-preview")).toHaveTextContent(
      "sudo chmod -R 0755 '/var/www' && sudo chown -R www-data:www-data '/var/www'",
    );

    // Submitting PROD recursive -R opens L3 ConfirmDialog instead of immediately calling IPC
    fireEvent.click(screen.getByRole("button", { name: "应用变更" }));
    const confirmRecursiveBtn = await screen.findByRole("button", {
      name: "确认递归修改",
    });
    expect(confirmRecursiveBtn).toBeDisabled();
    expect(mocks.sftpChmodChown).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText("app-prod-01"), {
      target: { value: "app-prod-01" },
    });
    expect(confirmRecursiveBtn).toBeEnabled();
    fireEvent.click(confirmRecursiveBtn);

    await waitFor(() => {
      expect(mocks.sftpChmodChown).toHaveBeenCalledWith({
        hostId: "h-1",
        path: "/var/www",
        mode: 0o755,
        owner: "www-data",
        group: "www-data",
        recursive: true,
        useSudo: true,
      });
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it("lazy-loads Monaco in SshRemoteEditorTab and shows SFTP download fallback on FILE_TOO_LARGE", async () => {
    const disposeModel = vi.fn();
    const disposeEditor = vi.fn();
    mocks.loadMonaco.mockResolvedValue({
      KeyMod: { CtrlCmd: 2048 },
      KeyCode: { KeyS: 49 },
      editor: {
        createModel: vi.fn(() => ({
          getValue: () => "server { listen 80; }",
          setValue: vi.fn(),
          dispose: disposeModel,
        })),
        create: vi.fn(() => ({
          onDidChangeModelContent: vi.fn(),
          addCommand: vi.fn(),
          layout: vi.fn(),
          dispose: disposeEditor,
        })),
        setTheme: vi.fn(),
      },
    });
    mocks.sftpReadFile.mockResolvedValueOnce({
      path: "/etc/nginx.conf",
      content: "server { listen 80; }",
      encoding: "utf-8",
      sizeBytes: 21,
      lineEnding: "lf",
      isBinary: false,
      modifiedAt: "2026-12-15T10:00:00Z",
    });

    const { unmount } = render(
      <SshRemoteEditorTab
        tabId="ed-1"
        hostId="h-1"
        path="/etc/nginx.conf"
        active
      />,
    );

    await waitFor(() => {
      expect(mocks.loadMonaco).toHaveBeenCalledTimes(1);
    });
    unmount();

    // 413 FILE_TOO_LARGE renders friendly error + SFTP download fallback
    mocks.sftpReadFile.mockRejectedValueOnce(
      new Error(
        'NAVIS_SSH_ERR:{"code":"FILE_TOO_LARGE","message":"File exceeds 10 MiB limit"}',
      ),
    );
    render(
      <SshRemoteEditorTab
        tabId="ed-2"
        hostId="h-1"
        path="/var/log/huge.log"
        active
      />,
    );

    expect(
      await screen.findByRole("button", { name: "通过 SFTP 下载到本地" }),
    ).toBeInTheDocument();
  });

  it("renders transfer queue updates and sends conflict decisions via sshWsClient", async () => {
    const initialJob: SshTransferJob = {
      id: "job-1",
      hostId: "h-1",
      direction: "upload",
      mode: "file",
      localPath: "C:\\tmp\\app.tar.gz",
      remotePath: "/srv/app.tar.gz",
      status: "running",
      conflictPolicy: "ask",
      bytesDone: 512,
      bytesTotal: 1024,
      speedBps: 2048,
      createdAt: "2026-12-15T10:00:00Z",
      updatedAt: "2026-12-15T10:00:00Z",
    };
    mocks.sftpListTransfers.mockResolvedValue([initialJob]);

    render(<SshTransferQueue hostId="h-1" />);

    expect(await screen.findByTestId("transfer-job-job-1")).toHaveTextContent(
      "50%",
    );

    act(() => {
      mocks.getTransferHandlers()?.onProgress?.({
        jobId: "job-1",
        status: "running",
        bytesDone: 1024,
        bytesTotal: 1024,
        speedBps: 4096,
      });
      mocks.getTransferHandlers()?.onConflict?.({
        jobId: "job-1",
        conflictId: "cf-99",
        path: "/srv/app.tar.gz",
        existingSize: 1000,
        incomingSize: 1024,
      });
    });

    expect(screen.getByTestId("transfer-job-job-1")).toHaveTextContent("100%");
    expect(
      screen.getByTestId("sftp-transfer-conflict-card"),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重命名" }));
    expect(mocks.decideSftpConflict).toHaveBeenCalledWith(
      "cf-99",
      "rename",
      false,
    );
  });

  it("uses Electron 45 window.getPathForFile on drag-drop and refuses bare filename fallback", async () => {
    mocks.sftpList.mockResolvedValue({
      path: "/srv/app",
      realPath: "/srv/app",
      elevated: false,
      entries: SAMPLE_ENTRIES,
    });
    mocks.sftpStartUpload.mockResolvedValue({ id: "job-up-1" });

    render(<SshSftpPanel hostId="h-1" activeCwd="/srv/app" />);
    const panel = await screen.findByTestId("ssh-sftp-panel");
    await screen.findByTestId("sftp-row-nginx.conf");

    // 1. Unresolvable File (neither getPathForFile nor File.path) -> never falls back to bare f.name
    mocks.getPathForFile.mockReturnValue("");
    const bareFile = new File(["hello"], "bare.txt", { type: "text/plain" });
    fireEvent.drop(panel, { dataTransfer: { files: [bareFile] } });
    expect(mocks.sftpStartUpload).not.toHaveBeenCalled();

    // 2. Resolvable via window.getPathForFile -> uploads exact absolute path
    mocks.getPathForFile.mockReturnValue("C:\\Users\\ops\\deploy.tar.gz");
    const validFile = new File(["pkg"], "deploy.tar.gz");
    fireEvent.drop(panel, { dataTransfer: { files: [validFile] } });

    await waitFor(() => {
      expect(mocks.sftpStartUpload).toHaveBeenCalledWith(
        expect.objectContaining({
          hostId: "h-1",
          localPaths: ["C:\\Users\\ops\\deploy.tar.gz"],
          remoteDir: "/srv/app",
        }),
      );
    });
  });
});
