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

mkdir -p "$(dirname "$OUT_DMG")"
rm -f "$OUT_DMG"
hdiutil create \
  -volname "Pi Studio" \
  -srcfolder "$STAGE" \
  -ov \
  -format UDZO \
  -imagekey zlib-level=9 \
  "$OUT_DMG" >/dev/null

ls -lh "$OUT_DMG"
