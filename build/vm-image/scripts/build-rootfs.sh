#!/usr/bin/env bash
# build-rootfs.sh — Export Dockerfile.rootfs to sparse ext4 rootfs.img + dynamic rootfs.vhdx,
# compress with zstd, and compute raw + compressed SHA-256 checksums.
#
# Uses `mke2fs -d` so no root loop-mount privileges are required (works in CI, Docker, and WSL2).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VM_IMAGE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

ARCH="x64"
FULL_OFFICE="${FULL_OFFICE:-0}"
SIZE_MB="${SIZE_MB:-4096}"
ZSTD_LEVEL="${ZSTD_LEVEL:-19}"
VERSION="${VERSION:-0.1.0}"
FORMAT="both" # raw | vhdx | both
OUTPUT_DIR="${VM_IMAGE_DIR}/dist"
IMAGE_TAG=""

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --arch <x64|arm64>         Target architecture (default: x64)
  --full-office <0|1>        Include LibreOffice + poppler-utils (default: 0)
  --size-mb <N>              Sparse ext4 disk capacity in MiB (default: 4096)
  --format <raw|vhdx|both>   Output disk formats (default: both)
  --zstd-level <1-19>        zstd compression level (default: 19)
  --version <semver>         RootFS version label (default: 0.1.0)
  --output-dir <dir>         Output directory (default: build/vm-image/dist)
  --help                     Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --arch)        ARCH="$2"; shift 2 ;;
    --full-office) FULL_OFFICE="$2"; shift 2 ;;
    --size-mb)     SIZE_MB="$2"; shift 2 ;;
    --format)      FORMAT="$2"; shift 2 ;;
    --zstd-level)  ZSTD_LEVEL="$2"; shift 2 ;;
    --version)     VERSION="$2"; shift 2 ;;
    --output-dir)  OUTPUT_DIR="$2"; shift 2 ;;
    --help|-h)     usage; exit 0 ;;
    *)             echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

case "${ARCH}" in
  x64)   DOCKER_PLATFORM="linux/amd64" ;;
  arm64) DOCKER_PLATFORM="linux/arm64" ;;
  *)     echo "Unsupported --arch '${ARCH}' (expected x64 or arm64)" >&2; exit 2 ;;
esac

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "error: required command '$1' not found in PATH" >&2
    exit 1
  fi
}

require_cmd docker
require_cmd mke2fs
require_cmd e2fsck
require_cmd zstd
require_cmd sha256sum
require_cmd tar
if [ "${FORMAT}" = "vhdx" ] || [ "${FORMAT}" = "both" ]; then
  require_cmd qemu-img
fi

IMAGE_TAG="navis-cowork-rootfs:${VERSION}-${ARCH}"
mkdir -p "${OUTPUT_DIR}"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/navis-rootfs-${ARCH}.XXXXXX")"
CONTAINER_ID=""

cleanup() {
  if [ -n "${CONTAINER_ID}" ]; then
    docker rm -f "${CONTAINER_ID}" >/dev/null 2>&1 || true
  fi
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

echo "==> Building Docker rootfs (${DOCKER_PLATFORM}, FULL_OFFICE=${FULL_OFFICE}, version=${VERSION})"
docker buildx build \
  --platform "${DOCKER_PLATFORM}" \
  --file "${VM_IMAGE_DIR}/Dockerfile.rootfs" \
  --build-arg "FULL_OFFICE=${FULL_OFFICE}" \
  --build-arg "NAVIS_ROOTFS_VERSION=${VERSION}" \
  --tag "${IMAGE_TAG}" \
  --load \
  "${VM_IMAGE_DIR}"

echo "==> Exporting container filesystem"
CONTAINER_ID="$(docker create --platform "${DOCKER_PLATFORM}" "${IMAGE_TAG}")"
STAGING_DIR="${WORK_DIR}/rootfs"
mkdir -p "${STAGING_DIR}"
docker export "${CONTAINER_ID}" | tar -xf - -C "${STAGING_DIR}"

# Remove Docker-injected marker file not needed inside Micro-VM and point
# /etc/resolv.conf at /run/resolv.conf so DNS config works on a read-only rootfs.
rm -f "${STAGING_DIR}/.dockerenv" "${STAGING_DIR}/etc/resolv.conf"
ln -s /run/resolv.conf "${STAGING_DIR}/etc/resolv.conf"

# Verify minimal init and pre-linked navis-bin targets exist before packing ext4
if [ ! -x "${STAGING_DIR}/sbin/navis-init" ]; then
  echo "error: /sbin/navis-init missing or non-executable in exported rootfs" >&2
  exit 1
fi
if [ ! -L "${STAGING_DIR}/usr/local/bin/navis-guestd" ]; then
  echo "error: /usr/local/bin/navis-guestd symlink missing in exported rootfs" >&2
  exit 1
fi

RAW_IMG="${OUTPUT_DIR}/rootfs.${ARCH}.img"
VHDX_IMG="${OUTPUT_DIR}/rootfs.${ARCH}.vhdx"

echo "==> Creating sparse ext4 image ${RAW_IMG} (${SIZE_MB} MiB, label=navis-rootfs)"
rm -f "${RAW_IMG}"
truncate -s "${SIZE_MB}M" "${RAW_IMG}"
mke2fs \
  -t ext4 \
  -L "navis-rootfs" \
  -d "${STAGING_DIR}" \
  -O "^has_journal,^metadata_csum_seed" \
  -m 0 \
  -q \
  "${RAW_IMG}"

echo "==> Verifying ext4 integrity"
e2fsck -fy "${RAW_IMG}" || [ "$?" -le 1 ]

compute_and_compress() {
  local src_file="$1"
  local zst_file="${src_file}.zst"

  echo "==> Computing raw SHA-256 for $(basename "${src_file}")"
  local raw_sha raw_size
  raw_sha="$(sha256sum "${src_file}" | awk '{print $1}')"
  raw_size="$(stat -c%s "${src_file}" 2>/dev/null || stat -f%z "${src_file}")"
  printf "%s  %s\n" "${raw_sha}" "$(basename "${src_file}")" > "${src_file}.sha256"

  echo "==> Compressing $(basename "${src_file}") with zstd -${ZSTD_LEVEL}"
  zstd -T0 "-${ZSTD_LEVEL}" --force --quiet "${src_file}" -o "${zst_file}"

  local zst_sha zst_size
  zst_sha="$(sha256sum "${zst_file}" | awk '{print $1}')"
  zst_size="$(stat -c%s "${zst_file}" 2>/dev/null || stat -f%z "${zst_file}")"
  printf "%s  %s\n" "${zst_sha}" "$(basename "${zst_file}")" > "${zst_file}.sha256"

  echo "    raw: ${raw_size} bytes (sha256=${raw_sha})"
  echo "    zst: ${zst_size} bytes (sha256=${zst_sha})"
}

if [ "${FORMAT}" = "vhdx" ] || [ "${FORMAT}" = "both" ]; then
  echo "==> Converting ${RAW_IMG} -> dynamic VHDX ${VHDX_IMG}"
  rm -f "${VHDX_IMG}"
  qemu-img convert -f raw -O vhdx -o subformat=dynamic,block_size=1M "${RAW_IMG}" "${VHDX_IMG}"
  qemu-img check "${VHDX_IMG}"
  compute_and_compress "${VHDX_IMG}"
fi

if [ "${FORMAT}" = "raw" ] || [ "${FORMAT}" = "both" ]; then
  compute_and_compress "${RAW_IMG}"
else
  rm -f "${RAW_IMG}"
fi

echo "==> Done building rootfs for ${ARCH} in ${OUTPUT_DIR}"
