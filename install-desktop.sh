#!/usr/bin/env bash
# One-line macOS installer for Pi Studio Desktop (Pi Studio.app).
# Downloads the official GitHub Release DMG, verifies SHA-256, installs to
# /Applications (or ~/Applications), clears macOS Gatekeeper quarantine
# attributes automatically, and optionally launches the app.
set -euo pipefail

PI_WEB_REPO="${PI_WEB_REPO:-LovelyYuumi/pi-web}"
PI_STUDIO_VERSION="${PI_STUDIO_VERSION:-}"
PI_STUDIO_INSTALL_DIR="${PI_STUDIO_INSTALL_DIR:-}"
PI_STUDIO_NO_OPEN="${PI_STUDIO_NO_OPEN:-0}"
RELEASE_TAG="${PI_STUDIO_VERSION:+v${PI_STUDIO_VERSION#v}}"

info() {
  printf "\033[1;36m==>\033[0m %s\n" "$*"
}

warn() {
  printf "\033[1;33m[!]\033[0m %s\n" "$*"
}

fail() {
  printf "\033[1;31m[x]\033[0m %s\n" "$*" >&2
  exit 1
}

if [[ "$(uname -s)" != "Darwin" ]]; then
  fail "This installer is for macOS only. On Windows, run install-desktop.ps1."
fi

for cmd in curl hdiutil shasum xattr; do
  command -v "$cmd" >/dev/null 2>&1 || fail "Missing required macOS tool '$cmd'."
done

RAW_ARCH="$(uname -m)"
case "$RAW_ARCH" in
  arm64|aarch64) ARCH="arm64" ;;
  x86_64) ARCH="x64" ;;
  *) fail "Unsupported macOS CPU architecture: ${RAW_ARCH}" ;;
