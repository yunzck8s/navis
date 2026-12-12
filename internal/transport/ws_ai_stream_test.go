package transport

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestAIStreamForwardsEventsAndCancelsOnClose(t *testing.T) {
	cancelled := make(chan struct{})
	s, err := New([]string{"wails.localhost"})
	if err != nil {
		t.Fatal(err)
	}
	s.Handle("/ws/ai", AIStream(func(ctx context.Context, req AIRequest, emit func(any)) error {
		emit(map[string]string{"kind": "text_delta", "text": req.Harness + ":" + req.Prompt})
		<-ctx.Done() // a long-running turn
		close(cancelled)
		return ctx.Err()
	}))
	if err := s.Start(); err != nil {
		t.Fatal(err)
	}
	defer s.Shutdown(context.Background())

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws://"+s.Addr()+"/ws/ai?"+TokenParam+"="+s.Token(), nil)
	if err != nil {
		t.Fatal(err)
	}
	req, _ := json.Marshal(AIRequest{Harness: "claude", Prompt: "hi"})
	if err := conn.Write(ctx, websocket.MessageText, req); err != nil {
		t.Fatal(err)
	}
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != `{"kind":"text_delta","text":"claude:hi"}` {
		t.Fatalf("frame = %s", data)
	}
	conn.Close(websocket.StatusNormalClosure, "user cancelled")
	select {
	case <-cancelled:
	case <-time.After(3 * time.Second):
		t.Fatal("closing the socket did not cancel the run")
	}
}
