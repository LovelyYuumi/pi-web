<h1 align="center">Pi Studio (pi-web)</h1>

<p align="center">
  <strong>Local-first AI Coding Agent Web Workbench for Pi CLI</strong><br>
  <sub>Official Pi RPC · Chat, Files, Git Diff &amp; Dockable PTY Terminal · Live Provider Quotas · Loopback-Only Zero Telemetry</sub>
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md"><strong>English</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-macOS%20(Verified)%20%7C%20Linux%20%26%20Win%20(Best--Effort)-0f172a?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Pi%20CLI-1.7.0%20RPC-1a5e57?style=flat-square" alt="Pi 1.7.0 RPC" />
  <img src="https://img.shields.io/badge/Stack-Node.js%20%C2%B7%20TypeScript%20%C2%B7%20Preact-0284c7?style=flat-square" alt="Stack" />
  <a href="https://github.com/LovelyYuumi/pi-web/releases"><img src="https://img.shields.io/github/v/release/LovelyYuumi/pi-web?style=flat-square&label=Release&color=0d9488" alt="Release" /></a>
  <a href="https://github.com/LovelyYuumi/pi-web/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/LovelyYuumi/pi-web/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="License: MIT" /></a>
</p>

---

## Why Pi Studio (pi-web)?

Pi is fast and capable in the terminal, but real engineering workflows span long architectural answers, multi-folder file & Git diff reviews, live shell runs, and multi-provider subscription tracking. **Pi Studio (`pi-web`)** turns local **Pi `1.7.0` `--mode rpc`** into a cohesive, zero-Electron local-first AI coding agent web workbench:

- **Responsive workspace**. On desktop, view the project navigator, conversation, and workbench side by side. Search by project, folder, session title, or first message. On tablets, open navigation in a drawer while keeping the conversation and inspector side by side. On phones, open directly to the conversation and switch to a full-width workbench when needed.
- **Rich AST Markdown & Syntax Highlighting**: Zero-`innerHTML` rendering using `marked.lexer` + `lowlight` HAST VNodes, framed code blocks (language label, soft-wrap toggle, copy button, and inline `Preview / Source` toggle for fenced `markdown` blocks), scrollable responsive GFM tables, GitHub callout alerts, and task lists.
- **Pi-native Provider Quotas + Local Codex CLI Unification**: Multi-provider header pill (e.g. `70% · 90%`), quota popover, and inline Settings → Provider Auth bars. Queries Antigravity ACP (prioritizing `Gemini · Weekly` with `Claude & GPT` tucked into a collapsible row), OpenAI / Codex CLI (`~/.codex/auth.json` + `~/.codex/sessions/` `rate_limits` fallback + `/wham/rate-limit-reset-credits` reset cards, automatically unified even when Pi uses `openai` OAuth), Kimi Coding, MiniMax, z.ai/GLM, OpenRouter, and DeepSeek, while aggregating local Pi today / 7-day usage for other providers.
- **Dual-Mode Workbench Terminal (Dock Pinned ↔ Unpinned)**: Switch seamlessly between a two-way **Session Sync Console** (streams turns/tools/TPS and sends prompts or `/commands` live to the main chat feed) and a real **`@xterm/xterm` Interactive PTY Shell** with one-click **Pi TUI Takeover ↔ Return to Web** (single-writer safe `.jsonl` handoff). Dragging the header or clicking Unpin pops the terminal out into a draggable, resizable, minimizable floating window without dropping the shell or WebSocket.
- **Keyboard Workflow & Cheatsheet (`⌘/`)**: `⌘B` sidebar, `⌥⌘B` / `⌘\` workbench, `⌘J` / ``Ctrl+` `` terminal, `⌘K` focus filter, `⌥⌘N` new session, `⌘,` settings, `⌥⌘T` theme, and `⌘/` native shortcuts modal (with PTY-safe Ctrl guards).
- **Unified Model / Thinking / Context Selector & Settings Center**: Searchable upward selector combining model switching (synced bidirectionally with `enabledModels` in `~/.pi/agent/settings.json` plus a "Show all" toggle), thinking depth pills, and quick context window overrides (`Default / 128K / 200K / 256K / 500K / 1M` or custom `K`, written to `~/.pi/agent/models.json`); bottom-right circular `<progress>` context meter with upward token breakdown & compaction; plus a full Settings Center for Appearance & Typography (Jade, Blueprint, Amber, and Iris palettes, each with System/Light/Dark modes, 6 offline UI/prose fonts, 6 monospace code fonts, 3 rem-based reading densities with live preview), curated model pinning/ordering, default model/thinking level, official `pi auth` provider check/API-key/OAuth login/logout, and `~/.pi/agent/models.json` custom endpoints.
- **Zero reconfiguration**: Reuses your existing local Pi models, subscriptions, API keys, extensions, and native JSONL sessions. Sibling folders in multi-folder projects are automatically passed to Pi via `--append-system-prompt`.
- **One daemon across projects**: Running `pi-web` in repo A and later in repo B reuses the same per-user local daemon while keeping each workspace and session list strictly isolated. Closing a browser tab never kills background tasks.

