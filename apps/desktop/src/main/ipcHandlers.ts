import { executeManaged } from "./managedRuntime.js";
import { extensions } from "./managedCommands.js";
import { readWorkspaceDiff } from "./workspaceDiff";
import {
  LibrarySkillChange,
  MemoryConsolidateRequestSchema,
  MemoryDeleteFileRequestSchema,
  MemoryListFilesRequestSchema,
  MemoryListScopesRequestSchema,
  MemoryOpenFolderRequestSchema,
  MemoryReadFileRequestSchema,
  MemoryResetRequestSchema,
  MemoryScopeIdSchema,
  MemoryWriteFileRequestSchema,
  SetSessionMemoryEnabledRequestSchema,
} from "@navis/ipc-contract";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AddFolderMountRequestSchema,
  AddMcpServerRequestSchema,
  AgentModelConfigSchema,
  AnswerDialogRequestSchema,
  AppSettingsPatchSchema,
  CompactSessionRequestSchema,
  CreateScheduleRequestSchema,
  CreateSessionRequestSchema,
  DecideApprovalRequestSchema,
  DeleteModelProfileRequestSchema,
  DispatchNextQueuedRequestSchema,
  EnqueueFollowUpRequestSchema,
  EditAndResendRequestSchema,
  EIPC_CHANNELS,
  ExportOutputRequestSchema,
  FetchProfileModelsRequestSchema,
  ForkSessionRequestSchema,
  K8sActionRequestSchema,
  K8sActiveContextSchema,
  K8sAddHelmRepoRequestSchema,
  K8sAddKubeconfigSourceRequestSchema,
  K8sApplyYamlRequestSchema,
  K8sCapabilitiesRequestSchema,
  K8sClusterIdRequestSchema,
  K8sClusterPrefsUpdateSchema,
  K8sDiagnosisRequestSchema,
  K8sGetResourceRequestSchema,
  K8sHelmInstallRequestSchema,
  K8sHelmReleaseRefRequestSchema,
  K8sHelmRevisionDetailRequestSchema,
  K8sHelmRollbackRequestSchema,
  K8sHelmUpgradeRequestSchema,
  K8sImportKubeconfigYamlRequestSchema,
  K8sIssueStreamLeaseRequestSchema,
  K8sListAuditLogsRequestSchema,
  K8sListHelmChartsRequestSchema,
  K8sListHelmReleasesRequestSchema,
  K8sListPortForwardsRequestSchema,
  K8sListResourcesRequestSchema,
  K8sMetricsQuerySchema,
  K8sMetricsSnapshotRequestSchema,
  K8sRemoveHelmRepoRequestSchema,
  K8sRemoveKubeconfigSourceRequestSchema,
  K8sRolloutHistoryRequestSchema,
  K8sSsaDiffRequestSchema,
  K8sStartPortForwardRequestSchema,
  K8sStopPortForwardRequestSchema,
  NavigateBranchRequestSchema,
  OpenConfigFileRequestSchema,
  OpenExternalUrlRequestSchema,
  OpenPathRequestSchema,
  type PlatformInfo,
  PromoteQueuedToSteerRequestSchema,
  PruneInactiveSessionsRequestSchema,
  ReadOutputPreviewRequestSchema,
  RegenerateTurnRequestSchema,
  ReloadMcpServerRequestSchema,
  RemoveMcpServerRequestSchema,
  RemoveQueuedRequestSchema,
  RemoveUploadedFileRequestSchema,
  ReorderQueueRequestSchema,
  ResumeQueueRequestSchema,
  SaveModelProfileRequestSchema,
  ScheduleIdRequestSchema,
  SelectFilesRequestSchema,
  SelectFolderRequestSchema,
  SendMessageRequestSchema,
  WorkspaceDiffRequestSchema,
  SessionIdRequestSchema,
  SetExecutionModeRequestSchema,
  SetPermissionModeRequestSchema,
  SetSessionModelRequestSchema,
  SetThinkingConfigRequestSchema,
  SteerMessageRequestSchema,
  ListBackgroundTasksRequestSchema,
  AgentRunCommandSchema,
  ManagedToolRequestSchema,
  StopSubagentRequestSchema,
  SshActiveContextSchema,
  SshBookmarkIdRequestSchema,
  SshBookmarkSaveInputSchema,
  SshCloseLocalShellRequestSchema,
  SshDiagnosisRequestSchema,
  SshDuplicateHostRequestSchema,
  SshExportHostsRequestSchema,
  SshGenerateKeyPairRequestSchema,
  SshGroupDeleteRequestSchema,
  SshGroupReorderRequestSchema,
  SshGroupSaveInputSchema,
  SshHostIdRequestSchema,
  SshHostSaveInputSchema,
  SshIdentityIdRequestSchema,
  SshIdentitySaveInputSchema,
  SshImportHostsRequestSchema,
  SshIssueStreamLeaseRequestSchema,
  SshListAuditLogsRequestSchema,
  SshListBookmarksRequestSchema,
  SshListCommandHistoryRequestSchema,
  SshListProcessesRequestSchema,
  SshListTunnelsRequestSchema,
  SshOpenLocalShellRequestSchema,
  SshPingHostsRequestSchema,
  SshQuickCommandIdRequestSchema,
  SshQuickCommandSaveInputSchema,
  SshRemoveKnownHostRequestSchema,
  SshSftpChmodChownRequestSchema,
  SshSftpControlTransferRequestSchema,
  SshSftpDeleteRequestSchema,
  SshSftpExtractRequestSchema,
  SshSftpListRequestSchema,
  SshSftpListTransfersRequestSchema,
  SshSftpMkdirRequestSchema,
  SshSftpReadFileRequestSchema,
  SshSftpRenameRequestSchema,
  SshSftpSetPrivilegeRequestSchema,
  SshSftpStartCrossTransferRequestSchema,
  SshSftpStartDownloadRequestSchema,
  SshSftpStartUploadRequestSchema,
  SshSftpStatRequestSchema,
  SshSftpWriteFileRequestSchema,
  SshSignalProcessRequestSchema,
  SshTestConnectionRequestSchema,
  SshTunnelIdRequestSchema,
  SshTunnelSaveInputSchema,
  SshWriteLocalShellRequestSchema,
  StorageRelocateRequestSchema,
  StorageResetRequestSchema,
  TestModelProfileRequestSchema,
  ToggleMcpServerRequestSchema,
  ToggleScheduleRequestSchema,
  ToggleSkillRequestSchema,
  TranscriptSearchRequestSchema,
  UpdateFolderMountModeRequestSchema,
  UpdateQueuedRequestSchema,
  UploadFilesRequestSchema,
  UploadPastedFileRequestSchema,
  VmConfigureRequestSchema,
  VmRefreshProxyRequestSchema,
} from "@navis/ipc-contract";
import {
  app,
  type BrowserWindow,
  dialog,
  type IpcMainInvokeEvent,
  ipcMain,
  shell,
} from "electron";
import type { CoworkManager } from "./coworkManager.js";
import type { AppUpdater } from "./appUpdater.js";
import type { DesktopIntegrationManager } from "./desktopIntegration.js";
import type { K8sBridge } from "./k8sBridge.js";
import type { LocalPtyManager } from "./localPtyManager.js";
import type { MarkdownMemoryStore } from "./markdownMemory.js";
import { getNativeBridge } from "./nativeBridge.js";
import type { OpsDaemonClient } from "./opsDaemonClient.js";
import type { SettingsStore } from "./settingsStore.js";
import type { SkillLoader } from "./skillLoader.js";
import type { SshBridge } from "./sshBridge.js";
import type { StorageManager } from "./storageManager.js";
import type { VmClient } from "./vmClient.js";

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

