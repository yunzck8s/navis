//go:build linux

package daemon

import (
	"time"

	"golang.org/x/sys/unix"
)

type linuxTimeSetter struct{}

func newDefaultTimeSetter() TimeSetter {
	return linuxTimeSetter{}
}

func (linuxTimeSetter) SetTime(t time.Time) error {
	ts := unix.NsecToTimespec(t.UnixNano())
	return unix.ClockSettime(unix.CLOCK_REALTIME, &ts)
}
