import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DiagnosticContextAttachmentSchema,
  type CoworkSession,
  type K8sCompactItem,
  type K8sListResourcesRequest,
  type K8sPodLogsRequest,
} from "@navis/ipc-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  K8sBridge,
  sanitizeK8sResourceToYaml,
} from "../src/main/k8sBridge.js";

const tmpDirs: string[] = [];

function mkTempWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-k8s-bridge-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function makeSession(
  id: string,
  title: string,
  workspaceDir = mkTempWorkspace(),
): CoworkSession {
  const now = "2026-12-15T12:00:00.000Z";
  return {
    id,
    title,
    profileId: "deepseek",
    model: "deepseek-chat",
    permissionMode: "auto",
    executionMode: "local",
    status: "idle",
    pendingApprovals: 0,
    mountCount: 0,
    outputCount: 0,
    createdAt: now,
    updatedAt: now,
    workspaceDir,
    uploads: [],
    mounts: [],
    outputs: [],
    timeline: [],
  };
}

describe("K8sBridge Phase 3 Rich Diagnosis", () => {
  it("serializes status before spec in sanitizeK8sResourceToYaml so truncation never clips status", () => {
    const hugeArgs = Array.from({ length: 400 }, (_, i) => `--flag-${i}=value-${i}`);
    const item: K8sCompactItem = {
      uid: "pod-huge",
      name: "huge-pod",
      namespace: "prod",
      kind: "Pod",
      apiVersion: "v1",
      gvr: "v1/pods",
      creationTimestamp: "2026-12-15T12:00:00Z",
      labels: {},
      annotations: {},
      status: "CrashLoopBackOff",
      summary: {},
      warnings: [],
      raw: {
        apiVersion: "v1",
        kind: "Pod",
        spec: {
          containers: [
            {
              name: "app",
              image: "nginx:1.25",
              args: hugeArgs,
            },
          ],
        },
        metadata: {
          name: "huge-pod",
          namespace: "prod",
          managedFields: [{ manager: "kubectl" }],
          annotations: {
            "kubectl.kubernetes.io/last-applied-configuration": "{\"secret\":1}",
            "custom/note": "keep-me",
          },
        },
        status: {
          phase: "Running",
          conditions: [{ type: "Ready", status: "False", reason: "ContainersNotReady" }],
          containerStatuses: [
            {
              name: "app",
              restartCount: 7,
              lastState: { terminated: { reason: "OOMKilled", exitCode: 137 } },
            },
          ],
        },
      },
    };

    const yaml = sanitizeK8sResourceToYaml(item);
    expect(yaml).toContain("# ... truncated");
    expect(yaml).not.toContain("managedFields");
    expect(yaml).not.toContain("last-applied-configuration");
    expect(yaml).toContain("keep-me");
    expect(yaml).toContain("ContainersNotReady");
    expect(yaml).toContain("OOMKilled");

    const statusIdx = yaml.indexOf("\nstatus:\n");
    const specIdx = yaml.indexOf("\nspec:\n");
    expect(statusIdx).toBeGreaterThan(-1);
    expect(specIdx).toBeGreaterThan(statusIdx);
  });

  it("enforces Decision 2A (fresh session by default, reuse only when mode=current_session) and fetches both current + previous crash logs", async () => {
    const existingSession = makeSession("existing-sess", "Old Chat");
    const freshWorkspaceDir = mkTempWorkspace();
    const createSession = vi.fn(async (req: { title?: string }) =>
      makeSession("fresh-diag-1", req.title ?? "Diag", freshWorkspaceDir),
    );
    const getSession = vi.fn((id: string) =>
      id === "existing-sess" ? existingSession : null,
    );
    const sentMessages: Array<{
      sessionId: string;
      text: string;
      attachments?: string[];
    }> = [];

    const podLogCalls: Array<K8sPodLogsRequest | undefined> = [];
    const listCalls: K8sListResourcesRequest[] = [];

    const podItem: K8sCompactItem = {
      uid: "pod-1",
      name: "crash-pod",
      namespace: "payments",
      kind: "Pod",
      apiVersion: "v1",
      gvr: "v1/pods",
      creationTimestamp: "2026-12-15T12:00:00Z",
      labels: {},
      annotations: {},
      status: "CrashLoopBackOff",
      summary: {},
      warnings: ["Back-off restarting failed container"],
      raw: {
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name: "crash-pod", namespace: "payments" },
        status: {
          phase: "Running",
          containerStatuses: [
            {
              name: "worker",
              ready: false,
              restartCount: 4,
              lastState: { terminated: { reason: "OOMKilled", exitCode: 137 } },
            },
          ],
        },
      },
    };

    const bridge = new K8sBridge({
      opsDaemon: {
        onK8sStateEvent: () => () => undefined,
        reestablishK8s: async () => ({ ok: true }),
        getK8sResource: vi.fn(async () => podItem),
        listK8sResources: vi.fn(async (req: K8sListResourcesRequest) => {
          listCalls.push(req);
          return [];
        }),
        getK8sPodLogs: vi.fn(
          async (
            _clusterId: string,
            _ns: string,
            _pod: string,
            opts?: K8sPodLogsRequest,
          ) => {
            podLogCalls.push(opts);
            if (opts?.previous) {
              return {
                entries: [
                  { tsMs: 1700000000000, container: "worker", line: "fatal: OOMKilled previous" },
                ],
              };
            }
            return {
              entries: [
                { tsMs: 1700000010000, container: "worker", line: "starting worker current" },
              ],
            };
          },
        ),
      } as unknown as ConstructorParameters<typeof K8sBridge>[0]["opsDaemon"],
      cowork: {
        getSession,
        createSession,
        sendMessage: vi.fn(
          async (msg: {
            sessionId: string;
            text: string;
            attachments?: string[];
          }) => {
            sentMessages.push(msg);
            return { ok: true };
          },
        ),
      } as unknown as ConstructorParameters<typeof K8sBridge>[0]["cowork"],
      getMainWindow: () => null,
      powerMonitor: { on: () => undefined, removeListener: () => undefined },
    });

    // 1. Default mode (even with sessionId passed) creates a fresh session with cluster + resource title
    const resFresh = await bridge.sendToCoworkDiagnosis({
      clusterId: "prod-1",
      clusterName: "Prod US",
      gvr: "v1/pods",
      kind: "Pod",
      name: "crash-pod",
      namespace: "payments",
      sessionId: "existing-sess",
      triggerSource: "mutation_error",
      failedOperation: {
        action: "apply_yaml",
        errorCode: "CONFLICT",
        errorMessage: "Operation cannot be fulfilled",
        conflicts: ["spec.replicas"],
        ssaDiff: "- replicas: 1\n+ replicas: 2",
      },
      helmContext: {
        releaseName: "pay-svc",
        namespace: "payments",
        revision: 3,
        status: "failed",
        chart: "pay-svc-1.2.0",
        notes: "Check DB secret",
      },
    });

    expect(resFresh).toEqual({ ok: true, sessionId: "fresh-diag-1" });
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(createSession).toHaveBeenCalledWith({
      title: "K8s 诊断: Prod US · Pod/payments/crash-pod",
    });
    expect(listCalls[0]).toMatchObject({
      gvr: "v1/events",
      namespaces: ["payments"],
      fieldSelector: "involvedObject.name=crash-pod",
    });
    expect(podLogCalls).toHaveLength(2);
    expect(podLogCalls[0]?.previous).toBe(false);
    expect(podLogCalls[1]).toMatchObject({
      container: "worker",
      tailLines: 100,
      previous: true,
    });

    const prompt = sentMessages[0].text;
    const attachments = sentMessages[0].attachments ?? [];
    expect(attachments).toHaveLength(1);
    expect(attachments[0]).toMatch(/^uploads\/\.context\/diag-k8s-[0-9a-f-]+\.json$/);
    expect(prompt).toContain(attachments[0]);
    expect(prompt).not.toContain("<details>");

    const snapshotFullPath = path.join(
      freshWorkspaceDir,
      ...attachments[0].split("/"),
    );
    expect(fs.existsSync(snapshotFullPath)).toBe(true);
    const snapshotJson = JSON.parse(
      fs.readFileSync(snapshotFullPath, "utf8"),
    ) as Record<string, unknown>;
    const parsedAttachment = DiagnosticContextAttachmentSchema.parse(snapshotJson);
    expect(parsedAttachment.domain).toBe("k8s");
    expect(parsedAttachment.snapshotFilePath).toBe(attachments[0]);
    expect(parsedAttachment.returnAnchor).toMatchObject({
      domain: "k8s",
      clusterId: "prod-1",
      kind: "Pod",
      name: "crash-pod",
      namespace: "payments",
    });
    const payload = snapshotJson.payload as Record<string, unknown>;
    expect(String(payload.previousLogs)).toContain("fatal: OOMKilled previous");
    expect(String(payload.currentLogs)).toContain("starting worker current");
    expect(payload.failedOperation).toMatchObject({
      action: "apply_yaml",
      errorCode: "CONFLICT",
      conflicts: ["spec.replicas"],
      ssaDiff: "- replicas: 1\n+ replicas: 2",
    });
    expect(payload.helmContext).toMatchObject({
      chart: "pay-svc-1.2.0",
      status: "failed",
    });

    // 2. Explicit mode="current_session" reuses existing-sess
    const resReuse = await bridge.sendToCoworkDiagnosis({
      clusterId: "prod-1",
      kind: "Pod",
      name: "crash-pod",
      namespace: "payments",
      sessionId: "existing-sess",
      mode: "current_session",
    });
    expect(resReuse).toEqual({ ok: true, sessionId: "existing-sess" });
    expect(createSession).toHaveBeenCalledTimes(1);
  });

  it("collects up to 3 unhealthy child Pods + 60-line crash logs for Deployment workloads", async () => {
    const depWorkspaceDir = mkTempWorkspace();
    const sentMessages: Array<{ text: string; attachments?: string[] }> = [];
    const listCalls: K8sListResourcesRequest[] = [];
    const podLogCalls: Array<{ pod: string; opts?: K8sPodLogsRequest }> = [];

    const deployItem: K8sCompactItem = {
      uid: "dep-1",
      name: "web",
      namespace: "apps",
      kind: "Deployment",
      apiVersion: "apps/v1",
      gvr: "apps/v1/deployments",
      creationTimestamp: "2026-12-15T12:00:00Z",
      labels: {},
      annotations: {},
      status: "Degraded",
      summary: {},
      warnings: [],
      raw: {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "web", namespace: "apps" },
        spec: {
          selector: { matchLabels: { app: "web", tier: "frontend" } },
        },
        status: { availableReplicas: 1, replicas: 4 },
      },
    };

    const makePod = (name: string, healthy: boolean, restarts: number): K8sCompactItem => ({
      uid: `uid-${name}`,
      name,
      namespace: "apps",
      kind: "Pod",
      apiVersion: "v1",
      gvr: "v1/pods",
      creationTimestamp: "2026-12-15T12:00:00Z",
      labels: { app: "web", tier: "frontend" },
      annotations: {},
      status: healthy ? "Running" : "CrashLoopBackOff",
      summary: {},
      warnings: healthy ? [] : ["BackOff"],
      raw: {
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name, namespace: "apps" },
        status: {
          phase: "Running",
          containerStatuses: [
            {
              name: "web",
              ready: healthy,
              restartCount: restarts,
              ...(healthy ? {} : { lastState: { terminated: { reason: "Error", exitCode: 1 } } }),
            },
          ],
        },
      },
    });

    const bridge = new K8sBridge({
      opsDaemon: {
        onK8sStateEvent: () => () => undefined,
        reestablishK8s: async () => ({ ok: true }),
        getK8sResource: vi.fn(async () => deployItem),
        listK8sResources: vi.fn(async (req: K8sListResourcesRequest) => {
          listCalls.push(req);
          if (req.gvr === "v1/pods") {
            return [
              makePod("web-healthy", true, 0),
              makePod("web-bad-1", false, 3),
              makePod("web-bad-2", false, 5),
              makePod("web-bad-3", false, 2),
              makePod("web-bad-4", false, 1),
            ];
          }
          return [];
        }),
        getK8sPodLogs: vi.fn(
          async (
            _clusterId: string,
            _ns: string,
            pod: string,
            opts?: K8sPodLogsRequest,
          ) => {
            podLogCalls.push({ pod, opts });
            return {
              entries: [{ tsMs: 1700000000000, container: "web", line: `crash in ${pod}` }],
            };
          },
        ),
      } as unknown as ConstructorParameters<typeof K8sBridge>[0]["opsDaemon"],
      cowork: {
        getSession: () => null,
        createSession: vi.fn(async (r: { title?: string }) =>
          makeSession("diag-dep", r.title ?? "Diag", depWorkspaceDir),
        ),
        sendMessage: vi.fn(
          async (msg: { text: string; attachments?: string[] }) => {
            sentMessages.push(msg);
            return { ok: true };
          },
        ),
      } as unknown as ConstructorParameters<typeof K8sBridge>[0]["cowork"],
      getMainWindow: () => null,
      powerMonitor: { on: () => undefined, removeListener: () => undefined },
    });

    const res = await bridge.sendToCoworkDiagnosis({
      clusterId: "cl-1",
      gvr: "apps/v1/deployments",
      kind: "Deployment",
      name: "web",
      namespace: "apps",
    });

    expect(res.ok).toBe(true);
    const podListCall = listCalls.find((c) => c.gvr === "v1/pods");
    expect(podListCall).toEqual({
      clusterId: "cl-1",
      gvr: "v1/pods",
      namespaces: ["apps"],
      labelSelector: "app=web,tier=frontend",
    });

    // Should select only the first 3 unhealthy pods (not web-healthy or web-bad-4)
    expect(podLogCalls.map((c) => c.pod)).toEqual([
      "web-bad-1",
      "web-bad-2",
      "web-bad-3",
    ]);
    for (const call of podLogCalls) {
      expect(call.opts).toMatchObject({ tailLines: 60, previous: true });
    }
    const depSnapPath = sentMessages[0].attachments?.[0] ?? "";
    expect(depSnapPath).toMatch(/^uploads\/\.context\/diag-k8s-[0-9a-f-]+\.json$/);
    const depSnapRaw = fs.readFileSync(
      path.join(depWorkspaceDir, ...depSnapPath.split("/")),
      "utf8",
    );
    const depSnap = JSON.parse(depSnapRaw) as {
      includedSections: Array<{ label: string }>;
      payload: { relatedPods: Array<{ name: string; logTail?: string }> };
    };
    DiagnosticContextAttachmentSchema.parse(depSnap);
    expect(
      depSnap.includedSections.some((s) => s.label.includes("关联子 Pod (3 个)")),
    ).toBe(true);
    expect(depSnap.payload.relatedPods.map((p) => p.name)).toEqual([
      "web-bad-1",
      "web-bad-2",
      "web-bad-3",
    ]);
    expect(depSnap.payload.relatedPods[0]?.logTail).toContain("crash in web-bad-1");
    expect(depSnapRaw).not.toContain("web-healthy");
  });

  it("collects previous=true crash logs for summary-only restarting child Pods without .raw", async () => {
    const sumWorkspaceDir = mkTempWorkspace();
    const sentMessages: Array<{ text: string; attachments?: string[] }> = [];
    const podLogCalls: Array<{ pod: string; opts?: K8sPodLogsRequest }> = [];

    const deployItem: K8sCompactItem = {
      uid: "dep-summary",
      name: "api",
      namespace: "prod",
      kind: "Deployment",
      apiVersion: "apps/v1",
      gvr: "apps/v1/deployments",
      creationTimestamp: "2026-12-15T12:00:00Z",
      labels: {},
      annotations: {},
      status: "Degraded",
      summary: {},
      warnings: [],
      raw: {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata: { name: "api", namespace: "prod" },
        spec: {
          selector: { matchLabels: { app: "api" } },
        },
      },
    };

    const summaryOnlyRestartingPod: K8sCompactItem = {
      uid: "pod-sum-1",
      name: "api-restarting-0",
      namespace: "prod",
      kind: "Pod",
      apiVersion: "v1",
      gvr: "v1/pods",
      creationTimestamp: "2026-12-15T12:00:00Z",
      labels: { app: "api" },
      annotations: {},
      status: "Running",
      summary: {
        restarting: true,
        restarts: 4,
        containers: ["api-server"],
        phase: "Running",
      },
      warnings: [],
    };

    const summaryOnlyHealthyPod: K8sCompactItem = {
      uid: "pod-sum-2",
      name: "api-healthy-0",
      namespace: "prod",
      kind: "Pod",
      apiVersion: "v1",
      gvr: "v1/pods",
      creationTimestamp: "2026-12-15T12:00:00Z",
      labels: { app: "api" },
      annotations: {},
      status: "Running",
      summary: {
        restarting: false,
        restarts: 0,
        containers: ["api-server"],
        phase: "Running",
        ready: "1/1",
      },
      warnings: [],
    };

    const bridge = new K8sBridge({
      opsDaemon: {
        onK8sStateEvent: () => () => undefined,
        reestablishK8s: async () => ({ ok: true }),
        getK8sResource: vi.fn(async () => deployItem),
        listK8sResources: vi.fn(async (req: K8sListResourcesRequest) => {
          if (req.gvr === "v1/pods") {
            return [summaryOnlyHealthyPod, summaryOnlyRestartingPod];
          }
          return [];
        }),
        getK8sPodLogs: vi.fn(
          async (
            _clusterId: string,
            _ns: string,
            pod: string,
            opts?: K8sPodLogsRequest,
          ) => {
            podLogCalls.push({ pod, opts });
            return {
              entries: [
                {
                  tsMs: 1700000000000,
                  container: opts?.container ?? "api-server",
                  line: "panic: nil pointer dereference",
                },
              ],
            };
          },
        ),
      } as unknown as ConstructorParameters<typeof K8sBridge>[0]["opsDaemon"],
      cowork: {
        getSession: () => null,
        createSession: vi.fn(async (r: { title?: string }) =>
          makeSession("diag-sum", r.title ?? "Diag", sumWorkspaceDir),
        ),
        sendMessage: vi.fn(
          async (msg: { text: string; attachments?: string[] }) => {
            sentMessages.push(msg);
            return { ok: true };
          },
        ),
      } as unknown as ConstructorParameters<typeof K8sBridge>[0]["cowork"],
      getMainWindow: () => null,
      powerMonitor: { on: () => undefined, removeListener: () => undefined },
    });

    const res = await bridge.sendToCoworkDiagnosis({
      clusterId: "cl-1",
      gvr: "apps/v1/deployments",
      kind: "Deployment",
      name: "api",
      namespace: "prod",
    });

    expect(res.ok).toBe(true);
    expect(podLogCalls).toEqual([
      {
        pod: "api-restarting-0",
        opts: {
          container: "api-server",
          tailLines: 60,
          previous: true,
        },
      },
    ]);
    const sumSnapPath = sentMessages[0].attachments?.[0] ?? "";
    expect(sumSnapPath).toMatch(/^uploads\/\.context\/diag-k8s-[0-9a-f-]+\.json$/);
    const sumSnapRaw = fs.readFileSync(
      path.join(sumWorkspaceDir, ...sumSnapPath.split("/")),
      "utf8",
    );
    const sumSnap = JSON.parse(sumSnapRaw) as {
      payload: {
        relatedPods: Array<{ name: string; restarts: number; logTail?: string }>;
      };
    };
    DiagnosticContextAttachmentSchema.parse(sumSnap);
    expect(sumSnap.payload.relatedPods).toHaveLength(1);
    expect(sumSnap.payload.relatedPods[0]).toMatchObject({
      name: "api-restarting-0",
      restarts: 4,
    });
    expect(sumSnap.payload.relatedPods[0]?.logTail).toContain(
      "panic: nil pointer dereference",
    );
    expect(sumSnapRaw).not.toContain("api-healthy-0");
  });
});
