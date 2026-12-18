package vm

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
)

const (
	// DefaultHCSOwner identifies Navis Cowork Utility VMs in HCS.
	DefaultHCSOwner = "NavisCowork"

	// DefaultKernelCmdLine is passed to the Linux Utility VM via LinuxKernelDirect.
	DefaultKernelCmdLine = "root=/dev/sda ro quiet init=/sbin/navis-init"

	// Plan9ShareFlagReadOnly marks a Plan9 share read-only at the hypervisor boundary.
	Plan9ShareFlagReadOnly uint32 = 0x00000001
	// Plan9ShareFlagLinuxMetadata enables Linux extended metadata attributes on Plan9.
	Plan9ShareFlagLinuxMetadata uint32 = 0x00000004
	// Plan9ShareFlagCaseSensitive enables case-sensitive path lookups when supported.
	Plan9ShareFlagCaseSensitive uint32 = 0x00000008

	// DefaultHvSocketSDDL permits SYSTEM and Administrators to bind/connect to VM HvSockets.
	DefaultHvSocketSDDL = "D:P(A;;FA;;;SY)(A;;FA;;;BA)"
)

// VMConfig holds the resolved runtime parameters used to construct an HCS v2 Linux Utility VM.
type VMConfig struct {
	Owner           string
	SessionID       string
	MemoryMB        uint64
	CPUCount        uint32
	BundleDir       string
	KernelPath      string
	InitrdPath      string
	RootfsPath      string
	NavisBinPath    string
	SessionDataPath string
	KernelCmdLine   string
	GuestRPCPort    uint32
	NetworkPort     uint32
	ConsolePipePath string
	NetworkAdapter  *HCSNetworkAdapter
}

// ResolveArtifactPaths populates default kernel/initrd/vhdx paths from BundleDir when
// individual path overrides are not explicitly provided.
func (c VMConfig) ResolveArtifactPaths() VMConfig {
	out := c
	if out.Owner == "" {
		out.Owner = DefaultHCSOwner
	}
	if out.KernelCmdLine == "" {
		out.KernelCmdLine = DefaultKernelCmdLine
		if out.ConsolePipePath != "" {
			out.KernelCmdLine = "console=hvc0 " + out.KernelCmdLine
		}
	}
	if out.GuestRPCPort == 0 {
		out.GuestRPCPort = DefaultGuestRPCPort
	}
	if out.NetworkPort == 0 {
		out.NetworkPort = DefaultNetworkVsockPort
	}
	if out.BundleDir != "" {
		if out.KernelPath == "" {
			out.KernelPath = filepath.Join(out.BundleDir, ArtifactKernel)
		}
		if out.InitrdPath == "" {
			out.InitrdPath = filepath.Join(out.BundleDir, ArtifactInitrd)
		}
		if out.RootfsPath == "" {
			out.RootfsPath = filepath.Join(out.BundleDir, ArtifactRootfs)
		}
		if out.NavisBinPath == "" {
			out.NavisBinPath = filepath.Join(out.BundleDir, ArtifactNavisBin)
		}
		if out.SessionDataPath == "" {
			candidate := filepath.Join(out.BundleDir, "sessiondata.vhdx")
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				out.SessionDataPath = candidate
			}
		}
	}
	if out.MemoryMB == 0 {
		out.MemoryMB = 2048
	}
	if out.CPUCount == 0 {
		cpus := uint32(runtime.NumCPU() / 2)
		if cpus < 2 {
			cpus = 2
		}
		if cpus > 8 {
			cpus = 8
		}
		out.CPUCount = cpus
	}
	return out
}

// HCSSchemaVersion represents HCS v2 SchemaVersion (2.1).
type HCSSchemaVersion struct {
	Major uint32 `json:"Major"`
	Minor uint32 `json:"Minor"`
}

// HCSComputeSystem is the top-level HCS v2 Linux Utility VM creation document.
type HCSComputeSystem struct {
	Owner                             string             `json:"Owner"`
	SchemaVersion                     HCSSchemaVersion   `json:"SchemaVersion"`
	ShouldTerminateOnLastHandleClosed bool               `json:"ShouldTerminateOnLastHandleClosed"`
	VirtualMachine                    *HCSVirtualMachine `json:"VirtualMachine"`
}

// HCSVirtualMachine describes the Hyper-V Utility VM hardware & boot topology.
type HCSVirtualMachine struct {
	StopOnReset     bool                `json:"StopOnReset"`
	Chipset         *HCSChipset         `json:"Chipset"`
	ComputeTopology *HCSComputeTopology `json:"ComputeTopology"`
	Devices         *HCSDevices         `json:"Devices"`
}

// HCSChipset configures direct Linux kernel boot.
type HCSChipset struct {
	LinuxKernelDirect *HCSLinuxKernelDirect `json:"LinuxKernelDirect,omitempty"`
}

