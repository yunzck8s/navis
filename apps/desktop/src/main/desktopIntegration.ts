import fs from "node:fs";
import path from "node:path";
import {
  app,
  type BrowserWindow,
  globalShortcut,
  Menu,
  Notification,
  nativeImage,
  nativeTheme,
  powerSaveBlocker,
  Tray,
} from "electron";
import type { AppSettings, ThemeMode } from "@navis/ipc-contract";

export type NativeWindowMaterialKind = "mica" | "vibrancy" | "none";

export const WINDOW_CANVAS_HEX = {
  light: "#FAF8F5",
  dark: "#161513",
} as const;

export interface NativeWindowMaterialResolution {
  isDark: boolean;
  opaque: boolean;
  backgroundColor: string;
  backgroundMaterial: "mica" | "none";
  vibrancy: "sidebar" | null;
}

export function resolveNativeWindowMaterial(input: {
  platform: NodeJS.Platform;
  material: NativeWindowMaterialKind;
  focused: boolean;
  theme: ThemeMode;
  systemPrefersDark: boolean;
  reduceTransparency: boolean;
}): NativeWindowMaterialResolution {
  const isDark =
    input.theme === "dark" ||
    (input.theme === "system" && input.systemPrefersDark);
  const solidHex = isDark ? WINDOW_CANVAS_HEX.dark : WINDOW_CANVAS_HEX.light;
  const opaque =
    !input.focused || input.reduceTransparency || input.material === "none";

  if (opaque) {
    return {
      isDark,
      opaque: true,
      backgroundColor: solidHex,
      backgroundMaterial: "none",
      vibrancy: null,
    };
  }

  if (input.platform === "win32" && input.material === "mica") {
    return {
      isDark,
      opaque: false,
      backgroundColor: "#00000000",
      backgroundMaterial: "mica",
      vibrancy: null,
    };
  }

  if (input.platform === "darwin" && input.material === "vibrancy") {
    return {
      isDark,
      opaque: false,
      backgroundColor: "#00000000",
      backgroundMaterial: "none",
      vibrancy: "sidebar",
    };
  }

  return {
    isDark,
    opaque: true,
    backgroundColor: solidHex,
    backgroundMaterial: "none",
    vibrancy: null,
  };
}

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
  private materialHookedWindowIds = new WeakSet<BrowserWindow>();
  private windowMaterial: NativeWindowMaterialKind = "none";
  private lastSettings: AppSettings | null = null;
  private getSettingsForWindow: (() => AppSettings) | null = null;
  private solidWindowModeOverride = false;
  private nativeThemeUpdatedListener: (() => void) | null = null;

  constructor(deps: DesktopIntegrationDeps) {
    this.deps = deps;
  }

  markQuitting(): void {
    this.isQuitting = true;
  }

  attachWindowMaterialSync(
    win: BrowserWindow,
    getSettings: () => AppSettings,
    material: NativeWindowMaterialKind,
  ): void {
    this.windowMaterial = material;
    this.getSettingsForWindow = getSettings;

    if (!this.nativeThemeUpdatedListener) {
      this.nativeThemeUpdatedListener = () => {
        const currentWin = this.deps.getMainWindow();
        const currentSettings =
          this.getSettingsForWindow?.() ?? this.lastSettings;
        if (currentWin && currentSettings) {
          this.syncWindowMaterial(currentWin, currentSettings);
        }
      };
      try {
        nativeTheme.on("updated", this.nativeThemeUpdatedListener);
      } catch {
        // ignore in test environments without nativeTheme event emitter
      }
    }

    if (this.materialHookedWindowIds.has(win)) {
      this.syncWindowMaterial(win, getSettings());
      return;
    }
    this.materialHookedWindowIds.add(win);

    const readRendererSolidPref = async (): Promise<void> => {
      if (win.isDestroyed()) return;
      try {
        const solid = await win.webContents.executeJavaScript(
          '(() => { try { return document.documentElement.dataset.reduceTransparency === "true" || localStorage.getItem("navis.reduceTransparency") === "true"; } catch { return false; } })()',
        );
        if (typeof solid === "boolean" && solid !== this.solidWindowModeOverride) {
          this.solidWindowModeOverride = solid;
          this.syncWindowMaterial(win, getSettings());
        }
      } catch {
        // ignore if renderer is not ready or navigated away
      }
    };

    win.on("focus", () => {
      this.syncWindowMaterial(win, getSettings(), true);
      void readRendererSolidPref();
    });
    win.on("blur", () => {
      this.syncWindowMaterial(win, getSettings(), false);
    });
    win.on("show", () => {
      this.syncWindowMaterial(win, getSettings());
    });
    win.webContents.on("did-finish-load", () => {
      this.syncWindowMaterial(win, getSettings());
      void readRendererSolidPref();
    });

    this.syncWindowMaterial(win, getSettings());
  }

  setSolidWindowMode(enabled: boolean): void {
    this.solidWindowModeOverride = enabled;
    const win = this.deps.getMainWindow();
    const settings = this.getSettingsForWindow?.() ?? this.lastSettings;
    if (win && settings) {
      this.syncWindowMaterial(win, settings);
    }
  }

  syncWindowMaterial(
    win: BrowserWindow | null = this.deps.getMainWindow(),
    settings: AppSettings | null = this.getSettingsForWindow?.() ??
      this.lastSettings,
    focusedOverride?: boolean,
  ): NativeWindowMaterialResolution | null {
    if (!win || win.isDestroyed()) return null;

    const theme: ThemeMode = settings?.theme ?? "dark";
    try {
      if (nativeTheme.themeSource !== theme) {
        nativeTheme.themeSource = theme;
      }
    } catch {
      // ignore if nativeTheme is read-only or unavailable
    }

    const osReduceTransparency = Boolean(
      (nativeTheme as { prefersReducedTransparency?: boolean })
        .prefersReducedTransparency,
    );
    const settingsReduceTransparency = Boolean(
      (settings as (AppSettings & { reduceTransparency?: boolean }) | null)
        ?.reduceTransparency,
    );
    const reduceTransparency =
      osReduceTransparency ||
      settingsReduceTransparency ||
      this.solidWindowModeOverride;

    const focused =
      focusedOverride !== undefined
        ? focusedOverride
        : typeof win.isFocused === "function"
          ? win.isFocused()
          : true;

    const resolved = resolveNativeWindowMaterial({
      platform: process.platform,
      material: this.windowMaterial,
      focused,
      theme,
      systemPrefersDark: Boolean(nativeTheme?.shouldUseDarkColors),
      reduceTransparency,
    });

    try {
      win.setBackgroundColor(resolved.backgroundColor);
    } catch {
      // ignore on unsupported environments
    }

    if (process.platform === "win32") {
      try {
        (
          win as BrowserWindow & {
            setBackgroundMaterial?: (
              material: "auto" | "none" | "mica" | "acrylic" | "tabbed",
            ) => void;
          }
        ).setBackgroundMaterial?.(resolved.backgroundMaterial);
      } catch {
        // Win10 / RDP does not support Mica; opaque fallback stays active
      }
    } else if (process.platform === "darwin") {
      try {
        win.setVibrancy(resolved.vibrancy);
      } catch {
        // ignore if vibrancy is unavailable
      }
    }

    return resolved;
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
    this.lastSettings = settings;
    this.applyLaunchAtLogin(settings.launchAtLogin);
    this.applyTray(settings.keepInTray);
    this.applyQuickEntryShortcut(settings.quickEntryShortcut);
    this.applyKeepAwake(settings.keepAwakeWhileRunning, hasActiveWork);
    this.applyZoom(settings.zoomFactor);
    this.syncWindowMaterial(this.deps.getMainWindow(), settings);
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
    if (this.nativeThemeUpdatedListener) {
      try {
        nativeTheme.off("updated", this.nativeThemeUpdatedListener);
      } catch {
        // ignore
      }
      this.nativeThemeUpdatedListener = null;
    }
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

  loadAppIcon(): Electron.NativeImage {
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
