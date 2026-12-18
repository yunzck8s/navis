import type { AppUpdateState } from "@navis/ipc-contract";
import path from "node:path";
import {
  clearOldInstallers,
  downloadInstaller,
  findInstaller,
  type Installer,
  UpdateError,
  verifyInstaller,
} from "./updateRelease.js";

interface UpdateOptions {
  currentVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  packaged: boolean;
  store: boolean;
  directory: string;
  changed: (state: AppUpdateState) => void;
  busy: () => boolean;
  confirm: (version: string) => Promise<boolean>;
  open: (file: string) => Promise<string>;
  quit: () => void;
}

export class AppUpdater {
  private state: AppUpdateState;
  private installer?: Installer;
  private timer?: NodeJS.Timeout;

  constructor(private readonly options: UpdateOptions) {
    const { currentVersion, packaged, store, arch } = options;
    const platform =
      options.platform === "win32" || options.platform === "darwin" ? options.platform : "other";
    const message = !packaged
      ? "仅正式安装版支持更新。"
      : store
        ? "请通过应用商店更新 Navis。"
        : platform === "other" || !["x64", "arm64"].includes(arch)
          ? "暂不支持当前系统或架构。"
          : undefined;
    this.state = { currentVersion, platform, status: message ? "disabled" : "idle", message };
  }

  start() {
    if (this.state.status !== "idle" || this.timer) return;
    this.timer = setTimeout(() => {
      if (this.state.status === "idle") void this.check();
      this.timer = setInterval(() => void this.check(), 6 * 60 * 60_000);
      this.timer.unref();
    }, 15_000);
    this.timer.unref();
  }

  dispose() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  getState() {
    return this.state;
  }

  private set(status: AppUpdateState["status"], message?: string, progress?: number) {
    const { currentVersion, platform } = this.state;
    this.state = {
      currentVersion,
      platform,
      status,
      message,
      version: this.installer?.version,
      progress,
    };
    this.options.changed(this.state);
    return this.state;
  }

  async check() {
    if (!["idle", "current", "available", "error"].includes(this.state.status)) return this.state;
    const previous = this.state.status;
    this.set("checking");
    const { directory, currentVersion, platform, arch } = this.options;
    try {
      this.installer = await findInstaller(currentVersion, platform, arch);
      await clearOldInstallers(directory, this.installer?.name);
      if (!this.installer) return this.set("current");
      const file = path.join(directory, this.installer.name);
      if (await verifyInstaller(file, this.installer)) return this.set("ready");
      await clearOldInstallers(directory);
      return this.set("available");
    } catch (error) {
      const message =
        error instanceof UpdateError ? error.message : "检查更新失败，请检查网络后重试。";
      return this.set(previous === "available" && this.installer ? "available" : "error", message);
    }
  }

  async download() {
    if (this.state.status !== "available" || !this.installer) return this.state;
    this.set("downloading", undefined, 0);
    try {
      await downloadInstaller(this.options.directory, this.installer, (pct) => {
        if (this.state.progress !== pct) this.set("downloading", undefined, pct);
      });
      return this.set("ready");
    } catch (error) {
      return this.set(
        "error",
        error instanceof UpdateError ? error.message : "下载失败，请检查网络和磁盘空间后重试。",
      );
    }
  }

  async install() {
    if (this.state.status !== "ready" || !this.installer) return this.state;
    const { busy, confirm, open, directory, quit } = this.options;
    const blocked = "有任务或数据迁移正在进行，请结束后再安装。";
    if (busy()) return this.set("ready", blocked);
    this.set("installing");
    try {
      if (!(await confirm(this.installer.version))) return this.set("ready");
      const file = path.join(directory, this.installer.name);
      if (!(await verifyInstaller(file, this.installer))) {
        return this.set("error", "安装包丢失或校验失败，请重新下载。");
      }
      if (busy()) return this.set("ready", blocked);
      if (await open(file)) return this.set("ready", "系统未能打开安装包，请重试。");
      quit();
      return this.state;
    } catch {
      return this.set("ready", "无法启动安装程序，请重试。");
    }
  }
}
