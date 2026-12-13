//go:build !linux

package daemon

import "time"

type noopTimeSetter struct{}

func newDefaultTimeSetter() TimeSetter {
	return noopTimeSetter{}
}

func (noopTimeSetter) SetTime(_ time.Time) error {
	return nil
}
