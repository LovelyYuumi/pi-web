# Pi Studio

**A local Desktop App and browser workbench for Pi CLI.** Open Pi Studio directly as a single-window native Desktop App (macOS & Windows) or continue in your browser anytime — organize projects and sessions, and inspect files, Git diffs, and a terminal alongside the conversation.

[简体中文](README.md) · [Install and open](#install-and-open) · [GitHub Releases](https://github.com/LovelyYuumi/pi-web/releases) · [Changelog](CHANGELOG.md)

![Concept illustration of a Pi terminal in front of a browser workbench with projects, chat, and file previews.](docs/images/pi-studio-workbench.jpg)

Pi Studio does not replace Pi or provide its own model service. It runs a local Node.js service and starts Pi through the official [`pi --mode rpc`](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/rpc.md) interface. **Pi handles model calls, tool execution, context management, and native JSONL sessions. Pi Studio provides the browser interface, project organization, and workbench.** Use the same Pi profile to keep your models, sign-ins, skills, extensions, and sessions. To work directly in a terminal, keep using `pi`.

**v0.30.0** ships Pi Studio's third-generation AI Agent Harness upgrade: **Persistent Cross-Session Task DAGs (`.pi/tasks/`) with Clean-Session Contract Note Relay** (1-click `/plan` to Task Board generation, `/goal --board` hard completion gating, and 1-click clean-context session relay to eliminate long-session context rot) and **Isolated Workbench Live Web Preview with DOM Element Picker & Zero-Plugin Source Locator** (dedicated loopback port cross-origin isolation with physical `pi_web_*` cookie stripping, 60fps WebSocket HMR, live runtime error capture, and point-and-click DOM inspection that locates workspace `file:line` without Vite/Babel plugins). [Release notes](CHANGELOG.md)

## Install and open

Pi Studio supports **macOS and Windows** as either a **standalone Desktop App (no Node.js required)** or a **browser + CLI (`piw`) workbench**. Both share the exact same local daemon (`~/.pi/studio`) and can be used side by side. The managed and tested baseline is **Pi CLI 1.12.0** (backward-compatible with existing Pi `1.x` installs).

### Desktop App (Recommended, zero-setup)

Single-instance, single-window Desktop App (Tauri 2) with a bundled Node.js runtime and full local server, system tray keep-alive, in-app updates, and one-click **Open in Browser** from the tray/menu:

**macOS (one-line installer with SHA-256 check and automatic Gatekeeper authorization):**

```sh
curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.sh | bash
```

**Windows (PowerShell, downloads verified NSIS installer):**

```powershell
irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.ps1 | iex
```

You can also download `Pi-Studio-X.Y.Z-arm64.dmg` / `Pi-Studio-X.Y.Z-x64.dmg` (macOS) or `Pi-Studio-X.Y.Z-x64-setup.exe` (Windows) directly from [GitHub Releases](https://github.com/LovelyYuumi/pi-web/releases).

### Browser & CLI (`piw`)

Requires **Node.js 20.11+** and npm. If Pi is missing, it installs an official Pi release verified by SHA-256 and exposes the terminal `pi` command alongside `piw` (never overwriting an existing user-installed `pi`). Some workbench features require a newer Pi than an existing 1.x install.

#### macOS

Requires `curl` and `tar`. The installer uses a GitHub Release package when available and otherwise builds from source.

```sh
curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.sh | bash
```

If the global npm directory is not writable, the installer uses `~/.local`. Prepend `$HOME/.local/bin` to PATH as shown in the terminal or run `"$HOME/.local/bin/piw"`. The script leaves shell profiles untouched.

#### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.ps1 | iex
```

The installer uses a native npm launcher. If the global directory is not writable, it defaults to `%LOCALAPPDATA%\Pi Studio\npm`. Run the suggested `piw.cmd` command or prepend its directory to your user PATH.

Background helpers such as Git ref checks, editor detection, and browser launching no longer flash a separate console window. Commands you run in your terminal and tools you open interactively still behave as before.

<details>
<summary>Install manually or build from source</summary>

Download `pi-web-X.Y.Z.tgz` from [GitHub Releases](https://github.com/LovelyYuumi/pi-web/releases) and substitute the actual filename below. The release provides a checksum; see [Project origin and verification](docs/PROJECT-ORIGIN.md) for instructions.

```sh
npm install -g ./pi-web-X.Y.Z.tgz
piw setup
```

To build from source (requires Git):

```sh
git clone https://github.com/LovelyYuumi/pi-web.git
cd pi-web
npm ci
npm run build
npm link
piw setup
```

</details>

### Open your first project

```sh
cd /path/to/your-project
piw
```

`piw` starts or reuses the local service and opens the default browser, preferring `http://127.0.0.1:4721`. If no model is available, connect a provider in the workbench. Opening the workbench itself does not require a Chrome extension or a third-party agent account. To use another local browser, run `piw --no-open` and open the one-time link printed in the terminal within 60 seconds.

Use `piw` day to day. `pi-web` is the repository and package name and remains a compatibility command. If an older install lacks `piw`, update it or rebuild and run `npm link` again.

## What you can do

![Actual workbench screenshot: a sample project and its sessions on the left, a Pi conversation in the center, and a project README preview on the right.](web/src/guide/images/overview-en.jpg)

*The sample project, Tide Notes: open a file mentioned by Pi without leaving the conversation.*

| Workflow | What the workbench does |
| --- | --- |
| **Continue or branch a chat** | Search, pin, archive, and copy sessions with automatic first-turn session titling. Revisit the native session tree or fork from a past message to edit and resend it. A project can group multiple local folders; you can also start a chat without a project. |
| **Pick up work** | Waiting for you filters chats that need input. Open Session summary in a project chat to inspect the latest checks, subtasks, documents and images. Switch between last-turn and session changes or search the timeline by prompt, filename or `#turn`. |
| **Inspect code changes** | Use the unified single-row workbench with side-by-side file preview/editing, right-click tab batch-close actions, and a collapsible, resizable right file tree (inline filter, Git status badges, All / Changed toggle, plus a `+` launcher tab). The **Changes** tab delivers an IDEA-grade Git workstation across **Session / Working Tree / Branch Diff / Git Log** with one-click **Full Screen Split Review** (compacted diff tree, Reviewed checkboxes, pure-SVG commit graph, Shift-click commit-range diff, Fetch/Pull/Merge/Rebase, AI conflict assist & IntelliJ IDEA launch), plus file/hunk staging, AI commit messages, pushes, and GitHub PRs (`gh` required). |
| **Work on changes in parallel** | Create a Git worktree session from the root of a repository with at least one commit. It uses a separate checkout and branch, not an operating-system sandbox. Checkpoint rollback checks what can be reverted before attempting to undo tracked file changes and move the session branch. |
| **Plan, review, Hooks & 4-tier guard** | Use `/plan` for read-only planning, `/goal` for autonomous execution (with mid-flight and paused goal editing), `/review` to review changes, `/btw` for zero-pollution side questions, `/recap` for progress snapshots, and `/init` to draft `AGENTS.md`, backed by Daemon LSP code intelligence (post-edit incremental diagnostics), managed `bg_process`, and isolated `browser_verify` with Delivery Artifact gating. A unified 4-tier local permission guard (**Read-only / Ask Sensitive / Auto / Full Access**) with Shell AST parsing and **Hooks & Gates** (with `.claude/settings.json` discovery) governs code tools, shell commands, and Computer Use; third-party ACP approvals stay separate. |
| **Quota burn & local usage** | Select speed for performance, cache for tokens and cost, or ⓘ for turn details and model settings. Press Esc to close. Checks stay in the conversation. Repair and retest actions only append to the draft. The top-right **Provider Quota & Usage** popover supports per-model expandable breakdowns and jumps straight to **Settings → Usage & limits**, pairing local token trends/cache hit rate/TPS with 7/30-day remaining quota curves and estimated daily consumption in percentage points. Zero cloud reporting. |
| **Context breakdown, handoff & local memory** | Connect a model on the welcome screen, preview themes on demand or replay the guide later. Configure global or per-model context caps, inspect live token breakdown from the context ring (system / MCP tools / chat / tool outputs / thinking), hand off to a fresh session via `/handoff`, and manage transparent local cross-session memories under **Settings → Memory**. |
| **Multi-agent, Task DAG & Live Preview** | Enables Pi 1.11 Codemode orchestration by default with collapsible nested tool trees and full Diff/revert tracking; supports `workspace: "worktree"` isolated subagents with resumable session handles; adds Workbench **Tasks** (`.pi/tasks/` persistent DAG boards with 1-click clean-session contract relay) and **Preview** (cross-origin isolated live web preview, viewport presets, runtime error drawer, and DOM Element Picker with zero-plugin `file:line` source lookup); plus a sidebar **Mission Control** view across pending approvals, active sessions, task boards, subagents, background processes, worktrees, and Memory Lesson Drafts. |
| **Schedule local tasks** | Select a model, thinking level, and schedule for a standalone or project task. Check the run history in the workbench. Tasks can run with the browser closed as long as the local service stays running. They cannot rely on interactive approvals, and not all providers are supported. |
| **Themes & seamless reconnect** | Switch between 2 dual-mode standard palettes (Jade, Blueprint) and 4 flagship optical FX themes (**Obsidian Prism**, **Molten Forge**, **Glacial Aurora** for dark, and **Sakura Glass** for light, with smart light/dark memory pairing, 6-tier theme-reactive reasoning slider, low-CPU offscreen backdrop, luminous HUD, 30-day heatmap, and dynamic Favicon); includes a resizable sidebar, multi-skill composition, inline workspace screenshot previews in chat, and automatic recovery across daemon restarts or rebuilds. |

The bilingual User Guide is bundled for offline reading. Open the command palette with `⌘K` on macOS or `Ctrl+K` on other platforms to find projects, sessions, files, or actions. See the in-app shortcut reference for details.

## Optional integrations

![Concept illustration: the browser workbench connects to Pi, which can use optional web, image, and third-party tools.](docs/images/pi-studio-integration.jpg)

- **Models and accounts**: Use an existing Pi profile or configure providers and custom endpoints in the workbench. The quota panel displays data available for the current provider and account; some sources report local usage rather than remaining subscription quota.
- **Subscriptions and Qoder direct API**: Sign in directly from onboarding or **Settings → Connect account** using native Pi OAuth for **Google AI Ultra** (built into Pi 1.9.0+, no third-party extension needed), **OpenAI Codex**, Claude, GitHub Copilot, and more. For Qoder, connect directly through **Local Magpie Gateway** (or Onboarding Step 2) for one-click verified Magpie install, silent tray startup, true TPS, and full context — or optionally use official Qoder CLI via ACP. The composer shield can adjust recognized ACP tool prompts for the current session without changing the saved provider policy. [Integration details](PI-INTEGRATION.md#随包提供的-pi-扩展和按需接入)
- **Public web search & browser control**: Built-in public web search and page fetching (`pi-studio-web`) auto-enables in the background on startup when running Node.js 22.19+ (unless offline or explicitly disabled). Agent control of a signed-in browser is a separate feature that needs authorization: OpenCLI requires Node.js 20.18.1+, Chrome, and Browser Bridge; the Playwright adapter can use an authorized Chrome or Edge extension instead.
- **Desktop Computer Use**: Requires a supported desktop driver, an interactive desktop, and system permissions. Approval follows the unified bottom-bar 3-tier permission guard (**Full Access** auto-runs, **Ask Sensitive** prompts per scope, **Read-only** blocks). macOS requires Accessibility and Screen Recording permissions; Windows needs an unlocked desktop. Screenshots may be sent to the selected model and saved in session history.
- **Image generation**: Automatic mode prefers an available Pi image model, then a signed-in local Codex CLI, then image models exposed by a running local Magpie gateway. Select Qoder · ImageGen manually when Qoder CLI 1.1.74+ is installed. Use the composer’s image button or `/generate-image`; outputs go to `.pi-studio-images/` in the session working directory and render inline as clean gallery cards with hover actions and a bottom created-image file strip.

The interactive shell, built-in Pi TUI, and interactive Pi authentication need a PTY. Pi Studio uses an optional PTY dependency and can fall back to `python3` on macOS. Ordinary chat does not require a PTY.

## Local data and permissions

- **Connection**: The service listens only on `127.0.0.1`, checks request origins, and pairs through a one-time link. It is not a public server or a multi-user hosting platform.
- **Data**: Pi still manages native sessions and configuration. The default Pi profile is `~/.pi/agent`, and Pi Studio’s service state defaults to `~/.pi/studio`. Both depend on your profile and directory choices.
- **Execution**: Studio defaults to **Ask Sensitive** when no permission preference is saved. Changes made with the composer shield update its indicator and confirmation together, without reloading the page or sending the draft. The global default applies only to new chats and unused drafts without an explicit choice. ACP still requires **Full Access** for the session and follows its own approval policy. The workbench scopes project file operations to project roots. Agents, extensions, and shells run with their actual process permissions; worktrees and tool approvals are not OS sandboxes.
- **Remembered approvals**: In **Ask Sensitive**, remembering an approval does not grant blanket access. For example, a shell grant matches the same tool, exact command text, and working directory; a grant for an ordinary write outside the project is scoped to the tool and target directory. Grants survive reopening the saved chat on a branch that includes the approval, but do not carry into new chats, including forks. Use `/permission clear-rules` to revoke remembered tool approvals across that chat’s branches.
- **Network**: Local operation does not mean offline inference. Models, sign-ins, quota checks, installers, and web tools may contact their respective services. `--offline` is passed through to Pi and disables selected Studio network features; it is not a network firewall.

[Data locations, network requests, and permission boundaries](PI-INTEGRATION.md#本机数据权限与网络边界)

## Common commands

| Command | Use |
| --- | --- |
| `piw [directory]` | Open the workbench in your browser. Pass the directory explicitly to re-add a removed project. |
| `piw --app [directory]` | Launch or focus the single-instance Desktop App and switch to the directory (falls back to browser if not installed). |
| `piw setup` / `piw setup --managed` | Check Pi or explicitly select the managed version. |
| `piw status [--json]` | Inspect the service and active sessions. |
| `piw doctor [--network]` | Diagnose the local setup and optionally check network access. |
| `piw restart` / `piw stop` | Restart or stop the service. Running tasks are protected by default. |
| `piw update [--check]` | Install or check for an update from GitHub Releases. |
| `piw --help` / `piw help <command>` | See global options or help for a specific command. |

Reloading the browser reconnects to the running service; it does not restart it or load new backend code. After an update or rebuild, use `piw restart` if the old service is still running (or choose **Restart and apply** when offered). Let running tasks finish first. Open tabs reconnect and reload automatically when the replacement service is ready at the same address and port, as long as the pairing is still valid.

## Development and reference

```sh
npm ci
npm run typecheck
npm run build
npm test
```

The full suite requires Pi on `PATH`. Without Pi, run `npx vitest run --exclude test/integration/real-pi-e2e.test.ts`. After building, use `node scripts/test-real-pi.mjs` to verify the official Pi baseline against local mock providers, and `node test/browser/workspace-smoke.mjs` to exercise the workbench in Chromium or Chrome. The macOS release gate also runs the focused workspace permission and TPS browser regressions, then installs and smoke-tests the exact `.tgz` before publishing it. The macOS and Windows CI matrix with Node 20 and 22 does not cover every provider, browser, or desktop environment.

[Architecture](ARCHITECTURE.md) · [Pi integration and extensions](PI-INTEGRATION.md) · [Changelog](CHANGELOG.md) · [Project origin and verification](docs/PROJECT-ORIGIN.md)

Pi Studio was started by [Yuumi (LovelyYuumi)](https://github.com/LovelyYuumi) and is licensed under the [MIT License](LICENSE).
