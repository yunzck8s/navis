//go:build windows

package vm

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func TestHeadlessKernelCommandLine(t *testing.T) {
	cfg := (VMConfig{}).ResolveArtifactPaths()
	if strings.Contains(cfg.KernelCmdLine, "console=hvc0") {
		t.Fatal("headless VM has no hvc0 console")
	}
}

func TestBuildHCSConfigJSON(t *testing.T) {
	cfg := VMConfig{
		Owner:           "NavisCowork",
		MemoryMB:        4096,
		CPUCount:        4,
		BundleDir:       `C:\ProgramData\Navis\vm-bundle`,
		SessionDataPath: `C:\Users\dev\AppData\Local\Navis\sessiondata.vhdx`,
		ConsolePipePath: `\\.\pipe\navis-cowork-console`,
		NetworkAdapter: &HCSNetworkAdapter{
			EndpointID: "ep-1",
			MacAddress: DefaultGuestMAC,
		},
	}

	shares := []Plan9ShareState{
		{
			ShareName: "docs",
			HostPath:  `C:\Users\dev\docs`,
			GuestPath: "/mnt/docs",
			Mode:      vmproto.MountModeRO,
			Port:      50001,
			ReadOnly:  true,
			Active:    true,
		},
		{
			ShareName: "workspace",
			HostPath:  `C:\Users\dev\workspace`,
			GuestPath: "/mnt/workspace",
			Mode:      vmproto.MountModeRW,
			Port:      50002,
			ReadOnly:  false,
			Active:    true,
		},
		{
			ShareName: "disabled",
			HostPath:  `C:\Users\dev\disabled`,
			Mode:      vmproto.MountModeOff,
			Port:      50003,
			Active:    false,
		},
	}

	raw, err := MarshalHCSConfig(cfg, shares)
	if err != nil {
		t.Fatalf("MarshalHCSConfig: %v", err)
	}
	if !json.Valid(raw) {
		t.Fatalf("MarshalHCSConfig emitted invalid JSON: %s", string(raw))
	}

	var parsed HCSComputeSystem
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("Unmarshal HCS JSON: %v", err)
	}

	if parsed.SchemaVersion.Major != 2 || parsed.SchemaVersion.Minor != 1 {
		t.Fatalf("SchemaVersion = %+v, want 2.1", parsed.SchemaVersion)
	}
	if parsed.Owner != "NavisCowork" {
		t.Fatalf("Owner = %q, want NavisCowork", parsed.Owner)
	}
	if !parsed.ShouldTerminateOnLastHandleClosed {
		t.Fatal("ShouldTerminateOnLastHandleClosed should be true")
	}

	vmDoc := parsed.VirtualMachine
	if vmDoc == nil || vmDoc.Chipset == nil || vmDoc.Chipset.LinuxKernelDirect == nil {
		t.Fatalf("missing VirtualMachine.Chipset.LinuxKernelDirect: %s", string(raw))
	}
	kd := vmDoc.Chipset.LinuxKernelDirect
	if kd.KernelFilePath != `C:\ProgramData\Navis\vm-bundle\vmlinux` {
		t.Fatalf("KernelFilePath = %q", kd.KernelFilePath)
	}
	if kd.InitRdPath != `C:\ProgramData\Navis\vm-bundle\initrd-micro` {
		t.Fatalf("InitRdPath = %q", kd.InitRdPath)
	}
	if kd.KernelCmdLine == "" {
		t.Fatal("KernelCmdLine should not be empty")
	}

	if vmDoc.ComputeTopology.Memory.SizeInMB != 4096 || vmDoc.ComputeTopology.Processor.Count != 4 {
		t.Fatalf("ComputeTopology = %+v, want 4096MB / 4 CPUs", vmDoc.ComputeTopology)
	}

	scsi := vmDoc.Devices.Scsi["0"].Attachments
	if len(scsi) != 3 {
		t.Fatalf("expected 3 SCSI attachments, got %d: %+v", len(scsi), scsi)
	}
	if scsi["0"].Path != `C:\ProgramData\Navis\vm-bundle\rootfs.vhdx` || !scsi["0"].ReadOnly {
		t.Fatalf("unexpected rootfs attachment: %+v", scsi["0"])
	}
	if scsi["1"].Path != `C:\ProgramData\Navis\vm-bundle\navis-bin.vhdx` || !scsi["1"].ReadOnly {
		t.Fatalf("unexpected navis-bin attachment: %+v", scsi["1"])
	}
	if scsi["2"].Path != cfg.SessionDataPath || scsi["2"].ReadOnly {
		t.Fatalf("unexpected sessiondata attachment: %+v", scsi["2"])
	}

	rpcGUID := VsockPortToServiceGUIDString(DefaultGuestRPCPort)
	netGUID := VsockPortToServiceGUIDString(DefaultNetworkVsockPort)
	svcTable := vmDoc.Devices.HvSocket.HvSocketConfig.ServiceTable
	if _, ok := svcTable[rpcGUID]; !ok {
		t.Fatalf("HvSocket ServiceTable missing guest RPC GUID %s", rpcGUID)
	}
	if _, ok := svcTable[netGUID]; !ok {
		t.Fatalf("HvSocket ServiceTable missing network GUID %s", netGUID)
	}

	p9 := vmDoc.Devices.Plan9.Shares
	if len(p9) != 2 {
		t.Fatalf("expected 2 active Plan9 shares (excluding off), got %d: %+v", len(p9), p9)
	}
	if p9[0].Name != "docs" || (p9[0].Flags&Plan9ShareFlagReadOnly) == 0 {
		t.Fatalf("docs share should have Plan9ShareFlagReadOnly: %+v", p9[0])
	}
	if p9[1].Name != "workspace" || (p9[1].Flags&Plan9ShareFlagReadOnly) != 0 {
		t.Fatalf("workspace share should be writable (no RO flag): %+v", p9[1])
	}

	if vmDoc.Devices.VirtioSerial == nil || vmDoc.Devices.VirtioSerial.Ports["0"].NamedPipe != cfg.ConsolePipePath {
		t.Fatalf("unexpected VirtioSerial config: %+v", vmDoc.Devices.VirtioSerial)
	}
	if vmDoc.Devices.NetworkAdapters["0"].MacAddress != DefaultGuestMAC {
		t.Fatalf("unexpected NetworkAdapters config: %+v", vmDoc.Devices.NetworkAdapters)
	}
}

