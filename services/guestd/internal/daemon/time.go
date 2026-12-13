package daemon

import (
	"encoding/json"
	"fmt"
	"time"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

// TimeSetter sets the guest operating system wall clock.
type TimeSetter interface {
	SetTime(t time.Time) error
}

func (d *Daemon) handleSyncTime(raw json.RawMessage) (any, error) {
	var params vmproto.SyncTimeParams
	if len(raw) > 0 && string(raw) != "null" {
		if err := json.Unmarshal(raw, &params); err != nil {
			return nil, invalidParamsErr(fmt.Sprintf("decode syncTime params: %v", err))
		}
	}

	before := d.now()
	if params.UnixNano < 0 {
		return nil, invalidParamsErr("syncTime: unixNano must be non-negative")
	}
	if params.UnixNano == 0 {
		return vmproto.SyncTimeResult{
			Synced:        false,
			GuestUnixNano: before.UnixNano(),
			DriftMs:       0,
		}, nil
	}

	driftMs := (params.UnixNano - before.UnixNano()) / int64(time.Millisecond)
	target := time.Unix(0, params.UnixNano)
	if err := d.timeSetter.SetTime(target); err != nil {
		return nil, internalErr(fmt.Sprintf("syncTime set clock: %v", err))
	}

	after := d.now()
	return vmproto.SyncTimeResult{
		Synced:        true,
		GuestUnixNano: after.UnixNano(),
		DriftMs:       driftMs,
	}, nil
}
