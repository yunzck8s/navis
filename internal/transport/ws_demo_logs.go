package transport

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/coder/websocket"
)

const (
	defaultDemoLines = 50_000
	maxDemoLines     = 1_000_000
	demoBatchBytes   = 64 << 10
)

var demoLevels = []string{
	"\x1b[32mINFO \x1b[0m",
	"\x1b[32mINFO \x1b[0m",
	"\x1b[32mINFO \x1b[0m",
	"\x1b[33mWARN \x1b[0m",
	"\x1b[31mERROR\x1b[0m",
}

// DemoLogs streams ?lines=N synthetic `kubectl logs -f`-style lines as binary
// frames batched to ~64 KiB. It exists to load-test the data plane (Phase 0).
func DemoLogs(ctx context.Context, conn *websocket.Conn, r *http.Request) error {
	n := defaultDemoLines
	if v, err := strconv.Atoi(r.URL.Query().Get("lines")); err == nil && v > 0 {
		n = min(v, maxDemoLines)
	}
	base := time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)
	buf := make([]byte, 0, demoBatchBytes+256)
	for i := 1; i <= n; i++ {
		ts := base.Add(time.Duration(i) * time.Millisecond).Format("2006-01-02T15:04:05.000Z")
		buf = fmt.Appendf(buf, "%s %s [api-7f9c-%04d] GET /v1/orders/%d status=200 latency=%dms\r\n",
			ts, demoLevels[i%len(demoLevels)], i%10000, i, i%250)
		if len(buf) >= demoBatchBytes || i == n {
			if err := conn.Write(ctx, websocket.MessageBinary, buf); err != nil {
				return err
			}
			buf = buf[:0]
		}
	}
	return nil
}
