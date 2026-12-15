package sftp

import (
	"context"
	"errors"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
)

const (
	// MaxChannelsPerHost bounds pooled SFTP subsystems per host (§3.5).
	MaxChannelsPerHost = 4
	// DefaultIdleTTL closes unused SFTP channels after 60 seconds (§3.5).
	DefaultIdleTTL = 60 * time.Second
	// DefaultOpTimeout caps individual SFTP metadata operations.
	DefaultOpTimeout = 30 * time.Second
)

type pooledEntry struct {
	client     *sftp.Client
	sshSess    *ssh.Session // non-nil only for sudo sftp-server exec channels
	releaseSSH func()
	generation int64
	elevated   bool
	lastUsed   time.Time
}

func (e *pooledEntry) close() {
	if e.client != nil {
		_ = e.client.Close()
	}
	if e.sshSess != nil {
		_ = e.sshSess.Close()
	}
	if e.releaseSSH != nil {
		e.releaseSSH()
	}
}

type hostElevation struct {
	elevated       bool
	generation     int64
	sftpServerPath string
	verifiedUID    int
	sudoPassword   []byte // zeroized on disable or Pool.Close()
}

type hostBucket struct {
	idle      []*pooledEntry
	inUse     int
	elevation hostElevation
}

// PooledClient represents a checked-out SFTP client that MUST be returned via Release.
type PooledClient struct {
	pool   *Pool
	hostID string
	entry  *pooledEntry
	once   sync.Once
}

// Client returns the underlying pure-Go *sftp.Client.
func (p *PooledClient) Client() *sftp.Client { return p.entry.client }

// Elevated reports whether this channel is running under verified UID=0 sudo elevation.
func (p *PooledClient) Elevated() bool { return p.entry.elevated }

// Release returns the client to the pool, or closes & evicts it when err indicates
// channel failure or SSH channel rate limiting.
func (p *PooledClient) Release(opErr error) {
	p.once.Do(func() {
		p.pool.release(p.hostID, p.entry, opErr)
	})
}

// PoolOptions customizes Pool limits and idle timeouts.
type PoolOptions struct {
	MaxChannelsPerHost int
	IdleTTL            time.Duration
	ReapInterval       time.Duration
}

func (o PoolOptions) withDefaults() PoolOptions {
	if o.MaxChannelsPerHost <= 0 {
		o.MaxChannelsPerHost = MaxChannelsPerHost
	}
	if o.IdleTTL <= 0 {
		o.IdleTTL = DefaultIdleTTL
	}
	if o.ReapInterval <= 0 {
		o.ReapInterval = 15 * time.Second
		if o.IdleTTL < o.ReapInterval {
			o.ReapInterval = o.IdleTTL / 2
			if o.ReapInterval <= 0 {
				o.ReapInterval = 50 * time.Millisecond
			}
		}
	}
	return o
}

// Pool manages up to MaxChannelsPerHost reusable SFTP clients per SSH host,
// handling idle eviction, channel rate-limit backoff, and root elevation generations.
type Pool struct {
	acquirer ConnAcquirer
	opts     PoolOptions

	mu      sync.Mutex
	buckets map[string]*hostBucket
	closed  bool
	stopCh  chan struct{}
	wg      sync.WaitGroup
}

// NewPool creates an SFTP client pool with background idle channel reaping.
func NewPool(acquirer ConnAcquirer, opts PoolOptions) *Pool {
	o := opts.withDefaults()
	p := &Pool{
		acquirer: acquirer,
		opts:     o,
		buckets:  make(map[string]*hostBucket),
		stopCh:   make(chan struct{}),
	}
	p.wg.Add(1)
	go p.reapLoop()
	return p
}

// Close shuts down the reaper, closes all pooled clients, and zeroizes sudo buffers.
func (p *Pool) Close() {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	p.closed = true
	close(p.stopCh)

	var toClose []*pooledEntry
	for _, b := range p.buckets {
		toClose = append(toClose, b.idle...)
		b.idle = nil
		if b.elevation.sudoPassword != nil {
			vault.Zeroize(b.elevation.sudoPassword)
			b.elevation.sudoPassword = nil
		}
	}
	p.buckets = make(map[string]*hostBucket)
	p.mu.Unlock()

	for _, e := range toClose {
		e.close()
	}
	p.wg.Wait()
}

// EvictHost closes all idle SFTP channels for hostID (e.g. after disconnect or rate limit).
func (p *Pool) EvictHost(hostID string) {
	p.mu.Lock()
	b, ok := p.buckets[hostID]
	var toClose []*pooledEntry
	if ok {
		toClose = append(toClose, b.idle...)
		b.idle = nil
	}
	p.mu.Unlock()

	for _, e := range toClose {
		e.close()
	}
}

// GetPrivilegeStatus returns the current root elevation state for hostID.
func (p *Pool) GetPrivilegeStatus(hostID string) PrivilegeStatus {
	p.mu.Lock()
	defer p.mu.Unlock()
	b, ok := p.buckets[hostID]
	if !ok || !b.elevation.elevated {
		var gen int64
		if ok {
			gen = b.elevation.generation
		}
		return PrivilegeStatus{HostID: hostID, Elevated: false, Generation: gen}
	}
	uid := b.elevation.verifiedUID
	return PrivilegeStatus{
		HostID:         hostID,
		Elevated:       true,
		VerifiedUID:    &uid,
		Generation:     b.elevation.generation,
		SftpServerPath: b.elevation.sftpServerPath,
	}
}

func (p *Pool) getBucketLocked(hostID string) *hostBucket {
	b, ok := p.buckets[hostID]
	if !ok {
		b = &hostBucket{}
		p.buckets[hostID] = b
	}
	return b
}

