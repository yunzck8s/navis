package monitor

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

func TestBuildProbeDynamicPruningAndZeroRemoteFiles(t *testing.T) {
	cmd, script := BuildProbe([]string{"time", "cpu", "mem"})
	if !strings.Contains(cmd, "/bin/sh -s --") {
		t.Fatalf("expected stdin POSIX sh invocation, got %q", cmd)
	}
	if !strings.Contains(script, "bounded()") {
		t.Fatal("expected bounded() watchdog helper in probe script")
	}
	if !strings.Contains(script, "===XTMON:cpu===") || !strings.Contains(script, "===XTMON:mem===") {
		t.Fatal("expected requested cpu and mem sections")
	}
	if strings.Contains(script, "===XTMON:gpu===") || strings.Contains(script, "===XTMON:df===") {
		t.Fatal("unrequested sections (gpu, df) should be pruned from script")
	}

	// Verify ZERO remote file writes in full script (only /dev/null or fd redirections).
	_, fullScript := BuildProbe(AllProbeSections)
	inAwk := false
	for _, line := range strings.Split(fullScript, "\n") {
		trim := strings.TrimSpace(line)
		if strings.HasPrefix(trim, "#") {
			continue
		}
		if strings.Contains(trim, "mktemp") || strings.Contains(trim, "/tmp/") {
			t.Fatalf("probe script must not create remote files, found: %s", line)
		}
		if strings.Contains(trim, "awk '") {
			inAwk = true
			continue
		}
		if inAwk {
			if trim == "'" || strings.HasSuffix(trim, "'") {
				inAwk = false
			}
			continue
		}
		// Reject any ">" redirect that is not >/dev/null, 2>/dev/null, or 2>&1.
		idx := 0
		for {
			pos := strings.IndexByte(trim[idx:], '>')
			if pos < 0 {
				break
			}
			abs := idx + pos
			rest := strings.TrimSpace(trim[abs+1:])
			if !strings.HasPrefix(rest, "/dev/null") && !strings.HasPrefix(rest, "&1") && !strings.HasPrefix(rest, "&2") {
				t.Fatalf("unexpected shell output redirection in probe script: %s", line)
			}
			idx = abs + 1
		}
	}
}

