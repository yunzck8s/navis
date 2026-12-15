package tunnel

import (
	"context"
	"net"
	"strconv"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

func (m *Manager) serveLocalForward(ctx context.Context, at *activeTunnel, mc *dialer.ManagedConn) error {
	bindAddr := net.JoinHostPort(defaultAddr(at.cfg.LocalAddr), strconv.Itoa(at.cfg.LocalPort))
	ln, err := net.Listen("tcp", bindAddr)
	if err != nil {
		return types.WrapError(types.ErrCodeInvalid, "bind local tunnel listener "+bindAddr, err)
	}
	at.setListener(ln)
	defer at.closeListener()

	stopWatch := watchTunnelStop(ctx, mc, ln)
	defer stopWatch()

	m.markActive(at)
	remoteTarget := net.JoinHostPort(at.cfg.RemoteAddr, strconv.Itoa(at.cfg.RemotePort))

	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		at.activeConn.Add(1)
		go func(localConn net.Conn) {
			defer at.activeConn.Add(-1)
			defer localConn.Close()
			remoteConn, dErr := mc.Client.Dial("tcp", remoteTarget)
			if dErr != nil {
				return
			}
			defer remoteConn.Close()
			pipeBidirectional(localConn, remoteConn)
		}(conn)
	}
}

func (m *Manager) serveRemoteForward(ctx context.Context, at *activeTunnel, mc *dialer.ManagedConn) error {
	remoteBind := net.JoinHostPort(defaultAddr(at.cfg.RemoteAddr), strconv.Itoa(at.cfg.RemotePort))
	ln, err := mc.Client.Listen("tcp", remoteBind)
	if err != nil {
		return types.WrapError(types.ErrCodeUnreachable, "bind remote tunnel listener "+remoteBind, err)
	}
	at.setListener(ln)
	defer at.closeListener()

	stopWatch := watchTunnelStop(ctx, mc, ln)
	defer stopWatch()

	m.markActive(at)
	localTarget := net.JoinHostPort(defaultAddr(at.cfg.LocalAddr), strconv.Itoa(at.cfg.LocalPort))

	for {
		remoteConn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		at.activeConn.Add(1)
		go func(rc net.Conn) {
			defer at.activeConn.Add(-1)
			defer rc.Close()
			localConn, dErr := net.DialTimeout("tcp", localTarget, localDialTimeout)
			if dErr != nil {
				return
			}
			defer localConn.Close()
			pipeBidirectional(rc, localConn)
		}(remoteConn)
	}
}

func (m *Manager) serveDynamicSOCKS5(ctx context.Context, at *activeTunnel, mc *dialer.ManagedConn) error {
	bindAddr := net.JoinHostPort(defaultAddr(at.cfg.LocalAddr), strconv.Itoa(at.cfg.LocalPort))
	ln, err := net.Listen("tcp", bindAddr)
	if err != nil {
		return types.WrapError(types.ErrCodeInvalid, "bind SOCKS5 tunnel listener "+bindAddr, err)
	}
	at.setListener(ln)
	defer at.closeListener()

	stopWatch := watchTunnelStop(ctx, mc, ln)
	defer stopWatch()

	m.markActive(at)

	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		at.activeConn.Add(1)
		go func(clientConn net.Conn) {
			defer at.activeConn.Add(-1)
			serveSOCKS5Conn(clientConn, mc.Client.Dial)
		}(conn)
	}
}

func watchTunnelStop(ctx context.Context, mc *dialer.ManagedConn, ln net.Listener) func() {
	done := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			_ = ln.Close()
		case <-done:
		}
	}()
	if mc != nil && mc.Client != nil {
		go func() {
			waitCh := make(chan struct{})
			go func() {
				_ = mc.Client.Wait()
				close(waitCh)
			}()
			select {
			case <-waitCh:
				_ = ln.Close()
			case <-done:
			}
		}()
	}
	return func() { close(done) }
}
