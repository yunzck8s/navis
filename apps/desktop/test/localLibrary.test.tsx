// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { LibraryPreview } from "@navis/ipc-contract";
import { ImportedSkills } from "../src/renderer/src/components/LocalLibrary";
import { useAppStore } from "../src/renderer/src/store/useAppStore";

afterEach(() => {
  cleanup();
  useAppStore.setState({ activeSession: null });
  vi.unstubAllGlobals();
});

it("previews text without interpreting markup and imports only the one-time ticket", async () => {
  const preview: LibraryPreview = {
    ticket: "preview",
    id: "web-guidance",
    description: "read-only docs",
    importedAt: "",
    enabled: false,
    digest: "abc",
    documents: 1,
    text: "<button>bad</button>",
    source: "local",
  };
  const changeSkill = vi.fn(async () => [preview]);
  vi.stubGlobal("navis", {
    library: {
      listSkills: async () => [],
      previewSkill: async () => preview,
      changeSkill,
    },
  });
  render(<ImportedSkills />);
  fireEvent.click(screen.getByText("选择目录"));
  expect(await screen.findByText("<button>bad</button>")).toBeVisible();
  expect(screen.queryByRole("button", { name: "bad" })).toBeNull();
  expect(changeSkill).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("确认导入"));
  expect(await screen.findByRole("switch", { name: "启用 web-guidance" })).not.toBeChecked();
  expect(changeSkill).toHaveBeenCalledExactlyOnceWith({ op: "import", ticket: "preview" });
});
