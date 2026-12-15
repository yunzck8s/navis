package dialer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// TestConnectionInput tests either an existing saved HostID or an unsaved draft config.
type TestConnectionInput struct {
	HostID string
	Draft  *types.HostSaveInput
}

// TestConnection performs an ephemeral SSH dial + hostkey + auth handshake and immediately closes it.
func (m *HostConnectionManager) TestConnection(ctx context.Context, in TestConnectionInput) types.TestConnectionResult {
	start := time.Now()
	var (
		rec      store.SSHHost
		override *types.SecretPayload
		err      error
	)

	if in.Draft != nil && strings.TrimSpace(in.Draft.Host) != "" {
		rec = hostRecordFromDraft(*in.Draft)
		privKey := in.Draft.EffectivePrivateKey()
		if in.Draft.Password != "" || privKey != "" || in.Draft.Passphrase != "" {
			override = &types.SecretPayload{
				Password:      in.Draft.Password,
				PrivateKeyPEM: privKey,
				Passphrase:    in.Draft.Passphrase,
			}
		} else if rec.ID != "" && m.store != nil {
			if existing, gErr := m.store.GetSSHHost(ctx, rec.ID); gErr == nil {
				rec.SecretCiphertext = existing.SecretCiphertext
			}
		}
	} else {
		if strings.TrimSpace(in.HostID) == "" {
			errEnv := types.NewError(types.ErrCodeInvalid, "hostId or draft host is required").ToResponse()
			return types.TestConnectionResult{
				OK:           false,
				Error:        &errEnv,
				ErrorMessage: errEnv.Error,
				ErrorCode:    errEnv.Code,
			}
		}
		rec, err = m.store.GetSSHHost(ctx, in.HostID)
		if err != nil {
			code := types.ErrCodeInternal
			if errors.Is(err, store.ErrNotFound) {
				code = types.ErrCodeNotFound
			}
			errEnv := types.NewError(code, err.Error()).ToResponse()
			return types.TestConnectionResult{OK: false, Error: &errEnv, ErrorMessage: err.Error(), ErrorCode: code}
		}
	}

	mc, err := m.dialHostRecord(ctx, rec, override, false)
	elapsed := time.Since(start).Milliseconds()
	if err != nil {
		var errEnv types.ErrorResponse
		if se, ok := types.AsError(err); ok {
			errEnv = se.ToResponse()
		} else {
			errEnv = types.NewError(types.ErrCodeInternal, err.Error()).ToResponse()
		}
		return types.TestConnectionResult{
			OK:           false,
			LatencyMs:    elapsed,
			Error:        &errEnv,
			ErrorMessage: errEnv.Error,
			ErrorCode:    errEnv.Code,
		}
	}
	defer mc.closeUnderlying()

	if rec.ID != "" {
		m.setLatency(rec.ID, elapsed)
	}
	return types.TestConnectionResult{
		OK:            true,
		LatencyMs:     elapsed,
		ServerVersion: mc.ServerVersion,
		HostKeyType:   mc.HostKeyType,
		HostKeySHA256: mc.HostKeySHA256,
		HopCount:      mc.HopCount,
	}
}

