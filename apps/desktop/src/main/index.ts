import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  net,
  protocol,
  utilityProcess,
  type UtilityProcess,
} from "electron";
import {
  EIPC_CHANNELS,
  type CoworkEvent,
  type StorageMigrationProgress,
} from "@navis/ipc-contract";
import { CoworkManager, type WorkerPortLike } from "./coworkManager.js";
import { DesktopIntegrationManager } from "./desktopIntegration.js";
import { createDevLogger } from "./devLogger.js";
import { registerAllEipcHandlers } from "./ipcHandlers.js";
import { K8sBridge } from "./k8sBridge.js";
import { LocalPtyManager } from "./localPtyManager.js";
import { OpsDaemonClient } from "./opsDaemonClient.js";
import { SettingsStore } from "./settingsStore.js";
import { SkillLoader } from "./skillLoader.js";
import { SshBridge } from "./sshBridge.js";
import {
  resolveInitialStoragePaths,
  StorageManager,
} from "./storageManager.js";
import { getDefaultVmBundleDir, VmClient } from "./vmClient.js";
import type {
  PtyWorkerInboundMessage,
  PtyWorkerOutboundMessage,
} from "../workers/ptyHostWorker.js";
import type {
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
  SearchWorkerInboundMessage,
  SearchWorkerOutboundMessage,
  StallWorkerInboundMessage,
  StallWorkerOutboundMessage,
} from "../workers/workerMessages.js";

const mainDir = path.dirname(fileURLToPath(import.meta.url));
// Development runs under electron.exe. Give its taskbar group a Navis identity.
const windowsDevAppId =
  process.platform === "win32" && !app.isPackaged
    ? "dev.navis.cowork.development"
    : undefined;
if (windowsDevAppId) app.setAppUserModelId(windowsDevAppId);

// Must be called before app.whenReady() so `navis-file://` works inside sandboxed renderer.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "navis-file",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
      stream: true,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;
let coworkManager: CoworkManager | null = null;
let opsDaemon: OpsDaemonClient | null = null;
let k8sBridge: K8sBridge | null = null;
let sshBridge: SshBridge | null = null;
let localPtyManager: LocalPtyManager | null = null;
let vmClient: VmClient | null = null;
let settingsStore: SettingsStore | null = null;
let desktopIntegration: DesktopIntegrationManager | null = null;
const spawnedWorkers: UtilityProcess[] = [];

function wrapUtilityProcess<TIn, TOut>(
  workerRelPath: string,
  serviceName: string,
): WorkerPortLike<TIn, TOut> | undefined {
  const fullPath = path.join(mainDir, workerRelPath);
  if (!fs.existsSync(fullPath)) {
    console.warn(`[navis:main] Worker script not found: ${fullPath}`);
    return undefined;
  }
  const proc = utilityProcess.fork(fullPath, [], { serviceName });
  spawnedWorkers.push(proc);
  return {
    postMessage: (msg) => proc.postMessage(msg),
    onExit: (handler) => proc.once("exit", handler),
    onMessage: (handler) => {
      proc.on("message", (data) => handler(data as TOut));
    },
  };
}

function registerSafeNavisFileProtocol(cowork: CoworkManager): void {
  protocol.handle("navis-file", async (request) => {
    try {
      const parsed = new URL(request.url);
      const sessionId = decodeURIComponent(parsed.hostname);
      const segments = parsed.pathname
        .split("/")
        .filter(Boolean)
        .map((seg) => decodeURIComponent(seg));

      // Strict containment: ONLY serve `navis-file://<sessionId>/outputs/<relativePath>`
      if (!sessionId || segments.length < 2 || segments[0] !== "outputs") {
        return new Response("Forbidden: only session outputs/ files may be served", {
          status: 403,
        });
      }

      const relativePath = segments.slice(1).join("/");
      const safeFilePath = cowork.resolveSafeOutputFilePath(
        sessionId,
        relativePath,
      );
      if (!fs.existsSync(safeFilePath) || !fs.statSync(safeFilePath).isFile()) {
        return new Response("Not Found", { status: 404 });
      }
      return net.fetch(pathToFileURL(safeFilePath).toString());
    } catch (err) {
      return new Response(
        err instanceof Error ? err.message : "Forbidden path",
        { status: 403 },
      );
    }
  });
}

