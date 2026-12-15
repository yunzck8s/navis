package monitor

import (
	"context"
	"fmt"
	"strings"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

// ProcessManager lists remote processes and sends strictly validated signals (TERM/KILL, pid > 1).
type ProcessManager struct {
	runner ProbeRunner
}

// NewProcessManager constructs a ProcessManager backed by runner.
func NewProcessManager(runner ProbeRunner) *ProcessManager {
	return &ProcessManager{runner: runner}
}

// ListProcesses returns all remote processes with PID > 1 using the read-only XTMON/1 ps probe.
func (pm *ProcessManager) ListProcesses(ctx context.Context, hostID string) ([]ProcessItem, error) {
	if strings.TrimSpace(hostID) == "" {
		return nil, types.NewError(types.ErrCodeInvalid, "hostId is required")
	}
	if pm.runner == nil {
		return nil, types.NewError(types.ErrCodeDaemonDisconnected, "monitor probe runner not configured")
	}
	cmd, script := BuildProbe([]string{"time", "mem", "ps"})
	raw, err := pm.runner.RunProbe(ctx, hostID, cmd, script)
	if err != nil {
		return nil, err
	}
	return ParseProcessList(raw, 0), nil
}

// SignalProcess sends TERM or KILL to pid on hostID.
// HARD GUARDRAILS:
//   - pid <= 1 (init / kernel) is unconditionally rejected with INVALID (400).
//   - signal MUST normalize to "TERM" or "KILL" (accepting "TERM"/"SIGTERM" and "KILL"/"SIGKILL").
func (pm *ProcessManager) SignalProcess(ctx context.Context, hostID string, pid int, signal string, useSudo bool) error {
	if strings.TrimSpace(hostID) == "" {
		return types.NewError(types.ErrCodeInvalid, "hostId is required")
	}
	if pid <= 1 {
		return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("refusing to signal protected PID %d (must be > 1)", pid))
	}

	normSig, err := normalizeAllowedSignal(signal)
	if err != nil {
		return err
	}
	if pm.runner == nil {
		return types.NewError(types.ErrCodeDaemonDisconnected, "monitor probe runner not configured")
	}

	prefix := ""
	if useSudo {
		prefix = "sudo -n "
	}
	cmd := fmt.Sprintf("%skill -s %s -- %d", prefix, normSig, pid)
	if _, err := pm.runner.RunProbe(ctx, hostID, cmd, ""); err != nil {
		low := strings.ToLower(err.Error())
		if strings.Contains(low, "no such process") {
			return types.WrapError(types.ErrCodeNotFound, fmt.Sprintf("process %d not found", pid), err)
		}
		if useSudo && (strings.Contains(low, "sudo") || strings.Contains(low, "password")) {
			return types.WrapError(types.ErrCodeSudoDenied, "sudo signal denied", err)
		}
		if strings.Contains(low, "operation not permitted") || strings.Contains(low, "permission denied") {
			return types.WrapError(types.ErrCodePermissionDenied, fmt.Sprintf("permission denied signaling PID %d", pid), err)
		}
		return err
	}
	return nil
}

func normalizeAllowedSignal(raw string) (string, error) {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "TERM", "SIGTERM":
		return "TERM", nil
	case "KILL", "SIGKILL":
		return "KILL", nil
	default:
		return "", types.NewError(types.ErrCodeInvalid, fmt.Sprintf("unsupported signal %q (only TERM/SIGTERM and KILL/SIGKILL are allowed)", raw))
	}
}