// HCSLinuxKernelDirect configures direct vmlinux + initrd-micro boot without BIOS/UEFI overhead.
type HCSLinuxKernelDirect struct {
	KernelFilePath string `json:"KernelFilePath"`
	InitRdPath     string `json:"InitRdPath"`
	KernelCmdLine  string `json:"KernelCmdLine"`
}

// HCSComputeTopology configures dynamic VM memory and vCPU allocation.
type HCSComputeTopology struct {
	Memory    *HCSMemory    `json:"Memory"`
	Processor *HCSProcessor `json:"Processor"`
}

// HCSMemory configures Utility VM RAM settings.
type HCSMemory struct {
	SizeInMB             uint64 `json:"SizeInMB"`
	AllowOvercommit      bool   `json:"AllowOvercommit"`
	EnableDeferredCommit bool   `json:"EnableDeferredCommit"`
}

// HCSProcessor configures Utility VM vCPU count.
type HCSProcessor struct {
	Count uint32 `json:"Count"`
}

// HCSDevices holds SCSI disks, HvSocket service table, Plan9 shares, VirtioSerial, and Network devices.
type HCSDevices struct {
	Scsi            map[string]HCSScsi            `json:"Scsi,omitempty"`
	HvSocket        *HCSHvSocket                  `json:"HvSocket,omitempty"`
	Plan9           *HCSPlan9                     `json:"Plan9,omitempty"`
	VirtioSerial    *HCSVirtioSerial              `json:"VirtioSerial,omitempty"`
	NetworkAdapters map[string]HCSNetworkAdapter  `json:"NetworkAdapters,omitempty"`
}

// HCSScsi represents a virtual SCSI controller and its disk attachments.
type HCSScsi struct {
	Attachments map[string]HCSAttachment `json:"Attachments"`
}

// HCSAttachment represents a single VHDX virtual disk attached to a SCSI LUN.
type HCSAttachment struct {
	Type     string `json:"Type"`
	Path     string `json:"Path"`
	ReadOnly bool   `json:"ReadOnly,omitempty"`
}

// HCSHvSocket configures Hyper-V socket (AF_HYPERV / vsock) service permissions.
type HCSHvSocket struct {
	HvSocketConfig *HCSHvSocketConfig `json:"HvSocketConfig"`
}

// HCSHvSocketConfig holds default SDDLs and per-service GUID entries.
type HCSHvSocketConfig struct {
	DefaultBindSecurityDescriptor    string                              `json:"DefaultBindSecurityDescriptor,omitempty"`
	DefaultConnectSecurityDescriptor string                              `json:"DefaultConnectSecurityDescriptor,omitempty"`
	ServiceTable                     map[string]HCSHvSocketServiceConfig `json:"ServiceTable"`
}

// HCSHvSocketServiceConfig configures a single AF_HYPERV service GUID endpoint.
type HCSHvSocketServiceConfig struct {
	BindSecurityDescriptor    string `json:"BindSecurityDescriptor,omitempty"`
	ConnectSecurityDescriptor string `json:"ConnectSecurityDescriptor,omitempty"`
	AllowWildcardBinds        bool   `json:"AllowWildcardBinds"`
}

// HCSPlan9 holds Plan9 host-to-guest directory shares.
type HCSPlan9 struct {
	Shares []HCSPlan9Share `json:"Shares"`
}

// HCSPlan9Share describes one Plan9 directory share exposed to the Linux Utility VM.
type HCSPlan9Share struct {
	Name       string `json:"Name"`
	AccessName string `json:"AccessName"`
	Path       string `json:"Path"`
	Port       int32  `json:"Port"`
	Flags      uint32 `json:"Flags,omitempty"`
}

// HCSVirtioSerial configures virtio-serial console/diagnostic pipes.
type HCSVirtioSerial struct {
	Ports map[string]HCSVirtioSerialPort `json:"Ports"`
}

// HCSVirtioSerialPort binds a guest virtio-serial port to a host named pipe.
type HCSVirtioSerialPort struct {
	NamedPipe string `json:"NamedPipe"`
}

// HCSNetworkAdapter optionally attaches an HNS/virtual NIC when configured.
type HCSNetworkAdapter struct {
	EndpointID string `json:"EndpointId,omitempty"`
	MacAddress string `json:"MacAddress,omitempty"`
}

// HCSModifySettingRequest is the HCS v2 JSON envelope for HcsModifyComputeSystem.
type HCSModifySettingRequest struct {
	ResourcePath string `json:"ResourcePath"`
	RequestType  string `json:"RequestType"` // "Add", "Remove", "Update"
	Settings     any    `json:"Settings,omitempty"`
}

