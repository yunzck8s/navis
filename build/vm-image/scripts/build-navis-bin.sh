#!/usr/bin/env bash
# build-navis-bin.sh — Package compiled Linux navis-guestd, navis-fsguard, and
# /opt/navis/cli-wrapper into a compact read-only ext4 / VHDX overlay disk
# (navis-bin.x64.vhdx / navis-bin.arm64.img), mirroring Claude Cowork's smol-bin disk.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VM_IMAGE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_ROOT="$(cd "${VM_IMAGE_DIR}/../.." && pwd)"

ARCH="x64"
SIZE_MB="${SIZE_MB:-128}"
ZSTD_LEVEL="${ZSTD_LEVEL:-19}"
VERSION="${VERSION:-0.1.0}"
FORMAT="auto" # auto (x64->vhdx, arm64->raw) | raw | vhdx | both
OUTPUT_DIR="${VM_IMAGE_DIR}/dist"
GUESTD_BIN=""
FSGUARD_BIN=""
CLI_WRAPPER="${VM_IMAGE_DIR}/cli-wrapper/cli-wrapper.sh"

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --arch <x64|arm64>         Target architecture (default: x64)
  --guestd <path>            Path to compiled Linux navis-guestd binary (auto-built from services/guestd if omitted)
  --fsguard <path>           Path to compiled Linux navis-fsguard binary (auto-built from services/fsguard if omitted)
  --cli-wrapper <path>       Path to cli-wrapper script (default: build/vm-image/cli-wrapper/cli-wrapper.sh)
  --size-mb <N>              Ext4 overlay image capacity in MiB (default: 128)
  --format <auto|raw|vhdx|both> Disk output format (default: auto => x64:vhdx, arm64:raw)
  --zstd-level <1-19>        zstd compression level (default: 19)
  --version <semver>         Overlay version string (default: 0.1.0)
  --output-dir <dir>         Output directory (default: build/vm-image/dist)
  --help                     Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --arch)        ARCH="$2"; shift 2 ;;
    --guestd)      GUESTD_BIN="$2"; shift 2 ;;
    --fsguard)     FSGUARD_BIN="$2"; shift 2 ;;
    --cli-wrapper) CLI_WRAPPER="$2"; shift 2 ;;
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
  x64)   GOARCH="amd64"; DEFAULT_FORMAT="vhdx" ;;
  arm64) GOARCH="arm64"; DEFAULT_FORMAT="raw" ;;
  *)     echo "Unsupported --arch '${ARCH}' (expected x64 or arm64)" >&2; exit 2 ;;
esac

if [ "${FORMAT}" = "auto" ]; then
  FORMAT="${DEFAULT_FORMAT}"
fi

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "error: required command '$1' not found in PATH" >&2
    exit 1
  fi
}

require_cmd mke2fs
require_cmd e2fsck
require_cmd zstd
require_cmd sha256sum
if [ "${FORMAT}" = "vhdx" ] || [ "${FORMAT}" = "both" ]; then
  require_cmd qemu-img
fi

mkdir -p "${OUTPUT_DIR}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/navis-bin-${ARCH}.XXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT

build_go_binary() {
  local svc_dir="$1"
  local pkg_target="$2"
  local out_path="$3"
  require_cmd go
  echo "==> Cross-compiling $(basename "${out_path}") (GOOS=linux GOARCH=${GOARCH} CGO_ENABLED=0)"
  (
    cd "${svc_dir}"
    CGO_ENABLED=0 GOOS=linux GOARCH="${GOARCH}" \
      go build -trimpath -ldflags="-s -w" -o "${out_path}" "${pkg_target}"
  )
}

if [ -z "${GUESTD_BIN}" ]; then
  if [ -d "${REPO_ROOT}/services/guestd" ]; then
    GUESTD_BIN="${WORK_DIR}/navis-guestd"
    if [ -d "${REPO_ROOT}/services/guestd/cmd/navis-guestd" ]; then
      build_go_binary "${REPO_ROOT}/services/guestd" "./cmd/navis-guestd" "${GUESTD_BIN}"
    else
      build_go_binary "${REPO_ROOT}/services/guestd" "." "${GUESTD_BIN}"
    fi
  else
    echo "error: --guestd not specified and services/guestd not found" >&2
    exit 1
  fi
fi

