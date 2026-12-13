// Package scheduler persists and triggers recurring read-only Cowork tasks,
// emitting schedule.fired events over EventBus/WebSocket so Electron executes them.
package scheduler

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

var ErrInvalidCron = errors.New("scheduler: invalid cron expression")

// Spec represents a parsed cron expression (5-field standard cron or @every <dur>).
type Spec struct {
	every  time.Duration
	minute map[int]bool
	hour   map[int]bool
	dom    map[int]bool
	month  map[int]bool
	dow    map[int]bool
}

// ParseCron parses standard 5-field cron ("min hour dom month dow") or "@every <duration>".
func ParseCron(expr string) (*Spec, error) {
	expr = strings.TrimSpace(expr)
	if expr == "" {
		return nil, fmt.Errorf("%w: empty expression", ErrInvalidCron)
	}
	if strings.HasPrefix(expr, "@every ") {
		d, err := time.ParseDuration(strings.TrimSpace(strings.TrimPrefix(expr, "@every ")))
		if err != nil || d < 50*time.Millisecond {
			return nil, fmt.Errorf("%w: invalid @every duration %q", ErrInvalidCron, expr)
		}
		return &Spec{every: d}, nil
	}
	switch expr {
	case "@hourly":
		expr = "0 * * * *"
	case "@daily":
		expr = "0 0 * * *"
	case "@weekly":
		expr = "0 0 * * 0"
	}

	fields := strings.Fields(expr)
	if len(fields) != 5 {
		return nil, fmt.Errorf("%w: expected 5 fields, got %d", ErrInvalidCron, len(fields))
	}
	minSet, err := parseField(fields[0], 0, 59)
	if err != nil {
		return nil, err
	}
	hourSet, err := parseField(fields[1], 0, 23)
	if err != nil {
		return nil, err
	}
	domSet, err := parseField(fields[2], 1, 31)
	if err != nil {
		return nil, err
	}
	monthSet, err := parseField(fields[3], 1, 12)
	if err != nil {
		return nil, err
	}
	dowSet, err := parseField(fields[4], 0, 6)
	if err != nil {
		return nil, err
	}
	return &Spec{
		minute: minSet,
		hour:   hourSet,
		dom:    domSet,
		month:  monthSet,
		dow:    dowSet,
	}, nil
}

// Next returns the next execution timestamp strictly after from.
func (sp *Spec) Next(from time.Time) time.Time {
	if sp.every > 0 {
		return from.UTC().Add(sp.every)
	}
	t := from.UTC().Truncate(time.Minute).Add(time.Minute)
	// Search up to 366 days ahead.
	limit := t.Add(366 * 24 * time.Hour)
	for !t.After(limit) {
		if sp.month[int(t.Month())] &&
			sp.dom[t.Day()] &&
			sp.dow[int(t.Weekday())] &&
			sp.hour[t.Hour()] &&
			sp.minute[t.Minute()] {
			return t
		}
		t = t.Add(time.Minute)
	}
	return from.UTC().Add(24 * time.Hour)
}