// BuildHCSConfig constructs a validated HCS v2.1 Linux Utility VM definition.
func BuildHCSConfig(cfg VMConfig, shares []Plan9ShareState) (*HCSComputeSystem, error) {
	resolved := cfg.ResolveArtifactPaths()
	if resolved.KernelPath == "" {
		return nil, errors.New("hcs: kernel path (vmlinux) is required")
	}
	if resolved.InitrdPath == "" {
		return nil, errors.New("hcs: initrd path (initrd-micro) is required")
	}
	if resolved.RootfsPath == "" {
		return nil, errors.New("hcs: rootfs path (rootfs.vhdx) is required")
	}
	if resolved.NavisBinPath == "" {
		return nil, errors.New("hcs: navis-bin path (navis-bin.vhdx) is required")
	}

	attachments := map[string]HCSAttachment{
		"0": {
			Type:     "VirtualDisk",
			Path:     resolved.RootfsPath,
			ReadOnly: true,
		},
		"1": {
			Type:     "VirtualDisk",
			Path:     resolved.NavisBinPath,
			ReadOnly: true,
		},
	}
	if resolved.SessionDataPath != "" {
		attachments["2"] = HCSAttachment{
			Type:     "VirtualDisk",
			Path:     resolved.SessionDataPath,
			ReadOnly: false,
		}
	}

	rpcGUID := VsockPortToServiceGUIDString(resolved.GuestRPCPort)
	netGUID := VsockPortToServiceGUIDString(resolved.NetworkPort)
	serviceTable := map[string]HCSHvSocketServiceConfig{
		rpcGUID: {
			BindSecurityDescriptor:    DefaultHvSocketSDDL,
			ConnectSecurityDescriptor: DefaultHvSocketSDDL,
			AllowWildcardBinds:        true,
		},
		netGUID: {
			BindSecurityDescriptor:    DefaultHvSocketSDDL,
			ConnectSecurityDescriptor: DefaultHvSocketSDDL,
			AllowWildcardBinds:        true,
		},
	}

	plan9Shares := make([]HCSPlan9Share, 0, len(shares))
	for _, s := range shares {
		if !s.Active {
			continue
		}
		plan9Shares = append(plan9Shares, s.ToHCSPlan9Share())
	}
	sort.Slice(plan9Shares, func(i, j int) bool {
		return plan9Shares[i].Name < plan9Shares[j].Name
	})

	devices := &HCSDevices{
		Scsi: map[string]HCSScsi{
			"0": {Attachments: attachments},
		},
		HvSocket: &HCSHvSocket{
			HvSocketConfig: &HCSHvSocketConfig{
				DefaultBindSecurityDescriptor:    DefaultHvSocketSDDL,
				DefaultConnectSecurityDescriptor: DefaultHvSocketSDDL,
				ServiceTable:                     serviceTable,
			},
		},
		Plan9: &HCSPlan9{
			Shares: plan9Shares,
		},
	}

	if resolved.ConsolePipePath != "" {
		devices.VirtioSerial = &HCSVirtioSerial{
			Ports: map[string]HCSVirtioSerialPort{
				"0": {NamedPipe: resolved.ConsolePipePath},
			},
		}
	}
	if resolved.NetworkAdapter != nil {
		devices.NetworkAdapters = map[string]HCSNetworkAdapter{
			"0": *resolved.NetworkAdapter,
		}
	}

	return &HCSComputeSystem{
		Owner: resolved.Owner,
		SchemaVersion: HCSSchemaVersion{
			Major: 2,
			Minor: 1,
		},
		ShouldTerminateOnLastHandleClosed: true,
		VirtualMachine: &HCSVirtualMachine{
			StopOnReset: true,
			Chipset: &HCSChipset{
				LinuxKernelDirect: &HCSLinuxKernelDirect{
					KernelFilePath: resolved.KernelPath,
					InitRdPath:     resolved.InitrdPath,
					KernelCmdLine:  resolved.KernelCmdLine,
				},
			},
			ComputeTopology: &HCSComputeTopology{
				Memory: &HCSMemory{
					SizeInMB:             resolved.MemoryMB,
					AllowOvercommit:      true,
					EnableDeferredCommit: true,
				},
				Processor: &HCSProcessor{
					Count: resolved.CPUCount,
				},
			},
			Devices: devices,
		},
	}, nil
}

// MarshalHCSConfig builds and serializes an HCS v2.1 compute system JSON document.
func MarshalHCSConfig(cfg VMConfig, shares []Plan9ShareState) ([]byte, error) {
	doc, err := BuildHCSConfig(cfg, shares)
	if err != nil {
		return nil, err
	}
	return json.Marshal(doc)
}

// MarshalPlan9ModifyRequest serializes an HCS v2 Plan9 share Add or Remove modification request.
func MarshalPlan9ModifyRequest(requestType string, share HCSPlan9Share) (string, error) {
	if requestType != "Add" && requestType != "Remove" {
		return "", fmt.Errorf("hcs: unsupported Plan9 modify request type %q", requestType)
	}
	req := HCSModifySettingRequest{
		ResourcePath: "VirtualMachine/Devices/Plan9/Shares",
		RequestType:  requestType,
		Settings:     share,
	}
	b, err := json.Marshal(req)
	if err != nil {
		return "", err
	}
	return string(b), nil
}
