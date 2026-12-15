package monitor

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

const (
	DefaultBaseInterval    = 5 * time.Second
	MinBaseInterval        = 3 * time.Second
	MaxBaseInterval        = 60 * time.Second
	DefaultFirstCPUDelay   = 200 * time.Millisecond
	DefaultTypingQuiet     = 1500 * time.Millisecond
	MaxDutyCycleWait       = 5 * time.Minute
	HighCPUThresholdPct    = 85.0
	RecoverCPUThresholdPct = 75.0
	HighCPUTriggerStreak   = 3
	MaxFailureStreak       = 4
)

// SchedulerOptions configures monitor intervals and self-protection timings (overridable for tests).
type SchedulerOptions struct {
	BaseInterval    time.Duration
	MinBaseInterval time.Duration
	FirstCPUDelay   time.Duration
	TypingQuiet     time.Duration
	NowFunc         func() time.Time
}

func (o SchedulerOptions) withDefaults() SchedulerOptions {
	if o.BaseInterval <= 0 {
		o.BaseInterval = DefaultBaseInterval
	}
	if o.MinBaseInterval <= 0 {
		o.MinBaseInterval = MinBaseInterval
	}
	if o.FirstCPUDelay <= 0 {
		o.FirstCPUDelay = DefaultFirstCPUDelay
	}
	if o.TypingQuiet <= 0 {
		o.TypingQuiet = DefaultTypingQuiet
	}
	if o.NowFunc == nil {
		o.NowFunc = func() time.Time { return time.Now().UTC() }
	}
	return o
}

type monitorSub struct {
	id         string
	reqID      string
	sections   []string
	intervalMs int
	send       func(types.WsServerFrame)
}

type hostMonitor struct {
	hostID string
	cancel context.CancelFunc
	wakeCh chan struct{}

	mu              sync.Mutex
	subs            map[string]*monitorSub
	baseline        *Baseline
	lastMediumAt    time.Time
	lastSlowAt      time.Time
	lastProcessAt   time.Time
	lastTypingAt    time.Time
	highCPUStreak   int
	cpuMultiplier   int
	failStreak      int
	gpuUnsupported  bool
	pausedBackoff   bool
	pausedBastion   bool
	execUnavailable bool
}

// Scheduler manages per-host ref-counted XTMON/1 polling loops with tiered cadence
// and four server self-protection guards (§3.4).
type Scheduler struct {
	runner ProbeRunner
	opts   SchedulerOptions

	mu     sync.Mutex
	hosts  map[string]*hostMonitor
	nextID int
	closed bool
	wg     sync.WaitGroup
}

// NewScheduler constructs a monitor Scheduler backed by runner.
func NewScheduler(runner ProbeRunner, opts SchedulerOptions) *Scheduler {
	return &Scheduler{
		runner: runner,
		opts:   opts.withDefaults(),
		hosts:  make(map[string]*hostMonitor),
	}
}

// Close stops all active monitor goroutines cleanly.
func (s *Scheduler) Close() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	for _, hm := range s.hosts {
		if hm.cancel != nil {
			hm.cancel()
		}
	}
	s.hosts = make(map[string]*hostMonitor)
	s.mu.Unlock()
	s.wg.Wait()
}

// NotifyUserTyping records terminal keystroke activity on hostID to trigger the
// 1500ms typing quiet delay (§3.4).
func (s *Scheduler) NotifyUserTyping(hostID string) {
	if hostID == "" {
		return
	}
	s.mu.Lock()
	hm, ok := s.hosts[hostID]
	s.mu.Unlock()
	if !ok {
		return
	}
	hm.mu.Lock()
	hm.lastTypingAt = s.opts.NowFunc()
	hm.mu.Unlock()
}

// SetBastionPaused pauses or resumes monitoring when a JumpServer / bastion menu is active.
func (s *Scheduler) SetBastionPaused(hostID string, paused bool) {
	s.mu.Lock()
	hm, ok := s.hosts[hostID]
	s.mu.Unlock()
	if !ok {
		return
	}
	hm.mu.Lock()
	hm.pausedBastion = paused
	hm.mu.Unlock()
	if paused {
		s.broadcastStatus(hm, "paused_bastion", 0, "paused while bastion/JumpServer prompt is active")
	} else {
		s.broadcastStatus(hm, "active", 1, "")
		wake(hm.wakeCh)
	}
}

