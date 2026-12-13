package vm

import (
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

// ComputeSystemHandle is an opaque handle to a Windows HCS compute system.
type ComputeSystemHandle uintptr

// HCSClient abstracts Windows Host Compute Service (vmcompute.dll) operations so
// production code invokes real vmcompute.dll while unit tests run without booting
// a live Hyper-V Utility VM.
type HCSClient interface {
	CreateComputeSystem(id string, configJSON string) (ComputeSystemHandle, error)
	OpenComputeSystem(id string) (ComputeSystemHandle, error)
	StartComputeSystem(handle ComputeSystemHandle) error
	ShutdownComputeSystem(handle ComputeSystemHandle, optionsJSON string) error
	TerminateComputeSystem(handle ComputeSystemHandle, optionsJSON string) error
	ModifyComputeSystem(handle ComputeSystemHandle, requestJSON string) error
	CloseComputeSystem(handle ComputeSystemHandle) error
}

// HyperVStatus reports live Windows Hyper-V platform & service availability.
type HyperVStatus struct {
	HyperVAvailable    bool
	VMComputeInstalled bool
	VMComputeRunning   bool
	VMMSInstalled      bool
	VMMSRunning        bool
}

// HostProbe queries live host memory and Hyper-V service availability.
type HostProbe interface {
	GetHostMemory() (vmproto.GetHostMemoryResult, error)
	CheckHyperV() HyperVStatus
}

// ComputeRecommendedMemoryMB computes a safe default Cowork VM memory budget in MiB
// from host total and available physical memory.
func ComputeRecommendedMemoryMB(totalMB, availableMB uint64) uint64 {
	const (
		minVMMB uint64 = 512
		maxVMMB uint64 = 8192
	)
	if totalMB == 0 {
		return 2048
	}
	// Target 25% of host total RAM, clamped to [512, 8192] MiB.
	rec := totalMB / 4
	if rec < minVMMB {
		rec = minVMMB
	}
	if rec > maxVMMB {
		rec = maxVMMB
	}
	// Avoid oversubscribing currently available memory if the host is tight.
	if availableMB > 0 && rec > (availableMB*3)/4 {
		rec = (availableMB * 3) / 4
		if rec < minVMMB {
			rec = minVMMB
		}
	}
	// Round down to a 256 MiB boundary when above 512 MiB.
	if rec > minVMMB {
		rec = (rec / 256) * 256
		if rec < minVMMB {
			rec = minVMMB
		}
	}
	return rec
}
