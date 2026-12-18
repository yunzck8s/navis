//go:build windows

package vm

import (
	"encoding/json"
	"errors"
	"fmt"
	"syscall"
	"unsafe"

	"github.com/Microsoft/go-winio/pkg/guid"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
	"golang.org/x/sys/windows"
)

var (
	core                     = windows.NewLazySystemDLL("computecore.dll")
	createOperation          = core.NewProc("HcsCreateOperation")
	closeOperation           = core.NewProc("HcsCloseOperation")
	waitOperation            = core.NewProc("HcsWaitForOperationResult")
	createSystem             = core.NewProc("HcsCreateComputeSystem")
	openSystem               = core.NewProc("HcsOpenComputeSystem")
	getProperties            = core.NewProc("HcsGetComputeSystemProperties")
	startSystem              = core.NewProc("HcsStartComputeSystem")
	shutdownSystem           = core.NewProc("HcsShutDownComputeSystem")
	terminateSystem          = core.NewProc("HcsTerminateComputeSystem")
	modifySystem             = core.NewProc("HcsModifyComputeSystem")
	closeSystem              = core.NewProc("HcsCloseComputeSystem")
	procGlobalMemoryStatusEx = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")
)

// WindowsHCSClient uses the asynchronous ComputeCore API.
type WindowsHCSClient struct{}

func NewWindowsHCSClient() *WindowsHCSClient { return &WindowsHCSClient{} }

func VerifyHCSProcs() error {
	for _, p := range []*windows.LazyProc{createOperation, closeOperation, waitOperation, createSystem, openSystem, getProperties, startSystem, shutdownSystem, terminateSystem, modifySystem, closeSystem} {
		if err := p.Find(); err != nil {
			return fmt.Errorf("hcs: missing computecore.dll export %s: %w", p.Name, err)
		}
	}
	return nil
}

// A successful submission does not mean the VM operation has finished.
// Wait for the completion HRESULT and free the result with LocalFree.
func runOperation(proc *windows.LazyProc, submit func(uintptr) uintptr) (string, error) {
	if err := VerifyHCSProcs(); err != nil {
		return "", err
	}
	op, _, err := createOperation.Call(0, 0)
	if op == 0 {
		return "", fmt.Errorf("hcs: create operation: %w", err)
	}
	defer closeOperation.Call(op)
	hr := submit(op)
	var result string
	if int32(hr) >= 0 {
		var doc *uint16
		hr, _, _ = waitOperation.Call(op, 30000, uintptr(unsafe.Pointer(&doc)))
		if doc != nil {
			result = windows.UTF16PtrToString(doc)
			windows.LocalFree(windows.Handle(unsafe.Pointer(doc)))
		}
	}
	if int32(hr) < 0 {
		return "", fmt.Errorf("hcs: %s failed (HRESULT=0x%08x): %s", proc.Name, uint32(hr), result)
	}
	return result, nil
}

func (c *WindowsHCSClient) CreateComputeSystem(id, configJSON string) (ComputeSystemHandle, error) {
	name, err := windows.UTF16PtrFromString(id)
	if err != nil {
		return 0, err
	}
	cfg, err := windows.UTF16PtrFromString(configJSON)
	if err != nil {
		return 0, err
	}
	var handle ComputeSystemHandle
	_, err = runOperation(createSystem, func(op uintptr) uintptr {
		hr, _, _ := createSystem.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(cfg)), op, 0, uintptr(unsafe.Pointer(&handle)))
		return hr
	})
	if err != nil {
		_ = c.CloseComputeSystem(handle)
		return 0, err
	}
	return handle, nil
}

func (c *WindowsHCSClient) OpenComputeSystem(id string) (ComputeSystemHandle, error) {
	if err := VerifyHCSProcs(); err != nil {
		return 0, err
	}
	name, err := windows.UTF16PtrFromString(id)
	if err != nil {
		return 0, err
	}
	var handle ComputeSystemHandle
	hr, _, _ := openSystem.Call(uintptr(unsafe.Pointer(name)), windows.GENERIC_ALL, uintptr(unsafe.Pointer(&handle)))
	if int32(hr) < 0 {
		return 0, fmt.Errorf("hcs: open failed (HRESULT=0x%08x)", uint32(hr))
	}
	return handle, nil
}

func (c *WindowsHCSClient) RuntimeID(handle ComputeSystemHandle) (guid.GUID, error) {
	doc, err := runOperation(getProperties, func(op uintptr) uintptr {
		hr, _, _ := getProperties.Call(uintptr(handle), op, 0)
		return hr
	})
	if err != nil {
		return guid.GUID{}, err
	}
	var props struct{ RuntimeId string }
	if err := json.Unmarshal([]byte(doc), &props); err != nil {
		return guid.GUID{}, err
	}
	id, err := guid.FromString(props.RuntimeId)
	if err != nil || id == (guid.GUID{}) {
		return guid.GUID{}, fmt.Errorf("hcs: invalid RuntimeId %q", props.RuntimeId)
	}
	return id, nil
}

func runSystemOperation(proc *windows.LazyProc, handle ComputeSystemHandle, options string) error {
	var opt *uint16
	if options != "" {
		var err error
		opt, err = windows.UTF16PtrFromString(options)
		if err != nil {
			return err
		}
	}
	_, err := runOperation(proc, func(op uintptr) uintptr {
		if proc == modifySystem {
			hr, _, _ := proc.Call(uintptr(handle), op, uintptr(unsafe.Pointer(opt)), 0)
			return hr
		}
		hr, _, _ := proc.Call(uintptr(handle), op, uintptr(unsafe.Pointer(opt)))
		return hr
	})
	return err
}

func (c *WindowsHCSClient) StartComputeSystem(h ComputeSystemHandle) error {
	return runSystemOperation(startSystem, h, "")
}
func (c *WindowsHCSClient) ShutdownComputeSystem(h ComputeSystemHandle, options string) error {
	return runSystemOperation(shutdownSystem, h, options)
}
func (c *WindowsHCSClient) TerminateComputeSystem(h ComputeSystemHandle, options string) error {
	return runSystemOperation(terminateSystem, h, options)
}
func (c *WindowsHCSClient) ModifyComputeSystem(h ComputeSystemHandle, request string) error {
	return runSystemOperation(modifySystem, h, request)
}
func (c *WindowsHCSClient) CloseComputeSystem(h ComputeSystemHandle) error {
	if h != 0 {
		closeSystem.Call(uintptr(h))
	}
	return nil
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
