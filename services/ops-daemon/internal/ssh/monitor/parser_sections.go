package monitor

import (
	"math"
	"sort"
	"strconv"
	"strings"
)

func parseOSSection(body, tz string) SystemInfo {
	sys := SystemInfo{
		IPAddresses: []string{},
		Timezone:    tz,
	}
	var prettyName string
	for _, line := range nonEmptyLines(body) {
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		v = strings.TrimSpace(v)
		switch k {
		case "HOSTNAME":
			sys.Hostname = v
		case "KERNEL":
			sys.Kernel = v
		case "ARCH":
			sys.Arch = v
		case "UPTIME":
			if f := strings.Fields(v); len(f) > 0 {
				sys.UptimeSec, _ = strconv.ParseFloat(f[0], 64)
			}
		case "LOADAVG":
			if f := strings.Fields(v); len(f) >= 3 {
				sys.LoadAvg1, _ = strconv.ParseFloat(f[0], 64)
				sys.LoadAvg5, _ = strconv.ParseFloat(f[1], 64)
				sys.LoadAvg15, _ = strconv.ParseFloat(f[2], 64)
			}
		case "CORES":
			sys.CPUCores, _ = strconv.Atoi(v)
		case "IPS":
			for _, ip := range strings.Fields(v) {
				if ip != "" && !strings.HasPrefix(ip, "127.") {
					sys.IPAddresses = append(sys.IPAddresses, ip)
				}
			}
		case "OSR_PRETTY_NAME":
			prettyName = strings.Trim(v, `"`)
		case "OSR_NAME":
			sys.OSName = strings.Trim(v, `"`)
		case "OSR_VERSION_ID":
			sys.OSVersion = strings.Trim(v, `"`)
		}
	}
	if prettyName != "" {
		sys.OSName = prettyName
	}
	return sys
}

func parseCPUSection(body string) (cpuTicks, []cpuTicks, bool) {
	var (
		total cpuTicks
		cores []cpuTicks
		found bool
	)
	for _, line := range nonEmptyLines(body) {
		fields := strings.Fields(line)
		if len(fields) < 5 || !strings.HasPrefix(fields[0], "cpu") {
			continue
		}
		tk := cpuTicks{
			user:   parseU64(fields[1]),
			nice:   parseU64(fields[2]),
			system: parseU64(fields[3]),
			idle:   parseU64(fields[4]),
		}
		if len(fields) > 5 {
			tk.iowait = parseU64(fields[5])
		}
		if len(fields) > 6 {
			tk.irq = parseU64(fields[6])
		}
		if len(fields) > 7 {
			tk.soft = parseU64(fields[7])
		}
		if len(fields) > 8 {
			tk.steal = parseU64(fields[8])
		}
		if fields[0] == "cpu" {
			total = tk
			found = true
		} else {
			cores = append(cores, tk)
		}
	}
	return total, cores, found
}

func computeCPUStats(cur cpuTicks, cores []cpuTicks, prev *Baseline) CPUStats {
	stats := CPUStats{
		PerCorePercent: make([]float64, len(cores)),
		TopProcesses:   []ProcessItem{},
	}
	if prev == nil || !prev.HasCPU {
		return stats
	}
	if cur.total() > prev.TotalCPU.total() {
		dt := cur.total() - prev.TotalCPU.total()
		db := cur.busy() - prev.TotalCPU.busy()
		stats.UsagePercent = clampPct(float64(db) * 100.0 / float64(dt))
		uPct := clampPct(float64((cur.user+cur.nice)-(prev.TotalCPU.user+prev.TotalCPU.nice)) * 100.0 / float64(dt))
		sPct := clampPct(float64((cur.system+cur.irq+cur.soft)-(prev.TotalCPU.system+prev.TotalCPU.irq+prev.TotalCPU.soft)) * 100.0 / float64(dt))
		ioPct := clampPct(float64(cur.iowait-prev.TotalCPU.iowait) * 100.0 / float64(dt))
		stats.UserPercent = &uPct
		stats.SystemPercent = &sPct
		stats.IOWaitPercent = &ioPct
	}
	for i, c := range cores {
		if i < len(prev.PerCoreCPU) && c.total() > prev.PerCoreCPU[i].total() {
			cdt := c.total() - prev.PerCoreCPU[i].total()
			cdb := c.busy() - prev.PerCoreCPU[i].busy()
			stats.PerCorePercent[i] = clampPct(float64(cdb) * 100.0 / float64(cdt))
		}
	}
	return stats
}

