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
import { EIPC_CHANNELS, type CoworkEvent } from "@navis/ipc-contract";
import { CoworkManager, type WorkerPortLike } from "./coworkManager.js";
import { createDevLogger } from "./devLogger.js";
import { registerAllEipcHandlers } from "./ipcHandlers.js";
import { OpsDaemonClient } from "./opsDaemonClient.js";
import { SkillLoader } from "./skillLoader.js";
import { VmClient } from "./vmClient.js";
import type {
  CliWorkerInboundMessage,
  CliWorkerOutboundMessage,
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
  SearchWorkerInboundMessage,
  SearchWorkerOutboundMessage,
  StallWorkerInboundMessage,
  StallWorkerOutboundMessage,
} from "../workers/workerMessages.js";

const mainDir = path.dirname(fileURLToPath(import.meta.url));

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
let vmClient: VmClient | null = null;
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

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const dataDir = path.join(app.getPath("userData"), "navis-data");
    fs.mkdirSync(dataDir, { recursive: true });

    const devLogger = createDevLogger(dataDir, {
      startDir: mainDir,
      isPackaged: app.isPackaged,
    });
    devLogger.log("main", `app ready (isPackaged=${String(app.isPackaged)})`);

    process.on("uncaughtException", (err) => {
      devLogger.log("main:uncaughtException", err.stack || err.message);
    });
    process.on("unhandledRejection", (reason) => {
      const msg =
        reason instanceof Error ? reason.stack || reason.message : String(reason);
      devLogger.log("main:unhandledRejection", msg);
    });

    const skillLoader = new SkillLoader({
      toggleStatePath: path.join(dataDir, "skills-state.json"),
    });

    vmClient = new VmClient({
      stateFilePath: path.join(dataDir, "vm-state.json"),
      onEvent: (method, params) => {
        coworkManager?.handleVmEvent(method, params);
      },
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
    const cliWorker = wrapUtilityProcess<
      CliWorkerInboundMessage,
      CliWorkerOutboundMessage
    >("workers/cliSpawnHostWorker.js", "navis-cli-spawn-host");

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

    coworkManager = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      cliWorker,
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
      broadcastEvent,
    });

    registerSafeNavisFileProtocol(coworkManager);

    const material = getWindowMaterial();
    registerAllEipcHandlers({
      getMainWindow: () => mainWindow,
      cowork: coworkManager,
      opsDaemon,
      vmClient,
      skillLoader,
      windowMaterial: material,
    });

    const { win } = createMainWindow();
    mainWindow = win;
    win.webContents.on(
      "console-message",
      (_ev, level, message, line, sourceId) => {
        if (level >= 2) {
          devLogger.log(
            "renderer",
            `level=${level} ${sourceId}:${line} ${message}`,
          );
        }
      },
    );
    win.webContents.on("render-process-gone", (_ev, details) => {
      devLogger.log(
        "renderer",
        `render-process-gone reason=${details.reason} exitCode=${details.exitCode}`,
      );
    });

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow().win;
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", () => {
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
