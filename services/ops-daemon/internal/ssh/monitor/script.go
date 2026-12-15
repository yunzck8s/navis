package monitor

import (
	"fmt"
	"strings"
)

// AllProbeSections enumerates the canonical XTMON/1 probe section identifiers.
var AllProbeSections = []string{
	"time", "os", "cpu", "mem", "net", "diskio", "df", "psum", "top", "ps", "gpu",
}

// SectionsForUICards maps frontend card keys (system, cpu, memory, network, disk,
// gpu, processes) to the minimal XTMON/1 probe section list.
func SectionsForUICards(cards []string) []string {
	if len(cards) == 0 {
		return []string{"time", "os", "cpu", "mem", "net", "diskio", "df", "top", "gpu"}
	}
	want := map[string]bool{"time": true}
	for _, c := range cards {
		switch strings.ToLower(strings.TrimSpace(c)) {
		case "system", "os":
			want["os"] = true
		case "cpu":
			want["cpu"] = true
			want["top"] = true
		case "memory", "mem":
			want["mem"] = true
			want["top"] = true
		case "network", "net":
			want["net"] = true
		case "disk":
			want["diskio"] = true
			want["df"] = true
		case "gpu":
			want["gpu"] = true
		case "processes", "psum", "top":
			want["psum"] = true
			want["top"] = true
		case "ps":
			want["ps"] = true
		}
	}
	out := make([]string, 0, len(want))
	for _, sec := range AllProbeSections {
		if want[sec] {
			out = append(out, sec)
		}
	}
	return out
}

// BuildProbe builds the read-only POSIX /bin/sh command line and pruned stdin script
// for the requested XTMON/1 sections. Zero files are created or modified on the target.
func BuildProbe(sections []string) (string, string) {
	want := make(map[string]bool, len(sections)+1)
	want["time"] = true
	for _, s := range sections {
		s = strings.ToLower(strings.TrimSpace(s))
		if s != "" {
			want[s] = true
		}
	}

	var ordered []string
	for _, sec := range AllProbeSections {
		if want[sec] {
			ordered = append(ordered, sec)
		}
	}

	var b strings.Builder
	b.WriteString(xtmonHeader)
	for _, sec := range ordered {
		if block, ok := xtmonSectionBlocks[sec]; ok {
			b.WriteString("\n# @xtmon ")
			b.WriteString(sec)
			b.WriteString("\n")
			b.WriteString(block)
		}
	}
	b.WriteString("\nprintf '===XTMON:END===\\n'\n")

	arg := strings.Join(ordered, " ")
	cmd := fmt.Sprintf("/bin/sh -s -- '%s'", arg)
	return cmd, b.String()
}

// xtmonHeader defines the read-only POSIX preamble and 3-second bounded() watchdog.
const xtmonHeader = `#!/bin/sh
# XTMON/1 read-only agentless collector (zero remote file drops)
LC_ALL=C
export LC_ALL
SECTIONS=" ${1:-} "

has_sec() {
	case "$SECTIONS" in
		*" $1 "*) return 0 ;;
		*) return 1 ;;
	esac
}

bounded() {
	if command -v timeout >/dev/null 2>&1; then
		timeout -k 1 3 "$@" 2>/dev/null
		return $?
	fi
	"$@" 2>/dev/null &
	_pid=$!
	(
		sleep 3
		kill -TERM "$_pid" 2>/dev/null
		sleep 1
		kill -KILL "$_pid" 2>/dev/null
	) &
	_wd=$!
	wait "$_pid" 2>/dev/null
	_rc=$?
	kill "$_wd" 2>/dev/null
	wait "$_wd" 2>/dev/null
	return $_rc
}
`