// HandleResetBackoff implements types.MonitorFrameHandler for monitor.reset_backoff.
func (s *Scheduler) HandleResetBackoff(_ context.Context, hostID string) error {
	s.mu.Lock()
	hm, ok := s.hosts[hostID]
	s.mu.Unlock()
	if !ok {
		return nil
	}
	hm.mu.Lock()
	hm.failStreak = 0
	hm.highCPUStreak = 0
	hm.cpuMultiplier = 1
	hm.pausedBackoff = false
	hm.mu.Unlock()
	s.broadcastStatus(hm, "active", 1, "")
	wake(hm.wakeCh)
	return nil
}

// HandleSubscribe implements types.MonitorFrameHandler for /ws/ssh monitor.sub.
func (s *Scheduler) HandleSubscribe(
	ctx context.Context,
	reqID, hostID string,
	sections []string,
	intervalMs int,
	send func(types.WsServerFrame),
) error {
	if strings.TrimSpace(hostID) == "" {
		return types.NewError(types.ErrCodeInvalid, "hostId is required for monitor.sub")
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return types.NewError(types.ErrCodeDaemonDisconnected, "monitor scheduler is closed")
	}
	s.nextID++
	subID := fmt.Sprintf("msub_%d", s.nextID)
	sub := &monitorSub{
		id:         subID,
		reqID:      reqID,
		sections:   append([]string(nil), sections...),
		intervalMs: intervalMs,
		send:       send,
	}

	hm, exists := s.hosts[hostID]
	if !exists {
		loopCtx, cancel := context.WithCancel(context.Background())
		hm = &hostMonitor{
			hostID:        hostID,
			cancel:        cancel,
			wakeCh:        make(chan struct{}, 1),
			subs:          make(map[string]*monitorSub),
			cpuMultiplier: 1,
		}
		s.hosts[hostID] = hm
		s.wg.Add(1)
		go s.runHostLoop(loopCtx, hm)
	}
	hm.mu.Lock()
	hm.subs[subID] = sub
	unavail := hm.execUnavailable
	pausedB := hm.pausedBastion
	pausedF := hm.pausedBackoff
	hm.mu.Unlock()
	s.mu.Unlock()

	switch {
	case unavail:
		send(types.WsServerFrame{Op: "monitor.status", ReqID: reqID, HostID: hostID, State: "unavailable", Reason: "exec disabled on remote host"})
	case pausedB:
		send(types.WsServerFrame{Op: "monitor.status", ReqID: reqID, HostID: hostID, State: "paused_bastion"})
	case pausedF:
		send(types.WsServerFrame{Op: "monitor.status", ReqID: reqID, HostID: hostID, State: "paused_backoff"})
	default:
		send(types.WsServerFrame{Op: "monitor.status", ReqID: reqID, HostID: hostID, State: "active", ThrottleMultiplier: 1})
		wake(hm.wakeCh)
	}

	<-ctx.Done()

	s.mu.Lock()
	hm.mu.Lock()
	delete(hm.subs, subID)
	empty := len(hm.subs) == 0
	hm.mu.Unlock()
	if empty {
		if cur, ok := s.hosts[hostID]; ok && cur == hm {
			delete(s.hosts, hostID)
		}
		if hm.cancel != nil {
			hm.cancel()
		}
	}
	s.mu.Unlock()
	return nil
}