---

## Quick Start

### Prerequisites
- **Node.js** `>= 20.11.0` (verified on macOS + Node `v24.14.1`)
- **Pi CLI** installed on `PATH` (target & verified version: **Pi `1.7.0`**)

### Install

#### One-line installer (recommended)

```sh
curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.sh | bash
```

Checks `Node.js >= 20.11.0`, prefers the latest GitHub Release tarball, and automatically falls back to building from `main` in a temporary directory if no Release is published yet.

#### From a GitHub Release tarball

```sh
npm install -g ./pi-web-0.2.0.tgz
```

#### Build from source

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

# Restart local daemon cleanly (applied automatically on updates when idle)
pi-web restart
pi-web restart --force

# Stop local daemon (prompts for confirmation when tasks are running)
pi-web stop
pi-web stop --force

# Check for or install updates from GitHub Releases
pi-web update --check
pi-web update
```

### Resuming CLI Sessions & Built-in TUI Takeover
- Select any past session in the left sidebar to resume it; Pi native JSONL remains the single source of truth.
- Choose Simplified Chinese or English in Settings → Appearance or on the pairing screen. The preference is saved in this browser. Chat content, filenames, and terminal output retain their original language.
- At the end of a reply, Files changed lists the files Pi successfully edited or wrote during that turn. Open a filename for a preview, expand Recorded edits for the original edit, or use Workspace diff for the current Git changes. Repeated edits share one row and their line counts are cumulative. Live edits can also combine verified path aliases. Restored history groups by the paths Pi recorded. Whole-file writes without a baseline show the filename only. Turns that ran shell commands also link to the workspace Changes tab, which includes manual edits. Restored previews are shown only when the original file identity can be verified.
- Each session keeps its own unsent text and images when you switch conversations in the same tab. Choosing New Session again in the same project and working folder also restores its unsent first message. Reloading or closing the page clears these drafts.
- **Built-in vs. external TUI**: Inside the Workbench `Terminal` tab, click **Pi TUI Takeover** to hand the active session off to an interactive native `pi` TUI and auto-resume in the browser on exit. If the session is already open in an external standalone terminal `pi` process, exit that external TUI first to prevent concurrent writes to the same JSONL file.

---

## Verified Compatibility, Performance & Security

- **Verified environment**: macOS · Node `v24.14.1` · npm `11.11.0` · Pi `1.7.0` (including offline real-Pi E2E with local mock provider). Linux (`xdg-open`) and Windows (`cmd /c start`) paths are implemented but untested.
- **Measured relay overhead** (300 streamed `turn_delta` frames measured separately from model latency): `p50 = 0.039ms`, `p95 = 0.094ms`, `max = 0.529ms`.
- **Security model**: Loopback-only `127.0.0.1` binding, `Host` & `Origin` validation, `HttpOnly; SameSite=Strict` session cookies + CSRF header, 60s single-use `#fragment` handoff codes cleared immediately on load, `0700`/`0600` state files, AST-based zero-`innerHTML` Markdown rendering, strict `script-src 'self'` CSP, and server-side-only quota lookups (never exposing `apiKey`, OAuth tokens, `accountId`, or `headers` to the browser).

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

## Versioning & Releases

**v0.2.0** adds per-turn file review, Simplified Chinese and English interfaces, four color palettes, and themed selection menus. It also restores unsent drafts across chats and fixes stale updates during rapid navigation. [Full changelog](CHANGELOG.md)

- **Baseline First Release**: **`v0.1.0`**.
- **SemVer Progression** (enforced in [AGENTS.md](AGENTS.md)):
  - **Patch (`0.1.x`)**: bug fixes, UI/quota refinements, docs, and test updates.
  - **Minor (`0.x.0`)**: backward-compatible features and new capabilities.
  - **Major (`x.0.0`)**: breaking CLI, HTTP/WS protocol, or state format changes.
- **Releasing**: Bump both `package.json` and `package-lock.json`, commit to `main`, then push an annotated tag (`git tag -a vX.Y.Z -m "Release vX.Y.Z" && git push origin vX.Y.Z`) to trigger [`.github/workflows/release.yml`](.github/workflows/release.yml) (`typecheck`, `build`, tests, `npm pack`, and GitHub Release). Never overwrite an existing `v*` tag. Locally, `buildId` (`src/server/build-fingerprint.ts`) still detects uncommitted/rebuild drift for `pi-web restart`.

## License

MIT License — see [LICENSE](LICENSE).