func TestParseXtmonOutputFullLinuxAndFilters(t *testing.T) {
	sample1 := `===XTMON:time===
1700000000
UTC
===XTMON:os===
HOSTNAME=prod-web-01
KERNEL=6.8.0-45-generic
ARCH=x86_64
UPTIME=86400.50 172800.00
LOADAVG=1.25 0.90 0.75 2/410 12345
CORES=2
IPS=10.0.1.15 127.0.0.1
OSR_PRETTY_NAME="Ubuntu 24.04.1 LTS"
OSR_VERSION_ID="24.04"
===XTMON:cpu===
cpu  1000 0 500 8000 500 0 0 0 0 0
cpu0 500 0 250 4000 250 0 0 0 0 0
cpu1 500 0 250 4000 250 0 0 0 0 0
===XTMON:mem===
MemTotal:       16384000 kB
MemFree:         2048000 kB
MemAvailable:    8192000 kB
Buffers:          512000 kB
Cached:          4096000 kB
SReclaimable:     512000 kB
SwapTotal:       4096000 kB
SwapFree:        3072000 kB
===XTMON:net===
Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 9999999   100 0 0 0 0 0 0 9999999 100 0 0 0 0 0 0
docker0: 500000    50 0 0 0 0 0 0  500000  50 0 0 0 0 0 0
veth91a: 400000    40 0 0 0 0 0 0  400000  40 0 0 0 0 0 0
br-1234: 300000    30 0 0 0 0 0 0  300000  30 0 0 0 0 0 0
  cni0: 200000    20 0 0 0 0 0 0  200000  20 0 0 0 0 0 0
flannel.1: 100000  10 0 0 0 0 0 0  100000  10 0 0 0 0 0 0
cali99: 100000    10 0 0 0 0 0 0  100000  10 0 0 0 0 0 0
kube-ipvs0: 10000  1 0 0 0 0 0 0   10000   1 0 0 0 0 0 0
  eth0: 1000000  1000 0 0 0 0 0 0 2000000 2000 0 0 0 0 0 0
===XTMON:diskio===
   8       0 sda 100 0 2000 10 200 0 4000 20 0 0 0
   8       1 sda1 100 0 2000 10 200 0 4000 20 0 0 0
   7       0 loop0 50 0 1000 5 0 0 0 0 0 0 0
===XTMON:df===
Filesystem     Type     1024-blocks      Used Available Capacity Mounted on
/dev/sda1      ext4       104857600  52428800  52428800      50% /
/dev/nvme0n1   xfs        209715200  20971520 188743680      10% /data
tmpfs          tmpfs        8192000      1024   8190976       1% /run
overlay        overlay    104857600  52428800  52428800      50% /var/lib/docker/overlay2/abc/merged
/dev/sda2      vfat          524288     10240    514048       2% /boot/efi
/dev/loop0     squashfs      131072    131072         0     100% /snap/core22/1
nfs:/export    nfs4       524288000 104857600 419430400      20% /mnt/nfs
/dev/sdb1      ext4       104857600  10485760  94371840      10% /var/lib/kubelet/pods/x
===XTMON:psum===
142 3
===XTMON:top===
MODE=ps
CPU	1	0	root	Ss	0.5	0.1	4096	/sbin/init
CPU	200	1	www	R	45.2	12.3	262144	nginx: worker process
MEM	300	1	postgres	S	5.1	35.0	1048576	postgres: main
===XTMON:gpu===
0, NVIDIA L4, 42, 4096, 24576, 58, 48.5
===XTMON:END===
`
	t0 := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	snap1, base1 := ParseXtmonOutput("h1", sample1, 25, t0, nil)

	if snap1.System == nil || snap1.System.Hostname != "prod-web-01" || snap1.System.LoadAvg1 != 1.25 || snap1.System.LoadAvg15 != 0.75 || snap1.System.CPUCores != 2 {
		t.Fatalf("unexpected system info: %+v", snap1.System)
	}
	if len(snap1.System.IPAddresses) != 1 || snap1.System.IPAddresses[0] != "10.0.1.15" {
		t.Fatalf("expected non-loopback IP only, got %v", snap1.System.IPAddresses)
	}
	if snap1.Memory == nil || snap1.Memory.SwapTotalBytes != 4096000*1024 || snap1.Memory.SwapUsedBytes != 1024000*1024 || snap1.Memory.SwapUsagePercent != 25 {
		t.Fatalf("unexpected memory/swap stats: %+v", snap1.Memory)
	}
	if snap1.Network == nil || len(snap1.Network.Interfaces) != 1 || snap1.Network.Interfaces[0].Name != "eth0" {
		t.Fatalf("expected only physical eth0 after virtual NIC filter, got %+v", snap1.Network)
	}
	if snap1.Disk == nil || len(snap1.Disk.Mounts) != 2 {
		t.Fatalf("expected exactly 2 real mounts (/ and /data), got %+v", snap1.Disk)
	}
	if snap1.GPU == nil || !snap1.GPU.Supported || len(snap1.GPU.Devices) != 1 || snap1.GPU.Devices[0].Name != "NVIDIA L4" {
		t.Fatalf("unexpected GPU stats: %+v", snap1.GPU)
	}
	if snap1.Processes == nil || snap1.Processes.Total != 142 || snap1.Processes.Running != 3 {
		t.Fatalf("unexpected psum: %+v", snap1.Processes)
	}
	// PID 1 must be filtered from top processes.
	for _, p := range snap1.CPU.TopProcesses {
		if p.PID <= 1 {
			t.Fatalf("PID <= 1 leaked into top processes: %+v", p)
		}
	}

	// Second sample 2 seconds later to verify CPU%, NIC B/s, Disk B/s deltas.
	sample2 := `===XTMON:cpu===
cpu  1600 0 600 8300 500 0 0 0 0 0
cpu0 900 0 300 4100 250 0 0 0 0 0
cpu1 700 0 300 4200 250 0 0 0 0 0
===XTMON:net===
  eth0: 1200000 1200 0 0 0 0 0 0 2400000 2400 0 0 0 0 0 0
===XTMON:diskio===
   8       0 sda 120 0 2400 12 220 0 4800 24 0 0 0
===XTMON:gpu===
UNSUPPORTED
===XTMON:END===
`
	snap2, _ := ParseXtmonOutput("h1", sample2, 18, t0.Add(2*time.Second), base1)
	// Delta CPU: total = (1600+600+8300+500) - (1000+500+8000+500) = 11000 - 10000 = 1000; busy = 700 -> 70.0%
	if snap2.CPU == nil || snap2.CPU.UsagePercent != 70.0 {
		t.Fatalf("expected 70.0%% delta CPU, got %+v", snap2.CPU)
	}
	if len(snap2.CPU.PerCorePercent) != 2 || snap2.CPU.PerCorePercent[0] != 81.8 && snap2.CPU.PerCorePercent[0] <= 0 {
		t.Fatalf("expected positive per-core CPU%%, got %v", snap2.CPU.PerCorePercent)
	}
	// NIC delta: rx +200000 / 2s = 100000 B/s, tx +400000 / 2s = 200000 B/s.
	if snap2.Network.RxBps != 100000 || snap2.Network.TxBps != 200000 {
		t.Fatalf("unexpected NIC throughput: rx=%d tx=%d", snap2.Network.RxBps, snap2.Network.TxBps)
	}
	// Disk delta: read +400 sectors * 512 / 2s = 102400 B/s, write +800 * 512 / 2s = 204800 B/s.
	if snap2.Disk.ReadBps != 102400 || snap2.Disk.WriteBps != 204800 {
		t.Fatalf("unexpected disk IO throughput: read=%d write=%d", snap2.Disk.ReadBps, snap2.Disk.WriteBps)
	}
	if snap2.GPU == nil || snap2.GPU.Supported {
		t.Fatalf("expected GPU unsupported=false, got %+v", snap2.GPU)
	}
}