// PingHosts probes TCP reachability and RTT latency concurrently for hostIDs (or all hosts if empty).
func (m *HostConnectionManager) PingHosts(ctx context.Context, hostIDs []string) ([]types.PingHostResult, error) {
	var hosts []store.SSHHost
	if len(hostIDs) == 0 {
		all, err := m.store.ListSSHHosts(ctx)
		if err != nil {
			return nil, err
		}
		hosts = all
	} else {
		hosts = make([]store.SSHHost, 0, len(hostIDs))
		for _, id := range hostIDs {
			h, err := m.store.GetSSHHost(ctx, id)
			if err == nil {
				hosts = append(hosts, h)
			}
		}
	}

	results := make([]types.PingHostResult, len(hosts))
	sem := make(chan struct{}, maxPingConcurrency)
	var wg sync.WaitGroup

	for i, h := range hosts {
		wg.Add(1)
		go func(idx int, rec store.SSHHost) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				results[idx] = types.PingHostResult{
					HostID:    rec.ID,
					Reachable: false,
					Error:     ctx.Err().Error(),
					CheckedAt: time.Now().UTC().Format(time.RFC3339),
				}
				return
			}

			port := rec.Port
			if port <= 0 {
				port = 22
			}
			addr := net.JoinHostPort(rec.Host, strconv.Itoa(port))
			start := time.Now()
			conn, err := DialTarget(ctx, addr, rec.ProxyURL, rec.DisableProxy, m.opts.PingTimeout)
			elapsed := time.Since(start).Milliseconds()
			checkedAt := time.Now().UTC().Format(time.RFC3339)
			if err != nil {
				results[idx] = types.PingHostResult{
					HostID:    rec.ID,
					Reachable: false,
					Error:     err.Error(),
					CheckedAt: checkedAt,
				}
				return
			}
			_ = conn.Close()
			m.setLatency(rec.ID, elapsed)
			lat := elapsed
			results[idx] = types.PingHostResult{
				HostID:    rec.ID,
				Reachable: true,
				LatencyMs: &lat,
				CheckedAt: checkedAt,
			}
		}(i, h)
	}
	wg.Wait()
	return results, nil
}

// resolveHopChain returns the ordered dial sequence [bastion0, ..., bastionN, target]
// after running DFS cycle detection and enforcing the <= 20 hops bound.
func (m *HostConnectionManager) resolveHopChain(ctx context.Context, target store.SSHHost) ([]store.SSHHost, error) {
	allHostsByID := make(map[string]store.SSHHost)
	allHostsByAlias := make(map[string]store.SSHHost)
	if m.store != nil {
		if list, err := m.store.ListSSHHosts(ctx); err == nil {
			for _, h := range list {
				allHostsByID[h.ID] = h
				if h.Title != "" {
					allHostsByAlias[strings.ToLower(h.Title)] = h
				}
				opts := decodeHostOptions(h.OptionsJSON)
				if opts.SshConfigAlias != "" {
					allHostsByAlias[strings.ToLower(opts.SshConfigAlias)] = h
				}
			}
		}
	}
	if target.ID != "" {
		allHostsByID[target.ID] = target
	}

	visiting := make(map[string]bool)
	var chain []store.SSHHost

	var visit func(rec store.SSHHost) error
	visit = func(rec store.SSHHost) error {
		key := hopIdentityKey(rec)
		if visiting[key] {
			return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("ProxyJump cycle detected involving %q", key))
		}
		visiting[key] = true
		defer delete(visiting, key)

		var hops []types.ProxyJumpHop
		if len(rec.ProxyJumpChainJSON) > 0 {
			_ = json.Unmarshal(rec.ProxyJumpChainJSON, &hops)
		}
		for _, hopSpec := range hops {
			hopRec, found := resolveJumpHopRecord(hopSpec, rec, allHostsByID, allHostsByAlias)
			if !found {
				return types.NewError(types.ErrCodeNotFound, fmt.Sprintf("ProxyJump hop %q not found", hopSpec.HostID))
			}
			if err := visit(hopRec); err != nil {
				return err
			}
		}

		chain = append(chain, rec)
		if len(chain)-1 > MaxProxyJumpHops {
			return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("ProxyJump chain exceeds maximum of %d hops", MaxProxyJumpHops))
		}
		return nil
	}

	if err := visit(target); err != nil {
		return nil, err
	}
	if len(chain)-1 > MaxProxyJumpHops {
		return nil, types.NewError(types.ErrCodeInvalid, fmt.Sprintf("ProxyJump chain exceeds maximum of %d hops", MaxProxyJumpHops))
	}
	return chain, nil
}

