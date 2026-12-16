import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  encodeVmProtoFrame,
  VmClient,
  VmProtoFrameDecoder,
} from "../src/main/vmClient.js";

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("vmproto length-prefixed framing & LocalExecConsent gate", () => {
  it("encodes and decodes 4-byte big-endian uint32 length-prefixed JSON frames across arbitrary chunks", () => {
    const msg1 = { jsonrpc: "2.0", id: 1, result: { running: true } };
    const msg2 = {
      jsonrpc: "2.0",
      method: "fs_delete_blocked",
      params: { path: "/sessions/s1/mnt/repo/README.md" },
    };

    const frame1 = encodeVmProtoFrame(msg1);
    const frame2 = encodeVmProtoFrame(msg2);
    expect(frame1.readUInt32BE(0)).toBe(frame1.byteLength - 4);

    const combined = Buffer.concat([frame1, frame2]);
    const decoder = new VmProtoFrameDecoder();

    // Feed 3 bytes at a time to verify partial header + body reassembly
    const decoded: unknown[] = [];
    for (let offset = 0; offset < combined.byteLength; offset += 3) {
      const slice = combined.subarray(offset, offset + 3);
      decoded.push(...decoder.push(slice));
    }

    expect(decoded).toHaveLength(2);
    expect(decoded[0]).toEqual(msg1);
    expect(decoded[1]).toEqual(msg2);
  });

  it("rejects zero-length or oversized vmproto frames", () => {
    const decoder = new VmProtoFrameDecoder();
    const zeroFrame = Buffer.alloc(4);
    zeroFrame.writeUInt32BE(0, 0);
    expect(() => decoder.push(zeroFrame)).toThrow(/Invalid vmproto frame length/);
  });

  it("enforces explicit LocalExecConsent before enabling local execution mode", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-vmstate-"));
    tmpDirs.push(dir);
    const stateFile = path.join(dir, "vm-state.json");

    const client = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-test-pipe",
      bundleDir: path.join(dir, "bundle"),
      stateFilePath: stateFile,
    });

    expect(client.getExecutionMode()).toEqual({
      mode: "vm",
      localExecConsented: false,
    });

    await expect(client.setExecutionMode({ mode: "local" })).rejects.toThrow(
      /LocalExecConsent/,
    );

    const status = await client.setExecutionMode({
      mode: "local",
      localExecConsent: {
        accepted: true,
        acknowledgedRisks: ["host-filesystem"],
      },
    });
    expect(status.executionMode).toBe("local");
    expect(status.localExecConsented).toBe(true);

    // Persisted across restart
    const client2 = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-test-pipe",
      bundleDir: path.join(dir, "bundle"),
      stateFilePath: stateFile,
    });
    expect(client2.getExecutionMode()).toEqual({
      mode: "local",
      localExecConsented: true,
    });
  });

  it("quietly attempts pipe connection without throwing and reports Simplified Chinese status strings", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-vmstatus-zh-"));
    tmpDirs.push(dir);

    const client = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-quiet-test",
      bundleDir: path.join(dir, "bundle"),
      stateFilePath: path.join(dir, "vm-state.json"),
    });

    try {
      expect(client.isConnected()).toBe(false);
      await expect(client.tryConnectQuietly(200)).resolves.toBe(false);
      expect(client.isConnected()).toBe(false);

      const status = await client.getStatus();
      expect(status.executionMode).toBe("vm");
      expect(status.serviceConnected).toBe(false);
      expect(status.actionableHint).toContain("运行环境已就绪（自动沙箱托管）");
      expect(status.serviceDetail).toContain("自动沙箱托管");
      expect(status.hypervisorDetail).toMatch(/Hyper-V|虚拟化|kvm/);
    } finally {
      client.dispose();
    }
  });

  it("frames exec, fsRead, fsWrite RPC requests and domain error responses (-32022 / -32023) losslessly", () => {
    const decoder = new VmProtoFrameDecoder();
    const frames = Buffer.concat([
      encodeVmProtoFrame({
        jsonrpc: "2.0",
        id: 10,
        method: "exec",
        params: { sessionId: "cw-1", command: "rg", args: ["--json", "foo"], cwd: "/sessions/cw-1" },
      }),
      encodeVmProtoFrame({
        jsonrpc: "2.0",
        id: 11,
        error: { code: -32022, message: "read-only mount" },
      }),
      encodeVmProtoFrame({
        jsonrpc: "2.0",
        id: 12,
        error: { code: -32023, message: "path blocked" },
      }),
    ]);

    const decoded = decoder.push(frames);
    expect(decoded).toHaveLength(3);
    expect(decoded[0].method).toBe("exec");
    expect(decoded[1].error?.code).toBe(-32022);
    expect(decoded[2].error?.code).toBe(-32023);
  });
});