func parseMemSection(body string) MemoryStats {
	kv := make(map[string]int64)
	for _, line := range nonEmptyLines(body) {
		k, rest, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) == 0 {
			continue
		}
		kb, err := strconv.ParseInt(fields[0], 10, 64)
		if err != nil {
			continue
		}
		kv[strings.TrimSpace(k)] = kb * 1024
	}

	total := kv["MemTotal"]
	free := kv["MemFree"]
	buffers := kv["Buffers"]
	cached := kv["Cached"] + kv["SReclaimable"]
	avail := kv["MemAvailable"]
	if avail <= 0 {
		avail = free + buffers + cached
		if avail > total {
			avail = total
		}
	}
	used := total - avail
	if used < 0 {
		used = 0
	}
	var usagePct float64
	if total > 0 {
		usagePct = clampPct(float64(used) * 100.0 / float64(total))
	}

	swapTotal := kv["SwapTotal"]
	swapFree := kv["SwapFree"]
	swapUsed := swapTotal - swapFree
	if swapUsed < 0 {
		swapUsed = 0
	}
	var swapPct float64
	if swapTotal > 0 {
		swapPct = clampPct(float64(swapUsed) * 100.0 / float64(swapTotal))
	}

	return MemoryStats{
		TotalBytes:       total,
		UsedBytes:        used,
		CachedBytes:      buffers + cached,
		FreeBytes:        free,
		AvailableBytes:   avail,
		UsagePercent:     usagePct,
		SwapTotalBytes:   swapTotal,
		SwapUsedBytes:    swapUsed,
		SwapFreeBytes:    swapFree,
		SwapUsagePercent: swapPct,
		TopProcesses:     []ProcessItem{},
	}
}

func parseNetSection(body string, prev *Baseline, dtSec float64) (NetworkStats, map[string]netCounters) {
	stats := NetworkStats{Interfaces: []NetInterface{}}
	counters := make(map[string]netCounters)

	for _, line := range nonEmptyLines(body) {
		iface, rest, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		iface = strings.TrimSpace(iface)
		if IsVirtualOrContainerNIC(iface) {
			continue
		}
		fields := strings.Fields(rest)
		if len(fields) < 9 {
			continue
		}
		rx := parseU64(fields[0])
		tx := parseU64(fields[8])
		counters[iface] = netCounters{rx: rx, tx: tx}

		var rxBps, txBps int64
		if prev != nil && dtSec > 0 {
			if p, existed := prev.NetByIface[iface]; existed {
				if rx >= p.rx {
					rxBps = int64(float64(rx-p.rx) / dtSec)
				}
				if tx >= p.tx {
					txBps = int64(float64(tx-p.tx) / dtSec)
				}
			}
		}

		ni := NetInterface{
			Name:         iface,
			RxBps:        rxBps,
			TxBps:        txBps,
			RxTotalBytes: int64(rx),
			TxTotalBytes: int64(tx),
		}
		stats.Interfaces = append(stats.Interfaces, ni)
		stats.RxBps += rxBps
		stats.TxBps += txBps
		stats.RxTotalBytes += int64(rx)
		stats.TxTotalBytes += int64(tx)
	}
	return stats, counters
}

func parseDiskIOSection(body string) (uint64, uint64, bool) {
	var (
		readSectors  uint64
		writeSectors uint64
		found        bool
	)
	for _, line := range nonEmptyLines(body) {
		fields := strings.Fields(line)
		if len(fields) < 10 {
			continue
		}
		name := fields[2]
		if strings.HasPrefix(name, "loop") || strings.HasPrefix(name, "ram") || strings.HasPrefix(name, "zram") {
			continue
		}
		if isPartitionName(name) {
			continue
		}
		readSectors += parseU64(fields[5])
		writeSectors += parseU64(fields[9])
		found = true
	}
	return readSectors, writeSectors, found
}

func isPartitionName(name string) bool {
	if strings.HasPrefix(name, "dm-") || strings.HasPrefix(name, "md") {
		return false
	}
	if strings.HasPrefix(name, "nvme") {
		return strings.Contains(name, "p") && strings.LastIndex(name, "p") > strings.Index(name, "n")
	}
	if len(name) >= 3 && (strings.HasPrefix(name, "sd") || strings.HasPrefix(name, "vd") || strings.HasPrefix(name, "xvd") || strings.HasPrefix(name, "hd")) {
		last := name[len(name)-1]
		return last >= '0' && last <= '9'
	}
	return false
}

