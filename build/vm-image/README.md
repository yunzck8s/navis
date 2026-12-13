# Navis Cowork Micro-VM Image Pipeline

This directory builds the **4-disk Linux Micro-VM bundle** used by Navis Cowork on Windows (Hyper-V HCS v2 via `navis-cowork-svc`) and macOS (`Virtualization.framework` via `navis-vm-darwin`).

Everything is built **100% from open-source upstream components** (Debian `bookworm-slim`, Linux cloud kernel, `e2fsprogs`, `qemu-img`, `zstd`, and Navis's own Go daemons `navis-guestd` & `navis-fsguard`) with zero proprietary third-party VM artifacts.

## 4-Disk Micro-VM Topology

| Component | Mount / Role | Access | Format (Win x64 / macOS arm64) |
| --- | --- | --- | --- |
| `vmlinux` + `initrd-micro` | Direct Linux kernel boot (`VZLinuxBootLoader` / HCS `LinuxKernelDirect`) | Read-only | ELF / raw Image + gzip cpio |
| `rootfs` (`LABEL=navis-rootfs`) | Debian `bookworm-slim` runtime (`bash`, `git`, `ripgrep`, `fd`, `jq`, `python3` + docx/xlsx/pdf libs, `node` v22, `fuse3`, `tini`, `/sbin/navis-init`) | Read-only | `rootfs.x64.vhdx` / `rootfs.arm64.img` |
| `navis-bin` (`LABEL=navis-bin`) | Compact overlay disk carrying `navis-guestd`, `navis-fsguard`, and `/opt/navis/cli-wrapper` (updates independently of `rootfs`) | Read-only | `navis-bin.x64.vhdx` / `navis-bin.arm64.img` |
| `sessiondata` (`LABEL=navis-session`) | Per-session ext4 disk mounted at `/sessions` (`uploads/`, `outputs/`, `mnt/`, `home/`, `tmp/`) | Read-write | `sessiondata.vhdx` / `sessiondata.img` |

Host folders are attached dynamically over **Plan9** (Windows HCS) or **VirtioFS** (macOS `Virtualization.framework`) and wrapped by `navis-fsguard` inside the guest to enforce `ro`, `rw` (write-without-delete), `rwd`, and `hidefs` masking.

## Prerequisites (Local Build — Linux or WSL2)

```bash
sudo apt-get update
sudo apt-get install -y docker.io docker-buildx e2fsprogs qemu-utils zstd curl ca-certificates
```

> All disk creation scripts use `mke2fs -t ext4 -d <dir>`, so **no `sudo` or loop-mount privileges** are required to pack ext4 images. Works cleanly in WSL2, rootless containers, and GitHub Actions.

## Quick Local Build

### 1. Build `rootfs` (slim default vs `FULL_OFFICE=1`)

```bash
# Slim default (fast, ~400 MB compressed; includes python-docx, openpyxl, pypdf, reportlab, Node 22)
./build/vm-image/scripts/build-rootfs.sh \
  --arch x64 \
  --format both \
  --version 0.1.0 \
  --output-dir build/vm-image/dist

# Full office variant (adds libreoffice-core, writer, calc, poppler-utils)
./build/vm-image/scripts/build-rootfs.sh \
  --arch x64 \
  --full-office 1 \
  --size-mb 6144 \
  --format both \
  --version 0.1.0 \
  --output-dir build/vm-image/dist
```

### 2. Build the `navis-bin` overlay disk

Automatically cross-compiles `services/guestd` and `services/fsguard` for Linux (`CGO_ENABLED=0`), or accepts pre-built binaries via `--guestd` / `--fsguard`:

```bash
./build/vm-image/scripts/build-navis-bin.sh \
  --arch x64 \
  --format vhdx \
  --version 0.1.0 \
  --output-dir build/vm-image/dist

# macOS Apple Silicon (raw ext4)
./build/vm-image/scripts/build-navis-bin.sh \
  --arch arm64 \
  --format raw \
  --version 0.1.0 \
  --output-dir build/vm-image/dist
```

### 3. Create a fresh `sessiondata` disk

```bash
./build/vm-image/scripts/create-session-disk.sh \
  --size-mb 8192 \
  --format both \
  --output-dir build/vm-image/dist
```

### 4. Generate and verify `vm-bundle-manifest.json`

```bash
node build/vm-image/scripts/build-manifest.mjs \
  --version 0.1.0 \
  --arch x64 \
  --input-dir build/vm-image/dist \
  --output build/vm-image/dist/vm-bundle-manifest.x64.json

# Verify manifest schema and SHA-256 checksums against files on disk
node build/vm-image/scripts/build-manifest.mjs \
  --verify build/vm-image/dist/vm-bundle-manifest.x64.json \
  --input-dir build/vm-image/dist

# Run built-in self-test (no Docker or Linux required — runs on Windows/macOS/Linux)
node build/vm-image/scripts/build-manifest.mjs --self-test
```

## CI / Automated Releases

The GitHub Actions workflow [`.github/workflows/build-vm-image.yml`](../../.github/workflows/build-vm-image.yml) builds both `x64` (`vhdx`) and `arm64` (`raw` ext4) bundles on `workflow_dispatch` or `vm-image-v*` tags:

1. Validates scripts, `build-manifest.mjs --self-test`, and `skills/validate-skills.mjs`.
2. Extracts the open-source Debian cloud Linux kernel (`vmlinux`) and packs a minimal `initrd-micro` with virtio/ext4/9p/virtiofs/vsock support.
3. Builds `rootfs`, `navis-bin`, and a smoke `sessiondata` disk.
4. Runs `e2fsck -fn`, `qemu-img check`, `debugfs` payload inspection, and `zstd -t` integrity checks.
5. Generates and verifies `vm-bundle-manifest.<arch>.json` + `SHA256SUMS.txt` and uploads release artifacts.
