package pipe

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestIdleSessionCheckerTriggersAfterTimeout(t *testing.T) {
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	var activeProcs atomic.Int32
	var vmRunning atomic.Bool
	vmRunning.Store(true)

	var shutdownCalls atomic.Int32
	checker := NewIdleSessionChecker(IdleCheckerConfig{
		Timeout:     5 * time.Minute,
		ActiveWork:  func() int { return int(activeProcs.Load()) },
		IsVMRunning: func() bool { return vmRunning.Load() },
		OnIdle: func(_ context.Context) {
			shutdownCalls.Add(1)
		},
		Now: func() time.Time { return now },
	})

	ctx := context.Background()

	// Connected session prevents idle shutdown even after 10 minutes.
	checker.SessionConnected()
	now = now.Add(10 * time.Minute)
	if checker.CheckNow(ctx) {
		t.Fatal("should not trigger idle while session is connected")
	}

	// Disconnect session, but an active guest process keeps VM alive.
	activeProcs.Store(1)
	checker.SessionDisconnected()
	now = now.Add(10 * time.Minute)
	if checker.CheckNow(ctx) {
		t.Fatal("should not trigger idle while guest process is active")
	}

	// Process finishes, but only 4 minutes elapsed -> still below 5m threshold.
	activeProcs.Store(0)
	now = now.Add(4 * time.Minute)
	if checker.CheckNow(ctx) {
		t.Fatal("should not trigger idle before timeout elapses")
	}

	// Cross 5 minute threshold -> triggers shutdown exactly once.
	now = now.Add(2 * time.Minute)
	if !checker.CheckNow(ctx) {
		t.Fatal("expected idle shutdown to trigger once timeout elapsed")
	}
	if shutdownCalls.Load() != 1 {
		t.Fatalf("shutdownCalls = %d, want 1", shutdownCalls.Load())
	}

	// Repeated checks while idle must not fire twice.
	now = now.Add(10 * time.Minute)
	if checker.CheckNow(ctx) {
		t.Fatal("idle shutdown should not fire repeatedly for same idle episode")
	}

	// New session connects and disconnects -> resets trigger for next idle period.
	checker.SessionConnected()
	checker.SessionDisconnected()
	now = now.Add(6 * time.Minute)
	if !checker.CheckNow(ctx) {
		t.Fatal("expected idle shutdown to trigger again after new session ended")
	}
	if shutdownCalls.Load() != 2 {
		t.Fatalf("shutdownCalls = %d, want 2", shutdownCalls.Load())
	}
}

func TestIdleSessionCheckerBackgroundTicker(t *testing.T) {
	triggered := make(chan struct{}, 1)
	checker := NewIdleSessionChecker(IdleCheckerConfig{
		Timeout:       60 * time.Millisecond,
		CheckInterval: 15 * time.Millisecond,
		ActiveWork:    func() int { return 0 },
		IsVMRunning:   func() bool { return true },
		OnIdle: func(_ context.Context) {
			select {
			case triggered <- struct{}{}:
			default:
			}
		},
	})

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()

	checker.Start(ctx)
	defer checker.Stop()

	select {
	case <-triggered:
	case <-ctx.Done():
		t.Fatal("timed out waiting for background IdleSessionChecker trigger")
	}
}
