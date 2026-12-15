// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dispatchScopedShortcut,
  getActiveShortcutScopes,
  isShortcutSuppressedTarget,
  registerScopedShortcutHandler,
} from "./shortcuts";

describe("shortcuts — SSH scopes & terminal/editor suppression", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("recognizes ssh-main-view, ssh-sftp, and ssh-dock nested scopes in inner-to-outer order", () => {
    const mainView = document.createElement("div");
    mainView.setAttribute("data-keyboard-shortcut-scope", "ssh-main-view");

    const sftpPanel = document.createElement("div");
    sftpPanel.setAttribute("data-keyboard-shortcut-scope", "ssh-sftp");
    const fileRow = document.createElement("div");
    sftpPanel.appendChild(fileRow);

    const dockPanel = document.createElement("div");
    dockPanel.setAttribute("data-keyboard-shortcut-scope", "ssh-dock");
    const dockLeaf = document.createElement("span");
    dockPanel.appendChild(dockLeaf);

    mainView.appendChild(sftpPanel);
    mainView.appendChild(dockPanel);
    document.body.appendChild(mainView);

    expect(getActiveShortcutScopes(fileRow)).toEqual([
      "ssh-sftp",
      "ssh-main-view",
    ]);
    expect(getActiveShortcutScopes(dockLeaf)).toEqual([
      "ssh-dock",
      "ssh-main-view",
    ]);
  });

  it("dispatches scoped shortcuts from inner ssh-sftp before bubbling to ssh-main-view", () => {
    const mainView = document.createElement("div");
    mainView.setAttribute("data-keyboard-shortcut-scope", "ssh-main-view");
    const sftpPanel = document.createElement("div");
    sftpPanel.setAttribute("data-keyboard-shortcut-scope", "ssh-sftp");
    const row = document.createElement("div");
    sftpPanel.appendChild(row);
    mainView.appendChild(sftpPanel);
    document.body.appendChild(mainView);

    const sftpHandler = vi.fn(() => true);
    const mainHandler = vi.fn(() => true);
    const unsubSftp = registerScopedShortcutHandler("ssh-sftp", sftpHandler);
    const unsubMain = registerScopedShortcutHandler("ssh-main-view", mainHandler);

    try {
      const ev = new KeyboardEvent("keydown", { key: "F2", bubbles: true });
      Object.defineProperty(ev, "target", { value: row });
      expect(dispatchScopedShortcut(ev)).toBe(true);
      expect(sftpHandler).toHaveBeenCalledTimes(1);
      expect(mainHandler).not.toHaveBeenCalled();
    } finally {
      unsubSftp();
      unsubMain();
    }
  });

  it("suppresses shortcuts inside .xterm, .monaco-editor, inputs, contenteditable, and shortcut recorders", () => {
    const mainView = document.createElement("div");
    mainView.setAttribute("data-keyboard-shortcut-scope", "ssh-main-view");

    const xterm = document.createElement("div");
    xterm.className = "xterm";
    const xtermTextarea = document.createElement("div");
    xterm.appendChild(xtermTextarea);

    const monaco = document.createElement("div");
    monaco.className = "monaco-editor";
    const monacoLine = document.createElement("span");
    monaco.appendChild(monacoLine);

    const input = document.createElement("input");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    const recorder = document.createElement("button");
    recorder.setAttribute("data-shortcut-recorder", "true");
    const plain = document.createElement("div");

    mainView.append(xterm, monaco, input, select, editable, recorder, plain);
    document.body.appendChild(mainView);

    expect(isShortcutSuppressedTarget(xtermTextarea)).toBe(true);
    expect(isShortcutSuppressedTarget(monacoLine)).toBe(true);
    expect(isShortcutSuppressedTarget(input)).toBe(true);
    expect(isShortcutSuppressedTarget(select)).toBe(true);
    expect(isShortcutSuppressedTarget(editable)).toBe(true);
    expect(isShortcutSuppressedTarget(recorder)).toBe(true);
    expect(isShortcutSuppressedTarget(plain)).toBe(false);

    const handler = vi.fn(() => true);
    const unsub = registerScopedShortcutHandler("ssh-main-view", handler);
    try {
      const ev = new KeyboardEvent("keydown", {
        key: "r",
        ctrlKey: true,
        bubbles: true,
      });
      Object.defineProperty(ev, "target", { value: xtermTextarea });
      expect(dispatchScopedShortcut(ev)).toBe(false);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      unsub();
    }
  });
});
