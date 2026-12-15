import { describe, expect, it } from "vitest";
import {
  AppSettingsPatchSchema,
  AppSettingsSchema,
  ApprovalDecideRequestSchema,
  CoworkEventSchema,
  DEFAULT_APP_SETTINGS,
  EIPC_CHANNELS,
  PermissionModeSchema,
  SetExecutionModeRequestSchema,
  SetThinkingConfigRequestSchema,
  StorageBreakdownSchema,
  StorageRelocateRequestSchema,
  eipcEventChannel,
  eipcMessageChannel,
  normalizePermissionMode,
} from "../src/index.js";

describe("@navis/ipc-contract", () => {
  it("formats Claude Desktop-style namespaced EIPC channels", () => {
    expect(eipcMessageChannel("cowork", "sendMessage")).toBe(
      "$eipc_message$_navis.cowork_$_sendMessage",
    );
    expect(eipcEventChannel("cowork", "onEvent")).toBe(
      "$eipc_event$_navis.cowork_$_onEvent",
    );
    expect(EIPC_CHANNELS.window.getPlatformInfo).toBe(
      "$eipc_message$_navis.window_$_getPlatformInfo",
    );
    expect(EIPC_CHANNELS.approval.decide).toBe(
      "$eipc_message$_navis.approval_$_decide",
    );
    expect(EIPC_CHANNELS.vm.setExecutionMode).toBe(
      "$eipc_message$_navis.vm_$_setExecutionMode",
    );
    expect(EIPC_CHANNELS.cowork.setThinkingConfig).toBe(
      "$eipc_message$_navis.cowork_$_setThinkingConfig",
    );
  });

  it("validates all 13 discriminated CoworkEvent types", () => {
    const base = { sessionId: "sess-1", timestamp: "2026-12-13T10:00:00.000Z" };
    const samples = [
      { ...base, type: "session.init", harness: "claude", model: "claude-sonnet-4-5", mcpStatus: "connected" },
      { ...base, type: "text.delta", delta: "hello" },
      { ...base, type: "thinking.delta", delta: "reasoning..." },
      { ...base, type: "tool.call", toolId: "tu-1", toolName: "Read", input: { file_path: "/sessions/1/uploads/a.txt" } },
      { ...base, type: "tool.result", toolId: "tu-1", output: "ok", isError: false },
      {
        ...base,
        type: "approval.requested",
        approval: {
          id: "ap-1",
          sessionId: "sess-1",
          requestId: "req-1",
          kind: "can_use_tool",
          toolName: "Bash",
          title: "Allow Bash execution",
          summary: "Run ls -la",
          input: { command: "ls -la" },
          riskLevel: "medium",
          createdAt: base.timestamp,
        },
      },
      {
        ...base,
        type: "dialog.requested",
        dialog: {
          id: "dlg-1",
          sessionId: "sess-1",
          requestId: "req-2",
          title: "Target output format",
          prompt: "Choose report format",
          options: [{ label: "DOCX", value: "docx" }],
          allowCustomText: true,
          multiSelect: false,
          createdAt: base.timestamp,
        },
      },
      { ...base, type: "subagent.started", taskId: "sub-1", title: "Analyze logs" },
      { ...base, type: "subagent.progress", taskId: "sub-1", message: "Scanned 12 files" },
      { ...base, type: "subagent.done", taskId: "sub-1", status: "done", summary: "Found 2 errors" },
      { ...base, type: "output.updated", outputs: [], presentedPaths: ["report.md"] },
      { ...base, type: "mounts.updated", mounts: [] },
      { ...base, type: "mcp.status", serverId: "mcp-1", status: "connected", toolCount: 2, tools: [{ name: "ping" }] },
      { ...base, type: "turn.done", durationMs: 1200, costUsd: 0.004, isError: false },
      { ...base, type: "error", message: "Network timeout", code: "ETIMEDOUT" },
    ];

    for (const s of samples) {
      const parsed = CoworkEventSchema.safeParse(s);
      expect(parsed.success, `Failed event: ${s.type}`).toBe(true);
    }
  });

  it("rejects invalid approval decisions and malformed execution mode consent", () => {
    expect(
      ApprovalDecideRequestSchema.safeParse({
        approvalId: "ap-1",
        decision: "allow_always",
      }).success,
    ).toBe(true);

    expect(
      ApprovalDecideRequestSchema.safeParse({
        approvalId: "ap-1",
        decision: "sudo_bypass",
      }).success,
    ).toBe(false);

    expect(
      SetExecutionModeRequestSchema.safeParse({
        mode: "local",
        localExecConsent: {
          accepted: false,
          acknowledgedRisks: ["host-filesystem"],
        },
      }).success,
    ).toBe(false);

    expect(
      SetExecutionModeRequestSchema.safeParse({
        mode: "local",
        localExecConsent: {
          accepted: true,
          acknowledgedRisks: ["host-filesystem"],
        },
      }).success,
    ).toBe(true);
    expect(
      SetThinkingConfigRequestSchema.safeParse({
        sessionId: "sess-1",
        thinkingEnabled: true,
        thinkingEffort: "high",
      }).success,
    ).toBe(true);

    expect(
      SetThinkingConfigRequestSchema.safeParse({
        sessionId: "",
        thinkingEnabled: false,
        thinkingEffort: "invalid",
      }).success,
    ).toBe(false);

    expect(PermissionModeSchema.safeParse("ask").success).toBe(true);
    expect(PermissionModeSchema.safeParse("auto").success).toBe(true);
    expect(PermissionModeSchema.safeParse("bypass").success).toBe(true);
    expect(PermissionModeSchema.safeParse("auto-edit").success).toBe(false);
    expect(normalizePermissionMode("auto-edit")).toBe("auto");
    expect(normalizePermissionMode("acceptEdits")).toBe("auto");
    expect(normalizePermissionMode("plan")).toBe("ask");
    expect(normalizePermissionMode("bypassPermissions")).toBe("bypass");
    expect(normalizePermissionMode(undefined)).toBe("auto");
  });

  it("parses AppSettings defaults, partial patches, and storage schemas", () => {
    const parsedDefaults = AppSettingsSchema.parse({});
    expect(parsedDefaults).toEqual(DEFAULT_APP_SETTINGS);
    expect(parsedDefaults.theme).toBe("dark");
    expect(parsedDefaults.hideGlobs).toContain(".env");

    const patch = AppSettingsPatchSchema.parse({
      theme: "system",
      zoomFactor: 1.15,
      displayName: "Rocket",
    });
    expect(patch.theme).toBe("system");
    expect(AppSettingsPatchSchema.safeParse({ zoomFactor: 2.5 }).success).toBe(
      false,
    );

    expect(
      StorageRelocateRequestSchema.safeParse({
        targetRootDir: "D:\\Navis",
      }).success,
    ).toBe(true);
    expect(
      StorageBreakdownSchema.safeParse({
        scannedAt: "2026-12-15T00:00:00.000Z",
        totalBytes: 1024,
        dataDir: "D:\\Navis\\data",
        vmBundleDir: "D:\\Navis\\vm-bundle",
        coworkTasks: {
          totalBytes: 512,
          sessionCount: 2,
          inactive30dBytes: 0,
          inactive30dCount: 0,
          transcriptsBytes: 256,
          uploadsBytes: 128,
          outputsBytes: 64,
          metadataAndDbBytes: 64,
        },
        runtime: {
          totalBytes: 256,
          items: [
            {
              name: "rootfs.vhdx",
              label: "工作区系统镜像",
              category: "workspace_image",
              exists: true,
              sizeBytes: 256,
            },
          ],
        },
        cachesAndLogs: {
          totalBytes: 256,
          logsBytes: 128,
          webCacheBytes: 128,
          otherBytes: 0,
        },
      }).success,
    ).toBe(true);
    expect(EIPC_CHANNELS.settings.get).toBe(
      "$eipc_message$_navis.settings_$_get",
    );
    expect(EIPC_CHANNELS.storage.onProgress).toBe(
      "$eipc_event$_navis.storage_$_onProgress",
    );
  });
});