function getWindowMaterial(): "mica" | "vibrancy" | "none" {
  if (process.platform === "win32") return "mica";
  if (process.platform === "darwin") return "vibrancy";
  return "none";
}

function createMainWindow(): { win: BrowserWindow; material: "mica" | "vibrancy" | "none" } {
  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";
  const material = getWindowMaterial();

  const win = new BrowserWindow({
    icon: desktopIntegration?.loadAppIcon(),
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    frame: false,
    titleBarStyle: "hidden",
    backgroundColor: isWin || isMac ? "#00000000" : "#1a1917",
    ...(isWin ? { backgroundMaterial: "mica" as const } : {}),
    ...(isMac ? { vibrancy: "sidebar" as const } : {}),
    webPreferences: {
      preload: path.join(mainDir, "../preload/index.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      disableDialogs: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      navigateOnDragDrop: false,
    },
  });

  if (windowsDevAppId) {
    win.setAppDetails({
      appId: windowsDevAppId,
      appIconPath: path.join(mainDir, "../../build/icon.ico"),
      relaunchCommand: `"${process.execPath}" "${app.getAppPath()}"`,
      relaunchDisplayName: "Navis",
    });
  }

  // Harden navigation & popups: never allow arbitrary external pages inside Electron window.
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, targetUrl) => {
    const devUrl = process.env.ELECTRON_RENDERER_URL;
    if (devUrl && targetUrl.startsWith(devUrl)) {
      return;
    }
    if (targetUrl.startsWith("file://")) {
      return;
    }
    event.preventDefault();
  });

  win.once("ready-to-show", () => {
    win.show();
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void win.loadFile(path.join(mainDir, "../renderer/index.html"));
  }

  return { win, material };
}

function broadcastEvent(event: CoworkEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(EIPC_CHANNELS.cowork.onEvent, event);
  }
}

