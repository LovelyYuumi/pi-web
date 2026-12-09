#!/usr/bin/env bash
set -euo pipefail

PI_WEB_REPO="${PI_WEB_REPO:-LovelyYuumi/pi-web}"
PI_WEB_REF="${PI_WEB_REF:-main}"
PI_WEB_VERSION="${PI_WEB_VERSION:-}"
RELEASE_TAG="${PI_WEB_VERSION:+v${PI_WEB_VERSION#v}}"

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
  fail "Node.js v${NODE_VERSION} detected, but Pi Studio requires Node.js >= 20.11.0."
fi
info "Node.js v${NODE_VERSION} detected."

TMP_BASE="${TMPDIR:-/tmp}"
TMP_DIR="$(mktemp -d "${TMP_BASE%/}/pi-studio-install.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

fetch_github_api() {
  local api_url="$1"
  local out_file="$2"
  local token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
  if [ -n "$token" ]; then
    curl -fsSL --connect-timeout 8 --max-time 15 \
      -H "Accept: application/vnd.github+json" \
      -H "Authorization: Bearer ${token}" \
      "$api_url" -o "$out_file" 2>/dev/null
  else
    curl -fsSL --connect-timeout 8 --max-time 15 \
      -H "Accept: application/vnd.github+json" \
      "$api_url" -o "$out_file" 2>/dev/null
  fi
}

TARBALL_URL=""
if [ "${PI_WEB_FORCE_SOURCE:-0}" != "1" ] && { [ -n "$RELEASE_TAG" ] || [ "$PI_WEB_REF" = "main" ]; }; then
  API_URL="https://api.github.com/repos/${PI_WEB_REPO}/releases/latest"
  if [ -n "$RELEASE_TAG" ]; then
    API_URL="https://api.github.com/repos/${PI_WEB_REPO}/releases/tags/${RELEASE_TAG}"
  fi

  RELEASE_JSON="${TMP_DIR}/release.json"
  if fetch_github_api "$API_URL" "$RELEASE_JSON"; then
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

  if [ -z "$TARBALL_URL" ]; then
    if [ -n "$RELEASE_TAG" ]; then
      TARBALL_URL="https://github.com/${PI_WEB_REPO}/releases/download/${RELEASE_TAG}/pi-web-${RELEASE_TAG#v}.tgz"
    else
      EFFECTIVE_URL="$(curl -fsSLI -o /dev/null -w '%{url_effective}' --connect-timeout 8 --max-time 15 "https://github.com/${PI_WEB_REPO}/releases/latest" 2>/dev/null || true)"
      if [ -z "$EFFECTIVE_URL" ]; then
        EFFECTIVE_URL="$(curl -fsSL -o /dev/null -w '%{url_effective}' --connect-timeout 8 --max-time 15 "https://github.com/${PI_WEB_REPO}/releases/latest" 2>/dev/null || true)"
      fi
      if [[ "$EFFECTIVE_URL" =~ /releases/tag/([^/?#]+)/?$ ]]; then
        FALLBACK_TAG="${BASH_REMATCH[1]}"
        FALLBACK_VER="${FALLBACK_TAG#v}"
        if [ -n "$FALLBACK_VER" ]; then
          TARBALL_URL="https://github.com/${PI_WEB_REPO}/releases/download/${FALLBACK_TAG}/pi-web-${FALLBACK_VER}.tgz"
        fi
      fi
    fi
  fi
fi

TARBALL_PATH=""
if [ -n "$TARBALL_URL" ]; then
  TARBALL_PATH="${TMP_DIR}/pi-web.tgz"
  info "Downloading release package from ${TARBALL_URL}..."
  if ! curl -fL --progress-bar "$TARBALL_URL" -o "$TARBALL_PATH"; then
    warn "Could not download the prebuilt release package. Falling back to a source build."
    TARBALL_PATH=""
  elif [ -z "$RELEASE_TAG" ] && ! tar -xOzf "$TARBALL_PATH" package/package.json | node -e '
    try {
      const pkg = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      process.exitCode = typeof pkg.bin?.piw === "string" ? 0 : 1;
    } catch { process.exitCode = 1; }
  '; then
    info "Building from source to install the piw command."
    TARBALL_PATH=""
  fi
fi

if [ -n "$TARBALL_PATH" ]; then
  info "Installing Pi Studio globally via npm..."
  npm install -g "$TARBALL_PATH" --no-audit --no-fund
else
  if [ -n "$RELEASE_TAG" ]; then
    SRC_URL="https://github.com/${PI_WEB_REPO}/archive/refs/tags/${RELEASE_TAG}.tar.gz"
  else
    SRC_URL="https://github.com/${PI_WEB_REPO}/archive/refs/heads/${PI_WEB_REF}.tar.gz"
  fi
  SRC_ARCHIVE="${TMP_DIR}/source.tar.gz"
  SRC_EXTRACT="${TMP_DIR}/src"
  mkdir -p "$SRC_EXTRACT"

  info "Building Pi Studio from source (${PI_WEB_REPO}@${RELEASE_TAG:-$PI_WEB_REF})..."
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

PACKAGE_DIR="$(npm root -g)/pi-web"
CLI_NAME="$(node -p 'require(process.argv[1]).bin?.piw ? "piw" : "pi-web"' "${PACKAGE_DIR}/package.json")"
CLI_ENTRY="${PACKAGE_DIR}/dist/cli.js"
INSTALLED_VER="$(node "$CLI_ENTRY" --version)"
info "Pi Studio (${INSTALLED_VER}) is installed. Command: ${CLI_NAME}"

if ! node "$CLI_ENTRY" setup; then
  warn "Pi CLI setup could not finish. Run '${CLI_NAME} setup' to retry, or pass '--pi-bin' to use an existing Pi CLI."
fi

STATE_DIR="${PI_WEB_STATE_DIR:-$HOME/.pi/studio}"
if [ -f "${STATE_DIR}/daemon.json" ] || { [ -z "${PI_WEB_STATE_DIR:-}" ] && [ -f "$HOME/.pi-web/daemon.json" ]; }; then
  info "Detected an existing Pi Studio daemon. Attempting a graceful restart..."
  if ! node "$CLI_ENTRY" restart </dev/null; then
    warn "Could not restart the running daemon. Run '${CLI_NAME} restart' after active tasks finish."
  fi
fi
if ! command -v "$CLI_NAME" >/dev/null 2>&1; then
  warn "The '${CLI_NAME}' command is not on PATH."
  NPM_PREFIX="$(npm prefix -g 2>/dev/null || true)"
  if [ -n "$NPM_PREFIX" ]; then
    warn "Add \"${NPM_PREFIX}/bin\" to your shell PATH and re-open your terminal."
  fi
fi

printf '\nQuick start:\n  cd /path/to/your-project\n  %s\n\n' "$CLI_NAME"
