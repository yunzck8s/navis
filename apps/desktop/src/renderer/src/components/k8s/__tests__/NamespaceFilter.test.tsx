// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NamespaceFilter } from "../NamespaceFilter";

afterEach(() => {
  cleanup();
});

describe("NamespaceFilter", () => {
  const namespaces = ["default", "kube-public", "kube-system", "monitoring"];

  it("pins 'All namespaces' above filtered namespace items", () => {
    const onChange = vi.fn();
    render(
      <NamespaceFilter
        clusterId="cls-1"
        namespaces={namespaces}
        selectedNamespaces={[]}
        onChange={onChange}
      />,
    );

    const trigger = screen.getByTestId("k8s-namespace-filter");
    expect(trigger).toHaveTextContent("All namespaces");
    fireEvent.click(trigger);

    const searchInput = screen.getByPlaceholderText("过滤 Namespace...");
    fireEvent.change(searchInput, { target: { value: "monit" } });

    const allButtons = screen.getAllByRole("button");
    const allNsBtn = allButtons.find((btn) =>
      btn.textContent?.includes("All namespaces"),
    );
    const monitoringBtn = allButtons.find((btn) =>
      btn.textContent?.includes("monitoring"),
    );
    expect(allNsBtn).toBeDefined();
    expect(monitoringBtn).toBeDefined();
    expect(screen.queryByText("kube-system")).not.toBeInTheDocument();

    // Verify "All namespaces" comes before filtered items in DOM order
    if (allNsBtn && monitoringBtn) {
      const relation = allNsBtn.compareDocumentPosition(monitoringBtn);
      expect(relation & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("switches directly on single-click and closes popover", () => {
    const onChange = vi.fn();
    render(
      <NamespaceFilter
        clusterId="cls-1"
        namespaces={namespaces}
        selectedNamespaces={[]}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByTestId("k8s-namespace-filter"));
    fireEvent.click(screen.getByText("kube-system"));

    expect(onChange).toHaveBeenCalledWith(["kube-system"]);
    expect(
      screen.queryByPlaceholderText("过滤 Namespace..."),
    ).not.toBeInTheDocument();
  });

  it("supports Ctrl/Cmd+Click multi-select without closing, and resets via 'All namespaces'", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <NamespaceFilter
        clusterId="cls-1"
        namespaces={namespaces}
        selectedNamespaces={["default"]}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByTestId("k8s-namespace-filter"));

    // Ctrl+Click adds kube-system
    fireEvent.click(screen.getByText("kube-system"), { ctrlKey: true });
    expect(onChange).toHaveBeenLastCalledWith(["default", "kube-system"]);
    expect(
      screen.getByPlaceholderText("过滤 Namespace..."),
    ).toBeInTheDocument();

    rerender(
      <NamespaceFilter
        clusterId="cls-1"
        namespaces={namespaces}
        selectedNamespaces={["default", "kube-system"]}
        onChange={onChange}
      />,
    );
    expect(screen.getByTestId("k8s-namespace-filter")).toHaveTextContent(
      "2 namespaces",
    );

    // Cmd+Click removes default
    fireEvent.click(screen.getByText("default"), { metaKey: true });
    expect(onChange).toHaveBeenLastCalledWith(["kube-system"]);

    // Click "All namespaces" resets to []
    fireEvent.click(screen.getByText("All namespaces"));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("renders popover into document.body via Portal and dismisses on Escape", () => {
    const { container } = render(
      <NamespaceFilter
        clusterId="cls-1"
        namespaces={namespaces}
        selectedNamespaces={[]}
        onChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("k8s-namespace-filter"));
    const dialog = screen.getByRole("dialog", { name: "命名空间过滤" });
    expect(dialog).toBeInTheDocument();
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "命名空间过滤" }),
    ).not.toBeInTheDocument();
  });
});
