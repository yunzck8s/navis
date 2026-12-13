package scheduler

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func TestCronParsingAndNext(t *testing.T) {
	sp, err := ParseCron("*/15 9 * * 1-5")
	if err != nil {
		t.Fatalf("ParseCron: %v", err)
	}
	// Monday 2026-12-14 08:50 UTC -> next should be 09:00 UTC.
	base := time.Date(2026, 12, 14, 8, 50, 0, 0, time.UTC)
	next := sp.Next(base)
	want := time.Date(2026, 12, 14, 9, 0, 0, 0, time.UTC)
	if !next.Equal(want) {
		t.Fatalf("Next = %v, want %v", next, want)
	}

	if _, err := ParseCron("invalid cron"); err == nil {
		t.Fatal("expected error for invalid cron expression")
	}
}

func TestSchedulerFiresReadOnlyEvents(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(filepath.Join(t.TempDir(), "sched.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	bus := eventbus.New()
	evCh, unsub := bus.Subscribe(8)
	defer unsub()

	sched := New(st, bus, 50*time.Millisecond)

	due := time.Now().UTC().Add(-time.Second)
	if err := st.UpsertSchedule(ctx, store.Schedule{
		ID:        "sched-morning",
		Name:      "Cluster Digest",
		CronExpr:  "@every 1h",
		Prompt:    "Summarize pod restarts",
		ReadOnly:  false, // forced to true
		Enabled:   true,
		NextRunAt: &due,
	}); err != nil {
		t.Fatalf("UpsertSchedule: %v", err)
	}

	sched.Tick(ctx, time.Now().UTC())

	select {
	case ev := <-evCh:
		if ev.Type != eventbus.EventScheduleFired {
			t.Fatalf("event type = %q, want %q", ev.Type, eventbus.EventScheduleFired)
		}
		payload, _ := ev.Payload.(map[string]any)
		if payload["readOnly"] != true || payload["scheduleId"] != "sched-morning" {
			t.Fatalf("unexpected schedule payload: %+v", payload)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for schedule.fired event")
	}
}
