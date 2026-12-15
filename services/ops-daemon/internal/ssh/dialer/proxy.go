package dialer

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/proxy"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

// DialTarget establishes a TCP connection to targetAddr, optionally traversing
// a SOCKS4/4a, SOCKS5, HTTP CONNECT, or HTTPS CONNECT proxy unless disableProxy is true.
func DialTarget(ctx context.Context, targetAddr, proxyURL string, disableProxy bool, timeout time.Duration) (net.Conn, error) {
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	baseDialer := &net.Dialer{
		Timeout:   timeout,
		KeepAlive: 30 * time.Second,
	}
	rawProxy := strings.TrimSpace(proxyURL)
	if disableProxy || rawProxy == "" {
		conn, err := baseDialer.DialContext(ctx, "tcp", targetAddr)
		if err != nil {
			return nil, classifyDialError(err, false)
		}
		return conn, nil
	}

	u, err := url.Parse(rawProxy)
	if err != nil || u.Host == "" {
		return nil, types.WrapError(types.ErrCodeProxyError, "invalid proxy URL", err)
	}

	switch strings.ToLower(u.Scheme) {
	case "socks5", "socks5h":
		return dialViaSOCKS5(ctx, targetAddr, u, baseDialer)
	case "socks4", "socks4a":
		return dialViaSOCKS4(ctx, targetAddr, u, baseDialer, timeout)
	case "http", "https":
		return dialViaHTTPConnect(ctx, targetAddr, u, baseDialer, timeout)
	default:
		return nil, types.NewError(types.ErrCodeProxyError, fmt.Sprintf("unsupported proxy scheme %q", u.Scheme))
	}
}

func dialViaSOCKS5(ctx context.Context, targetAddr string, u *url.URL, baseDialer *net.Dialer) (net.Conn, error) {
	var auth *proxy.Auth
	if u.User != nil {
		pwd, _ := u.User.Password()
		auth = &proxy.Auth{
			User:     u.User.Username(),
			Password: pwd,
		}
	}
	d, err := proxy.SOCKS5("tcp", u.Host, auth, baseDialer)
	if err != nil {
		return nil, types.WrapError(types.ErrCodeProxyError, "init SOCKS5 proxy dialer", err)
	}
	if cd, ok := d.(proxy.ContextDialer); ok {
		conn, err := cd.DialContext(ctx, "tcp", targetAddr)
		if err != nil {
			return nil, classifyDialError(err, true)
		}
		return conn, nil
	}
	conn, err := d.Dial("tcp", targetAddr)
	if err != nil {
		return nil, classifyDialError(err, true)
	}
	return conn, nil
}

func dialViaSOCKS4(ctx context.Context, targetAddr string, u *url.URL, baseDialer *net.Dialer, timeout time.Duration) (net.Conn, error) {
	host, portStr, err := net.SplitHostPort(targetAddr)
	if err != nil {
		return nil, types.WrapError(types.ErrCodeInvalid, "invalid target address", err)
	}
	port, err := strconv.Atoi(portStr)
	if err != nil || port <= 0 || port > 65535 {
		return nil, types.NewError(types.ErrCodeInvalid, "invalid target port")
	}

	conn, err := baseDialer.DialContext(ctx, "tcp", u.Host)
	if err != nil {
		return nil, classifyDialError(err, true)
	}
	_ = conn.SetDeadline(time.Now().Add(timeout))

	user := ""
	if u.User != nil {
		user = u.User.Username()
	}

	ip := net.ParseIP(host).To4()
	var req []byte
	req = append(req, 0x04, 0x01)
	var portBuf [2]byte
	binary.BigEndian.PutUint16(portBuf[:], uint16(port))
	req = append(req, portBuf[:]...)
	if ip != nil {
		req = append(req, ip...)
		req = append(req, []byte(user)...)
		req = append(req, 0x00)
	} else {
		// SOCKS4a: 0.0.0.1 + userid\0 + hostname\0
		req = append(req, 0x00, 0x00, 0x00, 0x01)
		req = append(req, []byte(user)...)
		req = append(req, 0x00)
		req = append(req, []byte(host)...)
		req = append(req, 0x00)
	}

	if _, err := conn.Write(req); err != nil {
		_ = conn.Close()
		return nil, classifyDialError(err, true)
	}
	var resp [8]byte
	if _, err := io.ReadFull(conn, resp[:]); err != nil {
		_ = conn.Close()
		return nil, classifyDialError(err, true)
	}
	if resp[1] != 0x5A {
		_ = conn.Close()
		return nil, types.NewError(types.ErrCodeProxyError, fmt.Sprintf("SOCKS4 proxy rejected connection (status=0x%02x)", resp[1]))
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

func dialViaHTTPConnect(ctx context.Context, targetAddr string, u *url.URL, baseDialer *net.Dialer, timeout time.Duration) (net.Conn, error) {
	conn, err := baseDialer.DialContext(ctx, "tcp", u.Host)
	if err != nil {
		return nil, classifyDialError(err, true)
	}
	if strings.EqualFold(u.Scheme, "https") {
		tlsConn := tls.Client(conn, &tls.Config{
			ServerName: u.Hostname(),
			MinVersion: tls.VersionTLS12,
		})
		hsCtx, cancel := context.WithTimeout(ctx, timeout)
		err = tlsConn.HandshakeContext(hsCtx)
		cancel()
		if err != nil {
			_ = conn.Close()
			return nil, types.WrapError(types.ErrCodeProxyError, "HTTPS proxy TLS handshake failed", err)
		}
		conn = tlsConn
	}

	_ = conn.SetDeadline(time.Now().Add(timeout))
	req := &http.Request{
		Method: http.MethodConnect,
		URL:    &url.URL{Opaque: targetAddr},
		Host:   targetAddr,
		Header: make(http.Header),
	}
	req.Header.Set("Proxy-Connection", "keep-alive")
	if u.User != nil {
		pwd, _ := u.User.Password()
		cred := base64.StdEncoding.EncodeToString([]byte(u.User.Username() + ":" + pwd))
		req.Header.Set("Proxy-Authorization", "Basic "+cred)
	}
	if err := req.Write(conn); err != nil {
		_ = conn.Close()
		return nil, classifyDialError(err, true)
	}

	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, req)
	if err != nil {
		_ = conn.Close()
		return nil, classifyDialError(err, true)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_ = conn.Close()
		return nil, types.NewError(types.ErrCodeProxyError, fmt.Sprintf("HTTP proxy CONNECT failed: %s", resp.Status))
	}
	_ = conn.SetDeadline(time.Time{})

	if br.Buffered() > 0 {
		return &bufferedConn{Conn: conn, br: br}, nil
	}
	return conn, nil
}

type bufferedConn struct {
	net.Conn
	br *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) {
	return c.br.Read(p)
}

func classifyDialError(err error, viaProxy bool) error {
	if err == nil {
		return nil
	}
	if se, ok := types.AsError(err); ok {
		return se
	}
	var netErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &netErr) && netErr.Timeout()) {
		if viaProxy {
			return types.WrapError(types.ErrCodeTimeout, "proxy connection timed out", err)
		}
		return types.WrapError(types.ErrCodeTimeout, "SSH connection timed out", err)
	}
	if viaProxy {
		return types.WrapError(types.ErrCodeProxyError, "proxy dial failed", err)
	}
	return types.WrapError(types.ErrCodeUnreachable, "host unreachable", err)
}
