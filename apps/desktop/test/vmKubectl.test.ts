import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import type { NavisOperationsBundle } from "../src/workers/pi/executionCore.js";
import { createNavisTier1Tools } from "../src/workers/pi/navisToolsFactory.js";
import { ensureKubectlScript } from "../src/workers/pi/vmKubectl.js";

const dummyCtx = {} as ExtensionToolContext;

it("keeps setup out of local and read-only shells and rejects compound commands", async () => {
  const exec = vi.fn();
  for (const [mode, readOnlySession, suffix] of [
    ["local", false, ""],
    ["vm", true, ""],
    ["vm", false, " && echo unexpected"],
    ["vm", false, "/other"],
  ] as const) {
    const tools = createNavisTier1Tools({
      operations: {
        mode,
        rootDir: "/sessions/test",
        bashOps: { exec },
        validateRawInputPath: () => undefined,
      } as unknown as NavisOperationsBundle,
      readOnlySession,
    });
    const bash = tools.find((t) => t.name === "bash")!;
    await expect(
      bash.execute(
        "setup",
        { command: "navis-ensure-kubectl v1.35.5" + suffix },
        undefined,
        undefined,
        dummyCtx,
      ),
    ).rejects.toThrow(/Micro-VM|standalone/);
  }
  expect(exec).not.toHaveBeenCalled();
});

const sh = process.platform === "win32" ? "C:/Program Files/Git/bin/sh.exe" : "/bin/sh";
it.skipIf(!fs.existsSync(sh) || process.platform === "darwin")(
  "verifies a downloaded client, rechecks shared cache and refuses corrupt bytes",
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "navis-kubectl-"));
    try {
      const run = (bad = false) =>
        spawnSync(
          sh,
          [
            "-c",
            `
        uname() { echo x86_64; }
        payload() { printf '%s\\n' '#!/bin/sh' 'echo client-ok'; }
        curl() {
          for url do :; done
          case "$url" in
            https://dl.k8s.io/release/v1.35.5/bin/linux/amd64/kubectl.sha256)
              payload | sha256sum | cut -c1-64 ;;
            https://dl.k8s.io/release/v1.35.5/bin/linux/amd64/kubectl)
              echo fetch >> downloads
              ${bad ? "echo corrupt" : "payload"} ;;
            *) exit 2 ;;
          esac
        }
        ${ensureKubectlScript.replace("/sessions/.navis", "./cache")}
      `,
            "setup",
            "v1.35.5",
            ".",
          ],
          { cwd: root, encoding: "utf8" },
        );
      for (let i = 0; i < 2; i++) {
        const result = run();
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("client-ok");
      }
      expect(fs.readFileSync(path.join(root, "downloads"), "utf8").trim()).toBe("fetch");
      fs.writeFileSync(path.join(root, "cache/kubectl/amd64/v1.35.5/kubectl"), "bad");
      const failed = run(true);
      expect(failed.status).not.toBe(0);
      expect(failed.stderr).toContain("SHA-256 mismatch");
      expect(run().stdout).toContain("client-ok");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  20_000,
);
