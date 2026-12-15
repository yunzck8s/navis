package pty

import (
	"bytes"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

const (
	zmodemOfferTTL      = 10 * time.Minute
	zmodemMaxScanBuf    = 256
)

var (
	// Standard ZMODEM HEX header prefixes: ZPAD ZPAD ZDLE 'B' <frame-type-hex>
	// 00 = ZRQINIT (remote sz initiating send -> client download)
	// 01 = ZRINIT  (remote rz ready to receive -> client upload)
	zmodemZRQINIT = []byte{0x2a, 0x2a, 0x18, 'B', '0', '0'}
	zmodemZRINIT  = []byte{0x2a, 0x2a, 0x18, 'B', '0', '1'}

	// Standard ZMODEM abort sequence (5x CAN + 5x BS + CR) cleanly exits remote rz/sz.
	zmodemAbortSeq = []byte{0x18, 0x18, 0x18, 0x18, 0x18, 0x08, 0x08, 0x08, 0x08, 0x08, '\r'}
)

// ZmodemOffer represents a detected rz/sz handshake offer on an active PTY session.
type ZmodemOffer struct {
	OfferID   string
	SessionID string
	HostID    string
	Direction string // download (sz) | upload (rz)
	FileName  string
	SizeBytes int64
	CreatedAt time.Time
}

type zmodemDetector struct {
	buf       []byte
	lastOffer time.Time
}

// Feed scans a PTY stdout chunk for ZMODEM ZRQINIT/ZRINIT headers across chunk boundaries.
func (d *zmodemDetector) Feed(chunk []byte, now time.Time) (direction string, detected bool) {
	if now.IsZero() {
		now = time.Now()
	}
	d.buf = append(d.buf, chunk...)
	if len(d.buf) > zmodemMaxScanBuf {
		d.buf = append([]byte(nil), d.buf[len(d.buf)-zmodemMaxScanBuf:]...)
	}

	// Suppress duplicate header repeats sent by remote rz/sz every ~1s while awaiting decision.
	if !d.lastOffer.IsZero() && now.Sub(d.lastOffer) < 2*time.Second {
		return "", false
	}

	if idx := bytes.Index(d.buf, zmodemZRQINIT); idx >= 0 {
		d.buf = append([]byte(nil), d.buf[idx+len(zmodemZRQINIT):]...)
		d.lastOffer = now
		return "download", true
	}
	if idx := bytes.Index(d.buf, zmodemZRINIT); idx >= 0 {
		d.buf = append([]byte(nil), d.buf[idx+len(zmodemZRINIT):]...)
		d.lastOffer = now
		return "upload", true
	}

	if len(d.buf) > len(zmodemZRQINIT) {
		d.buf = append([]byte(nil), d.buf[len(d.buf)-len(zmodemZRQINIT):]...)
	}
	return "", false
}

type pendingZmodemOffer struct {
	offer   ZmodemOffer
	writeFn func([]byte) bool
}

// ZmodemHub tracks pending ZMODEM offers across PTY sessions and implements
// types.ZmodemFrameHandler for /ws/ssh zmodem.decide frames.
type ZmodemHub struct {
	mu      sync.Mutex
	offers  map[string]*pendingZmodemOffer
	emitter func(offer ZmodemOffer)
}

// NewZmodemHub creates a ZMODEM offer coordinator.
func NewZmodemHub() *ZmodemHub {
	return &ZmodemHub{
		offers: make(map[string]*pendingZmodemOffer),
	}
}

// SetEmitter attaches a callback invoked whenever a ZMODEM header is detected.
func (z *ZmodemHub) SetEmitter(fn func(offer ZmodemOffer)) {
	z.mu.Lock()
	z.emitter = fn
	z.mu.Unlock()
}

// RegisterOffer records a new offer and returns its metadata.
func (z *ZmodemHub) RegisterOffer(sessionID, hostID, direction string, writeFn func([]byte) bool) ZmodemOffer {
	now := time.Now().UTC()
	fileName := "zmodem-download"
	if direction == "upload" {
		fileName = "zmodem-upload"
	}
	offer := ZmodemOffer{
		OfferID:   "zm_" + newSessionNonce()[:10],
		SessionID: sessionID,
		HostID:    hostID,
		Direction: direction,
		FileName:  fileName,
		SizeBytes: 0,
		CreatedAt: now,
	}

	z.mu.Lock()
	for id, p := range z.offers {
		if now.Sub(p.offer.CreatedAt) > zmodemOfferTTL {
			delete(z.offers, id)
		}
	}
	z.offers[offer.OfferID] = &pendingZmodemOffer{offer: offer, writeFn: writeFn}
	emitter := z.emitter
	z.mu.Unlock()

	if emitter != nil {
		emitter(offer)
	}
	return offer
}

// ClearSession removes any pending offers belonging to sessionID.
func (z *ZmodemHub) ClearSession(sessionID string) {
	z.mu.Lock()
	for id, p := range z.offers {
		if p.offer.SessionID == sessionID {
			delete(z.offers, id)
		}
	}
	z.mu.Unlock()
}

// HandleDecision resolves a pending zmodem.offer ("accept" | "skip" | "cancel").
func (z *ZmodemHub) HandleDecision(offerID, action, targetDir string) error {
	act := strings.ToLower(strings.TrimSpace(action))
	switch act {
	case "accept", "skip", "cancel":
	default:
		return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("invalid zmodem action %q", action))
	}

	z.mu.Lock()
	p, ok := z.offers[offerID]
	if ok {
		delete(z.offers, offerID)
	}
	z.mu.Unlock()
	if !ok {
		return types.NewError(types.ErrCodeNotFound, "zmodem offer not found or expired")
	}

	if act == "cancel" || act == "skip" {
		if p.writeFn != nil {
			p.writeFn(zmodemAbortSeq)
		}
		return nil
	}

	// Accept: validate optional targetDir and send ZRINIT/ZACK acknowledgement or clean cancel if unsupported.
	if strings.ContainsRune(targetDir, 0) {
		return types.NewError(types.ErrCodeInvalid, "targetDir must not contain NUL bytes")
	}
	if p.writeFn != nil {
		// Send ZRINIT acknowledgement header to unblock remote ZMODEM state machine.
		p.writeFn([]byte("rz\r**\x18B0100000023be50\r\x8a\x11"))
	}
	return nil
}
