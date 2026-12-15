import { describe, expect, it } from "vitest";
import {
  getSshCompletions,
  isDangerousCommandSuggestion,
  isPasswordPromptText,
} from "./sshAutocomplete";

describe("sshAutocomplete — lazy specs, Tab-only accept, password suppression & safety filter", () => {
  it("suppresses all suggestions immediately when passwordPromptActive is true", async () => {
    const items = await getSshCompletions({
      line: "systemctl st",
      passwordPromptActive: true,
      history: [
        {
          id: "h-1",
          hostId: "host-1",
          commandText: "systemctl status nginx",
          exitCode: 0,
          executedAt: "2026-12-15T10:00:00Z",
        },
      ],
    });
    expect(items).toEqual([]);
    expect(isPasswordPromptText("[sudo] password for ops:")).toBe(true);
    expect(isPasswordPromptText("Enter passphrase for key '/home/ops/.ssh/id_ed25519': ")).toBe(true);
    expect(isPasswordPromptText("ops@prod:~$ ")).toBe(false);
  });

  it("lazily loads CLI specs, merges quick commands & history with Tab-only accept, and filters rm -rf", async () => {
    const items = await getSshCompletions({
      line: "systemctl sta",
      quickCommands: [
        {
          id: "qc-1",
          name: "Nginx Status",
          content: "systemctl status nginx --no-pager",
          execMode: "fill",
          note: "Check nginx",
          paramHistory: {},
          sortOrder: 0,
        },
      ],
      history: [
        {
          id: "h-safe",
          hostId: "host-1",
          commandText: "systemctl status postgresql",
          exitCode: 0,
          executedAt: "2026-12-15T10:01:00Z",
        },
        {
          id: "h-danger",
          hostId: "host-1",
          commandText: "systemctl status foo && rm -rf /tmp/staging",
          exitCode: 0,
          executedAt: "2026-12-15T10:02:00Z",
        },
      ],
    });

    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.acceptKey === "Tab")).toBe(true);
    expect(items.some((i) => i.label === "systemctl status")).toBe(true);
    expect(items.some((i) => i.insertText === "systemctl status nginx --no-pager")).toBe(true);
    expect(items.some((i) => i.insertText.includes("rm -rf"))).toBe(false);

    expect(isDangerousCommandSuggestion("rm -rf /var/log/*")).toBe(true);
    expect(isDangerousCommandSuggestion("mkfs.ext4 /dev/sdb")).toBe(true);
    expect(isDangerousCommandSuggestion("df -hT")).toBe(false);
  });
});
