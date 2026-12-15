// Package monitor implements the agentless read-only XTMON/1 Linux server
// monitoring engine (piped via /bin/sh stdin with zero remote file drops),
// tiered scheduling, four-layer self-protection backoff, and process signaling.
package monitor

import "context"

// ProbeRunner abstracts SSH exec probe execution for both live SSH and deterministic tests.
type ProbeRunner interface {
	RunProbe(ctx context.Context, hostID, cmd, stdinScript string) (string, error)
}

// ProcessItem matches SshProcessItemSchema in packages/ipc-contract/src/sshRuntimeSchemas.ts.
type ProcessItem struct {
	PID        int     `json:"pid"`
	PPID       int     `json:"ppid"`
	User       string  `json:"user"`
	Stat       string  `json:"stat"`
	CPUPercent float64 `json:"cpuPercent"`
	MemPercent float64 `json:"memPercent"`
	RSSBytes   int64   `json:"rssBytes"`
	StartTime  string  `json:"startTime,omitempty"`
	Command    string  `json:"command"`
}

// SystemInfo matches SshMonitorSnapshotSchema.system (including 1/5/15m Load Average).
type SystemInfo struct {
	Hostname    string   `json:"hostname,omitempty"`
	IPAddresses []string `json:"ipAddresses"`
	OSName      string   `json:"osName,omitempty"`
	OSVersion   string   `json:"osVersion,omitempty"`
	Kernel      string   `json:"kernel,omitempty"`
	Arch        string   `json:"arch,omitempty"`
	Timezone    string   `json:"timezone,omitempty"`
	UptimeSec   float64  `json:"uptimeSec"`
	LoadAvg1    float64  `json:"loadAvg1"`
	LoadAvg5    float64  `json:"loadAvg5"`
	LoadAvg15   float64  `json:"loadAvg15"`
	CPUCores    int      `json:"cpuCores"`
}

// CPUStats matches SshMonitorSnapshotSchema.cpu.
type CPUStats struct {
	UsagePercent   float64       `json:"usagePercent"`
	UserPercent    *float64      `json:"userPercent,omitempty"`
	SystemPercent  *float64      `json:"systemPercent,omitempty"`
	IOWaitPercent  *float64      `json:"iowaitPercent,omitempty"`
	PerCorePercent []float64     `json:"perCorePercent"`
	TopProcesses   []ProcessItem `json:"topProcesses"`
}

// MemoryStats matches SshMonitorSnapshotSchema.memory (including Swap).
type MemoryStats struct {
	TotalBytes       int64         `json:"totalBytes"`
	UsedBytes        int64         `json:"usedBytes"`
	CachedBytes      int64         `json:"cachedBytes"`
	FreeBytes        int64         `json:"freeBytes"`
	AvailableBytes   int64         `json:"availableBytes"`
	UsagePercent     float64       `json:"usagePercent"`
	SwapTotalBytes   int64         `json:"swapTotalBytes"`
	SwapUsedBytes    int64         `json:"swapUsedBytes"`
	SwapFreeBytes    int64         `json:"swapFreeBytes"`
	SwapUsagePercent float64       `json:"swapUsagePercent"`
	TopProcesses     []ProcessItem `json:"topProcesses"`
}

// NetInterface matches SshMonitorSnapshotSchema.network.interfaces[].
type NetInterface struct {
	Name         string `json:"name"`
	RxBps        int64  `json:"rxBps"`
	TxBps        int64  `json:"txBps"`
	RxTotalBytes int64  `json:"rxTotalBytes"`
	TxTotalBytes int64  `json:"txTotalBytes"`
}

// NetworkStats matches SshMonitorSnapshotSchema.network.
type NetworkStats struct {
	RxBps        int64          `json:"rxBps"`
	TxBps        int64          `json:"txBps"`
	RxTotalBytes int64          `json:"rxTotalBytes"`
	TxTotalBytes int64          `json:"txTotalBytes"`
	Interfaces   []NetInterface `json:"interfaces"`
}

// DiskMount matches SshMonitorSnapshotSchema.disk.mounts[].
type DiskMount struct {
	Device       string  `json:"device"`
	MountPoint   string  `json:"mountPoint"`
	FSType       string  `json:"fsType,omitempty"`
	TotalBytes   int64   `json:"totalBytes"`
	UsedBytes    int64   `json:"usedBytes"`
	AvailBytes   int64   `json:"availBytes"`
	UsagePercent float64 `json:"usagePercent"`
}

// DiskStats matches SshMonitorSnapshotSchema.disk.
type DiskStats struct {
	ReadBps  int64       `json:"readBps"`
	WriteBps int64       `json:"writeBps"`
	Mounts   []DiskMount `json:"mounts"`
}

// GPUDevice matches SshMonitorSnapshotSchema.gpu.devices[].
type GPUDevice struct {
	Index              int      `json:"index"`
	Name               string   `json:"name"`
	UtilizationPercent float64  `json:"utilizationPercent"`
	MemoryUsedBytes    int64    `json:"memoryUsedBytes"`
	MemoryTotalBytes   int64    `json:"memoryTotalBytes"`
	TemperatureC       *float64 `json:"temperatureC,omitempty"`
	PowerWatts         *float64 `json:"powerWatts,omitempty"`
}

// GPUStats matches SshMonitorSnapshotSchema.gpu.
type GPUStats struct {
	Supported bool        `json:"supported"`
	Devices   []GPUDevice `json:"devices"`
}

// ProcessesSummary matches SshMonitorSnapshotSchema.processes.
type ProcessesSummary struct {
	Total   int           `json:"total"`
	Running int           `json:"running"`
	Top     []ProcessItem `json:"top"`
}

// Snapshot matches SshMonitorSnapshotSchema in @navis/ipc-contract.
type Snapshot struct {
	HostID           string            `json:"hostId"`
	SampledAt        string            `json:"sampledAt"`
	SampleDurationMs int64             `json:"sampleDurationMs"`
	System           *SystemInfo       `json:"system,omitempty"`
	CPU              *CPUStats         `json:"cpu,omitempty"`
	Memory           *MemoryStats      `json:"memory,omitempty"`
	Network          *NetworkStats     `json:"network,omitempty"`
	Disk             *DiskStats        `json:"disk,omitempty"`
	GPU              *GPUStats         `json:"gpu,omitempty"`
	Processes        *ProcessesSummary `json:"processes,omitempty"`
}
