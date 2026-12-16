export const kubectlSetupCommand = /^navis-ensure-kubectl (v\d+\.\d+\.\d+)$/;

// Invoked only by VmExecutionBackend. Pass the release and session root as
// positional arguments, never interpolate model input into shell source.
export const ensureKubectlScript = String.raw`
set -eu
umask 077
version=$1
session=$2
case "$(uname -m)" in
  x86_64|amd64) arch=amd64 ;;
  aarch64|arm64) arch=arm64 ;;
  *) echo "Unsupported kubectl architecture" >&2; exit 1 ;;
esac
url="https://dl.k8s.io/release/$version/bin/linux/$arch/kubectl"
fetch() {
  curl -q -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 90 "$1"
}
digest=$(fetch "$url.sha256")
if [ "$(printf '%s' "$digest" | wc -c)" -ne 64 ] || ! printf '%s' "$digest" | grep -Eq '^[0-9a-f]{64}$'; then
  echo "Invalid official kubectl checksum" >&2
  exit 1
fi
cache="/sessions/.navis/kubectl/$arch/$version"
mkdir -p "$cache"
tmp=$(mktemp -d "$session/.kubectl.XXXXXXXX")
trap 'rm -f "$tmp/kubectl"; rmdir "$tmp"' EXIT
verify() {
  printf '%s  %s\n' "$digest" "$tmp/kubectl" | sha256sum -c --status
}
# Never execute directly from a cache shared by other sessions.
if ! ( [ -f "$cache/kubectl" ] && [ ! -L "$cache/kubectl" ] &&
       cp "$cache/kubectl" "$tmp/kubectl" && verify ); then
  rm -f "$tmp/kubectl"
  fetch "$url" > "$tmp/kubectl"
  verify || { echo "kubectl SHA-256 mismatch" >&2; exit 1; }
  cached=$(mktemp "$cache/download.XXXXXXXX")
  cp "$tmp/kubectl" "$cached" && mv -fT "$cached" "$cache/kubectl" || {
    rm -f "$cached"
    exit 1
  }
fi
chmod 700 "$tmp/kubectl"
"$tmp/kubectl" version --client
trap - EXIT
printf 'Verified kubectl: %s\n' "$tmp/kubectl"
`;