func TestVirtualNICAndMountFiltersCoverage(t *testing.T) {
	filteredNICs := []string{
		"lo", "docker0", "vethabc123", "br-9a8b7c", "virbr0", "cni0",
		"flannel.1", "cali1234", "tunl0", "kube-ipvs0", "cilium_host",
		"lxcbr0", "lxdbr0", "podman0", "tailscale0", "wg0", "tun0",
		"tap0", "dummy0", "sit0", "ip6tnl0", "gre0", "vxlan.calico", "weave",
	}
	for _, nic := range filteredNICs {
		if !IsVirtualOrContainerNIC(nic) {
			t.Errorf("expected virtual/container NIC %q to be filtered", nic)
		}
	}
	for _, phys := range []string{"eth0", "ens192", "enp3s0", "eno1", "bond0"} {
		if IsVirtualOrContainerNIC(phys) {
			t.Errorf("expected physical NIC %q NOT to be filtered", phys)
		}
	}
}

func TestBusyBoxProcFallbackParsingAndPIDFilter(t *testing.T) {
	raw1 := `===XTMON:cpu===
cpu 1000 0 500 8500 0 0 0 0
===XTMON:mem===
MemTotal: 1024000 kB
MemFree: 512000 kB
===XTMON:top===
MODE=proc
1	0	1024	1 (init) S 0 1 1 0 -1 4194560 0 0 0 0 100 50 0 0 20 0 1 0 1	/sbin/init
42	1000	102400	42 (busy-app) R 1 42 42 0 -1 0 0 0 0 0 200 100 0 0 20 0 1 0 10	/usr/bin/busy-app --serve
===XTMON:ps===
MODE=proc
1	0	1024	1 (init) S 0 1 1 0 -1 4194560 0 0 0 0 100 50 0 0 20 0 1 0 1	/sbin/init
42	1000	102400	42 (busy-app) R 1 42 42 0 -1 0 0 0 0 0 200 100 0 0 20 0 1 0 10	/usr/bin/busy-app --serve
===XTMON:END===
`
	t0 := time.Now().UTC()
	_, base1 := ParseXtmonOutput("alpine", raw1, 10, t0, nil)

	raw2 := `===XTMON:cpu===
cpu 1400 0 600 9000 0 0 0 0
===XTMON:top===
MODE=proc
42	1000	102400	42 (busy-app) R 1 42 42 0 -1 0 0 0 0 0 400 200 0 0 20 0 1 0 10	/usr/bin/busy-app --serve
===XTMON:END===
`
	snap2, _ := ParseXtmonOutput("alpine", raw2, 10, t0.Add(time.Second), base1)
	if len(snap2.CPU.TopProcesses) != 1 || snap2.CPU.TopProcesses[0].PID != 42 || snap2.CPU.TopProcesses[0].CPUPercent != 30.0 {
		t.Fatalf("expected BusyBox delta PID 42 at 30%% CPU, got %+v", snap2.CPU.TopProcesses)
	}

	procs := ParseProcessList(raw1, 0)
	if len(procs) != 1 || procs[0].PID != 42 {
		t.Fatalf("ParseProcessList must exclude PID 1, got %+v", procs)
	}
}