// CollectOnce runs a one-shot XTMON/1 probe (with 200ms CPU follow-up if needed) for API/MCP callers.
func (s *Scheduler) CollectOnce(ctx context.Context, hostID string, uiCards []string) (Snapshot, error) {
	sections := SectionsForUICards(uiCards)
	cmd, script := BuildProbe(sections)
	start := s.opts.NowFunc()
	raw, err := s.runner.RunProbe(ctx, hostID, cmd, script)
	if err != nil {
		return Snapshot{}, err
	}
	dur := s.opts.NowFunc().Sub(start).Milliseconds()
	snap, base := ParseXtmonOutput(hostID, raw, dur, s.opts.NowFunc(), nil)

	// 200ms lightweight CPU follow-up so one-shot callers also receive real CPU%.
	if base.HasCPU {
		t := time.NewTimer(s.opts.FirstCPUDelay)
		select {
		case <-t.C:
		case <-ctx.Done():
			t.Stop()
			return snap, nil
		}
		cpuCmd, cpuScript := BuildProbe([]string{"time", "cpu"})
		cStart := s.opts.NowFunc()
		if raw2, err2 := s.runner.RunProbe(ctx, hostID, cpuCmd, cpuScript); err2 == nil {
			dur2 := s.opts.NowFunc().Sub(cStart).Milliseconds()
			snap, _ = ParseXtmonOutput(hostID, raw2, dur2, s.opts.NowFunc(), base)
		}
	}
	return snap, nil
}

func (s *Scheduler) runHostLoop(ctx context.Context, hm *hostMonitor) {
	defer s.wg.Done()

	for {
		if ctx.Err() != nil {
			return
		}

		hm.mu.Lock()
		if hm.execUnavailable || hm.pausedBastion || hm.pausedBackoff || len(hm.subs) == 0 {
			hm.mu.Unlock()
			select {
			case <-ctx.Done():
				return
			case <-hm.wakeCh:
				continue
			}
		}

		// Guard 4: 1500ms typing quiet delay.
		now := s.opts.NowFunc()
		if !hm.lastTypingAt.IsZero() {
			sinceType := now.Sub(hm.lastTypingAt)
			if sinceType < s.opts.TypingQuiet {
				waitDur := s.opts.TypingQuiet - sinceType
				hm.mu.Unlock()
				if !sleepOrWake(ctx, waitDur, hm.wakeCh) {
					return
				}
				continue
			}
		}

		baseInterval, wantedCards := s.aggregateSubscriptionPrefs(hm)
		sections := s.selectTieredSections(hm, wantedCards, baseInterval, now)
		firstSample := hm.baseline == nil
		prevBase := hm.baseline
		hm.mu.Unlock()

		cmd, script := BuildProbe(sections)
		start := s.opts.NowFunc()
		raw, err := s.runner.RunProbe(ctx, hm.hostID, cmd, script)
		sampleDur := s.opts.NowFunc().Sub(start)

		if err != nil {
			if ctx.Err() != nil {
				return
			}
			waitDur := s.handleProbeError(hm, baseInterval, err)
			if waitDur > 0 && !sleepOrWake(ctx, waitDur, hm.wakeCh) {
				return
			}
			continue
		}

		snap, nextBase := ParseXtmonOutput(hm.hostID, raw, sampleDur.Milliseconds(), s.opts.NowFunc(), prevBase)
		s.updateSuccessState(hm, nextBase, snap, sections)
		s.broadcastSnapshot(hm, snap)

		// First-sample 200ms CPU follow-up for instant CPU% readout (§3.4).
		if firstSample && nextBase.HasCPU {
			if !sleepOrWake(ctx, s.opts.FirstCPUDelay, nil) {
				return
			}
			cpuCmd, cpuScript := BuildProbe([]string{"time", "cpu"})
			cStart := s.opts.NowFunc()
			if raw2, err2 := s.runner.RunProbe(ctx, hm.hostID, cpuCmd, cpuScript); err2 == nil {
				dur2 := s.opts.NowFunc().Sub(cStart).Milliseconds()
				snap2, nextBase2 := ParseXtmonOutput(hm.hostID, raw2, dur2, s.opts.NowFunc(), nextBase)
				hm.mu.Lock()
				hm.baseline = nextBase2
				hm.mu.Unlock()
				s.broadcastSnapshot(hm, snap2)
			}
		}

		// Compute next sleep honoring BOTH high-CPU multiplier AND <=10% duty-cycle cap.
		hm.mu.Lock()
		mult := hm.cpuMultiplier
		if mult < 1 {
			mult = 1
		}
		hm.mu.Unlock()

		nextWait := ComputeNextInterval(baseInterval, mult, sampleDur)
		if !sleepOrWake(ctx, nextWait, hm.wakeCh) {
			return
		}
	}
}

