#!/usr/bin/env bash
# Install an existing npm pack artifact without writing to the caller's npm prefix, home, or cache.
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ( $# -eq 2 && $2 != --offline ) ]]; then
  echo 'Usage: bash scripts/smoke-pack.sh <pi-web-X.Y.Z.tgz> [--offline]' >&2
  echo 'For --offline, set PI_STUDIO_SMOKE_NPM_CACHE to a prepopulated npm cache directory.' >&2
  exit 2
fi

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
archive=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
[[ -f "$archive" && "$archive" == *.tgz ]] || { echo 'Expected a local .tgz artifact' >&2; exit 2; }
install_mode=${2:---prefer-offline}
seed=${PI_STUDIO_SMOKE_NPM_CACHE:-}
if [[ "$install_mode" == --offline && ( -z "$seed" || ! -d "$seed/_cacache" ) ]]; then
  echo 'For --offline, set PI_STUDIO_SMOKE_NPM_CACHE to a prepopulated npm cache directory.' >&2
  exit 2
fi

root=$(mktemp -d "${TMPDIR:-/tmp}/pi-studio-pack-smoke.XXXXXXXX")
trap 'rm -rf -- "$root"' EXIT
prefix=$root/prefix
cache=$root/npm-cache
mkdir -p "$root/home" "$root/tmp" "$cache"
if [[ "$install_mode" == --offline ]]; then
  # npm writes to its cache even in offline mode, so seed a disposable copy.
  cp -R -- "$seed/_cacache" "$cache/"
fi

# Keep npm credentials, user config, lifecycle scripts and unrelated setup out of the smoke.
# Optional integrations remain in the normal install; their setup is not part of this gate.
(
  cd "$root"
  env -i PATH="$PATH" HOME="$root/home" TMPDIR="$root/tmp" \
    npm install --global --prefix "$prefix" --cache "$cache" --logs-max=0 \
    --userconfig="$root/home/.npmrc" --globalconfig=/dev/null --registry=https://registry.npmjs.org \
    --ignore-scripts --no-audit --no-fund --no-update-notifier "$install_mode" "$archive"
)

piw=$prefix/bin/piw
expected=$(node -p 'require(process.argv[1]).version' "$prefix/lib/node_modules/pi-web/package.json")
actual=$(cd "$root" && env -i PATH="$PATH" HOME="$root/home" TMPDIR="$root/tmp" "$piw" --version)
[[ "$actual" == "$expected" ]] || { echo 'Installed piw --version did not match the package manifest' >&2; exit 1; }
printf 'Installed tarball piw --version: %s\n' "$actual"
node "$repo/test/browser/workspace-smoke.mjs" "$piw"
