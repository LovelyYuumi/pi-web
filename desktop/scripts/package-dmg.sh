#!/usr/bin/env bash
# Package a built macOS `Pi Studio.app` into a clean, compressed DMG with an
# `/Applications` drag-and-drop symlink using `hdiutil create -srcfolder`
# (avoids mounting an intermediate read-write image that Spotlight can lock).
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: bash desktop/scripts/package-dmg.sh <path/to/Pi Studio.app> <output.dmg>" >&2
  exit 2
fi

APP_PATH="$1"
OUT_DMG="$2"
[[ -d "$APP_PATH" ]] || { echo "App bundle not found: $APP_PATH" >&2; exit 1; }

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/pi-studio-dmg.XXXXXX")"
trap 'rm -rf "$STAGE"' EXIT

cp -pR "$APP_PATH" "$STAGE/Pi Studio.app"
ln -s /Applications "$STAGE/Applications"
# Ask macOS Spotlight not to index the temporary DMG staging tree.
touch "$STAGE/.metadata_never_index"

mkdir -p "$(dirname "$OUT_DMG")"

# macOS Spotlight / XProtect can transiently hold the temporary volume busy
# during `hdiutil create -srcfolder` on CI runners. Retry with backoff.
max_attempts=5
for attempt in $(seq 1 "$max_attempts"); do
  rm -f "$OUT_DMG"
  if hdiutil create \
    -volname "Pi Studio" \
    -srcfolder "$STAGE" \
    -ov \
    -format UDZO \
    -imagekey zlib-level=9 \
    "$OUT_DMG" >/dev/null; then
    break
  fi
  if [[ "$attempt" -eq "$max_attempts" ]]; then
    echo "hdiutil create failed after ${max_attempts} attempts" >&2
    exit 1
  fi
  # Detach any lingering Pi Studio volume before retrying.
  for vol in /Volumes/"Pi Studio"*; do
    [[ -d "$vol" ]] && hdiutil detach "$vol" -force >/dev/null 2>&1 || true
  done
  delay=$((attempt * 4))
  echo "hdiutil create failed on attempt ${attempt}/${max_attempts}; retrying in ${delay}s..." >&2
  sleep "$delay"
done

ls -lh "$OUT_DMG"
