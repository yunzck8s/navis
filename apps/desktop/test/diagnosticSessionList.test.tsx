// @vitest-environment jsdom
import type { CoworkSession } from "@navis/ipc-contract";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CoworkWorkspace } from "../src/renderer/src/components/CoworkWorkspace";
import { Sidebar } from "../src/renderer/src/components/Sidebar";
import { resetAllSessionChats } from "../src/renderer/src/lib/chat/sessionChatRegistry";
import { useAppStore } from "../src/renderer/src/store/useAppStore";
import { useK8sStore } from "../src/renderer/src/store/useK8sStore";
import { useSshStore } from "../src/renderer/src/store/useSshStore";

function mockSession(title: string, status: CoworkSession["status"]) {
  const session: CoworkSession = {
    id: "diagnosis", title, status, profileId: "profile", model: "model",
    permissionMode: "ask", executionMode: "local", pendingApprovals: 0,
    mountCount: 0, outputCount: 0, workspaceDir: "workspace",
    createdAt: "2026-12-17T10:00:00Z", updatedAt: "2026-12-17T10:00:00Z",
    mounts: [], uploads: [], outputs: [], timeline: [],
  };
  const sendToCoworkDiagnosis = async () => ({ ok: true, sessionId: session.id });
  Object.assign(window, { navis: {
    ssh: { sendToCoworkDiagnosis },
    k8s: { sendToCoworkDiagnosis },
    cowork: {
      getSession: async () => session,
      sendMessage: async () => ({ ok: true }),
      uploadPastedFile: async (file: { name: string }) => ({
        ...file, id: "image", relativePath: file.name, sizeBytes: 1,
      }),
    },
  } });
  return session;
}

afterEach(() => {
  cleanup();
  resetAllSessionChats();
  vi.unstubAllGlobals();
  useAppStore.setState(useAppStore.getInitialState());
  Reflect.deleteProperty(window, "navis");
});

it.each(["ssh", "k8s"])("shows the %s diagnosis once in recent tasks before the first reply", async (source) => {
  const session = mockSession(source === "ssh" ? "SSH 诊断: web" : "K8s 诊断: Pod/web", "running");
  const result = source === "ssh"
    ? await useSshStore.getState().sendToCoworkDiagnosis({ hostId: "web", includeMetricsSnapshot: true })
    : await useK8sStore.getState().sendToCoworkDiagnosis({ clusterId: "dev", kind: "Pod", name: "web" });
  expect(result.ok).toBe(true);
  expect(useAppStore.getState().activeSessionId).toBe(session.id);
  render(<Sidebar />);
  expect(screen.queryAllByText(session.title)).toHaveLength(1);
  expect(screen.getByLabelText("运行中")).toBeDefined();
  await act(() => useAppStore.getState().selectSession(session.id));
  expect(screen.queryAllByText(session.title)).toHaveLength(1);
});

it("keeps empty untitled drafts out of recent tasks", async () => {
  const session = mockSession("新任务", "idle");
  await useAppStore.getState().selectSession(session.id);
  expect(useAppStore.getState().sessions).toEqual([]);
});

it.each([
  ["请分析这个故障", "分析这个故障"],
  ["", "图片对话"],
])("lists a previously empty session on its first send (%s → %s)", async (text, title) => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const session = mockSession("新任务", "idle");
  useAppStore.setState({
    profiles: [{
      id: session.profileId, name: "Test", model: session.model,
      availableModels: [session.model], provider: "openai", track: "api-key",
      protocol: "openai-responses", baseUrl: "https://example.test/v1",
      authHeader: "bearer", hasApiKey: true, isPreset: false,
    }],
  });
  await useAppStore.getState().selectSession(session.id);
  const { container } = render(<><Sidebar /><CoworkWorkspace /></>);
  const sidebar = within(screen.getByTestId("app-sidebar"));
  expect(sidebar.queryByText(title)).toBeNull();
  const input = container.querySelector("textarea")!;
  if (text) {
    fireEvent.change(input, { target: { value: text } });
  } else {
    fireEvent.paste(input, {
      clipboardData: { files: [new File(["a"], "image.png", { type: "image/png" })] },
    });
    await screen.findByTestId("attachment-image-thumb-image.png");
  }
  await act(async () => {
    fireEvent.click(screen.getByTestId("cowork-send-btn"));
  });
  expect(sidebar.queryAllByText(title)).toHaveLength(1);
  expect(sidebar.getByLabelText("运行中")).toBeDefined();
  expect(useAppStore.getState().activeSession?.title).toBe(title);
});
