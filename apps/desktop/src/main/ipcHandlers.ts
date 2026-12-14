import { spawn } from "node:child_process";
import os from "node:os";
import {
  app,
  dialog,
  ipcMain,
  shell,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from "electron";
import {
  AddFolderMountRequestSchema,
  AddMcpServerRequestSchema,
  AgentModelConfigSchema,
  AnswerDialogRequestSchema,
  ApprovalDecideRequestSchema,
  CreateScheduleRequestSchema,
  CreateSessionRequestSchema,
  DeleteModelProfileRequestSchema,
  EIPC_CHANNELS,
  ExportOutputRequestSchema,
  FetchProfileModelsRequestSchema,
  OpenPathRequestSchema,
  ReadOutputPreviewRequestSchema,
  ReloadMcpServerRequestSchema,
  RemoveMcpServerRequestSchema,
  SaveModelProfileRequestSchema,
  ScheduleIdRequestSchema,
  SelectFilesRequestSchema,
  SelectFolderRequestSchema,
  SendMessageRequestSchema,
  SessionIdRequestSchema,
  SetExecutionModeRequestSchema,
  SetPermissionModeRequestSchema,
  SetSessionModelRequestSchema,
  SetThinkingConfigRequestSchema,
  TestModelProfileRequestSchema,
  ToggleMcpServerRequestSchema,
  ToggleScheduleRequestSchema,
  ToggleSkillRequestSchema,
  TranscriptSearchRequestSchema,
  TriggerOfficialLoginRequestSchema,
  UpdateFolderMountModeRequestSchema,
  UploadFilesRequestSchema,
  type PlatformInfo,
} from "@navis/ipc-contract";
import { detectCliAuthStatus } from "./authEnvBuilder.js";
import type { CoworkManager } from "./coworkManager.js";
import { getNativeBridge } from "./nativeBridge.js";
import type { OpsDaemonClient } from "./opsDaemonClient.js";
import type { SkillLoader } from "./skillLoader.js";
import type { VmClient } from "./vmClient.js";

export interface IpcHandlerDeps {
  getMainWindow: () => BrowserWindow | null;
  cowork: CoworkManager;
  opsDaemon: OpsDaemonClient;
  vmClient: VmClient;
  skillLoader: SkillLoader;
  windowMaterial: "mica" | "vibrancy" | "none";
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const frameUrl = event.senderFrame?.url || "";
  if (!frameUrl) {
    throw new Error("Blocked IPC call with empty sender frame URL");
  }
  const parsed = new URL(frameUrl);
  const allowed =
    parsed.protocol === "file:" ||
    ((parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost"));
  if (!allowed) {
    throw new Error(`Blocked IPC call from untrusted origin: ${parsed.origin}`);
  }
}

function registerHandler<TResult>(
  channel: string,
  fn: (event: IpcMainInvokeEvent, rawPayload: unknown) => Promise<TResult> | TResult,
): void {
  ipcMain.removeHandler(channel);
  ipcMain.handle(channel, async (event, rawPayload) => {
    assertTrustedSender(event);
    return await fn(event, rawPayload);
  });
}

export function registerAllEipcHandlers(deps: IpcHandlerDeps): void {
  const { getMainWindow, cowork, opsDaemon, vmClient, skillLoader } = deps;

  /* ------------------------------------------------------------------------ */
  /*  navis.window                                                            */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.window.minimize, () => {
    getMainWindow()?.minimize();
  });

  registerHandler(EIPC_CHANNELS.window.maximize, () => {
    const win = getMainWindow();
    if (!win) return false;
    if (win.isMaximized()) {
      win.unmaximize();
      return false;
    }
    win.maximize();
    return true;
  });

  registerHandler(EIPC_CHANNELS.window.close, () => {
    getMainWindow()?.close();
  });

  registerHandler(EIPC_CHANNELS.window.isMaximized, () => {
    return getMainWindow()?.isMaximized() ?? false;
  });

  registerHandler(EIPC_CHANNELS.window.getPlatformInfo, (): PlatformInfo => {
    const nativeInfo = getNativeBridge().nativeInfo();
    const platform =
      process.platform === "win32" || process.platform === "darwin"
        ? process.platform
        : "linux";
    return {
      platform,
      arch: process.arch,
      osRelease: os.release(),
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron || "unknown",
      nodeVersion: process.versions.node,
      nativeAddonLoaded: nativeInfo.nativeLoaded,
      material: deps.windowMaterial,
    };
  });

  registerHandler(EIPC_CHANNELS.window.openPath, async (_evt, raw) => {
    const req = OpenPathRequestSchema.parse(raw);
    if (req.revealInFolder) {
      shell.showItemInFolder(req.path);
      return { ok: true };
    }
    const err = await shell.openPath(req.path);
    return err ? { ok: false, error: err } : { ok: true };
  });

  registerHandler(EIPC_CHANNELS.window.selectFolder, async (_evt, raw) => {
    const req = SelectFolderRequestSchema.optional().parse(raw);
    const win = getMainWindow();
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: req?.title ?? "选择工作区文件夹",
          defaultPath: req?.defaultPath,
          properties: ["openDirectory"],
        })
      : await dialog.showOpenDialog({
          title: req?.title ?? "选择工作区文件夹",
          defaultPath: req?.defaultPath,
          properties: ["openDirectory"],
        });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });

  registerHandler(EIPC_CHANNELS.window.selectFiles, async (_evt, raw) => {
    const req = SelectFilesRequestSchema.optional().parse(raw);
    const win = getMainWindow();
    const properties: Array<"openFile" | "multiSelections"> =
      req?.multiple === false ? ["openFile"] : ["openFile", "multiSelections"];
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: req?.title ?? "选择要上传到会话的文件",
          filters: req?.filters,
          properties,
        })
      : await dialog.showOpenDialog({
          title: req?.title ?? "选择要上传到会话的文件",
          filters: req?.filters,
          properties,
        });
    if (result.canceled) return [];
    return result.filePaths;
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.cowork                                                            */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.cowork.listSessions, () =>
    cowork.listSessions(),
  );

  registerHandler(EIPC_CHANNELS.cowork.createSession, (_evt, raw) => {
    const req = CreateSessionRequestSchema.optional().parse(raw);
    return cowork.createSession(req ?? {});
  });

  registerHandler(EIPC_CHANNELS.cowork.getSession, (_evt, raw) => {
    const req = SessionIdRequestSchema.parse(raw);
    return cowork.getSession(req.sessionId);
  });

  registerHandler(EIPC_CHANNELS.cowork.deleteSession, (_evt, raw) => {
    const req = SessionIdRequestSchema.parse(raw);
    return cowork.deleteSession(req.sessionId);
  });

  registerHandler(EIPC_CHANNELS.cowork.sendMessage, (_evt, raw) => {
    const req = SendMessageRequestSchema.parse(raw);
    return cowork.sendMessage(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.interruptSession, (_evt, raw) => {
    const req = SessionIdRequestSchema.parse(raw);
    return cowork.interruptSession(req.sessionId);
  });

  registerHandler(EIPC_CHANNELS.cowork.setModel, (_evt, raw) => {
    const req = SetSessionModelRequestSchema.parse(raw);
    return cowork.setModel(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.setPermissionMode, (_evt, raw) => {
    const req = SetPermissionModeRequestSchema.parse(raw);
    return cowork.setPermissionMode(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.setThinkingConfig, (_evt, raw) => {
    const req = SetThinkingConfigRequestSchema.parse(raw);
    return cowork.setThinkingConfig(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.addFolderMount, (_evt, raw) => {
    const req = AddFolderMountRequestSchema.parse(raw);
    return cowork.addFolderMount(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.updateFolderMountMode, (_evt, raw) => {
    const req = UpdateFolderMountModeRequestSchema.parse(raw);
    return cowork.updateFolderMountMode(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.uploadFiles, (_evt, raw) => {
    const req = UploadFilesRequestSchema.parse(raw);
    return cowork.uploadFiles(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.listOutputs, (_evt, raw) => {
    const req = SessionIdRequestSchema.parse(raw);
    return cowork.listOutputs(req.sessionId);
  });

  registerHandler(EIPC_CHANNELS.cowork.readOutputPreview, (_evt, raw) => {
    const req = ReadOutputPreviewRequestSchema.parse(raw);
    return cowork.readOutputPreview(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.exportOutput, async (_evt, raw) => {
    const req = ExportOutputRequestSchema.parse(raw);
    let destDir = req.destinationDir;
    if (!destDir) {
      const win = getMainWindow();
      const picked = win
        ? await dialog.showOpenDialog(win, {
            title: "选择导出目录",
            properties: ["openDirectory"],
          })
        : await dialog.showOpenDialog({
            title: "选择导出目录",
            properties: ["openDirectory"],
          });
      if (picked.canceled || picked.filePaths.length === 0) {
        return { ok: false, cancelled: true };
      }
      destDir = picked.filePaths[0];
    }
    return cowork.exportOutput(req, destDir);
  });

  registerHandler(EIPC_CHANNELS.cowork.searchTranscripts, (_evt, raw) => {
    const req = TranscriptSearchRequestSchema.parse(raw);
    return cowork.searchTranscripts(req);
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.approval                                                          */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.approval.listPending, () =>
    cowork.listPendingApprovals(),
  );

  registerHandler(EIPC_CHANNELS.approval.decide, (_evt, raw) => {
    const req = ApprovalDecideRequestSchema.parse(raw);
    return cowork.decideApproval(req);
  });

  registerHandler(EIPC_CHANNELS.approval.answerDialog, (_evt, raw) => {
    const req = AnswerDialogRequestSchema.parse(raw);
    return cowork.answerDialog(req);
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.models                                                            */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.models.listProfiles, () =>
    opsDaemon.listProfiles(),
  );

  registerHandler(EIPC_CHANNELS.models.saveProfile, (_evt, raw) => {
    const req = SaveModelProfileRequestSchema.parse(raw);
    return opsDaemon.saveProfile(req);
  });

  registerHandler(EIPC_CHANNELS.models.deleteProfile, (_evt, raw) => {
    const req = DeleteModelProfileRequestSchema.parse(raw);
    return opsDaemon.deleteProfile(req.id);
  });

  registerHandler(EIPC_CHANNELS.models.testProfile, (_evt, raw) => {
    const req = TestModelProfileRequestSchema.parse(raw);
    return opsDaemon.testProfile(req.id);
  });

  registerHandler(EIPC_CHANNELS.models.fetchModels, (_evt, raw) => {
    const req = FetchProfileModelsRequestSchema.parse(raw);
    return opsDaemon.fetchProfileModels(req);
  });

  registerHandler(EIPC_CHANNELS.models.getAgentConfig, () =>
    opsDaemon.getAgentModelConfig(),
  );

  registerHandler(EIPC_CHANNELS.models.saveAgentConfig, (_evt, raw) => {
    const cfg = AgentModelConfigSchema.parse(raw);
    return opsDaemon.saveAgentModelConfig(cfg);
  });

  registerHandler(EIPC_CHANNELS.models.getAuthStatus, () =>
    detectCliAuthStatus({
      opsDaemonConnected: opsDaemon.isConnected,
      opsDaemonAddr: opsDaemon.daemonAddr,
    }),
  );

  registerHandler(EIPC_CHANNELS.models.triggerOfficialLogin, (_evt, raw) => {
    const req = TriggerOfficialLoginRequestSchema.parse(raw);
    const command = req.provider === "claude" ? "claude" : "codex login";

    // Launch user's own terminal cleanly so official CLI handles OAuth natively
    // without Navis ever seeing or scraping OAuth tokens.
    let started = false;
    try {
      if (process.platform === "win32") {
        const psCmd =
          req.provider === "claude"
            ? "Write-Host '请在 Claude Code 中输入 /login 完成官方订阅登录：'; claude"
            : "codex login";
        const child = spawn(
          "cmd.exe",
          ["/c", "start", "powershell.exe", "-NoExit", "-Command", psCmd],
          { detached: true, stdio: "ignore" },
        );
        child.unref();
        started = true;
      } else if (process.platform === "darwin") {
        const script = `tell application "Terminal" to do script "${command}"`;
        const child = spawn("osascript", ["-e", script], {
          detached: true,
          stdio: "ignore",
        });
        child.unref();
        started = true;
      }
    } catch {
      started = false;
    }

    return {
      started,
      command: req.provider === "claude" ? "claude /login" : "codex login",
      instructions:
        req.provider === "claude"
          ? "请在弹出的官方 Claude Code 终端中输入 /login 完成登录，随后回到 Navis 点击「刷新状态」。"
          : "请在弹出的官方 Codex CLI 终端中完成 ChatGPT OAuth 登录，随后回到 Navis 点击「刷新状态」。",
    };
  });

  registerHandler(EIPC_CHANNELS.models.getUsageSummary, () =>
    opsDaemon.getUsageSummary(),
  );

  /* ------------------------------------------------------------------------ */
  /*  navis.vm                                                                */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.vm.getStatus, () => vmClient.getStatus());
  registerHandler(EIPC_CHANNELS.vm.startVM, () => vmClient.startVM());
  registerHandler(EIPC_CHANNELS.vm.stopVM, () => vmClient.stopVM());
  registerHandler(EIPC_CHANNELS.vm.getExecutionMode, () =>
    vmClient.getExecutionMode(),
  );
  registerHandler(EIPC_CHANNELS.vm.setExecutionMode, (_evt, raw) => {
    const req = SetExecutionModeRequestSchema.parse(raw);
    return vmClient.setExecutionMode(req);
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.skills                                                            */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.skills.listSkills, () =>
    skillLoader.listSkills(),
  );

  registerHandler(EIPC_CHANNELS.skills.toggleSkill, (_evt, raw) => {
    const req = ToggleSkillRequestSchema.parse(raw);
    return skillLoader.toggleSkill(req.skillId, req.enabled);
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.mcp                                                               */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.mcp.listServers, () => cowork.listMcpServers());

  registerHandler(EIPC_CHANNELS.mcp.addServer, (_evt, raw) => {
    const req = AddMcpServerRequestSchema.parse(raw);
    return cowork.addMcpServer(req);
  });

  registerHandler(EIPC_CHANNELS.mcp.removeServer, (_evt, raw) => {
    const req = RemoveMcpServerRequestSchema.parse(raw);
    return cowork.removeMcpServer(req.serverId);
  });

  registerHandler(EIPC_CHANNELS.mcp.toggleServer, (_evt, raw) => {
    const req = ToggleMcpServerRequestSchema.parse(raw);
    return cowork.toggleMcpServer(req.serverId, req.enabled);
  });

  registerHandler(EIPC_CHANNELS.mcp.reloadServer, (_evt, raw) => {
    const req = ReloadMcpServerRequestSchema.parse(raw);
    return cowork.reloadMcpServer(req.serverId);
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.schedules                                                         */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.schedules.listSchedules, () =>
    cowork.listSchedules(),
  );

  registerHandler(EIPC_CHANNELS.schedules.createSchedule, (_evt, raw) => {
    const req = CreateScheduleRequestSchema.parse(raw);
    return cowork.createSchedule(req);
  });

  registerHandler(EIPC_CHANNELS.schedules.toggleSchedule, (_evt, raw) => {
    const req = ToggleScheduleRequestSchema.parse(raw);
    return cowork.toggleSchedule(req.scheduleId, req.enabled);
  });

  registerHandler(EIPC_CHANNELS.schedules.deleteSchedule, (_evt, raw) => {
    const req = ScheduleIdRequestSchema.parse(raw);
    return cowork.deleteSchedule(req.scheduleId);
  });

  registerHandler(EIPC_CHANNELS.schedules.runNow, (_evt, raw) => {
    const req = ScheduleIdRequestSchema.parse(raw);
    return cowork.runScheduleNow(req.scheduleId);
  });
}
