import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  net,
  protocol,
  session,
  shell,
  utilityProcess,
  type UtilityProcess,
} from "electron";
import {
  EIPC_CHANNELS,
  type CoworkEvent,
  type MemoryChangedEvent,
  type StorageMigrationProgress,
} from "@navis/ipc-contract";
import { AppUpdater } from "./appUpdater.js";
import { CoworkManager, type WorkerPortLike } from "./coworkManager.js";
import { DesktopIntegrationManager } from "./desktopIntegration.js";
import { createDevLogger } from "./devLogger.js";
import { registerAllEipcHandlers } from "./ipcHandlers.js";
import { K8sBridge } from "./k8sBridge.js";
import { LocalPtyManager } from "./localPtyManager.js";
import { MarkdownMemoryStore } from "./markdownMemory.js";
import { getNativeBridge } from "./nativeBridge.js";
import { OpsDaemonClient } from "./opsDaemonClient.js";
import {
  PHASE0_SMOKE_SWITCH,
  preparePhase0SmokeSession,
  runPhase0PackagedSmoke,
} from "./phase0Smoke.js";
import { SettingsStore } from "./settingsStore.js";
import { SkillLoader } from "./skillLoader.js";
import { SshBridge } from "./sshBridge.js";
import {
  configureUserData,
  resolveInitialStoragePaths,
  StorageManager,
} from "./storageManager.js";
import { getDefaultVmBundleDir, VmClient } from "./vmClient.js";
import { buildMinimalAgentWorkerEnv } from "../shared/workerEnv.js";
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
  options?: { env?: Record<string, string> },
): WorkerPortLike<TIn, TOut> | undefined {
  const fullPath = path.join(mainDir, workerRelPath);
  if (!fs.existsSync(fullPath)) {
    console.warn(`[navis:main] Worker script not found: ${fullPath}`);
    return undefined;
  }
  const env =
    options?.env ??
    (serviceName === "navis-agent-runtime"
      ? buildMinimalAgentWorkerEnv(process.env)
      : undefined);
  const proc = utilityProcess.fork(fullPath, [], {
    serviceName,
    ...(env ? { env } : {}),
  });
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

      if (sessionId && segments.length === 2 && segments[0] === "uploads") {
        const image = cowork.readUploadedImage(sessionId, segments[1]);
        return new Response(new Uint8Array(image.data), {
          headers: {
            "Content-Type": image.mimeType,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
          },
        });
      }

      if (!sessionId || segments.length < 2 || segments[0] !== "outputs") {
        return new Response("Forbidden path", {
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
    backgroundColor: isWin || isMac ? "#00000000" : "#161513",
    ...(isWin ? { backgroundMaterial: "mica" as const } : {}),
    ...(isMac
      ? {
          vibrancy: "sidebar" as const,
          trafficLightPosition: { x: 14, y: 12 },
        }
      : {}),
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

configureUserData(app);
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
    const defaultVmBundleDir = getDefaultVmBundleDir(app.isPackaged);
    const initialPaths = resolveInitialStoragePaths(
      userDataDir,
      defaultVmBundleDir,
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

    const isPhase0Smoke = app.commandLine.hasSwitch(PHASE0_SMOKE_SWITCH);
    const smokeUncaughtExceptions: string[] = [];
    const smokeUnhandledRejections: string[] = [];
    const smokeRenderProcessGone: string[] = [];
    const smokeRendererConsoleErrors: string[] = [];

    process.on("uncaughtException", (err) => {
      const msg = err.stack || err.message;
      devLogger.log("main:uncaughtException", msg);
      if (isPhase0Smoke) {
        smokeUncaughtExceptions.push(msg);
      }
    });
    process.on("unhandledRejection", (reason) => {
      const msg =
        reason instanceof Error ? reason.stack || reason.message : String(reason);
      devLogger.log("main:unhandledRejection", msg);
      if (isPhase0Smoke) {
        smokeUnhandledRejections.push(msg);
      }
    });

    settingsStore = new SettingsStore(dataDir);
    const initialSettings = settingsStore.get();

    const skillLoader = new SkillLoader({
      toggleStatePath: path.join(dataDir, "skills-state.json"),
    });

    const memoryStore = new MarkdownMemoryStore(dataDir, {
      onChanged: (event: MemoryChangedEvent) => {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed()) {
            win.webContents.send(EIPC_CHANNELS.memory.onChanged, event);
          }
        }
      },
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
    >("workers/agentRuntimeWorker.js", "navis-agent-runtime", {
      env: buildMinimalAgentWorkerEnv(process.env),
    });
    // The synthetic Pi probe uses a separate entry point. Also require the
    // production utility process to finish loading its own dependency graph.
    const agentReady = isPhase0Smoke && agentWorker
      ? new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => resolve(false), 15_000);
          timer.unref();
          agentWorker.onMessage((msg) => {
            if (msg.type === "ready") {
              clearTimeout(timer);
              resolve(true);
            }
          });
          agentWorker.onExit?.(() => {
            clearTimeout(timer);
            resolve(false);
          });
        })
      : Promise.resolve(false);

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
      onAgentRunsChanged: (id) => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(EIPC_CHANNELS.cowork.onAgentRunsChanged,id);
      },
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      memoryStore,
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
      defaultVmBundleDir,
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
        memoryStore.rebindDataDir(next.dataDir);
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
    const updates = new AppUpdater({
      currentVersion: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged && !isPhase0Smoke,
      store: Boolean(process.windowsStore || process.mas),
      directory: path.join(userDataDir, "desktop-updates"),
      changed: (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(EIPC_CHANNELS.updates.onChanged, state);
        }
      },
      busy: () => Boolean(
        storageManager.isRelocating() ||
        coworkManager?.hasActiveSessions() ||
        coworkManager?.agentRuns.hasActive() ||
        coworkManager?.listBackgroundTasks().some((task) => task.status === "running"),
      ),
      confirm: async (version, needsDownload) => {
        if (!mainWindow || mainWindow.isDestroyed()) return false;
        const mac = process.platform === "darwin";
        const result = await dialog.showMessageBox(mainWindow, {
          type: "warning",
          buttons: ["稍后", mac ? "退出并打开磁盘映像" : "升级并重启"],
          defaultId: 0,
          cancelId: 0,
          message: `安装 Navis v${version}？`,
          detail: [
            "安装包来自 GitHub（yunzck8s/navis），未使用发行者证书签名。",
            "Navis 将退出，终端和远程连接会断开。请先保存工作。",
            mac ? "请将新版 Navis 拖入「应用程序」并替换旧版。"
              : (needsDownload ? "下载并校验通过后" : "校验通过后") + "将自动安装并重新启动 Navis。",
          ].join("\n\n"),
        });
        return result.response === 1;
      },
      open: async (file) => {
        if (process.platform !== "win32") return shell.openPath(file);
        const launch = getNativeBridge().launchWindowsUpdate;
        if (!launch) throw new Error("Windows update launcher unavailable");
        launch(file);
        return "";
      },
      quit: () => app.quit(),
    });
    updates.start();
    app.once("will-quit", () => updates.dispose());
    registerAllEipcHandlers({
      updates,
      getMainWindow: () => mainWindow,
      cowork: coworkManager,
      opsDaemon,
      k8sBridge,
      sshBridge,
      localPtyManager,
      vmClient,
      skillLoader,
      memoryStore,
      settingsStore,
      storageManager,
      desktopIntegration,
      getDevLogPath: () => devLogger.logPath,
      windowMaterial: material,
    });

    const smokeNetworkTracker = isPhase0Smoke
      ? preparePhase0SmokeSession(session.defaultSession)
      : null;

    const { win } = createMainWindow();
    mainWindow = win;
    desktopIntegration.attachWindowCloseHandler(
      win,
      () => settingsStore?.get() ?? initialSettings,
    );
    desktopIntegration.attachWindowMaterialSync(
      win,
      () => settingsStore?.get() ?? initialSettings,
      material,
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
        const line = `level=${event.level} ${event.sourceId}:${event.lineNumber} ${event.message}`;
        devLogger.log("renderer", line);
        if (isPhase0Smoke && event.level === "error") {
          smokeRendererConsoleErrors.push(line);
        }
      }
    });
    win.webContents.on("render-process-gone", (_ev, details) => {
      const line = `render-process-gone reason=${details.reason} exitCode=${details.exitCode}`;
      devLogger.log("renderer", line);
      if (isPhase0Smoke) {
        smokeRenderProcessGone.push(line);
      }
    });

    if (isPhase0Smoke && smokeNetworkTracker) {
      win.webContents.once("did-finish-load", () => {
        void runPhase0PackagedSmoke({
          agentReady,
          mainWindow: win,
          mainDir,
          opsDaemon,
          networkTracker: smokeNetworkTracker,
          uncaughtExceptions: smokeUncaughtExceptions,
          unhandledRejections: smokeUnhandledRejections,
          renderProcessGone: smokeRenderProcessGone,
          rendererConsoleErrors: smokeRendererConsoleErrors,
        })
          .then((report) => {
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
            app.exit(report.passed ? 0 : 1);
          })
          .catch((err) => {
            console.error("[navis:phase0-smoke] Fatal smoke error:", err);
            opsDaemon?.stop();
            app.exit(1);
          });
      });
    }

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        const nextWin = createMainWindow().win;
        mainWindow = nextWin;
        if (settingsStore && desktopIntegration) {
          desktopIntegration.attachWindowCloseHandler(
            nextWin,
            () => settingsStore?.get() ?? initialSettings,
          );
          desktopIntegration.attachWindowMaterialSync(
            nextWin,
            () => settingsStore?.get() ?? initialSettings,
            material,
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

  let draining = false;
  let drained = false;
  app.on("before-quit", (event) => {
    if (!drained && (draining || coworkManager?.agentRuns.hasActive() || coworkManager?.listBackgroundTasks().some((task) => task.status === "running"))) {
      event.preventDefault();
      if (!draining && coworkManager) {
        draining = true;
        void Promise.allSettled([coworkManager.drainBackgroundTasks(), coworkManager.agentRuns.shutdown()]).finally(() => {
          drained = true;
          app.quit();
        });
      }
      return;
    }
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
