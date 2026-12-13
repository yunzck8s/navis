package daemon

import (
	"context"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

// CACertUpdater refreshes the OS trust store after CA certificates are written.
type CACertUpdater interface {
	Update(ctx context.Context, caDir string) error
}

type validatedCert struct {
	fingerprint string
	pemBytes    []byte
}

func (d *Daemon) handleInstallCACerts(ctx context.Context, raw json.RawMessage) (any, error) {
	var params vmproto.InstallCACertsParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode installCACerts params: %v", err))
	}
	if len(params.PEMCerts) == 0 {
		return vmproto.InstallCACertsResult{InstalledCount: 0}, nil
	}

	// Validate all PEM certificates atomically before writing anything to disk.
	seen := make(map[string]struct{}, len(params.PEMCerts))
	certs := make([]validatedCert, 0, len(params.PEMCerts))
	for idx, rawPEM := range params.PEMCerts {
		parsed, err := parseAndValidatePEMCerts(rawPEM)
		if err != nil {
			return nil, invalidParamsErr(fmt.Sprintf("installCACerts[%d]: %v", idx, err))
		}
		for _, c := range parsed {
			if _, dup := seen[c.fingerprint]; dup {
				continue
			}
			seen[c.fingerprint] = struct{}{}
			certs = append(certs, c)
		}
	}

	if err := os.MkdirAll(d.caDir, 0o755); err != nil {
		return nil, internalErr(fmt.Sprintf("create ca-dir %q: %v", d.caDir, err))
	}

	for _, c := range certs {
		filename := fmt.Sprintf("navis-ca-%s.crt", c.fingerprint[:16])
		target := filepath.Join(d.caDir, filename)
		if err := os.WriteFile(target, c.pemBytes, 0o644); err != nil {
			return nil, internalErr(fmt.Sprintf("write ca cert %q: %v", target, err))
		}
	}

	if err := d.caUpdater.Update(ctx, d.caDir); err != nil {
		return nil, internalErr(fmt.Sprintf("update ca certificates: %v", err))
	}

	return vmproto.InstallCACertsResult{InstalledCount: len(certs)}, nil
}

func parseAndValidatePEMCerts(rawPEM string) ([]validatedCert, error) {
	rest := []byte(strings.TrimSpace(rawPEM))
	if len(rest) == 0 {
		return nil, fmt.Errorf("empty PEM certificate")
	}

	var out []validatedCert
	for len(rest) > 0 {
		block, next := pem.Decode(rest)
		if block == nil {
			return nil, fmt.Errorf("invalid PEM encoding")
		}
		if block.Type != "CERTIFICATE" {
			return nil, fmt.Errorf("unexpected PEM block type %q (expected CERTIFICATE)", block.Type)
		}
		if _, err := x509.ParseCertificate(block.Bytes); err != nil {
			return nil, fmt.Errorf("invalid X.509 certificate: %w", err)
		}
		sum := sha256.Sum256(block.Bytes)
		encoded := pem.EncodeToMemory(&pem.Block{
			Type:  "CERTIFICATE",
			Bytes: block.Bytes,
		})
		out = append(out, validatedCert{
			fingerprint: hex.EncodeToString(sum[:]),
			pemBytes:    encoded,
		})
		rest = []byte(strings.TrimSpace(string(next)))
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no PEM certificate blocks found")
	}
	return out, nil
}