func TestWindowsHCSProcsAndHostMemory(t *testing.T) {
	if err := VerifyHCSProcs(); err != nil {
		t.Fatalf("VerifyHCSProcs on Hyper-V host: %v", err)
	}

	probe := NewWindowsHostProbe()
	mem, err := probe.GetHostMemory()
	if err != nil {
		t.Fatalf("GetHostMemory: %v", err)
	}
	if mem.TotalMB == 0 || mem.AvailableMB == 0 || mem.RecommendedVMMB < 512 {
		t.Fatalf("unexpected host memory result: %+v", mem)
	}
	if mem.RecommendedVMMB > 8192 {
		t.Fatalf("RecommendedVMMB %d exceeded 8192 MiB cap", mem.RecommendedVMMB)
	}
}

func TestResolveArtifactPathsDetectsSessionData(t *testing.T) {
	dir := t.TempDir()
	sessionData := filepath.Join(dir, "sessiondata.vhdx")
	if err := os.WriteFile(sessionData, []byte("vhdx"), 0o600); err != nil {
		t.Fatalf("WriteFile: %v", err)
	}
	resolved := (VMConfig{BundleDir: dir}).ResolveArtifactPaths()
	if resolved.SessionDataPath != sessionData {
		t.Fatalf("SessionDataPath = %q, want %q", resolved.SessionDataPath, sessionData)
	}
}
