package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"
)

// SSHIdentity persists a reusable SSH credential profile.
// SecretCiphertext MUST NEVER be serialized to JSON responses or logs.
type SSHIdentity struct {
	ID                   string    `json:"id"`
	Name                 string    `json:"name"`
	Kind                 string    `json:"kind"` // password | private_key | interactive
	Username             string    `json:"username,omitempty"`
	PublicKeyFingerprint string    `json:"publicKeyFingerprint,omitempty"`
	SecretCiphertext     string    `json:"-"`
	HasSecret            bool      `json:"hasSecret"`
	CreatedAt            time.Time `json:"createdAt"`
	UpdatedAt            time.Time `json:"updatedAt"`
}

// SSHHost persists an SSH host record (manual or discovered from ~/.ssh/config).
// SecretCiphertext holds ONLY an enc-v1 AES-256-GCM ciphertext and MUST NEVER be serialized.
type SSHHost struct {
	ID                 string          `json:"id"`
	GroupID            string          `json:"groupId,omitempty"`
	Source             string          `json:"source"` // manual | ssh_config
	SourcePath         string          `json:"sourcePath,omitempty"`
	Title              string          `json:"title"`
	Host               string          `json:"host"`
	Port               int             `json:"port"`
	Username           string          `json:"username"`
	AuthType           string          `json:"authType"` // private_key | password | agent | interactive | identity | external_vault
	IdentityID         string          `json:"identityId,omitempty"`
	ExternalCredJSON   json.RawMessage `json:"externalCred,omitempty"`
	SecretCiphertext   string          `json:"-"`
	HasSecret          bool            `json:"hasSecret"`
	ProxyJumpChainJSON json.RawMessage `json:"proxyJumpChain,omitempty"`
	ProxyURL           string          `json:"proxyUrl,omitempty"`
	DisableProxy       bool            `json:"disableProxy"`
	ForwardAgent       bool            `json:"forwardAgent"`
	VerifyHostKey      bool            `json:"verifyHostKey"`
	EnvTag             string          `json:"envTag,omitempty"`
	ColorAccent        string          `json:"colorAccent,omitempty"`
	Favorite           bool            `json:"favorite"`
	LastConnectedAt    *time.Time      `json:"lastConnectedAt,omitempty"`
	ConnectCount       int             `json:"connectCount"`
	OptionsJSON        json.RawMessage `json:"options,omitempty"`
	Note               string          `json:"note,omitempty"`
	DeletedAt          *time.Time      `json:"deletedAt,omitempty"`
	CreatedAt          time.Time       `json:"createdAt"`
	UpdatedAt          time.Time       `json:"updatedAt"`
}

func nullableString(v string) sql.NullString {
	v = strings.TrimSpace(v)
	if v == "" {
		return sql.NullString{}
	}
	return sql.NullString{String: v, Valid: true}
}

func jsonOrDefault(raw json.RawMessage, fallback string) string {
	if len(raw) == 0 {
		return fallback
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return fallback
	}
	return trimmed
}

// --- SSH Identities ---

