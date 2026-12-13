// Package vmproto defines the shared length-prefixed JSON-RPC 2.0 wire
// protocol spoken between Electron Main, cowork-svc, guestd, and navis-vm-darwin.
//
// Wire framing:
//   [4-byte big-endian uint32 payload length][UTF-8 JSON payload]
//
// Frames carrying an "id" and "method" are JSON-RPC requests.
// Frames carrying an "id" without "method" are JSON-RPC responses.
// Frames carrying "method" without "id" are JSON-RPC notifications (events).
package vmproto

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

const (
	// JSONRPCVersion is the required JSON-RPC version string.
	JSONRPCVersion = "2.0"

	// DefaultMaxFrameSize caps any single JSON frame to 16 MiB to guard against
	// malformed length prefixes and memory exhaustion.
	DefaultMaxFrameSize uint32 = 16 * 1024 * 1024
)

var (
	// ErrFrameTooLarge is returned when a frame length exceeds the configured max.
	ErrFrameTooLarge = errors.New("vmproto: frame exceeds maximum allowed size")
	// ErrEmptyFrame is returned when a frame length prefix is zero.
	ErrEmptyFrame = errors.New("vmproto: zero-length frame")
	// ErrMalformedJSON is returned when a frame payload is not valid JSON.
	ErrMalformedJSON = errors.New("vmproto: malformed JSON payload")
)

// FrameReader reads length-prefixed frames from an io.Reader.
// It is not safe for concurrent Read calls without external synchronization.
type FrameReader struct {
	r            *bufio.Reader
	maxFrameSize uint32
}

// NewFrameReader wraps r with a default 16 MiB frame limit.
func NewFrameReader(r io.Reader) *FrameReader {
	return NewFrameReaderWithLimit(r, DefaultMaxFrameSize)
}

// NewFrameReaderWithLimit wraps r with a custom maximum frame size in bytes.
func NewFrameReaderWithLimit(r io.Reader, maxBytes uint32) *FrameReader {
	if maxBytes == 0 {
		maxBytes = DefaultMaxFrameSize
	}
	br, ok := r.(*bufio.Reader)
	if !ok {
		br = bufio.NewReaderSize(r, 64*1024)
	}
	return &FrameReader{r: br, maxFrameSize: maxBytes}
}

// ReadFrame reads one raw frame payload.
func (fr *FrameReader) ReadFrame() ([]byte, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(fr.r, hdr[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(hdr[:])
	if n == 0 {
		return nil, ErrEmptyFrame
	}
	if n > fr.maxFrameSize {
		return nil, fmt.Errorf("%w: %d > %d", ErrFrameTooLarge, n, fr.maxFrameSize)
	}
	payload := make([]byte, n)
	if _, err := io.ReadFull(fr.r, payload); err != nil {
		return nil, err
	}
	return payload, nil
}

// ReadMessage reads and decodes one JSON-RPC 2.0 envelope.
func (fr *FrameReader) ReadMessage() (*Message, error) {
	raw, err := fr.ReadFrame()
	if err != nil {
		return nil, err
	}
	if !json.Valid(raw) {
		return nil, ErrMalformedJSON
	}
	var msg Message
	if err := json.Unmarshal(raw, &msg); err != nil {
		return nil, fmt.Errorf("%w: %v", ErrMalformedJSON, err)
	}
	if msg.JSONRPC != "" && msg.JSONRPC != JSONRPCVersion {
		return nil, fmt.Errorf("%w: unsupported jsonrpc version %q", ErrMalformedJSON, msg.JSONRPC)
	}
	return &msg, nil
}

// FrameWriter writes length-prefixed JSON frames safely from multiple goroutines.
type FrameWriter struct {
	mu           sync.Mutex
	w            io.Writer
	maxFrameSize uint32
}

// NewFrameWriter wraps w with a default 16 MiB frame limit.
func NewFrameWriter(w io.Writer) *FrameWriter {
	return NewFrameWriterWithLimit(w, DefaultMaxFrameSize)
}

// NewFrameWriterWithLimit wraps w with a custom maximum frame size in bytes.
func NewFrameWriterWithLimit(w io.Writer, maxBytes uint32) *FrameWriter {
	if maxBytes == 0 {
		maxBytes = DefaultMaxFrameSize
	}
	return &FrameWriter{w: w, maxFrameSize: maxBytes}
}

// WriteFrame writes a raw frame payload atomically (header + body under mutex).
func (fw *FrameWriter) WriteFrame(payload []byte) error {
	if len(payload) == 0 {
		return ErrEmptyFrame
	}
	if uint64(len(payload)) > uint64(fw.maxFrameSize) {
		return fmt.Errorf("%w: %d > %d", ErrFrameTooLarge, len(payload), fw.maxFrameSize)
	}
	buf := make([]byte, 4+len(payload))
	binary.BigEndian.PutUint32(buf[:4], uint32(len(payload)))
	copy(buf[4:], payload)

	fw.mu.Lock()
	defer fw.mu.Unlock()
	_, err := fw.w.Write(buf)
	return err
}

// WriteMessage marshals v as JSON and writes it as a single length-prefixed frame.
func (fw *FrameWriter) WriteMessage(v any) error {
	payload, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return fw.WriteFrame(payload)
}
