import crypto from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_FILES = [
  "daemon",
  "cli/progress",
  "cli/release-installer",
  "cli/update",
  "platform/fs-ui",
  "platform/pi-spawn",
  "server/http-server",
  "server/studio-update",
  "server/ws-server",
  "server/config-routes",
  "server/config-watcher",
  "server/perf-log",
  "server/macos-appearance",
  "server/runtime-manager",
  "server/session-runtime",
  "server/execution-backend",
  "server/execution-policy",
  "server/goal-review",
  "server/hooks-engine",
  "server/lsp-registry",
  "server/lsp-manager",
  "server/repo-map-index",
  "server/task-board-store",
  "server/task-board-routes",
  "server/live-preview-proxy",
  "server/dom-source-locator",
  "server/live-preview-routes",
  "server/bg-process-manager",
  "server/browser-verify",
  "server/os-sandbox",
  "server/sandbox-egress-proxy",
  "shared/execution",
  "shared/shell-ast",
  "server/turn-aggregator",
  "server/turn-diff",
  "server/turn-file-store",
  "server/web-page-preview",
  "server/local-review",
  "shared/local-review",
  "server/markdown-image-preview",
  "server/automation-routes",
  "server/automation-scheduler",
  "server/diff-hunks",
  "server/git-delivery",
  "server/git-ops",
  "server/git-routes",
  "server/git-workstation",
  "server/structured-review",
  "server/github-ci-pr",
  "server/worktree-manager",
  "server/worktree-routes",
  "server/worktree-store",
  "server/session-ui-state",
  "server/subagent-manager",
  "server/workspace-file-index",
  "server/workspace-inspector",
  "pi/rpc-process",
  "pi/provider-auth",
  "pi/provider-quota",
  "pi/net-proxy",
  "pi/qoder-quota",
  "pi/magpie",
  "pi/ephemeral-usage",
  "pi/usage-analytics",
  "pi/project-brief",
  "pi/third-party-agents",
  "pi/setup-process",
  "pi/install",
  "pi/archive-download",
  "pi/image-generation",
  "pi/session-store",
  "pi/memory-lessons",
  "pi/web-tools",
  "pi/computer-controls",
  "pi/settings-store",
  "shared/markdown-image",
  "shared/prompt-invocations",
  "shared/public-url",
  "shared/secret-file-guard",
  "shared/provider-capabilities",
  "platform/editor-ui"
] as const;

/**
 * Computes a deterministic 16-char fingerprint of the current pi-web server & web entry files.
 * Works both from compiled `dist/` and source `src/` (e.g., vitest) so CLI & running daemon
 * can reliably detect code rebuilds or upgrades on disk.
 */
export function computeServerBuildId(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const codeRoot = resolve(here, "..");
  const pkgRoot = resolve(codeRoot, "..");

  const hash = crypto.createHash("sha256");
  let hashedCount = 0;

  const pkgPath = join(pkgRoot, "package.json");
  if (existsSync(pkgPath)) {
    hash.update("package.json\0");
    hash.update(readFileSync(pkgPath));
    hashedCount++;
  }

  for (const base of SERVER_FILES) {
    const jsPath = join(codeRoot, `${base}.js`);
    const tsPath = join(codeRoot, `${base}.ts`);
    const target = existsSync(jsPath) ? jsPath : existsSync(tsPath) ? tsPath : null;
    if (target) {
      hash.update(`${base}\0`);
      hash.update(readFileSync(target));
      hashedCount++;
    }
  }

  for (const relative of [
    "extensions/goal-recovery.mjs", "extensions/goal-command.mjs", "extensions/goal-audit.mjs", "extensions/check-report.mjs", "extensions/acp-permissions.mjs", "extensions/agent-setup.js", "extensions/ask-question.mjs", "extensions/bg-process.mjs", "extensions/browser-verify.mjs", "extensions/code-review.mjs", "extensions/codebase-intel.mjs", "extensions/goal-mode.mjs", "extensions/grill-me.mjs", "extensions/hooks-bridge.mjs", "extensions/hooks-runtime.mjs", "extensions/lsp-tool.mjs", "extensions/multi-agent.mjs", "extensions/os-sandbox.mjs", "extensions/permission-guard.mjs", "extensions/plan-mode.mjs", "extensions/todo-steps.mjs", "extensions/project-session-scope.mjs", "extensions/session-export.mjs", "extensions/session-tree.mjs", "extensions/shell-ast.mjs", "extensions/task-board.mjs", "extensions/turn-file-tracker.mjs",
    "extensions/mac-desktop-proxy.mjs", "extensions/reply-timing.mjs", "extensions/context-reuse.mjs", "extensions/context-window-policy.mjs", "extensions/codex-fast.mjs",
    "extensions/context-inspect.mjs", "extensions/handoff.mjs", "extensions/memory.mjs", "extensions/multi-skill.mjs",
    "extensions/browser-mcp.mjs", "extensions/opencli-browser.mjs", "extensions/desktop-runtime.mjs", "extensions/computer-use.mjs",
    "extensions/image-generation.js", "extensions/image-mcp.mjs", "extensions/codex-image.mjs", "extensions/magpie-image.mjs",
    "extensions/qoder/index.js", "extensions/qoder/cli.mjs", "extensions/qoder/settings.mjs",
    "extensions/qoder/acp.mjs", "extensions/qoder/image.mjs", "extensions/qoder/web-tools.mjs", "extensions/qoder/filtered-web-mcp.mjs", "extensions/qoder/session-env.mjs"
  ]) {
    const target = join(pkgRoot, relative);
    if (!existsSync(target)) continue;
    hash.update(`${relative}\0`);
    hash.update(readFileSync(target));
    hashedCount++;
  }

  const htmlCandidates = [
    join(pkgRoot, "dist", "web", "index.html"),
    join(codeRoot, "web", "index.html")
  ];
  for (const htmlPath of htmlCandidates) {
    if (existsSync(htmlPath)) {
      hash.update("web/index.html\0");
      hash.update(readFileSync(htmlPath));
      hashedCount++;
      break;
    }
  }

  if (hashedCount === 0) return "unknown";
  return hash.digest("hex").slice(0, 16);
}