func (s *Store) ListSSHIdentities(ctx context.Context) ([]SSHIdentity, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, name, kind, username, public_key_fingerprint, secret_ciphertext, created_at, updated_at
FROM ssh_identities ORDER BY name ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHIdentity, 0)
	for rows.Next() {
		id, err := scanSSHIdentity(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

func (s *Store) GetSSHIdentity(ctx context.Context, id string) (SSHIdentity, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT id, name, kind, username, public_key_fingerprint, secret_ciphertext, created_at, updated_at
FROM ssh_identities WHERE id = ?`, id)
	return scanSSHIdentity(row)
}

// UpsertSSHIdentity inserts or updates an SSHIdentity. If preserveSecret is true and
// ident.SecretCiphertext is empty, any existing ciphertext in SQLite is preserved.
func (s *Store) UpsertSSHIdentity(ctx context.Context, ident SSHIdentity, preserveSecret bool) error {
	now := time.Now().UTC()
	if ident.CreatedAt.IsZero() {
		ident.CreatedAt = now
	}
	ident.UpdatedAt = now
	if ident.Kind == "" {
		ident.Kind = "private_key"
	}
	if existing, err := s.GetSSHIdentity(ctx, ident.ID); err == nil {
		ident.CreatedAt = existing.CreatedAt
		if preserveSecret && ident.SecretCiphertext == "" {
			ident.SecretCiphertext = existing.SecretCiphertext
		}
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_identities (
	id, name, kind, username, public_key_fingerprint, secret_ciphertext, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	name=excluded.name,
	kind=excluded.kind,
	username=excluded.username,
	public_key_fingerprint=excluded.public_key_fingerprint,
	secret_ciphertext=excluded.secret_ciphertext,
	updated_at=excluded.updated_at`,
		ident.ID, ident.Name, ident.Kind, ident.Username, ident.PublicKeyFingerprint,
		ident.SecretCiphertext, formatTime(ident.CreatedAt), formatTime(ident.UpdatedAt),
	)
	return err
}

func (s *Store) DeleteSSHIdentity(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM ssh_identities WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func scanSSHIdentity(sc scanner) (SSHIdentity, error) {
	var ident SSHIdentity
	var created, updated string
	err := sc.Scan(
		&ident.ID, &ident.Name, &ident.Kind, &ident.Username,
		&ident.PublicKeyFingerprint, &ident.SecretCiphertext, &created, &updated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return SSHIdentity{}, ErrNotFound
	}
	if err != nil {
		return SSHIdentity{}, err
	}
	ident.HasSecret = ident.SecretCiphertext != ""
	ident.CreatedAt = parseTime(created)
	ident.UpdatedAt = parseTime(updated)
	return ident, nil
}

// --- SSH Hosts ---

const sshHostSelectCols = `
id, group_id, source, source_path, title, host, port, username, auth_type,
identity_id, external_cred_json, secret_ciphertext, proxy_jump_chain_json,
proxy_url, disable_proxy, forward_agent, verify_host_key, env_tag,
color_accent, favorite, last_connected_at, connect_count, options_json,
note, deleted_at, created_at, updated_at`

func (s *Store) ListSSHHosts(ctx context.Context) ([]SSHHost, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT `+sshHostSelectCols+`
FROM ssh_hosts WHERE deleted_at IS NULL
ORDER BY favorite DESC, title ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHHost, 0)
	for rows.Next() {
		h, err := scanSSHHost(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func (s *Store) ListSSHHostsBySource(ctx context.Context, source string) ([]SSHHost, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT `+sshHostSelectCols+`
FROM ssh_hosts WHERE source = ? AND deleted_at IS NULL
ORDER BY title ASC, id ASC`, source)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHHost, 0)
	for rows.Next() {
		h, err := scanSSHHost(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func (s *Store) GetSSHHost(ctx context.Context, id string) (SSHHost, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT `+sshHostSelectCols+`
FROM ssh_hosts WHERE id = ? AND deleted_at IS NULL`, id)
	return scanSSHHost(row)
}

// UpsertSSHHost inserts or updates an SSH host record. When preserveSecret is true
// and h.SecretCiphertext is empty, any existing encrypted secret is kept intact.
func (s *Store) UpsertSSHHost(ctx context.Context, h SSHHost, preserveSecret bool) error {
	now := time.Now().UTC()
	if h.CreatedAt.IsZero() {
		h.CreatedAt = now
	}
	h.UpdatedAt = now
	if h.Source == "" {
		h.Source = "manual"
	}
	if h.Port <= 0 {
		h.Port = 22
	}
	if h.AuthType == "" {
		h.AuthType = "private_key"
	}
	if existing, err := s.getSSHHostAny(ctx, h.ID); err == nil {
		h.CreatedAt = existing.CreatedAt
		if preserveSecret && h.SecretCiphertext == "" {
			h.SecretCiphertext = existing.SecretCiphertext
		}
		if h.LastConnectedAt == nil {
			h.LastConnectedAt = existing.LastConnectedAt
		}
		if h.ConnectCount == 0 {
			h.ConnectCount = existing.ConnectCount
		}
	}

	var lastConn any
	if h.LastConnectedAt != nil {
		lastConn = formatTime(*h.LastConnectedAt)
	}

	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_hosts (
	id, group_id, source, source_path, title, host, port, username, auth_type,
	identity_id, external_cred_json, secret_ciphertext, proxy_jump_chain_json,
	proxy_url, disable_proxy, forward_agent, verify_host_key, env_tag,
	color_accent, favorite, last_connected_at, connect_count, options_json,
	note, deleted_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	group_id=excluded.group_id,
	source=excluded.source,
	source_path=excluded.source_path,
	title=excluded.title,
	host=excluded.host,
	port=excluded.port,
	username=excluded.username,
	auth_type=excluded.auth_type,
	identity_id=excluded.identity_id,
	external_cred_json=excluded.external_cred_json,
	secret_ciphertext=excluded.secret_ciphertext,
	proxy_jump_chain_json=excluded.proxy_jump_chain_json,
	proxy_url=excluded.proxy_url,
	disable_proxy=excluded.disable_proxy,
	forward_agent=excluded.forward_agent,
	verify_host_key=excluded.verify_host_key,
	env_tag=excluded.env_tag,
	color_accent=excluded.color_accent,
	favorite=excluded.favorite,
	last_connected_at=excluded.last_connected_at,
	connect_count=excluded.connect_count,
	options_json=excluded.options_json,
	note=excluded.note,
	deleted_at=NULL,
	updated_at=excluded.updated_at`,
		h.ID, nullableString(h.GroupID), h.Source, h.SourcePath, h.Title, h.Host, h.Port,
		h.Username, h.AuthType, nullableString(h.IdentityID),
		jsonOrDefault(h.ExternalCredJSON, "{}"), h.SecretCiphertext,
		jsonOrDefault(h.ProxyJumpChainJSON, "[]"), h.ProxyURL,
		boolToInt(h.DisableProxy), boolToInt(h.ForwardAgent), boolToInt(h.VerifyHostKey),
		h.EnvTag, h.ColorAccent, boolToInt(h.Favorite), lastConn, h.ConnectCount,
		jsonOrDefault(h.OptionsJSON, "{}"), h.Note,
		formatTime(h.CreatedAt), formatTime(h.UpdatedAt),
	)
	return err
}

// UpsertDiscoveredSSHHost syncs an ~/.ssh/config entry without clobbering user-chosen
// local preferences (group_id, env_tag, color_accent, favorite, note, secret_ciphertext).
func (s *Store) UpsertDiscoveredSSHHost(ctx context.Context, h SSHHost) error {
	if existing, err := s.getSSHHostAny(ctx, h.ID); err == nil {
		h.GroupID = existing.GroupID
		h.EnvTag = existing.EnvTag
		h.ColorAccent = existing.ColorAccent
		h.Favorite = existing.Favorite
		h.Note = existing.Note
		h.SecretCiphertext = existing.SecretCiphertext
		h.IdentityID = existing.IdentityID
		h.ExternalCredJSON = existing.ExternalCredJSON
		h.LastConnectedAt = existing.LastConnectedAt
		h.ConnectCount = existing.ConnectCount
		h.CreatedAt = existing.CreatedAt
	}
	return s.UpsertSSHHost(ctx, h, true)
}

func (s *Store) getSSHHostAny(ctx context.Context, id string) (SSHHost, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT `+sshHostSelectCols+`
FROM ssh_hosts WHERE id = ?`, id)
	return scanSSHHost(row)
}

func (s *Store) SoftDeleteSSHHost(ctx context.Context, id string) error {
	now := formatTime(time.Now().UTC())
	res, err := s.db.ExecContext(ctx, `
UPDATE ssh_hosts SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
		now, now, id,
	)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) UpdateSSHHostStats(ctx context.Context, id string, connectedAt time.Time) error {
	now := formatTime(connectedAt.UTC())
	res, err := s.db.ExecContext(ctx, `
UPDATE ssh_hosts
SET last_connected_at = ?, connect_count = connect_count + 1, updated_at = ?
WHERE id = ? AND deleted_at IS NULL`,
		now, now, id,
	)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func scanSSHHost(sc scanner) (SSHHost, error) {
	var h SSHHost
	var groupID, identityID, lastConn, deleted sql.NullString
	var extCredStr, jumpStr, optsStr, created, updated string
	var disableProxy, forwardAgent, verifyHostKey, favorite int

	err := sc.Scan(
		&h.ID, &groupID, &h.Source, &h.SourcePath, &h.Title, &h.Host, &h.Port,
		&h.Username, &h.AuthType, &identityID, &extCredStr, &h.SecretCiphertext,
		&jumpStr, &h.ProxyURL, &disableProxy, &forwardAgent, &verifyHostKey,
		&h.EnvTag, &h.ColorAccent, &favorite, &lastConn, &h.ConnectCount,
		&optsStr, &h.Note, &deleted, &created, &updated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return SSHHost{}, ErrNotFound
	}
	if err != nil {
		return SSHHost{}, err
	}
	if groupID.Valid {
		h.GroupID = groupID.String
	}
	if identityID.Valid {
		h.IdentityID = identityID.String
	}
	h.ExternalCredJSON = json.RawMessage(extCredStr)
	h.ProxyJumpChainJSON = json.RawMessage(jumpStr)
	h.OptionsJSON = json.RawMessage(optsStr)
	h.HasSecret = h.SecretCiphertext != ""
	h.DisableProxy = disableProxy != 0
	h.ForwardAgent = forwardAgent != 0
	h.VerifyHostKey = verifyHostKey != 0
	h.Favorite = favorite != 0
	if lastConn.Valid && lastConn.String != "" {
		t := parseTime(lastConn.String)
		h.LastConnectedAt = &t
	}
	if deleted.Valid && deleted.String != "" {
		t := parseTime(deleted.String)
		h.DeletedAt = &t
	}
	h.CreatedAt = parseTime(created)
	h.UpdatedAt = parseTime(updated)
	return h, nil
}
