package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"time"
)

// SSHTunnel persists a Local (-L), Remote (-R), or Dynamic SOCKS5 (-D) tunnel rule.
type SSHTunnel struct {
	ID            string    `json:"id"`
	HostID        string    `json:"hostId"`
	Name          string    `json:"name"`
	Direction     string    `json:"direction"` // local | remote | dynamic
	LocalAddr     string    `json:"localAddr"`
	LocalPort     int       `json:"localPort"`
	RemoteAddr    string    `json:"remoteAddr,omitempty"`
	RemotePort    int       `json:"remotePort,omitempty"`
	AutoStart     bool      `json:"autoStart"`
	AutoReconnect bool      `json:"autoReconnect"`
	CreatedAt     time.Time `json:"createdAt"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

// SSHQuickCommand persists a parameterized snippet in the command library.
type SSHQuickCommand struct {
	ID               string          `json:"id"`
	GroupID          string          `json:"groupId,omitempty"`
	Name             string          `json:"name"`
	Content          string          `json:"content"`
	ExecMode         string          `json:"execMode"` // fill | paste | exec
	Note             string          `json:"note,omitempty"`
	ParamHistoryJSON json.RawMessage `json:"paramHistory,omitempty"`
	SortOrder        int             `json:"sortOrder"`
	CreatedAt        time.Time       `json:"createdAt"`
	UpdatedAt        time.Time       `json:"updatedAt"`
}

// SSHBookmark persists an SFTP directory bookmark (host-scoped or global when HostID is empty).
type SSHBookmark struct {
	ID         string    `json:"id"`
	HostID     string    `json:"hostId,omitempty"`
	Label      string    `json:"label"`
	RemotePath string    `json:"remotePath"`
	CreatedAt  time.Time `json:"createdAt"`
}

// SSHTransferJob persists SFTP upload/download/archive/cross-transfer job metadata.
type SSHTransferJob struct {
	ID             string    `json:"id"`
	HostID         string    `json:"hostId"`
	TargetHostID   string    `json:"targetHostId,omitempty"`
	Direction      string    `json:"direction"` // upload | download | cross
	Mode           string    `json:"mode"`      // file | archive | cross
	LocalPath      string    `json:"localPath,omitempty"`
	RemotePath     string    `json:"remotePath"`
	Status         string    `json:"status"`
	BytesDone      int64     `json:"bytesDone"`
	BytesTotal     int64     `json:"bytesTotal"`
	ConflictPolicy string    `json:"conflictPolicy"`
	ErrorText      string    `json:"errorText,omitempty"`
	UpdatedAt      time.Time `json:"updatedAt"`
}

// SSHCommandHistoryEntry persists an executed remote command record.
type SSHCommandHistoryEntry struct {
	ID          string    `json:"id"`
	HostID      string    `json:"hostId"`
	SessionID   string    `json:"sessionId,omitempty"`
	CommandText string    `json:"commandText"`
	CWD         string    `json:"cwd,omitempty"`
	ExitCode    *int      `json:"exitCode,omitempty"`
	DurationMs  int64     `json:"durationMs"`
	ExecutedAt  time.Time `json:"executedAt"`
}

// --- SSH Tunnels ---

func (s *Store) ListSSHTunnels(ctx context.Context, hostID string) ([]SSHTunnel, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if hostID != "" {
		rows, err = s.db.QueryContext(ctx, `
SELECT id, host_id, name, direction, local_addr, local_port, remote_addr, remote_port,
       auto_start, auto_reconnect, created_at, updated_at
FROM ssh_tunnels WHERE host_id = ? ORDER BY name ASC, id ASC`, hostID)
	} else {
		rows, err = s.db.QueryContext(ctx, `
SELECT id, host_id, name, direction, local_addr, local_port, remote_addr, remote_port,
       auto_start, auto_reconnect, created_at, updated_at
FROM ssh_tunnels ORDER BY name ASC, id ASC`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHTunnel, 0)
	for rows.Next() {
		var t SSHTunnel
		var autoStart, autoRecon int
		var created, updated string
		if err := rows.Scan(
			&t.ID, &t.HostID, &t.Name, &t.Direction, &t.LocalAddr, &t.LocalPort,
			&t.RemoteAddr, &t.RemotePort, &autoStart, &autoRecon, &created, &updated,
		); err != nil {
			return nil, err
		}
		t.AutoStart = autoStart != 0
		t.AutoReconnect = autoRecon != 0
		t.CreatedAt = parseTime(created)
		t.UpdatedAt = parseTime(updated)
		out = append(out, t)
	}
	return out, rows.Err()
}

func (s *Store) UpsertSSHTunnel(ctx context.Context, t SSHTunnel) error {
	now := time.Now().UTC()
	if t.CreatedAt.IsZero() {
		t.CreatedAt = now
	}
	t.UpdatedAt = now
	if t.Direction == "" {
		t.Direction = "local"
	}
	if t.LocalAddr == "" {
		t.LocalAddr = "127.0.0.1"
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_tunnels (
	id, host_id, name, direction, local_addr, local_port, remote_addr, remote_port,
	auto_start, auto_reconnect, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	host_id=excluded.host_id,
	name=excluded.name,
	direction=excluded.direction,
	local_addr=excluded.local_addr,
	local_port=excluded.local_port,
	remote_addr=excluded.remote_addr,
	remote_port=excluded.remote_port,
	auto_start=excluded.auto_start,
	auto_reconnect=excluded.auto_reconnect,
	updated_at=excluded.updated_at`,
		t.ID, t.HostID, t.Name, t.Direction, t.LocalAddr, t.LocalPort,
		t.RemoteAddr, t.RemotePort, boolToInt(t.AutoStart), boolToInt(t.AutoReconnect),
		formatTime(t.CreatedAt), formatTime(t.UpdatedAt),
	)
	return err
}