// ComputeNextInterval enforces baseInterval * cpuMultiplier AND the <=10% server
// duty cycle guard: wait >= min(5m, sampleDuration * 9).
func ComputeNextInterval(baseInterval time.Duration, multiplier int, sampleDur time.Duration) time.Duration {
	if multiplier < 1 {
		multiplier = 1
	}
	wait := baseInterval * time.Duration(multiplier)
	dutyWait := sampleDur * 9
	if dutyWait > MaxDutyCycleWait {
		dutyWait = MaxDutyCycleWait
	}
	if dutyWait > wait {
		wait = dutyWait
	}
	return wait
}

func (s *Scheduler) aggregateSubscriptionPrefs(hm *hostMonitor) (time.Duration, []string) {
	base := s.opts.BaseInterval
	cardSet := make(map[string]bool)
	for _, sub := range hm.subs {
		if sub.intervalMs > 0 {
			d := time.Duration(sub.intervalMs) * time.Millisecond
			if d < s.opts.MinBaseInterval {
				d = s.opts.MinBaseInterval
			}
			if d > MaxBaseInterval {
				d = MaxBaseInterval
			}
			if d < base {
				base = d
			}
		}
		for _, c := range sub.sections {
			cardSet[strings.ToLower(strings.TrimSpace(c))] = true
		}
	}
	if len(cardSet) == 0 {
		return base, nil
	}
	cards := make([]string, 0, len(cardSet))
	for c := range cardSet {
		cards = append(cards, c)
	}
	return base, cards
}

func (s *Scheduler) selectTieredSections(hm *hostMonitor, uiCards []string, base time.Duration, now time.Time) []string {
	allWanted := SectionsForUICards(uiCards)
	if hm.baseline == nil {
		// First sample collects all requested sections to populate every visible card immediately.
		filtered := make([]string, 0, len(allWanted))
		for _, sec := range allWanted {
			if sec == "gpu" && hm.gpuUnsupported {
				continue
			}
			filtered = append(filtered, sec)
		}
		return filtered
	}

	medInterval := base * 3
	if medInterval < 9*time.Second && s.opts.MinBaseInterval >= time.Second {
		medInterval = 9 * time.Second
	}
	slowInterval := base * 10
	if slowInterval < 30*time.Second && s.opts.MinBaseInterval >= time.Second {
		slowInterval = 30 * time.Second
	}
	procInterval := base
	if procInterval < 5*time.Second && s.opts.MinBaseInterval >= time.Second {
		procInterval = 5 * time.Second
	}

	dueMed := hm.lastMediumAt.IsZero() || now.Sub(hm.lastMediumAt) >= medInterval
	dueSlow := hm.lastSlowAt.IsZero() || now.Sub(hm.lastSlowAt) >= slowInterval
	dueProc := hm.lastProcessAt.IsZero() || now.Sub(hm.lastProcessAt) >= procInterval

	out := make([]string, 0, len(allWanted))
	for _, sec := range allWanted {
		switch sec {
		case "time", "cpu", "net":
			out = append(out, sec)
		case "mem", "diskio":
			if dueMed {
				out = append(out, sec)
			}
		case "os", "df":
			if dueSlow {
				out = append(out, sec)
			}
		case "gpu":
			if !hm.gpuUnsupported && dueSlow {
				out = append(out, sec)
			}
		case "top", "psum":
			if dueProc {
				out = append(out, sec)
			}
		}
	}
	return out
}

