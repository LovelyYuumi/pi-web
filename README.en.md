<h1 align="center">Pi Studio</h1>

<p align="center">
  <strong>Local-first AI Coding Agent Web Workbench for Pi CLI</strong><br>
  <sub>Official Pi RPC · Chat, Files, Git Diff &amp; Dockable PTY Terminal · Live Provider Quotas · Loopback-Only Zero Telemetry</sub><br>
  Run <code>piw</code> from your terminal
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README.en.md"><strong>English</strong></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-0f172a?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Pi%20CLI-1.8.0%20RPC-1a5e57?style=flat-square" alt="Pi 1.8.0 RPC" />
  <img src="https://img.shields.io/badge/Stack-Node.js%20%C2%B7%20TypeScript%20%C2%B7%20Preact-0284c7?style=flat-square" alt="Stack" />
  <a href="https://github.com/LovelyYuumi/pi-web/releases"><img src="https://img.shields.io/github/v/release/LovelyYuumi/pi-web?style=flat-square&label=Release&color=0d9488" alt="Release" /></a>
  <a href="https://github.com/LovelyYuumi/pi-web/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/LovelyYuumi/pi-web/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="License: MIT" /></a>
</p>

---

## Why Pi Studio?

Pi Studio runs the official Pi CLI in `--mode rpc` and brings its conversations, project files, and Git diffs into a local browser workspace. The integration uses Pi `1.8.0` as its compatibility baseline and follows new stable Pi releases.

- **Quiet Instrument Design System (`v0.13.0`) & Responsive Workspace**: 4 architectural palettes (Jade / Blueprint / Amber / Iris × Light & Dark) with WCAG AA contrast and 3 density tiers; centered empty-session hero composer (smart downward model picker) with smooth FLIP docking on first message; signature **Work Trace** activity sparkline + vertical timeline spine; slim 5-slot 44px HeaderBar with overflow menu; and overlay Workbench drawer on tablet/narrow screens so the conversation column never gets crushed. On phones, switch cleanly between full-width conversation and workbench views.
- **Rich AST Markdown & Syntax Highlighting**: Zero-`innerHTML` rendering using `marked.lexer` + `lowlight` HAST VNodes, framed code blocks (language label, soft-wrap toggle, copy button, and inline `Preview / Source` toggle for fenced `markdown` blocks), scrollable responsive GFM tables, GitHub callout alerts, and task lists.
- **Pi-native Provider Quotas + Local Codex CLI Unification**: Multi-provider header pill (e.g. `70% · 90%`), quota popover, and inline Settings → Provider Auth bars. Queries Antigravity ACP (prioritizing `Gemini · Weekly` with `Claude & GPT` tucked into a collapsible row), OpenAI / Codex CLI (`~/.codex/auth.json` + `~/.codex/sessions/` `rate_limits` fallback + `/wham/rate-limit-reset-credits` reset cards, automatically unified even when Pi uses `openai` OAuth), Kimi Coding, MiniMax, z.ai/GLM, OpenRouter, and DeepSeek, while aggregating local Pi today / 7-day usage for other providers.
- **Dual-Mode Workbench Terminal (Dock Pinned ↔ Unpinned)**: Switch seamlessly between a two-way **Session Sync Console** (streams turns/tools/TPS and sends prompts or `/commands` live to the main chat feed) and a real **`@xterm/xterm` Interactive PTY Shell** with one-click **Pi TUI Takeover ↔ Return to Web** (single-writer safe `.jsonl` handoff). Dragging the header or clicking Unpin pops the terminal out into a draggable, resizable, minimizable floating window without dropping the shell or WebSocket.
- **Keyboard Workflow, Global `⌘K` Palette & Cheatsheet (`⌘/`)**: `⌘K` opens the 5-domain command palette (Sessions, Projects, Files via incremental workspace index, Commands/Skills, Actions/Settings with `@`/`#`/`/`/`>`/`!` prefixes and `⇧Enter` file mention insertion), `⇧⌘F` focuses sidebar search, `⌘B` sidebar, `⌥⌘B` / `⌘\` workbench, `⌘J` / ``Ctrl+` `` terminal, `⌥⌘N` new session, `⌘,` settings, `⌥⌘T` theme, and `⌘/` native shortcuts modal (with PTY-safe Ctrl guards).
- **Git delivery, worktrees, and atomic checkpoints**: Create isolated Git worktree chats, stage or unstage hunks, draft commit messages, push, open a pull request, and restore conversation and file checkpoints together.
- **Scheduled tasks**. Schedule one-time or recurring briefings, reminders, and project work from the sidebar. Choose the model and thinking level per task. Run it on demand or open its run history at its own URL. Tasks run while the local service is active, even with the browser closed.
- **Chats without a project**. Choose No project above the composer before sending the first message. These chats have their own section in the sidebar and use a Pi Studio-managed working directory for the terminal and file preview.
- **Projects and files**. Expand or collapse all projects from the sidebar. In an external file preview, copy its full path or show the file in your system file manager. Verified Qoder file edits are included in the chat change summary.
- **Full-Width Pi `1.8.0` Configuration Center (`⌘,`)**: Kept-alive workspace organizing 14 panels across 4 groups (*Studio*, *Models & Auth*, *Pi Core & Trust*, *Ecosystem*) with a contextual scope bar (`This browser`, `Current Pi config`, and `[Global ~/.pi | Current project]` dual-scope toggle):
  - **Appearance, Models, Auth & Custom Endpoints**: 4 Architectural Jade & companion palettes, System/Light/Dark modes, 7 interface and 6 monospace font presets, curated `enabledModels` ordering, official `pi auth` OAuth/API-key flows, and Schema-validated `models.json` endpoints.
  - **Dual-Scope Core Settings & Trust Audit**: Manage `defaultTools`, `codemode`, `compaction`, `branchSummary`, `retry`, `transport`, `httpProxy`, and timeouts with source pills and one-click *Restore inheritance*; visually inspect `.pi/*` and `.agents/skills` before approving, denying, or restoring `trust.json` inheritance; edit the `AGENTS.md` / `CLAUDE.md` ancestor chain and `SYSTEM.md` / `APPEND_SYSTEM.md` (with safe `$HOME` `.md` symlink support for global `~/.pi/agent/*` context files while preserving the symlink).
  - **Packages, Universal MCP Center & Importer, Skills, Prompts & TUI**: Install/update Pi packages, toggle `builtin:*`, filter package assets, and search npm `keywords:pi-package` alongside folded third-party agent presets; manage global/project `mcp.json`, import from 6 external AI clients (Claude Desktop, Claude Code, Cursor, VS Code, Codex TOML, OpenCode — safely disabled by default with `command`/`args` splitting and `${ENV_VAR}` conversion), run isolated single-server connection probes and OAuth flows, and configure Web Tools presets, `SKILL.md` frontmatter, `prompts/*.md` with live argument expansion, `keybindings.json`, and `themes/*.json`.