func TestComputeNextIntervalDutyCycleGuard(t *testing.T) {
	// Fast probe (50ms): 50ms*9 = 450ms < 5s -> stays 5s.
	if got := ComputeNextInterval(5*time.Second, 1, 50*time.Millisecond); got != 5*time.Second {
		t.Fatalf("got %v, want 5s", got)
	}
	// Slow probe (2s): 2s*9 = 18s > 5s -> enforces <=10% duty cycle (18s).
	if got := ComputeNextInterval(5*time.Second, 1, 2*time.Second); got != 18*time.Second {
		t.Fatalf("got %v, want 18s", got)
	}
	// Extreme slow probe (1m): capped at MaxDutyCycleWait (5m).
	if got := ComputeNextInterval(5*time.Second, 1, time.Minute); got != MaxDutyCycleWait {
		t.Fatalf("got %v, want %v", got, MaxDutyCycleWait)
	}
	// High-CPU multiplier 4x with fast probe -> 20s.
	if got := ComputeNextInterval(5*time.Second, 4, 20*time.Millisecond); got != 20*time.Second {
		t.Fatalf("got %v, want 20s", got)
	}
}

type fakeProbeRunner struct {
	fn func(ctx context.Context, hostID, cmd, script string) (string, error)
}

func (f *fakeProbeRunner) RunProbe(ctx context.Context, hostID, cmd, script string) (string, error) {
	return f.fn(ctx, hostID, cmd, script)
}

