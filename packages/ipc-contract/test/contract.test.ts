import { describe, expect, it } from "vitest";
import {
  AppSettingsPatchSchema,
  AppSettingsSchema,
  ApprovalDecideRequestSchema,
  ApprovalRequestSchema,
  AuthHeaderModeSchema,
  CompactSessionRequestSchema,
  CompactSessionResultSchema,
  CoworkEventSchema,
  CoworkSessionSchema,
  CreateScheduleRequestSchema,
  DEFAULT_APP_SETTINGS,
  EIPC_CHANNELS,
  FetchProfileModelsResultSchema,
  GatewayStatusSchema,
  K8sActionRequestSchema,
  K8sActiveContextSchema,
  K8sApplyYamlRequestSchema,
  K8sCapabilitiesSchema,
  K8sClusterOverviewSchema,
  K8sClusterPrefsUpdateSchema,
  K8sClusterStateEventSchema,
  K8sClusterStatusSchema,
  K8sClusterSummarySchema,
  K8sCompactItemSchema,
  K8sCrdDescriptorSchema,
  K8sDiagnosisRequestSchema,
  K8sGvrSchema,
  K8sHelmChartSchema,
  K8sHelmInstallRequestSchema,
  K8sHelmReleaseDetailSchema,
  K8sHelmReleaseSchema,
  K8sHelmRevisionSchema,
  K8sHelmRollbackRequestSchema,
  K8sHelmUpgradeRequestSchema,
  K8sImportKubeconfigYamlRequestSchema,
  K8sImportKubeconfigYamlResultSchema,
  K8sKubeconfigSourceSchema,
  K8sMetricsPointSchema,
  K8sMetricsQuerySchema,
  K8sMetricsSeriesSchema,
  K8sPortForwardSchema,
  K8sPrinterColumnSchema,
  K8sSsaDiffRequestSchema,
  K8sSsaDiffResultSchema,
  K8sStartPortForwardRequestSchema,
  K8sStreamLeaseSchema,
  K8sWsClientFrameSchema,
  K8sWsServerFrameSchema,
  ModelProtocolSchema,
  ModelTrackSchema,
  OpenExternalUrlRequestSchema,
  PendingApprovalSchema,
  PermissionModeSchema,
  RegenerateTurnRequestSchema,
  RemoveUploadedFileRequestSchema,
  ScheduleItemSchema,
  SetExecutionModeRequestSchema,
  SetThinkingConfigRequestSchema,
  SteerMessageRequestSchema,
  StopSubagentRequestSchema,
  StorageBreakdownSchema,
  StorageRelocateRequestSchema,
  UploadPastedFileRequestSchema,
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
    expect(EIPC_CHANNELS.cowork.compactSession).toBe(
      "$eipc_message$_navis.cowork_$_compactSession",
    );
    expect(EIPC_CHANNELS.models.getGatewayStatus).toBe(
      "$eipc_message$_navis.models_$_getGatewayStatus",
    );
    expect(EIPC_CHANNELS.window.openExternal).toBe(
      "$eipc_message$_navis.window_$_openExternal",
    );
    expect(EIPC_CHANNELS.cowork.steerMessage).toBe(
      "$eipc_message$_navis.cowork_$_steerMessage",
    );
    expect(
      OpenExternalUrlRequestSchema.safeParse({ url: "https://example.com" }).success,
    ).toBe(true);
    expect(
      RemoveUploadedFileRequestSchema.safeParse({ sessionId: "s1", filename: "a.png" }).success,
    ).toBe(true);
    expect(
      UploadPastedFileRequestSchema.safeParse({ sessionId: "s1", name: "paste.png", mimeType: "image/png", dataBase64: "AAAA" }).success,
    ).toBe(true);
    expect(
      RegenerateTurnRequestSchema.safeParse({ sessionId: "s1" }).success,
    ).toBe(true);
    expect(
      SteerMessageRequestSchema.safeParse({ sessionId: "s1", text: "focus on tests", interrupt: true }).success,
    ).toBe(true);
    expect(
      StopSubagentRequestSchema.safeParse({ sessionId: "s1", taskId: "sub-1" }).success,
    ).toBe(true);
    expect("triggerOfficialLogin" in EIPC_CHANNELS.models).toBe(false);
    expect("getAuthStatus" in EIPC_CHANNELS.models).toBe(false);
  });

  it("validates all 15 discriminated CoworkEvent types", () => {
    const base = { sessionId: "sess-1", timestamp: "2026-12-13T10:00:00.000Z" };
    const samples = [
      { ...base, type: "session.init", provider: "anthropic", model: "claude-sonnet-4-5", mcpStatus: "connected" },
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
      { ...base, type: "user.steered", entryId: "msg-1", text: "retry", attachments: ["trace.log"] },
      { ...base, type: "mcp.status", serverId: "mcp-1", status: "connected", toolCount: 2, tools: [{ name: "ping" }] },
      { ...base, type: "source.added", sourceId: "src-1", sourceType: "url", url: "https://ai-sdk.dev", title: "AI SDK" },
      { ...base, type: "turn.done", durationMs: 1200, costUsd: 0.004, reasoningTokens: 42, cacheReadTokens: 120, contextTokens: 1500, contextWindow: 200000, model: "claude-sonnet-4-5", isError: false },
      { ...base, type: "error", message: "Network timeout", code: "ETIMEDOUT" },
    ];

    for (const s of samples) {
      const parsed = CoworkEventSchema.safeParse(s);
      expect(parsed.success, `Failed event: ${s.type}`).toBe(true);
      if (s.type === "turn.done" && parsed.success) {
        expect(parsed.data).toMatchObject({ contextTokens: 1500 });
      }
      if (s.type === "session.init" && parsed.success && parsed.data.type === "session.init") {
        expect(parsed.data.engine).toBe("ai-sdk");
      }
    }
  });

  it("validates AI SDK v6 model protocols, gateway status, compaction, and strips legacy CLI fields", () => {
    expect(ModelTrackSchema.safeParse("api-key").success).toBe(true);
    expect(ModelTrackSchema.safeParse("external-gateway").success).toBe(true);
    expect(ModelTrackSchema.safeParse("subscription").success).toBe(false);

    for (const proto of ["anthropic", "openai-chat", "openai-responses", "google"]) {
      expect(ModelProtocolSchema.safeParse(proto).success).toBe(true);
    }
    expect(ModelProtocolSchema.safeParse("cli-native").success).toBe(false);

    expect(AuthHeaderModeSchema.safeParse("x-goog-api-key").success).toBe(true);

    expect(
      GatewayStatusSchema.parse({
        opsDaemonConnected: true,
        opsDaemonAddr: "127.0.0.1:41234",
      }).opsDaemonConnected,
    ).toBe(true);

    expect(
      CompactSessionRequestSchema.safeParse({ sessionId: "sess-1" }).success,
    ).toBe(true);
    expect(
      CompactSessionRequestSchema.safeParse({ sessionId: "" }).success,
    ).toBe(false);
    expect(
      CompactSessionResultSchema.parse({
        ok: true,
        compacted: true,
        beforeTokens: 120000,
        afterTokens: 28000,
        summary: "Condensed history",
      }).compacted,
    ).toBe(true);

    expect(
      FetchProfileModelsResultSchema.safeParse({
        ok: true,
        source: "codex-app-server",
        models: [],
        latencyMs: 12,
        message: "legacy",
      }).success,
    ).toBe(false);

    const scheduleReq = CreateScheduleRequestSchema.parse({
      name: "Nightly check",
      cron: "0 2 * * *",
      prompt: "Check cluster health",
      model: "gemini-2.5-pro",
      harness: "claude",
    });
    expect(scheduleReq.profileId).toBeUndefined();
    expect(scheduleReq.model).toBe("gemini-2.5-pro");
    expect("harness" in scheduleReq).toBe(false);

    const legacySchedule = ScheduleItemSchema.parse({
      id: "sch-1",
      name: "Legacy",
      cron: "0 * * * *",
      prompt: "Run check",
      profileId: "anthropic-direct",
      harness: "claude",
      enabled: true,
      createdAt: "2026-12-15T00:00:00.000Z",
    });
    expect("harness" in legacySchedule).toBe(false);

    const legacySettings = AppSettingsSchema.parse({
      claudeBinPath: "/usr/local/bin/claude",
      codexBinPath: "/usr/local/bin/codex",
    });
    expect("claudeBinPath" in legacySettings).toBe(false);
    expect("codexBinPath" in legacySettings).toBe(false);

    const legacySession = CoworkSessionSchema.parse({
      id: "sess-legacy",
      title: "Legacy session",
      harness: "claude",
      cliSessionId: "cli-123",
      profileId: "anthropic-direct",
      model: "claude-sonnet-4-5",
      permissionMode: "auto",
      executionMode: "local",
      status: "idle",
      pendingApprovals: 0,
      mountCount: 0,
      outputCount: 0,
      updatedAt: "2026-12-15T00:00:00.000Z",
      createdAt: "2026-12-15T00:00:00.000Z",
      workspaceDir: "/tmp/sess-legacy",
      uploads: [],
      mounts: [],
      outputs: [],
      timeline: [
        {
          id: "init-1",
          kind: "session_init",
          harness: "claude",
          cliSessionId: "cli-123",
          model: "claude-sonnet-4-5",
          mcpStatus: "connected",
          timestamp: "2026-12-15T00:00:00.000Z",
        },
      ],
    });
    expect("harness" in legacySession).toBe(false);
    expect("cliSessionId" in legacySession).toBe(false);

    const approvalWithToolCall = PendingApprovalSchema.parse({
      id: "ap-2",
      sessionId: "sess-1",
      requestId: "req-2",
      toolCallId: "tc-99",
      kind: "can_use_tool",
      toolName: "Bash",
      title: "Run command",
      summary: "git status",
      input: { command: "git status" },
      riskLevel: "medium",
      createdAt: "2026-12-15T00:00:00.000Z",
    });
    expect(approvalWithToolCall.toolCallId).toBe("tc-99");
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

  it("exposes all navis.k8s EIPC message and event channels", () => {
    const messageMethods = [
      "listClusters",
      "connectCluster",
      "disconnectCluster",
      "updateClusterPrefs",
      "listKubeconfigSources",
      "addKubeconfigSource",
      "removeKubeconfigSource",
      "rescanKubeconfigSources",
      "issueStreamLease",
      "getClusterOverview",
      "getCapabilities",
      "listNamespaces",
      "getResource",
      "listResources",
      "previewApplyDiff",
      "applyYaml",
      "executeAction",
      "listPortForwards",
      "startPortForward",
      "stopPortForward",
      "listHelmReleases",
      "getHelmReleaseDetail",
      "installHelmChart",
      "upgradeHelmRelease",
      "rollbackHelmRelease",
      "uninstallHelmRelease",
      "listHelmCharts",
      "queryMetrics",
      "syncCoworkContext",
      "sendToCoworkDiagnosis",
    ] as const;

    for (const method of messageMethods) {
      expect(EIPC_CHANNELS.k8s[method]).toBe(
        `$eipc_message$_navis.k8s_$_${method}`,
      );
    }

    expect(EIPC_CHANNELS.k8s.onClusterStateChanged).toBe(
      "$eipc_event$_navis.k8s_$_onClusterStateChanged",
    );
  });

  it("validates approval optional fields (title, diffPreview, clusterId) and K8s domain schemas", () => {
    const baseApproval = {
      id: "apr-1",
      sessionId: "sess-1",
      requestId: "req-1",
      kind: "mcp_mutating" as const,
      toolName: "k8s_apply_yaml_diff",
      title: "Apply Deployment diff",
      summary: "Update replicas to 3",
      input: { clusterId: "cls-1" },
      diffPreview: "--- a\n+++ b\n- replicas: 1\n+ replicas: 3",
      clusterId: "cls-1",
      riskLevel: "medium" as const,
      createdAt: "2026-12-15T00:00:00.000Z",
    };
    expect(PendingApprovalSchema.parse(baseApproval).clusterId).toBe("cls-1");
    expect(
      ApprovalRequestSchema.parse({
        ...baseApproval,
        title: undefined,
        diffPreview: undefined,
        clusterId: undefined,
      }).id,
    ).toBe("apr-1");

    expect(K8sClusterStatusSchema.parse("access_granted")).toBe("access_granted");
    expect(K8sClusterStatusSchema.safeParse("unknown").success).toBe(false);

    const cluster = K8sClusterSummarySchema.parse({
      id: "cls-1",
      name: "prod-us-east",
      sourcePath: "C:\\Users\\rocket\\.kube\\config",
      contextName: "prod-ctx",
      serverUrl: "https://127.0.0.1:6443",
      status: "access_granted",
      k8sVersion: "v1.31.2",
      nodeCount: 3,
      pinned: true,
      colorAccent: "#5B8DEF",
    });
    expect(cluster.pinned).toBe(true);
    expect(cluster.sourceType).toBe("default");

    expect(
      K8sClusterPrefsUpdateSchema.parse({
        clusterId: "cls-1",
        alias: "Production",
        pinned: true,
        defaultNamespace: "default",
      }).alias,
    ).toBe("Production");

    expect(
      K8sKubeconfigSourceSchema.parse({
        id: "src-1",
        kind: "default",
        path: "C:\\Users\\rocket\\.kube\\config",
        clusterCount: 2,
      }).enabled,
    ).toBe(true);

    expect(
      K8sStreamLeaseSchema.parse({
        wsUrl: "ws://127.0.0.1:41234/ws/k8s",
        streamToken: "tok-123",
        expiresAt: "2026-12-15T01:00:00.000Z",
        clusterId: "cls-1",
      }).wsUrl,
    ).toContain("ws://127.0.0.1");

    const gvr = K8sGvrSchema.parse({
      group: "apps",
      version: "v1",
      resource: "deployments",
      kind: "Deployment",
    });
    expect(gvr.namespaced).toBe(true);

    const col = K8sPrinterColumnSchema.parse({
      name: "Ready",
      type: "string",
      jsonPath: ".status.readyReplicas",
    });
    const crd = K8sCrdDescriptorSchema.parse({
      name: "certificates.cert-manager.io",
      group: "cert-manager.io",
      version: "v1",
      plural: "certificates",
      kind: "Certificate",
      scope: "Namespaced",
      printerColumns: [col],
    });
    expect(
      K8sCapabilitiesSchema.parse({
        clusterId: "cls-1",
        crds: [crd],
        allowedActions: { "v1/pods": ["get", "list", "watch"] },
        discoveredAt: "2026-12-15T00:00:00.000Z",
      }).crds,
    ).toHaveLength(1);

    const compactPod = K8sCompactItemSchema.parse({
      uid: "uid-pod-1",
      name: "api-0",
      namespace: "default",
      kind: "Pod",
      apiVersion: "v1",
      gvr: "v1/pods",
      creationTimestamp: "2026-12-15T00:00:00.000Z",
      labels: { app: "api" },
      annotations: {},
      status: "Running",
      summary: { ready: "1/1", restarts: 0 },
      warnings: [],
      raw: { metadata: { name: "api-0" } },
    });
    expect(compactPod.uid).toBe("uid-pod-1");

    expect(
      K8sClusterOverviewSchema.parse({
        clusterId: "cls-1",
        k8sVersion: "v1.31.2",
        nodesReady: 3,
        nodesTotal: 3,
        metricsSource: "metrics-server",
        recentWarnings: [compactPod],
        updatedAt: "2026-12-15T00:00:00.000Z",
      }).nodesReady,
    ).toBe(3);

    expect(
      K8sSsaDiffRequestSchema.parse({
        clusterId: "cls-1",
        yaml: "apiVersion: v1\nkind: ConfigMap",
      }).fieldManager,
    ).toBe("navis");
    expect(
      K8sSsaDiffResultSchema.parse({
        beforeYaml: "data:\n  a: '1'",
        afterYaml: "data:\n  a: '2'",
      }).isNewResource,
    ).toBe(false);
    expect(
      K8sApplyYamlRequestSchema.parse({
        clusterId: "cls-1",
        yaml: "apiVersion: v1\nkind: ConfigMap",
      }).force,
    ).toBe(false);

    for (const action of [
      "scale",
      "restart",
      "cordon",
      "uncordon",
      "drain",
      "delete",
      "force_delete",
      "force_finalize",
    ] as const) {
      expect(
        K8sActionRequestSchema.safeParse({
          clusterId: "cls-1",
          action,
          gvr: "apps/v1/deployments",
          name: "api",
          namespace: "default",
          replicas: action === "scale" ? 3 : undefined,
        }).success,
      ).toBe(true);
    }

    const startPf = K8sStartPortForwardRequestSchema.parse({
      clusterId: "cls-1",
      namespace: "default",
      targetType: "pod",
      targetName: "api-0",
      remotePort: 8080,
    });
    expect(startPf.localPort).toBe(0);
    expect(
      K8sPortForwardSchema.parse({
        id: "pf-1",
        ...startPf,
        localPort: 18080,
        status: "active",
        createdAt: "2026-12-15T00:00:00.000Z",
      }).localHost,
    ).toBe("127.0.0.1");

    const rev = K8sHelmRevisionSchema.parse({
      revision: 1,
      status: "superseded",
      chart: "nginx-18.1.0",
      chartVersion: "18.1.0",
      updated: "2026-12-14T00:00:00.000Z",
    });
    const rel = K8sHelmReleaseSchema.parse({
      name: "web",
      namespace: "default",
      clusterId: "cls-1",
      revision: 2,
      status: "deployed",
      chart: "nginx-18.2.0",
      chartVersion: "18.2.0",
      updated: "2026-12-15T00:00:00.000Z",
    });
    expect(
      K8sHelmReleaseDetailSchema.parse({
        ...rel,
        history: [rev],
      }).history,
    ).toHaveLength(1);
    expect(
      K8sHelmChartSchema.parse({
        name: "nginx",
        repo: "bitnami",
        version: "18.2.0",
      }).versions,
    ).toEqual([]);
    expect(
      K8sHelmInstallRequestSchema.parse({
        clusterId: "cls-1",
        releaseName: "web",
        namespace: "default",
        chart: "bitnami/nginx",
      }).createNamespace,
    ).toBe(true);
    expect(
      K8sHelmUpgradeRequestSchema.parse({
        clusterId: "cls-1",
        releaseName: "web",
        namespace: "default",
        chart: "bitnami/nginx",
      }).reuseValues,
    ).toBe(false);
    expect(
      K8sHelmRollbackRequestSchema.safeParse({
        clusterId: "cls-1",
        releaseName: "web",
        namespace: "default",
        revision: 0,
      }).success,
    ).toBe(false);

    expect(
      K8sMetricsQuerySchema.parse({
        clusterId: "cls-1",
        scope: "pod",
        namespace: "default",
        targetName: "api-0",
      }).metric,
    ).toBe("both");
    const pt = K8sMetricsPointSchema.parse({ tsMs: 1734220800000, value: 0.25 });
    expect(
      K8sMetricsSeriesSchema.parse({
        name: "cpu_cores",
        unit: "cores",
        source: "metrics-server",
        points: [pt],
      }).points,
    ).toHaveLength(1);

    expect(
      K8sActiveContextSchema.parse({
        clusterId: "cls-1",
        clusterName: "prod-us-east",
        activeNamespaces: ["default"],
        selectedResource: { kind: "Pod", name: "api-0", namespace: "default" },
      }).activeNamespaces,
    ).toEqual(["default"]);
    expect(
      K8sDiagnosisRequestSchema.parse({
        clusterId: "cls-1",
        kind: "Pod",
        name: "api-0",
        namespace: "default",
      }).kind,
    ).toBe("Pod");

    for (const ev of [
      { type: "cluster.status", cluster, timestamp: "2026-12-15T00:00:00.000Z" },
      { type: "clusters.reloaded", clusters: [cluster], timestamp: "2026-12-15T00:00:00.000Z" },
      {
        type: "sources.updated",
        sources: [{ id: "src-1", kind: "default", path: "~/.kube/config" }],
        timestamp: "2026-12-15T00:00:00.000Z",
      },
      { type: "portforward.updated", portForwards: [], timestamp: "2026-12-15T00:00:00.000Z" },
    ]) {
      expect(K8sClusterStateEventSchema.safeParse(ev).success).toBe(true);
    }

    const wsClientFrames = [
      { op: "sub.watch", reqId: "w-1", clusterId: "cls-1", gvr: "v1/pods", namespaces: ["default"] },
      { op: "unsub.watch", reqId: "w-1" },
      { op: "sub.logs", reqId: "l-1", clusterId: "cls-1", namespace: "default", pod: "api-0", containers: ["app"], follow: true, tailLines: 200 },
      { op: "unsub.logs", reqId: "l-1" },
      { op: "pty.open", reqId: "p-1", kind: "pod_exec", clusterId: "cls-1", namespace: "default", pod: "api-0", container: "app", cols: 120, rows: 32 },
      { op: "pty.in", reqId: "p-1", dataBase64: "bHMK" },
      { op: "pty.resize", reqId: "p-1", cols: 140, rows: 40 },
      { op: "pty.close", reqId: "p-1" },
    ];
    for (const frame of wsClientFrames) {
      expect(K8sWsClientFrameSchema.safeParse(frame).success).toBe(true);
    }

    const wsServerFrames = [
      { op: "watch.snapshot", reqId: "w-1", resourceVersion: "100", items: [compactPod] },
      { op: "watch.delta", reqId: "w-1", seq: 1, added: [], modified: [compactPod], deletedUids: [] },
      { op: "watch.relist_required", reqId: "w-1", reason: "410 Gone" },
      { op: "watch.error", reqId: "w-1", code: "FORBIDDEN", message: "Forbidden" },
      { op: "log.chunk", reqId: "l-1", entries: [{ tsMs: 1734220800000, container: "app", line: "started" }] },
      { op: "pty.out", reqId: "p-1", dataBase64: "aGVsbG8=" },
      { op: "pty.exit", reqId: "p-1", exitCode: 0, reason: "eof" },
      { op: "backpressure", reqId: "w-1", droppedCount: 12 },
    ];
    for (const frame of wsServerFrames) {
      expect(K8sWsServerFrameSchema.safeParse(frame).success).toBe(true);
    }

    expect(EIPC_CHANNELS.k8s.importKubeconfigYaml).toBe(
      "$eipc_message$_navis.k8s_$_importKubeconfigYaml",
    );
    expect(
      K8sImportKubeconfigYamlRequestSchema.safeParse({
        name: "staging",
        yaml: "apiVersion: v1\nkind: Config\n",
      }).success,
    ).toBe(true);
    expect(
      K8sImportKubeconfigYamlRequestSchema.safeParse({
        name: "",
        yaml: "apiVersion: v1\nkind: Config\n",
      }).success,
    ).toBe(false);
    expect(
      K8sImportKubeconfigYamlRequestSchema.safeParse({
        name: "staging",
        yaml: "",
      }).success,
    ).toBe(false);
    expect(
      K8sImportKubeconfigYamlResultSchema.safeParse({
        source: {
          id: "src-imported",
          kind: "file",
          path: "C:\\Users\\rocket\\AppData\\Roaming\\Navis\\ops-daemon\\kubeconfigs\\staging.yaml",
        },
        clusters: [cluster],
      }).success,
    ).toBe(true);
  });
});
