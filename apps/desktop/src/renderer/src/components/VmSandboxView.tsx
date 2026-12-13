import { useState } from "react";
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  Play,
  RefreshCw,
  Shield,
  ShieldAlert,
  Square,
  XCircle,
} from "lucide-react";
import { formatBytes } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

const LOCAL_RISKS = [
  "Agent CLI processes will run directly on the host OS without Linux Micro-VM kernel isolation.",
  "File access is guarded by Navis workspace policies and HITL approvals rather than hardware virtualization.",
  "Only mount trusted project directories and review every HITL approval prompt carefully.",
];

export function VmSandboxView() {
  const vmStatus = useAppStore((s) => s.vmStatus);
  const refreshVmStatus = useAppStore((s) => s.refreshVmStatus);
  const startVm = useAppStore((s) => s.startVm);
  const stopVm = useAppStore((s) => s.stopVm);
  const setExecutionMode = useAppStore((s) => s.setExecutionMode);

  const [showConsentModal, setShowConsentModal] = useState(false);
  const [checkedRisks, setCheckedRisks] = useState<boolean[]>(
    LOCAL_RISKS.map(() => false),
  );
  const [busy, setBusy] = useState(false);

  const allRisksChecked = checkedRisks.every(Boolean);

  const handleEnableLocalMode = async () => {
    if (vmStatus?.localExecConsented) {
      await setExecutionMode({ mode: "local" });
      return;
    }
    setCheckedRisks(LOCAL_RISKS.map(() => false));
    setShowConsentModal(true);
  };

  const confirmLocalConsent = async () => {
    setBusy(true);
    try {
      await setExecutionMode({
        mode: "local",
        localExecConsent: {
          accepted: true,
          acknowledgedRisks: LOCAL_RISKS,
        },
      });
      setShowConsentModal(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-8 py-6"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              VM Sandbox &amp; Execution Isolation
            </h1>
            <p className="mt-1 text-xs" style={{ color: "var(--fg-secondary)" }}>
              4-Disk Linux Micro-VM over Hyper-V HCS / Apple Virtualization.framework with Plan9/VirtioFS RO·RW·RWD guards.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refreshVmStatus()}
            className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            <RefreshCw className="size-3.5" />
            Re-check Diagnostics
          </button>
        </div>

        {/* Status Banner */}
        {vmStatus && (
          <div
            className="rounded-xl border p-4 text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: vmStatus.vmRunning
                ? "var(--success)"
                : "var(--border-strong)",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold">
                  {vmStatus.executionMode === "vm"
                    ? vmStatus.vmRunning
                      ? "Micro-VM Sandbox is Active"
                      : "Micro-VM Sandbox is Standby"
                    : "Local Execution Mode Active"}
                </div>
                <p className="mt-1" style={{ color: "var(--fg-secondary)" }}>
                  {vmStatus.actionableHint}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {vmStatus.vmRunning ? (
                  <button
                    type="button"
                    onClick={() => void stopVm()}
                    className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-medium"
                    style={{
                      borderColor: "var(--danger)",
                      color: "var(--danger)",
                    }}
                  >
                    <Square className="size-3.5" />
                    Stop Micro-VM
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void startVm()}
                    disabled={!vmStatus.serviceConnected || !vmStatus.bundleReady}
                    className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium text-white disabled:opacity-40"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    <Play className="size-3.5" />
                    Start Micro-VM
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Diagnostics Grid */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div
            className="rounded-xl border p-4 text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">Hypervisor</span>
              {vmStatus?.hypervisorAvailable ? (
                <CheckCircle2 className="size-4" style={{ color: "var(--success)" }} />
              ) : (
                <XCircle className="size-4" style={{ color: "var(--danger)" }} />
              )}
            </div>
            <p className="mt-2" style={{ color: "var(--fg-secondary)" }}>
              {vmStatus?.hypervisorDetail ?? "Checking…"}
            </p>
          </div>

          <div
            className="rounded-xl border p-4 text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">VM Service Pipe</span>
              {vmStatus?.serviceConnected ? (
                <CheckCircle2 className="size-4" style={{ color: "var(--success)" }} />
              ) : (
                <XCircle className="size-4" style={{ color: "var(--warning)" }} />
              )}
            </div>
            <p className="mt-2 font-mono text-[11px] break-all" style={{ color: "var(--fg-muted)" }}>
              {vmStatus?.servicePipePath}
            </p>
            <p className="mt-1" style={{ color: "var(--fg-secondary)" }}>
              {vmStatus?.serviceDetail}
            </p>
          </div>

          <div
            className="rounded-xl border p-4 text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold">Guest Agent (`guestd`)</span>
              {vmStatus?.guestConnected ? (
                <CheckCircle2 className="size-4" style={{ color: "var(--success)" }} />
              ) : (
                <XCircle className="size-4" style={{ color: "var(--fg-muted)" }} />
              )}
            </div>
            <p className="mt-2" style={{ color: "var(--fg-secondary)" }}>
              {vmStatus?.guestConnected
                ? "AF_VSOCK / HvSocket channel connected."
                : "Waiting for Micro-VM boot."}
            </p>
          </div>
        </div>

        {/* 4-Disk VM Bundle Status */}
        <section
          className="rounded-xl border p-4 text-xs"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-semibold">
              <HardDrive className="size-4" style={{ color: "var(--accent)" }} />
              <span>4-Disk Micro-VM Bundle</span>
            </div>
            <span className="font-mono text-[11px]" style={{ color: "var(--fg-muted)" }}>
              {vmStatus?.bundleDir}
            </span>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {(vmStatus?.bundleDisks ?? []).map((disk) => (
              <div
                key={disk.name}
                className="flex items-center justify-between rounded-lg border px-3 py-2"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2">
                  {disk.exists ? (
                    <CheckCircle2 className="size-3.5" style={{ color: "var(--success)" }} />
                  ) : (
                    <XCircle className="size-3.5" style={{ color: "var(--fg-muted)" }} />
                  )}
                  <span className="font-mono">{disk.name}</span>
                </div>
                <span style={{ color: "var(--fg-muted)" }}>
                  {disk.exists ? formatBytes(disk.sizeBytes) : "Missing"}
                </span>
              </div>
            ))}
          </div>
        </section>

        {/* Execution Mode Switcher */}
        <section className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div
            className="rounded-xl border p-4 text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor:
                vmStatus?.executionMode === "vm"
                  ? "var(--accent)"
                  : "var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Shield className="size-4" style={{ color: "var(--accent)" }} />
              <span>Micro-VM Sandbox Mode (Recommended)</span>
            </div>
            <p className="mt-1.5 leading-relaxed" style={{ color: "var(--fg-secondary)" }}>
              Runs Claude Code / Codex inside an isolated Linux Micro-VM with kernel-enforced `fsguard` RO/RW/RWD permissions and zero host API key exposure.
            </p>
            <button
              type="button"
              onClick={() => void setExecutionMode({ mode: "vm" })}
              disabled={vmStatus?.executionMode === "vm"}
              className="mt-3 rounded-lg border px-3 py-1.5 font-medium disabled:opacity-50"
              style={{
                borderColor: "var(--border-strong)",
                backgroundColor: "var(--bg-elevated)",
              }}
            >
              {vmStatus?.executionMode === "vm" ? "Active Mode" : "Switch to VM Mode"}
            </button>
          </div>

          <div
            className="rounded-xl border p-4 text-xs"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor:
                vmStatus?.executionMode === "local"
                  ? "var(--accent)"
                  : "var(--border-subtle)",
            }}
          >
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Cpu className="size-4" style={{ color: "var(--warning)" }} />
              <span>Local Execution Mode (Requires Consent)</span>
            </div>
            <p className="mt-1.5 leading-relaxed" style={{ color: "var(--fg-secondary)" }}>
              Runs CLI sessions inside a dedicated local Cowork workspace with HITL approval prompts and Windows Job Object isolation when the VM bundle is not yet installed.
            </p>
            <button
              type="button"
              onClick={() => void handleEnableLocalMode()}
              disabled={vmStatus?.executionMode === "local"}
              data-testid="enable-local-mode-btn"
              className="mt-3 rounded-lg px-3 py-1.5 font-medium text-white disabled:opacity-50"
              style={{ backgroundColor: "var(--accent)" }}
            >
              {vmStatus?.executionMode === "local"
                ? "Active Mode"
                : vmStatus?.localExecConsented
                  ? "Switch to Local Mode"
                  : "Review Risks & Enable Local Mode"}
            </button>
          </div>
        </section>
      </div>

      {/* Explicit LocalExecConsent Modal */}
      {showConsentModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-6 backdrop-blur-xs"
          onClick={() => setShowConsentModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border p-5 shadow-2xl"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--warning)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              <ShieldAlert className="size-5" style={{ color: "var(--warning)" }} />
              <span>Local Execution Safety Confirmation (LocalExecConsent)</span>
            </div>
            <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--fg-secondary)" }}>
              Before running AI coding agents outside the Linux Micro-VM, confirm that you understand and accept these boundaries:
            </p>
            <div className="mt-4 space-y-2.5 text-xs">
              {LOCAL_RISKS.map((risk, idx) => (
                <label
                  key={idx}
                  className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-subtle)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checkedRisks[idx]}
                    onChange={(e) =>
                      setCheckedRisks((prev) =>
                        prev.map((v, i) => (i === idx ? e.target.checked : v)),
                      )
                    }
                    className="mt-0.5 accent-[#df7d5b]"
                  />
                  <span>{risk}</span>
                </label>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowConsentModal(false)}
                className="rounded-lg border px-3 py-1.5 text-xs"
                style={{ borderColor: "var(--border-strong)" }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!allRisksChecked || busy}
                onClick={() => void confirmLocalConsent()}
                data-testid="confirm-local-consent-btn"
                className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
              >
                Confirm &amp; Enable Local Mode
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
