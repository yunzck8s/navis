//go:build windows

package vm

import (
	"errors"
	"fmt"
	"syscall"
	"unsafe"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
	"golang.org/x/sys/windows"
)

var (
	modVMCompute                  = windows.NewLazySystemDLL("vmcompute.dll")
	procHcsCreateComputeSystem    = modVMCompute.NewProc("HcsCreateComputeSystem")
	procHcsOpenComputeSystem      = modVMCompute.NewProc("HcsOpenComputeSystem")
	procHcsStartComputeSystem     = modVMCompute.NewProc("HcsStartComputeSystem")
	procHcsShutdownComputeSystem  = modVMCompute.NewProc("HcsShutdownComputeSystem")
	procHcsTerminateComputeSystem = modVMCompute.NewProc("HcsTerminateComputeSystem")
	procHcsModifyComputeSystem    = modVMCompute.NewProc("HcsModifyComputeSystem")
	procHcsCloseComputeSystem     = modVMCompute.NewProc("HcsCloseComputeSystem")

	modOle32          = windows.NewLazySystemDLL("ole32.dll")
	procCoTaskMemFree = modOle32.NewProc("CoTaskMemFree")

	modKernel32              = windows.NewLazySystemDLL("kernel32.dll")
	procGlobalMemoryStatusEx = modKernel32.NewProc("GlobalMemoryStatusEx")
)

const (
	// hcsPendingHRESULT represents HCS_S_PENDING / ERROR_IO_PENDING returned for async calls.
	hcsIOPendingHRESULT = 0x800703E5
	hcsSPendingHRESULT  = 0x00370108
)

// WindowsHCSClient invokes the real Windows Host Compute Service API in vmcompute.dll.
type WindowsHCSClient struct{}

// NewWindowsHCSClient returns a production HCSClient backed by vmcompute.dll.
func NewWindowsHCSClient() *WindowsHCSClient {
	return &WindowsHCSClient{}
}

// VerifyHCSProcs verifies that vmcompute.dll and all required HCS v2 exports resolve on this host.
func VerifyHCSProcs() error {
	procs := []*windows.LazyProc{
		procHcsCreateComputeSystem,
		procHcsOpenComputeSystem,
		procHcsStartComputeSystem,
		procHcsShutdownComputeSystem,
		procHcsTerminateComputeSystem,
		procHcsModifyComputeSystem,
		procHcsCloseComputeSystem,
	}
	for _, p := range procs {
		if err := p.Find(); err != nil {
			return fmt.Errorf("hcs: missing vmcompute.dll export %s: %w", p.Name, err)
		}
	}
	return nil
}

func freeCoTaskMem(ptr *uint16) {
	if ptr != nil {
		_, _, _ = procCoTaskMemFree.Call(uintptr(unsafe.Pointer(ptr)))
	}
}

func consumeHCSResult(resultPtr *uint16) string {
	if resultPtr == nil {
		return ""
	}
	defer freeCoTaskMem(resultPtr)
	return windows.UTF16PtrToString(resultPtr)
}

func checkHCSHRESULT(op string, hr uintptr, resultJSON string) error {
	code := uint32(hr)
	if code == 0 || code == hcsIOPendingHRESULT || code == hcsSPendingHRESULT {
		return nil
	}
	if resultJSON != "" {
		return fmt.Errorf("hcs: %s failed (HRESULT=0x%08x): %s", op, code, resultJSON)
	}
	return fmt.Errorf("hcs: %s failed (HRESULT=0x%08x)", op, code)
}

// CreateComputeSystem creates a new HCS compute system via vmcompute.dll!HcsCreateComputeSystem.
func (c *WindowsHCSClient) CreateComputeSystem(id string, configJSON string) (ComputeSystemHandle, error) {
	if err := procHcsCreateComputeSystem.Find(); err != nil {
		return 0, fmt.Errorf("hcs: vmcompute.dll unavailable: %w", err)
	}
	idPtr, err := windows.UTF16PtrFromString(id)
	if err != nil {
		return 0, err
	}
	cfgPtr, err := windows.UTF16PtrFromString(configJSON)
	if err != nil {
		return 0, err
	}
	var handle uintptr
	var resultPtr *uint16
	hr, _, _ := procHcsCreateComputeSystem.Call(
		uintptr(unsafe.Pointer(idPtr)),
		uintptr(unsafe.Pointer(cfgPtr)),
		0, // identity token (NULL = current security context)
		uintptr(unsafe.Pointer(&handle)),
		uintptr(unsafe.Pointer(&resultPtr)),
	)
	resStr := consumeHCSResult(resultPtr)
	if err := checkHCSHRESULT("HcsCreateComputeSystem", hr, resStr); err != nil {
		return 0, err
	}
	return ComputeSystemHandle(handle), nil
}

