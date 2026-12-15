import { describe, expect, it } from "vitest";
import {
  EIPC_CHANNELS,
  SshActiveContextSchema,
  SshAuditEntrySchema,
  SshBookmarkSchema,
  SshCommandHistoryItemSchema,
  SshConfigSourceSchema,
  SshDiagnosisRequestSchema,
  SshErrorCodeSchema,
  SshErrorEnvelopeSchema,
  SshExportHostsResultSchema,
  SshGroupReorderRequestSchema,
  SshGroupSchema,
  SshHostSaveInputSchema,
  SshHostStateEventSchema,
  SshHostSummarySchema,
  SshIdentitySaveInputSchema,
  SshIdentitySummarySchema,
  SshImportHostsRequestSchema,
  SshKeyPairResultSchema,
  SshKnownHostSchema,
  SshMonitorSnapshotSchema,
  SshProcessItemSchema,
  SshQuickCommandSchema,
  SshSftpChmodChownRequestSchema,
  SshSftpEntrySchema,
  SshSftpPrivilegeStatusSchema,
  SshSftpReadFileRequestSchema,
  SshSignalProcessRequestSchema,
  SshStreamLeaseSchema,
  SshTestConnectionRequestSchema,
  SshTransferJobSchema,
  SshTunnelSchema,
  SshWsClientFrameSchema,
  SshWsServerFrameSchema,
} from "../src/index.js";

const FORBIDDEN_SECRET_KEYS = [
  "password",
  "privateKey",
  "passphrase",
  "secret",
  "secretCiphertext",
  "secret_ciphertext",
  "sudoPassword",
] as const;

