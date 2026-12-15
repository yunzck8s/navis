// Package sftp provides pure-Go SFTP client construction on top of established
// SSH connections (extended in M2 with pooling, resumable atomic transfers,
// sudo sftp-server elevation, tar streaming, and cross-host transfers).
package sftp

import (
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

// OpenClient opens a pure-Go SFTP subsystem channel over an established ssh.Client.
func OpenClient(client *ssh.Client, opts ...sftp.ClientOption) (*sftp.Client, error) {
	if client == nil {
		return nil, types.NewError(types.ErrCodeUnreachable, "SSH client is nil")
	}
	sc, err := sftp.NewClient(client, opts...)
	if err != nil {
		return nil, types.WrapError(types.ErrCodeSftpUnavailable, "open SFTP subsystem", err)
	}
	return sc, nil
}
