package vmproto

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strconv"
	"sync"
	"sync/atomic"
)

// Handler handles incoming JSON-RPC requests on a Peer/Server connection.
type Handler func(ctx context.Context, method string, params json.RawMessage) (any, error)

// EventHandler handles incoming JSON-RPC notifications (events).
type EventHandler func(event string, params json.RawMessage)

// Peer manages bidirectional JSON-RPC 2.0 traffic over a framed transport.
// Both client and server sides can send requests and receive events concurrently.
type Peer struct {
	rwc    io.ReadWriteCloser
	reader *FrameReader
	writer *FrameWriter

	nextID  atomic.Int64
	mu      sync.Mutex
	pending map[string]chan *Message
	closed  bool
	closeCh chan struct{}
	closeMu sync.Once

	reqHandler   Handler
	eventHandler EventHandler
}

// NewPeer attaches a JSON-RPC 2.0 peer to an underlying ReadWriteCloser.
// Call Serve(ctx) to start dispatching inbound frames.
func NewPeer(rwc io.ReadWriteCloser, reqHandler Handler, eventHandler EventHandler) *Peer {
	return &Peer{
		rwc:          rwc,
		reader:       NewFrameReader(rwc),
		writer:       NewFrameWriter(rwc),
		pending:      make(map[string]chan *Message),
		closeCh:      make(chan struct{}),
		reqHandler:   reqHandler,
		eventHandler: eventHandler,
	}
}

// Call sends a JSON-RPC request and waits for the matching response.
func (p *Peer) Call(ctx context.Context, method string, params any, out any) error {
	id := p.nextID.Add(1)
	idKey := strconv.FormatInt(id, 10)

	req, err := NewRequest(id, method, params)
	if err != nil {
		return err
	}

	ch := make(chan *Message, 1)
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return io.ErrClosedPipe
	}
	p.pending[idKey] = ch
	p.mu.Unlock()

	defer func() {
		p.mu.Lock()
		delete(p.pending, idKey)
		p.mu.Unlock()
	}()

	if err := p.writer.WriteMessage(req); err != nil {
		return err
	}

	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-p.closeCh:
		return io.ErrClosedPipe
	case resp, ok := <-ch:
		if !ok || resp == nil {
			return io.ErrClosedPipe
		}
		if resp.Error != nil {
			return resp.Error
		}
		if out != nil && len(resp.Result) > 0 && string(resp.Result) != "null" {
			if err := json.Unmarshal(resp.Result, out); err != nil {
				return fmt.Errorf("vmproto: decode result for %s: %w", method, err)
			}
		}
		return nil
	}
}

// Notify sends a JSON-RPC notification (event) without expecting a response.
func (p *Peer) Notify(event string, params any) error {
	msg, err := NewNotification(event, params)
	if err != nil {
		return err
	}
	return p.writer.WriteMessage(msg)
}

// Serve runs the read loop until EOF, transport error, or ctx cancellation.
func (p *Peer) Serve(ctx context.Context) error {
	defer p.Close()

	// Close underlying connection if ctx is cancelled so ReadMessage unblocks.
	stopWatch := make(chan struct{})
	defer close(stopWatch)
	go func() {
		select {
		case <-ctx.Done():
			_ = p.Close()
		case <-stopWatch:
		}
	}()

	for {
		msg, err := p.reader.ReadMessage()
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil
			}
			return err
		}

		switch {
		case msg.IsResponse():
			key := canonicalID(msg.ID)
			p.mu.Lock()
			ch, ok := p.pending[key]
			p.mu.Unlock()
			if ok {
				select {
				case ch <- msg:
				default:
				}
			}
		case msg.IsNotification():
			if p.eventHandler != nil {
				p.eventHandler(msg.Method, msg.Params)
			}
		case msg.IsRequest():
			go p.dispatchRequest(ctx, msg)
		default:
			if len(msg.ID) > 0 {
				_ = p.writer.WriteMessage(NewErrorResponse(msg.ID, ErrCodeInvalidRequest, "invalid json-rpc message", nil))
			}
		}
	}
}

func (p *Peer) dispatchRequest(ctx context.Context, msg *Message) {
	if p.reqHandler == nil {
		_ = p.writer.WriteMessage(NewErrorResponse(msg.ID, ErrCodeMethodNotFound, fmt.Sprintf("method %q not implemented", msg.Method), nil))
		return
	}
	res, err := p.reqHandler(ctx, msg.Method, msg.Params)
	if err != nil {
		var rpcErr *RPCError
		if errors.As(err, &rpcErr) {
			_ = p.writer.WriteMessage(NewErrorResponse(msg.ID, rpcErr.Code, rpcErr.Message, rpcErr.Data))
			return
		}
		_ = p.writer.WriteMessage(NewErrorResponse(msg.ID, ErrCodeInternalError, err.Error(), nil))
		return
	}
	resp, err := NewResponse(msg.ID, res)
	if err != nil {
		_ = p.writer.WriteMessage(NewErrorResponse(msg.ID, ErrCodeInternalError, err.Error(), nil))
		return
	}
	_ = p.writer.WriteMessage(resp)
}

// Close closes the underlying connection and unblocks all pending Call waiters.
func (p *Peer) Close() error {
	var err error
	p.closeMu.Do(func() {
		p.mu.Lock()
		p.closed = true
		for k, ch := range p.pending {
			close(ch)
			delete(p.pending, k)
		}
		p.mu.Unlock()
		close(p.closeCh)
		if p.rwc != nil {
			err = p.rwc.Close()
		}
	})
	return err
}

func canonicalID(raw json.RawMessage) string {
	var n int64
	if err := json.Unmarshal(raw, &n); err == nil {
		return strconv.FormatInt(n, 10)
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return s
	}
	return string(raw)
}
