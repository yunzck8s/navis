// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getClusterEnvTag,
  isProdCluster,
} from "../../../lib/k8sTheme";
import { useToastStore } from "../../../store/useToastStore";
import { Accordion } from "../Accordion";
import { ConfirmDialog } from "../ConfirmDialog";
import { DropdownMenu, Popover } from "../Popover";
import { ToastViewport } from "../ToastViewport";

describe("useToastStore & ToastViewport", () => {
  beforeEach(() => {
    useToastStore.getState().clear();
  });

  afterEach(() => {
    cleanup();
    useToastStore.getState().clear();
  });

  it("caps visible queue at 4 and drops oldest non-loading toast first", () => {
    const store = useToastStore.getState();
    const loadingId = store.push({ tone: "loading", title: "Loading task" });
    const id1 = store.push({ tone: "info", title: "Info 1" });
    store.push({ tone: "success", title: "Success 2" });
    store.push({ tone: "warning", title: "Warning 3" });
    store.push({ tone: "info", title: "Info 4" });

    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(4);
    expect(toasts.some((t) => t.id === loadingId)).toBe(true);
    expect(toasts.some((t) => t.id === id1)).toBe(false);
    expect(toasts[toasts.length - 1]?.title).toBe("Info 4");
  });

  it("updates loading toast to success or error with refreshed durations", () => {
    const store = useToastStore.getState();
    const id = store.push({ tone: "loading", title: "Scaling deployment..." });
    expect(useToastStore.getState().toasts[0]?.durationMs).toBe(
      Number.POSITIVE_INFINITY,
    );

    store.update(id, { tone: "success", title: "Scaled to 3 replicas" });
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      tone: "success",
      title: "Scaled to 3 replicas",
      durationMs: 3500,
    });

    store.update(id, { tone: "error", title: "Scale failed" });
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      tone: "error",
      title: "Scale failed",
      durationMs: Number.POSITIVE_INFINITY,
    });
  });

  it("renders actions in ToastViewport, fires callbacks, and dismisses", () => {
    const onDiagnose = vi.fn();
    useToastStore.getState().push({
      tone: "error",
      title: "Pod CrashLoopBackOff",
      description: "Exit code 137",
      actions: [{ label: "AI 诊断", onClick: onDiagnose, variant: "ai" }],
    });

    render(<ToastViewport />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Pod CrashLoopBackOff");
    expect(alert).toHaveTextContent("Exit code 137");

    fireEvent.click(screen.getByRole("button", { name: "AI 诊断" }));
    expect(onDiagnose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("ConfirmDialog", () => {
  afterEach(() => {
    cleanup();
  });

  it("disables confirm until confirmPhrase matches exactly", async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();

    render(
      <ConfirmDialog
        open
        tone="danger"
        title="删除命名空间"
        confirmPhrase="prod-core"
        confirmLabel="确认删除"
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    const confirmBtn = screen.getByRole("button", { name: "确认删除" });
    const input = screen.getByPlaceholderText("prod-core");
    expect(confirmBtn).toBeDisabled();

    fireEvent.change(input, { target: { value: "prod-cor" } });
    expect(confirmBtn).toBeDisabled();

    fireEvent.change(input, { target: { value: "prod-core" } });
    expect(confirmBtn).toBeEnabled();

    await act(async () => {
      fireEvent.click(confirmBtn);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps dialog open and renders inline error when onConfirm rejects or returns ok=false", async () => {
    const onClose = vi.fn();
    const onConfirm = vi
      .fn()
      .mockRejectedValueOnce(new Error("RBAC permission denied"))
      .mockResolvedValueOnce({ ok: false, error: "Namespace terminating" })
      .mockResolvedValueOnce({ ok: true });

    render(
      <ConfirmDialog
        open
        tone="danger"
        title="删除 Pod"
        confirmLabel="删除"
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(await screen.findByTestId("confirm-dialog-error")).toHaveTextContent(
      "RBAC permission denied",
    );
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByTestId("confirm-dialog-error")).toHaveTextContent(
      "Namespace terminating",
    );
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("closes on Escape when idle and blocks Escape while pending", async () => {
    let resolveConfirm!: () => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onClose = vi.fn();

    const { rerender } = render(
      <ConfirmDialog
        open
        title="重启 Deployment"
        confirmLabel="重启"
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    // Escape while idle closes
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Trigger pending async confirm
    onClose.mockClear();
    rerender(
      <ConfirmDialog
        open
        title="重启 Deployment"
        confirmLabel="重启"
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "重启" }));

    // Escape while pending should NOT close
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      resolveConfirm();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("ignores rapid duplicate clicks and repeated Enter submissions while pending", async () => {
    let resolveConfirm!: () => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onClose = vi.fn();

    render(
      <ConfirmDialog
        open
        title="确认变更"
        confirmLabel="提交"
        onClose={onClose}
        onConfirm={onConfirm}
      />,
    );

    const confirmBtn = screen.getByRole("button", { name: "提交" });
    fireEvent.click(confirmBtn);
    fireEvent.click(confirmBtn);
    fireEvent.keyDown(window, { key: "Enter", repeat: true });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(onConfirm).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveConfirm();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Popover & DropdownMenu", () => {
  afterEach(() => {
    cleanup();
  });

  function PopoverHarness({
    onSelectItem,
  }: {
    onSelectItem: (id: string) => void;
  }) {
    const btnRef = useRef<HTMLButtonElement | null>(null);
    const [open, setOpen] = useState(true);
    return (
      <div data-testid="app-root">
        <button ref={btnRef} type="button" onClick={() => setOpen(true)}>
          Actions
        </button>
        <DropdownMenu
          open={open}
          onOpenChange={setOpen}
          anchorRef={btnRef}
          items={[
            {
              id: "logs",
              label: "查看日志",
              onSelect: () => onSelectItem("logs"),
            },
            {
              id: "delete",
              label: "删除资源",
              danger: true,
              separator: true,
              onSelect: () => onSelectItem("delete"),
            },
          ]}
        />
      </div>
    );
  }

  it("renders DropdownMenu via Portal into document.body and closes on item click", () => {
    const onSelectItem = vi.fn();
    render(<PopoverHarness onSelectItem={onSelectItem} />);

    const menu = screen.getByRole("menu");
    expect(menu.parentElement).toBe(document.body);
    expect(screen.getByTestId("app-root")).not.toContainElement(menu);

    fireEvent.click(screen.getByRole("menuitem", { name: "查看日志" }));
    expect(onSelectItem).toHaveBeenCalledWith("logs");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("closes Popover on Escape key", () => {
    function SimplePopover() {
      const anchorRef = useRef<HTMLButtonElement | null>(null);
      const [open, setOpen] = useState(true);
      return (
        <>
          <button ref={anchorRef} type="button">
            Trigger
          </button>
          <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef}>
            <div>Popover Body</div>
          </Popover>
        </>
      );
    }

    render(<SimplePopover />);
    expect(screen.getByText("Popover Body")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("Popover Body")).not.toBeInTheDocument();
  });

  it("does not close Popover when clicking or pressing Escape inside an aria-modal sibling", () => {
    function NestedModalHarness() {
      const anchorRef = useRef<HTMLButtonElement | null>(null);
      const [open, setOpen] = useState(true);
      return (
        <>
          <button ref={anchorRef} type="button">
            Approvals
          </button>
          <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef}>
            <div>Approvals Popover</div>
          </Popover>
          <div role="dialog" aria-modal="true">
            <button type="button">Modal Action</button>
          </div>
        </>
      );
    }

    render(<NestedModalHarness />);
    expect(screen.getByText("Approvals Popover")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("button", { name: "Modal Action" }));
    expect(screen.getByText("Approvals Popover")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByText("Approvals Popover")).toBeInTheDocument();
  });

  it("closes Popover on external scroll when closeOnScroll is true", () => {
    function ScrollCloseHarness() {
      const anchorRef = useRef<HTMLButtonElement | null>(null);
      const [open, setOpen] = useState(true);
      return (
        <div data-testid="scroll-container">
          <button ref={anchorRef} type="button">
            Row Menu
          </button>
          <Popover
            open={open}
            onOpenChange={setOpen}
            anchorRef={anchorRef}
            closeOnScroll
            positionKey="100:200"
          >
            <div>Context Menu Body</div>
          </Popover>
        </div>
      );
    }

    render(<ScrollCloseHarness />);
    expect(screen.getByText("Context Menu Body")).toBeInTheDocument();

    fireEvent.scroll(screen.getByTestId("scroll-container"));
    expect(screen.queryByText("Context Menu Body")).not.toBeInTheDocument();
  });
});

describe("k8sTheme helpers", () => {
  it("detects production clusters and derives environment tags", () => {
    expect(isProdCluster({ name: "eks-prod-us-east" })).toBe(true);
    expect(
      isProdCluster({ name: "cluster-a", customLabels: { env: "Production" } }),
    ).toBe(true);
    expect(isProdCluster({ name: "staging-eu-west" })).toBe(false);

    expect(getClusterEnvTag({ name: "eks-prod-us-east" })).toEqual({
      label: "PROD",
      tone: "danger",
    });
    expect(getClusterEnvTag({ name: "app-staging-01" })).toEqual({
      label: "STAGING",
      tone: "warning",
    });
    expect(getClusterEnvTag({ name: "local-dev-kind" })).toEqual({
      label: "DEV",
      tone: "neutral",
    });
    expect(getClusterEnvTag({ name: "sandbox-01" })).toBeNull();
  });
});

describe("Accordion", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders nav variant borderless without card elevation chrome", () => {
    const { container } = render(
      <Accordion variant="nav" title="Workloads" defaultOpen>
        <div>Pods</div>
      </Accordion>,
    );

    const root = container.querySelector('[data-accordion-variant="nav"]');
    expect(root).toBeInTheDocument();
    expect(root).not.toHaveStyle({ backgroundColor: "var(--bg-elevated)" });
    expect(screen.getByText("Workloads")).toBeInTheDocument();
    expect(screen.getByText("Pods")).toBeInTheDocument();
  });
});
