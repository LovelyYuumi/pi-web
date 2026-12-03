# AGENTS.md — Pi Studio Engineering & Release Rules

This file defines mandatory conventions for contributors and coding agents working in this repository.

Use **Pi Studio** for the product and `piw` in command examples and UI instructions. `pi-web` identifies the repository, the npm package, and the compatibility command.

## 1. Versioning & Release Rules (SemVer)

- **Baseline First Release**: **`v0.1.0`** (tagged first release).
- **Two-Layer Version Model**:
  1. **Semantic Version (`package.json` + Git Tag `vX.Y.Z`)**: The authoritative distribution version reported by `piw --version` and `piw status`. `piw update` checks it against GitHub Releases.
  2. **Local Build Fingerprint (`buildId`)**: Deterministic 16-char SHA-256 fingerprint computed by `src/server/build-fingerprint.ts` from `package.json`, core compiled server entrypoints, and `dist/web/index.html`, used locally to detect stale running daemons across rebuilds without requiring a SemVer bump on every local iteration.
- **When Publishing Any New Release After `v0.1.0`**:
  - Always bump SemVer consistently in **both** `package.json` and `package-lock.json` (`"version"` and `packages[""].version`):
    - **Patch (`0.1.x`)**: Bug fixes, UI/CSS polish, parser/quota fixes, test/doc improvements, non-breaking tweaks.
    - **Minor (`0.x.0`)**: Backward-compatible new features, new Workbench tabs/capabilities, new shortcuts, new provider integrations.
    - **Major (`x.0.0`)**: Breaking CLI flags, HTTP/WebSocket API contract changes, state directory/format changes, or dropped compatibility.
  - Maintain user-visible additions, changes and fixes under `## 未发布` in `CHANGELOG.md`. At release, move them under `## [X.Y.Z] - YYYY-MM-DD` and leave the unreleased heading for the next iteration. The GitHub Release uses that version’s entry.
  - Update version notes in `README.md` / `README.en.md` when releasing feature updates or milestones.
  - Commit cleanly on `main`, then create an **annotated tag** (`git tag -a vX.Y.Z -m "Release vX.Y.Z"`) and push `git push origin main && git push origin vX.Y.Z`.
  - Pushing `v*` automatically triggers `.github/workflows/release.yml`, which runs `typecheck`, `build`, deterministic Vitest tests, `npm pack`, and publishes the GitHub Release with `pi-web-X.Y.Z.tgz`.
  - **Immutable Tags**: Never move, delete, or overwrite an already-published `v*` tag; always bump to the next patch version instead.

## 2. Pi CLI Version Alignment Policy

- **Authoritative Pi CLI Baseline**: **`1.8.0`**. Pi Studio must always track the latest stable `@earendil-works/pi-coding-agent` (`earendil-works/pi`) release. Never develop new capabilities against an older Pi baseline.
- **Mandatory Version-Tracking Workflow**: Whenever Pi ships a new stable release, and before starting any major milestone, audit the upstream `CHANGELOG.md` and `schemas/*.schema.json`, then synchronize in the same change (or at milestone kickoff):
  1. `src/pi/install.ts`: bump `VERSION` and all 6 platform `SHA256` digests, verified against the official `earendil-works/pi` GitHub Release assets (`SHA256SUMS`).
  2. `src/pi/discovery.ts`: update the reference version threshold and warning messages.
  3. Referenced/bundled Pi JSON Schemas (`settings`, `mcp`, `models`, `keybindings`, `theme`) and any RPC or config adaptations required by upstream breaking changes.
  4. `test/fixtures/fake-pi.mjs` and `test/integration/real-pi-e2e.test.ts` (verify real-Pi E2E against the new baseline).
  5. Documentation: this baseline version, `PI-INTEGRATION.md`, `README.md`, `README.en.md`, and `docs/PI-PLATFORM-BLUEPRINT.md`.
- **Backward Compatibility**: Keep accepting user-installed Pi `1.x` binaries through semver-derived capability flags and a non-blocking warning when the version is below the baseline minor, while managed installs and all new features target the latest stable Pi release.

## 3. Architecture & Security Invariants

- Update [PI-INTEGRATION.md](PI-INTEGRATION.md) in the same change when adding, changing, or removing a Pi integration, extension, or workbench capability. Record ownership, defaults, activation, dependencies, and effects on processes, configuration, and data.
- Update both languages of the [in-app guide](web/src/guide/content.ts) alongside every user-facing feature change.
- **Loopback & Auth**: Bind HTTP/WS strictly to `127.0.0.1`; enforce `Host` / `Origin` checks, `HttpOnly; SameSite=Strict` cookies, `x-pi-web-csrf`, and 60s single-use `#code=...` handoff URLs.
- **No Secret Leakage**: Never send `apiKey`, OAuth tokens, `accountId`, `headers`, or raw auth/credit IDs to the browser (`GET /api/providers/quotas`, `/api/models`, etc. must strip credentials server-side).
- **CSP & Zero CDN**: Keep `script-src 'self'` strict (`style-src 'self' 'unsafe-inline'` is allowed only for runtime libraries like `@xterm/xterm`), bundle all frontend dependencies via Vite, and load zero external CDN scripts/fonts.
- **Safe Markdown**: Render Markdown exclusively via `marked.lexer` + `lowlight` into Preact VDOM in `web/src/lib/markdown.tsx` — never use `innerHTML` or `dangerouslySetInnerHTML`, and block `javascript:` / `data:` links.
- **Pi RPC & Daemon Safety**: Frame Pi `--mode rpc` stdin/stdout strictly with LF (`\n`), never force-kill a daemon with active busy sessions (check `piw status` or `node dist/cli.js status` first), and keep `~/.pi/agent/sessions/*.jsonl` as the single source of truth.

## 4. Pre-Commit & Pre-Tag Verification

Before committing, pushing to `main`, or tagging `v*`:

```sh
npm run typecheck
npm run build
npm test
npx vitest run --exclude test/integration/real-pi-e2e.test.ts
```

Also run `bash -n install.sh` whenever `install.sh` is modified.