func hopIdentityKey(rec store.SSHHost) string {
	if rec.ID != "" {
		return "id:" + rec.ID
	}
	port := rec.Port
	if port <= 0 {
		port = 22
	}
	return "addr:" + strings.ToLower(rec.Host) + ":" + strconv.Itoa(port)
}

func resolveJumpHopRecord(
	spec types.ProxyJumpHop,
	parent store.SSHHost,
	byID map[string]store.SSHHost,
	byAlias map[string]store.SSHHost,
) (store.SSHHost, bool) {
	if spec.HostID != "" {
		if rec, ok := byID[spec.HostID]; ok {
			return rec, true
		}
		return store.SSHHost{}, false
	}
	if spec.Host != "" {
		if rec, ok := byAlias[strings.ToLower(spec.Host)]; ok {
			if spec.Username != "" {
				rec.Username = spec.Username
			}
			if spec.Port > 0 {
				rec.Port = spec.Port
			}
			return rec, true
		}
		port := spec.Port
		if port <= 0 {
			port = 22
		}
		user := spec.Username
		if user == "" {
			user = parent.Username
		}
		return store.SSHHost{
			Title:         spec.Host,
			Host:          spec.Host,
			Port:          port,
			Username:      user,
			AuthType:      "agent",
			VerifyHostKey: parent.VerifyHostKey,
			ProxyURL:      parent.ProxyURL,
			DisableProxy:  parent.DisableProxy,
		}, true
	}
	return store.SSHHost{}, false
}

func dialViaBastion(ctx context.Context, bastion *ssh.Client, targetAddr string, timeout time.Duration) (net.Conn, error) {
	type res struct {
		conn net.Conn
		err  error
	}
	ch := make(chan res, 1)
	go func() {
		c, err := bastion.Dial("tcp", targetAddr)
		ch <- res{conn: c, err: err}
	}()

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case r := <-ch:
		if r.err != nil {
			return nil, types.WrapError(types.ErrCodeProxyError, fmt.Sprintf("bastion dial to %s failed", targetAddr), r.err)
		}
		return r.conn, nil
	case <-timer.C:
		return nil, types.NewError(types.ErrCodeTimeout, fmt.Sprintf("bastion dial to %s timed out", targetAddr))
	case <-ctx.Done():
		return nil, types.WrapError(types.ErrCodeTimeout, "bastion dial cancelled", ctx.Err())
	}
}

func (m *HostConnectionManager) startKeepalive(rec store.SSHHost, mc *ManagedConn) {
	opts := decodeHostOptions(rec.OptionsJSON)
	interval := m.opts.KeepaliveInterval
	if opts.KeepaliveIntervalSec > 0 {
		interval = time.Duration(opts.KeepaliveIntervalSec) * time.Second
	} else if opts.ServerAliveInterval > 0 {
		interval = time.Duration(opts.ServerAliveInterval) * time.Second
	}
	countMax := m.opts.KeepaliveCountMax
	if opts.KeepaliveCountMax > 0 {
		countMax = opts.KeepaliveCountMax
	} else if opts.ServerAliveCountMax > 0 {
		countMax = opts.ServerAliveCountMax
	}

	kaCtx, kaCancel := context.WithCancel(context.Background())
	mc.mu.Lock()
	mc.keepaliveCancel = kaCancel
	mc.mu.Unlock()

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		missed := 0

		for {
			select {
			case <-kaCtx.Done():
				return
			case <-ticker.C:
				reqDone := make(chan error, 1)
				go func() {
					_, _, err := mc.Client.SendRequest("keepalive@openssh.com", true, nil)
					reqDone <- err
				}()
				reqTimeout := interval
				if reqTimeout > 10*time.Second {
					reqTimeout = 10 * time.Second
				}
				t := time.NewTimer(reqTimeout)
				var err error
				select {
				case err = <-reqDone:
					t.Stop()
				case <-t.C:
					err = context.DeadlineExceeded
				case <-kaCtx.Done():
					t.Stop()
					return
				}
				if err != nil {
					missed++
					if missed >= countMax {
						m.mu.Lock()
						if cur, ok := m.conns[rec.ID]; ok && cur == mc {
							delete(m.conns, rec.ID)
						}
						m.mu.Unlock()
						m.setState(rec.ID, types.HostStatusReconnecting, "keepalive timeout")
						mc.closeUnderlying()
						m.setState(rec.ID, types.HostStatusUnreachable, "connection lost (keepalive timeout)")
						return
					}
				} else {
					missed = 0
				}
			}
		}
	}()
}