func (s *Store) GetSSHTunnel(ctx context.Context, id string) (SSHTunnel, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT id, host_id, name, direction, local_addr, local_port, remote_addr, remote_port,
       auto_start, auto_reconnect, created_at, updated_at
FROM ssh_tunnels WHERE id = ?`, id)
	var t SSHTunnel
	var autoStart, autoRecon int
	var created, updated string
	if err := row.Scan(
		&t.ID, &t.HostID, &t.Name, &t.Direction, &t.LocalAddr, &t.LocalPort,
		&t.RemoteAddr, &t.RemotePort, &autoStart, &autoRecon, &created, &updated,
	); err != nil {
		if err == sql.ErrNoRows {
			return SSHTunnel{}, ErrNotFound
		}
		return SSHTunnel{}, err
	}
	t.AutoStart = autoStart != 0
	t.AutoReconnect = autoRecon != 0
	t.CreatedAt = parseTime(created)
	t.UpdatedAt = parseTime(updated)
	return t, nil
}

func (s *Store) DeleteSSHTunnel(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM ssh_tunnels WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// --- SSH Quick Commands ---

func (s *Store) ListSSHQuickCommands(ctx context.Context) ([]SSHQuickCommand, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, group_id, name, content, exec_mode, note, param_history_json, sort_order, created_at, updated_at
FROM ssh_quick_commands ORDER BY sort_order ASC, name ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHQuickCommand, 0)
	for rows.Next() {
		var c SSHQuickCommand
		var groupID sql.NullString
		var hist, created, updated string
		if err := rows.Scan(
			&c.ID, &groupID, &c.Name, &c.Content, &c.ExecMode,
			&c.Note, &hist, &c.SortOrder, &created, &updated,
		); err != nil {
			return nil, err
		}
		if groupID.Valid {
			c.GroupID = groupID.String
		}
		c.ParamHistoryJSON = json.RawMessage(hist)
		c.CreatedAt = parseTime(created)
		c.UpdatedAt = parseTime(updated)
		out = append(out, c)
	}
	return out, rows.Err()
}

func (s *Store) UpsertSSHQuickCommand(ctx context.Context, c SSHQuickCommand) error {
	now := time.Now().UTC()
	if c.CreatedAt.IsZero() {
		c.CreatedAt = now
	}
	c.UpdatedAt = now
	if c.ExecMode == "" {
		c.ExecMode = "fill"
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_quick_commands (
	id, group_id, name, content, exec_mode, note, param_history_json, sort_order, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	group_id=excluded.group_id,
	name=excluded.name,
	content=excluded.content,
	exec_mode=excluded.exec_mode,
	note=excluded.note,
	param_history_json=excluded.param_history_json,
	sort_order=excluded.sort_order,
	updated_at=excluded.updated_at`,
		c.ID, nullableString(c.GroupID), c.Name, c.Content, c.ExecMode, c.Note,
		jsonOrDefault(c.ParamHistoryJSON, "{}"), c.SortOrder,
		formatTime(c.CreatedAt), formatTime(c.UpdatedAt),
	)
	return err
}

