// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("monaco-editor", () => {
  let value = "";
  const model = {
    getValue: () => value,
    setValue: (v: string) => {
      value = v;
    },
    dispose: vi.fn(),
  };
  return {
    KeyMod: { CtrlCmd: 2048 },
    KeyCode: { KeyS: 49 },
    editor: {
      createModel: vi.fn((initial: string) => {
        value = initial;
        return model;
      }),
      create: vi.fn(() => ({
        getModel: () => model,
        onDidChangeModelContent: vi.fn(() => ({ dispose: vi.fn() })),
        addCommand: vi.fn(),
        layout: vi.fn(),
        dispose: vi.fn(),
      })),
      createDiffEditor: vi.fn(() => ({
        setModel: vi.fn(),
        dispose: vi.fn(),
      })),
    },
  };
});

import { YamlEditorTab } from "../src/renderer/src/components/k8s/YamlEditorTab";
import { NavisToaster } from "../src/renderer/src/components/ui/NavisToaster";
import { navisToast } from "../src/renderer/src/lib/feedback/toast";
import { useAppStore } from "../src/renderer/src/store/useAppStore";
import { useK8sStore } from "../src/renderer/src/store/useK8sStore";
import {
  resetSshStoreForTests,
  useSshStore,
} from "../src/renderer/src/store/useSshStore";

async function findToastList(): Promise<HTMLElement> {
  return waitFor(() => {
    const list = document.querySelector<HTMLElement>("[data-sonner-toaster]");
    expect(list).not.toBeNull();
    return list as HTMLElement;
  });
}

