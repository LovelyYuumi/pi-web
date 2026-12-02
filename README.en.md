<h1 align="center">pi-web</h1>

<p align="center">
  <strong>A calm, result-first desktop browser client for the local Pi CLI</strong><br>
  <sub>Official Pi RPC Subprocess · Per-Turn Collapsible Process · Multi-Project Single Daemon · Loopback-Only Zero Telemetry</sub>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md"><strong>English</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-macOS%20(Verified)%20%7C%20Linux%20%26%20Win%20(Best--Effort)-0f172a?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Pi%20CLI-1.7.0%20RPC-1a5e57?style=flat-square" alt="Pi 1.7.0 RPC" />
  <img src="https://img.shields.io/badge/Stack-Node.js%20%C2%B7%20TypeScript%20%C2%B7%20Preact-0284c7?style=flat-square" alt="Stack" />
  <a href="https://github.com/LovelyYuumi/pi-web/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/LovelyYuumi/pi-web/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="License: MIT" /></a>
</p>

---

## Why pi-web?

Pi is fast and capable in the terminal, but reading long answers, inspecting large tool outputs, and switching across repositories can quickly turn into scroll fatigue. `pi-web` is **not** a terminal embedded in a web page—it is a quiet, editorial desktop workbench backed by real `pi --mode rpc` subprocesses:

- **Read results calmly; inspect files & diffs on demand**: Three-column AI Agent Workbench on wide screens — Antigravity-style expandable Projects/Sessions tree on the left (supporting multi-folder projects and a designated primary folder), calm per-turn collapsible conversation feed in the center, and a read-only multi-tab Workbench (`Overview`, `Files`, `Changes`) on the right.
- **Unified composer bar, Theme & Typography & Settings Center**: Searchable upward `ModelPicker` synced bidirectionally with `enabledModels` in `~/.pi/agent/settings.json` (with an instant "Show all" toggle), 5-level `ThinkingPicker`, bottom-right circular `<progress>` context meter with upward token breakdown & compaction, instant Light/Dark header & sidebar toggles plus a full **Settings Center** for Appearance & Typography (System/Light/Dark, 6 offline UI/prose fonts, 6 monospace code fonts, 3 rem-based reading densities with live preview), curated model ordering, default model/thinking level, official `pi auth` provider check/API-key/OAuth login/logout, and `~/.pi/agent/models.json` custom compatible endpoints.
- **Zero reconfiguration**: Reuses your existing local Pi models, subscriptions, API keys, extensions, and native JSONL sessions. Sibling folders in multi-folder projects are automatically passed to Pi via `--append-system-prompt`.
- **One daemon across projects**: Running `pi-web` in repo A and later in repo B reuses the same per-user local daemon while keeping each workspace and session list strictly isolated. Closing a browser tab never kills background tasks.

---

## Quick Start

### Prerequisites
- **Node.js** `>= 20.11.0` (verified on macOS + Node `v24.14.1`)
- **Pi CLI** installed on `PATH` (target & verified version: **Pi `1.7.0`**)

### Install

From a GitHub Release tarball:

```sh
npm install -g ./pi-web-0.1.0.tgz
```

Or build from source:

```sh
git clone https://github.com/LovelyYuumi/pi-web.git
cd pi-web
npm install
npm run build
npm link
```

### Usage

```sh
# Open current project directory in default browser (starts or reuses local daemon)
pi-web

# Open another repository
pi-web /path/to/another-repo

# Print URL and 60s one-time pairing code without opening browser
pi-web --no-open

# Inspect daemon status, registered projects, and active/busy sessions
pi-web status

# Stop local daemon (prompts for confirmation when tasks are running)
pi-web stop
pi-web stop --force

# Check for or install updates from GitHub Releases
pi-web update --check
pi-web update
```

### Resuming CLI Sessions
- Select any past session in the left sidebar to resume it; Pi native JSONL remains the single source of truth.
- **Boundary**: If a session is currently open inside a live terminal `pi` TUI process, exit that TUI session before resuming it in `pi-web` to prevent concurrent writes to the same JSONL file.

---

## Verified Compatibility, Performance & Security

- **Verified environment**: macOS · Node `v24.14.1` · npm `11.11.0` · Pi `1.7.0` (including offline real-Pi E2E with local mock provider). Linux (`xdg-open`) and Windows (`cmd /c start`) paths are implemented but untested.
- **Measured relay overhead** (300 streamed `turn_delta` frames measured separately from model latency): `p50 = 0.039ms`, `p95 = 0.094ms`, `max = 0.529ms`.
- **Security model**: Loopback-only `127.0.0.1` binding, `Host` & `Origin` validation, `HttpOnly; SameSite=Strict` session cookies + CSRF header, 60s single-use `#fragment` handoff codes cleared immediately on load, `0700`/`0600` state files, AST-based zero-`innerHTML` Markdown rendering, strict `script-src 'self'` CSP, and zero credential/auth-file access.

---

## Development & Testing

```sh
npm install
npm run typecheck
npm run build
npm test
npm pack
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the protocol adapter, single-writer session runtime, and security architecture.

## License

MIT License — see [LICENSE](LICENSE).
