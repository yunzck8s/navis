#!/bin/bash
# /opt/navis/cli-wrapper — Sandboxed CLI launch wrapper inside the Navis Micro-VM.
#
# Normalizes environment variables, CA bundle paths, proxy settings, and working
# directory containment before exec'ing an agent CLI or tool process spawned by
# navis-guestd.

set -euo pipefail

# Default session workspace directories
export HOME="${NAVIS_SESSION_HOME:-/sessions/home}"
export TMPDIR="${NAVIS_SESSION_TMP:-/sessions/tmp}"
export XDG_CONFIG_HOME="${HOME}/.config"
export XDG_CACHE_HOME="${HOME}/.cache"
export XDG_DATA_HOME="${HOME}/.local/share"

mkdir -p "${HOME}" "${TMPDIR}" "${XDG_CONFIG_HOME}" "${XDG_CACHE_HOME}" "${XDG_DATA_HOME}"

# Wire system CA trust store (including host-injected enterprise root CAs)
CA_BUNDLE="/etc/ssl/certs/ca-certificates.crt"
if [ -r "${CA_BUNDLE}" ]; then
  export SSL_CERT_FILE="${SSL_CERT_FILE:-${CA_BUNDLE}}"
  export REQUESTS_CA_BUNDLE="${REQUESTS_CA_BUNDLE:-${CA_BUNDLE}}"
  export CURL_CA_BUNDLE="${CURL_CA_BUNDLE:-${CA_BUNDLE}}"
  export NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-${CA_BUNDLE}}"
fi

# Ensure standard PATH with /opt/navis/bin and /usr/local/bin first
export PATH="/opt/navis/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

# Load dynamic proxy settings pushed by host refreshProxy RPC if present
PROXY_ENV_FILE="/run/navis-proxy.env"
if [ -r "${PROXY_ENV_FILE}" ]; then
  # shellcheck disable=SC1090
  source "${PROXY_ENV_FILE}"
fi

# Optional working directory override via NAVIS_WORKDIR (must resolve within /sessions)
if [ -n "${NAVIS_WORKDIR:-}" ]; then
  if [ -d "${NAVIS_WORKDIR}" ]; then
    RESOLVED_DIR="$(realpath "${NAVIS_WORKDIR}")"
    case "${RESOLVED_DIR}" in
      /sessions|/sessions/*)
        cd "${RESOLVED_DIR}"
        ;;
      *)
        echo "[navis-cli-wrapper] refused working directory outside /sessions: ${RESOLVED_DIR}" >&2
        exit 126
        ;;
    esac
  else
    echo "[navis-cli-wrapper] working directory does not exist: ${NAVIS_WORKDIR}" >&2
    exit 127
  fi
fi

if [ "$#" -lt 1 ]; then
  echo "Usage: /opt/navis/cli-wrapper <command> [args...]" >&2
  exit 64
fi

exec "$@"
