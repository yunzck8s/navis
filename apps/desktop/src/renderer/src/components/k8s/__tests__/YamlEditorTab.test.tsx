// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { K8sCompactItem } from "@navis/ipc-contract";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let currentModelValue = "";
let contentChangeListeners: Array<() => void> = [];
const mockSetValue = vi.fn((next: string) => {
  currentModelValue = next;
});
const mockGetValue = vi.fn(() => currentModelValue);
const mockCreateEditor = vi.fn(
  (
    _el: HTMLElement,
    opts: { model: { getValue: () => string; setValue: (v: string) => void } },
  ) => ({
    getValue: () => opts.model.getValue(),
    setValue: (v: string) => opts.model.setValue(v),
    onDidChangeModelContent: vi.fn((cb: () => void) => {
      contentChangeListeners.push(cb);
      return { dispose: vi.fn() };
    }),
    addCommand: vi.fn(),
    dispose: vi.fn(),
  }),
);
const mockCreateModel = vi.fn((initial: string) => {
  currentModelValue = initial;
  return {
    getValue: mockGetValue,
    setValue: mockSetValue,
    dispose: vi.fn(),
  };
});

vi.mock("monaco-editor", () => ({
  KeyMod: { CtrlCmd: 2048 },
  KeyCode: { KeyS: 49 },
  editor: {
    createModel: mockCreateModel,
    create: mockCreateEditor,
    createDiffEditor: vi.fn(),
  },
}));

import { navisToast } from "../../../lib/feedback/toast";
import { useK8sStore } from "../../../store/useK8sStore";
import { NavisToaster } from "../../ui/NavisToaster";
import { K8sBottomDock } from "../K8sBottomDock";
import { YamlEditorTab } from "../YamlEditorTab";