func (s *Scheduler) updateSuccessState(hm *hostMonitor, nextBase *Baseline, snap Snapshot, ranSections []string) {
	now := s.opts.NowFunc()
	secSet := make(map[string]bool, len(ranSections))
	for _, sec := range ranSections {
		secSet[sec] = true
	}

	var statusNotify int
	hm.mu.Lock()
	hm.baseline = nextBase
	hm.failStreak = 0
	if secSet["mem"] || secSet["diskio"] {
		hm.lastMediumAt = now
	}
	if secSet["os"] || secSet["df"] || secSet["gpu"] {
		hm.lastSlowAt = now
	}
	if secSet["top"] || secSet["psum"] {
		hm.lastProcessAt = now
	}
	if snap.GPU != nil && !snap.GPU.Supported {
		hm.gpuUnsupported = true
	}

	// Guard 2: High-CPU adaptive backoff (CPU >= 85% x3 -> 2x -> 4x -> 8x).
	if snap.CPU != nil {
		if snap.CPU.UsagePercent >= HighCPUThresholdPct {
			hm.highCPUStreak++
			if hm.highCPUStreak >= HighCPUTriggerStreak {
				hm.highCPUStreak = 0
				if hm.cpuMultiplier < 8 {
					hm.cpuMultiplier *= 2
					if hm.cpuMultiplier > 8 {
						hm.cpuMultiplier = 8
					}
					statusNotify = hm.cpuMultiplier
				}
			}
		} else if snap.CPU.UsagePercent < RecoverCPUThresholdPct {
			hm.highCPUStreak = 0
			if hm.cpuMultiplier > 1 {
				hm.cpuMultiplier = 1
				statusNotify = 1
			}
		}
	}
	hm.mu.Unlock()

	if statusNotify > 0 {
		s.broadcastStatus(hm, "active", statusNotify, "")
	}
}

func (s *Scheduler) handleProbeError(hm *hostMonitor, baseInterval time.Duration, err error) time.Duration {
	if se, ok := types.AsError(err); ok && se.Code == types.ErrCodeExecRejected {
		hm.mu.Lock()
		hm.execUnavailable = true
		hm.mu.Unlock()
		s.broadcastStatus(hm, "unavailable", 0, "remote host rejected SSH exec; switched to terminal-only mode")
		return 0
	}

	hm.mu.Lock()
	hm.failStreak++
	streak := hm.failStreak
	if streak >= MaxFailureStreak {
		hm.pausedBackoff = true
		hm.mu.Unlock()
		s.broadcastStatus(hm, "paused_backoff", 8, fmt.Sprintf("paused after %d consecutive probe errors: %v", streak, err))
		return 0
	}
	mult := 1 << (streak - 1)
	if mult > 8 {
		mult = 8
	}
	hm.mu.Unlock()
	s.broadcastStatus(hm, "active", mult, err.Error())
	return baseInterval * time.Duration(mult)
}

func (s *Scheduler) broadcastSnapshot(hm *hostMonitor, snap Snapshot) {
	payload, err := json.Marshal(snap)
	if err != nil {
		return
	}
	hm.mu.Lock()
	subs := make([]*monitorSub, 0, len(hm.subs))
	for _, sub := range hm.subs {
		subs = append(subs, sub)
	}
	hm.mu.Unlock()

	for _, sub := range subs {
		sub.send(types.WsServerFrame{
			Op:      "monitor.data",
			ReqID:   sub.reqID,
			HostID:  hm.hostID,
			Payload: payload,
		})
	}
}

func (s *Scheduler) broadcastStatus(hm *hostMonitor, state string, mult int, reason string) {
	hm.mu.Lock()
	subs := make([]*monitorSub, 0, len(hm.subs))
	for _, sub := range hm.subs {
		subs = append(subs, sub)
	}
	hm.mu.Unlock()

	for _, sub := range subs {
		sub.send(types.WsServerFrame{
			Op:                 "monitor.status",
			ReqID:              sub.reqID,
			HostID:             hm.hostID,
			State:              state,
			ThrottleMultiplier: mult,
			Reason:             reason,
		})
	}
}

func wake(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

func sleepOrWake(ctx context.Context, d time.Duration, wakeCh chan struct{}) bool {
	if d <= 0 {
		return ctx.Err() == nil
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	case <-wakeCh:
		return ctx.Err() == nil
	}
}
