package monitor

import (
	"sort"
	"strconv"
	"strings"
	"time"
)

// cpuTicks holds cumulative jiffies parsed from /proc/stat.
type cpuTicks struct {
	user   uint64
	nice   uint64
	system uint64
	idle   uint64
	iowait uint64
	irq    uint64
	soft   uint64
	steal  uint64
}

func (c cpuTicks) total() uint64 {
	return c.user + c.nice + c.system + c.idle + c.iowait + c.irq + c.soft + c.steal
}

func (c cpuTicks) busy() uint64 {
	return c.user + c.nice + c.system + c.irq + c.soft + c.steal
}

type netCounters struct {
	rx uint64
	tx uint64
}

// Baseline retains prior cumulative counters for delta CPU/NIC/Disk/BusyBox PID rates.
type Baseline struct {
	SampledAt       time.Time
	TotalCPU        cpuTicks
	HasCPU          bool
	PerCoreCPU      []cpuTicks
	NetByIface      map[string]netCounters
	DiskReadSectors uint64
	DiskWriteSector uint64
	HasDiskIO       bool
	ProcTicksByPID  map[int]uint64
	MemTotalBytes   int64
	LastSnapshot    Snapshot
}

// virtualNICPrefixes lists the 22+ virtual/container NIC prefixes filtered from
// primary host network throughput metrics (§3.4).
var virtualNICPrefixes = []string{
	"lo",
	"docker",
	"veth",
	"br-",
	"virbr",
	"cni",
	"flannel",
	"cali",
	"tunl",
	"kube-ipvs",
	"cilium",
	"lxc",
	"lxdbr",
	"podman",
	"tailscale",
	"wg",
	"tun",
	"tap",
	"dummy",
	"sit",
	"ip6tnl",
	"gre",
	"vxlan",
	"weave",
}