// OpenComputeSystem opens an existing HCS compute system via vmcompute.dll!HcsOpenComputeSystem.
func (c *WindowsHCSClient) OpenComputeSystem(id string) (ComputeSystemHandle, error) {
	if err := procHcsOpenComputeSystem.Find(); err != nil {
		return 0, fmt.Errorf("hcs: vmcompute.dll unavailable: %w", err)
	}
	idPtr, err := windows.UTF16PtrFromString(id)
	if err != nil {
		return 0, err
	}
	var handle uintptr
	var resultPtr *uint16
	hr, _, _ := procHcsOpenComputeSystem.Call(
		uintptr(unsafe.Pointer(idPtr)),
		uintptr(unsafe.Pointer(&handle)),
		uintptr(unsafe.Pointer(&resultPtr)),
	)
	resStr := consumeHCSResult(resultPtr)
	if err := checkHCSHRESULT("HcsOpenComputeSystem", hr, resStr); err != nil {
		return 0, err
	}
	return ComputeSystemHandle(handle), nil
}

// StartComputeSystem starts an HCS compute system via vmcompute.dll!HcsStartComputeSystem.
func (c *WindowsHCSClient) StartComputeSystem(handle ComputeSystemHandle) error {
	if err := procHcsStartComputeSystem.Find(); err != nil {
		return fmt.Errorf("hcs: vmcompute.dll unavailable: %w", err)
	}
	var resultPtr *uint16
	hr, _, _ := procHcsStartComputeSystem.Call(
		uintptr(handle),
		0, // options
		uintptr(unsafe.Pointer(&resultPtr)),
	)
	resStr := consumeHCSResult(resultPtr)
	return checkHCSHRESULT("HcsStartComputeSystem", hr, resStr)
}

// ShutdownComputeSystem initiates a graceful shutdown via vmcompute.dll!HcsShutdownComputeSystem.
func (c *WindowsHCSClient) ShutdownComputeSystem(handle ComputeSystemHandle, optionsJSON string) error {
	if err := procHcsShutdownComputeSystem.Find(); err != nil {
		return fmt.Errorf("hcs: vmcompute.dll unavailable: %w", err)
	}
	var optPtr *uint16
	if optionsJSON != "" {
		var err error
		optPtr, err = windows.UTF16PtrFromString(optionsJSON)
		if err != nil {
			return err
		}
	}
	var resultPtr *uint16
	hr, _, _ := procHcsShutdownComputeSystem.Call(
		uintptr(handle),
		uintptr(unsafe.Pointer(optPtr)),
		uintptr(unsafe.Pointer(&resultPtr)),
	)
	resStr := consumeHCSResult(resultPtr)
	return checkHCSHRESULT("HcsShutdownComputeSystem", hr, resStr)
}

// TerminateComputeSystem forcefully terminates a compute system via vmcompute.dll!HcsTerminateComputeSystem.
func (c *WindowsHCSClient) TerminateComputeSystem(handle ComputeSystemHandle, optionsJSON string) error {
	if err := procHcsTerminateComputeSystem.Find(); err != nil {
		return fmt.Errorf("hcs: vmcompute.dll unavailable: %w", err)
	}
	var optPtr *uint16
	if optionsJSON != "" {
		var err error
		optPtr, err = windows.UTF16PtrFromString(optionsJSON)
		if err != nil {
			return err
		}
	}
	var resultPtr *uint16
	hr, _, _ := procHcsTerminateComputeSystem.Call(
		uintptr(handle),
		uintptr(unsafe.Pointer(optPtr)),
		uintptr(unsafe.Pointer(&resultPtr)),
	)
	resStr := consumeHCSResult(resultPtr)
	return checkHCSHRESULT("HcsTerminateComputeSystem", hr, resStr)
}

