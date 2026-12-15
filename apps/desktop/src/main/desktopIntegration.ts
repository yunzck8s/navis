import fs from "node:fs";
import path from "node:path";
import {
  app,
  type BrowserWindow,
  globalShortcut,
  Menu,
  Notification,
  nativeImage,
  powerSaveBlocker,
  Tray,
} from "electron";
import type { AppSettings } from "@navis/ipc-contract";

export interface DesktopIntegrationDeps {
  mainDir: string;
  getMainWindow: () => BrowserWindow | null;
  onNewSession?: () => void;
  onBeforeQuitRequested?: () => void;
}

export class DesktopIntegrationManager {
  private readonly deps: DesktopIntegrationDeps;
  private tray: Tray | null = null;
  private registeredQuickShortcut: string | null = null;
  private powerSaveBlockerId: number | null = null;
  private isQuitting = false;
  private hookedWindowIds = new WeakSet<BrowserWindow>();

  constructor(deps: DesktopIntegrationDeps) {
    this.deps = deps;
  }

  markQuitting(): void {
    this.isQuitting = true;
  }

  attachWindowCloseHandler(
    win: BrowserWindow,
    getSettings: () => AppSettings,
  ): void {
    if (this.hookedWindowIds.has(win)) return;
    this.hookedWindowIds.add(win);
    win.on("close", (evt) => {
      if (this.isQuitting) return;
      const settings = getSettings();
      if (settings.keepInTray && this.tray) {
        evt.preventDefault();
        win.hide();
      }
    });
  }

  applySettings(settings: AppSettings, hasActiveWork = false): void {
    this.applyLaunchAtLogin(settings.launchAtLogin);
    this.applyTray(settings.keepInTray);
    this.applyQuickEntryShortcut(settings.quickEntryShortcut);
    this.applyKeepAwake(settings.keepAwakeWhileRunning, hasActiveWork);
    this.applyZoom(settings.zoomFactor);
  }