// pausableDeadline enforces a handshake timeout that pauses cleanly while
// waiting for interactive host key verification or 2FA input.
type pausableDeadline struct {
	mu       sync.Mutex
	conn     net.Conn
	timeout  time.Duration
	timer    *time.Timer
	paused   bool
	stopped  bool
	timedOut bool
	cancelWg chan struct{}
}

func newPausableDeadline(ctx context.Context, conn net.Conn, timeout time.Duration) *pausableDeadline {
	pd := &pausableDeadline{
		conn:     conn,
		timeout:  timeout,
		cancelWg: make(chan struct{}),
	}
	pd.timer = time.AfterFunc(timeout, pd.onTimeout)
	go func() {
		select {
		case <-ctx.Done():
			pd.mu.Lock()
			stopped := pd.stopped
			pd.mu.Unlock()
			if !stopped {
				_ = conn.Close()
			}
		case <-pd.cancelWg:
		}
	}()
	return pd
}

func (p *pausableDeadline) onTimeout() {
	p.mu.Lock()
	if p.stopped || p.paused {
		p.mu.Unlock()
		return
	}
	p.timedOut = true
	p.mu.Unlock()
	_ = p.conn.Close()
}

func (p *pausableDeadline) Pause() {
	p.mu.Lock()
	if !p.stopped {
		p.paused = true
		if p.timer != nil {
			p.timer.Stop()
		}
	}
	p.mu.Unlock()
}

func (p *pausableDeadline) Resume() {
	p.mu.Lock()
	if !p.stopped && p.paused {
		p.paused = false
		p.timer = time.AfterFunc(p.timeout, p.onTimeout)
	}
	p.mu.Unlock()
}

func (p *pausableDeadline) Stop() {
	p.mu.Lock()
	if !p.stopped {
		p.stopped = true
		if p.timer != nil {
			p.timer.Stop()
		}
		close(p.cancelWg)
	}
	p.mu.Unlock()
}

func (p *pausableDeadline) TimedOut() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.timedOut
}

func decodeHostOptions(raw json.RawMessage) types.HostOptions {
	var opts types.HostOptions
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &opts)
	}
	return opts
}

func hostRecordFromDraft(in types.HostSaveInput) store.SSHHost {
	port := in.Port
	if port <= 0 {
		port = 22
	}
	verify := true
	if in.VerifyHostKey != nil {
		verify = *in.VerifyHostKey
	}
	jumpJSON, _ := json.Marshal(in.ProxyJumpChain)
	if len(in.ProxyJumpChain) == 0 {
		jumpJSON = []byte("[]")
	}
	optsJSON, _ := json.Marshal(in.Options)
	authType := in.AuthType
	if authType == "" {
		if in.EffectivePrivateKey() != "" || len(in.Options.IdentityFiles) > 0 || in.Options.IdentityFilePath != "" {
			authType = "private_key"
		} else if in.Password != "" {
			authType = "password"
		} else {
			authType = "agent"
		}
	}
	return store.SSHHost{
		ID:                 in.ID,
		Title:              in.Title,
		Host:               in.Host,
		Port:               port,
		Username:           in.Username,
		AuthType:           authType,
		IdentityID:         in.IdentityID,
		ProxyJumpChainJSON: jumpJSON,
		ProxyURL:           in.ProxyURL,
		DisableProxy:       in.DisableProxy,
		ForwardAgent:       in.ForwardAgent,
		VerifyHostKey:      verify,
		OptionsJSON:        optsJSON,
	}
}
