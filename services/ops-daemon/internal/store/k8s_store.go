package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"
)

// K8sSource describes a kubeconfig discovery source (default ~/.kube, custom
// file/directory, or KUBECONFIG env). Contains no credential material.
type K8sSource struct {
	ID            string     `json:"id"`
	Kind          string     `json:"kind"` // default | file | directory | env
	Path          string     `json:"path"`
	Label         string     `json:"label,omitempty"`
	Enabled       bool       `json:"enabled"`
	ClusterCount  int        `json:"clusterCount"`
	LastScannedAt *time.Time `json:"lastScannedAt,omitempty"`
	LastError     string     `json:"lastError,omitempty"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
}

// K8sCluster persists non-sensitive discovery metadata and user preferences
// for a Kubernetes cluster context. Credentials remain solely in host memory
// or kubeconfig files on the host and are never stored here.
type K8sCluster struct {
	ID                   string            `json:"id"`
	SourceID             string            `json:"sourceId"`
	SourcePath           string            `json:"sourcePath"`
	ContextName          string            `json:"contextName"`
	Name                 string            `json:"name"`
	Alias                string            `json:"alias,omitempty"`
	ServerURL            string            `json:"serverUrl"`
	Pinned               bool              `json:"pinned"`
	KeepAlive            bool              `json:"keepAlive"`
	ColorAccent          string            `json:"colorAccent,omitempty"`
	DefaultNamespace     string            `json:"defaultNamespace,omitempty"`
	AccessibleNamespaces []string          `json:"accessibleNamespaces,omitempty"`
	CustomLabels         map[string]string `json:"customLabels,omitempty"`
	NodeShellImage       string            `json:"nodeShellImage,omitempty"`
	MetricsOverride      string            `json:"metricsOverride,omitempty"`
	SkipRulesReview      bool              `json:"skipRulesReview"`
	InsecureSkipVerify   bool              `json:"insecureSkipVerify"`
	ProxyURL             string            `json:"proxyUrl,omitempty"`
	DeletedAt            *time.Time        `json:"deletedAt,omitempty"`
	CreatedAt            time.Time         `json:"createdAt"`
	UpdatedAt            time.Time         `json:"updatedAt"`
}

// K8sClusterPrefsUpdate specifies partial user preference updates for a K8sCluster.
// Nil fields are left unchanged.
type K8sClusterPrefsUpdate struct {
	Alias                *string            `json:"alias,omitempty"`
	Pinned               *bool              `json:"pinned,omitempty"`
	KeepAlive            *bool              `json:"keepAlive,omitempty"`
	ColorAccent          *string            `json:"colorAccent,omitempty"`
	DefaultNamespace     *string            `json:"defaultNamespace,omitempty"`
	AccessibleNamespaces *[]string          `json:"accessibleNamespaces,omitempty"`
	CustomLabels         *map[string]string `json:"customLabels,omitempty"`
	NodeShellImage       *string            `json:"nodeShellImage,omitempty"`
	MetricsOverride      *string            `json:"metricsOverride,omitempty"`
	SkipRulesReview      *bool              `json:"skipRulesReview,omitempty"`
	InsecureSkipVerify   *bool              `json:"insecureSkipVerify,omitempty"`
	ProxyURL             *string            `json:"proxyUrl,omitempty"`
}

// ListK8sSources returns all registered kubeconfig discovery sources.
func (s *Store) ListK8sSources(ctx context.Context) ([]K8sSource, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT id, kind, path, label, enabled, last_scanned_at, last_error, cluster_count, created_at, updated_at
FROM k8s_sources ORDER BY created_at ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]K8sSource, 0)
	for rows.Next() {
		src, err := scanK8sSource(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, src)
	}
	return out, rows.Err()
}

// UpsertK8sSource inserts or updates a kubeconfig discovery source.
func (s *Store) UpsertK8sSource(ctx context.Context, src K8sSource) error {
	now := time.Now().UTC()
	if src.CreatedAt.IsZero() {
		src.CreatedAt = now
	}
	src.UpdatedAt = now
	if src.Kind == "" {
		src.Kind = "file"
	}

	var lastScanned any
	if src.LastScannedAt != nil {
		lastScanned = formatTime(*src.LastScannedAt)
	}

	_, err := s.db.ExecContext(ctx, `
INSERT INTO k8s_sources (
	id, kind, path, label, enabled, last_scanned_at, last_error, cluster_count, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	kind=excluded.kind,
	path=excluded.path,
	label=excluded.label,
	enabled=excluded.enabled,
	last_scanned_at=excluded.last_scanned_at,
	last_error=excluded.last_error,
	cluster_count=excluded.cluster_count,
	updated_at=excluded.updated_at`,
		src.ID, src.Kind, src.Path, src.Label, boolToInt(src.Enabled),
		lastScanned, src.LastError, src.ClusterCount,
		formatTime(src.CreatedAt), formatTime(src.UpdatedAt),
	)
	return err
}

// DeleteK8sSource removes a kubeconfig discovery source by ID.
func (s *Store) DeleteK8sSource(ctx context.Context, id string) error {
	res, err := s.db.ExecContext(ctx, "DELETE FROM k8s_sources WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	return nil
}

func scanK8sSource(sc scanner) (K8sSource, error) {
	var src K8sSource
	var enabled int
	var lastScanned sql.NullString
	var created, updated string
	err := sc.Scan(
		&src.ID, &src.Kind, &src.Path, &src.Label, &enabled,
		&lastScanned, &src.LastError, &src.ClusterCount, &created, &updated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return K8sSource{}, ErrNotFound
	}
	if err != nil {
		return K8sSource{}, err
	}
	src.Enabled = enabled != 0
	if lastScanned.Valid && lastScanned.String != "" {
		t := parseTime(lastScanned.String)
		src.LastScannedAt = &t
	}
	src.CreatedAt = parseTime(created)
	src.UpdatedAt = parseTime(updated)
	return src, nil
}

const k8sClusterSelectCols = `
id, source_id, source_path, context_name, name, alias, server_url,
pinned, keep_alive, color_accent, default_namespace, accessible_namespaces,
custom_labels, node_shell_image, metrics_override, skip_rules_review,
insecure_skip_verify, proxy_url, deleted_at, created_at, updated_at`

// ListK8sClusters returns all non-deleted Kubernetes cluster metadata entries.
func (s *Store) ListK8sClusters(ctx context.Context) ([]K8sCluster, error) {
	rows, err := s.db.QueryContext(ctx, `
SELECT `+k8sClusterSelectCols+`
FROM k8s_clusters WHERE deleted_at IS NULL
ORDER BY pinned DESC, name ASC, id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]K8sCluster, 0)
	for rows.Next() {
		c, err := scanK8sCluster(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// GetK8sCluster returns an active (non-deleted) cluster metadata record by ID.
func (s *Store) GetK8sCluster(ctx context.Context, id string) (K8sCluster, error) {
	row := s.db.QueryRowContext(ctx, `
SELECT `+k8sClusterSelectCols+`
FROM k8s_clusters WHERE id = ? AND deleted_at IS NULL`, id)
	return scanK8sCluster(row)
}

// UpsertK8sCluster inserts a newly discovered cluster or updates its discovery
// metadata while preserving existing user preferences and clearing soft-delete.
func (s *Store) UpsertK8sCluster(ctx context.Context, c K8sCluster) error {
	now := time.Now().UTC()
	if c.CreatedAt.IsZero() {
		c.CreatedAt = now
	}
	c.UpdatedAt = now

	nsJSON, err := json.Marshal(c.AccessibleNamespaces)
	if err != nil || c.AccessibleNamespaces == nil {
		nsJSON = []byte("[]")
	}
	labelsJSON, err := json.Marshal(c.CustomLabels)
	if err != nil || c.CustomLabels == nil {
		labelsJSON = []byte("{}")
	}

	_, err = s.db.ExecContext(ctx, `
INSERT INTO k8s_clusters (
	id, source_id, source_path, context_name, name, alias, server_url,
	pinned, keep_alive, color_accent, default_namespace, accessible_namespaces,
	custom_labels, node_shell_image, metrics_override, skip_rules_review,
	insecure_skip_verify, proxy_url, deleted_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
ON CONFLICT(id) DO UPDATE SET
	source_id=excluded.source_id,
	source_path=excluded.source_path,
	context_name=excluded.context_name,
	name=excluded.name,
	server_url=excluded.server_url,
	deleted_at=NULL,
	updated_at=excluded.updated_at`,
		c.ID, c.SourceID, c.SourcePath, c.ContextName, c.Name, c.Alias, c.ServerURL,
		boolToInt(c.Pinned), boolToInt(c.KeepAlive), c.ColorAccent, c.DefaultNamespace,
		string(nsJSON), string(labelsJSON), c.NodeShellImage, c.MetricsOverride,
		boolToInt(c.SkipRulesReview), boolToInt(c.InsecureSkipVerify), c.ProxyURL,
		formatTime(c.CreatedAt), formatTime(c.UpdatedAt),
	)
	return err
}

// UpdateK8sClusterPrefs applies partial user preference updates to an active cluster.
func (s *Store) UpdateK8sClusterPrefs(ctx context.Context, id string, patch K8sClusterPrefsUpdate) (K8sCluster, error) {
	cur, err := s.GetK8sCluster(ctx, id)
	if err != nil {
		return K8sCluster{}, err
	}

	if patch.Alias != nil {
		cur.Alias = *patch.Alias
	}
	if patch.Pinned != nil {
		cur.Pinned = *patch.Pinned
	}
	if patch.KeepAlive != nil {
		cur.KeepAlive = *patch.KeepAlive
	}
	if patch.ColorAccent != nil {
		cur.ColorAccent = *patch.ColorAccent
	}
	if patch.DefaultNamespace != nil {
		cur.DefaultNamespace = *patch.DefaultNamespace
	}
	if patch.AccessibleNamespaces != nil {
		cur.AccessibleNamespaces = append([]string(nil), (*patch.AccessibleNamespaces)...)
	}
	if patch.CustomLabels != nil {
		copied := make(map[string]string, len(*patch.CustomLabels))
		for k, v := range *patch.CustomLabels {
			copied[k] = v
		}
		cur.CustomLabels = copied
	}
	if patch.NodeShellImage != nil {
		cur.NodeShellImage = *patch.NodeShellImage
	}
	if patch.MetricsOverride != nil {
		cur.MetricsOverride = *patch.MetricsOverride
	}
	if patch.SkipRulesReview != nil {
		cur.SkipRulesReview = *patch.SkipRulesReview
	}
	if patch.InsecureSkipVerify != nil {
		cur.InsecureSkipVerify = *patch.InsecureSkipVerify
	}
	if patch.ProxyURL != nil {
		cur.ProxyURL = *patch.ProxyURL
	}
	cur.UpdatedAt = time.Now().UTC()

	nsJSON, _ := json.Marshal(cur.AccessibleNamespaces)
	if cur.AccessibleNamespaces == nil {
		nsJSON = []byte("[]")
	}
	labelsJSON, _ := json.Marshal(cur.CustomLabels)
	if cur.CustomLabels == nil {
		labelsJSON = []byte("{}")
	}

	res, err := s.db.ExecContext(ctx, `
UPDATE k8s_clusters SET
	alias = ?,
	pinned = ?,
	keep_alive = ?,
	color_accent = ?,
	default_namespace = ?,
	accessible_namespaces = ?,
	custom_labels = ?,
	node_shell_image = ?,
	metrics_override = ?,
	skip_rules_review = ?,
	insecure_skip_verify = ?,
	proxy_url = ?,
	updated_at = ?
WHERE id = ? AND deleted_at IS NULL`,
		cur.Alias, boolToInt(cur.Pinned), boolToInt(cur.KeepAlive), cur.ColorAccent,
		cur.DefaultNamespace, string(nsJSON), string(labelsJSON), cur.NodeShellImage,
		cur.MetricsOverride, boolToInt(cur.SkipRulesReview), boolToInt(cur.InsecureSkipVerify),
		cur.ProxyURL, formatTime(cur.UpdatedAt), id,
	)
	if err != nil {
		return K8sCluster{}, err
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return K8sCluster{}, ErrNotFound
	}
	return cur, nil
}

// SoftDeleteK8sCluster marks a cluster as deleted without destroying its saved preferences.
func (s *Store) SoftDeleteK8sCluster(ctx context.Context, id string) error {
	now := formatTime(time.Now().UTC())
	res, err := s.db.ExecContext(ctx, `
UPDATE k8s_clusters SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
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

func scanK8sCluster(sc scanner) (K8sCluster, error) {
	var c K8sCluster
	var pinned, keepAlive, skipRules, insecure int
	var nsStr, labelsStr, created, updated string
	var deleted sql.NullString
	err := sc.Scan(
		&c.ID, &c.SourceID, &c.SourcePath, &c.ContextName, &c.Name, &c.Alias, &c.ServerURL,
		&pinned, &keepAlive, &c.ColorAccent, &c.DefaultNamespace, &nsStr,
		&labelsStr, &c.NodeShellImage, &c.MetricsOverride, &skipRules,
		&insecure, &c.ProxyURL, &deleted, &created, &updated,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return K8sCluster{}, ErrNotFound
	}
	if err != nil {
		return K8sCluster{}, err
	}
	c.Pinned = pinned != 0
	c.KeepAlive = keepAlive != 0
	c.SkipRulesReview = skipRules != 0
	c.InsecureSkipVerify = insecure != 0
	if nsStr != "" {
		_ = json.Unmarshal([]byte(nsStr), &c.AccessibleNamespaces)
	}
	if labelsStr != "" {
		_ = json.Unmarshal([]byte(labelsStr), &c.CustomLabels)
	}
	if deleted.Valid && deleted.String != "" {
		t := parseTime(deleted.String)
		c.DeletedAt = &t
	}
	c.CreatedAt = parseTime(created)
	c.UpdatedAt = parseTime(updated)
	return c, nil
}
