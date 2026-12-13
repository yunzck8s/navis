#!/usr/bin/env bash
# create-session-disk.sh — Create a sparse ext4 sessiondata.img and/or sessiondata.vhdx
# disk labeled "navis-session" with the canonical Cowork session directory skeleton.
#
# Uses `mke2fs -d` so no root loop-mount privileges are required.

set -euo pipefail

SIZE_MB="${SIZE_MB:-8192}"
LABEL="${LABEL:-navis-session}"
FORMAT="both" # raw | vhdx | both
OUTPUT_DIR="$(pwd)"
BASENAME="sessiondata"

usage() {
  cat <<EOF
Usage: $(basename "$0") [options]

Options:
  --size-mb <N>              Sparse disk capacity in MiB (default: 8192)
  --label <label>            ext4 volume label (default: navis-session)
  --format <raw|vhdx|both>   Disk format to produce (default: both)
  --output-dir <dir>         Output directory (default: current directory)
  --basename <name>          Base filename without extension (default: sessiondata)
  --help                     Show this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --size-mb)    SIZE_MB="$2"; shift 2 ;;
    --label)      LABEL="$2"; shift 2 ;;
    --format)     FORMAT="$2"; shift 2 ;;
    --output-dir) OUTPUT_DIR="$2"; shift 2 ;;
    --basename)   BASENAME="$2"; shift 2 ;;
    --help|-h)    usage; exit 0 ;;
    *)            echo "Unknown argument: $1" >&2; usage; exit 2 ;;
  esac
done

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "error: required command '$1' not found in PATH" >&2
    exit 1
  fi
}

require_cmd mke2fs
require_cmd e2fsck
if [ "${FORMAT}" = "vhdx" ] || [ "${FORMAT}" = "both" ]; then
  require_cmd qemu-img
fi

mkdir -p "${OUTPUT_DIR}"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/navis-session-disk.XXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT

# Pre-populate the Cowork session directory skeleton
SKELETON="${WORK_DIR}/skeleton"
mkdir -p \
  "${SKELETON}/uploads" \
  "${SKELETON}/outputs" \
  "${SKELETON}/mnt" \
  "${SKELETON}/home" \
  "${SKELETON}/tmp" \
  "${SKELETON}/.navis/ca-certificates"
chmod 1777 "${SKELETON}/tmp"

RAW_IMG="${OUTPUT_DIR}/${BASENAME}.img"
VHDX_IMG="${OUTPUT_DIR}/${BASENAME}.vhdx"

echo "==> Creating sparse ext4 session disk ${RAW_IMG} (${SIZE_MB} MiB, label=${LABEL})"
rm -f "${RAW_IMG}"
truncate -s "${SIZE_MB}M" "${RAW_IMG}"
mke2fs \
  -t ext4 \
  -L "${LABEL}" \
  -d "${SKELETON}" \
  -m 1 \
  -q \
  "${RAW_IMG}"

e2fsck -fy "${RAW_IMG}" || [ "$?" -le 1 ]

if [ "${FORMAT}" = "vhdx" ] || [ "${FORMAT}" = "both" ]; then
  echo "==> Converting ${RAW_IMG} -> dynamic VHDX ${VHDX_IMG}"
  rm -f "${VHDX_IMG}"
  qemu-img convert -f raw -O vhdx -o subformat=dynamic,block_size=1M "${RAW_IMG}" "${VHDX_IMG}"
  qemu-img check "${VHDX_IMG}"
  echo "    created ${VHDX_IMG}"
fi

if [ "${FORMAT}" = "vhdx" ]; then
  rm -f "${RAW_IMG}"
else
  echo "    created ${RAW_IMG}"
fi

echo "==> Session disk ready (label=${LABEL}, capacity=${SIZE_MB} MiB)"