// IsVirtualOrContainerNIC reports whether iface matches any filtered virtual/container NIC pattern.
func IsVirtualOrContainerNIC(iface string) bool {
	name := strings.ToLower(strings.TrimSpace(iface))
	if name == "" || name == "lo" {
		return true
	}
	for _, p := range virtualNICPrefixes {
		if p == "lo" {
			continue
		}
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}

var excludedFSTypes = map[string]bool{
	"tmpfs": true, "devtmpfs": true, "overlay": true, "squashfs": true,
	"proc": true, "sysfs": true, "cgroup": true, "cgroup2": true,
	"autofs": true, "ramfs": true, "iso9660": true, "debugfs": true,
	"tracefs": true, "pstore": true, "efivarfs": true, "devpts": true,
	"mqueue": true, "hugetlbfs": true, "bpf": true, "configfs": true,
}

// ShouldDisplayDiskMount filters virtual, network, EFI, snap, and container runtime mounts (§3.4).
func ShouldDisplayDiskMount(device, mountPoint, fsType string) bool {
	dev := strings.ToLower(strings.TrimSpace(device))
	mp := strings.TrimSpace(mountPoint)
	fs := strings.ToLower(strings.TrimSpace(fsType))

	if mp == "" {
		return false
	}
	if excludedFSTypes[fs] || strings.HasPrefix(fs, "nfs") || strings.HasPrefix(fs, "fuse") || strings.HasPrefix(fs, "cifs") {
		return false
	}
	if dev == "none" || dev == "udev" || dev == "tmpfs" || dev == "overlay" ||
		strings.HasPrefix(dev, "/dev/loop") || strings.HasPrefix(dev, "/dev/zram") {
		return false
	}
	if mp == "/boot/efi" ||
		strings.HasPrefix(mp, "/snap") ||
		strings.HasPrefix(mp, "/var/lib/docker") ||
		strings.HasPrefix(mp, "/var/lib/kubelet") ||
		strings.HasPrefix(mp, "/var/lib/containerd") ||
		strings.HasPrefix(mp, "/run/") || mp == "/run" ||
		strings.HasPrefix(mp, "/sys") ||
		strings.HasPrefix(mp, "/proc") ||
		strings.HasPrefix(mp, "/dev/") || mp == "/dev" {
		return false
	}
	return true
}

// ParseXtmonOutput parses raw XTMON/1 stdout into an SshMonitorSnapshot and updated Baseline.
func ParseXtmonOutput(hostID, raw string, sampleDurationMs int64, now time.Time, prev *Baseline) (Snapshot, *Baseline) {
	if now.IsZero() {
		now = time.Now().UTC()
	}
	sections := splitXtmonSections(raw)

	next := &Baseline{
		SampledAt:      now,
		NetByIface:     make(map[string]netCounters),
		ProcTicksByPID: make(map[int]uint64),
	}
	var snap Snapshot
	if prev != nil {
		snap = cloneSnapshotShallow(prev.LastSnapshot)
		next.TotalCPU = prev.TotalCPU
		next.HasCPU = prev.HasCPU
		next.PerCoreCPU = append([]cpuTicks(nil), prev.PerCoreCPU...)
		for k, v := range prev.NetByIface {
			next.NetByIface[k] = v
		}
		next.DiskReadSectors = prev.DiskReadSectors
		next.DiskWriteSector = prev.DiskWriteSector
		next.HasDiskIO = prev.HasDiskIO
		next.MemTotalBytes = prev.MemTotalBytes
	}

	snap.HostID = hostID
	snap.SampledAt = now.UTC().Format(time.RFC3339)
	snap.SampleDurationMs = sampleDurationMs

	var dtSec float64
	if prev != nil && !prev.SampledAt.IsZero() {
		dtSec = now.Sub(prev.SampledAt).Seconds()
	}

	var tz string
	if timeBody, ok := sections["time"]; ok {
		lines := nonEmptyLines(timeBody)
		if len(lines) >= 2 {
			tz = strings.TrimSpace(lines[1])
		}
	}

	if osBody, ok := sections["os"]; ok {
		sys := parseOSSection(osBody, tz)
		snap.System = &sys
	}

	var cpuTotalDelta uint64
	if cpuBody, ok := sections["cpu"]; ok {
		total, cores, okCPU := parseCPUSection(cpuBody)
		if okCPU {
			stats := computeCPUStats(total, cores, prev)
			if prev != nil && prev.HasCPU && total.total() > prev.TotalCPU.total() {
				cpuTotalDelta = total.total() - prev.TotalCPU.total()
			}
			if snap.CPU != nil {
				stats.TopProcesses = snap.CPU.TopProcesses
			}
			snap.CPU = &stats
			next.TotalCPU = total
			next.PerCoreCPU = cores
			next.HasCPU = true
		}
	}

	if memBody, ok := sections["mem"]; ok {
		mem := parseMemSection(memBody)
		if snap.Memory != nil {
			mem.TopProcesses = snap.Memory.TopProcesses
		}
		snap.Memory = &mem
		if mem.TotalBytes > 0 {
			next.MemTotalBytes = mem.TotalBytes
		}
	}

	if netBody, ok := sections["net"]; ok {
		netStats, counters := parseNetSection(netBody, prev, dtSec)
		snap.Network = &netStats
		next.NetByIface = counters
	}

	if diskIOBody, ok := sections["diskio"]; ok {
		readSec, writeSec, okIO := parseDiskIOSection(diskIOBody)
		if okIO {
			var readBps, writeBps int64
			if prev != nil && prev.HasDiskIO && dtSec > 0 {
				if readSec >= prev.DiskReadSectors {
					readBps = int64(float64((readSec-prev.DiskReadSectors)*512) / dtSec)
				}
				if writeSec >= prev.DiskWriteSector {
					writeBps = int64(float64((writeSec-prev.DiskWriteSector)*512) / dtSec)
				}
			}
			if snap.Disk == nil {
				snap.Disk = &DiskStats{Mounts: []DiskMount{}}
			}
			snap.Disk.ReadBps = readBps
			snap.Disk.WriteBps = writeBps
			next.DiskReadSectors = readSec
			next.DiskWriteSector = writeSec
			next.HasDiskIO = true
		}
	}

	if dfBody, ok := sections["df"]; ok {
		mounts := parseDFSection(dfBody)
		if snap.Disk == nil {
			snap.Disk = &DiskStats{}
		}
		snap.Disk.Mounts = mounts
	}

	if gpuBody, ok := sections["gpu"]; ok {
		gpu := parseGPUSection(gpuBody)
		snap.GPU = &gpu
	}

	var psumTotal, psumRunning int
	hasPSum := false
	if psumBody, ok := sections["psum"]; ok {
		fields := strings.Fields(psumBody)
		if len(fields) >= 2 {
			psumTotal, _ = strconv.Atoi(fields[0])
			psumRunning, _ = strconv.Atoi(fields[1])
			hasPSum = true
		}
	}

	if topBody, ok := sections["top"]; ok {
		topCPU, topMem, procTicks := parseTopSection(topBody, next.MemTotalBytes, cpuTotalDelta, prev)
		next.ProcTicksByPID = procTicks
		if snap.CPU != nil {
			snap.CPU.TopProcesses = topCPU
		}
		if snap.Memory != nil {
			snap.Memory.TopProcesses = topMem
		}
		if snap.Processes == nil {
			snap.Processes = &ProcessesSummary{}
		}
		snap.Processes.Top = topCPU
		if hasPSum {
			snap.Processes.Total = psumTotal
			snap.Processes.Running = psumRunning
		}
	} else if hasPSum {
		if snap.Processes == nil {
			snap.Processes = &ProcessesSummary{Top: []ProcessItem{}}
		}
		snap.Processes.Total = psumTotal
		snap.Processes.Running = psumRunning
	}

	next.LastSnapshot = snap
	return snap, next
}

func cloneSnapshotShallow(s Snapshot) Snapshot {
	out := s
	if s.System != nil {
		cp := *s.System
		out.System = &cp
	}
	if s.CPU != nil {
		cp := *s.CPU
		out.CPU = &cp
	}
	if s.Memory != nil {
		cp := *s.Memory
		out.Memory = &cp
	}
	if s.Network != nil {
		cp := *s.Network
		out.Network = &cp
	}
	if s.Disk != nil {
		cp := *s.Disk
		out.Disk = &cp
	}
	if s.GPU != nil {
		cp := *s.GPU
		out.GPU = &cp
	}
	if s.Processes != nil {
		cp := *s.Processes
		out.Processes = &cp
	}
	return out
}

// ParseProcessList parses the `===XTMON:ps===` section into full ProcessItem rows
// strictly excluding PID <= 1.
func ParseProcessList(raw string, memTotalBytes int64) []ProcessItem {
	sections := splitXtmonSections(raw)
	if memBody, ok := sections["mem"]; ok && memTotalBytes <= 0 {
		memTotalBytes = parseMemSection(memBody).TotalBytes
	}
	psBody, ok := sections["ps"]
	if !ok {
		return []ProcessItem{}
	}
	lines := nonEmptyLines(psBody)
	if len(lines) == 0 {
		return []ProcessItem{}
	}
	mode := "ps"
	start := 0
	if strings.HasPrefix(lines[0], "MODE=") {
		mode = strings.TrimPrefix(lines[0], "MODE=")
		start = 1
	}

	out := make([]ProcessItem, 0, len(lines))
	for _, line := range lines[start:] {
		var (
			item ProcessItem
			ok   bool
		)
		if mode == "proc" {
			item, _, ok = parseProcRow(line, memTotalBytes, 0, nil)
		} else {
			item, ok = parsePSFullRow(line)
		}
		if !ok || item.PID <= 1 {
			continue
		}
		out = append(out, item)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CPUPercent != out[j].CPUPercent {
			return out[i].CPUPercent > out[j].CPUPercent
		}
		return out[i].RSSBytes > out[j].RSSBytes
	})
	return out
}

func splitXtmonSections(raw string) map[string]string {
	out := make(map[string]string)
	var (
		curName string
		curBuf  strings.Builder
	)
	flush := func() {
		if curName != "" {
			out[curName] = curBuf.String()
			curBuf.Reset()
		}
	}
	for _, line := range strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n") {
		if strings.HasPrefix(line, "===XTMON:") && strings.HasSuffix(line, "===") {
			flush()
			name := strings.TrimSuffix(strings.TrimPrefix(line, "===XTMON:"), "===")
			if name == "END" {
				curName = ""
			} else {
				curName = name
			}
			continue
		}
		if curName != "" {
			curBuf.WriteString(line)
			curBuf.WriteByte('\n')
		}
	}
	flush()
	return out
}