describe("YamlEditorTab & K8sBottomDock", () => {
  let origNavis: unknown;

  beforeEach(() => {
    currentModelValue = "";
    contentChangeListeners = [];
    mockSetValue.mockClear();
    mockGetValue.mockClear();
    mockCreateEditor.mockClear();
    mockCreateModel.mockClear();
    navisToast.dismiss();
    useK8sStore.setState({
      clusters: [],
      dockTabs: [],
      activeDockTabId: null,
      dockCollapsed: true,
      dockHeight: 280,
      detachedDockTabIds: [],
    });
    origNavis = (window as unknown as { navis?: unknown }).navis;
  });

  afterEach(() => {
    act(() => {
      navisToast.dismiss();
    });
    cleanup();
    (window as unknown as { navis?: unknown }).navis = origNavis;
    vi.restoreAllMocks();
  });

  it("syncs asynchronously fetched YAML into an already-mounted Monaco model", async () => {
    let resolveFetch!: (item: K8sCompactItem | null) => void;
    const getResourceMock = vi.fn(
      () =>
        new Promise<K8sCompactItem | null>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: getResourceMock,
        previewApplyDiff: vi.fn(),
        applyYaml: vi.fn(),
      },
    };

    render(
      <YamlEditorTab
        tabId="yaml-cm-1"
        clusterId="cls-1"
        gvr="v1/configmaps"
        namespace="default"
        name="app-config"
        kind="ConfigMap"
        apiVersion="v1"
      />,
    );

    // Wait for Monaco editor & model to mount while getResource is still pending
    await waitFor(() => {
      expect(mockCreateEditor).toHaveBeenCalledTimes(1);
    });
    expect(currentModelValue).toBe("");

    // Now resolve the async getResource fetch
    resolveFetch({
      uid: "cm-uid-1",
      gvr: "v1/configmaps",
      apiVersion: "v1",
      kind: "ConfigMap",
      name: "app-config",
      namespace: "default",
      creationTimestamp: "2026-12-15T00:00:00Z",
      labels: {},
      annotations: {},
      status: "Active",
      warnings: [],
      summary: {},
      raw: {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "app-config", namespace: "default" },
        data: { APP_MODE: "production" },
      },
    });

    await waitFor(() => {
      expect(currentModelValue).toContain("APP_MODE: production");
    });
    expect(mockSetValue).toHaveBeenCalledWith(
      expect.stringContaining("APP_MODE: production"),
    );
    expect(screen.getByText("ConfigMap/app-config")).toBeInTheDocument();
    expect(screen.getByText("ns:default")).toBeInTheDocument();
  });

  it("gates Apply behind ConfirmDialog, emits semantic Toast, and triggers Diff on Ctrl+S", async () => {
    const applyYaml = vi.fn().mockResolvedValue({
      ok: true,
      appliedResources: [{ kind: "ConfigMap", name: "app-config", action: "updated" }],
    });
    const previewApplyDiff = vi.fn().mockResolvedValue({
      kind: "ConfigMap",
      name: "app-config",
      beforeYaml: "data:\n  A: '1'",
      afterYaml: "data:\n  A: '2'",
      conflicts: [],
      warnings: [],
      isNewResource: false,
    });

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: vi.fn(),
        previewApplyDiff,
        applyYaml,
      },
    };

    const { container } = render(
      <>
        <YamlEditorTab
          tabId="yaml-cm-2"
          clusterId="cls-1"
          gvr="v1/configmaps"
          namespace="default"
          name="app-config"
          kind="ConfigMap"
          apiVersion="v1"
          initialYaml={"apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\n"}
        />
        <NavisToaster />
      </>,
    );

    // Ctrl+S triggers SSA Dry-Run Preview Diff
    fireEvent.keyDown(container.firstElementChild!, {
      key: "s",
      ctrlKey: true,
    });
    await waitFor(() => {
      expect(previewApplyDiff).toHaveBeenCalledTimes(1);
    });
    expect(
      await screen.findByText(/SSA Dry-Run Diff · ConfigMap\/app-config/),
    ).toBeInTheDocument();

    // Wait a tick for modal keydown effect to attach, then close via Escape
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(
        screen.queryByText(/SSA Dry-Run Diff · ConfigMap\/app-config/),
      ).not.toBeInTheDocument();
    });

    // Clicking Apply opens L2 ConfirmDialog without calling applyYaml yet
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(applyYaml).not.toHaveBeenCalled();
    expect(screen.getByText("确认应用 YAML 变更")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "确认 Apply" }));
    await waitFor(() => {
      expect(applyYaml).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      const toastList = document.querySelector<HTMLElement>(
        "[data-sonner-toaster]",
      );
      expect(toastList).not.toBeNull();
      expect(toastList?.textContent).toContain("YAML 应用成功");
    });
  });

  it("K8sBottomDock preserves mounted tab state across collapse and updates --navis-toast-bottom", async () => {
    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: vi.fn(),
        previewApplyDiff: vi.fn(),
        applyYaml: vi.fn(),
      },
    };

    useK8sStore.getState().openDockTab({
      id: "dock-yaml-1",
      type: "yaml-editor",
      clusterId: "cls-1",
      title: "Create ConfigMap",
      gvr: "v1/configmaps",
      isNewResource: true,
      initialYaml: "apiVersion: v1\nkind: ConfigMap\n",
    });

    render(<K8sBottomDock />);

    await waitFor(() => {
      expect(mockCreateEditor).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId("k8s-dock-body")).not.toHaveClass("hidden");
    expect(
      document.documentElement.style.getPropertyValue("--navis-toast-bottom"),
    ).toBe("296px");

    // Collapse dock -> body remains mounted in DOM (hidden class), Monaco NOT recreated on expand
    fireEvent.click(screen.getByLabelText("折叠 Bottom Dock"));
    expect(screen.getByTestId("k8s-dock-body")).toBeInTheDocument();
    expect(screen.getByTestId("k8s-dock-body")).toHaveClass("hidden");
    expect(
      document.documentElement.style.getPropertyValue("--navis-toast-bottom"),
    ).toBe("52px");

    // Expand dock -> same mounted instance, createEditor still called only once
    fireEvent.click(screen.getByLabelText("展开 Bottom Dock"));
    expect(screen.getByTestId("k8s-dock-body")).not.toHaveClass("hidden");
    expect(mockCreateEditor).toHaveBeenCalledTimes(1);
  });

  it("loads existing v1/secrets with revealSecrets: true so Secret data is never redacted", async () => {
    const getResourceMock = vi.fn().mockResolvedValue({
      uid: "sec-uid-1",
      gvr: "v1/secrets",
      apiVersion: "v1",
      kind: "Secret",
      name: "db-creds",
      namespace: "prod",
      creationTimestamp: "2026-12-15T00:00:00Z",
      labels: {},
      annotations: {},
      status: "Active",
      warnings: [],
      summary: {},
      raw: {
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "db-creds", namespace: "prod" },
        type: "Opaque",
        data: { PASSWORD: "c3VwZXItc2VjcmV0" },
      },
    } satisfies K8sCompactItem);

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: getResourceMock,
        previewApplyDiff: vi.fn(),
        applyYaml: vi.fn(),
      },
    };

    render(
      <YamlEditorTab
        tabId="yaml-sec-1"
        clusterId="cls-1"
        gvr="v1/secrets"
        namespace="prod"
        name="db-creds"
      />,
    );

    await waitFor(() => {
      expect(getResourceMock).toHaveBeenCalledWith({
        clusterId: "cls-1",
        gvr: "v1/secrets",
        name: "db-creds",
        namespace: "prod",
        revealSecrets: true,
      });
    });

    await waitFor(() => {
      expect(currentModelValue).toContain("PASSWORD: c3VwZXItc2VjcmV0");
    });
    expect(currentModelValue).not.toContain("<REDACTED>");
  });

  it("switches Create YAML starter templates to StatefulSet while preserving namespace", async () => {
    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: vi.fn(),
        previewApplyDiff: vi.fn(),
        applyYaml: vi.fn(),
      },
    };

    render(
      <YamlEditorTab
        tabId="yaml-create-1"
        clusterId="cls-1"
        namespace="staging"
        isCreate
      />,
    );

    await waitFor(() => {
      expect(mockCreateEditor).toHaveBeenCalledTimes(1);
    });
    expect(currentModelValue).toContain("kind: Pod");
    expect(currentModelValue).toContain("namespace: staging");

    fireEvent.change(screen.getByLabelText("YAML 模板"), {
      target: { value: "statefulset" },
    });

    await waitFor(() => {
      expect(currentModelValue).toContain("kind: StatefulSet");
      expect(currentModelValue).toContain("apiVersion: apps/v1");
      expect(currentModelValue).toContain("namespace: staging");
    });
  });

  it("shows dirty indicator on K8sBottomDock tab and guards close with ConfirmDialog", async () => {
    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: vi.fn(),
        previewApplyDiff: vi.fn(),
        applyYaml: vi.fn(),
      },
    };

    useK8sStore.getState().openDockTab({
      id: "dock-yaml-dirty",
      type: "yaml-editor",
      clusterId: "cls-1",
      title: "YAML: ConfigMap/app-config",
      gvr: "v1/configmaps",
      namespace: "default",
      resourceName: "app-config",
      initialYaml: "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\n",
    });

    render(<K8sBottomDock />);

    await waitFor(() => {
      expect(mockCreateEditor).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.queryByTestId("dock-tab-dirty-dock-yaml-dirty"),
    ).not.toBeInTheDocument();

    // Simulate user editing YAML in Monaco
    act(() => {
      currentModelValue =
        "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\ndata:\n  KEY: val\n";
      for (const cb of contentChangeListeners) cb();
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("dock-tab-dirty-dock-yaml-dirty"),
      ).toBeInTheDocument();
      expect(
        useK8sStore.getState().dockTabs.find((t) => t.id === "dock-yaml-dirty")
          ?.dirty,
      ).toBe(true);
    });

    // Clicking close X intercepts with L1 ConfirmDialog instead of closing immediately
    fireEvent.click(screen.getByLabelText("关闭 YAML: ConfigMap/app-config"));
    expect(screen.getByText("存在未保存的 YAML 修改")).toBeInTheDocument();
    expect(
      screen.getByText("关闭后未应用的修改将丢失，确认关闭此标签页？"),
    ).toBeInTheDocument();
    expect(useK8sStore.getState().dockTabs).toHaveLength(1);

    // Confirming closes the tab
    fireEvent.click(screen.getByRole("button", { name: "确认关闭" }));
    await waitFor(() => {
      expect(useK8sStore.getState().dockTabs).toHaveLength(0);
    });
  });

  it("includes AI 诊断 action with yaml_conflict / mutation_error context on Apply and SSA Diff failure Toasts", async () => {
    const sendDiagnosisSpy = vi.fn(async () => ({
      ok: true,
      sessionId: "sess-diag-1",
    }));
    useK8sStore.setState({
      sendToCoworkDiagnosis: sendDiagnosisSpy,
    });

    const previewApplyDiff = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          'NAVIS_K8S_ERR:{"code":"FORBIDDEN","httpStatus":403,"message":"cannot dry-run"}',
        ),
      )
      .mockResolvedValueOnce({
        kind: "ConfigMap",
        name: "app-config",
        beforeYaml: "data:\n  A: '1'",
        afterYaml: "data:\n  A: '2'",
        unifiedDiff: "--- a\n+++ b\n- A: '1'\n+ A: '2'",
        conflicts: ["data.A managed by kubectl"],
        warnings: [],
        isNewResource: false,
      });

    const applyYaml = vi.fn().mockResolvedValue({
      ok: false,
      appliedResources: [],
      warnings: [],
      error:
        'NAVIS_K8S_ERR:{"code":"CONFLICT","httpStatus":409,"message":"Apply conflict on data.A"}',
    });

    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: vi.fn(),
        previewApplyDiff,
        applyYaml,
      },
    };

    render(
      <>
        <YamlEditorTab
          tabId="yaml-cm-err"
          clusterId="cls-1"
          gvr="v1/configmaps"
          namespace="default"
          name="app-config"
          kind="ConfigMap"
          apiVersion="v1"
          initialYaml={"apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\n"}
        />
        <NavisToaster />
      </>,
    );

    // 1. SSA Diff failure Toast includes AI 诊断 with triggerSource: "mutation_error"
    fireEvent.click(
      screen.getByRole("button", { name: /Preview Diff \(SSA Dry-Run\)/ }),
    );
    const toastList = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-sonner-toaster]");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const diffDiagnoseBtn = await waitFor(() => {
      const btn = toastList.querySelector<HTMLButtonElement>(
        '[data-sonner-toast][data-type="error"] button[data-button]',
      );
      expect(btn?.textContent).toContain("AI 诊断");
      return btn as HTMLButtonElement;
    });
    fireEvent.click(diffDiagnoseBtn);
    expect(sendDiagnosisSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerSource: "mutation_error",
        failedOperation: expect.objectContaining({
          action: "apply_yaml",
          errorCode: "FORBIDDEN",
        }),
      }),
    );

    act(() => {
      navisToast.dismiss();
    });
    sendDiagnosisSpy.mockClear();

    // 2. Preview Diff succeeds with conflicts + unifiedDiff, then Apply fails with CONFLICT
    fireEvent.click(
      screen.getByRole("button", { name: /Preview Diff \(SSA Dry-Run\)/ }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "确认并 Apply" }),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "确认并 Apply" }));
    const applyDiagnoseBtn = await waitFor(() => {
      const cards = Array.from(
        toastList.querySelectorAll<HTMLElement>(
          '[data-sonner-toast][data-type="error"]',
        ),
      );
      const conflictCard = cards.find((c) =>
        c.textContent?.includes("Apply conflict on data.A"),
      );
      expect(conflictCard).toBeDefined();
      const btn = conflictCard?.querySelector<HTMLButtonElement>(
        "button[data-button]",
      );
      expect(btn?.textContent).toContain("AI 诊断");
      return btn as HTMLButtonElement;
    });
    fireEvent.click(applyDiagnoseBtn);
    expect(sendDiagnosisSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        triggerSource: "yaml_conflict",
        failedOperation: expect.objectContaining({
          action: "apply_yaml",
          errorCode: "CONFLICT",
          errorMessage: expect.stringContaining("Apply conflict on data.A"),
          conflicts: ["data.A managed by kubectl"],
          ssaDiff: "--- a\n+++ b\n- A: '1'\n+ A: '2'",
        }),
      }),
    );
  });

  it("resets --navis-toast-bottom to 20px when K8sBottomDock visible={false}", async () => {
    (window as unknown as { navis: unknown }).navis = {
      k8s: {
        getResource: vi.fn(),
        previewApplyDiff: vi.fn(),
        applyYaml: vi.fn(),
      },
    };

    useK8sStore.getState().openDockTab({
      id: "dock-yaml-hidden",
      type: "yaml-editor",
      clusterId: "cls-1",
      title: "Create ConfigMap",
      gvr: "v1/configmaps",
      isNewResource: true,
      initialYaml: "apiVersion: v1\nkind: ConfigMap\n",
    });

    const { rerender } = render(<K8sBottomDock visible />);
    await waitFor(() => {
      expect(mockCreateEditor).toHaveBeenCalledTimes(1);
    });
    expect(
      document.documentElement.style.getPropertyValue("--navis-toast-bottom"),
    ).toBe("296px");

    rerender(<K8sBottomDock visible={false} />);
    expect(
      document.documentElement.style.getPropertyValue("--navis-toast-bottom"),
    ).toBe("20px");
  });
});