func (s *Store) DeleteSSHQuickCommand(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM ssh_quick_commands WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// --- SSH Bookmarks ---

func (s *Store) ListSSHBookmarks(ctx context.Context, hostID string) ([]SSHBookmark, error) {
	var (
		rows *sql.Rows
		err  error
	)
	if hostID != "" {
		rows, err = s.db.QueryContext(ctx, `
SELECT id, host_id, label, remote_path, created_at
FROM ssh_bookmarks WHERE host_id = ? OR host_id IS NULL ORDER BY label ASC, id ASC`, hostID)
	} else {
		rows, err = s.db.QueryContext(ctx, `
SELECT id, host_id, label, remote_path, created_at
FROM ssh_bookmarks ORDER BY label ASC, id ASC`)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHBookmark, 0)
	for rows.Next() {
		var b SSHBookmark
		var hid sql.NullString
		var created string
		if err := rows.Scan(&b.ID, &hid, &b.Label, &b.RemotePath, &created); err != nil {
			return nil, err
		}
		if hid.Valid {
			b.HostID = hid.String
		}
		b.CreatedAt = parseTime(created)
		out = append(out, b)
	}
	return out, rows.Err()
}

func (s *Store) UpsertSSHBookmark(ctx context.Context, b SSHBookmark) error {
	if b.CreatedAt.IsZero() {
		b.CreatedAt = time.Now().UTC()
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_bookmarks (id, host_id, label, remote_path, created_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	host_id=excluded.host_id,
	label=excluded.label,
	remote_path=excluded.remote_path`,
		b.ID, nullableString(b.HostID), b.Label, b.RemotePath, formatTime(b.CreatedAt),
	)
	return err
}

func (s *Store) DeleteSSHBookmark(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM ssh_bookmarks WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// --- SSH Transfer Jobs ---

func (s *Store) ListSSHTransferJobs(ctx context.Context, hostID string, limit int) ([]SSHTransferJob, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	var (
		rows *sql.Rows
		err  error
	)
	if hostID != "" {
		rows, err = s.db.QueryContext(ctx, `
SELECT id, host_id, target_host_id, direction, mode, local_path, remote_path,
       status, bytes_done, bytes_total, conflict_policy, error_text, updated_at
FROM ssh_transfer_jobs WHERE host_id = ? ORDER BY updated_at DESC LIMIT ?`, hostID, limit)
	} else {
		rows, err = s.db.QueryContext(ctx, `
SELECT id, host_id, target_host_id, direction, mode, local_path, remote_path,
       status, bytes_done, bytes_total, conflict_policy, error_text, updated_at
FROM ssh_transfer_jobs ORDER BY updated_at DESC LIMIT ?`, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHTransferJob, 0)
	for rows.Next() {
		var j SSHTransferJob
		var targetID sql.NullString
		var updated string
		if err := rows.Scan(
			&j.ID, &j.HostID, &targetID, &j.Direction, &j.Mode, &j.LocalPath, &j.RemotePath,
			&j.Status, &j.BytesDone, &j.BytesTotal, &j.ConflictPolicy, &j.ErrorText, &updated,
		); err != nil {
			return nil, err
		}
		if targetID.Valid {
			j.TargetHostID = targetID.String
		}
		j.UpdatedAt = parseTime(updated)
		out = append(out, j)
	}
	return out, rows.Err()
}

func (s *Store) UpsertSSHTransferJob(ctx context.Context, j SSHTransferJob) error {
	j.UpdatedAt = time.Now().UTC()
	if j.Mode == "" {
		j.Mode = "file"
	}
	if j.Status == "" {
		j.Status = "queued"
	}
	if j.ConflictPolicy == "" {
		j.ConflictPolicy = "ask"
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_transfer_jobs (
	id, host_id, target_host_id, direction, mode, local_path, remote_path,
	status, bytes_done, bytes_total, conflict_policy, error_text, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	status=excluded.status,
	bytes_done=excluded.bytes_done,
	bytes_total=excluded.bytes_total,
	conflict_policy=excluded.conflict_policy,
	error_text=excluded.error_text,
	updated_at=excluded.updated_at`,
		j.ID, j.HostID, nullableString(j.TargetHostID), j.Direction, j.Mode,
		j.LocalPath, j.RemotePath, j.Status, j.BytesDone, j.BytesTotal,
		j.ConflictPolicy, j.ErrorText, formatTime(j.UpdatedAt),
	)
	return err
}

func (s *Store) GetSSHTransferJob(ctx context.Context, id string) (SSHTransferJob, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT id, host_id, target_host_id, direction, mode, local_path, remote_path,
       status, bytes_done, bytes_total, conflict_policy, error_text, updated_at
FROM ssh_transfer_jobs WHERE id = ?`, id)
	var j SSHTransferJob
	var targetID sql.NullString
	var updated string
	if err := row.Scan(
		&j.ID, &j.HostID, &targetID, &j.Direction, &j.Mode, &j.LocalPath, &j.RemotePath,
		&j.Status, &j.BytesDone, &j.BytesTotal, &j.ConflictPolicy, &j.ErrorText, &updated,
	); err != nil {
		if err == sql.ErrNoRows {
			return SSHTransferJob{}, ErrNotFound
		}
		return SSHTransferJob{}, err
	}
	if targetID.Valid {
		j.TargetHostID = targetID.String
	}
	j.UpdatedAt = parseTime(updated)
	return j, nil
}

func (s *Store) DeleteSSHTransferJob(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM ssh_transfer_jobs WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

// ResetRunningTransferJobsToPaused marks any in-flight jobs left from a prior daemon
// run as paused so the user can cleanly resume them after restart.
func (s *Store) ResetRunningTransferJobsToPaused(ctx context.Context) error {
	now := formatTime(time.Now().UTC())
	_, err := s.db.ExecContext(ctx, `
UPDATE ssh_transfer_jobs
SET status = 'paused', updated_at = ?
WHERE status IN ('queued', 'running', 'conflict')`, now)
	return err
}

// --- SSH Command History ---

func (s *Store) AppendSSHCommandHistory(ctx context.Context, e SSHCommandHistoryEntry) error {
	if e.ExecutedAt.IsZero() {
		e.ExecutedAt = time.Now().UTC()
	}
	var exitCode any
	if e.ExitCode != nil {
		exitCode = *e.ExitCode
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO ssh_command_history (
	id, host_id, session_id, command_text, cwd, exit_code, duration_ms, executed_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		e.ID, e.HostID, e.SessionID, e.CommandText, e.CWD, exitCode, e.DurationMs, formatTime(e.ExecutedAt),
	)
	return err
}

func (s *Store) ListSSHCommandHistory(ctx context.Context, hostID string, limit int) ([]SSHCommandHistoryEntry, error) {
	return s.SearchSSHCommandHistory(ctx, hostID, "", limit)
}

func (s *Store) SearchSSHCommandHistory(ctx context.Context, hostID, query string, limit int) ([]SSHCommandHistoryEntry, error) {
	if limit <= 0 || limit > 1000 {
		limit = 200
	}
	var (
		clauses []string
		args    []any
	)
	if hostID != "" {
		clauses = append(clauses, "host_id = ?")
		args = append(args, hostID)
	}
	if query != "" {
		clauses = append(clauses, "(command_text LIKE ? OR cwd LIKE ?)")
		pat := "%" + query + "%"
		args = append(args, pat, pat)
	}
	sqlStr := `SELECT id, host_id, session_id, command_text, cwd, exit_code, duration_ms, executed_at FROM ssh_command_history`
	if len(clauses) > 0 {
		sqlStr += " WHERE " + joinClauses(clauses)
	}
	sqlStr += " ORDER BY executed_at DESC LIMIT ?"
	args = append(args, limit)

	rows, err := s.db.QueryContext(ctx, sqlStr, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]SSHCommandHistoryEntry, 0)
	for rows.Next() {
		var e SSHCommandHistoryEntry
		var exitCode sql.NullInt64
		var executed string
		if err := rows.Scan(
			&e.ID, &e.HostID, &e.SessionID, &e.CommandText, &e.CWD, &exitCode, &e.DurationMs, &executed,
		); err != nil {
			return nil, err
		}
		if exitCode.Valid {
			v := int(exitCode.Int64)
			e.ExitCode = &v
		}
		e.ExecutedAt = parseTime(executed)
		out = append(out, e)
	}
	return out, rows.Err()
}

func joinClauses(parts []string) string {
	out := parts[0]
	for i := 1; i < len(parts); i++ {
		out += " AND " + parts[i]
	}
	return out
}
