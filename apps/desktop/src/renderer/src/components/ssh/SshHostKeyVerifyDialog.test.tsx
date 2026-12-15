// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sshWsClient } from "../../lib/sshWsClient";
import { resetSshStoreForTests, useSshStore } from "../../store/useSshStore";
import { Ssh2faDialog } from "./Ssh2faDialog";
import { SshHostKeyVerifyDialog } from "./SshHostKeyVerifyDialog";

describe("SshHostKeyVerifyDialog & Ssh2faDialog", () => {
  beforeEach(() => {
    resetSshStoreForTests();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("handles first_seen host key prompt with accept_save, accept_once, and reject decisions", async () => {
    const decideSpy = vi
      .spyOn(sshWsClient, "decideHostKey")
      .mockImplementation(() => undefined);

    useSshStore.getState().enqueueHostKeyPrompt({
      promptId: "hk-1",
      hostId: "h-1",
      hostPort: "10.0.1.15:22",
      keyType: "ssh-ed25519",
      sha256: "SHA256:firstSeenFingerprint123",
      md5: "aa:bb:cc:dd:ee:ff",
      reason: "first_seen",
    });

    render(<SshHostKeyVerifyDialog />);

    expect(screen.getByText("验证远端 SSH 主机指纹")).toBeInTheDocument();
    expect(screen.getByTestId("ssh-hostkey-sha256")).toHaveTextContent(
      "SHA256:firstSeenFingerprint123",
    );
    expect(screen.getByTestId("ssh-hostkey-md5")).toHaveTextContent(
      "aa:bb:cc:dd:ee:ff",
    );

    // Click "仅本次信任" -> sends accept_once exactly once (no spurious reject on close)
    fireEvent.click(screen.getByTestId("ssh-hostkey-accept-once-btn"));
    expect(decideSpy).toHaveBeenCalledTimes(1);
    expect(decideSpy).toHaveBeenCalledWith("hk-1", "accept_once");

    // Enqueue another prompt and reject via Cancel button
    act(() => {
      useSshStore.getState().enqueueHostKeyPrompt({
        promptId: "hk-2",
        hostId: "h-2",
        hostPort: "10.0.1.16:22",
        keyType: "ssh-rsa",
        sha256: "SHA256:secondFingerprint",
        md5: "11:22:33",
        reason: "first_seen",
      });
    });

    const rejectBtn = await screen.findByRole("button", { name: "拒绝" });
    fireEvent.click(rejectBtn);
    expect(decideSpy).toHaveBeenCalledTimes(2);
    expect(decideSpy).toHaveBeenLastCalledWith("hk-2", "reject");
  });

  it("blocks MITM changed host key overwrite until mandatory risk checkbox is checked", async () => {
    const decideSpy = vi
      .spyOn(sshWsClient, "decideHostKey")
      .mockImplementation(() => undefined);

    useSshStore.getState().enqueueHostKeyPrompt({
      promptId: "hk-mitm",
      hostId: "h-prod",
      hostPort: "prod.example.com:22",
      keyType: "ssh-ed25519",
      sha256: "SHA256:newUnexpectedKey",
      md5: "ff:ee:dd",
      reason: "changed",
      previousSha256: "SHA256:oldTrustedKey",
    });

    render(<SshHostKeyVerifyDialog />);

    expect(screen.getByText("主机密钥指纹变更警告")).toBeInTheDocument();
    expect(screen.getByText("SHA256:oldTrustedKey")).toBeInTheDocument();
    expect(screen.queryByTestId("ssh-hostkey-accept-once-btn")).toBeNull();

    // Clicking confirm without acknowledging checkbox shows inline error & does NOT submit
    fireEvent.click(screen.getByRole("button", { name: "覆盖并信任" }));
    expect(
      await screen.findByText(/请先勾选风险确认复选框/),
    ).toBeInTheDocument();
    expect(decideSpy).not.toHaveBeenCalled();

    // Check mandatory risk acknowledgement checkbox and retry (ConfirmDialog switches button to "重试" after inline error)
    fireEvent.click(
      screen.getByLabelText(/我已核实该主机更换了密钥或重装系统/),
    );
    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    await waitFor(() => {
      expect(decideSpy).toHaveBeenCalledTimes(1);
    });
    expect(decideSpy).toHaveBeenCalledWith("hk-mitm", "accept_save");
  });

  it("submits dynamic keyboard-interactive / 2FA answers cleanly", async () => {
    const replySpy = vi
      .spyOn(sshWsClient, "replyAuth2fa")
      .mockImplementation(() => undefined);

    useSshStore.getState().enqueueAuth2faPrompt({
      promptId: "2fa-1",
      hostId: "h-prod",
      name: "Bastion OTP Verification",
      instruction: "Enter your 6-digit authenticator code",
      prompts: [
        { prompt: "Verification code:", echo: false },
        { prompt: "Reason:", echo: true },
      ],
    });

    render(<Ssh2faDialog />);

    expect(screen.getByText("Bastion OTP Verification")).toBeInTheDocument();
    const otpInput = screen.getByLabelText("Verification code:");
    const reasonInput = screen.getByLabelText("Reason:");
    expect(otpInput).toHaveAttribute("type", "password");
    expect(reasonInput).toHaveAttribute("type", "text");

    fireEvent.change(otpInput, { target: { value: "654321" } });
    fireEvent.change(reasonInput, { target: { value: "incident-42" } });
    fireEvent.click(screen.getByRole("button", { name: "提交验证" }));

    await waitFor(() => {
      expect(replySpy).toHaveBeenCalledTimes(1);
    });
    expect(replySpy).toHaveBeenCalledWith(
      "2fa-1",
      ["654321", "incident-42"],
      false,
    );
  });
});
