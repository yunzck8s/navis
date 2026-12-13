# `navis-swift` (`navis-vm-darwin`)

macOS `Virtualization.framework` Micro-VM bridge for Navis Cowork, mirroring Claude Desktop's `@ant/claude-swift` architecture.

## Architecture

`navis-vm-darwin` is a lightweight Swift executable (`macOS 13+`, Apple Silicon & Intel) launched by Electron Main. It exposes a **user-private (`0600`, `getpeereid` UID-verified) Unix Domain Socket** speaking the exact `vmproto` wire protocol shared with `services/pkg/vmproto`, `services/cowork-svc`, and `services/guestd`:

- **Framing**: 4-byte big-endian `uint32` length prefix + UTF-8 JSON-RPC 2.0 payload (16 MiB max frame)
- **Bootloader**: `VZLinuxBootLoader` (`vmlinux` + `initrd-micro`)
- **3 Virtio Block Disks** (`VZVirtioBlockDeviceConfiguration`):
  1. `rootfs` (read-only raw ext4)
  2. `navis-bin` (read-only overlay disk with `navis-guestd`, `navis-fsguard`, `/opt/navis/cli-wrapper`)
  3. `sessiondata` (read-write ext4 disk labeled `navis-session`)
- **Host Folder Sharing**: `VZVirtioFileSystemDeviceConfiguration` (VirtioFS `VZMultipleDirectoryShare`, tag `navis-host`) with macOS system-path guard and dynamic `mountPath` (`ro` / `rw` / `rwd` / `off`)
- **Guest Control & Networking**: `VZVirtioSocketDeviceConfiguration` connecting to `navis-guestd` on vsock port `49152` and accepting `gvisor-tap-vsock` streams on port `49153`

## Supported `vmproto` RPC Methods

| Method | Handled By | Description |
| --- | --- | --- |
| `configure` | Host (`VMController`) | Validate disk paths & store VM configuration |
| `startVM` | Host (`VMController`) | Boot `VZVirtualMachine` & initiate vsock handshake |
| `stopVM` | Host (`VMController`) | Graceful `requestStop()` or forced `stop()` |
| `isRunning` | Host (`VMController`) | Return live `VZVirtualMachine.state` |
| `isGuestConnected` | Host (`VMController`) | Report whether vsock link to `navis-guestd` is up |
| `getHostMemory` | Host (`VMController`) | Report host physical memory |
| `mountPath` | Host + Guest | Update VirtioFS `VZMultipleDirectoryShare` & enforce `ro`/`rw`/`rwd`/`off` via `navis-fsguard` |
| `spawn`, `writeStdin`, `kill`, `isProcessRunning` | Guest (`navis-guestd`) | Process lifecycle & streaming `stdout`/`stderr`/`exit` events |
| `forwardPort`, `refreshProxy`, `installCACerts`, `syncTime` | Guest (`navis-guestd`) | Networking, proxy, enterprise root CA trust, and clock sync |

## Build & Codesign (macOS 13+)

`Virtualization.framework` requires the `com.apple.security.virtualization` entitlement on the compiled binary:

```bash
cd packages/navis-swift
swift build -c release

# Ad-hoc codesign for local development (or pass your Developer ID identity for distribution)
codesign --force --sign - \
  --entitlements Sources/NavisVMDarwin/Entitlements.plist \
  .build/release/navis-vm-darwin
```

## Run

```bash
.build/release/navis-vm-darwin --socket /tmp/navis-vm-darwin.sock
```

On startup, `navis-vm-darwin` writes a single JSON readiness line to `stdout`:

```json
{"socket":"/tmp/navis-vm-darwin.sock","pid":12345,"version":"0.1.0","protocol":"vmproto-jsonrpc2-be32"}
```