esac

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pi-studio-desktop-install.XXXXXX")"
MOUNT_DIR="${TMP_DIR}/mnt"
MOUNTED=0
cleanup() {
  if [[ "$MOUNTED" == "1" ]] && [[ -d "$MOUNT_DIR" ]]; then
    hdiutil detach "$MOUNT_DIR" -quiet 2>/dev/null || hdiutil detach -force "$MOUNT_DIR" -quiet 2>/dev/null || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

resolve_release_tag() {
  if [[ -n "$RELEASE_TAG" ]]; then
    printf "%s" "$RELEASE_TAG"
    return 0
  fi

  local api_url="https://api.github.com/repos/${PI_WEB_REPO}/releases/latest"
  local token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
  local auth_header=()
  if [[ -n "$token" ]]; then
    auth_header=(-H "Authorization: Bearer ${token}")
  fi

  local tag=""
  tag="$(curl -fsSL --connect-timeout 8 --max-time 15 \
    -H "Accept: application/vnd.github+json" "${auth_header[@]}" \
    "$api_url" 2>/dev/null | sed -nE 's/.*"tag_name"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/p' | head -n 1 || true)"

  if [[ -z "$tag" ]]; then
    local effective=""
    effective="$(curl -fsSLI -o /dev/null -w '%{url_effective}' --connect-timeout 8 --max-time 15 "https://github.com/${PI_WEB_REPO}/releases/latest" 2>/dev/null || true)"
    if [[ "$effective" =~ /releases/tag/([^/?#]+)/?$ ]]; then
      tag="${BASH_REMATCH[1]}"
    fi
  fi

  [[ -n "$tag" ]] || fail "Could not determine the latest Pi Studio release tag. Set PI_STUDIO_VERSION=vX.Y.Z and retry."
  printf "%s" "$tag"
}

TAG="$(resolve_release_tag)"
VERSION="${TAG#v}"
ASSET_NAME="Pi-Studio-${VERSION}-${ARCH}.dmg"
BASE_URL="https://github.com/${PI_WEB_REPO}/releases/download/${TAG}"
DMG_URL="${BASE_URL}/${ASSET_NAME}"
SUMS_URL="${BASE_URL}/SHA256SUMS"

info "Installing Pi Studio Desktop ${TAG} (macOS ${ARCH})..."
DMG_PATH="${TMP_DIR}/${ASSET_NAME}"
SUMS_PATH="${TMP_DIR}/SHA256SUMS"

info "Downloading ${ASSET_NAME}..."
curl -fL --retry 2 --retry-delay 2 --connect-timeout 15 --max-time 300 --progress-bar "$DMG_URL" -o "$DMG_PATH" \
  || fail "Failed to download ${DMG_URL}. Verify that release ${TAG} includes desktop builds."

info "Verifying SHA-256 checksum..."
curl -fsSL --retry 2 --connect-timeout 10 --max-time 30 "$SUMS_URL" -o "$SUMS_PATH" \
  || fail "Failed to download SHA256SUMS from ${SUMS_URL}."

EXPECTED_SHA="$(awk -v name="$ASSET_NAME" '{ f=$2; sub(/^\*/, "", f); if (f == name) { print tolower($1); exit } }' "$SUMS_PATH")"
[[ -n "$EXPECTED_SHA" ]] || fail "SHA256SUMS does not contain an entry for ${ASSET_NAME}."
ACTUAL_SHA="$(shasum -a 256 "$DMG_PATH" | awk '{ print tolower($1) }')"
if [[ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]]; then
  fail "SHA-256 verification failed for ${ASSET_NAME} (expected ${EXPECTED_SHA}, got ${ACTUAL_SHA})."
fi
info "SHA-256 verified."

if [[ -n "$PI_STUDIO_INSTALL_DIR" ]]; then
  INSTALL_DIR="$PI_STUDIO_INSTALL_DIR"
elif [[ -d "/Applications" && -w "/Applications" ]]; then
  INSTALL_DIR="/Applications"
else
  INSTALL_DIR="${HOME}/Applications"
  mkdir -p "$INSTALL_DIR"
  warn "/Applications is not writable; installing into ${INSTALL_DIR}."
fi

TARGET_APP="${INSTALL_DIR}/Pi Studio.app"

# Ask any running Pi Studio desktop window to exit cleanly before replacing the bundle.
if pgrep -x "pi-studio-desktop" >/dev/null 2>&1; then
  info "Closing running Pi Studio desktop window before upgrade..."
  osascript -e 'tell application "Pi Studio" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    pgrep -x "pi-studio-desktop" >/dev/null 2>&1 || break
    sleep 0.25
  done
  if pgrep -x "pi-studio-desktop" >/dev/null 2>&1; then
    pkill -x "pi-studio-desktop" >/dev/null 2>&1 || true
    sleep 0.4
  fi
fi

mkdir -p "$MOUNT_DIR"
hdiutil attach "$DMG_PATH" -nobrowse -readonly -mountpoint "$MOUNT_DIR" -quiet
MOUNTED=1

SRC_APP="${MOUNT_DIR}/Pi Studio.app"
[[ -d "$SRC_APP" ]] || fail "Pi Studio.app was not found inside ${ASSET_NAME}."

STAGING_APP="${INSTALL_DIR}/.Pi Studio.app.staging.$$"
rm -rf "$STAGING_APP"
info "Copying Pi Studio.app to ${INSTALL_DIR}..."
cp -pR "$SRC_APP" "$STAGING_APP"

# Clear macOS Gatekeeper quarantine attributes and verify ad-hoc signature so users can launch directly.
info "Authorizing Pi Studio.app for macOS Gatekeeper..."
xattr -dr com.apple.quarantine "$STAGING_APP" 2>/dev/null || true
if command -v codesign >/dev/null 2>&1; then
  if ! codesign --verify --deep --strict "$STAGING_APP" >/dev/null 2>&1; then
    codesign --force --deep --sign - "$STAGING_APP" >/dev/null 2>&1 || true
  fi
fi

if [[ -d "$TARGET_APP" ]]; then
  BACKUP_APP="${INSTALL_DIR}/.Pi Studio.app.backup.$$"
  rm -rf "$BACKUP_APP"
  mv "$TARGET_APP" "$BACKUP_APP"
  if mv "$STAGING_APP" "$TARGET_APP"; then
    rm -rf "$BACKUP_APP"
  else
    mv "$BACKUP_APP" "$TARGET_APP" || true
    fail "Failed to replace existing ${TARGET_APP}."
  fi
else
  mv "$STAGING_APP" "$TARGET_APP"
fi

# Double-ensure quarantine attribute is cleared at final path.
xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true

info "Installed Pi Studio ${TAG} to ${TARGET_APP}."

if [[ "$PI_STUDIO_NO_OPEN" != "1" ]]; then
  info "Launching Pi Studio..."
  open -a "$TARGET_APP" || warn "Could not auto-launch; open Pi Studio from Applications or Spotlight."
fi

printf "\nPi Studio Desktop is ready!\n"
printf "  • Open from Applications or Spotlight: Pi Studio\n"
printf "  • Open a project folder from terminal: piw --app\n"
printf "  • Browser mode remains available anytime via: piw\n\n"