// Acquire returns a checked-out SFTP client for hostID, creating a new channel
// (normal or elevated matching the host's current generation) if none is idle.
func (p *Pool) Acquire(ctx context.Context, hostID string) (*PooledClient, error) {
	if p.acquirer == nil {
		return nil, types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager not configured")
	}

	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil, types.NewError(types.ErrCodeDaemonDisconnected, "SFTP pool is closed")
	}
	b := p.getBucketLocked(hostID)
	gen := b.elevation.generation
	elevated := b.elevation.elevated
	serverPath := b.elevation.sftpServerPath
	var sudoCopy []byte
	if elevated && len(b.elevation.sudoPassword) > 0 {
		sudoCopy = append([]byte(nil), b.elevation.sudoPassword...)
	}

	// Reuse an idle client from the current elevation generation if available.
	for len(b.idle) > 0 {
		n := len(b.idle) - 1
		e := b.idle[n]
		b.idle = b.idle[:n]
		if e.generation == gen && e.elevated == elevated {
			b.inUse++
			p.mu.Unlock()
			vault.Zeroize(sudoCopy)
			return &PooledClient{pool: p, hostID: hostID, entry: e}, nil
		}
		// Retire stale generation channel outside lock.
		go e.close()
	}

	if b.inUse >= p.opts.MaxChannelsPerHost {
		p.mu.Unlock()
		vault.Zeroize(sudoCopy)
		return nil, types.NewError(types.ErrCodeTimeout, "SFTP channel pool exhausted for host (max 4 concurrent channels)")
	}
	b.inUse++
	p.mu.Unlock()
	defer vault.Zeroize(sudoCopy)

	entry, err := p.openChannel(ctx, hostID, gen, elevated, serverPath, sudoCopy)
	if err != nil {
		p.mu.Lock()
		if b2, ok := p.buckets[hostID]; ok && b2.inUse > 0 {
			b2.inUse--
		}
		p.mu.Unlock()
		if isChannelRateLimitErr(err) {
			p.EvictHost(hostID)
		}
		return nil, err
	}
	return &PooledClient{pool: p, hostID: hostID, entry: entry}, nil
}

func (p *Pool) openChannel(
	ctx context.Context,
	hostID string,
	gen int64,
	elevated bool,
	serverPath string,
	sudoPassword []byte,
) (*pooledEntry, error) {
	mc, releaseSSH, err := p.acquirer.Acquire(ctx, hostID)
	if err != nil {
		return nil, err
	}

	if elevated {
		sc, sshSess, err := openSudoSftpClient(mc.Client, serverPath, sudoPassword)
		if err != nil {
			releaseSSH()
			return nil, err
		}
		return &pooledEntry{
			client:     sc,
			sshSess:    sshSess,
			releaseSSH: releaseSSH,
			generation: gen,
			elevated:   true,
			lastUsed:   time.Now(),
		}, nil
	}

	sc, err := OpenClient(mc.Client)
	if err != nil {
		releaseSSH()
		return nil, err
	}
	return &pooledEntry{
		client:     sc,
		releaseSSH: releaseSSH,
		generation: gen,
		elevated:   false,
		lastUsed:   time.Now(),
	}, nil
}

func (p *Pool) release(hostID string, entry *pooledEntry, opErr error) {
	evictEntry := isChannelBrokenErr(opErr)
	rateLimited := isChannelRateLimitErr(opErr)

	p.mu.Lock()
	b, ok := p.buckets[hostID]
	if !ok || p.closed {
		p.mu.Unlock()
		entry.close()
		return
	}
	if b.inUse > 0 {
		b.inUse--
	}

	var extraClose []*pooledEntry
	if rateLimited {
		extraClose = append(extraClose, b.idle...)
		b.idle = nil
		evictEntry = true
	}

	if evictEntry || entry.generation != b.elevation.generation || entry.elevated != b.elevation.elevated || len(b.idle) >= p.opts.MaxChannelsPerHost {
		p.mu.Unlock()
		entry.close()
		for _, e := range extraClose {
			e.close()
		}
		return
	}

	entry.lastUsed = time.Now()
	b.idle = append(b.idle, entry)
	p.mu.Unlock()

	for _, e := range extraClose {
		e.close()
	}
}

func (p *Pool) reapLoop() {
	defer p.wg.Done()
	ticker := time.NewTicker(p.opts.ReapInterval)
	defer ticker.Stop()

	for {
		select {
		case <-p.stopCh:
			return
		case now := <-ticker.C:
			var expired []*pooledEntry
			p.mu.Lock()
			for _, b := range p.buckets {
				kept := b.idle[:0]
				for _, e := range b.idle {
					if now.Sub(e.lastUsed) >= p.opts.IdleTTL {
						expired = append(expired, e)
					} else {
						kept = append(kept, e)
					}
				}
				b.idle = kept
			}
			p.mu.Unlock()
			for _, e := range expired {
				e.close()
			}
		}
	}
}

func isChannelRateLimitErr(err error) bool {
	if err == nil {
		return false
	}
	low := strings.ToLower(err.Error())
	return strings.Contains(low, "administratively prohibited") ||
		strings.Contains(low, "resource shortage") ||
		strings.Contains(low, "open failed") ||
		strings.Contains(low, "too many open") ||
		strings.Contains(low, "maxsessions")
}

func isChannelBrokenErr(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, sftp.ErrSSHFxConnectionLost) {
		return true
	}
	low := strings.ToLower(err.Error())
	return strings.Contains(low, "connection lost") ||
		strings.Contains(low, "broken pipe") ||
		strings.Contains(low, "use of closed") ||
		strings.Contains(low, "eof")
}
