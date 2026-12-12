package transport

import (
	"bytes"
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func startServer(t *testing.T) *Server {
	t.Helper()
	s, err := New([]string{"wails.localhost", "wails.localhost:*"})
	if err != nil {
		t.Fatal(err)
	}
	s.Handle("/ws/demo/logs", DemoLogs)
	if err := s.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Shutdown(context.Background()) })
	return s
}

func dial(t *testing.T, s *Server, token, origin, query string) (*websocket.Conn, *http.Response, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	t.Cleanup(cancel)
	h := http.Header{}
	if origin != "" {
		h.Set("Origin", origin)
	}
	url := "ws://" + s.Addr() + "/ws/demo/logs?" + TokenParam + "=" + token + query
	return websocket.Dial(ctx, url, &websocket.DialOptions{HTTPHeader: h})
}

func TestListensOnLoopbackOnly(t *testing.T) {
	s := startServer(t)
	if !strings.HasPrefix(s.Addr(), "127.0.0.1:") {
		t.Fatalf("addr = %s, want 127.0.0.1:*", s.Addr())
	}
}

func TestTokenIs256Bit(t *testing.T) {
	s := startServer(t)
	if len(s.Token()) != 64 {
		t.Fatalf("token length = %d hex chars, want 64", len(s.Token()))
	}
}

func TestRejectsHandshake(t *testing.T) {
	s := startServer(t)
	cases := []struct {
		name, token, origin string
		status              int
	}{
		{"missing token", "", "http://wails.localhost", http.StatusUnauthorized},
		{"wrong token", strings.Repeat("0", 64), "http://wails.localhost", http.StatusUnauthorized},
		{"foreign origin", s.Token(), "https://evil.example", http.StatusForbidden},
		{"localhost lookalike", s.Token(), "http://wails.localhost.evil.example", http.StatusForbidden},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, resp, err := dial(t, s, c.token, c.origin, "")
			if err == nil {
				t.Fatal("handshake succeeded, want rejection")
			}
			if resp == nil || resp.StatusCode != c.status {
				t.Fatalf("status = %v, want %d", resp, c.status)
			}
		})
	}
}

func TestDemoLogsStreamsAllLinesAsBinary(t *testing.T) {
	s := startServer(t)
	for _, origin := range []string{"http://wails.localhost", "wails://wails.localhost", "http://wails.localhost:9245"} {
		t.Run(origin, func(t *testing.T) {
			if got := countLines(t, s, origin); got != 50000 {
				t.Fatalf("received %d lines, want 50000", got)
			}
		})
	}
}

func countLines(t *testing.T, s *Server, origin string) int {
	conn, _, err := dial(t, s, s.Token(), origin, "&lines=50000")
	if err != nil {
		t.Fatal(err)
	}
	conn.SetReadLimit(1 << 20)
	lines := 0
	for {
		typ, data, err := conn.Read(context.Background())
		if websocket.CloseStatus(err) == websocket.StatusNormalClosure {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if typ != websocket.MessageBinary {
			t.Fatalf("frame type = %v, want binary", typ)
		}
		lines += bytes.Count(data, []byte("\r\n"))
	}
	return lines
}