- **Zero reconfiguration**: Reuses your existing local Pi models, subscriptions, API keys, extensions, and native JSONL sessions. Sibling folders in multi-folder projects are automatically passed to Pi via `--append-system-prompt`.
- **One daemon across projects**. Running `piw` in repo A and later in repo B reuses the same per-user local daemon while keeping each workspace and session list strictly isolated. Closing a browser tab never kills background tasks.

---

## Quick Start

### Prerequisites
- **Node.js** `>= 20.11.0` (verified on macOS + Node `v24.14.1`)
- **Pi CLI**. Pi Studio reuses an existing Pi 1.x or downloads and verifies the official Pi 1.8.0 binary.
- **Terminal backend**. The interactive terminal and sign-in flows use the optional dependency `@lydell/node-pty` (Windows ConPTY, macOS, Linux; no Python needed). On macOS and Linux Pi Studio falls back to `python3` when it is unavailable. If neither works, the terminal explains why and chat and the workbench keep working.

### Install

#### One-line installer (recommended)

```sh
curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.sh | bash
```

The installer checks for Node.js 20.11.0 or newer. It uses the latest GitHub Release tarball when it contains `piw` and builds from `main` otherwise.

#### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.ps1 | iex
```

It performs the same steps as `install.sh` with the same optional `PI_WEB_*` environment variables.

#### From a GitHub Release tarball

Download a release that includes `piw` and substitute its filename for `pi-web-X.Y.Z.tgz`. [GitHub Releases](https://github.com/LovelyYuumi/pi-web/releases)

```sh
npm install -g ./pi-web-X.Y.Z.tgz
piw setup
```

The first launch also checks for Pi CLI. The managed installation lives in Pi Studio's local data directory.

#### Build from source

```sh
git clone https://github.com/LovelyYuumi/pi-web.git
cd pi-web
npm install
npm run build
npm link
```

Pi Studio's terminal command is `piw`. The repository and npm package are named `pi-web`, which is also available as a compatibility command. Earlier release packages use `pi-web`. If you installed from source with `npm link`, rebuild and rerun `npm link` to add `piw`.

### Chrome, chats, and images

Select **User guide** at the bottom of the sidebar for illustrated steps covering your first chat, skills, image generation, the workbench, and shortcuts. Click a screenshot to enlarge it. The guide ships with Pi Studio and works offline. Choose Simplified Chinese or English in the guide header to update the shared interface language.

- **Browser & Computer Use**. Both controls ship enabled. Open Settings → Browser & Computer Use to manage them independently. A standard install includes OpenCLI 2.0.3 on Node.js 20.18.1+. Enable [Browser Bridge](https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk) in your usual Chrome profile. Tasks open their own tab using your site sign-ins. Choose Playwright · Chrome or Edge in settings to share an open tab through the Playwright extension. Desktop actions use the platform Cua Driver in interactive sessions. macOS requires Accessibility and Screen Recording, Windows requires an unlocked desktop, and Linux requires a graphical session. Screenshots may be sent to the model and retained in Pi session history. Public search is separate under MCP servers.
- **Projects, Isolated Git Worktrees & Session Organization**. Native directory pickers support multi-folder selection, and setting a folder as default pins it to the top. Built-in [`project-session-scope.mjs`](extensions/project-session-scope.mjs) keeps sessions strictly isolated per project. Full Git repositories support **first-class isolated Git Worktree parallel sessions** (strictly confined workspace root, file tree, Git panel, PTY terminal, and subagents, SHA-256 single-use approval for `.pi/worktree-setup.sh`, conservative clean-tree bring-back with automatic `git merge --abort` on conflict, safety-checked cleanup, and startup orphan detection). Sidebar supports *All / Running / Unread / Pinned* filters, session pinning, monotonic cross-tab unread cursors, and a dedicated Archived Chats workspace view.
- **Plan, Review, Permissions, Branch Tree, Queue & Safe Attachments**. Navigate previous prompts with `↑`/`↓`, drag workspace files to insert `@path`, attach external plain-text files through a secret-redacted preview modal (blocking `.env`, keys, and auth/MCP configs), and edit, reorder, delete, or `steer` host-staged queued follow-ups inline. Includes read-only [`/plan`](extensions/plan-mode.mjs) (with approve-to-execute or atomic handoff into [`/goal`](extensions/goal-mode.mjs)), read-only [`/review`](extensions/code-review.mjs), 3-mode [`/permission`](extensions/permission-guard.mjs) capsule (`read-only` / `ask-risky` with 60s fail-closed confirmation / `standard`), native [`/tree`](extensions/session-tree.mjs) branch drawer, isolated `/fork` & inline edit-and-resend, `/grill-me`, and [`/export`](extensions/session-export.mjs). Full URL hash routing preserves active project, session, config panel, scope, archive view, and workbench tabs across reloads.
- **Layered Split Diff, Safe Git Control Plane, Source Editing & External Editors**. The Workbench starts collapsed by default and maximizes via `⌥⌘M` / `⇧⌘M`. **Changes → Git workspace** provides layered **Staged / Unstaged / Untracked** Split syntax-highlighted diffs with line comments and one-click AI Review, plus local branch checkout/creation, stage/unstage, `mtimeMs`/`size`-guarded discard, and index-fingerprint-checked commits. Open files directly in allowlisted external editors (*Antigravity*, *Cursor*, *VS Code*, *Zed*), edit source files with conflict & secret guards, or preview local HTML in a live sandbox.
- **Local-First Diagnostics (`piw doctor`)**. Run `piw doctor` (with `--json` or opt-in `--network`) to verify Node.js, Pi CLI baseline, PTY backend, daemon build-fingerprint parity, config schemas, Git, and external editors with zero telemetry and zero secrets printed.
- **Hidden files, context menu on files & folders**. Workbench → Files displays dot-prefixed hidden directories and files by default (with a toolbar show/hide toggle and automatic refresh of expanded folders on workspace changes). Right-click any folder or file (or open its `···` menu) to reveal it in Finder/Explorer/file manager, edit files, copy its full or relative path, or add `@path` directly to chat.
- **Generate images**. Detect available models under Settings → Image generation. Automatic mode prefers a configured Pi image model and falls back to a locally signed-in Codex CLI when it supports image generation. Select Qoder · ImageGen manually to use Credits from a signed-in Qoder CLI 1.1.74 or newer. The image button or `/generate-image` adds a removable tag to the composer. Enter a description to generate an image. Adding an installed `/skill:name` lets the agent load the skill and call the image tool. Outputs are saved under `.pi-studio-images` in the project.
- **Background notifications & managed Pi**. Turn on background task notifications under Settings → Local service and keep a Pi Studio tab connected, or switch to the SHA-256 verified managed Pi CLI `1.8.0` bundle (`piw setup --managed`) whenever local `PATH` lags behind.

### Usage

```sh
# Open current project directory in default browser (starts or reuses local daemon)
piw

