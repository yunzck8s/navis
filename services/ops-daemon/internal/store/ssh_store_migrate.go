package store

import (
	"context"
	"database/sql"
	"errors"
	"time"
)

// SSHGroup persists a nested color folder for organizing SSH hosts.
type SSHGroup struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	ParentID  string    `json:"parentId,omitempty"`
	Color     string    `json:"color,omitempty"`
	SortOrder int       `json:"sortOrder"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// SSHGroupReorder specifies an atomic parent/order update for an SSHGroup.
type SSHGroupReorder struct {
	ID        string
	ParentID  string
	SortOrder int
}

// SSHKnownHost persists a trusted remote host key fingerprint.
type SSHKnownHost struct {
	HostPort          string    `json:"hostPort"`
	KeyType           string    `json:"keyType"`
	SHA256Fingerprint string    `json:"sha256Fingerprint"`
	MD5Fingerprint    string    `json:"md5Fingerprint"`
	PublicKeyBase64   string    `json:"publicKeyBase64"`
	FirstTrustedAt    time.Time `json:"firstTrustedAt"`
	LastTrustedAt     time.Time `json:"lastTrustedAt"`
}

func (s *Store) migrateSSH() error {
	const sshSchema = `
CREATE TABLE IF NOT EXISTS ssh_groups (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	parent_id TEXT REFERENCES ssh_groups(id) ON DELETE SET NULL,
	color TEXT NOT NULL DEFAULT '',
	sort_order INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ssh_groups_parent ON ssh_groups(parent_id, sort_order);

CREATE TABLE IF NOT EXISTS ssh_identities (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	kind TEXT NOT NULL DEFAULT 'private_key',
	username TEXT NOT NULL DEFAULT '',
	public_key_fingerprint TEXT NOT NULL DEFAULT '',
	secret_ciphertext TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ssh_hosts (
	id TEXT PRIMARY KEY,
	group_id TEXT REFERENCES ssh_groups(id) ON DELETE SET NULL,
	source TEXT NOT NULL DEFAULT 'manual',
	source_path TEXT NOT NULL DEFAULT '',
	title TEXT NOT NULL,
	host TEXT NOT NULL,
	port INTEGER NOT NULL DEFAULT 22,
	username TEXT NOT NULL DEFAULT '',
	auth_type TEXT NOT NULL DEFAULT 'private_key',
	identity_id TEXT REFERENCES ssh_identities(id) ON DELETE SET NULL,
	external_cred_json TEXT NOT NULL DEFAULT '{}',
	secret_ciphertext TEXT NOT NULL DEFAULT '',
	proxy_jump_chain_json TEXT NOT NULL DEFAULT '[]',
	proxy_url TEXT NOT NULL DEFAULT '',
	disable_proxy INTEGER NOT NULL DEFAULT 0,
	forward_agent INTEGER NOT NULL DEFAULT 0,
	verify_host_key INTEGER NOT NULL DEFAULT 1,
	env_tag TEXT NOT NULL DEFAULT '',
	color_accent TEXT NOT NULL DEFAULT '',
	favorite INTEGER NOT NULL DEFAULT 0,
	last_connected_at TEXT,
	connect_count INTEGER NOT NULL DEFAULT 0,
	options_json TEXT NOT NULL DEFAULT '{}',
	note TEXT NOT NULL DEFAULT '',
	deleted_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ssh_hosts_group ON ssh_hosts(group_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_ssh_hosts_source ON ssh_hosts(source, deleted_at);

CREATE TABLE IF NOT EXISTS ssh_known_hosts (
	host_port TEXT PRIMARY KEY,
	key_type TEXT NOT NULL,
	sha256_fingerprint TEXT NOT NULL,
	md5_fingerprint TEXT NOT NULL,
	public_key_base64 TEXT NOT NULL,
	first_trusted_at TEXT NOT NULL,
	last_trusted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ssh_tunnels (
	id TEXT PRIMARY KEY,
	host_id TEXT NOT NULL REFERENCES ssh_hosts(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	direction TEXT NOT NULL DEFAULT 'local',
	local_addr TEXT NOT NULL DEFAULT '127.0.0.1',
	local_port INTEGER NOT NULL DEFAULT 0,
	remote_addr TEXT NOT NULL DEFAULT '',
	remote_port INTEGER NOT NULL DEFAULT 0,
	auto_start INTEGER NOT NULL DEFAULT 0,
	auto_reconnect INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ssh_tunnels_host ON ssh_tunnels(host_id);

CREATE TABLE IF NOT EXISTS ssh_quick_commands (
	id TEXT PRIMARY KEY,
	group_id TEXT REFERENCES ssh_groups(id) ON DELETE SET NULL,
	name TEXT NOT NULL,
	content TEXT NOT NULL,
	exec_mode TEXT NOT NULL DEFAULT 'fill',
	note TEXT NOT NULL DEFAULT '',
	param_history_json TEXT NOT NULL DEFAULT '{}',
	sort_order INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ssh_quick_commands_group ON ssh_quick_commands(group_id, sort_order);

CREATE TABLE IF NOT EXISTS ssh_bookmarks (
	id TEXT PRIMARY KEY,
	host_id TEXT REFERENCES ssh_hosts(id) ON DELETE CASCADE,
	label TEXT NOT NULL,
	remote_path TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ssh_bookmarks_host ON ssh_bookmarks(host_id);

CREATE TABLE IF NOT EXISTS ssh_transfer_jobs (
	id TEXT PRIMARY KEY,
	host_id TEXT NOT NULL REFERENCES ssh_hosts(id) ON DELETE CASCADE,
	target_host_id TEXT REFERENCES ssh_hosts(id) ON DELETE SET NULL,
	direction TEXT NOT NULL,
	mode TEXT NOT NULL DEFAULT 'file',
	local_path TEXT NOT NULL DEFAULT '',
	remote_path TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'queued',
	bytes_done INTEGER NOT NULL DEFAULT 0,
	bytes_total INTEGER NOT NULL DEFAULT 0,
	conflict_policy TEXT NOT NULL DEFAULT 'ask',
	error_text TEXT NOT NULL DEFAULT '',
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ssh_transfer_jobs_host ON ssh_transfer_jobs(host_id, updated_at);

CREATE TABLE IF NOT EXISTS ssh_command_history (
	id TEXT PRIMARY KEY,
	host_id TEXT NOT NULL REFERENCES ssh_hosts(id) ON DELETE CASCADE,
	session_id TEXT NOT NULL DEFAULT '',
	command_text TEXT NOT NULL,
	cwd TEXT NOT NULL DEFAULT '',
	exit_code INTEGER,
	duration_ms INTEGER NOT NULL DEFAULT 0,
	executed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ssh_command_history_host ON ssh_command_history(host_id, executed_at);
`
	_, err := s.db.Exec(sshSchema)
	return err
}

// --- SSH Groups ---

func (s *Store) ListSSHGroups(ctx context.Context) ([]SSHGroup, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, parent_id, name, color, sort_order, created_at, updated_at
FROM ssh_groups ORDER BY sort_order ASC, name ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHGroup, 0)
	for rows.Next() {
		g, err := scanSSHGroup(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

func (s *Store) GetSSHGroup(ctx context.Context, id string) (SSHGroup, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT id, parent_id, name, color, sort_order, created_at, updated_at
FROM ssh_groups WHERE id = ?`, id)
	return scanSSHGroup(row)
}

func (s *Store) UpsertSSHGroup(ctx context.Context, g SSHGroup) error {
	now := time.Now().UTC()
	if g.CreatedAt.IsZero() {
		g.CreatedAt = now
	}
	g.UpdatedAt = now
	if existing, err := s.GetSSHGroup(ctx, g.ID); err == nil {
		g.CreatedAt = existing.CreatedAt
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_groups (id, parent_id, name, color, sort_order, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	parent_id=excluded.parent_id,
	name=excluded.name,
	color=excluded.color,
	sort_order=excluded.sort_order,
	updated_at=excluded.updated_at`,
		g.ID, nullableString(g.ParentID), g.Name, g.Color, g.SortOrder,
		formatTime(g.CreatedAt), formatTime(g.UpdatedAt),
	)
	return err
}

func (s *Store) DeleteSSHGroup(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM ssh_groups WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *Store) ReorderSSHGroups(ctx context.Context, items []SSHGroupReorder) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	now := formatTime(time.Now().UTC())
	stmt, err := tx.PrepareContext(ctx, `
UPDATE ssh_groups SET parent_id = ?, sort_order = ?, updated_at = ? WHERE id = ?`)
	if err != nil {
		return err
	}
	defer stmt.Close()

	for _, item := range items {
		parent := item.ParentID
		if parent == item.ID {
			parent = ""
		}
		if _, err := stmt.ExecContext(ctx, nullableString(parent), item.SortOrder, now, item.ID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func scanSSHGroup(sc scanner) (SSHGroup, error) {
	var g SSHGroup
	var parent sql.NullString
	var created, updated string
	err := sc.Scan(&g.ID, &parent, &g.Name, &g.Color, &g.SortOrder, &created, &updated)
	if errors.Is(err, sql.ErrNoRows) {
		return SSHGroup{}, ErrNotFound
	}
	if err != nil {
		return SSHGroup{}, err
	}
	if parent.Valid {
		g.ParentID = parent.String
	}
	g.CreatedAt = parseTime(created)
	g.UpdatedAt = parseTime(updated)
	return g, nil
}

// --- SSH Known Hosts ---

func (s *Store) ListSSHKnownHosts(ctx context.Context) ([]SSHKnownHost, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT host_port, key_type, sha256_fingerprint, md5_fingerprint, public_key_base64, first_trusted_at, last_trusted_at
FROM ssh_known_hosts ORDER BY host_port ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHKnownHost, 0)
	for rows.Next() {
		kh, err := scanSSHKnownHost(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, kh)
	}
	return out, rows.Err()
}

func (s *Store) GetSSHKnownHost(ctx context.Context, hostPort string) (SSHKnownHost, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT host_port, key_type, sha256_fingerprint, md5_fingerprint, public_key_base64, first_trusted_at, last_trusted_at
FROM ssh_known_hosts WHERE host_port = ?`, hostPort)
	return scanSSHKnownHost(row)
}

func (s *Store) UpsertSSHKnownHost(ctx context.Context, kh SSHKnownHost) error {
	now := time.Now().UTC()
	if kh.FirstTrustedAt.IsZero() {
		kh.FirstTrustedAt = now
	}
	if kh.LastTrustedAt.IsZero() {
		kh.LastTrustedAt = now
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_known_hosts (
	host_port, key_type, sha256_fingerprint, md5_fingerprint, public_key_base64, first_trusted_at, last_trusted_at
) VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(host_port) DO UPDATE SET
	key_type=excluded.key_type,
	sha256_fingerprint=excluded.sha256_fingerprint,
	md5_fingerprint=excluded.md5_fingerprint,
	public_key_base64=excluded.public_key_base64,
	last_trusted_at=excluded.last_trusted_at`,
		kh.HostPort, kh.KeyType, kh.SHA256Fingerprint, kh.MD5Fingerprint, kh.PublicKeyBase64,
		formatTime(kh.FirstTrustedAt), formatTime(kh.LastTrustedAt),
	)
	return err
}

func (s *Store) TouchSSHKnownHost(ctx context.Context, hostPort string, seenAt time.Time) error {
	_, err := s.db.ExecContext(ctx, `
UPDATE ssh_known_hosts SET last_trusted_at = ? WHERE host_port = ?`,
		formatTime(seenAt.UTC()), hostPort,
	)
	return err
}

func (s *Store) DeleteSSHKnownHost(ctx context.Context, hostPort string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM ssh_known_hosts WHERE host_port = ?", hostPort)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func scanSSHKnownHost(sc scanner) (SSHKnownHost, error) {
	var kh SSHKnownHost
	var firstStr, lastStr string
	err := sc.Scan(
		&kh.HostPort, &kh.KeyType, &kh.SHA256Fingerprint,
		&kh.MD5Fingerprint, &kh.PublicKeyBase64, &firstStr, &lastStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return SSHKnownHost{}, ErrNotFound
	}
	if err != nil {
		return SSHKnownHost{}, err
	}
	kh.FirstTrustedAt = parseTime(firstStr)
	kh.LastTrustedAt = parseTime(lastStr)
	return kh, nil
}