func parseDFSection(body string) []DiskMount {
	mounts := make([]DiskMount, 0)
	lines := nonEmptyLines(body)
	if len(lines) < 2 {
		return mounts
	}
	hasTypeCol := strings.Contains(strings.ToLower(lines[0]), "type")
	seenMP := make(map[string]bool)

	for _, line := range lines[1:] {
		fields := strings.Fields(line)
		var (
			dev, fsType, mp     string
			totKB, usedKB, avKB int64
		)
		if hasTypeCol && len(fields) >= 7 {
			dev = fields[0]
			fsType = fields[1]
			totKB, _ = strconv.ParseInt(fields[2], 10, 64)
			usedKB, _ = strconv.ParseInt(fields[3], 10, 64)
			avKB, _ = strconv.ParseInt(fields[4], 10, 64)
			mp = strings.Join(fields[6:], " ")
		} else if len(fields) >= 6 {
			dev = fields[0]
			totKB, _ = strconv.ParseInt(fields[1], 10, 64)
			usedKB, _ = strconv.ParseInt(fields[2], 10, 64)
			avKB, _ = strconv.ParseInt(fields[3], 10, 64)
			mp = strings.Join(fields[5:], " ")
		} else {
			continue
		}
		if seenMP[mp] || !ShouldDisplayDiskMount(dev, mp, fsType) || totKB <= 0 {
			continue
		}
		seenMP[mp] = true
		totB := totKB * 1024
		usedB := usedKB * 1024
		avB := avKB * 1024
		pct := clampPct(float64(usedB) * 100.0 / float64(totB))
		mounts = append(mounts, DiskMount{
			Device:       dev,
			MountPoint:   mp,
			FSType:       fsType,
			TotalBytes:   totB,
			UsedBytes:    usedB,
			AvailBytes:   avB,
			UsagePercent: pct,
		})
	}
	return mounts
}

func parseGPUSection(body string) GPUStats {
	lines := nonEmptyLines(body)
	if len(lines) == 0 || strings.TrimSpace(lines[0]) == "UNSUPPORTED" {
		return GPUStats{Supported: false, Devices: []GPUDevice{}}
	}
	devs := make([]GPUDevice, 0, len(lines))
	for _, line := range lines {
		parts := strings.Split(line, ",")
		if len(parts) < 5 {
			continue
		}
		idx, _ := strconv.Atoi(strings.TrimSpace(parts[0]))
		name := strings.TrimSpace(parts[1])
		util, _ := strconv.ParseFloat(strings.TrimSpace(parts[2]), 64)
		memUsedMB, _ := strconv.ParseFloat(strings.TrimSpace(parts[3]), 64)
		memTotMB, _ := strconv.ParseFloat(strings.TrimSpace(parts[4]), 64)
		dev := GPUDevice{
			Index:              idx,
			Name:               name,
			UtilizationPercent: clampPct(util),
			MemoryUsedBytes:    int64(memUsedMB * 1024 * 1024),
			MemoryTotalBytes:   int64(memTotMB * 1024 * 1024),
		}
		if len(parts) > 5 {
			if temp, err := strconv.ParseFloat(strings.TrimSpace(parts[5]), 64); err == nil {
				dev.TemperatureC = &temp
			}
		}
		if len(parts) > 6 {
			if pw, err := strconv.ParseFloat(strings.TrimSpace(parts[6]), 64); err == nil && pw >= 0 {
				dev.PowerWatts = &pw
			}
		}
		devs = append(devs, dev)
	}
	return GPUStats{Supported: len(devs) > 0, Devices: devs}
}

func parseTopSection(body string, memTotalBytes int64, cpuTotalDelta uint64, prev *Baseline) ([]ProcessItem, []ProcessItem, map[int]uint64) {
	topCPU := make([]ProcessItem, 0, 5)
	topMem := make([]ProcessItem, 0, 5)
	ticks := make(map[int]uint64)

	lines := nonEmptyLines(body)
	if len(lines) == 0 {
		return topCPU, topMem, ticks
	}
	mode := "ps"
	start := 0
	if strings.HasPrefix(lines[0], "MODE=") {
		mode = strings.TrimPrefix(lines[0], "MODE=")
		start = 1
	}

	if mode == "proc" {
		all := make([]ProcessItem, 0, len(lines))
		for _, line := range lines[start:] {
			item, pTicks, ok := parseProcRow(line, memTotalBytes, cpuTotalDelta, prev)
			if !ok || item.PID <= 1 {
				continue
			}
			ticks[item.PID] = pTicks
			all = append(all, item)
		}
		byCPU := append([]ProcessItem(nil), all...)
		sort.Slice(byCPU, func(i, j int) bool { return byCPU[i].CPUPercent > byCPU[j].CPUPercent })
		if len(byCPU) > 5 {
			byCPU = byCPU[:5]
		}
		byMem := append([]ProcessItem(nil), all...)
		sort.Slice(byMem, func(i, j int) bool { return byMem[i].RSSBytes > byMem[j].RSSBytes })
		if len(byMem) > 5 {
			byMem = byMem[:5]
		}
		return byCPU, byMem, ticks
	}

	for _, line := range lines[start:] {
		parts := strings.Split(line, "\t")
		if len(parts) < 9 {
			continue
		}
		tag := parts[0]
		pid, err := strconv.Atoi(strings.TrimSpace(parts[1]))
		if err != nil || pid <= 1 {
			continue
		}
		ppid, _ := strconv.Atoi(strings.TrimSpace(parts[2]))
		cpuPct, _ := strconv.ParseFloat(strings.TrimSpace(parts[5]), 64)
		memPct, _ := strconv.ParseFloat(strings.TrimSpace(parts[6]), 64)
		rssKB, _ := strconv.ParseInt(strings.TrimSpace(parts[7]), 10, 64)
		item := ProcessItem{
			PID:        pid,
			PPID:       ppid,
			User:       strings.TrimSpace(parts[3]),
			Stat:       strings.TrimSpace(parts[4]),
			CPUPercent: math.Max(0, cpuPct),
			MemPercent: math.Max(0, memPct),
			RSSBytes:   rssKB * 1024,
			Command:    strings.TrimSpace(parts[8]),
		}
		if tag == "CPU" {
			topCPU = append(topCPU, item)
		} else if tag == "MEM" {
			topMem = append(topMem, item)
		}
	}
	return topCPU, topMem, ticks
}