if [ -z "${FSGUARD_BIN}" ]; then
  if [ -d "${REPO_ROOT}/services/fsguard" ]; then
    FSGUARD_BIN="${WORK_DIR}/navis-fsguard"
    if [ -d "${REPO_ROOT}/services/fsguard/cmd/navis-fsguard" ]; then
      build_go_binary "${REPO_ROOT}/services/fsguard" "./cmd/navis-fsguard" "${FSGUARD_BIN}"
    else
      build_go_binary "${REPO_ROOT}/services/fsguard" "." "${FSGUARD_BIN}"
    fi
  else
    echo "error: --fsguard not specified and services/fsguard not found" >&2
    exit 1
  fi
fi

for required_file in "${GUESTD_BIN}" "${FSGUARD_BIN}" "${CLI_WRAPPER}"; do
  if [ ! -f "${required_file}" ]; then
    echo "error: required payload file not found: ${required_file}" >&2
    exit 1
  fi
done

STAGING_DIR="${WORK_DIR}/overlay"
mkdir -p "${STAGING_DIR}/bin" "${STAGING_DIR}/opt/navis" "${STAGING_DIR}/etc"

install -m 0755 "${GUESTD_BIN}" "${STAGING_DIR}/bin/navis-guestd"
install -m 0755 "${FSGUARD_BIN}" "${STAGING_DIR}/bin/navis-fsguard"
install -m 0755 "${CLI_WRAPPER}" "${STAGING_DIR}/opt/navis/cli-wrapper"

GUESTD_SHA="$(sha256sum "${STAGING_DIR}/bin/navis-guestd" | awk '{print $1}')"
FSGUARD_SHA="$(sha256sum "${STAGING_DIR}/bin/navis-fsguard" | awk '{print $1}')"
WRAPPER_SHA="$(sha256sum "${STAGING_DIR}/opt/navis/cli-wrapper" | awk '{print $1}')"

cat > "${STAGING_DIR}/etc/navis-bin.json" <<EOF
{
  "version": "${VERSION}",
  "arch": "${ARCH}",
  "builtAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "binaries": {
    "navis-guestd": "${GUESTD_SHA}",
    "navis-fsguard": "${FSGUARD_SHA}",
    "cli-wrapper": "${WRAPPER_SHA}"
  }
}
EOF
chmod 0644 "${STAGING_DIR}/etc/navis-bin.json"

RAW_IMG="${OUTPUT_DIR}/navis-bin.${ARCH}.img"
VHDX_IMG="${OUTPUT_DIR}/navis-bin.${ARCH}.vhdx"

echo "==> Packing compact read-only ext4 overlay ${RAW_IMG} (${SIZE_MB} MiB, label=navis-bin)"
rm -f "${RAW_IMG}"
truncate -s "${SIZE_MB}M" "${RAW_IMG}"
mke2fs \
  -t ext4 \
  -L "navis-bin" \
  -d "${STAGING_DIR}" \
  -O "^has_journal,^metadata_csum_seed" \
  -m 0 \
  -q \
  "${RAW_IMG}"

e2fsck -fy "${RAW_IMG}" || [ "$?" -le 1 ]

compute_and_compress() {
  local src_file="$1"
  local zst_file="${src_file}.zst"
  local raw_sha raw_size zst_sha zst_size

  raw_sha="$(sha256sum "${src_file}" | awk '{print $1}')"
  raw_size="$(stat -c%s "${src_file}" 2>/dev/null || stat -f%z "${src_file}")"
  printf "%s  %s\n" "${raw_sha}" "$(basename "${src_file}")" > "${src_file}.sha256"

  zstd -T0 "-${ZSTD_LEVEL}" --force --quiet "${src_file}" -o "${zst_file}"
  zst_sha="$(sha256sum "${zst_file}" | awk '{print $1}')"
  zst_size="$(stat -c%s "${zst_file}" 2>/dev/null || stat -f%z "${zst_file}")"
  printf "%s  %s\n" "${zst_sha}" "$(basename "${zst_file}")" > "${zst_file}.sha256"

  echo "    $(basename "${src_file}"): raw=${raw_size}B (${raw_sha}), zst=${zst_size}B (${zst_sha})"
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

echo "==> Done building navis-bin overlay for ${ARCH} in ${OUTPUT_DIR}"