describe("@navis/ipc-contract — navis.ssh", () => {
  it("exposes all navis.ssh EIPC message and event channels with canonical naming", () => {
    const messageMethods = [
      "listHosts",
      "saveHost",
      "deleteHost",
      "duplicateHost",
      "testConnection",
      "pingHosts",
      "listGroups",
      "saveGroup",
      "deleteGroup",
      "reorderGroups",
      "listIdentities",
      "saveIdentity",
      "deleteIdentity",
      "generateKeyPair",
      "listKnownHosts",
      "removeKnownHost",
      "listSshConfigSources",
      "rescanSshConfig",
      "importHosts",
      "exportHosts",
      "issueStreamLease",
      "disconnectHost",
      "reestablishAll",
      "sftpList",
      "sftpStat",
      "sftpMkdir",
      "sftpRename",
      "sftpDelete",
      "sftpChmodChown",
      "sftpReadFile",
      "sftpWriteFile",
      "sftpExtract",
      "sftpSetPrivilege",
      "sftpStartUpload",
      "sftpStartDownload",
      "sftpStartCrossTransfer",
      "sftpControlTransfer",
      "sftpListTransfers",
      "listProcesses",
      "signalProcess",
      "listTunnels",
      "saveTunnel",
      "deleteTunnel",
      "startTunnel",
      "stopTunnel",
      "listQuickCommands",
      "saveQuickCommand",
      "deleteQuickCommand",
      "listBookmarks",
      "saveBookmark",
      "deleteBookmark",
      "listCommandHistory",
      "listAuditLogs",
      "syncCoworkContext",
      "sendToCoworkDiagnosis",
      "listLocalShells",
      "openLocalShell",
      "writeLocalShell",
      "closeLocalShell",
    ] as const;

    for (const method of messageMethods) {
      expect(EIPC_CHANNELS.ssh[method]).toBe(
        `$eipc_message$_navis.ssh_$_${method}`,
      );
    }

    expect(EIPC_CHANNELS.ssh.onHostStateChanged).toBe(
      "$eipc_event$_navis.ssh_$_onHostStateChanged",
    );
    expect(EIPC_CHANNELS.ssh.onLocalShellEvent).toBe(
      "$eipc_event$_navis.ssh_$_onLocalShellEvent",
    );

    expect(Object.keys(EIPC_CHANNELS.ssh).sort()).toEqual(
      [...messageMethods, "onHostStateChanged", "onLocalShellEvent"].sort(),
    );
  });

  it("validates all 17 structured SshErrorCode values and SshErrorEnvelopeSchema", () => {
    const allCodes = [
      "AUTH_FAILED",
      "KEY_PASSPHRASE_REQUIRED",
      "HOST_KEY_MISMATCH",
      "HOST_KEY_UNTRUSTED",
      "PERMISSION_DENIED",
      "SUDO_DENIED",
      "NOT_FOUND",
      "FILE_TOO_LARGE",
      "INVALID",
      "SFTP_UNAVAILABLE",
      "EXEC_REJECTED",
      "UNREACHABLE",
      "PROXY_ERROR",
      "TIMEOUT",
      "VAULT_LOCKED",
      "DAEMON_DISCONNECTED",
      "INTERNAL",
    ] as const;

    expect(SshErrorCodeSchema.options).toEqual(allCodes);
    for (const code of allCodes) {
      expect(SshErrorCodeSchema.parse(code)).toBe(code);
      const env = SshErrorEnvelopeSchema.parse({
        code,
        httpStatus: 503,
        sshReason: "mock_reason",
        message: `Error: ${code}`,
        details: ["detail-1"],
        retryable: code === "TIMEOUT" || code === "UNREACHABLE",
      });
      expect(env.code).toBe(code);
    }

    expect(SshErrorCodeSchema.safeParse("UNKNOWN_SSH_ERR").success).toBe(false);
    expect(
      SshErrorEnvelopeSchema.safeParse({
        code: "AUTH_FAILED",
        message: "missing retryable flag",
      }).success,
    ).toBe(false);
  });

  it("strips plaintext secret fields from read-side host, identity, keypair, and privilege summaries", () => {
    for (const key of FORBIDDEN_SECRET_KEYS) {
      expect(key in SshHostSummarySchema.shape).toBe(false);
      expect(key in SshIdentitySummarySchema.shape).toBe(false);
      expect(key in SshKeyPairResultSchema.shape).toBe(false);
      expect(key in SshSftpPrivilegeStatusSchema.shape).toBe(false);
    }

    const hostWithLeakedSecrets = {
      id: "host-prod-1",
      groupId: "grp-prod",
      source: "manual",
      title: "prod-api-01",
      host: "10.0.1.10",
      port: 22,
      username: "ops",
      authType: "private_key",
      identityId: "id-ops-ed25519",
      hasSecret: true,
      hasPassphrase: true,
      proxyJumpChain: ["host-bastion-1"],
      proxyUrl: "socks5://127.0.0.1:1080",
      disableProxy: false,
      forwardAgent: false,
      verifyHostKey: true,
      envTag: "prod",
      colorAccent: "#C85C56",
      favorite: true,
      options: {
        authOrder: ["publickey", "agent"],
        keepaliveIntervalSec: 30,
        shellIntegration: "enabled",
      },
      note: "Primary production API node",
      osInfo: {
        distro: "ubuntu",
        name: "Ubuntu 24.04 LTS",
        cpuCores: 8,
        memoryTotalBytes: 16 * 1024 ** 3,
      },
      latencyMs: 12.4,
      status: "connected",
      password: "plaintext-password-must-strip",
      privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET\n-----END OPENSSH PRIVATE KEY-----",
      passphrase: "plaintext-passphrase-must-strip",
      secretCiphertext: "enc-v1:nonce:cipher",
      secret: "raw-secret",
    };

    const parsedHost = SshHostSummarySchema.parse(hostWithLeakedSecrets);
    expect(parsedHost.id).toBe("host-prod-1");
    expect(parsedHost.hasSecret).toBe(true);
    expect(parsedHost.envTag).toBe("prod");
    expect(parsedHost.proxyJumpChain).toEqual(["host-bastion-1"]);
    for (const key of FORBIDDEN_SECRET_KEYS) {
      expect(key in parsedHost).toBe(false);
    }

    const parsedIdentity = SshIdentitySummarySchema.parse({
      id: "id-ops-ed25519",
      name: "Ops Ed25519",
      kind: "private_key",
      username: "ops",
      publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKey ops@navis",
      publicKeyFingerprint: "SHA256:abcdef123456",
      hasSecret: true,
      hasPassphrase: false,
      password: "leak",
      privateKey: "leak-key",
      passphrase: "leak-pass",
      secretCiphertext: "enc-v1:x:y",
    });
    expect(parsedIdentity.hasSecret).toBe(true);
    for (const key of FORBIDDEN_SECRET_KEYS) {
      expect(key in parsedIdentity).toBe(false);
    }

    const parsedKeyPair = SshKeyPairResultSchema.parse({
      identity: parsedIdentity,
      algorithm: "ed25519",
      publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKey ops@navis",
      sha256Fingerprint: "SHA256:abcdef123456",
      privateKey: "MUST-BE-STRIPPED",
      passphrase: "MUST-BE-STRIPPED",
    });
    for (const key of FORBIDDEN_SECRET_KEYS) {
      expect(key in parsedKeyPair).toBe(false);
    }

    const parsedPriv = SshSftpPrivilegeStatusSchema.parse({
      hostId: "host-prod-1",
      elevated: true,
      verifiedUid: 0,
      generation: 2,
      sftpServerPath: "/usr/lib/openssh/sftp-server",
      sudoPassword: "MUST-BE-STRIPPED",
    });
    expect(parsedPriv.verifiedUid).toBe(0);
    expect("sudoPassword" in parsedPriv).toBe(false);
  });

  it("allows optional secrets on write-only save inputs and enforces validation guardrails", () => {
    const hostSave = SshHostSaveInputSchema.parse({
      title: "staging-web",
      host: "10.10.0.5",
      username: "deploy",
      authType: "password",
      password: "ephemeral-write-only",
      envTag: "staging",
    });
    expect(hostSave.port).toBe(22);
    expect(hostSave.password).toBe("ephemeral-write-only");

    // Rejects invalid port and >20 hop ProxyJump chains.
    expect(
      SshHostSaveInputSchema.safeParse({
        title: "bad-port",
        host: "10.0.0.1",
        port: 70000,
        username: "root",
      }).success,
    ).toBe(false);
    expect(
      SshHostSaveInputSchema.safeParse({
        title: "too-many-hops",
        host: "10.0.0.1",
        username: "root",
        proxyJumpChain: Array.from({ length: 21 }, (_, i) => `hop-${i}`),
      }).success,
    ).toBe(false);

    const idSave = SshIdentitySaveInputSchema.parse({
      name: "Bastion Key",
      kind: "private_key",
      privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----",
      passphrase: "p",
    });
    expect(idSave.privateKey).toBe("-----BEGIN OPENSSH PRIVATE KEY-----");

    // SshTestConnectionRequest requires either hostId or host.
    expect(SshTestConnectionRequestSchema.safeParse({}).success).toBe(false);
    expect(
      SshTestConnectionRequestSchema.safeParse({ hostId: "host-1" }).success,
    ).toBe(true);
    expect(
      SshTestConnectionRequestSchema.safeParse({ host: hostSave }).success,
    ).toBe(true);

    // Hard guardrail: PID <= 1 rejected at contract level.
    expect(
      SshSignalProcessRequestSchema.safeParse({
        hostId: "host-1",
        pid: 1,
        signal: "SIGKILL",
      }).success,
    ).toBe(false);
    expect(
      SshSignalProcessRequestSchema.safeParse({
        hostId: "host-1",
        pid: 0,
        signal: "SIGTERM",
      }).success,
    ).toBe(false);
    expect(
      SshSignalProcessRequestSchema.safeParse({
        hostId: "host-1",
        pid: 4242,
        signal: "SIGTERM",
      }).success,
    ).toBe(true);

    // Chmod/Chown requires at least one of mode/owner/group and bounds mode to 0o7777.
    expect(
      SshSftpChmodChownRequestSchema.safeParse({
        hostId: "host-1",
        path: "/etc/nginx/nginx.conf",
      }).success,
    ).toBe(false);
    expect(
      SshSftpChmodChownRequestSchema.safeParse({
        hostId: "host-1",
        path: "/etc/nginx/nginx.conf",
        mode: 0o10000,
      }).success,
    ).toBe(false);
    expect(
      SshSftpChmodChownRequestSchema.safeParse({
        hostId: "host-1",
        path: "/etc/nginx/nginx.conf",
        mode: 0o644,
        owner: "root",
        group: "root",
      }).success,
    ).toBe(true);

    // SFTP inline editor maxBytes caps at 10 MiB.
    expect(
      SshSftpReadFileRequestSchema.safeParse({
        hostId: "host-1",
        path: "/var/log/huge.log",
        maxBytes: 10 * 1024 * 1024 + 1,
      }).success,
    ).toBe(false);
  });

  it("validates SSH domain entities, monitor snapshots, and state events", () => {
    const group = SshGroupSchema.parse({
      id: "grp-1",
      name: "Production EU",
      color: "#5B82C4",
    });
    expect(group.sortOrder).toBe(0);
    expect(
      SshGroupReorderRequestSchema.safeParse({
        items: [{ id: "grp-1", parentId: null, sortOrder: 1 }],
      }).success,
    ).toBe(true);

    expect(
      SshKnownHostSchema.parse({
        hostPort: "10.0.1.10:22",
        keyType: "ssh-ed25519",
        sha256Fingerprint: "SHA256:xyz",
        firstTrustedAt: "2026-12-15T00:00:00Z",
        lastTrustedAt: "2026-12-15T00:00:00Z",
      }).md5Fingerprint,
    ).toBe("");

    const source = SshConfigSourceSchema.parse({
      id: "src-default",
      path: "C:\\Users\\rocket\\.ssh\\config",
      hostCount: 4,
    });
    expect(source.kind).toBe("default");

    expect(
      SshImportHostsRequestSchema.parse({
        format: "ssh_config",
        content: "Host web\n  HostName 10.0.0.2\n",
      }).overwriteExisting,
    ).toBe(false);

    expect(
      SshExportHostsResultSchema.parse({
        format: "ssh_config",
        content: "Host web\n  HostName 10.0.0.2\n",
        hostCount: 1,
      }).redactedSecrets,
    ).toBe(true);

    expect(
      SshStreamLeaseSchema.parse({
        wsUrl: "ws://127.0.0.1:41234/ws/ssh",
        streamToken: "tok-ssh-123",
        expiresAt: "2026-12-15T00:15:00Z",
      }).wsUrl,
    ).toContain("/ws/ssh");

    const proc = SshProcessItemSchema.parse({
      pid: 1234,
      ppid: 1,
      user: "www-data",
      stat: "S",
      cpuPercent: 14.2,
      memPercent: 3.1,
      rssBytes: 64 * 1024 * 1024,
      command: "nginx: worker process",
    });

    const snapshot = SshMonitorSnapshotSchema.parse({
      hostId: "host-1",
      sampledAt: "2026-12-15T00:00:00Z",
      sampleDurationMs: 48,
      system: {
        hostname: "prod-api-01",
        ipAddresses: ["10.0.1.10"],
        osName: "Ubuntu 24.04",
        uptimeSec: 86400,
        loadAvg1: 1.25,
        loadAvg5: 1.1,
        loadAvg15: 0.95,
        cpuCores: 8,
      },
      cpu: {
        usagePercent: 31.5,
        perCorePercent: [20, 40, 30, 36],
        topProcesses: [proc],
      },
      memory: {
        totalBytes: 16 * 1024 ** 3,
        usedBytes: 8 * 1024 ** 3,
        usagePercent: 50,
        swapTotalBytes: 2 * 1024 ** 3,
        swapUsedBytes: 128 * 1024 ** 2,
        swapUsagePercent: 6.25,
        topProcesses: [proc],
      },
      network: {
        rxBps: 102400,
        txBps: 51200,
        interfaces: [{ name: "eth0", rxBps: 102400, txBps: 51200 }],
      },
      disk: {
        readBps: 4096,
        writeBps: 8192,
        mounts: [
          {
            device: "/dev/vda1",
            mountPoint: "/",
            totalBytes: 100 * 1024 ** 3,
            usedBytes: 42 * 1024 ** 3,
            availBytes: 58 * 1024 ** 3,
            usagePercent: 42,
          },
        ],
      },
      gpu: { supported: false, devices: [] },
      processes: { total: 140, running: 2, top: [proc] },
    });
    expect(snapshot.memory?.swapTotalBytes).toBe(2 * 1024 ** 3);
    expect(snapshot.system?.loadAvg5).toBe(1.1);

    expect(
      SshSftpEntrySchema.parse({
        name: "nginx.conf",
        path: "/etc/nginx/nginx.conf",
        kind: "file",
        size: 2048,
        mode: 0o644,
        modifiedAt: "2026-12-15T00:00:00Z",
      }).isHidden,
    ).toBe(false);

    const tunnel = SshTunnelSchema.parse({
      id: "tun-1",
      hostId: "host-1",
      name: "SOCKS5 Proxy",
      direction: "dynamic",
      localPort: 1080,
    });
    expect(tunnel.localAddr).toBe("127.0.0.1");
    expect(tunnel.status).toBe("stopped");

    expect(
      SshQuickCommandSchema.parse({
        id: "qc-1",
        name: "Tail Nginx Logs",
        content: "tail -n ${{lines}} /var/log/nginx/error.log",
      }).execMode,
    ).toBe("fill");

    expect(
      SshBookmarkSchema.parse({
        id: "bm-1",
        hostId: null,
        label: "Nginx Configs",
        remotePath: "/etc/nginx",
      }).remotePath,
    ).toBe("/etc/nginx");

    expect(
      SshTransferJobSchema.parse({
        id: "tx-1",
        hostId: "host-1",
        direction: "upload",
        mode: "file",
        localPath: "C:\\tmp\\app.tar.gz",
        remotePath: "/srv/app.tar.gz",
        status: "running",
        bytesDone: 512,
        bytesTotal: 1024,
        updatedAt: "2026-12-15T00:00:00Z",
      }).conflictPolicy,
    ).toBe("ask");

    expect(
      SshCommandHistoryItemSchema.parse({
        id: "cmd-1",
        hostId: "host-1",
        commandText: "systemctl status nginx",
        cwd: "/etc/nginx",
        exitCode: 0,
        durationMs: 42,
        executedAt: "2026-12-15T00:00:00Z",
      }).exitCode,
    ).toBe(0);

    expect(
      SshAuditEntrySchema.parse({
        id: 1,
        actor: "mcp",
        hostId: "host-1",
        toolName: "ssh_sftp_write_diff",
        riskTier: "mutating",
        decision: "allow",
        argsSummary: "/etc/nginx/nginx.conf",
        resultSummary: "updated 2048 bytes",
        durationMs: 120,
        createdAt: "2026-12-15T00:00:00Z",
      }).actor,
    ).toBe("mcp");

    expect(
      SshActiveContextSchema.parse({
        hostId: "host-1",
        hostAlias: "prod-api-01",
        envTag: "prod",
        currentCwd: "/var/log/nginx",
      }).envTag,
    ).toBe("prod");

    expect(
      SshDiagnosisRequestSchema.parse({
        hostId: "host-1",
        triggerSource: "terminal_error",
        terminalSnippet: "nginx: [emerg] bind() to 0.0.0.0:80 failed",
      }).includeMetricsSnapshot,
    ).toBe(true);

    const hostSummary = SshHostSummarySchema.parse({
      id: "host-1",
      title: "prod-api-01",
      host: "10.0.1.10",
    });

    for (const ev of [
      { type: "host.status", host: hostSummary, timestamp: "2026-12-15T00:00:00Z" },
      { type: "hosts.reloaded", hosts: [hostSummary], timestamp: "2026-12-15T00:00:00Z" },
      { type: "sources.updated", sources: [source], timestamp: "2026-12-15T00:00:00Z" },
      { type: "tunnel.updated", tunnels: [tunnel], timestamp: "2026-12-15T00:00:00Z" },
      { type: "vault.status", unlocked: true, timestamp: "2026-12-15T00:00:00Z" },
    ]) {
      expect(SshHostStateEventSchema.safeParse(ev).success).toBe(true);
    }
  });

  it("validates all /ws/ssh client and server frames from §4.3", () => {
    const clientFrames = [
      { op: "auth.refresh", reqId: "r-1", streamToken: "next-tok" },
      {
        op: "pty.open",
        reqId: "p-1",
        hostId: "host-1",
        cols: 120,
        rows: 36,
        termType: "xterm-256color",
        initialCwd: "/srv",
        shellIntegration: "inherit",
        enableZmodem: false,
      },
      { op: "pty.in", reqId: "p-1", dataBase64: "bHMK" },
      { op: "pty.resize", reqId: "p-1", cols: 140, rows: 40 },
      { op: "pty.close", reqId: "p-1" },
      {
        op: "monitor.sub",
        reqId: "m-1",
        hostId: "host-1",
        sections: ["system", "cpu", "memory"],
        intervalMs: 5000,
      },
      { op: "monitor.unsub", reqId: "m-1" },
      { op: "monitor.reset_backoff", reqId: "m-2", hostId: "host-1" },
      { op: "sftp.transfer.sub", reqId: "t-1", hostId: "host-1" },
      { op: "sftp.transfer.unsub", reqId: "t-1" },
      {
        op: "sftp.conflict.decide",
        conflictId: "cf-1",
        decision: "overwrite",
        applyAll: true,
      },
      { op: "hostkey.decide", promptId: "hk-1", decision: "accept_save" },
      { op: "auth2fa.reply", promptId: "2fa-1", answers: ["123456"] },
      {
        op: "zmodem.decide",
        offerId: "zm-1",
        action: "accept",
        targetDir: "/tmp",
      },
    ];

    for (const frame of clientFrames) {
      const res = SshWsClientFrameSchema.safeParse(frame);
      expect(res.success, `Failed client frame: ${frame.op}`).toBe(true);
    }

    expect(
      SshWsClientFrameSchema.safeParse({
        op: "pty.resize",
        reqId: "p-1",
        cols: 0,
        rows: 24,
      }).success,
    ).toBe(false);
    expect(
      SshWsClientFrameSchema.safeParse({
        op: "hostkey.decide",
        promptId: "hk-1",
        decision: "trust_forever_without_check",
      }).success,
    ).toBe(false);

    const serverFrames = [
      { op: "auth.refreshed", reqId: "r-1", expiresAt: "2026-12-15T00:30:00Z" },
      {
        op: "pty.opened",
        reqId: "p-1",
        sessionId: "ssh-sess-1",
        hostId: "host-1",
        agentForwarded: false,
        shellIntegrationActive: true,
      },
      { op: "pty.out", reqId: "p-1", dataBase64: "aGVsbG8=" },
      {
        op: "pty.osc",
        reqId: "p-1",
        kind: "cmd_end",
        cwd: "/srv",
        command: "ls -la",
        exitCode: 0,
        durationMs: 15,
      },
      { op: "pty.exit", reqId: "p-1", exitCode: 0, reason: "eof" },
      {
        op: "monitor.data",
        reqId: "m-1",
        hostId: "host-1",
        payload: {
          hostId: "host-1",
          sampledAt: "2026-12-15T00:00:00Z",
          sampleDurationMs: 32,
        },
      },
      {
        op: "monitor.status",
        reqId: "m-1",
        hostId: "host-1",
        state: "paused_backoff",
        throttleMultiplier: 4,
        reason: "high_cpu",
      },
      {
        op: "sftp.transfer.progress",
        jobId: "tx-1",
        status: "running",
        bytesDone: 2048,
        bytesTotal: 4096,
        speedBps: 1024,
        currentFile: "app.tar.gz",
      },
      {
        op: "sftp.transfer.conflict",
        conflictId: "cf-1",
        jobId: "tx-1",
        path: "/srv/app.tar.gz",
        existingSize: 1000,
        incomingSize: 4096,
      },
      {
        op: "hostkey.prompt",
        promptId: "hk-1",
        hostId: "host-1",
        hostPort: "10.0.1.10:22",
        keyType: "ssh-ed25519",
        sha256: "SHA256:newfp",
        md5: "aa:bb:cc",
        reason: "changed",
        previousSha256: "SHA256:oldfp",
      },
      {
        op: "auth2fa.prompt",
        promptId: "2fa-1",
        hostId: "host-1",
        name: "Duo MFA",
        instruction: "Enter verification code",
        prompts: [{ prompt: "OTP:", echo: false }],
      },
      {
        op: "zmodem.offer",
        offerId: "zm-1",
        reqId: "p-1",
        fileName: "dump.sql",
        sizeBytes: 65536,
      },
      {
        op: "ssh.error",
        reqId: "p-1",
        code: "HOST_KEY_MISMATCH",
        message: "Remote host key changed",
      },
      { op: "backpressure", reqId: "p-1", droppedCount: 5 },
    ];

    for (const frame of serverFrames) {
      const res = SshWsServerFrameSchema.safeParse(frame);
      expect(res.success, `Failed server frame: ${frame.op}`).toBe(true);
    }
  });
});