var xtmonSectionBlocks = map[string]string{
	"time": `if has_sec time; then
	printf '===XTMON:time===\n'
	date -u +%s 2>/dev/null || echo 0
	date +%Z 2>/dev/null || echo UTC
fi
`,
	"os": `if has_sec os; then
	printf '===XTMON:os===\n'
	printf 'HOSTNAME=%s\n' "$(hostname 2>/dev/null || uname -n 2>/dev/null)"
	printf 'KERNEL=%s\n' "$(uname -r 2>/dev/null)"
	printf 'ARCH=%s\n' "$(uname -m 2>/dev/null)"
	printf 'UPTIME=%s\n' "$(cat /proc/uptime 2>/dev/null)"
	printf 'LOADAVG=%s\n' "$(cat /proc/loadavg 2>/dev/null)"
	_cores=$(nproc 2>/dev/null || grep -c '^processor' /proc/cpuinfo 2>/dev/null || echo 0)
	printf 'CORES=%s\n' "$_cores"
	_ips=$(bounded ip -o -4 addr show 2>/dev/null | awk '$2!="lo"{sub(/\/.*/,"",$4); print $4}' | tr '\n' ' ')
	if [ -z "$_ips" ]; then
		_ips=$(hostname -I 2>/dev/null || true)
	fi
	printf 'IPS=%s\n' "$_ips"
	if [ -r /etc/os-release ]; then
		sed -n 's/^PRETTY_NAME=//p;s/^NAME=//p;s/^VERSION_ID=//p' /etc/os-release 2>/dev/null | head -n 6 | sed 's/^/OSR_/'
	fi
fi
`,
	"cpu": `if has_sec cpu; then
	printf '===XTMON:cpu===\n'
	head -c 2097152 /proc/stat 2>/dev/null | grep '^cpu'
fi
`,
	"mem": `if has_sec mem; then
	printf '===XTMON:mem===\n'
	grep -E '^(MemTotal|MemFree|MemAvailable|Buffers|Cached|SReclaimable|SwapTotal|SwapFree):' /proc/meminfo 2>/dev/null
fi
`,
	"net": `if has_sec net; then
	printf '===XTMON:net===\n'
	cat /proc/net/dev 2>/dev/null
fi
`,
	"diskio": `if has_sec diskio; then
	printf '===XTMON:diskio===\n'
	cat /proc/diskstats 2>/dev/null
fi
`,
	"df": `if has_sec df; then
	printf '===XTMON:df===\n'
	if ! bounded df -kP -T 2>/dev/null; then
		bounded df -kP 2>/dev/null || bounded df -k 2>/dev/null
	fi
fi
`,
	"psum": `if has_sec psum; then
	printf '===XTMON:psum===\n'
	_tot=0
	_run=0
	for _p in /proc/[0-9]*; do
		[ -r "$_p/stat" ] || continue
		_tot=$((_tot + 1))
		case "$(cat "$_p/stat" 2>/dev/null)" in
			*") R "*) _run=$((_run + 1)) ;;
		esac
	done
	printf '%s %s\n' "$_tot" "$_run"
fi
`,
	"top": `if has_sec top; then
	printf '===XTMON:top===\n'
	if command -v awk >/dev/null 2>&1 && ps -e -o pid=,ppid=,user=,stat=,pcpu=,pmem=,rss=,args= >/dev/null 2>&1; then
		printf 'MODE=ps\n'
		ps -e -o pid=,ppid=,user=,stat=,pcpu=,pmem=,rss=,args= 2>/dev/null | awk '
		$1+0 > 1 {
			n++
			pid[n]=$1; ppid[n]=$2; usr[n]=$3; st[n]=$4; cpu[n]=$5+0; mem[n]=$6+0; rss[n]=$7+0
			cmd=$0
			sub(/^[[:space:]]*[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+/,"",cmd)
			line[n]=pid[n] "\t" ppid[n] "\t" usr[n] "\t" st[n] "\t" $5 "\t" $6 "\t" rss[n] "\t" substr(cmd,1,200)
		}
		END {
			for (k=1; k<=5; k++) {
				best=0
				for (i=1; i<=n; i++) if (!cused[i] && (best==0 || cpu[i]>cpu[best])) best=i
				if (best>0) { cused[best]=1; print "CPU\t" line[best] }
			}
			for (k=1; k<=5; k++) {
				best=0
				for (i=1; i<=n; i++) if (!mused[i] && (best==0 || rss[i]>rss[best])) best=i
				if (best>0) { mused[best]=1; print "MEM\t" line[best] }
			}
		}'
	else
		printf 'MODE=proc\n'
		for _p in /proc/[0-9]*; do
			_pid=${_p#/proc/}
			[ "$_pid" -gt 1 ] 2>/dev/null || continue
			[ -r "$_p/stat" ] || continue
			_stat=$(cat "$_p/stat" 2>/dev/null) || continue
			_rss=$(awk '/^VmRSS:/{print $2; exit}' "$_p/status" 2>/dev/null || echo 0)
			_uid=$(awk '/^Uid:/{print $2; exit}' "$_p/status" 2>/dev/null || echo 0)
			_cmd=$(tr '\0' ' ' < "$_p/cmdline" 2>/dev/null | head -c 180)
			printf '%s\t%s\t%s\t%s\t%s\n' "$_pid" "$_uid" "${_rss:-0}" "$_stat" "$_cmd"
		done | head -n 64
	fi
fi
`,
	"ps": `if has_sec ps; then
	printf '===XTMON:ps===\n'
	if ps -e -o pid=,ppid=,user=,stat=,pcpu=,pmem=,rss=,etime=,args= >/dev/null 2>&1; then
		printf 'MODE=ps\n'
		ps -e -o pid=,ppid=,user=,stat=,pcpu=,pmem=,rss=,etime=,args= 2>/dev/null
	else
		printf 'MODE=proc\n'
		for _p in /proc/[0-9]*; do
			_pid=${_p#/proc/}
			[ "$_pid" -gt 1 ] 2>/dev/null || continue
			[ -r "$_p/stat" ] || continue
			_stat=$(cat "$_p/stat" 2>/dev/null) || continue
			_rss=$(awk '/^VmRSS:/{print $2; exit}' "$_p/status" 2>/dev/null || echo 0)
			_uid=$(awk '/^Uid:/{print $2; exit}' "$_p/status" 2>/dev/null || echo 0)
			_cmd=$(tr '\0' ' ' < "$_p/cmdline" 2>/dev/null | head -c 200)
			printf '%s\t%s\t%s\t%s\t%s\n' "$_pid" "$_uid" "${_rss:-0}" "$_stat" "$_cmd"
		done
	fi
fi
`,
	"gpu": `if has_sec gpu; then
	printf '===XTMON:gpu===\n'
	if command -v nvidia-smi >/dev/null 2>&1; then
		bounded nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw --format=csv,noheader,nounits || printf 'UNSUPPORTED\n'
	else
		printf 'UNSUPPORTED\n'
	fi
fi
`,
}
