#!/usr/bin/env bash
set -euo pipefail

PI_WEB_REPO="${PI_WEB_REPO:-LovelyYuumi/pi-web}"
PI_WEB_REF="${PI_WEB_REF:-main}"
PI_WEB_VERSION="${PI_WEB_VERSION:-}"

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

for cmd in curl tar node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    case "$cmd" in
      node|npm)
        fail "Missing '$cmd'. Please install Node.js >= 20.11.0 (https://nodejs.org/) and re-run."
        ;;
      *)
        fail "Missing required tool '$cmd'. Please install it first and re-run."
        ;;
    esac
  fi
done

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_OK="$(node -e '
  const [maj, min] = process.versions.node.split(".").map(Number);
  process.stdout.write((maj > 20 || (maj === 20 && min >= 11)) ? "1" : "0");
')"
if [ "$NODE_OK" != "1" ]; then
  fail "Node.js v${NODE_VERSION} detected, but pi-web requires Node.js >= 20.11.0."
fi
info "Node.js v${NODE_VERSION} detected."

if ! command -v pi >/dev/null 2>&1; then
  warn "Pi CLI ('pi') was not found on PATH yet. Install Pi CLI (e.g. Pi 1.7.0) before running pi-web."
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pi-web-install.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

TARBALL_URL=""
if [ -n "$PI_WEB_VERSION" ] || [ "${PI_WEB_FORCE_SOURCE:-0}" != "1" ] && [ "$PI_WEB_REF" = "main" ]; then
  API_URL="https://api.github.com/repos/${PI_WEB_REPO}/releases/latest"
  if [ -n "$PI_WEB_VERSION" ]; then
    TAG="$PI_WEB_VERSION"
    case "$TAG" in
      v*) ;;
      *) TAG="v${TAG}" ;;
    esac
    API_URL="https://api.github.com/repos/${PI_WEB_REPO}/releases/tags/${TAG}"
  fi

  RELEASE_JSON="${TMP_DIR}/release.json"
  if curl -fsSL --connect-timeout 8 --max-time 15 "$API_URL" -o "$RELEASE_JSON" 2>/dev/null; then
    TARBALL_URL="$(node -e '
      const fs = require("node:fs");
      try {
        const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const assets = Array.isArray(data.assets) ? data.assets : [];
        const match = assets.find((a) => typeof a.name === "string" && /^pi-web-.*\.tgz$/.test(a.name));
        if (match && typeof match.browser_download_url === "string") {
          process.stdout.write(match.browser_download_url);
        }
      } catch {}
    ' "$RELEASE_JSON")"
  fi
fi

if [ -n "$TARBALL_URL" ]; then
  TARBALL_PATH="${TMP_DIR}/pi-web.tgz"
  info "Downloading release package from ${TARBALL_URL}..."
  curl -fL --progress-bar "$TARBALL_URL" -o "$TARBALL_PATH"
  info "Installing pi-web globally via npm..."
  npm install -g "$TARBALL_PATH" --no-audit --no-fund
else
  if [ -n "$PI_WEB_VERSION" ]; then
    SRC_URL="https://github.com/${PI_WEB_REPO}/archive/refs/tags/${PI_WEB_VERSION}.tar.gz"
  else
    SRC_URL="https://github.com/${PI_WEB_REPO}/archive/refs/heads/${PI_WEB_REF}.tar.gz"
  fi
  SRC_ARCHIVE="${TMP_DIR}/source.tar.gz"
  SRC_EXTRACT="${TMP_DIR}/src"
  mkdir -p "$SRC_EXTRACT"

  info "No matching release tarball found; building from source (${PI_WEB_REPO}@${PI_WEB_VERSION:-$PI_WEB_REF})..."
  curl -fL --progress-bar "$SRC_URL" -o "$SRC_ARCHIVE"
  tar -xzf "$SRC_ARCHIVE" -C "$SRC_EXTRACT" --strip-components=1

  pushd "$SRC_EXTRACT" >/dev/null
  info "Installing build dependencies & compiling..."
  npm ci --no-audit --no-fund
  npm run build
  PKG_FILE="$(npm pack --silent | tail -n 1)"
  info "Installing ${PKG_FILE} globally via npm..."
  npm install -g "${SRC_EXTRACT}/${PKG_FILE}" --no-audit --no-fund
  popd >/dev/null
fi

if command -v pi-web >/dev/null 2>&1; then
  INSTALLED_VER="$(pi-web --version 2>/dev/null || echo 'installed')"
  info "pi-web (${INSTALLED_VER}) is ready!"

  STATE_DIR="${PI_WEB_STATE_DIR:-$HOME/.pi-web}"
  if [ -f "${STATE_DIR}/daemon.json" ]; then
    info "Detected an existing pi-web daemon; attempting graceful restart..."
    if ! pi-web restart </dev/null; then
      warn "Could not auto-restart the running daemon (it may have active tasks). Run 'pi-web restart' once finished."
    fi
  fi
else
  NPM_PREFIX="$(npm prefix -g 2>/dev/null || true)"
  warn "pi-web was installed, but 'pi-web' is not currently on PATH."
  if [ -n "$NPM_PREFIX" ]; then
    warn "Add \"${NPM_PREFIX}/bin\" to your shell PATH and re-open your terminal."
  fi
fi

printf "\nQuick start:\n  cd /path/to/your-project\n  pi-web\n\n"