func parseField(field string, minVal, maxVal int) (map[int]bool, error) {
	out := make(map[int]bool)
	for _, part := range strings.Split(field, ",") {
		part = strings.TrimSpace(part)
		step := 1
		if base, stepStr, hasStep := strings.Cut(part, "/"); hasStep {
			n, err := strconv.Atoi(stepStr)
			if err != nil || n <= 0 {
				return nil, fmt.Errorf("%w: bad step %q", ErrInvalidCron, part)
			}
			step = n
			part = base
		}
		start, end := minVal, maxVal
		if part != "*" && part != "" {
			if aStr, bStr, isRange := strings.Cut(part, "-"); isRange {
				a, err1 := strconv.Atoi(aStr)
				b, err2 := strconv.Atoi(bStr)
				if err1 != nil || err2 != nil || a < minVal || b > maxVal || a > b {
					return nil, fmt.Errorf("%w: bad range %q", ErrInvalidCron, part)
				}
				start, end = a, b
			} else {
				v, err := strconv.Atoi(part)
				if err != nil || v < minVal || v > maxVal {
					return nil, fmt.Errorf("%w: out of bounds %q", ErrInvalidCron, part)
				}
				start = v
				if step == 1 {
					end = v
				}
			}
		}
		for v := start; v <= end; v += step {
			out[v] = true
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%w: empty field %q", ErrInvalidCron, field)
	}
	return out, nil
}

// Scheduler periodically evaluates enabled read-only schedules from SQLite and
// publishes schedule.fired events on the EventBus.
type Scheduler struct {
	store    *store.Store
	bus      *eventbus.Bus
	interval time.Duration

	mu     sync.Mutex
	cancel context.CancelFunc
}

// New creates a Scheduler with the given poll interval (defaults to 15s).
func New(st *store.Store, bus *eventbus.Bus, pollInterval time.Duration) *Scheduler {
	if pollInterval <= 0 {
		pollInterval = 15 * time.Second
	}
	return &Scheduler{
		store:    st,
		bus:      bus,
		interval: pollInterval,
	}
}

// ValidateAndNormalize parses sc.CronExpr, enforces ReadOnly=true, and populates NextRunAt.
func ValidateAndNormalize(sc *store.Schedule, now time.Time) error {
	spec, err := ParseCron(sc.CronExpr)
	if err != nil {
		return err
	}
	sc.ReadOnly = true
	next := spec.Next(now)
	sc.NextRunAt = &next
	return nil
}

// Start launches the background schedule evaluation loop.
func (s *Scheduler) Start(ctx context.Context) {
	s.mu.Lock()
	if s.cancel != nil {
		s.mu.Unlock()
		return
	}
	loopCtx, cancel := context.WithCancel(ctx)
	s.cancel = cancel
	s.mu.Unlock()

	go func() {
		ticker := time.NewTicker(s.interval)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case now := <-ticker.C:
				s.Tick(loopCtx, now.UTC())
			}
		}
	}()
}

// Stop stops the background loop.
func (s *Scheduler) Stop() {
	s.mu.Lock()
	cancel := s.cancel
	s.cancel = nil
	s.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// Tick checks all enabled schedules and fires any whose NextRunAt <= now.
func (s *Scheduler) Tick(ctx context.Context, now time.Time) {
	items, err := s.store.ListSchedules(ctx)
	if err != nil {
		return
	}
	for _, sc := range items {
		if !sc.Enabled {
			continue
		}
		spec, err := ParseCron(sc.CronExpr)
		if err != nil {
			continue
		}
		if sc.NextRunAt == nil {
			next := spec.Next(now)
			sc.NextRunAt = &next
			_ = s.store.UpsertSchedule(ctx, sc)
			continue
		}
		if !sc.NextRunAt.After(now) {
			s.fire(ctx, sc, spec, now, "cron")
		}
	}
}

// RunNow triggers a schedule immediately (read-only enforced) and emits schedule.fired.
func (s *Scheduler) RunNow(ctx context.Context, id string) (store.Schedule, error) {
	sc, err := s.store.GetSchedule(ctx, id)
	if err != nil {
		return store.Schedule{}, err
	}
	spec, err := ParseCron(sc.CronExpr)
	if err != nil {
		return store.Schedule{}, err
	}
	now := time.Now().UTC()
	return s.fire(ctx, sc, spec, now, "manual"), nil
}

func (s *Scheduler) fire(ctx context.Context, sc store.Schedule, spec *Spec, now time.Time, trigger string) store.Schedule {
	sc.ReadOnly = true
	sc.LastRunAt = &now
	next := spec.Next(now)
	sc.NextRunAt = &next
	_ = s.store.UpsertSchedule(ctx, sc)

	if s.bus != nil {
		s.bus.Publish(eventbus.Event{
			Type: eventbus.EventScheduleFired,
			Payload: map[string]any{
				"scheduleId":   sc.ID,
				"name":         sc.Name,
				"prompt":       sc.Prompt,
				"profileId":    sc.ProfileID,
				"workspaceDir": sc.WorkspaceDir,
				"readOnly":     true,
				"trigger":      trigger,
				"firedAt":      now.Format(time.RFC3339),
			},
		})
	}
	return sc
}
