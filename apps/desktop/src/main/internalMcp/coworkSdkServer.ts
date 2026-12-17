import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AddFolderMountRequest,
  ApprovalDecision,
  CoworkSession,
  CreateScheduleRequest,
  FolderMount,
  MountMode,
  PendingApproval,
  ScheduleItem,
  SkillInfo,
  UpdateFolderMountModeRequest,
} from "@navis/ipc-contract";
import { getNativeBridge } from "../nativeBridge.js";
import { isBlockedSystemPath, SessionPathTranslator } from "../pathSecurity.js";
import {
  createSdkMcpServer,
  SdkMcpRegistry,
  type SdkMcpToolResult,
} from "./sdkMcpHost.js";

export interface CoworkInternalMcpHost {
  getSession(sessionId: string): CoworkSession | null;
  addFolderMount(req: AddFolderMountRequest): Promise<FolderMount>;
  updateFolderMountMode(req: UpdateFolderMountModeRequest): Promise<FolderMount>;
  pickHostFolder?: (opts?: {
    title?: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  requestHostApproval(
    approval: PendingApproval,
  ): Promise<{ decision: ApprovalDecision; reason?: string }>;
  onFilesPresented(sessionId: string, presentedRelativePaths: string[]): void;
  listSchedules(): ScheduleItem[];
  createSchedule(req: CreateScheduleRequest): ScheduleItem;
  toggleSchedule(scheduleId: string, enabled: boolean): ScheduleItem;
  listSkills(): SkillInfo[];
}

function textResult(text: string, isError = false): SdkMcpToolResult {
  return {
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
  };
}

function expandTildePath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "~") {
    return os.homedir();
  }
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function normalizeCompare(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isWithinDirectory(rootDir: string, candidatePath: string): boolean {
  const native = getNativeBridge();
  try {
    native.validatePathWithinRoot(rootDir, candidatePath);
    return true;
  } catch {
    return false;
  }
}

function pickUniqueOutputName(outputsDir: string, sourceFile: string): string {
  const baseName = path.basename(sourceFile).replace(/[<>:"/\\|?*]/g, "_") || "artifact";
  const candidate = path.join(outputsDir, baseName);
  if (!fs.existsSync(candidate)) {
    return baseName;
  }
  try {
    const srcBuf = fs.readFileSync(sourceFile);
    const dstBuf = fs.readFileSync(candidate);
    if (srcBuf.equals(dstBuf)) {
      return baseName;
    }
  } catch {
    // Fall through to suffixed name
  }
  const ext = path.extname(baseName);
  const stem = ext ? baseName.slice(0, -ext.length) : baseName;
  let seq = 2;
  while (fs.existsSync(path.join(outputsDir, `${stem}-${seq}${ext}`))) {
    seq += 1;
  }
  return `${stem}-${seq}${ext}`;
}

function resolveSessionFilePath(
  session: CoworkSession,
  rawPath: string,
): { hostPath: string; zone: "outputs" | "workspace" | "mount" } {
  const native = getNativeBridge();
  const translator = new SessionPathTranslator(
    session.id,
    session.workspaceDir,
    session.mounts,
  );

  if (rawPath.startsWith("/sessions/")) {
    const mapped = translator.vmToHost(rawPath);
    return {
      hostPath: mapped.hostPath,
      zone: mapped.zone === "outputs" ? "outputs" : mapped.zone === "mount" ? "mount" : "workspace",
    };
  }

  const candidate = path.isAbsolute(rawPath)
    ? path.resolve(rawPath)
    : path.resolve(session.workspaceDir, rawPath);

  if (isWithinDirectory(translator.outputsDir, candidate)) {
    return {
      hostPath: native.validatePathWithinRoot(translator.outputsDir, candidate),
      zone: "outputs",
    };
  }

  if (isWithinDirectory(session.workspaceDir, candidate)) {
    return {
      hostPath: native.validatePathWithinRoot(session.workspaceDir, candidate),
      zone: "workspace",
    };
  }

  for (const mount of session.mounts) {
    if (mount.mode === "off") continue;
    if (fs.existsSync(mount.hostPath) && isWithinDirectory(mount.hostPath, candidate)) {
      return {
        hostPath: native.validatePathWithinRoot(mount.hostPath, candidate),
        zone: "mount",
      };
    }
  }

  throw new Error(
    `Path "${rawPath}" is outside the session workspace and authorized mounted folders.`,
  );
}

/**
 * Builds Navis's modular in-process Cowork host tool servers (`cowork`,
 * `scheduled-tasks`, `skills`) bridged to `agentRuntimeWorker` over `mcp_rpc`.
 */
export function createCoworkInternalServers(
  host: CoworkInternalMcpHost,
): SdkMcpRegistry {
  const coworkServer = createSdkMcpServer({
    name: "cowork",
    version: "1.0.0",
    tools: [
      {
        name: "present_files",
        description:
          "Surface final deliverable files to the user in the Cowork Outputs panel so they can preview or export them. If a file is in the session scratchpad or a mounted folder, it is safely promoted into outputs/ first.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {
            filepaths: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
              description:
                "File paths (relative to workspace, VM /sessions/<id>/... path, or absolute path inside authorized folders) to present to the user.",
            },
          },
          required: ["filepaths"],
        },
        handler: async (args, ctx) => {
          const session = host.getSession(ctx.sessionId);
          if (!session) {
            return textResult(`Session "${ctx.sessionId}" not found.`, true);
          }

          const rawList = Array.isArray(args.filepaths)
            ? args.filepaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
            : [];
          if (rawList.length === 0) {
            return textResult("filepaths must be a non-empty array of file paths.", true);
          }

          const native = getNativeBridge();
          const outputsDir = path.join(session.workspaceDir, "outputs");
          fs.mkdirSync(outputsDir, { recursive: true });

          const presentedRelPaths: string[] = [];
          const notes: string[] = [];

          for (const rawPath of rawList) {
            let resolved: { hostPath: string; zone: "outputs" | "workspace" | "mount" };
            try {
              resolved = resolveSessionFilePath(session, rawPath.trim());
            } catch (err) {
              return textResult(
                err instanceof Error ? err.message : String(err),
                true,
              );
            }

            if (!fs.existsSync(resolved.hostPath)) {
              return textResult(`File does not exist: ${rawPath}`, true);
            }
            const lstat = fs.lstatSync(resolved.hostPath);
            if (lstat.isSymbolicLink()) {
              const realTarget = fs.realpathSync(resolved.hostPath);
              // Re-validate realpath against allowed roots to block symlink escape.
              resolveSessionFilePath(session, realTarget);
            }
            const stat = fs.statSync(resolved.hostPath);
            if (!stat.isFile()) {
              return textResult(`Path is not a regular file: ${rawPath}`, true);
            }

            if (resolved.zone === "outputs") {
              const rel = path.relative(fs.realpathSync(outputsDir), resolved.hostPath).split(path.sep).join("/");
              presentedRelPaths.push(rel);
              notes.push(`outputs/${rel} (ready in Outputs)`);
            } else {
              const uniqueName = pickUniqueOutputName(outputsDir, resolved.hostPath);
              const bytes = fs.readFileSync(resolved.hostPath);
              native.writeSafeFile(outputsDir, uniqueName, bytes, true);
              presentedRelPaths.push(uniqueName);
              notes.push(
                `${rawPath} was copied to outputs/${uniqueName} for user preview and export.`,
              );
            }
          }

          host.onFilesPresented(session.id, presentedRelPaths);
          return textResult(
            JSON.stringify({
              presented: presentedRelPaths,
              notes,
            }),
          );
        },
      },
      {
        name: "request_cowork_directory",
        description:
          "Request access to a local host folder for this Cowork session. Pass `path` when known (user sees an inline approval card), or omit `path` to open a native folder picker dialog.",
        annotations: { readOnlyHint: false },
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description:
                "Optional host folder path to mount (e.g. ~/Projects/app or D:\\repo). Omit to open a native folder picker.",
            },
            mode: {
              type: "string",
              enum: ["ro", "rw", "rwd"],
              description: "Requested access mode: ro (read-only), rw (read/write without delete, default), or rwd (read/write/delete).",
            },
            reason: {
              type: "string",
              description: "Brief explanation shown to the user for why folder access is needed.",
            },
          },
        },
        handler: async (args, ctx) => {
          const session = host.getSession(ctx.sessionId);
          if (!session) {
            return textResult(`Session "${ctx.sessionId}" not found.`, true);
          }

          const requestedMode: MountMode =
            args.mode === "ro" || args.mode === "rwd" ? args.mode : "rw";
          const reason = typeof args.reason === "string" ? args.reason.trim() : "";
          const rawPath =
            typeof args.path === "string" && args.path.trim().length > 0
              ? args.path.trim()
              : undefined;

          let targetHostPath: string;
          let pickedInteractively = false;

          if (!rawPath) {
            if (!host.pickHostFolder) {
              return textResult(
                "No native folder picker is available in this environment; please pass an explicit folder path.",
                true,
              );
            }
            const picked = await host.pickHostFolder({
              title: "选择要共享给 Cowork 的文件夹",
            });
            if (!picked) {
              return textResult("Directory selection was cancelled by the user.");
            }
            targetHostPath = path.resolve(picked);
            pickedInteractively = true;
          } else {
            targetHostPath = path.resolve(expandTildePath(rawPath));
          }

          if (isBlockedSystemPath(targetHostPath)) {
            return textResult(
              `安全策略已拦截：禁止挂载系统目录「${targetHostPath}」。`,
              true,
            );
          }
          if (!fs.existsSync(targetHostPath) || !fs.statSync(targetHostPath).isDirectory()) {
            return textResult(`目录不存在或不是文件夹：${targetHostPath}`, true);
          }

          const realHostPath = fs.realpathSync(targetHostPath);
          if (isBlockedSystemPath(realHostPath)) {
            return textResult(
              `安全策略已拦截：解析后的真实目录属于系统保护目录「${realHostPath}」。`,
              true,
            );
          }

          const modeRank: Record<MountMode, number> = {
            off: 0,
            ro: 1,
            rw: 2,
            rwd: 3,
          };
          const existing = session.mounts.find(
            (m) =>
              m.mode !== "off" &&
              normalizeCompare(m.hostPath) === normalizeCompare(realHostPath),
          );
          if (existing && modeRank[existing.mode] >= modeRank[requestedMode]) {
            return textResult(
              JSON.stringify({
                mounted: true,
                alreadyMounted: true,
                name: existing.name,
                hostPath: existing.hostPath,
                vmPath: existing.vmPath,
                mode: existing.mode,
              }),
            );
          }

          if (!pickedInteractively) {
            const approvalId = `apr-dir-${randomUUID().slice(0, 8)}`;
            const approval: PendingApproval = {
              id: approvalId,
              sessionId: session.id,
              requestId: approvalId,
              kind: "can_use_tool",
              toolName: "mcp__cowork__request_cowork_directory",
              title: `授权挂载目录：${path.basename(realHostPath) || realHostPath}`,
              summary: `请求以 ${requestedMode.toUpperCase()} 权限挂载目录「${realHostPath}」${reason ? `（${reason}）` : ""}`,
              input: { path: realHostPath, mode: requestedMode, reason },
              riskLevel: requestedMode === "rwd" ? "high" : "medium",
              targetPath: realHostPath,
              createdAt: new Date().toISOString(),
            };
            const decision = await host.requestHostApproval(approval);
            const granted =
              decision.decision === "allow" ||
              decision.decision === "allow_always" ||
              decision.decision === "upgrade_rwd";
            if (!granted) {
              return textResult(
                decision.reason
                  ? `用户拒绝挂载目录「${realHostPath}」：${decision.reason}`
                  : `用户拒绝挂载目录「${realHostPath}」。`,
              );
            }
          }

          const mount = await host.addFolderMount({
            sessionId: session.id,
            hostPath: realHostPath,
            mode: requestedMode,
          });
          return textResult(
            JSON.stringify({
              mounted: true,
              name: mount.name,
              hostPath: mount.hostPath,
              vmPath: mount.vmPath,
              mode: mount.mode,
            }),
          );
        },
      },
      {
        name: "allow_cowork_file_delete",
        description:
          "Request permission to delete files inside a mounted folder currently restricted to RW (read/write without delete) or RO mode by upgrading it to RWD.",
        annotations: { readOnlyHint: false, destructiveHint: true },
        inputSchema: {
          type: "object",
          properties: {
            path: {
              type: "string",
              description: "Target file or directory path intended for deletion.",
            },
            reason: {
              type: "string",
              description: "Brief explanation of why deletion is needed.",
            },
          },
          required: ["path"],
        },
        handler: async (args, ctx) => {
          const session = host.getSession(ctx.sessionId);
          if (!session) {
            return textResult(`Session "${ctx.sessionId}" not found.`, true);
          }

          const rawTarget = typeof args.path === "string" ? args.path.trim() : "";
          if (!rawTarget) {
            return textResult("path is required.", true);
          }
          const reason = typeof args.reason === "string" ? args.reason.trim() : "";

          const translator = new SessionPathTranslator(
            session.id,
            session.workspaceDir,
            session.mounts,
          );

          // Output deliverables are always editable/deletable inside session outputs/
          if (
            rawTarget.startsWith(translator.vmOutputsRoot) ||
            (!rawTarget.startsWith("/sessions/") &&
              isWithinDirectory(
                translator.outputsDir,
                path.isAbsolute(rawTarget)
                  ? rawTarget
                  : path.resolve(session.workspaceDir, rawTarget),
              ))
          ) {
            return textResult(
              JSON.stringify({ allowed: true, zone: "outputs", mode: "rwd" }),
            );
          }

          let matchedMount: FolderMount | undefined;
          if (rawTarget.startsWith("/sessions/")) {
            try {
              matchedMount = translator.vmToHost(rawTarget).mount;
            } catch (err) {
              return textResult(
                err instanceof Error ? err.message : String(err),
                true,
              );
            }
          } else {
            const candidate = path.isAbsolute(rawTarget)
              ? path.resolve(rawTarget)
              : path.resolve(session.workspaceDir, rawTarget);
            matchedMount = session.mounts.find(
              (m) => m.mode !== "off" && isWithinDirectory(m.hostPath, candidate),
            );
          }

          if (!matchedMount || matchedMount.mode === "off") {
            return textResult(
              `路径「${rawTarget}」未归属于任何已启用的挂载目录，请先调用 request_cowork_directory 申请访问权限。`,
              true,
            );
          }

          if (matchedMount.mode === "rwd") {
            return textResult(
              JSON.stringify({
                allowed: true,
                mountName: matchedMount.name,
                mode: "rwd",
              }),
            );
          }

          const approvalId = `apr-rwd-${randomUUID().slice(0, 8)}`;
          const approval: PendingApproval = {
            id: approvalId,
            sessionId: session.id,
            requestId: approvalId,
            kind: "upgrade_rwd",
            toolName: "mcp__cowork__allow_cowork_file_delete",
            title: `升级目录「${matchedMount.name}」为允许删除（RWD）`,
            summary: `助手请求在目录「${matchedMount.name}」中获得删除权限（目标：${rawTarget}${reason ? `，原因：${reason}` : ""}）。`,
            input: { path: rawTarget, reason },
            riskLevel: "high",
            mountId: matchedMount.id,
            targetPath: rawTarget,
            createdAt: new Date().toISOString(),
          };
          const decision = await host.requestHostApproval(approval);
          const granted =
            decision.decision === "upgrade_rwd" ||
            decision.decision === "allow" ||
            decision.decision === "allow_always";

          if (!granted) {
            return textResult(
              decision.reason
                ? `用户拒绝授予删除权限：${decision.reason}`
                : `用户拒绝升级目录「${matchedMount.name}」为可删（RWD）。`,
            );
          }

          const updated = await host.updateFolderMountMode({
            sessionId: session.id,
            mountId: matchedMount.id,
            mode: "rwd",
          });
          return textResult(
            JSON.stringify({
              allowed: true,
              mountName: updated.name,
              mode: updated.mode,
            }),
          );
        },
      },
      {
        name: "list_session_workspace",
        description:
          "Inspect the current Cowork session workspace directories, active folder mounts, uploaded files, and outputs.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {},
        },
        handler: async (_args, ctx) => {
          const session = host.getSession(ctx.sessionId);
          if (!session) {
            return textResult(`Session "${ctx.sessionId}" not found.`, true);
          }
          return textResult(
            JSON.stringify({
              sessionId: session.id,
              executionMode: session.executionMode,
              workspaceDir: session.workspaceDir,
              uploadsDir: path.join(session.workspaceDir, "uploads"),
              outputsDir: path.join(session.workspaceDir, "outputs"),
              mounts: session.mounts
                .filter((m) => m.mode !== "off")
                .map((m) => ({
                  id: m.id,
                  name: m.name,
                  hostPath: m.hostPath,
                  vmPath: m.vmPath,
                  mode: m.mode,
                })),
              uploads: session.uploads.map((u) => ({
                name: u.name,
                relativePath: u.relativePath,
                sizeBytes: u.sizeBytes,
              })),
              outputs: session.outputs.map((o) => ({
                name: o.name,
                relativePath: o.relativePath,
                sizeBytes: o.sizeBytes,
              })),
            }),
          );
        },
      },
    ],
  });

  const scheduledTasksServer = createSdkMcpServer({
    name: "scheduled-tasks",
    version: "1.0.0",
    tools: [
      {
        name: "list_scheduled_tasks",
        description: "List all configured scheduled Cowork tasks and their status.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {},
        },
        handler: () => {
          return textResult(JSON.stringify({ schedules: host.listSchedules() }));
        },
      },
      {
        name: "create_scheduled_task",
        description: "Create a recurring scheduled Cowork task using a 5-field cron expression.",
        annotations: { readOnlyHint: false },
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", description: "Human-readable task title" },
            cron: { type: "string", description: "5-field cron expression (e.g. '0 9 * * *')" },
            prompt: { type: "string", description: "Prompt executed when the schedule triggers" },
            readOnly: {
              type: "boolean",
              description: "Run in read-only plan mode when true (default true)",
            },
          },
          required: ["name", "cron", "prompt"],
        },
        handler: (args, ctx) => {
          const name = typeof args.name === "string" ? args.name.trim() : "";
          const cron = typeof args.cron === "string" ? args.cron.trim() : "";
          const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
          if (!name || !cron || !prompt) {
            return textResult("name, cron, and prompt are all required.", true);
          }
          const session = host.getSession(ctx.sessionId);
          const created = host.createSchedule({
            name,
            cron,
            prompt,
            profileId: session?.profileId || undefined,
            model: session?.model || undefined,
            readOnly: args.readOnly !== false,
          });
          return textResult(JSON.stringify(created));
        },
      },
      {
        name: "toggle_scheduled_task",
        description: "Enable or disable an existing scheduled Cowork task.",
        annotations: { readOnlyHint: false },
        inputSchema: {
          type: "object",
          properties: {
            scheduleId: { type: "string", description: "Schedule ID (e.g. sch-...)" },
            enabled: { type: "boolean", description: "Whether the schedule is enabled" },
          },
          required: ["scheduleId", "enabled"],
        },
        handler: (args) => {
          const scheduleId =
            typeof args.scheduleId === "string" ? args.scheduleId.trim() : "";
          if (!scheduleId || typeof args.enabled !== "boolean") {
            return textResult("scheduleId and boolean enabled are required.", true);
          }
          const updated = host.toggleSchedule(scheduleId, args.enabled);
          return textResult(JSON.stringify(updated));
        },
      },
    ],
  });

  const skillsServer = createSdkMcpServer({
    name: "skills",
    version: "1.0.0",
    tools: [
      {
        name: "list_skills",
        description: "List available Cowork collaboration skill packs and whether each is currently enabled.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {},
        },
        handler: () => {
          const items = host.listSkills().map((s) => ({
            id: s.id,
            name: s.name,
            description: s.description,
            category: s.category,
            enabled: s.enabled,
            source: s.source,
          }));
          return textResult(JSON.stringify({ skills: items }));
        },
      },
    ],
  });

  return new SdkMcpRegistry([coworkServer, scheduledTasksServer, skillsServer]);
}
