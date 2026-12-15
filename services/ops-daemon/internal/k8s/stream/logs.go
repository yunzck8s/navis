// Package stream provides WebSocket multiplexing, multi-container Pod log
// streaming, SPDY/WebSocket Pod Exec & Node Shell PTY sessions, and
// 127.0.0.1 Port-Forward management for Kubernetes clusters.
package stream

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const (
	defaultLogConcurrency = 4
	defaultMergeWindow    = 50 * time.Millisecond
	defaultChunkSize      = 256
	defaultDiagnoseTail   = int64(200)
)

// LogStreamOptions configures a single- or multi-container Pod log stream.
type LogStreamOptions struct {
	ClusterID    string
	Namespace    string
	Pod          string
	Containers   []string
	Follow       bool
	Previous     bool
	TailLines    *int64
	SinceSeconds *int64
	Timestamps   bool
}

// LogStreamer streams and merges Kubernetes Pod logs across containers.
type LogStreamer struct {
	clients        types.ClusterClientProvider
	maxConcurrency int
	mergeWindow    time.Duration
}

// NewLogStreamer creates a LogStreamer backed by the given ClusterClientProvider.
func NewLogStreamer(clients types.ClusterClientProvider) *LogStreamer {
	return &LogStreamer{
		clients:        clients,
		maxConcurrency: defaultLogConcurrency,
		mergeWindow:    defaultMergeWindow,
	}
}

// Stream fetches and optionally follows logs for one or more containers in a Pod,
// merging entries in epochMilliseconds (tsMs) order and emitting chunks via emit.
func (l *LogStreamer) Stream(ctx context.Context, opts LogStreamOptions, emit func(entries []types.LogEntry) error) error {
	if l.clients == nil {
		return errors.New("cluster client provider is nil")
	}
	if opts.ClusterID == "" || opts.Namespace == "" || opts.Pod == "" {
		return errors.New("clusterId, namespace, and pod are required")
	}
	if emit == nil {
		return errors.New("emit callback is required")
	}

	release := l.clients.MarkClusterUsed(opts.ClusterID)
	defer release()

	_, clientset, _, err := l.clients.GetClusterConfig(ctx, opts.ClusterID)
	if err != nil {
		return fmt.Errorf("get cluster client: %w", err)
	}

	containers := normalizeContainers(opts.Containers)
	if len(containers) == 0 {
		pod, err := clientset.CoreV1().Pods(opts.Namespace).Get(ctx, opts.Pod, metav1.GetOptions{})
		if err != nil {
			return fmt.Errorf("get pod %s/%s containers: %w", opts.Namespace, opts.Pod, err)
		}
		for _, c := range pod.Spec.Containers {
			containers = append(containers, c.Name)
		}
		if len(containers) == 0 {
			for _, c := range pod.Spec.InitContainers {
				containers = append(containers, c.Name)
			}
		}
	}
	if len(containers) == 0 {
		return fmt.Errorf("pod %s/%s has no containers", opts.Namespace, opts.Pod)
	}

	// Always request timestamps from kubelet so multi-container merge ordering is accurate.
	logOpts := corev1.PodLogOptions{
		Follow:       opts.Follow,
		Previous:     opts.Previous,
		Timestamps:   true,
		TailLines:    opts.TailLines,
		SinceSeconds: opts.SinceSeconds,
	}

	streamCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	entryCh := make(chan types.LogEntry, 512)
	errCh := make(chan error, len(containers))
	sem := make(chan struct{}, l.maxConcurrency)

	var wg sync.WaitGroup
	for _, containerName := range containers {
		wg.Add(1)
		go func(cName string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-streamCtx.Done():
				return
			}
			defer func() { <-sem }()

			cOpts := logOpts
			cOpts.Container = cName
			rc, reqErr := clientset.CoreV1().Pods(opts.Namespace).GetLogs(opts.Pod, &cOpts).Stream(streamCtx)
			if reqErr != nil {
				errCh <- fmt.Errorf("stream logs for %s: %w", cName, reqErr)
				return
			}
			defer rc.Close()

			if readErr := readLogStream(streamCtx, rc, cName, opts.Timestamps, entryCh); readErr != nil && !errors.Is(readErr, context.Canceled) {
				errCh <- fmt.Errorf("read logs for %s: %w", cName, readErr)
			}
		}(containerName)
	}

	go func() {
		wg.Wait()
		close(entryCh)
	}()

	var firstErr error
	drainErr := func() {
		for {
			select {
			case e := <-errCh:
				if firstErr == nil {
					firstErr = e
				}
			default:
				return
			}
		}
	}

	if !opts.Follow {
		var collected []types.LogEntry
		for entry := range entryCh {
			collected = append(collected, entry)
		}
		drainErr()
		sortEntries(collected)
		if len(collected) > 0 {
			for start := 0; start < len(collected); start += defaultChunkSize {
				end := start + defaultChunkSize
				if end > len(collected) {
					end = len(collected)
				}
				if err := emit(collected[start:end]); err != nil {
					return err
				}
			}
		}
		if len(collected) == 0 && firstErr != nil {
			return firstErr
		}
		return firstErr
	}

	// Follow mode: merge incoming entries over short time windows.
	ticker := time.NewTicker(l.mergeWindow)
	defer ticker.Stop()

	var buf []types.LogEntry
	flush := func() error {
		if len(buf) == 0 {
			return nil
		}
		sortEntries(buf)
		for start := 0; start < len(buf); start += defaultChunkSize {
			end := start + defaultChunkSize
			if end > len(buf) {
				end = len(buf)
			}
			if err := emit(buf[start:end]); err != nil {
				return err
			}
		}
		buf = buf[:0]
		return nil
	}

	for {
		select {
		case <-streamCtx.Done():
			_ = flush()
			return streamCtx.Err()
		case entry, ok := <-entryCh:
			if !ok {
				if err := flush(); err != nil {
					return err
				}
				drainErr()
				return firstErr
			}
			buf = append(buf, entry)
			if len(buf) >= defaultChunkSize*2 {
				if err := flush(); err != nil {
					cancel()
					return err
				}
			}
		case <-ticker.C:
			if err := flush(); err != nil {
				cancel()
				return err
			}
		}
	}
}

