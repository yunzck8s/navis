package tunnel

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"time"
)

const (
	socksVersion5     = 0x05
	socksAuthNone     = 0x00
	socksAuthNoAccept = 0xFF
	socksCmdConnect   = 0x01
	socksAtypIPv4     = 0x01
	socksAtypDomain   = 0x03
	socksAtypIPv6     = 0x04

	socksReplySucceeded          = 0x00
	socksReplyGeneralFailure     = 0x01
	socksReplyCmdNotSupported    = 0x07
	socksReplyAddrNotSupported   = 0x08
	socksHandshakeReadTimeout    = 15 * time.Second
)

// serveSOCKS5Conn implements pure-Go RFC 1928 SOCKS5 CONNECT forwarding over dialRemote.
func serveSOCKS5Conn(clientConn net.Conn, dialRemote func(network, addr string) (net.Conn, error)) {
	defer clientConn.Close()
	_ = clientConn.SetDeadline(time.Now().Add(socksHandshakeReadTimeout))

	// 1. Greeting: VER | NMETHODS | METHODS...
	var hdr [2]byte
	if _, err := io.ReadFull(clientConn, hdr[:]); err != nil {
		return
	}
	if hdr[0] != socksVersion5 {
		return
	}
	nMethods := int(hdr[1])
	if nMethods == 0 {
		_, _ = clientConn.Write([]byte{socksVersion5, socksAuthNoAccept})
		return
	}
	methods := make([]byte, nMethods)
	if _, err := io.ReadFull(clientConn, methods); err != nil {
		return
	}
	hasNoAuth := false
	for _, m := range methods {
		if m == socksAuthNone {
			hasNoAuth = true
			break
		}
	}
	if !hasNoAuth {
		_, _ = clientConn.Write([]byte{socksVersion5, socksAuthNoAccept})
		return
	}
	if _, err := clientConn.Write([]byte{socksVersion5, socksAuthNone}); err != nil {
		return
	}

	// 2. Request: VER | CMD | RSV | ATYP | DST.ADDR | DST.PORT
	var req [4]byte
	if _, err := io.ReadFull(clientConn, req[:]); err != nil {
		return
	}
	if req[0] != socksVersion5 {
		return
	}
	if req[1] != socksCmdConnect {
		writeSOCKS5Reply(clientConn, socksReplyCmdNotSupported, nil)
		return
	}

	host, err := readSOCKS5Address(clientConn, req[3])
	if err != nil {
		writeSOCKS5Reply(clientConn, socksReplyAddrNotSupported, nil)
		return
	}
	var portBuf [2]byte
	if _, err := io.ReadFull(clientConn, portBuf[:]); err != nil {
		return
	}
	port := binary.BigEndian.Uint16(portBuf[:])
	targetAddr := net.JoinHostPort(host, strconv.Itoa(int(port)))

	// Clear handshake deadline before dialing & streaming.
	_ = clientConn.SetDeadline(time.Time{})

	remoteConn, err := dialRemote("tcp", targetAddr)
	if err != nil {
		writeSOCKS5Reply(clientConn, socksReplyGeneralFailure, nil)
		return
	}
	defer remoteConn.Close()

	if err := writeSOCKS5Reply(clientConn, socksReplySucceeded, remoteConn.LocalAddr()); err != nil {
		return
	}
	pipeBidirectional(clientConn, remoteConn)
}

func readSOCKS5Address(r io.Reader, atyp byte) (string, error) {
	switch atyp {
	case socksAtypIPv4:
		var ip [4]byte
		if _, err := io.ReadFull(r, ip[:]); err != nil {
			return "", err
		}
		return net.IP(ip[:]).String(), nil
	case socksAtypIPv6:
		var ip [16]byte
		if _, err := io.ReadFull(r, ip[:]); err != nil {
			return "", err
		}
		return net.IP(ip[:]).String(), nil
	case socksAtypDomain:
		var lenBuf [1]byte
		if _, err := io.ReadFull(r, lenBuf[:]); err != nil {
			return "", err
		}
		dLen := int(lenBuf[0])
		if dLen == 0 {
			return "", errors.New("empty domain name")
		}
		dom := make([]byte, dLen)
		if _, err := io.ReadFull(r, dom); err != nil {
			return "", err
		}
		return string(dom), nil
	default:
		return "", fmt.Errorf("unsupported SOCKS5 atyp 0x%02x", atyp)
	}
}

func writeSOCKS5Reply(w io.Writer, rep byte, bindAddr net.Addr) error {
	var (
		ip   = net.IPv4zero.To4()
		port uint16
	)
	if tcpAddr, ok := bindAddr.(*net.TCPAddr); ok && tcpAddr != nil {
		if v4 := tcpAddr.IP.To4(); v4 != nil {
			ip = v4
		} else if len(tcpAddr.IP) == net.IPv6len {
			resp := make([]byte, 4+16+2)
			resp[0] = socksVersion5
			resp[1] = rep
			resp[2] = 0x00
			resp[3] = socksAtypIPv6
			copy(resp[4:20], tcpAddr.IP)
			binary.BigEndian.PutUint16(resp[20:22], uint16(tcpAddr.Port))
			_, err := w.Write(resp)
			return err
		}
		port = uint16(tcpAddr.Port)
	}
	resp := []byte{
		socksVersion5, rep, 0x00, socksAtypIPv4,
		ip[0], ip[1], ip[2], ip[3],
		byte(port >> 8), byte(port & 0xff),
	}
	_, err := w.Write(resp)
	return err
}

func pipeBidirectional(a, b net.Conn) {
	done := make(chan struct{}, 2)
	copyHalf := func(dst, src net.Conn) {
		_, _ = io.Copy(dst, src)
		if cw, ok := dst.(interface{ CloseWrite() error }); ok {
			_ = cw.CloseWrite()
		} else {
			_ = dst.Close()
		}
		done <- struct{}{}
	}
	go copyHalf(a, b)
	go copyHalf(b, a)
	<-done
	_ = a.Close()
	_ = b.Close()
	<-done
}
