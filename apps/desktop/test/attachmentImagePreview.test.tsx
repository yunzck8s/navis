// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { UploadedFile } from "@navis/ipc-contract";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { UserMessageItem } from "../src/renderer/src/components/chat/ChatMessageItem";
import { ComposerAttachmentsBar } from "../src/renderer/src/components/composer/ComposerAttachmentsBar";
import { uniqueImageName } from "../src/shared/imageAttachments";

const file: UploadedFile = {
  id: "shot",
  name: "截图 #1.png",
  relativePath: "截图 #1.png",
  sizeBytes: 4096,
  mimeType: "image/png",
  uploadedAt: "2026-12-17T10:00:00Z",
};
const url = `navis-file://cw-test/uploads/${encodeURIComponent(file.name)}`;

afterEach(cleanup);

it("keeps long screenshot names unique within the IPC and filesystem limits", () => {
  const name = "截图".repeat(110) + ".png";
  const first = uniqueImageName(name, []);
  const second = uniqueImageName(name, [{ name: first }]);
  expect(first).toMatch(/\.png$/);
  expect(second).toMatch(/-2\.png$/);
  for (const value of [first, second]) expect(Buffer.byteLength(value)).toBeLessThanOrEqual(200);
});

it.each(["metadata", "file"])("previews registered user images from %s outside the chat scroll area", async (source) => {
  const { container } = render(
    <UserMessageItem
      sessionId="cw-test"
      uploads={[file]}
      message={{
        id: "user-image",
        role: "user",
        parts: source === "file"
          ? [{ type: "file", filename: file.name, mediaType: "image/png", url }]
          : [{ type: "text", text: "请看截图" }],
        metadata: { attachments: [file.relativePath] },
      }}
      isTurnActive={false}
      onEditAndResend={vi.fn()}
    />,
  );
  const thumbnail = screen.getByRole("button", { name: `放大预览 ${file.name}` });
  expect(within(thumbnail).getByRole("img")).toHaveAttribute("src", url);
  fireEvent.click(thumbnail);
  const dialog = screen.getByRole("dialog");
  expect(container).not.toContainElement(dialog);
  expect(within(dialog).getByRole("img")).toHaveAttribute("src", url);
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.error(within(thumbnail).getByRole("img"));
  expect(screen.getByText(file.name)).toBeInTheDocument();
});

it("displays unregistered images and ordinary files as filenames without loading external URLs", () => {
  render(
    <UserMessageItem
      sessionId="cw-test"
      uploads={[]}
      message={{
        id: "user-attachments",
        role: "user",
        parts: [
          { type: "file", filename: "missing.png", mediaType: "image/png", url: "https://example.invalid/missing.png" },
          { type: "file", filename: "notes.pdf", mediaType: "application/pdf", url: "" },
        ],
      }}
      isTurnActive={false}
      onEditAndResend={vi.fn()}
    />,
  );
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText("missing.png")).toBeInTheDocument();
  expect(screen.getByText("notes.pdf")).toBeInTheDocument();
});

it("opens draft image data in the same portal before a session exists", () => {
  const draft = { ...file, dataBase64: "aW1hZ2U=" };
  const { container } = render(
    <ComposerAttachmentsBar
      sessionId=""
      activeMounts={[]}
      pendingUploads={[draft]}
      openMountId={null}
      centered
      onToggleMountMenu={vi.fn()}
      onUpdateMountMode={vi.fn()}
      onCloseMenu={vi.fn()}
      onRemoveAttachment={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByTestId(`attachment-image-thumb-${file.name}`));
  const dialog = screen.getByRole("dialog");
  expect(container).not.toContainElement(dialog);
  expect(within(dialog).getByRole("img")).toHaveAttribute("src", "data:image/png;base64,aW1hZ2U=");
});