func TestSchedulerSelfProtectionGuards(t *testing.T) {
	t.Run("FirstSample200msCPUAndHighCPUBackoff", func(t *testing.T) {
		var tick atomic.Int64
		runner := &fakeProbeRunner{
			fn: func(_ context.Context, _, _, _ string) (string, error) {
				n := tick.Add(1)
				// Each sample adds +900 busy and +100 idle -> 90% CPU (>= 85% threshold).
				user := n * 900
				idle := n * 100
				return fmt.Sprintf("===XTMON:cpu===\ncpu %d 0 0 %d 0 0 0 0\n===XTMON:END===\n", user, idle), nil
			},
		}

		sched := NewScheduler(runner, SchedulerOptions{
			BaseInterval:    15 * time.Millisecond,
			MinBaseInterval: 10 * time.Millisecond,
			FirstCPUDelay:   10 * time.Millisecond,
			TypingQuiet:     40 * time.Millisecond,
		})
		defer sched.Close()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		var (
			mu         sync.Mutex
			snapshots  []Snapshot
			throttled2 bool
		)
		done := make(chan struct{})
		go func() {
			defer close(done)
			_ = sched.HandleSubscribe(ctx, "req-1", "h1", []string{"cpu"}, 15, func(f types.WsServerFrame) {
				mu.Lock()
				defer mu.Unlock()
				if f.Op == "monitor.data" {
					var s Snapshot
					if err := json.Unmarshal(f.Payload, &s); err == nil {
						snapshots = append(snapshots, s)
					}
				}
				if f.Op == "monitor.status" && f.ThrottleMultiplier >= 2 {
					throttled2 = true
				}
			})
		}()

		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			mu.Lock()
			ok := len(snapshots) >= 2 && throttled2
			mu.Unlock()
			if ok {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		cancel()
		<-done

		mu.Lock()
		defer mu.Unlock()
		if len(snapshots) < 2 || snapshots[1].CPU == nil || snapshots[1].CPU.UsagePercent < 85 {
			t.Fatalf("expected 2nd (first-sample CPU follow-up) snapshot >=85%% CPU, got %+v", snapshots)
		}
		if !throttled2 {
			t.Fatal("expected high-CPU adaptive backoff to emit ThrottleMultiplier >= 2")
		}
	})

	t.Run("FailureBackoffAndResetPlusTypingQuiet", func(t *testing.T) {
		var shouldFail atomic.Bool
		shouldFail.Store(true)
		var probeCalls atomic.Int32

		runner := &fakeProbeRunner{
			fn: func(_ context.Context, _, _, _ string) (string, error) {
				probeCalls.Add(1)
				if shouldFail.Load() {
					return "", errors.New("temporary ssh hiccup")
				}
				return "===XTMON:cpu===\ncpu 100 0 0 900 0 0 0 0\n===XTMON:END===\n", nil
			},
		}

		sched := NewScheduler(runner, SchedulerOptions{
			BaseInterval:    10 * time.Millisecond,
			MinBaseInterval: 5 * time.Millisecond,
			FirstCPUDelay:   5 * time.Millisecond,
			TypingQuiet:     80 * time.Millisecond,
		})
		defer sched.Close()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		pausedCh := make(chan struct{}, 1)
		recoveredCh := make(chan struct{}, 1)
		done := make(chan struct{})
		go func() {
			defer close(done)
			_ = sched.HandleSubscribe(ctx, "req-2", "h2", []string{"cpu"}, 10, func(f types.WsServerFrame) {
				if f.Op == "monitor.status" && f.State == "paused_backoff" {
					select {
					case pausedCh <- struct{}{}:
					default:
					}
				}
				if f.Op == "monitor.data" {
					select {
					case recoveredCh <- struct{}{}:
					default:
					}
				}
			})
		}()

		select {
		case <-pausedCh:
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for paused_backoff after consecutive probe errors")
		}

		// Recovery via HandleResetBackoff + verify typing quiet delays immediate probe.
		shouldFail.Store(false)
		sched.NotifyUserTyping("h2")
		beforeReset := time.Now()
		_ = sched.HandleResetBackoff(context.Background(), "h2")

		select {
		case <-recoveredCh:
			if elapsed := time.Since(beforeReset); elapsed < 50*time.Millisecond {
				t.Fatalf("expected typing quiet delay (~80ms) before resumed probe, got %v", elapsed)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for monitor recovery after HandleResetBackoff")
		}
		cancel()
		<-done
	})

	t.Run("ExecRejectedTransitionsToUnavailable", func(t *testing.T) {
		runner := &fakeProbeRunner{
			fn: func(_ context.Context, _, _, _ string) (string, error) {
				return "", types.NewError(types.ErrCodeExecRejected, "exec prohibited")
			},
		}
		sched := NewScheduler(runner, SchedulerOptions{
			BaseInterval:    10 * time.Millisecond,
			MinBaseInterval: 5 * time.Millisecond,
		})
		defer sched.Close()

		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()

		unavailCh := make(chan struct{}, 1)
		done := make(chan struct{})
		go func() {
			defer close(done)
			_ = sched.HandleSubscribe(ctx, "req-3", "h3", []string{"cpu"}, 10, func(f types.WsServerFrame) {
				if f.Op == "monitor.status" && f.State == "unavailable" {
					select {
					case unavailCh <- struct{}{}:
					default:
					}
				}
			})
		}()

		select {
		case <-unavailCh:
		case <-time.After(2 * time.Second):
			t.Fatal("expected unavailable status when remote host rejects exec")
		}
		cancel()
		<-done
	})
}

func TestProcessManagerGuardrails(t *testing.T) {
	var lastCmd string
	runner := &fakeProbeRunner{
		fn: func(_ context.Context, _, cmd, _ string) (string, error) {
			lastCmd = cmd
			if strings.Contains(cmd, "/bin/sh") {
				return "===XTMON:ps===\nMODE=ps\n1 0 root Ss 0.1 0.1 2048 00:00 /sbin/init\n420 1 app S 2.5 4.0 65536 01:23 /usr/bin/node server.js\n===XTMON:END===\n", nil
			}
			return "", nil
		},
	}

	pm := NewProcessManager(runner)
	procs, err := pm.ListProcesses(context.Background(), "h1")
	if err != nil {
		t.Fatalf("ListProcesses failed: %v", err)
	}
	if len(procs) != 1 || procs[0].PID != 420 {
		t.Fatalf("expected only PID 420 (PID 1 excluded), got %+v", procs)
	}

	// Hard guardrail: PID <= 1 MUST be rejected with INVALID (400).
	for _, badPID := range []int{1, 0, -1, -99} {
		err := pm.SignalProcess(context.Background(), "h1", badPID, "TERM", false)
		se, ok := types.AsError(err)
		if !ok || se.Code != types.ErrCodeInvalid || se.HTTPStatus != 400 {
			t.Fatalf("pid=%d expected 400 INVALID, got %v", badPID, err)
		}
	}

	// Hard guardrail: only TERM/SIGTERM and KILL/SIGKILL allowed.
	for _, badSig := range []string{"HUP", "SIGHUP", "INT", "SIGINT", "9", "STOP", "TERM; rm -rf /"} {
		err := pm.SignalProcess(context.Background(), "h1", 420, badSig, false)
		se, ok := types.AsError(err)
		if !ok || se.Code != types.ErrCodeInvalid || se.HTTPStatus != 400 {
			t.Fatalf("signal=%q expected 400 INVALID, got %v", badSig, err)
		}
	}

	// Allowed signals execute cleanly.
	if err := pm.SignalProcess(context.Background(), "h1", 420, "SIGTERM", false); err != nil {
		t.Fatalf("SIGTERM failed: %v", err)
	}
	if lastCmd != "kill -s TERM -- 420" {
		t.Fatalf("unexpected kill command: %q", lastCmd)
	}
	if err := pm.SignalProcess(context.Background(), "h1", 420, "KILL", true); err != nil {
		t.Fatalf("sudo KILL failed: %v", err)
	}
	if lastCmd != "sudo -n kill -s KILL -- 420" {
		t.Fatalf("unexpected sudo kill command: %q", lastCmd)
	}
}