function broadcastStorageProgress(progress: StorageMigrationProgress): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(EIPC_CHANNELS.storage.onProgress, progress);
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (desktopIntegration) {
      desktopIntegration.showMainWindow();
      return;
    }
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const userDataDir = app.getPath("userData");
    const initialPaths = resolveInitialStoragePaths(
      userDataDir,
      getDefaultVmBundleDir(),
    );
    const dataDir = initialPaths.dataDir;
    fs.mkdirSync(dataDir, { recursive: true });

    const devLogger = createDevLogger(dataDir, {
      startDir: mainDir,
      isPackaged: app.isPackaged,
    });
    devLogger.log(
      "main",
      `app ready (isPackaged=${String(app.isPackaged)}, dataDir=${dataDir}, vmBundleDir=${initialPaths.vmBundleDir})`,
    );

    process.on("uncaughtException", (err) => {
      devLogger.log("main:uncaughtException", err.stack || err.message);
    });
    process.on("unhandledRejection", (reason) => {
      const msg =
        reason instanceof Error ? reason.stack || reason.message : String(reason);
      devLogger.log("main:unhandledRejection", msg);
    });

    settingsStore = new SettingsStore(dataDir);
    const initialSettings = settingsStore.get();

    const skillLoader = new SkillLoader({
      toggleStatePath: path.join(dataDir, "skills-state.json"),
    });

    vmClient = new VmClient({
      bundleDir: initialPaths.vmBundleDir,
      stateFilePath: path.join(dataDir, "vm-state.json"),
      onEvent: (method, params) => {
        coworkManager?.handleVmEvent(method, params);
      },
    });
    vmClient.setVmTuning({
      memoryMb: initialSettings.vmMemoryMb,
      cpuCount: initialSettings.vmCpuCount,
      idleTimeoutSec: initialSettings.vmIdleTimeoutSec,
      hideGlobs: initialSettings.hideGlobs,
    });
    void vmClient.tryConnectQuietly().catch(() => false);

    opsDaemon = new OpsDaemonClient(dataDir, {
      onMcpApprovalRequested: (approval) => {
        coworkManager?.registerExternalMcpApproval(approval);
      },
      onScheduleFired: (scheduleId) => {
        void coworkManager?.runScheduleNow(scheduleId).catch(() => undefined);
      },
      onLog: (source, line) => devLogger.log(source, line),
    });
    await opsDaemon.start().catch(() => false);

    // Spawn dedicated Utility Process workers
    const agentWorker = wrapUtilityProcess<
      AgentWorkerInboundMessage,
      AgentWorkerOutboundMessage
    >("workers/agentRuntimeWorker.js", "navis-agent-runtime");

    const mcpWorker = wrapUtilityProcess<
      McpWorkerInboundMessage,
      McpWorkerOutboundMessage
    >("workers/mcpRuntimeWorker.js", "navis-mcp-runtime");

    const searchWorker = wrapUtilityProcess<
      SearchWorkerInboundMessage,
      SearchWorkerOutboundMessage
    >("workers/transcriptSearchWorker.js", "navis-transcript-search");

    const stallWorker = wrapUtilityProcess<
      StallWorkerInboundMessage,
      StallWorkerOutboundMessage
    >("workers/stallSamplerWorker.js", "navis-stall-sampler");

    const ptyWorker = wrapUtilityProcess<
      PtyWorkerInboundMessage,
      PtyWorkerOutboundMessage
    >("workers/ptyHostWorker.js", "navis-local-pty-host");

    stallWorker?.onMessage((msg) => {
      if (msg.type === "ping") {
        stallWorker.postMessage({
          type: "pong",
          seq: msg.seq,
          sentAt: msg.sentAt,
        });
      } else if (msg.type === "stall_detected") {
        console.warn(
          `[navis:watchdog] Main process event-loop stall detected: ${msg.lagMs}ms (seq=${msg.seq})`,
        );
      }
    });

    desktopIntegration = new DesktopIntegrationManager({
      mainDir,
      getMainWindow: () => mainWindow,
      onNewSession: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.executeJavaScript(
            'window.dispatchEvent(new CustomEvent("navis:new-session"))',
          ).catch(() => undefined);
        }
      },
      onBeforeQuitRequested: () => {
        desktopIntegration?.markQuitting();
      },
    });

    coworkManager = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      settingsStore,
      onNotify: (payload) => {
        if (settingsStore && desktopIntegration) {
          desktopIntegration.notifyUser(settingsStore.get(), payload);
        }
      },
      agentWorker,
      mcpWorker,
      searchWorker,
      selectFolder: async (opts) => {
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, {
              title: opts?.title ?? "选择要共享给 Cowork 的文件夹",
              defaultPath: opts?.defaultPath,
              properties: ["openDirectory"],
            })
          : await dialog.showOpenDialog({
              title: opts?.title ?? "选择要共享给 Cowork 的文件夹",
              defaultPath: opts?.defaultPath,
              properties: ["openDirectory"],
            });
        if (result.canceled || result.filePaths.length === 0) {
          return null;
        }
        return result.filePaths[0];
      },
      getActiveK8sContext: () => k8sBridge?.getActiveK8sContext() ?? null,
      getActiveSshContext: () => sshBridge?.getActiveSshContext() ?? null,
      broadcastEvent: (ev) => {
        broadcastEvent(ev);
        if (
          settingsStore &&
          desktopIntegration &&
          coworkManager &&
          (ev.type === "session.init" || ev.type === "turn.done" || ev.type === "error")
        ) {
          desktopIntegration.updateKeepAwake(
            settingsStore.get(),
            coworkManager.hasActiveSessions(),
          );
        }
      },
    });

    const storageManager = new StorageManager({
      userDataDir,
      defaultVmBundleDir: getDefaultVmBundleDir(),
      getDevLogPath: () => devLogger.logPath,
      hasActiveSessions: () => coworkManager?.hasActiveSessions() ?? false,
      pauseWatchers: () => coworkManager?.pauseWatchers(),
      stopOpsDaemon: () => {
        opsDaemon?.stop();
      },
      stopVm: async () => {
        if (vmClient?.isConnected()) {
          await vmClient.stopVM().catch(() => undefined);
        }
      },
      onRebind: async (next) => {
        settingsStore?.rebindDataDir(next.dataDir);
        skillLoader.rebindDataDir(next.dataDir);
        await vmClient?.rebindPaths(
          next.vmBundleDir,
          path.join(next.dataDir, "vm-state.json"),
        );
        await opsDaemon?.rebindDataDir(next.dataDir);
        coworkManager?.rebindDataDir(next.dataDir);
      },
      onProgress: broadcastStorageProgress,
    });

    k8sBridge = new K8sBridge({
      opsDaemon,
      cowork: coworkManager,
      getMainWindow: () => mainWindow,
    });
    k8sBridge.start();

    sshBridge = new SshBridge({
      opsDaemon,
      cowork: coworkManager,
      getMainWindow: () => mainWindow,
    });
    sshBridge.start();

    localPtyManager = new LocalPtyManager({
      worker: ptyWorker,
      getMainWindow: () => mainWindow,
    });

    registerSafeNavisFileProtocol(coworkManager);

    const material = getWindowMaterial();
    registerAllEipcHandlers({
      getMainWindow: () => mainWindow,
      cowork: coworkManager,
      opsDaemon,
      k8sBridge,
      sshBridge,
      localPtyManager,
      vmClient,
      skillLoader,
      settingsStore,
      storageManager,
      desktopIntegration,
      getDevLogPath: () => devLogger.logPath,
      windowMaterial: material,
    });

    const { win } = createMainWindow();
    mainWindow = win;
    desktopIntegration.attachWindowCloseHandler(
      win,
      () => settingsStore?.get() ?? initialSettings,
    );
    win.once("ready-to-show", () => {
      if (settingsStore && desktopIntegration) {
        desktopIntegration.applySettings(
          settingsStore.get(),
          coworkManager?.hasActiveSessions() ?? false,
        );
      }
    });
    win.webContents.on("console-message", (event) => {
      if (event.level === "warning" || event.level === "error") {
        devLogger.log(
          "renderer",
          `level=${event.level} ${event.sourceId}:${event.lineNumber} ${event.message}`,
        );
      }
    });
    win.webContents.on("render-process-gone", (_ev, details) => {
      devLogger.log(
        "renderer",
        `render-process-gone reason=${details.reason} exitCode=${details.exitCode}`,
      );
    });

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        const nextWin = createMainWindow().win;
        mainWindow = nextWin;
        if (settingsStore && desktopIntegration) {
          desktopIntegration.attachWindowCloseHandler(
            nextWin,
            () => settingsStore?.get() ?? initialSettings,
          );
        }
      } else {
        desktopIntegration?.showMainWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    const keepInTray = settingsStore?.get().keepInTray ?? false;
    if (keepInTray) {
      return;
    }
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", () => {
    desktopIntegration?.markQuitting();
    desktopIntegration?.dispose();
    k8sBridge?.dispose();
    sshBridge?.dispose();
    localPtyManager?.dispose();
    coworkManager?.dispose();
    opsDaemon?.stop();
    vmClient?.dispose();
    for (const w of spawnedWorkers) {
      try {
        w.kill();
      } catch {
        // ignore
      }
    }
  });
}