// ModifyComputeSystem modifies a running HCS compute system (e.g. Plan9 shares) via
// vmcompute.dll!HcsModifyComputeSystem.
func (c *WindowsHCSClient) ModifyComputeSystem(handle ComputeSystemHandle, requestJSON string) error {
	if err := procHcsModifyComputeSystem.Find(); err != nil {
		return fmt.Errorf("hcs: vmcompute.dll unavailable: %w", err)
	}
	reqPtr, err := windows.UTF16PtrFromString(requestJSON)
	if err != nil {
		return err
	}
	var resultPtr *uint16
	hr, _, _ := procHcsModifyComputeSystem.Call(
		uintptr(handle),
		uintptr(unsafe.Pointer(reqPtr)),
		uintptr(unsafe.Pointer(&resultPtr)),
	)
	resStr := consumeHCSResult(resultPtr)
	return checkHCSHRESULT("HcsModifyComputeSystem", hr, resStr)
}

// CloseComputeSystem closes an HCS handle via vmcompute.dll!HcsCloseComputeSystem.
func (c *WindowsHCSClient) CloseComputeSystem(handle ComputeSystemHandle) error {
	if handle == 0 {
		return nil
	}
	if err := procHcsCloseComputeSystem.Find(); err != nil {
		return fmt.Errorf("hcs: vmcompute.dll unavailable: %w", err)
	}
	hr, _, _ := procHcsCloseComputeSystem.Call(uintptr(handle))
	return checkHCSHRESULT("HcsCloseComputeSystem", hr, "")
}

type memoryStatusEx struct {
	Length               uint32
	MemoryLoad           uint32
	TotalPhys            uint64
	AvailPhys            uint64
	TotalPageFile        uint64
	AvailPageFile        uint64
	TotalVirtual         uint64
	AvailVirtual         uint64
	AvailExtendedVirtual uint64
}

// WindowsHostProbe queries real host RAM via GlobalMemoryStatusEx and Hyper-V service
// status (`vmcompute` and `vmms`) via Windows Service Control Manager.
type WindowsHostProbe struct{}

// NewWindowsHostProbe returns a live Windows HostProbe.
func NewWindowsHostProbe() *WindowsHostProbe {
	return &WindowsHostProbe{}
}

// GetHostMemory queries live physical memory via kernel32.dll!GlobalMemoryStatusEx.
func (p *WindowsHostProbe) GetHostMemory() (vmproto.GetHostMemoryResult, error) {
	var ms memoryStatusEx
	ms.Length = uint32(unsafe.Sizeof(ms))
	r1, _, e1 := procGlobalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&ms)))
	if r1 == 0 {
		if e1 != nil && e1 != syscall.Errno(0) {
			return vmproto.GetHostMemoryResult{}, fmt.Errorf("GlobalMemoryStatusEx: %w", e1)
		}
		return vmproto.GetHostMemoryResult{}, errors.New("GlobalMemoryStatusEx failed")
	}
	totalMB := ms.TotalPhys / (1024 * 1024)
	availMB := ms.AvailPhys / (1024 * 1024)
	return vmproto.GetHostMemoryResult{
		TotalMB:         totalMB,
		AvailableMB:     availMB,
		RecommendedVMMB: ComputeRecommendedMemoryMB(totalMB, availMB),
	}, nil
}

// CheckHyperV queries the live status of the Windows `vmcompute` and `vmms` services
// using read-only SCM access (works for both Administrators and non-elevated users).
func (p *WindowsHostProbe) CheckHyperV() HyperVStatus {
	var st HyperVStatus
	dllOK := VerifyHCSProcs() == nil

	scm, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		// Fall back solely to DLL availability if SCM connection fails.
		st.HyperVAvailable = dllOK
		return st
	}
	defer windows.CloseServiceHandle(scm)

	st.VMComputeInstalled, st.VMComputeRunning = queryWindowsService(scm, "vmcompute")
	st.VMMSInstalled, st.VMMSRunning = queryWindowsService(scm, "vmms")
	st.HyperVAvailable = dllOK && st.VMComputeInstalled
	return st
}

func queryWindowsService(scm windows.Handle, name string) (installed bool, running bool) {
	namePtr, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return false, false
	}
	svcHandle, err := windows.OpenService(scm, namePtr, windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return false, false
	}
	defer windows.CloseServiceHandle(svcHandle)

	var status windows.SERVICE_STATUS
	if err := windows.QueryServiceStatus(svcHandle, &status); err != nil {
		return true, false
	}
	return true, status.CurrentState == windows.SERVICE_RUNNING
}
