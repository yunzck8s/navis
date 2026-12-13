package vm

import (
	"fmt"
	"os"
	"runtime"
	"strings"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const (
	// ServiceVersion is reported in diagnostics and status responses.
	ServiceVersion = "0.1.0"

	// Required VM image bundle artifact filenames.
	ArtifactKernel   = "vmlinux"
	ArtifactInitrd   = "initrd-micro"
	ArtifactRootfs   = "rootfs.vhdx"
	ArtifactNavisBin = "navis-bin.vhdx"

	// Actionable diagnostic error codes.
	DiagErrHyperVUnavailable = "HYPERV_UNAVAILABLE"
	DiagErrVMComputeStopped  = "VMCOMPUTE_STOPPED"
	DiagErrVMBundleMissing   = "VM_BUNDLE_MISSING"
)

// BundleReadiness summarizes whether the required Linux Utility VM image artifacts exist.
type BundleReadiness struct {
	Ready            bool
	BundleDir        string
	MissingArtifacts []string
}

// CheckBundleReadiness checks that vmlinux, initrd-micro, rootfs.vhdx, and navis-bin.vhdx
// exist as non-empty regular files.
func CheckBundleReadiness(cfg VMConfig) BundleReadiness {
	resolved := cfg.ResolveArtifactPaths()
	checks := []struct {
		name string
		path string
	}{
		{ArtifactKernel, resolved.KernelPath},
		{ArtifactInitrd, resolved.InitrdPath},
		{ArtifactRootfs, resolved.RootfsPath},
		{ArtifactNavisBin, resolved.NavisBinPath},
	}

	var missing []string
	for _, item := range checks {
		if item.path == "" {
			missing = append(missing, item.name)
			continue
		}
		fi, err := os.Stat(item.path)
		if err != nil || fi.IsDir() || fi.Size() == 0 {
			missing = append(missing, item.name)
		}
	}

	return BundleReadiness{
		Ready:            len(missing) == 0,
		BundleDir:        resolved.BundleDir,
		MissingArtifacts: missing,
	}
}

// BuildDiagnosticsResult produces the structured vmproto.DiagnosticsResult with live
// Hyper-V availability, bundle readiness, and actionable error codes.
func BuildDiagnosticsResult(
	hv HyperVStatus,
	bundle BundleReadiness,
	vmState string,
	guestConnected bool,
	activeShares int,
	activeProcesses int,
) vmproto.DiagnosticsResult {
	res := vmproto.DiagnosticsResult{
		ServiceVersion:   ServiceVersion,
		Platform:         runtime.GOOS + "/" + runtime.GOARCH,
		HyperVAvailable:  hv.HyperVAvailable,
		VMComputeRunning: hv.VMComputeRunning,
		VMMSRunning:      hv.VMMSRunning,
		BundleReady:      bundle.Ready,
		BundleDir:        bundle.BundleDir,
		MissingArtifacts: bundle.MissingArtifacts,
		VMState:          vmState,
		GuestConnected:   guestConnected,
		ActiveShares:     activeShares,
		ActiveProcesses:  activeProcesses,
	}

	switch {
	case !hv.HyperVAvailable:
		res.ErrorCode = DiagErrHyperVUnavailable
		res.ActionableHint = "Enable the Windows Hyper-V and Virtual Machine Platform features and reboot."
	case !hv.VMComputeRunning:
		res.ErrorCode = DiagErrVMComputeStopped
		res.ActionableHint = "Start the Host Compute Service (vmcompute) via 'net start vmcompute' or Windows Services."
	case !bundle.Ready:
		res.ErrorCode = DiagErrVMBundleMissing
		targetDir := bundle.BundleDir
		if targetDir == "" {
			targetDir = "<unconfigured bundleDir>"
		}
		res.ActionableHint = fmt.Sprintf(
			"Install missing Cowork VM bundle artifacts (%s) into %s.",
			strings.Join(bundle.MissingArtifacts, ", "),
			targetDir,
		)
	}

	return res
}
