package pipe

import (
	"context"
	"sync"
	"time"
)

// IdleSessionChecker monitors active pipe client sessions and VM work,
// automatically invoking OnIdle (typically VM shutdown) once no active
// sessions or processes remain past the configured idle timeout.
type IdleSessionChecker struct {
	mu              sync.Mutex
	timeout         time.Duration
	checkInterval   time.Duration
	activeSessions  int
	lastActivity    time.Time
	idleTriggered   bool
	activeWorkFn    func() int
	isVMRunningFn   func() bool
	onIdle          func(ctx context.Context)
	nowFn           func() time.Time
	stopOnce        sync.Once
	stopCh          chan struct{}
	doneCh          chan struct{}
	started         bool
}

// IdleCheckerConfig configures IdleSessionChecker.
type IdleCheckerConfig struct {
	// Timeout is the idle threshold before triggering OnIdle. <= 0 disables auto-shutdown.
	Timeout time.Duration
	// CheckInterval is how often idle state is evaluated. Defaults to min(Timeout/4, 30s).
	CheckInterval time.Duration
	// ActiveWork returns the number of active guest processes or pinned tasks.
	ActiveWork func() int
	// IsVMRunning reports whether the VM is currently running (if nil, assumed true).
	IsVMRunning func() bool
	// OnIdle is invoked once when the system stays idle past Timeout.
	OnIdle func(ctx context.Context)
	// Now overrides time.Now for deterministic tests.
	Now func() time.Time
}

// NewIdleSessionChecker constructs an IdleSessionChecker.
func NewIdleSessionChecker(cfg IdleCheckerConfig) *IdleSessionChecker {
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	interval := cfg.CheckInterval
	if interval <= 0 {
		if cfg.Timeout > 0 {
			interval = cfg.Timeout / 4
			if interval > 30*time.Second {
				interval = 30 * time.Second
			}
			if interval < 10*time.Millisecond {
				interval = 10 * time.Millisecond
			}
		} else {
			interval = 5 * time.Second
		}
	}
	return &IdleSessionChecker{
		timeout:       cfg.Timeout,
		checkInterval: interval,
		lastActivity:  nowFn(),
		activeWorkFn:  cfg.ActiveWork,
		isVMRunningFn: cfg.IsVMRunning,
		onIdle:        cfg.OnIdle,
		nowFn:         nowFn,
		stopCh:        make(chan struct{}),
		doneCh:        make(chan struct{}),
	}
}

// SessionConnected increments the active pipe client count and resets idle tracking.
func (c *IdleSessionChecker) SessionConnected() {
	c.mu.Lock()
	c.activeSessions++
	c.lastActivity = c.nowFn()
	c.idleTriggered = false
	c.mu.Unlock()
}

// SessionDisconnected decrements the active pipe client count and records the
// timestamp at which the last session disconnected.
func (c *IdleSessionChecker) SessionDisconnected() {
	c.mu.Lock()
	if c.activeSessions > 0 {
		c.activeSessions--
	}
	c.lastActivity = c.nowFn()
	c.mu.Unlock()
}

// MarkActivity records RPC or VM activity and resets the idle timer.
func (c *IdleSessionChecker) MarkActivity() {
	c.mu.Lock()
	c.lastActivity = c.nowFn()
	c.idleTriggered = false
	c.mu.Unlock()
}

// UpdateTimeout updates the idle timeout at runtime (e.g. via configure RPC).
func (c *IdleSessionChecker) UpdateTimeout(d time.Duration) {
	c.mu.Lock()
	c.timeout = d
	c.lastActivity = c.nowFn()
	c.idleTriggered = false
	c.mu.Unlock()
}

// ActiveSessions returns the current number of connected client sessions.
func (c *IdleSessionChecker) ActiveSessions() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.activeSessions
}

// CheckNow evaluates idle conditions immediately and triggers OnIdle if elapsed >= timeout.
// Returns true if OnIdle was triggered on this evaluation.
func (c *IdleSessionChecker) CheckNow(ctx context.Context) bool {
	c.mu.Lock()
	timeout := c.timeout
	if timeout <= 0 || c.idleTriggered {
		c.mu.Unlock()
		return false
	}
	if c.activeSessions > 0 {
		c.lastActivity = c.nowFn()
		c.mu.Unlock()
		return false
	}
	activeWorkFn := c.activeWorkFn
	isVMRunningFn := c.isVMRunningFn
	onIdle := c.onIdle
	now := c.nowFn()
	last := c.lastActivity
	c.mu.Unlock()

	if isVMRunningFn != nil && !isVMRunningFn() {
		return false
	}
	if activeWorkFn != nil && activeWorkFn() > 0 {
		c.mu.Lock()
		c.lastActivity = c.nowFn()
		c.mu.Unlock()
		return false
	}
	if now.Sub(last) < timeout {
		return false
	}

	c.mu.Lock()
	// Re-check under lock to prevent racing with a newly connected session or activity.
	if c.idleTriggered || c.activeSessions > 0 || c.timeout <= 0 || c.nowFn().Sub(c.lastActivity) < c.timeout {
		c.mu.Unlock()
		return false
	}
	c.idleTriggered = true
	c.mu.Unlock()

	if onIdle != nil {
		onIdle(ctx)
	}
	return true
}

// Start runs the background periodic idle check loop until ctx is cancelled or Stop is called.
func (c *IdleSessionChecker) Start(ctx context.Context) {
	c.mu.Lock()
	if c.started {
		c.mu.Unlock()
		return
	}
	c.started = true
	interval := c.checkInterval
	c.mu.Unlock()

	go func() {
		defer close(c.doneCh)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				return
			case <-c.stopCh:
				return
			case <-ticker.C:
				c.CheckNow(ctx)
			}
		}
	}()
}

// Stop stops the background check loop and waits for it to exit.
func (c *IdleSessionChecker) Stop() {
	c.stopOnce.Do(func() {
		close(c.stopCh)
	})
	c.mu.Lock()
	started := c.started
	c.mu.Unlock()
	if started {
		<-c.doneCh
	}
}