export function validateExternalUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl.trim());
  if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`不允许打开该协议的外部链接：${parsed.protocol}`);
  }
  return parsed.toString();
}

export interface IpcHandlerDeps {
  updates: AppUpdater;
  getMainWindow: () => BrowserWindow | null;
  cowork: CoworkManager;
  opsDaemon: OpsDaemonClient;
  k8sBridge: K8sBridge;
  sshBridge: SshBridge;
  localPtyManager: LocalPtyManager;
  vmClient: VmClient;
  skillLoader: SkillLoader;
  memoryStore?: MarkdownMemoryStore;
  settingsStore: SettingsStore;
  storageManager: StorageManager;
  desktopIntegration: DesktopIntegrationManager;
  getDevLogPath: () => string;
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
  const {
    getMainWindow,
    cowork,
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
    getDevLogPath,
  } = deps;

  /* ------------------------------------------------------------------------ */
  /*  navis.window                                                            */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.updates.getState, () => deps.updates.getState());
  registerHandler(EIPC_CHANNELS.updates.check, () => deps.updates.check());
  registerHandler(EIPC_CHANNELS.updates.download, () => deps.updates.download());
  registerHandler(EIPC_CHANNELS.updates.install, () => deps.updates.install());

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

  registerHandler(EIPC_CHANNELS.window.openExternal, async (_evt, raw) => {
    const req = OpenExternalUrlRequestSchema.parse(raw);
    try {
      const safeUrl = validateExternalUrl(req.url);
      await shell.openExternal(safeUrl);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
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

  registerHandler(EIPC_CHANNELS.cowork.renameSession, (_evt, raw) => {
    const req = SessionIdRequestSchema.extend({
      title: CreateSessionRequestSchema.shape.title.unwrap().trim().min(1),
    }).parse(raw);
    return cowork.renameSession(req.sessionId, req.title);
  });

  registerHandler(EIPC_CHANNELS.cowork.deleteSession, (_evt, raw) => {
    const req = SessionIdRequestSchema.parse(raw);
    return cleanupSessions(() => cowork.deleteSession(req.sessionId));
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

  registerHandler(EIPC_CHANNELS.cowork.setMemoryEnabled, (_evt, raw) => {
    const req = SetSessionMemoryEnabledRequestSchema.parse(raw);
    return cowork.setSessionMemoryEnabled(req);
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

  registerHandler(EIPC_CHANNELS.cowork.removeUploadedFile, (_evt, raw) => {
    const req = RemoveUploadedFileRequestSchema.parse(raw);
    return cowork.removeUploadedFile(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.uploadPastedFile, (_evt, raw) => {
    const req = UploadPastedFileRequestSchema.parse(raw);
    return cowork.uploadPastedFile(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.regenerateTurn, (_evt, raw) => {
    const req = RegenerateTurnRequestSchema.parse(raw);
    return cowork.regenerateTurn(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.editAndResend, (_evt, raw) => {
    const req = EditAndResendRequestSchema.parse(raw);
    return cowork.editAndResend(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.steerMessage, (_evt, raw) => {
    const req = SteerMessageRequestSchema.parse(raw);
    return cowork.steerMessage(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.listBackgroundTasks, (_evt, raw) =>
    cowork.listBackgroundTasks(ListBackgroundTasksRequestSchema.parse(raw).sessionId),
  );
  registerHandler(EIPC_CHANNELS.cowork.stopBackgroundTask, (_evt, raw) =>
    cowork.stopBackgroundTask(StopSubagentRequestSchema.parse(raw)),
  );
  registerHandler(EIPC_CHANNELS.cowork.managedTool, async (event,raw)=>{
    const request=ManagedToolRequestSchema.parse(raw);
    const win=getMainWindow();
    if(!win||win.isDestroyed()||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)
      throw new Error("仅允许 Navis 主窗口直接调用");
    if(request.action!=="cancel"){
      assertLibraryReady();
      if(cleanupCount)throw new Error("正在清理会话");
    }
    const sender=event.sender;
    const revoke=()=>cowork.agentRuns.managed.revoke(request.sessionId);
    sender.once("destroyed",revoke);
    sender.once("did-start-navigation",revoke);
    try{
      return await cowork.agentRuns.managed.handle(request,{
        current:()=>!win.isDestroyed()&&!sender.isDestroyed()&&getMainWindow()===win&&
          !relocating&&!cleanupCount&&event.senderFrame===sender.mainFrame,
        confirm:async(query,signal)=>{
          const choice=await dialog.showMessageBox(win,{
            type:"question",title:"公开搜索 · pi-web-access",message:"向 Exa 发送这条公开搜索词？",
            detail:query+"\n\n仅发送上面的文字到 mcp.exa.ai，不附带会话、文件或凭据。请确认搜索词不含内部信息。",
            buttons:["取消","仅搜索这一次"],defaultId:0,cancelId:0,noLink:true,signal,
          });
          return choice.response===1;
        },
        choose:async()=>{
          const selection=await dialog.showOpenDialog(win,{
            title:"只读诊断单个文件 · 不联网、不修改文件",properties:["openFile","dontAddToRecent"],
            filters:[{name:"代码文件",extensions}],
          });
          if(selection.canceled||selection.filePaths.length!==1)return undefined;
          return selection.filePaths[0];
        },
        execute:executeManaged,
      });
    }finally{
      sender.removeListener("destroyed",revoke);
      sender.removeListener("did-start-navigation",revoke);
    }
  });
  registerHandler(EIPC_CHANNELS.cowork.agentRuns, (_evt, raw) => {
    assertLibraryReady();
    if (cleanupCount) throw new Error("会话正在清理，请稍后再试");
    return cowork.agentRuns.command(AgentRunCommandSchema.parse(raw));
  });
  registerHandler(EIPC_CHANNELS.cowork.stopSubagent, (_evt, raw) => {
    const req = StopSubagentRequestSchema.parse(raw);
    return cowork.stopSubagent(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.workspaceDiff, (_evt, raw) => {
    const req = WorkspaceDiffRequestSchema.parse(raw);
    return readWorkspaceDiff(cowork.getSession(req.sessionId), req);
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
      if (!settingsStore.get().askWhereToSaveDownloads) {
        destDir = app.getPath("downloads");
      } else {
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
    }
    return cowork.exportOutput(req, destDir);
  });

  registerHandler(EIPC_CHANNELS.cowork.searchTranscripts, (_evt, raw) => {
    const req = TranscriptSearchRequestSchema.parse(raw);
    return cowork.searchTranscripts(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.compactSession, (_evt, raw) => {
    const req = CompactSessionRequestSchema.parse(raw);
    return cowork.compactSession(req.sessionId, req.customInstructions);
  });

  registerHandler(EIPC_CHANNELS.cowork.enqueueFollowUp, (_evt, raw) =>
    cowork.enqueueFollowUp(EnqueueFollowUpRequestSchema.parse(raw)),
  );
  registerHandler(EIPC_CHANNELS.cowork.dispatchNextQueued, (_evt, raw) => {
    const req = DispatchNextQueuedRequestSchema.parse(raw);
    return cowork.dispatchNextQueued(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.reorderQueue, (_evt, raw) => {
    const req = ReorderQueueRequestSchema.parse(raw);
    return cowork.reorderQueue(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.updateQueued, (_evt, raw) => {
    const req = UpdateQueuedRequestSchema.parse(raw);
    return cowork.updateQueued(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.promoteQueuedToSteer, (_evt, raw) => {
    const req = PromoteQueuedToSteerRequestSchema.parse(raw);
    return cowork.promoteQueuedToSteer(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.resumeQueue, (_evt, raw) => {
    const req = ResumeQueueRequestSchema.parse(raw);
    return cowork.resumeQueue(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.removeQueued, (_evt, raw) => {
    const req = RemoveQueuedRequestSchema.parse(raw);
    return cowork.removeQueued(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.getContextSnapshot, (_evt, raw) => {
    const req = SessionIdRequestSchema.parse(raw);
    return cowork.getContextSnapshot(req.sessionId);
  });

  registerHandler(EIPC_CHANNELS.cowork.getSessionTree, (_evt, raw) => {
    const req = SessionIdRequestSchema.parse(raw);
    return cowork.getSessionTree(req.sessionId);
  });

  registerHandler(EIPC_CHANNELS.cowork.navigateBranch, (_evt, raw) => {
    const req = NavigateBranchRequestSchema.parse(raw);
    return cowork.navigateBranch(req);
  });

  registerHandler(EIPC_CHANNELS.cowork.forkSession, (_evt, raw) => {
    const req = ForkSessionRequestSchema.parse(raw);
    return cowork.forkSession(req);
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.approval                                                          */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.approval.listPending, () =>
    cowork.listPendingApprovals(),
  );

  registerHandler(EIPC_CHANNELS.approval.decide, (_evt, raw) => {
    const parsed = DecideApprovalRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const message = issue
        ? `${issue.path.join(".") || "payload"}: ${issue.message}`
        : "审批决策载荷校验失败，已拒绝执行。";
      return {
        ok: false,
        error: message,
        code: "validation_error",
        retained: true,
      };
    }
    return cowork.decideApproval(parsed.data);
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
    const saved = opsDaemon.saveAgentModelConfig(cfg);
    cowork.syncAgentModelConfig(saved);
    return saved;
  });

  registerHandler(EIPC_CHANNELS.models.getGatewayStatus, () =>
    opsDaemon.getGatewayStatus(),
  );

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
  registerHandler(EIPC_CHANNELS.vm.configure, (_evt, raw) => {
    const req = VmConfigureRequestSchema.parse(raw);
    return vmClient.configure(req);
  });
  registerHandler(EIPC_CHANNELS.vm.refreshProxy, (_evt, raw) => {
    const req = VmRefreshProxyRequestSchema.optional().parse(raw);
    return vmClient.refreshProxy(req);
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.skills                                                            */
  /* ------------------------------------------------------------------------ */

  let relocating = false;
  let cleanupCount = 0;
  const assertLibraryReady = () => {
    if (relocating) throw new Error("正在迁移存储，暂时无法访问本地资料库。");
  };
  const cleanupSessions = async <T>(operation: () => Promise<T>) => {
    assertLibraryReady();
    cleanupCount++;
    try {
      return await operation();
    } finally {
      cleanupCount--;
    }
  };
  const relocate = async <T>(operation: () => Promise<T>) => {
    assertLibraryReady();
    if (cleanupCount || cowork.agentRuns.hasActive()) throw new Error("请等待会话清理、只读调查结束后再迁移。");
    relocating = true;
    try {
      return await operation();
    } finally {
      relocating = false;
    }
  };
  registerHandler(EIPC_CHANNELS.library.listSkills, () => {
    assertLibraryReady();
    return skillLoader.roleSkills.list();
  });
  registerHandler(EIPC_CHANNELS.library.previewSkill, async (_evt, source) => {
    if (source !== undefined && source !== "modern-web-guidance") throw new Error("未知技能来源");
    assertLibraryReady();
    const win = getMainWindow();
    const options = source === "modern-web-guidance"
      ? { title: "选择 modern-web-guidance-1.0.5.tgz", properties: ["openFile" as const], filters: [{name:"npm tgz",extensions:["tgz"]}] }
      : { title: "选择含 SKILL.md 的目录", properties: ["openDirectory" as const] };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    assertLibraryReady();
    if (result.canceled || !result.filePaths[0]) return null;
    if (source === "modern-web-guidance") return skillLoader.roleSkills.previewGuidance(result.filePaths[0]);
    return skillLoader.roleSkills.preview(result.filePaths[0]);
  });
  registerHandler(EIPC_CHANNELS.library.changeSkill, (_evt, raw) => {
    assertLibraryReady();
    const change = LibrarySkillChange.parse(raw);
    if (change.op === "remove" || (change.op === "toggle" && !change.enabled)) {
      cowork.agentRuns.revokeSkill(change.id);
    }
    return skillLoader.roleSkills.change(change);
  });
  registerHandler(EIPC_CHANNELS.memory.listScopes, (_evt, raw) => {
    assertLibraryReady();
    if (!memoryStore) throw new Error("记忆服务未初始化。");
    const req = MemoryListScopesRequestSchema.parse(raw);
    const session = req?.sessionId ? cowork.getSession(req.sessionId) : undefined;
    return memoryStore.listScopes(session?.mounts ?? []);
  });

  registerHandler(EIPC_CHANNELS.memory.listFiles, (_evt, raw) => {
    assertLibraryReady();
    if (!memoryStore) throw new Error("记忆服务未初始化。");
    const req = MemoryListFilesRequestSchema.parse(raw);
    return memoryStore.listFiles(req.scopeId);
  });

  registerHandler(EIPC_CHANNELS.memory.readFile, (_evt, raw) => {
    assertLibraryReady();
    if (!memoryStore) throw new Error("记忆服务未初始化。");
    const req = MemoryReadFileRequestSchema.parse(raw);
    return memoryStore.readFile(req.scopeId, req.file);
  });

  registerHandler(EIPC_CHANNELS.memory.writeFile, (_evt, raw) => {
    assertLibraryReady();
    if (!memoryStore) throw new Error("记忆服务未初始化。");
    const req = MemoryWriteFileRequestSchema.parse(raw);
    return memoryStore.writeFile({
      scopeId: req.scopeId,
      file: req.file,
      content: req.content,
      expectedSha256: req.expectedSha256,
      source: "user",
    });
  });

  registerHandler(EIPC_CHANNELS.memory.deleteFile, (_evt, raw) => {
    assertLibraryReady();
    if (!memoryStore) throw new Error("记忆服务未初始化。");
    const req = MemoryDeleteFileRequestSchema.parse(raw);
    return memoryStore.deleteFile({
      scopeId: req.scopeId,
      file: req.file,
    });
  });

  registerHandler(EIPC_CHANNELS.memory.consolidate, async (_evt, raw) => {
    assertLibraryReady();
    if (!memoryStore) throw new Error("记忆服务未初始化。");
    const req = MemoryConsolidateRequestSchema.parse(raw);
    return cowork.consolidateMemory(req);
  });

  registerHandler(EIPC_CHANNELS.memory.reset, (_evt, raw) => {
    assertLibraryReady();
    if (!memoryStore) throw new Error("记忆服务未初始化。");
    const req = MemoryResetRequestSchema.parse(raw);
    return memoryStore.reset(req?.scopeId);
  });

  registerHandler(EIPC_CHANNELS.memory.openFolder, async (_evt, raw) => {
    assertLibraryReady();
    if (!memoryStore) throw new Error("记忆服务未初始化。");
    const req = MemoryOpenFolderRequestSchema.parse(raw);
    const targetPath = req?.scopeId
      ? memoryStore.getScopeDir(MemoryScopeIdSchema.parse(req.scopeId))
      : memoryStore.getRootDir();
    fs.mkdirSync(targetPath, { recursive: true, mode: 0o700 });
    const err = await shell.openPath(targetPath);
    return err ? { ok: false, path: targetPath, error: err } : { ok: true, path: targetPath };
  });

  registerHandler(EIPC_CHANNELS.skills.listSkills, () =>
    skillLoader.listSkills(),
  );

  registerHandler(EIPC_CHANNELS.skills.toggleSkill, (_evt, raw) => {
    assertLibraryReady();
    const req = ToggleSkillRequestSchema.parse(raw);
    if (!req.enabled) cowork.agentRuns.revokeSkill(req.skillId);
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

  /* ------------------------------------------------------------------------ */
  /*  navis.settings                                                          */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.settings.get, () => settingsStore.get());

  registerHandler(EIPC_CHANNELS.settings.update, (_evt, raw) => {
    const patch = AppSettingsPatchSchema.parse(raw);
    const updated = settingsStore.update(patch);
    desktopIntegration.applySettings(updated, cowork.hasActiveSessions());
    vmClient.setVmTuning({
      memoryMb: updated.vmMemoryMb,
      cpuCount: updated.vmCpuCount,
      idleTimeoutSec: updated.vmIdleTimeoutSec,
      hideGlobs: updated.hideGlobs,
    });
    if (patch.hideGlobs !== undefined) {
      cowork.syncHideGlobs(updated.hideGlobs);
    }
    if (patch.memoryEnabled !== undefined || patch.memoryAutoExtract !== undefined) {
      cowork.syncMemorySettings();
    }
    if (
      patch.vmMemoryMb !== undefined ||
      patch.vmCpuCount !== undefined ||
      patch.vmIdleTimeoutSec !== undefined ||
      patch.hideGlobs !== undefined
    ) {
      if (vmClient.isConnected()) {
        void vmClient
          .configure({
            memoryMb: updated.vmMemoryMb,
            cpuCount: updated.vmCpuCount,
            idleTimeoutSec: updated.vmIdleTimeoutSec,
            hideGlobs: updated.hideGlobs,
          })
          .catch(() => undefined);
      }
    }
    if (
      patch.proxyMode !== undefined ||
      patch.httpProxy !== undefined ||
      patch.httpsProxy !== undefined ||
      patch.noProxy !== undefined
    ) {
      if (vmClient.isConnected()) {
        if (updated.proxyMode === "custom") {
          void vmClient
            .refreshProxy({
              httpProxy: updated.httpProxy,
              httpsProxy: updated.httpsProxy,
              noProxy: updated.noProxy,
            })
            .catch(() => undefined);
        } else if (updated.proxyMode === "direct") {
          void vmClient
            .refreshProxy({ httpProxy: "", httpsProxy: "", noProxy: "*" })
            .catch(() => undefined);
        } else {
          void vmClient.refreshProxy({}).catch(() => undefined);
        }
      }
    }
    return updated;
  });

  registerHandler(EIPC_CHANNELS.settings.resetShortcuts, () => {
    return settingsStore.resetShortcuts();
  });

  registerHandler(EIPC_CHANNELS.settings.openConfigFile, async (_evt, raw) => {
    const req = OpenConfigFileRequestSchema.parse(raw);
    const { dataDir } = storageManager.getPaths();
    let targetPath: string;
    switch (req.target) {
      case "mcp": {
        targetPath = path.join(dataDir, "mcp-servers.json");
        if (!fs.existsSync(targetPath)) {
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(targetPath, "[]\n", "utf8");
        }
        break;
      }
      case "settings": {
        targetPath = settingsStore.getFilePath();
        if (!fs.existsSync(targetPath)) {
          fs.mkdirSync(path.dirname(targetPath), { recursive: true });
          fs.writeFileSync(
            targetPath,
            JSON.stringify(settingsStore.get(), null, 2),
            "utf8",
          );
        }
        break;
      }
      case "logs": {
        const logFile = getDevLogPath();
        targetPath = path.dirname(logFile);
        fs.mkdirSync(targetPath, { recursive: true });
        break;
      }
      case "dataDir": {
        targetPath = dataDir;
        fs.mkdirSync(targetPath, { recursive: true });
        break;
      }
      case "memory": {
        if (!memoryStore) throw new Error("记忆服务未初始化。");
        targetPath = memoryStore.getRootDir();
        fs.mkdirSync(targetPath, { recursive: true, mode: 0o700 });
        break;
      }
    }
    const err = await shell.openPath(targetPath);
    return err
      ? { ok: false, path: targetPath, error: err }
      : { ok: true, path: targetPath };
  });

  registerHandler(EIPC_CHANNELS.settings.openDevTools, () => {
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return { ok: false };
    win.webContents.openDevTools({ mode: "detach" });
    return { ok: true };
  });

  registerHandler(EIPC_CHANNELS.settings.restartOpsDaemon, async () => {
    try {
      opsDaemon.stop();
      const started = await opsDaemon.start();
      return started
        ? { ok: true }
        : { ok: false, error: "ops-daemon 重启后未就绪" };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  registerHandler(EIPC_CHANNELS.settings.exportDiagnostics, async () => {
    const win = getMainWindow();
    const defaultName = `navis-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
    const picked = win
      ? await dialog.showSaveDialog(win, {
          title: "导出诊断报告",
          defaultPath: path.join(app.getPath("downloads"), defaultName),
          filters: [{ name: "JSON", extensions: ["json"] }],
        })
      : await dialog.showSaveDialog({
          title: "导出诊断报告",
          defaultPath: path.join(app.getPath("downloads"), defaultName),
          filters: [{ name: "JSON", extensions: ["json"] }],
        });

    if (picked.canceled || !picked.filePath) {
      return { ok: false, cancelled: true };
    }

    const settings = settingsStore.get();
    const logPath = getDevLogPath();
    let recentLogs = "";
    try {
      if (fs.existsSync(logPath)) {
        const raw = fs.readFileSync(logPath, "utf8");
        recentLogs = raw.split(/\r?\n/).slice(-300).join("\n");
      }
    } catch {
      recentLogs = "";
    }

    const [vmStatus, daemonHealth] = await Promise.all([
      vmClient.getStatus().catch(() => null),
      opsDaemon.healthz().catch(() => null),
    ]);

    const report = {
      generatedAt: new Date().toISOString(),
      platform: {
        platform: process.platform,
        arch: process.arch,
        osRelease: os.release(),
        appVersion: app.getVersion(),
        electronVersion: process.versions.electron,
        nodeVersion: process.versions.node,
      },
      storage: storageManager.getInfo(),
      opsDaemon: {
        connected: opsDaemon.isConnected,
        addr: opsDaemon.daemonAddr,
        health: daemonHealth,
      },
      vmStatus,
      settings: {
        ...settings,
        globalInstructions: `[len=${settings.globalInstructions.length}]`,
      },
      recentLogs,
    };

    fs.writeFileSync(picked.filePath, JSON.stringify(report, null, 2), "utf8");
    return { ok: true, exportedPath: picked.filePath };
  });

  registerHandler(EIPC_CHANNELS.settings.clearCacheAndRestart, async () => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      await win.webContents.session.clearCache().catch(() => undefined);
    }
    if (app.isPackaged) {
      desktopIntegration.markQuitting();
      app.relaunch();
      app.exit(0);
    } else if (win && !win.isDestroyed()) {
      win.webContents.reloadIgnoringCache();
    }
    return { ok: true };
  });

  registerHandler(EIPC_CHANNELS.settings.exportAllSessions, async () => {
    const win = getMainWindow();
    const defaultName = `navis-sessions-${new Date().toISOString().slice(0, 10)}.json`;
    const picked = win
      ? await dialog.showSaveDialog(win, {
          title: "导出全部会话记录",
          defaultPath: path.join(app.getPath("downloads"), defaultName),
          filters: [{ name: "JSON", extensions: ["json"] }],
        })
      : await dialog.showSaveDialog({
          title: "导出全部会话记录",
          defaultPath: path.join(app.getPath("downloads"), defaultName),
          filters: [{ name: "JSON", extensions: ["json"] }],
        });

    if (picked.canceled || !picked.filePath) {
      return { ok: false, cancelled: true };
    }

    const itemCount = cowork.exportAllSessions(picked.filePath);
    return { ok: true, exportedPath: picked.filePath, itemCount };
  });

  registerHandler(EIPC_CHANNELS.settings.pruneInactiveSessions, (_evt, raw) => {
    const req = PruneInactiveSessionsRequestSchema.optional().parse(raw);
    return cleanupSessions(() => cowork.pruneInactiveSessions(
      req?.olderThanDays ?? 30,
      req?.dryRun ?? false,
    ));
  });

  registerHandler(EIPC_CHANNELS.settings.testNotification, () => {
    const ok = desktopIntegration.notifyUser(settingsStore.get(), {
      kind: "test",
      title: "Navis 通知测试",
      body: "桌面通知已启用，任务完成或需要审批时将提醒您。",
    });
    return { ok };
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.storage                                                           */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.storage.getInfo, () =>
    storageManager.getInfo(),
  );

  registerHandler(EIPC_CHANNELS.storage.getBreakdown, () =>
    storageManager.getBreakdown(),
  );

  registerHandler(EIPC_CHANNELS.storage.pickTargetFolder, async () => {
    const win = getMainWindow();
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: "选择新的 Navis 存储根目录（例如 D:\\Navis）",
          properties: ["openDirectory", "createDirectory"],
        })
      : await dialog.showOpenDialog({
          title: "选择新的 Navis 存储根目录（例如 D:\\Navis）",
          properties: ["openDirectory", "createDirectory"],
        });
    if (result.canceled || result.filePaths.length === 0) {
      return { cancelled: true };
    }
    return storageManager.validateTargetRoot(result.filePaths[0]);
  });

  registerHandler(EIPC_CHANNELS.storage.relocate, (_evt, raw) => {
    const req = StorageRelocateRequestSchema.parse(raw);
    return relocate(() => storageManager.relocate(req));
  });

  registerHandler(EIPC_CHANNELS.storage.resetToDefault, (_evt, raw) => {
    const req = StorageResetRequestSchema.optional().parse(raw);
    return relocate(() => storageManager.resetToDefault(req));
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.k8s                                                               */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.k8s.listClusters, () =>
    opsDaemon.listK8sClusters(),
  );

  registerHandler(EIPC_CHANNELS.k8s.connectCluster, (_evt, raw) => {
    const req = K8sClusterIdRequestSchema.parse(raw);
    return opsDaemon.connectK8sCluster(req.clusterId);
  });

  registerHandler(EIPC_CHANNELS.k8s.disconnectCluster, (_evt, raw) => {
    const req = K8sClusterIdRequestSchema.parse(raw);
    return opsDaemon.disconnectK8sCluster(req.clusterId);
  });

  registerHandler(EIPC_CHANNELS.k8s.updateClusterPrefs, (_evt, raw) => {
    const req = K8sClusterPrefsUpdateSchema.parse(raw);
    return opsDaemon.updateK8sClusterPrefs(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.listKubeconfigSources, () =>
    opsDaemon.listK8sSources(),
  );

  registerHandler(EIPC_CHANNELS.k8s.addKubeconfigSource, (_evt, raw) => {
    const req = K8sAddKubeconfigSourceRequestSchema.parse(raw);
    return opsDaemon.addK8sSource(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.importKubeconfigYaml, (_evt, raw) => {
    const req = K8sImportKubeconfigYamlRequestSchema.parse(raw);
    return opsDaemon.importK8sKubeconfigYaml(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.removeKubeconfigSource, (_evt, raw) => {
    const req = K8sRemoveKubeconfigSourceRequestSchema.parse(raw);
    return opsDaemon.removeK8sSource(req.sourceId);
  });

  registerHandler(EIPC_CHANNELS.k8s.rescanKubeconfigSources, () =>
    opsDaemon.rescanK8sSources(),
  );

  registerHandler(EIPC_CHANNELS.k8s.issueStreamLease, (_evt, raw) => {
    const req = K8sIssueStreamLeaseRequestSchema.optional().parse(raw);
    return opsDaemon.issueK8sStreamLease(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.getClusterOverview, (_evt, raw) => {
    const req = K8sClusterIdRequestSchema.parse(raw);
    return opsDaemon.getK8sClusterOverview(req.clusterId);
  });

  registerHandler(EIPC_CHANNELS.k8s.getCapabilities, (_evt, raw) => {
    const req = K8sCapabilitiesRequestSchema.parse(raw);
    return opsDaemon.getK8sCapabilities(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.listNamespaces, (_evt, raw) => {
    const req = K8sClusterIdRequestSchema.parse(raw);
    return opsDaemon.listK8sNamespaces(req.clusterId);
  });

  registerHandler(EIPC_CHANNELS.k8s.getResource, (_evt, raw) => {
    const req = K8sGetResourceRequestSchema.parse(raw);
    return opsDaemon.getK8sResource(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.listResources, (_evt, raw) => {
    const req = K8sListResourcesRequestSchema.parse(raw);
    return opsDaemon.listK8sResources(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.previewApplyDiff, (_evt, raw) => {
    const req = K8sSsaDiffRequestSchema.parse(raw);
    return opsDaemon.previewK8sApplyDiff(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.applyYaml, (_evt, raw) => {
    const req = K8sApplyYamlRequestSchema.parse(raw);
    return opsDaemon.applyK8sYaml(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.executeAction, (_evt, raw) => {
    const req = K8sActionRequestSchema.parse(raw);
    return opsDaemon.executeK8sAction(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.getRolloutHistory, (_evt, raw) => {
    const req = K8sRolloutHistoryRequestSchema.parse(raw);
    return opsDaemon.getK8sRolloutHistory(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.listPortForwards, (_evt, raw) => {
    const req = K8sListPortForwardsRequestSchema.optional().parse(raw);
    return opsDaemon.listK8sPortForwards(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.startPortForward, (_evt, raw) => {
    const req = K8sStartPortForwardRequestSchema.parse(raw);
    return opsDaemon.startK8sPortForward(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.stopPortForward, (_evt, raw) => {
    const req = K8sStopPortForwardRequestSchema.parse(raw);
    return opsDaemon.stopK8sPortForward(req.forwardId);
  });

  registerHandler(EIPC_CHANNELS.k8s.listHelmReleases, (_evt, raw) => {
    const req = K8sListHelmReleasesRequestSchema.parse(raw);
    return opsDaemon.listK8sHelmReleases(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.getHelmReleaseDetail, (_evt, raw) => {
    const req = K8sHelmReleaseRefRequestSchema.parse(raw);
    return opsDaemon.getK8sHelmReleaseDetail(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.installHelmChart, (_evt, raw) => {
    const req = K8sHelmInstallRequestSchema.parse(raw);
    return opsDaemon.installK8sHelmChart(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.upgradeHelmRelease, (_evt, raw) => {
    const req = K8sHelmUpgradeRequestSchema.parse(raw);
    return opsDaemon.upgradeK8sHelmRelease(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.rollbackHelmRelease, (_evt, raw) => {
    const req = K8sHelmRollbackRequestSchema.parse(raw);
    return opsDaemon.rollbackK8sHelmRelease(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.uninstallHelmRelease, (_evt, raw) => {
    const req = K8sHelmReleaseRefRequestSchema.parse(raw);
    return opsDaemon.uninstallK8sHelmRelease(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.listHelmCharts, (_evt, raw) => {
    const req = K8sListHelmChartsRequestSchema.optional().parse(raw);
    return opsDaemon.listK8sHelmCharts(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.previewHelmUpgradeDiff, (_evt, raw) => {
    const req = K8sHelmUpgradeRequestSchema.parse(raw);
    return opsDaemon.previewK8sHelmUpgradeDiff(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.getHelmRevisionDetail, (_evt, raw) => {
    const req = K8sHelmRevisionDetailRequestSchema.parse(raw);
    return opsDaemon.getK8sHelmRevisionDetail(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.listHelmRepos, () => {
    return opsDaemon.listK8sHelmRepos();
  });

  registerHandler(EIPC_CHANNELS.k8s.addHelmRepo, (_evt, raw) => {
    const req = K8sAddHelmRepoRequestSchema.parse(raw);
    return opsDaemon.addK8sHelmRepo(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.removeHelmRepo, (_evt, raw) => {
    const req = K8sRemoveHelmRepoRequestSchema.parse(raw);
    return opsDaemon.removeK8sHelmRepo(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.updateHelmRepos, () => {
    return opsDaemon.updateK8sHelmRepos();
  });

  registerHandler(EIPC_CHANNELS.k8s.queryMetrics, (_evt, raw) => {
    const req = K8sMetricsQuerySchema.parse(raw);
    return opsDaemon.queryK8sMetrics(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.getMetricsSnapshot, (_evt, raw) => {
    const req = K8sMetricsSnapshotRequestSchema.parse(raw);
    return opsDaemon.getK8sMetricsSnapshot(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.listAuditLogs, (_evt, raw) => {
    const req = K8sListAuditLogsRequestSchema.optional().parse(raw);
    return opsDaemon.listK8sAuditLogs(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.syncCoworkContext, (_evt, raw) => {
    const req = K8sActiveContextSchema.parse(raw);
    return k8sBridge.syncCoworkContext(req);
  });

  registerHandler(EIPC_CHANNELS.k8s.sendToCoworkDiagnosis, (_evt, raw) => {
    const req = K8sDiagnosisRequestSchema.parse(raw);
    return k8sBridge.sendToCoworkDiagnosis(req);
  });

  /* ------------------------------------------------------------------------ */
  /*  navis.ssh                                                               */
  /* ------------------------------------------------------------------------ */

  registerHandler(EIPC_CHANNELS.ssh.listHosts, () => opsDaemon.ssh.listHosts());

  registerHandler(EIPC_CHANNELS.ssh.saveHost, (_evt, raw) => {
    const req = SshHostSaveInputSchema.parse(raw);
    return opsDaemon.ssh.saveHost(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.deleteHost, (_evt, raw) => {
    const req = SshHostIdRequestSchema.parse(raw);
    return opsDaemon.ssh.deleteHost(req.hostId);
  });

  registerHandler(EIPC_CHANNELS.ssh.duplicateHost, (_evt, raw) => {
    const req = SshDuplicateHostRequestSchema.parse(raw);
    return opsDaemon.ssh.duplicateHost(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.testConnection, (_evt, raw) => {
    const req = SshTestConnectionRequestSchema.parse(raw);
    return opsDaemon.ssh.testConnection(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.pingHosts, (_evt, raw) => {
    const req = SshPingHostsRequestSchema.optional().parse(raw);
    return opsDaemon.ssh.pingHosts(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.listGroups, () =>
    opsDaemon.ssh.listGroups(),
  );

  registerHandler(EIPC_CHANNELS.ssh.saveGroup, (_evt, raw) => {
    const req = SshGroupSaveInputSchema.parse(raw);
    return opsDaemon.ssh.saveGroup(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.deleteGroup, (_evt, raw) => {
    const req = SshGroupDeleteRequestSchema.parse(raw);
    return opsDaemon.ssh.deleteGroup(req.groupId);
  });

  registerHandler(EIPC_CHANNELS.ssh.reorderGroups, (_evt, raw) => {
    const req = SshGroupReorderRequestSchema.parse(raw);
    return opsDaemon.ssh.reorderGroups(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.listIdentities, () =>
    opsDaemon.ssh.listIdentities(),
  );

  registerHandler(EIPC_CHANNELS.ssh.saveIdentity, (_evt, raw) => {
    const req = SshIdentitySaveInputSchema.parse(raw);
    return opsDaemon.ssh.saveIdentity(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.deleteIdentity, (_evt, raw) => {
    const req = SshIdentityIdRequestSchema.parse(raw);
    return opsDaemon.ssh.deleteIdentity(req.identityId);
  });

  registerHandler(EIPC_CHANNELS.ssh.generateKeyPair, (_evt, raw) => {
    const req = SshGenerateKeyPairRequestSchema.parse(raw);
    return opsDaemon.ssh.generateKeyPair(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.listKnownHosts, () =>
    opsDaemon.ssh.listKnownHosts(),
  );

  registerHandler(EIPC_CHANNELS.ssh.removeKnownHost, (_evt, raw) => {
    const req = SshRemoveKnownHostRequestSchema.parse(raw);
    return opsDaemon.ssh.removeKnownHost(req.hostPort);
  });

  registerHandler(EIPC_CHANNELS.ssh.listSshConfigSources, () =>
    opsDaemon.ssh.listSshConfigSources(),
  );

  registerHandler(EIPC_CHANNELS.ssh.rescanSshConfig, () =>
    opsDaemon.ssh.rescanSshConfig(),
  );

  registerHandler(EIPC_CHANNELS.ssh.importHosts, (_evt, raw) => {
    const req = SshImportHostsRequestSchema.parse(raw);
    return opsDaemon.ssh.importHosts(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.exportHosts, (_evt, raw) => {
    const req = SshExportHostsRequestSchema.optional().parse(raw);
    return opsDaemon.ssh.exportHosts(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.issueStreamLease, (_evt, raw) => {
    const req = SshIssueStreamLeaseRequestSchema.optional().parse(raw);
    return opsDaemon.ssh.issueStreamLease(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.disconnectHost, (_evt, raw) => {
    const req = SshHostIdRequestSchema.parse(raw);
    return opsDaemon.ssh.disconnectHost(req.hostId);
  });

  registerHandler(EIPC_CHANNELS.ssh.reestablishAll, () =>
    opsDaemon.ssh.reestablishAll(),
  );

  registerHandler(EIPC_CHANNELS.ssh.sftpList, (_evt, raw) => {
    const req = SshSftpListRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpList(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpStat, (_evt, raw) => {
    const req = SshSftpStatRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpStat(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpMkdir, (_evt, raw) => {
    const req = SshSftpMkdirRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpMkdir(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpRename, (_evt, raw) => {
    const req = SshSftpRenameRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpRename(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpDelete, (_evt, raw) => {
    const req = SshSftpDeleteRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpDelete(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpChmodChown, (_evt, raw) => {
    const req = SshSftpChmodChownRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpChmodChown(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpReadFile, (_evt, raw) => {
    const req = SshSftpReadFileRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpReadFile(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpWriteFile, (_evt, raw) => {
    const req = SshSftpWriteFileRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpWriteFile(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpExtract, (_evt, raw) => {
    const req = SshSftpExtractRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpExtract(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpSetPrivilege, (_evt, raw) => {
    const req = SshSftpSetPrivilegeRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpSetPrivilege(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpStartUpload, (_evt, raw) => {
    const req = SshSftpStartUploadRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpStartUpload(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpStartDownload, (_evt, raw) => {
    const req = SshSftpStartDownloadRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpStartDownload(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpStartCrossTransfer, (_evt, raw) => {
    const req = SshSftpStartCrossTransferRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpStartCrossTransfer(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpControlTransfer, (_evt, raw) => {
    const req = SshSftpControlTransferRequestSchema.parse(raw);
    return opsDaemon.ssh.sftpControlTransfer(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sftpListTransfers, (_evt, raw) => {
    const req = SshSftpListTransfersRequestSchema.optional().parse(raw);
    return opsDaemon.ssh.sftpListTransfers(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.listProcesses, (_evt, raw) => {
    const req = SshListProcessesRequestSchema.parse(raw);
    return opsDaemon.ssh.listProcesses(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.signalProcess, (_evt, raw) => {
    const req = SshSignalProcessRequestSchema.parse(raw);
    return opsDaemon.ssh.signalProcess(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.listTunnels, (_evt, raw) => {
    const req = SshListTunnelsRequestSchema.optional().parse(raw);
    return opsDaemon.ssh.listTunnels(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.saveTunnel, (_evt, raw) => {
    const req = SshTunnelSaveInputSchema.parse(raw);
    return opsDaemon.ssh.saveTunnel(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.deleteTunnel, (_evt, raw) => {
    const req = SshTunnelIdRequestSchema.parse(raw);
    return opsDaemon.ssh.deleteTunnel(req.tunnelId);
  });

  registerHandler(EIPC_CHANNELS.ssh.startTunnel, (_evt, raw) => {
    const req = SshTunnelIdRequestSchema.parse(raw);
    return opsDaemon.ssh.startTunnel(req.tunnelId);
  });

  registerHandler(EIPC_CHANNELS.ssh.stopTunnel, (_evt, raw) => {
    const req = SshTunnelIdRequestSchema.parse(raw);
    return opsDaemon.ssh.stopTunnel(req.tunnelId);
  });

  registerHandler(EIPC_CHANNELS.ssh.listQuickCommands, () =>
    opsDaemon.ssh.listQuickCommands(),
  );

  registerHandler(EIPC_CHANNELS.ssh.saveQuickCommand, (_evt, raw) => {
    const req = SshQuickCommandSaveInputSchema.parse(raw);
    return opsDaemon.ssh.saveQuickCommand(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.deleteQuickCommand, (_evt, raw) => {
    const req = SshQuickCommandIdRequestSchema.parse(raw);
    return opsDaemon.ssh.deleteQuickCommand(req.commandId);
  });

  registerHandler(EIPC_CHANNELS.ssh.listBookmarks, (_evt, raw) => {
    const req = SshListBookmarksRequestSchema.optional().parse(raw);
    return opsDaemon.ssh.listBookmarks(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.saveBookmark, (_evt, raw) => {
    const req = SshBookmarkSaveInputSchema.parse(raw);
    return opsDaemon.ssh.saveBookmark(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.deleteBookmark, (_evt, raw) => {
    const req = SshBookmarkIdRequestSchema.parse(raw);
    return opsDaemon.ssh.deleteBookmark(req.bookmarkId);
  });

  registerHandler(EIPC_CHANNELS.ssh.listCommandHistory, (_evt, raw) => {
    const req = SshListCommandHistoryRequestSchema.optional().parse(raw);
    return opsDaemon.ssh.listCommandHistory(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.listAuditLogs, (_evt, raw) => {
    const req = SshListAuditLogsRequestSchema.optional().parse(raw);
    return opsDaemon.ssh.listAuditLogs(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.syncCoworkContext, (_evt, raw) => {
    const req = SshActiveContextSchema.parse(raw);
    return sshBridge.syncCoworkContext(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.sendToCoworkDiagnosis, (_evt, raw) => {
    const req = SshDiagnosisRequestSchema.parse(raw);
    return sshBridge.sendToCoworkDiagnosis(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.listLocalShells, () =>
    localPtyManager.listLocalShells(),
  );

  registerHandler(EIPC_CHANNELS.ssh.openLocalShell, (_evt, raw) => {
    const req = SshOpenLocalShellRequestSchema.optional().parse(raw);
    return localPtyManager.openLocalShell(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.writeLocalShell, (_evt, raw) => {
    const req = SshWriteLocalShellRequestSchema.parse(raw);
    return localPtyManager.writeLocalShell(req);
  });

  registerHandler(EIPC_CHANNELS.ssh.closeLocalShell, (_evt, raw) => {
    const req = SshCloseLocalShellRequestSchema.parse(raw);
    return localPtyManager.closeLocalShell(req);
  });
}