func parsePSFullRow(line string) (ProcessItem, bool) {
	fields := strings.Fields(line)
	if len(fields) < 9 {
		return ProcessItem{}, false
	}
	pid, err := strconv.Atoi(fields[0])
	if err != nil || pid <= 1 {
		return ProcessItem{}, false
	}
	ppid, _ := strconv.Atoi(fields[1])
	cpuPct, _ := strconv.ParseFloat(fields[4], 64)
	memPct, _ := strconv.ParseFloat(fields[5], 64)
	rssKB, _ := strconv.ParseInt(fields[6], 10, 64)
	return ProcessItem{
		PID:        pid,
		PPID:       ppid,
		User:       fields[2],
		Stat:       fields[3],
		CPUPercent: math.Max(0, cpuPct),
		MemPercent: math.Max(0, memPct),
		RSSBytes:   rssKB * 1024,
		StartTime:  fields[7],
		Command:    strings.Join(fields[8:], " "),
	}, true
}

func parseProcRow(line string, memTotalBytes int64, cpuTotalDelta uint64, prev *Baseline) (ProcessItem, uint64, bool) {
	parts := strings.SplitN(line, "\t", 5)
	if len(parts) < 4 {
		return ProcessItem{}, 0, false
	}
	pid, err := strconv.Atoi(strings.TrimSpace(parts[0]))
	if err != nil || pid <= 1 {
		return ProcessItem{}, 0, false
	}
	uid := strings.TrimSpace(parts[1])
	rssKB, _ := strconv.ParseInt(strings.TrimSpace(parts[2]), 10, 64)
	statRaw := parts[3]
	cmd := ""
	if len(parts) >= 5 {
		cmd = strings.TrimSpace(parts[4])
	}

	lp := strings.IndexByte(statRaw, '(')
	rp := strings.LastIndexByte(statRaw, ')')
	if lp < 0 || rp <= lp || rp+2 >= len(statRaw) {
		return ProcessItem{}, 0, false
	}
	comm := statRaw[lp+1 : rp]
	after := strings.Fields(statRaw[rp+1:])
	if len(after) < 13 {
		return ProcessItem{}, 0, false
	}
	state := after[0]
	ppid, _ := strconv.Atoi(after[1])
	utime := parseU64(after[11])
	stime := parseU64(after[12])
	pTicks := utime + stime

	var cpuPct float64
	if prev != nil && cpuTotalDelta > 0 {
		if prevTicks, existed := prev.ProcTicksByPID[pid]; existed && pTicks >= prevTicks {
			cpuPct = float64(pTicks-prevTicks) * 100.0 / float64(cpuTotalDelta)
		}
	}
	rssBytes := rssKB * 1024
	var memPct float64
	if memTotalBytes > 0 {
		memPct = float64(rssBytes) * 100.0 / float64(memTotalBytes)
	}
	if cmd == "" {
		cmd = "[" + comm + "]"
	}
	return ProcessItem{
		PID:        pid,
		PPID:       ppid,
		User:       uid,
		Stat:       state,
		CPUPercent: math.Max(0, math.Round(cpuPct*10)/10),
		MemPercent: math.Max(0, math.Round(memPct*10)/10),
		RSSBytes:   rssBytes,
		Command:    cmd,
	}, pTicks, true
}

func nonEmptyLines(s string) []string {
	raw := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	out := make([]string, 0, len(raw))
	for _, l := range raw {
		if strings.TrimSpace(l) != "" {
			out = append(out, l)
		}
	}
	return out
}

func parseU64(s string) uint64 {
	v, _ := strconv.ParseUint(strings.TrimSpace(s), 10, 64)
	return v
}

func clampPct(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
		return 0
	}
	if v > 100 {
		return 100
	}
	return math.Round(v*10) / 10
}