// FetchRecentLogs retrieves the most recent Pod logs sorted by timestamp for
// non-streaming consumers such as Cowork AI diagnosis and MCP tools.
func (l *LogStreamer) FetchRecentLogs(
	ctx context.Context,
	clusterID, namespace, pod, container string,
	tailLines int64,
	previous bool,
) ([]types.LogEntry, error) {
	if tailLines <= 0 {
		tailLines = defaultDiagnoseTail
	}
	var containers []string
	if strings.TrimSpace(container) != "" {
		containers = []string{strings.TrimSpace(container)}
	}
	var all []types.LogEntry
	err := l.Stream(ctx, LogStreamOptions{
		ClusterID:  clusterID,
		Namespace:  namespace,
		Pod:        pod,
		Containers: containers,
		Follow:     false,
		Previous:   previous,
		TailLines:  &tailLines,
		Timestamps: false,
	}, func(entries []types.LogEntry) error {
		all = append(all, entries...)
		return nil
	})
	return all, err
}

func readLogStream(ctx context.Context, r io.Reader, container string, includeTimestamp bool, out chan<- types.LogEntry) error {
	reader := bufio.NewReaderSize(r, 32*1024)
	for {
		line, err := reader.ReadString('\n')
		if len(line) > 0 {
			trimmed := strings.TrimRight(line, "\r\n")
			entry := ParseLogLine(container, trimmed, time.Now(), includeTimestamp)
			select {
			case out <- entry:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
	}
}

// ParseLogLine extracts a leading RFC3339Nano/RFC3339 timestamp from a Kubernetes
// log line into TsMs (epoch milliseconds). If includeTimestamp is false, the
// timestamp prefix is stripped from Line.
func ParseLogLine(container, raw string, fallback time.Time, includeTimestamp bool) types.LogEntry {
	tsMs := fallback.UnixMilli()
	line := raw

	if spaceIdx := strings.IndexByte(raw, ' '); spaceIdx > 0 {
		prefix := raw[:spaceIdx]
		if parsed, err := time.Parse(time.RFC3339Nano, prefix); err == nil {
			tsMs = parsed.UnixMilli()
			if !includeTimestamp {
				line = raw[spaceIdx+1:]
			}
		}
	} else if parsed, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		tsMs = parsed.UnixMilli()
		if !includeTimestamp {
			line = ""
		}
	}

	return types.LogEntry{
		TsMs:      tsMs,
		Container: container,
		Line:      line,
	}
}

func sortEntries(entries []types.LogEntry) {
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].TsMs != entries[j].TsMs {
			return entries[i].TsMs < entries[j].TsMs
		}
		return entries[i].Container < entries[j].Container
	})
}

func normalizeContainers(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(in))
	out := make([]string, 0, len(in))
	for _, c := range in {
		c = strings.TrimSpace(c)
		if c == "" {
			continue
		}
		if _, ok := seen[c]; ok {
			continue
		}
		seen[c] = struct{}{}
		out = append(out, c)
	}
	return out
}
