import type { SshLocalShellEvent } from "@navis/ipc-contract";
import { afterEach, describe, expect, it } from "vitest";
import { LocalPtyManager } from "../src/main/localPtyManager.js";
import { detectLocalShells } from "../src/workers/ptyHostWorker.js";

const managers: LocalPtyManager[] = [];

afterEach(() => {
  while (managers.length > 0) {
    managers.pop()?.dispose();
  }
});

describe("LocalPtyManager & ptyHostWorker (Decision #4 Option A)", () => {
  it("detects host allowlisted shells and rejects non-allowlisted shellId injection attempts", () => {
    const shells = detectLocalShells();
    expect(shells.length).toBeGreaterThan(0);
    if (process.platform === "win32") {
      expect(
        shells.some((s) => s.id === "powershell" || s.id === "pwsh" || s.id === "cmd"),
      ).toBe(true);
    }

    const mgr = new LocalPtyManager({ getMainWindow: () => null });
    managers.push(mgr);

    expect(() => mgr.openLocalShell({ shellId: "powershell; calc.exe" })).toThrow(
      /非法或未安装的本地 Shell/,
    );
    expect(() => mgr.openLocalShell({ shellId: "node" })).toThrow(
      /非法或未安装的本地 Shell/,
    );
    expect(() => mgr.openLocalShell({ shellId: "../cmd.exe" })).toThrow(
      /非法或未安装的本地 Shell/,
    );
  });

  it("spawns a real allowlisted shell, streams echo output, handles clean exit, and enforces max concurrency", async () => {
    const events: SshLocalShellEvent[] = [];
    let targetSessionId = "";
    let resolveExit: ((ev: SshLocalShellEvent) => void) | null = null;
    const exitPromise = new Promise<SshLocalShellEvent>((resolve) => {
      resolveExit = resolve;
    });

    const mgr = new LocalPtyManager({
      getMainWindow: () => null,
      maxConcurrentShells: 2,
      onEvent: (ev) => {
        events.push(ev);
        if (ev.kind === "exit" && ev.sessionId === targetSessionId) {
          resolveExit?.(ev);
        }
      },
    });
    managers.push(mgr);

    const shells = mgr.listLocalShells();
    const fastShell =
      shells.find((s) => s.id === "cmd") ??
      shells.find((s) => s.id === "sh") ??
      shells[0];

    const opened = mgr.openLocalShell({ shellId: fastShell.id });
    targetSessionId = opened.sessionId;
    expect(opened.sessionId).toMatch(/^local-pty-/);
    expect(opened.shell.id).toBe(fastShell.id);
    expect(mgr.getActiveSessionCount()).toBe(1);

    // Second shell succeeds; third shell exceeds maxConcurrentShells=2
    const second = mgr.openLocalShell({ shellId: fastShell.id });
    expect(mgr.getActiveSessionCount()).toBe(2);
    expect(() => mgr.openLocalShell({ shellId: fastShell.id })).toThrow(
      /并发上限/,
    );
    mgr.closeLocalShell({ sessionId: second.sessionId });

    // Send real echo + exit 0 to first shell
    const marker = `NAVIS_LOCAL_PTY_OK_${Date.now()}`;
    const lineEnding = process.platform === "win32" ? "\r\n" : "\n";
    const payload = `echo ${marker}${lineEnding}exit 0${lineEnding}`;
    mgr.writeLocalShell({
      sessionId: opened.sessionId,
      dataBase64: Buffer.from(payload, "utf8").toString("base64"),
    });

    const exitEv = await Promise.race([
      exitPromise,
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("Timed out waiting for local shell exit")), 8000),
      ),
    ]);

    expect(exitEv.sessionId).toBe(opened.sessionId);
    expect(exitEv.exitCode).toBe(0);

    const combinedOutput = events
      .filter((e) => e.sessionId === opened.sessionId && e.kind === "data" && e.dataBase64)
      .map((e) => Buffer.from(e.dataBase64 as string, "base64").toString("utf8"))
      .join("");
    expect(combinedOutput).toContain(marker);
    expect(mgr.getActiveSessionCount()).toBe(0);
  });
});
