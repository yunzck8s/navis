// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownView } from "../src/renderer/src/components/MarkdownView";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

describe("MarkdownView (Streamdown 2.x)", () => {
  beforeEach(() => {
    useAppStore.setState((s) => ({
      appSettings: {
        ...s.appSettings,
        renderDiagrams: true,
      },
    }));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders unclosed streaming code fences without crashing", () => {
    render(
      <MarkdownView
        streaming
        content={"```typescript\nconst partial = 42;\n"}
      />,
    );
    expect(screen.getByText(/const partial = 42/)).toBeInTheDocument();
  });

  it("toggles code block wrapping via code-wrap-toggle button", async () => {
    render(
      <MarkdownView
        content={"```yaml\napiVersion: v1\nkind: Service\n```"}
      />,
    );
    const wrapBtn = await screen.findByTestId("code-wrap-toggle");
    expect(wrapBtn).toHaveTextContent("换行");
    fireEvent.click(wrapBtn);
    expect(wrapBtn).toHaveTextContent("不换行");
  });

  it("dispatches external markdown links via window.openExternal and blocks default navigation", () => {
    const openExternalSpy = vi.fn(async () => ({ ok: true }));
    (window as unknown as { navis: unknown }).navis = {
      window: {
        openExternal: openExternalSpy,
      },
    };

    render(<MarkdownView content={"See [Vercel AI SDK](https://ai-sdk.dev/docs)."} />);
    const link = screen.getByRole("link", { name: "Vercel AI SDK" });
    const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(clickEvent);

    expect(clickEvent.defaultPrevented).toBe(true);
    expect(openExternalSpy).toHaveBeenCalledWith({
      url: "https://ai-sdk.dev/docs",
    });
  });

  it("renders GFM tables, task lists, and respects renderDiagrams setting", () => {
    useAppStore.setState((s) => ({
      appSettings: {
        ...s.appSettings,
        renderDiagrams: false,
      },
    }));

    const md = [
      "| Name | Status |",
      "| --- | --- |",
      "| PodA | `Ready` |",
      "",
      "- [x] First task",
      "- [ ] Second task",
      "",
      "```mermaid",
      "graph TD; A-->B;",
      "```",
    ].join("\n");

    const { container } = render(<MarkdownView content={md} />);
    expect(screen.getByText("PodA")).toBeInTheDocument();
    expect(screen.getByText("First task")).toBeInTheDocument();
    // With renderDiagrams: false, mermaid falls back to code block rendering
    expect(container.querySelector(".navis-table-layout table")).toBeInTheDocument();
    expect(screen.getByText("Ready")).toHaveAttribute("data-streamdown", "inline-code");
  });
});