# Open another repository
piw /path/to/another-repo

# Print a one-time link for another browser (valid for 60 seconds)
piw --no-open

# Inspect daemon status, registered projects, and active/busy sessions
piw status

# Restart local daemon cleanly (applied automatically on updates when idle)
piw restart
piw restart --force

# Stop local daemon (prompts for confirmation when tasks are running)
piw stop
piw stop --force

# Check for or install updates from GitHub Releases
piw update --check
piw update
```

### Connecting Antigravity and Qoder International

1. Go to **Settings → Provider sign-in → ACP accounts**, then choose **Install and connect** or **Connect account**. Pi Studio reuses existing components. If Qoder CLI is missing, Pi Studio installs the official npm-compatible build in the current Pi profile.
2. Complete sign-in with Google or Qoder in your system browser. Qoder can reuse an existing official CLI login. If desktop sign-in cannot open, run `/login antigravity-acp` or `/login qoder-acp` in the interactive Pi terminal.
3. Once the card shows available models, choose the provider in the composer model picker. With favorites enabled, use **Show all** or add the models in **Model settings**. Use `/model` in the Pi terminal.

The official Qoder CLI handles turns via ACP using your international account Credits. It receives your current request and recent Pi conversation text on follow-up turns. Pi Studio displays confirmation when Qoder requests tool permission. Use **Workbench → Changes** to inspect files changed by Qoder. The vendors determine account entitlements and usage. [Qoder ACP documentation](https://docs.qoder.com/cli/acp)

**Antigravity ACP** uses a community Pi extension. Pi Studio requests `pi-antigravity-acp-provider@0.1.23` on a fresh install and can reuse an installed copy. Pi Studio exposes this provider's Gemini options in its model catalog. The default path in that version signs in and runs prompts and tool calls through Google's ACP runtime. For the quota display, the extension sends `/usage` in a separate ACP session. The runtime stores Google credentials per Pi profile. The extension reads the local credential file to check sign-in state, and Pi's auth store records a sign-in marker. [Extension source at 0.1.23](https://github.com/zacbemis/pi-antigravity-acp-provider/tree/v0.1.23)

**Personal accounts (checked December 7, 2026).** Google permits third-party interfaces to run the unmodified Antigravity runtime through supported interfaces such as ACP. Section 6 prohibits using personal credentials or entitlements directly outside the runtime, turning it into a raw model proxy for an external agent loop, or sharing, pooling, or reselling individual entitlements. In the reviewed default path, the ACP session drives the model and tool calls. This assessment depends on the extension and runtime versions in use. Google says violations may suspend Antigravity access, with an appeal process and no impact on the broader Google account from this enforcement. For direct Gemini API access, configure a Gemini API key in **Provider sign-in → Google Gemini**. Organization-managed services are subject to the administrator's applicable terms. [Google terms §6](https://antigravity.google/terms/) · [Official FAQ](https://antigravity.google/docs/faq/) · [Official ACP documentation](https://antigravity.google/docs/cli/acp/)

### Resuming CLI Sessions & Built-in TUI Takeover
- Select any past session in the left sidebar to resume it; Pi native JSONL remains the single source of truth.
- Choose Simplified Chinese or English in Settings → Appearance & typography → Language & region, just below the live preview, or on the pairing screen. The preference is saved in this browser. Chat content, filenames, and terminal output retain their original language.
- At the end of a reply, Files changed lists the files Pi successfully edited or wrote during that turn. Open a filename for a preview, expand Recorded edits for the original edit, or use Workspace diff for the current Git changes. Repeated edits share one row and their line counts are cumulative. Live edits can also combine verified path aliases. Restored history groups by the paths Pi recorded. Whole-file writes without a baseline show the filename only. Turns that ran shell commands also link to the workspace Changes tab, which includes manual edits. Restored previews are shown only when the original file identity can be verified.
- Each session keeps its own unsent text and images when you switch conversations in the same tab. Choosing New Session again in the same project and working folder also restores its unsent first message. Text and command tags can be recovered on reload within the same tab. Image attachments stay in memory.
- **Built-in vs. external TUI**: Inside the Workbench `Terminal` tab, click **Pi TUI Takeover** to hand the active session off to an interactive native `pi` TUI and auto-resume in the browser on exit. If the session is already open in an external standalone terminal `pi` process, exit that external TUI first to prevent concurrent writes to the same JSONL file.

---

## Verified Compatibility, Performance & Security

- **Verified environment**: macOS · Node `v24.14.1` · npm `11.11.0` · Pi `1.8.0` (including offline real-Pi E2E with local mock provider). Linux and Windows are covered by the CI matrix (`ubuntu-latest`, `macos-latest`, `windows-latest` × Node 20 and 22); the hands-on verification so far was on macOS.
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

**v0.15.0** adds OpenCLI, an illustrated task guide, one-click connection links, and verifiable release provenance. Run `piw help <command>` for command-specific options or `piw status --json` for scripts.

**v0.15.2** fixes local browser sign-in for OpenAI Codex, Claude, and Radius and corrects the available sign-in and API key actions in Provider settings.

**v0.18.4** saves generation speed (TPS) and the original model settings for new replies, so you can compare them after reopening a session. It does not estimate missing historical data. [Release notes](CHANGELOG.md#0184---2026-12-09)

**v0.18.3** adds session-only ACP auto-approval for Qoder and Antigravity in the shield menu next to the composer. Global and per-provider policies remain in Settings. [Release notes](CHANGELOG.md#0183---2026-12-09)

**v0.16.0** adds a dedicated scheduled tasks page and sidebar updates, restores turn navigation, improves Qoder file review, and refreshes the bilingual guide. [Release notes](CHANGELOG.md#0160---2026-12-08)

**v0.18.0** adds projectless chats, in-app fullscreen, and a direct macOS appearance option. A configurable Computer Use approval policy cuts repeated prompts. This release also fixes clipped controls in question panels and historical diffs disappearing after an unrelated folder was added. [Release notes](CHANGELOG.md#0180---2026-12-08)

**v0.17.0** adds appearance profiles, live typography previews, separate light and dark styling, and independent type sizes. Chat Markdown has updated spacing, lists, quotes, and scrolling for wide content. [Release notes](CHANGELOG.md#0170---2026-12-08)

**v0.16.2** checks for updates more often and checks again when you return to the page or reconnect. A new release triggers a one-time notification and marks the version in the sidebar. To upgrade from an earlier version, select the sidebar version and choose **Check for updates**, or run `piw update`. [Release notes](CHANGELOG.md#0162---2026-12-08)

**v0.14.1** brings Google Antigravity and Qoder International account setup to **Provider sign-in → ACP accounts**. The Google Gemini row accepts a Gemini API key.

**v0.14.0** adds Browser & Computer Use settings. Connect an authorized tab in an existing Chrome or Edge profile, or use desktop controls to capture a window, click and type. New users can connect a model from the welcome screen. Save settings in the page or editor header. Each project row has a + button for a new chat and a ⋯ menu for project actions. This release also updates Qoder thinking levels, model selection and refresh after OAuth sign-in. The reference Pi version is `1.8.0`. [Full changelog](CHANGELOG.md)

- **Baseline First Release**: **`v0.1.0`**.
- **SemVer Progression**:
  - **Patch (`0.1.x`)**: bug fixes, UI/quota refinements, docs, and test updates.
  - **Minor (`0.x.0`)**: backward-compatible features and new capabilities.
  - **Major (`x.0.0`)**: breaking CLI, HTTP/WS protocol, or state format changes.
- **Releasing**. Bump both `package.json` and `package-lock.json`, commit to `main`, then push an annotated tag (`git tag -a vX.Y.Z -m "Release vX.Y.Z" && git push origin vX.Y.Z`). The workflow typechecks, builds, tests, packs, and publishes the GitHub Release. Published tags are immutable. The local `buildId` detects when the running daemon needs a `piw restart`. [Release workflow](.github/workflows/release.yml)

## License

Pi Studio was founded by **Yuumi (LovelyYuumi)** and is available under the [MIT License](LICENSE). See [project identity and release verification](docs/PROJECT-ORIGIN.md) for official channels, branding, and signed build provenance.