describe("NavisToaster real DOM integration (sonner@2.0.8 · R12)", () => {
  afterEach(() => {
    act(() => {
      navisToast.dismiss();
    });
    cleanup();
    vi.useRealTimers();
  });

  it("renders unnamed global <Toaster /> and announces error via separate role='alert' assertive region without success overwriting it", async () => {
    render(<NavisToaster />);

    act(() => {
      navisToast.success("缓存已刷新", { id: "navis:test:ok" });
    });

    const toastList = await findToastList();
    expect(toastList).toBe(screen.getByRole("list"));
    // R12: single unnamed global Toaster must NOT carry an id attribute
    expect(toastList).not.toHaveAttribute("id");
    expect(await within(toastList).findByText("缓存已刷新")).toBeInTheDocument();

    const alertRegion = screen.getByRole("alert");
    expect(alertRegion).toBe(screen.getByTestId("navis-toast-assertive-live"));
    expect(alertRegion).toHaveAttribute("aria-live", "assertive");
    expect(alertRegion).toHaveAttribute("aria-atomic", "true");
    expect(alertRegion).toHaveTextContent("");

    act(() => {
      navisToast.error("YAML 应用失败", {
        id: "navis:k8s:apply:dev:api",
        description: "spec.replicas 必须为非负整数",
      });
    });

    expect(
      await within(toastList).findByText("YAML 应用失败"),
    ).toBeInTheDocument();
    expect(
      within(toastList).getByText("spec.replicas 必须为非负整数"),
    ).toBeInTheDocument();
    const errorCard = within(toastList)
      .getByText("YAML 应用失败")
      .closest("[data-sonner-toast]");
    expect(errorCard).toHaveAttribute("data-type", "error");
    expect(alertRegion).toHaveTextContent(
      "YAML 应用失败：spec.replicas 必须为非负整数",
    );

    // Subsequent success toast must NOT overwrite the assertive error announcement
    act(() => {
      navisToast.success("配置同步完成", { id: "navis:test:ok-2" });
    });
    expect(
      await within(toastList).findByText("配置同步完成"),
    ).toBeInTheDocument();
    expect(alertRegion).toHaveTextContent(
      "YAML 应用失败：spec.replicas 必须为非负整数",
    );
  });

  it("transitions loading -> success in-place by shared per-toast id via navisToast.runAsync", async () => {
    render(<NavisToaster />);
    let resolveTask!: (v: string) => void;
    const pending = navisToast.runAsync(
      "navis:k8s:apply:dev:web",
      "正在应用 Deployment/web…",
      () =>
        new Promise<string>((r) => {
          resolveTask = r;
        }),
      {
        onSuccess: (name) => ({ title: `已应用 ${name}` }),
        onError: () => ({ title: "应用失败" }),
      },
    );

    const toastList = await findToastList();
    expect(
      await within(toastList).findByText("正在应用 Deployment/web…"),
    ).toBeInTheDocument();

    await act(async () => {
      resolveTask("web");
      await pending;
    });

    expect(await within(toastList).findByText("已应用 web")).toBeInTheDocument();
    await waitFor(() => {
      expect(
        within(toastList).queryByText("正在应用 Deployment/web…"),
      ).not.toBeInTheDocument();
    });
  });

  it("preserves persistent error after 10s fake timers, full description, assertive alert, and single-shot 'AI 诊断' on K8s Apply failure", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const onDiagnose = vi.fn();
    render(<NavisToaster />);

    let rejectApply!: (err: Error) => void;
    const pending = navisToast.runAsync(
      "navis:k8s:apply:cls-1:app-config",
      "正在应用 ConfigMap/app-config…",
      () =>
        new Promise<void>((_, rej) => {
          rejectApply = rej;
        }),
      {
        onSuccess: () => ({ title: "YAML 应用成功" }),
        onError: (err) => ({
          title: "YAML 应用冲突 (409)",
          opts: {
            description:
              err instanceof Error ? err.message : "Apply conflict on data.A",
            action: {
              label: "AI 诊断",
              onClick: () =>
                onDiagnose({
                  triggerSource: "yaml_conflict",
                  errorCode: "CONFLICT",
                }),
            },
          },
        }),
      },
    );

    const toastList = await findToastList();
    expect(
      await within(toastList).findByText("正在应用 ConfigMap/app-config…"),
    ).toBeInTheDocument();

    await act(async () => {
      rejectApply(new Error("Apply conflict on data.A"));
      await pending.catch(() => undefined);
    });

    // Scoped inside toastList to avoid colliding with separate role="alert" live region
    expect(
      await within(toastList).findByText("YAML 应用冲突 (409)"),
    ).toBeInTheDocument();
    expect(
      within(toastList).getByText("Apply conflict on data.A"),
    ).toBeInTheDocument();

    // Advance fake timers by 10s: persistent error (duration: Infinity) must remain visible
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(
      within(toastList).getByText("YAML 应用冲突 (409)"),
    ).toBeInTheDocument();
    expect(
      within(toastList).getByText("Apply conflict on data.A"),
    ).toBeInTheDocument();

    // Assert Navis-owned assertive live region independently
    const assertiveRegion = screen.getByTestId("navis-toast-assertive-live");
    expect(assertiveRegion).toHaveAttribute("role", "alert");
    expect(assertiveRegion).toHaveAttribute("aria-live", "assertive");
    expect(assertiveRegion).toHaveTextContent(
      "YAML 应用冲突 (409)：Apply conflict on data.A",
    );

    // Double-clicking "AI 诊断" fires exactly once (single-shot wrapAction guard)
    const diagnoseBtn = await within(toastList).findByRole("button", {
      name: "AI 诊断",
    });
    fireEvent.click(diagnoseBtn);
    fireEvent.click(diagnoseBtn);
    expect(onDiagnose).toHaveBeenCalledTimes(1);
    expect(onDiagnose).toHaveBeenCalledWith({
      triggerSource: "yaml_conflict",
      errorCode: "CONFLICT",
    });
  });

  it("preserves rich error description, persistent duration, assertive alert, and single-shot action in navisToast.promise", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<NavisToaster />);
    const onDiagnose = vi.fn();
    let rejectTask!: (err: Error) => void;

    const pending = navisToast.promise(
      () =>
        new Promise<void>((_, rej) => {
          rejectTask = rej;
        }),
      {
        id: "navis:k8s:op:prod:worker",
        loading: "正在排空节点 worker-01…",
        success: "排空完成",
        error: (err) => ({
          title: "节点排空被 PDB 阻塞",
          description: err instanceof Error ? err.message : String(err),
          action: { label: "AI 诊断", onClick: () => onDiagnose("PDB_BLOCKED") },
        }),
      },
    );

    const toastList = await findToastList();
    expect(
      await within(toastList).findByText("正在排空节点 worker-01…"),
    ).toBeInTheDocument();

    await act(async () => {
      rejectTask(new Error("PDB_BLOCKED (429)"));
      await pending.unwrap().catch(() => undefined);
    });

    expect(
      await within(toastList).findByText("节点排空被 PDB 阻塞"),
    ).toBeInTheDocument();
    expect(within(toastList).getByText("PDB_BLOCKED (429)")).toBeInTheDocument();

    // Advance 10s to verify error branch from navisToast.promise defaults to Infinity
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(
      within(toastList).getByText("节点排空被 PDB 阻塞"),
    ).toBeInTheDocument();

    expect(screen.getByRole("alert")).toHaveTextContent(
      "节点排空被 PDB 阻塞：PDB_BLOCKED (429)",
    );

    const diagnoseBtn = await within(toastList).findByRole("button", {
      name: "AI 诊断",
    });
    fireEvent.click(diagnoseBtn);
    fireEvent.click(diagnoseBtn);
    expect(onDiagnose).toHaveBeenCalledTimes(1);
    expect(onDiagnose).toHaveBeenCalledWith("PDB_BLOCKED");
  });

  it("collapses expanded <ol> list and restores focus on Escape after pure Alt+T while keeping both persistent error toasts intact", async () => {
    const windowEscSpy = vi.fn();
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEscSpy();
    };
    window.addEventListener("keydown", onWinKeyDown);

    try {
      render(
        <>
          <button type="button" data-testid="origin-trigger-list">
            触发按钮
          </button>
          <NavisToaster />
        </>,
      );

      const trigger = screen.getByTestId("origin-trigger-list");
      trigger.focus();
      expect(document.activeElement).toBe(trigger);

      act(() => {
        navisToast.error("常驻错误一", {
          id: "navis:test:list-err-1",
          description: "列表聚焦测试一",
        });
        navisToast.error("常驻错误二", {
          id: "navis:test:list-err-2",
          description: "列表聚焦测试二",
        });
      });

      const toastList = await findToastList();
      expect(
        await within(toastList).findByText("常驻错误一"),
      ).toBeInTheDocument();
      expect(
        await within(toastList).findByText("常驻错误二"),
      ).toBeInTheDocument();
      expect(
        toastList.querySelectorAll("[data-sonner-toast]"),
      ).toHaveLength(2);

      // Pure Alt+T dispatch ONLY — zero manual toastList.focus() or fake focusIn
      act(() => {
        fireEvent.keyDown(document, { key: "t", code: "KeyT", altKey: true });
      });

      await waitFor(() => {
        expect(document.activeElement).toBe(toastList);
        const expandedCards = Array.from(
          toastList.querySelectorAll("[data-sonner-toast]"),
        );
        expect(expandedCards).toHaveLength(2);
        const isExpanded =
          toastList.getAttribute("data-expanded") === "true" ||
          expandedCards.every(
            (c) => c.getAttribute("data-expanded") === "true",
          );
        expect(isExpanded).toBe(true);
      });

      // Press Esc on focused <ol>: collapse list & restore focus, 0 toasts dismissed
      act(() => {
        fireEvent.keyDown(toastList, { key: "Escape", code: "Escape" });
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 450));
      });

      const remainingCards = toastList.querySelectorAll("[data-sonner-toast]");
      expect(remainingCards).toHaveLength(2);
      expect(within(toastList).getByText("常驻错误一")).toBeInTheDocument();
      expect(within(toastList).getByText("常驻错误二")).toBeInTheDocument();
      for (const card of remainingCards) {
        expect(card).toHaveAttribute("data-expanded", "false");
      }
      expect(windowEscSpy).toHaveBeenCalledTimes(0);
      expect(document.activeElement).toBe(trigger);
    } finally {
      window.removeEventListener("keydown", onWinKeyDown);
    }
  });

  it("dismisses only the focused toast card on Escape (leaving 1 of 2), blocks window Esc, and restores previous focus", async () => {
    const windowEscSpy = vi.fn();
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEscSpy();
    };
    window.addEventListener("keydown", onWinKeyDown);

    try {
      render(
        <>
          <button type="button" data-testid="origin-trigger">
            触发按钮
          </button>
          <NavisToaster />
        </>,
      );

      const trigger = screen.getByTestId("origin-trigger");
      trigger.focus();
      expect(document.activeElement).toBe(trigger);

      act(() => {
        navisToast.error("连接已断开（节点一）", {
          id: "navis:ssh:conn:prod-01",
          action: { label: "重新连接一", onClick: vi.fn() },
        });
        navisToast.error("连接已断开（节点二）", {
          id: "navis:ssh:conn:prod-02",
          action: { label: "重新连接二", onClick: vi.fn() },
        });
      });

      const toastList = await findToastList();
      expect(
        await within(toastList).findByText("连接已断开（节点一）"),
      ).toBeInTheDocument();
      expect(
        await within(toastList).findByText("连接已断开（节点二）"),
      ).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "连接已断开（节点二）",
      );

      const actionBtn1 = await within(toastList).findByRole("button", {
        name: "重新连接一",
      });
      fireEvent.focusIn(actionBtn1, { relatedTarget: trigger });
      actionBtn1.focus();

      fireEvent.keyDown(actionBtn1, { key: "Escape", code: "Escape" });

      expect(windowEscSpy).toHaveBeenCalledTimes(0);
      await waitFor(() => {
        expect(
          toastList.querySelectorAll("[data-sonner-toast]"),
        ).toHaveLength(1);
        expect(
          within(toastList).queryByText("连接已断开（节点一）"),
        ).not.toBeInTheDocument();
        expect(
          within(toastList).getByText("连接已断开（节点二）"),
        ).toBeInTheDocument();
        expect(document.activeElement).toBe(trigger);
      });
    } finally {
      window.removeEventListener("keydown", onWinKeyDown);
    }
  });

  it("preserves persistent Error A when pressing Escape on Loading B during Error C's exit animation overlap (R12)", async () => {
    const windowEscSpy = vi.fn();
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") windowEscSpy();
    };
    window.addEventListener("keydown", onWinKeyDown);

    try {
      render(
        <>
          <button type="button" data-testid="origin-trigger-overlap">
            触发按钮
          </button>
          <NavisToaster />
        </>,
      );

      const trigger = screen.getByTestId("origin-trigger-overlap");
      trigger.focus();
      expect(document.activeElement).toBe(trigger);

      act(() => {
        navisToast.error("Error A: 节点不可达", { id: "navis:test:overlap-a" });
        navisToast.loading("Loading B: 正在同步配置", {
          id: "navis:test:overlap-b",
        });
        navisToast.error("Error C: 证书即将过期", {
          id: "navis:test:overlap-c",
        });
      });

      const toastList = await findToastList();
      expect(
        await within(toastList).findByText("Error A: 节点不可达"),
      ).toBeInTheDocument();
      expect(
        await within(toastList).findByText("Loading B: 正在同步配置"),
      ).toBeInTheDocument();
      expect(
        await within(toastList).findByText("Error C: 证书即将过期"),
      ).toBeInTheDocument();

      // Dismiss C and enter Sonner 2.0.8's 200ms exit animation overlap window
      // (C is removed from active toasts & marked data-removed="true", yet remains in DOM)
      act(() => {
        navisToast.dismiss("navis:test:overlap-c");
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      await waitFor(() => {
        const cardC = Array.from(
          toastList.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
        ).find((c) => c.textContent?.includes("Error C: 证书即将过期"));
        expect(cardC).toBeDefined();
        expect(cardC).toHaveAttribute("data-removed", "true");
      });

      const midCards = Array.from(
        toastList.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
      );
      const cardB = midCards.find((c) =>
        c.textContent?.includes("Loading B: 正在同步配置"),
      );
      expect(cardB).toBeDefined();
      expect(cardB?.querySelector("[data-close-button]")).toBeNull();

      // Focus Loading B (no close button, no data-toast-id) and press Esc
      act(() => {
        cardB?.focus();
      });
      expect(document.activeElement).toBe(cardB);

      act(() => {
        fireEvent.keyDown(cardB as HTMLElement, {
          key: "Escape",
          code: "Escape",
        });
      });

      // Wait for Error C's 200ms unmount to finish, then assert Error A survived completely intact
      await waitFor(() => {
        expect(
          within(toastList).queryByText("Error C: 证书即将过期"),
        ).not.toBeInTheDocument();
        expect(document.activeElement).toBe(trigger);
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 250));
      });

      const finalCards = Array.from(
        toastList.querySelectorAll<HTMLElement>("[data-sonner-toast]"),
      );
      const cardA = finalCards.find((c) =>
        c.textContent?.includes("Error A: 节点不可达"),
      );
      expect(cardA).toBeDefined();
      expect(cardA).not.toHaveAttribute("data-removed", "true");
      expect(windowEscSpy).toHaveBeenCalledTimes(0);
      expect(document.activeElement).toBe(trigger);
    } finally {
      window.removeEventListener("keydown", onWinKeyDown);
    }
  });

  it("dismisses exact toast id when focused card carries explicit data-toast-id", async () => {
    render(
      <>
        <button type="button" data-testid="origin-trigger-explicit-id">
          触发按钮
        </button>
        <NavisToaster />
      </>,
    );

    const trigger = screen.getByTestId("origin-trigger-explicit-id");
    trigger.focus();

    act(() => {
      navisToast.error("显式 ID 卡片一", { id: "navis:test:explicit-1" });
      navisToast.error("显式 ID 卡片二", { id: "navis:test:explicit-2" });
    });

    const toastList = await findToastList();
    expect(
      await within(toastList).findByText("显式 ID 卡片一"),
    ).toBeInTheDocument();
    expect(
      await within(toastList).findByText("显式 ID 卡片二"),
    ).toBeInTheDocument();

    const card1 = within(toastList)
      .getByText("显式 ID 卡片一")
      .closest<HTMLElement>("[data-sonner-toast]");
    expect(card1).not.toBeNull();
    card1?.setAttribute("data-toast-id", "navis:test:explicit-1");

    act(() => {
      card1?.focus();
    });
    act(() => {
      fireEvent.keyDown(card1 as HTMLElement, {
        key: "Escape",
        code: "Escape",
      });
    });

    await waitFor(() => {
      expect(
        within(toastList).queryByText("显式 ID 卡片一"),
      ).not.toBeInTheDocument();
      expect(within(toastList).getByText("显式 ID 卡片二")).toBeInTheDocument();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("preserves persistent error, description, assertive alert, and single-shot 'AI 诊断' through real K8s YamlEditorTab Apply failure entry (P3-2)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const origNavis = (window as unknown as { navis?: unknown }).navis;
    const origSendDiag = useK8sStore.getState().sendToCoworkDiagnosis;
    const sendDiagnosisSpy = vi.fn(async () => ({
      ok: true,
      sessionId: "sess-diag-yaml-1",
    }));
    useK8sStore.setState({
      clusters: [],
      sendToCoworkDiagnosis: sendDiagnosisSpy,
    });

    const previewApplyDiff = vi.fn().mockResolvedValue({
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
      k8s: { getResource: vi.fn(), previewApplyDiff, applyYaml },
    };

    try {
      render(
        <>
          <NavisToaster />
          <YamlEditorTab
            tabId="yaml-cm-p3"
            clusterId="cls-1"
            gvr="v1/configmaps"
            namespace="default"
            name="app-config"
            kind="ConfigMap"
            apiVersion="v1"
            initialYaml={
              "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\n"
            }
          />
        </>,
      );

      fireEvent.click(
        screen.getByRole("button", { name: /Preview Diff \(SSA Dry-Run\)/ }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "确认并 Apply" }),
      );

      const toastList = await findToastList();
      expect(
        await within(toastList).findByText(/Apply conflict on data\.A/),
      ).toBeInTheDocument();

      // Persistent error (duration: Infinity) must survive 10s timer advance
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(
        within(toastList).getByText(/Apply conflict on data\.A/),
      ).toBeInTheDocument();

      // Independently assert Navis-owned role="alert" assertive region
      const assertiveRegion = screen.getByTestId("navis-toast-assertive-live");
      expect(assertiveRegion).toHaveAttribute("role", "alert");
      expect(assertiveRegion).toHaveAttribute("aria-live", "assertive");
      expect(assertiveRegion).toHaveTextContent(/Apply conflict on data\.A/);

      const diagnoseBtn = await within(toastList).findByRole("button", {
        name: "AI 诊断",
      });
      // Rapid double-click must execute strictly once (single-shot guard)
      fireEvent.click(diagnoseBtn);
      fireEvent.click(diagnoseBtn);
      expect(sendDiagnosisSpy).toHaveBeenCalledTimes(1);
      expect(sendDiagnosisSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerSource: "yaml_conflict",
          failedOperation: expect.objectContaining({
            action: "apply_yaml",
            errorCode: "CONFLICT",
          }),
        }),
      );
    } finally {
      useK8sStore.setState({ sendToCoworkDiagnosis: origSendDiag });
      (window as unknown as { navis?: unknown }).navis = origNavis;
    }
  });

  it("transitions useK8sStore executeResourceAction loading -> success/error in-place and deduplicates repeated triggers by semantic id", async () => {
    const origNavis = (window as unknown as { navis?: unknown }).navis;
    const origSendDiag = useK8sStore.getState().sendToCoworkDiagnosis;
    const sendDiagnosisSpy = vi.fn(async () => ({
      ok: true,
      sessionId: "sess-diag-drain-1",
    }));
    let resolveScale!: (res: { ok: boolean; message: string }) => void;
    const executeAction = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: boolean; message: string }>((resolve) => {
            resolveScale = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: boolean; message: string }>((resolve) => {
            resolve({ ok: true, message: "已扩缩 api-worker 至 6 副本" });
          }),
      )
      .mockRejectedValueOnce(
        new Error(
          'NAVIS_K8S_ERR:{"code":"PDB_BLOCKED","httpStatus":429,"message":"PDB blocks eviction on node-01"}',
        ),
      );

    (window as unknown as { navis: unknown }).navis = {
      k8s: { executeAction },
    };
    useK8sStore.setState({
      clusters: [],
      sendToCoworkDiagnosis: sendDiagnosisSpy,
    });

    try {
      render(<NavisToaster />);

      const scaleReq = {
        clusterId: "cls-prod",
        gvr: "apps/v1/deployments",
        namespace: "payments",
        name: "api-worker",
        action: "scale" as const,
        replicas: 6,
      };
      const scaleOpts = { kind: "Deployment", uid: "uid-api-worker" };

      const p1 = useK8sStore.getState().executeResourceAction(scaleReq, scaleOpts);
      const toastList = await findToastList();
      expect(
        await within(toastList).findByText("正在扩缩容 api-worker…"),
      ).toBeInTheDocument();
      expect(
        toastList.querySelectorAll("[data-sonner-toast]"),
      ).toHaveLength(1);

      // Trigger duplicate scale on same semantic id — must update in-place, never duplicate
      await act(async () => {
        await useK8sStore.getState().executeResourceAction(scaleReq, scaleOpts);
      });
      await act(async () => {
        resolveScale({ ok: true, message: "已扩缩 api-worker 至 6 副本" });
        await p1;
      });

      expect(
        await within(toastList).findByText("扩缩容成功"),
      ).toBeInTheDocument();
      expect(
        within(toastList).getByText("已扩缩 api-worker 至 6 副本"),
      ).toBeInTheDocument();
      expect(
        toastList.querySelectorAll("[data-sonner-toast]"),
      ).toHaveLength(1);
      // Success must not trigger assertive error region
      expect(screen.getByRole("alert")).toHaveTextContent("");

      // Trigger failing Drain action -> error toast + separate role="alert" + single-shot AI 诊断
      await act(async () => {
        await useK8sStore.getState().executeResourceAction(
          {
            clusterId: "cls-prod",
            gvr: "v1/nodes",
            name: "node-01",
            action: "drain",
          },
          { kind: "Node", uid: "uid-node-01" },
        );
      });

      expect(
        await within(toastList).findByText(/PDB blocks eviction on node-01/),
      ).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(
        /PDB blocks eviction on node-01/,
      );

      const diagBtn = await within(toastList).findByRole("button", {
        name: "AI 诊断",
      });
      fireEvent.click(diagBtn);
      fireEvent.click(diagBtn);
      expect(sendDiagnosisSpy).toHaveBeenCalledTimes(1);
      expect(sendDiagnosisSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          triggerSource: "mutation_error",
          failedOperation: expect.objectContaining({
            action: "drain",
            errorCode: "PDB_BLOCKED",
          }),
        }),
      );
    } finally {
      useK8sStore.setState({ sendToCoworkDiagnosis: origSendDiag });
      (window as unknown as { navis?: unknown }).navis = origNavis;
    }
  });

  it("deduplicates repeated SSH host connection transitions in-place via navis:ssh:conn:<hostId>", async () => {
    resetSshStoreForTests();
    const baseHost = {
      id: "host-prod-1",
      groupId: null,
      source: "manual" as const,
      title: "prod-web-01",
      host: "10.0.1.10",
      port: 22,
      username: "ops",
      authType: "private_key" as const,
      identityId: null,
      hasSecret: false,
      hasPassphrase: false,
      proxyJumpChain: [],
      disableProxy: false,
      forwardAgent: false,
      verifyHostKey: true,
      envTag: "prod" as const,
      favorite: false,
      options: {},
      note: "",
      status: "connected" as const,
      latencyMs: 12,
      lastConnectedAt: null,
      connectCount: 1,
      createdAt: "2026-12-17T00:00:00Z",
      updatedAt: "2026-12-17T00:00:00Z",
    };

    useSshStore.setState({
      hosts: [baseHost],
      hostStateById: { "host-prod-1": "connected" },
      openTabs: [
        {
          tabId: "tab-1",
          hostId: "host-prod-1",
          title: "prod-web-01",
          agentForwarded: false,
          status: "connected",
          createdAt: Date.now(),
        },
      ],
    });

    try {
      render(<NavisToaster />);

      act(() => {
        useSshStore.getState().applyHostStateEvent({
          type: "host.status",
          timestamp: "2026-12-17T00:01:00Z",
          host: { ...baseHost, status: "disconnected" },
        });
      });

      const toastList = await findToastList();
      expect(
        await within(toastList).findByText("SSH 连接已断开（prod-web-01）"),
      ).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "SSH 连接已断开（prod-web-01）",
      );
      expect(
        toastList.querySelectorAll("[data-sonner-toast]"),
      ).toHaveLength(1);

      // Reconnect updates the SAME semantic toast id in-place without stacking a second toast
      act(() => {
        useSshStore.getState().applyHostStateEvent({
          type: "host.status",
          timestamp: "2026-12-17T00:01:05Z",
          host: { ...baseHost, status: "connected" },
        });
      });

      expect(
        await within(toastList).findByText("SSH 已连接（prod-web-01）"),
      ).toBeInTheDocument();
      await waitFor(() => {
        expect(
          within(toastList).queryByText("SSH 连接已断开（prod-web-01）"),
        ).not.toBeInTheDocument();
        expect(
          toastList.querySelectorAll("[data-sonner-toast]"),
        ).toHaveLength(1);
      });
    } finally {
      resetSshStoreForTests();
    }
  });

  it("emits cross-workspace background approval warning and dismisses it when resolved (Scenario 18)", async () => {
    const prevView = useAppStore.getState().activeView;
    const prevSelectSession = useAppStore.getState().selectSession;
    const selectSessionSpy = vi.fn(async () => undefined);
    useAppStore.setState({
      activeView: "k8s",
      selectSession: selectSessionSpy,
    });

    try {
      render(<NavisToaster />);

      act(() => {
        useAppStore.getState().applyCoworkEvent({
          type: "approval.requested",
          sessionId: "sess-bg-99",
          timestamp: "2026-12-17T12:00:00Z",
          approval: {
            id: "appr-bg-1",
            sessionId: "sess-bg-99",
            toolCallId: "tc-bg-1",
            toolName: "k8s_patch",
            title: "执行 kubectl patch",
            summary: "Patch deployment/api",
            riskLevel: "high",
            status: "pending",
            createdAt: "2026-12-17T12:00:00Z",
          },
        } as never);
      });

      const toastList = await findToastList();
      expect(
        await within(toastList).findByText("后台任务等待审批：执行 kubectl patch"),
      ).toBeInTheDocument();
      expect(screen.getByRole("alert")).toHaveTextContent(
        "后台任务等待审批：执行 kubectl patch",
      );

      const handleBtn = await within(toastList).findByRole("button", {
        name: "立即处理",
      });
      fireEvent.click(handleBtn);
      expect(useAppStore.getState().activeView).toBe("cowork");
      expect(selectSessionSpy).toHaveBeenCalledWith("sess-bg-99");

      act(() => {
        useAppStore.getState().applyCoworkEvent({
          type: "approval.resolved",
          sessionId: "sess-bg-99",
          approvalId: "appr-bg-1",
          outcome: "approved",
          timestamp: "2026-12-17T12:00:05Z",
        } as never);
      });

      await waitFor(() => {
        expect(
          within(toastList).queryByText("后台任务等待审批：执行 kubectl patch"),
        ).not.toBeInTheDocument();
      });
    } finally {
      useAppStore.setState({
        activeView: prevView,
        selectSession: prevSelectSession,
      });
    }
  });
});
