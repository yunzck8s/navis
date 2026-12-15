// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSshStore } from "../../../store/useSshStore";
import { SSH_PREF_KEYS, SshTab, readSshSettingsPreferences } from "./SshTab";

describe("SshTab settings panel", () => {
  const refreshConfigSourcesMock = vi.fn();
  const rescanSshConfigMock = vi.fn();

  beforeEach(() => {
    window.localStorage.clear();
    refreshConfigSourcesMock.mockReset().mockResolvedValue(undefined);
    rescanSshConfigMock.mockReset().mockResolvedValue({ ok: true, data: [] });

    useSshStore.setState({
      vaultUnlocked: true,
      configSources: [
        {
          id: "src-default",
          path: "C:\\Users\\demo\\.ssh\\config",
          kind: "default",
          enabled: true,
          hostCount: 4,
        },
      ],
      refreshConfigSources: refreshConfigSourcesMock,
      rescanSshConfig: rescanSshConfigMock,
    });
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("renders all 5 SSH sections, shows config sources & vault badge, and rescans ~/.ssh/config", async () => {
    render(<SshTab highlightedAnchor="ssh-terminal-defaults" />);

    expect(refreshConfigSourcesMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("settings-ssh-tab")).toBeInTheDocument();
    expect(
      screen.getByTestId("ssh-config-source-C:\\Users\\demo\\.ssh\\config"),
    ).toHaveTextContent("4 台主机");
    expect(screen.getByTestId("ssh-vault-status-badge")).toHaveTextContent(
      "已解封",
    );

    // Highlighted section anchor exists
    const terminalSection = document.getElementById(
      "settings-anchor-ssh-terminal-defaults",
    );
    expect(terminalSection).not.toBeNull();
    expect(terminalSection?.className).toContain("cds-anchor-washed");

    // Rescan button invokes store rescanSshConfig
    fireEvent.click(screen.getByTestId("ssh-rescan-config-btn"));
    await waitFor(() => {
      expect(rescanSshConfigMock).toHaveBeenCalledTimes(1);
    });
  });

  it("persists terminal, shell integration, monitor/SFTP, and vault defaults to localStorage", () => {
    render(<SshTab highlightedAnchor={null} />);

    // Verify Option A defaults before interaction
    expect(readSshSettingsPreferences()).toMatchObject({
      terminalFontSize: 13,
      terminalScrollback: 10000,
      shellIntegrationPolicy: "ask",
      zmodemEnabled: false,
      monitorIntervalSec: 5,
      sftpConflictPolicy: "ask",
      vaultIdleLock: "off",
    });

    fireEvent.change(screen.getByTestId("ssh-terminal-fontsize-select"), {
      target: { value: "15" },
    });
    fireEvent.change(screen.getByTestId("ssh-terminal-scrollback-select"), {
      target: { value: "20000" },
    });
    fireEvent.click(screen.getByTestId("ssh-cursor-style-bar"));
    fireEvent.click(screen.getByTestId("ssh-shell-integration-enabled"));
    fireEvent.change(screen.getByTestId("ssh-monitor-interval-select"), {
      target: { value: "10" },
    });
    fireEvent.change(screen.getByTestId("ssh-sftp-conflict-select"), {
      target: { value: "rename" },
    });
    fireEvent.change(screen.getByTestId("ssh-vault-idle-lock-select"), {
      target: { value: "15m" },
    });
    fireEvent.click(screen.getByRole("switch", { name: "启用 ZMODEM 传输识别" }));
    fireEvent.click(screen.getByRole("switch", { name: "启用 1Password 提供方" }));

    expect(window.localStorage.getItem(SSH_PREF_KEYS.terminalFontSize)).toBe("15");
    expect(window.localStorage.getItem(SSH_PREF_KEYS.terminalScrollback)).toBe("20000");
    expect(window.localStorage.getItem(SSH_PREF_KEYS.terminalCursorStyle)).toBe("bar");
    expect(window.localStorage.getItem(SSH_PREF_KEYS.shellIntegrationPolicy)).toBe("enabled");
    expect(window.localStorage.getItem(SSH_PREF_KEYS.monitorIntervalSec)).toBe("10");
    expect(window.localStorage.getItem(SSH_PREF_KEYS.sftpConflictPolicy)).toBe("rename");
    expect(window.localStorage.getItem(SSH_PREF_KEYS.vaultIdleLock)).toBe("15m");
    expect(window.localStorage.getItem(SSH_PREF_KEYS.zmodemEnabled)).toBe("true");
    expect(window.localStorage.getItem(SSH_PREF_KEYS.providerOnePassword)).toBe("true");
  });
});