  applyZoom(zoomFactor: number): void {
    const win = this.deps.getMainWindow();
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.setZoomFactor(zoomFactor);
      } catch {
        // ignore in non-ready state
      }
    }
  }

  updateKeepAwake(settings: AppSettings, hasActiveWork: boolean): void {
    this.applyKeepAwake(settings.keepAwakeWhileRunning, hasActiveWork);
  }

  notifyUser(
    settings: AppSettings,
    opts: {
      kind: "turn_complete" | "approval_needed" | "schedule_run" | "test";
      title: string;
      body: string;
    },
  ): boolean {
    if (opts.kind !== "test") {
      if (!settings.notificationsEnabled) return false;
      if (opts.kind === "turn_complete" && !settings.notifyOnTurnComplete) {
        return false;
      }
      if (opts.kind === "approval_needed" && !settings.notifyOnApprovalNeeded) {
        return false;
      }
      if (opts.kind === "schedule_run" && !settings.notifyOnScheduleRun) {
        return false;
      }
    }

    const win = this.deps.getMainWindow();
    if (opts.kind !== "test" && win && !win.isDestroyed() && win.isFocused()) {
      return false;
    }

    try {
      if (!Notification.isSupported()) {
        return false;
      }
      const notification = new Notification({
        title: opts.title,
        body: opts.body,
        silent: settings.notificationSound === "none",
      });
      notification.on("click", () => {
        this.showMainWindow();
      });
      notification.show();

      if (
        settings.flashTaskbarOnNotify &&
        win &&
        !win.isDestroyed() &&
        !win.isFocused()
      ) {
        win.flashFrame(true);
      }
      return true;
    } catch {
      return false;
    }
  }

  showMainWindow(): void {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  }

  dispose(): void {
    if (this.registeredQuickShortcut) {
      try {
        globalShortcut.unregister(this.registeredQuickShortcut);
      } catch {
        // ignore
      }
      this.registeredQuickShortcut = null;
    }
    if (this.powerSaveBlockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted(this.powerSaveBlockerId)) {
          powerSaveBlocker.stop(this.powerSaveBlockerId);
        }
      } catch {
        // ignore
      }
      this.powerSaveBlockerId = null;
    }
    if (this.tray) {
      try {
        this.tray.destroy();
      } catch {
        // ignore
      }
      this.tray = null;
    }
  }

  private applyLaunchAtLogin(enabled: boolean): void {
    try {
      const cur = app.getLoginItemSettings();
      if (cur.openAtLogin !== enabled) {
        app.setLoginItemSettings({ openAtLogin: enabled });
      }
    } catch {
      // ignore on unsupported Linux/sandbox environments
    }
  }

  private applyTray(enabled: boolean): void {
    if (!enabled) {
      if (this.tray) {
        try {
          this.tray.destroy();
        } catch {
          // ignore
        }
        this.tray = null;
      }
      return;
    }
    if (this.tray) return;

    try {
      const icon = this.loadAppIcon();
      const tray = new Tray(icon);
      tray.setToolTip("Navis Cowork");
      const menu = Menu.buildFromTemplate([
        {
          label: "打开 Navis",
          click: () => this.showMainWindow(),
        },
        {
          label: "新建任务",
          click: () => {
            this.showMainWindow();
            this.deps.onNewSession?.();
          },
        },
        { type: "separator" },
        {
          label: "退出 Navis",
          click: () => {
            this.isQuitting = true;
            this.deps.onBeforeQuitRequested?.();
            app.quit();
          },
        },
      ]);
      tray.setContextMenu(menu);
      tray.on("click", () => {
        const win = this.deps.getMainWindow();
        if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) {
          win.hide();
        } else {
          this.showMainWindow();
        }
      });
      this.tray = tray;
    } catch {
      this.tray = null;
    }
  }

  private applyQuickEntryShortcut(accelerator: string): void {
    const trimmed = accelerator.trim();
    if (this.registeredQuickShortcut === trimmed) return;

    if (this.registeredQuickShortcut) {
      try {
        globalShortcut.unregister(this.registeredQuickShortcut);
      } catch {
        // ignore
      }
      this.registeredQuickShortcut = null;
    }

    if (!trimmed) return;
    try {
      const ok = globalShortcut.register(trimmed, () => {
        const win = this.deps.getMainWindow();
        if (win && !win.isDestroyed() && win.isVisible() && win.isFocused()) {
          win.hide();
        } else {
          this.showMainWindow();
        }
      });
      if (ok) {
        this.registeredQuickShortcut = trimmed;
      }
    } catch {
      // ignore invalid accelerator
    }
  }

  private applyKeepAwake(enabled: boolean, hasActiveWork: boolean): void {
    const shouldBlock = enabled && hasActiveWork;
    if (shouldBlock) {
      if (this.powerSaveBlockerId === null) {
        try {
          this.powerSaveBlockerId = powerSaveBlocker.start(
            "prevent-app-suspension",
          );
        } catch {
          this.powerSaveBlockerId = null;
        }
      }
    } else if (this.powerSaveBlockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted(this.powerSaveBlockerId)) {
          powerSaveBlocker.stop(this.powerSaveBlockerId);
        }
      } catch {
        // ignore
      }
      this.powerSaveBlockerId = null;
    }
  }

  private loadAppIcon(): Electron.NativeImage {
    const candidates = [
      path.join(this.deps.mainDir, "../../build/icon.ico"),
      path.join(this.deps.mainDir, "../../build/appicon.png"),
      path.join(process.resourcesPath || "", "icon.ico"),
      path.join(process.resourcesPath || "", "appicon.png"),
    ];
    for (const candidate of candidates) {
      try {
        if (candidate && fs.existsSync(candidate)) {
          const img = nativeImage.createFromPath(candidate);
          if (!img.isEmpty()) {
            return img;
          }
        }
      } catch {
        // try next
      }
    }
    return nativeImage.createEmpty();
  }
}
