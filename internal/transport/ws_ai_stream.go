package transport

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/coder/websocket"
)

// AIRequest is the first (and only) client frame on /ws/ai.
type AIRequest struct {
	Harness   string `json:"harness"`
	ProfileID string `json:"profileId,omitempty"`
	Prompt    string `json:"prompt"`
}

// AIRunner runs one harness turn, emitting JSON-serialisable events.
type AIRunner func(ctx context.Context, req AIRequest, emit func(any)) error

// AIStream serves /ws/ai: read one AIRequest, stream events as JSON text
// frames, then close. Closing the socket cancels the run (the "interrupt").
func AIStream(run AIRunner) StreamFunc {
	return func(ctx context.Context, conn *websocket.Conn, _ *http.Request) error {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return err
		}
		var req AIRequest
		if err := json.Unmarshal(data, &req); err != nil {
			return err
		}
		// Reading in the background notices client close → cancel the run.
		ctx = conn.CloseRead(ctx)
		var writeErr error
		runErr := run(ctx, req, func(ev any) {
			if writeErr != nil {
				return
			}
			b, _ := json.Marshal(ev)
			writeErr = conn.Write(ctx, websocket.MessageText, b)
		})
		if runErr != nil && ctx.Err() == nil {
			b, _ := json.Marshal(map[string]string{"kind": "error", "text": runErr.Error()})
			_ = conn.Write(ctx, websocket.MessageText, b)
		}
		return nil
	}
}
