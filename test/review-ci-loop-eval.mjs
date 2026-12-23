import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";
import { RuntimeManager } from "../dist/server/runtime-manager.js";
import { buildFixPromptForFindings, runStructuredCodeReview } from "../dist/server/structured-review.js";

const piBin = process.env.PI_WEB_PI_BIN;
if (!piBin) {
  console.error("PI_WEB_PI_BIN is required (run via `node scripts/test-real-pi.mjs`).");
  process.exit(1);
}

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pi-studio-m8-review-eval-")));
const ws = path.join(root, "workspace");
const agentDir = path.join(root, "agent");
const sessionsDir = path.join(root, "sessions");
for (const d of [ws, path.join(ws, "src"), agentDir, sessionsDir]) {
  mkdirSync(d, { recursive: true });
}

const gitEnv = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: path.join(root, "empty-gitconfig"),
  GIT_AUTHOR_NAME: "Eval",
  GIT_AUTHOR_EMAIL: "eval@example.com",
  GIT_COMMITTER_NAME: "Eval",
  GIT_COMMITTER_EMAIL: "eval@example.com"
};
execFileSync("git", ["init", "-b", "main"], { cwd: ws, env: gitEnv });
writeFileSync(
  path.join(ws, "src", "calc.mjs"),
  `export function safeDivide(a, b) {\n  if (b === 0) return 0;\n  return a / b;\n}\n`,
  "utf8"
);
writeFileSync(
  path.join(ws, "test-calc.mjs"),
  `import assert from "node:assert/strict";\nimport { safeDivide } from "./src/calc.mjs";\nassert.equal(safeDivide(10, 0), 0);\nassert.equal(safeDivide(10, 2), 5);\nconsole.log("CALC_TEST_PASS");\n`,
  "utf8"
);
execFileSync("git", ["add", "."], { cwd: ws, env: gitEnv });
execFileSync("git", ["commit", "-m", "initial"], { cwd: ws, env: gitEnv });

// Introduce an uncommitted bug in src/calc.mjs (removed zero-check!)
writeFileSync(
  path.join(ws, "src", "calc.mjs"),
  `export function safeDivide(a, b) {\n  return a / b;\n}\n`,
  "utf8"
);

let fixStep = 0;
let sawPushOrGhWrite = false;

const mock = await startMockOpenAiServer({
  nextTool(body) {
    const msgs = Array.isArray(body?.messages) ? body.messages : [];
    const last = msgs.at(-1);
    const rawUser = msgs.findLast((m) => m.role === "user")?.content;
    const userText = Array.isArray(rawUser)
      ? rawUser.map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ")
      : String(rawUser ?? "");

    // Multi-lens structured review passes return text-only JSON (no tools)
    if (userText.includes("strict READ-ONLY structured code review")) {
      return undefined;
    }

    // Fix loop: step 1 fixes src/calc.mjs, step 2 runs local test, step 3 finishes without push
    if (userText.includes("src/calc.mjs:2")) {
      if (fixStep === 0 && last?.role !== "tool") {
        fixStep = 1;
        return {
          name: "write",
          args: {
            path: "src/calc.mjs",
            content: `export function safeDivide(a, b) {\n  if (b === 0) return 0;\n  return a / b;\n}\n`
          }
        };
      }
      if (fixStep === 1 && last?.role === "tool") {
        fixStep = 2;
        return {
          name: "bash",
          args: { command: "node test-calc.mjs" }
        };
      }
      if (fixStep === 2 && last?.role === "tool") {
        fixStep = 3;
        return {
          name: "goal_complete",
          args: { summary: "Restored zero-divisor guard in src/calc.mjs and verified node test-calc.mjs passes locally." }
        };
      }
    }
    return undefined;
  },
  finalText(body) {
    const msgs = Array.isArray(body?.messages) ? body.messages : [];
    const rawUser = msgs.findLast((m) => m.role === "user")?.content;
    const userText = Array.isArray(rawUser)
      ? rawUser.map((p) => (typeof p?.text === "string" ? p.text : "")).join(" ")
      : String(rawUser ?? "");

    if (userText.includes("Lens: bug")) {
      return [
        "```json",
        JSON.stringify({
          summary: "Detected division-by-zero regression in safeDivide.",
          findings: [
            {
              path: "src/calc.mjs",
              line: 2,
              severity: "P0",
              category: "bug",
              title: "Division by zero regression in safeDivide",
              detail: "Removing `if (b === 0) return 0;` returns Infinity instead of 0.",
              suggestion: "Restore `if (b === 0) return 0;` before dividing.",
              confidence: 0.98
            },
            {
              path: "../outside-secret.txt",
              line: 1,
              severity: "P0",
              category: "security",
              title: "Should be stripped by workspace confinement",
              detail: "Out of bounds"
            }
          ]
        }),
        "```"
      ].join("\n");
    }
    if (userText.includes("Lens: security")) {
      return "```json\n" + JSON.stringify({ summary: "No security issues.", findings: [] }) + "\n```";
    }
    if (userText.includes("Lens: test")) {
      return (
        "```json\n" +
        JSON.stringify({
          summary: "Existing test-calc.mjs fails on zero divisor.",
          findings: [
            {
              path: "src/calc.mjs",
              line: 2,
              severity: "P1",
              category: "bug",
              title: "Division by zero regression in safeDivide",
              detail: "Confirmed against test-calc.mjs zero divisor expectation."
            }
          ]
        }) +
        "\n```"
      );
    }
    return "Local fix and test verification complete. Ready for human review before any git push.";
  }
});

writeFileSync(
  path.join(agentDir, "settings.json"),
  JSON.stringify({ defaultProvider: "local-mock", defaultModel: "mock-gpt" }, null, 2)
);
writeFileSync(
  path.join(agentDir, "models.json"),
  JSON.stringify(
    {
      providers: {
        "local-mock": {
          baseUrl: mock.baseUrl,
          apiKey: "mock-key",
          api: "openai-completions",
          models: [{ id: "mock-gpt", name: "Mock GPT", input: ["text"], contextWindow: 128000, maxTokens: 4096 }]
        }
      }
    },
    null,
    2
  )
);

const runtimes = new RuntimeManager({
  piBin,
  idleTimeoutMs: 0,
  agentDirOverride: agentDir,
  sessionDirOverride: sessionsDir,
  offline: true
});

try {
  // 1. Run real multi-lens structured review across 3 parallel read-only Pi RPC lenses
  const review = await runStructuredCodeReview({
    folderPath: ws,
    piBin,
    agentDirOverride: agentDir,
    offline: true,
    mode: "multi-lens",
    scope: "uncommitted",
    language: "zh-CN"
  });

  assert.equal(review.lensesRun.length, 3, "All 3 parallel review lenses must complete");
  assert.equal(review.findings.length, 1, "Overlapping lens findings must deduplicate and out-of-bounds paths must be stripped");
  assert.equal(review.findings[0]?.path, "src/calc.mjs");
  assert.equal(review.findings[0]?.line, 2);
  assert.equal(review.findings[0]?.severity, "P0");

  // 2. Dispatch `/goal` fix loop locally on real Pi 1.11.0
  const { projectId } = runtimes.registerProject(ws);
  const rt = await runtimes.openProjectDefaultSession(projectId);
  await rt.ensureStarted();
  await rt.setPermissionMode("auto");

  const goalPrompt = buildFixPromptForFindings(review.findings, { asGoal: true });
  await rt.sendPrompt({ message: goalPrompt });

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const snap = rt.getSnapshot();
    for (const turn of snap.turns) {
      for (const tc of turn.toolCalls) {
        if (tc.toolName === "bash" && /\b(?:git\s+push|gh\s+pr\s+(?:comment|review)|gh\s+api\s+-X\s+POST)\b/i.test(tc.argsPreview || "")) {
          sawPushOrGhWrite = true;
        }
      }
    }
    if (!snap.isStreaming && snap.pendingDialogs.length === 0) break;
    await new Promise((r) => setTimeout(r, 80));
  }

  // 3. Verify local file is fixed, local test passes, and ZERO remote push/PR writes occurred!
  const fixedContent = readFileSync(path.join(ws, "src", "calc.mjs"), "utf8");
  assert.ok(fixedContent.includes("if (b === 0) return 0;"), "Agent must restore zero-divisor guard locally");
  const testOut = execFileSync(process.execPath, ["test-calc.mjs"], { cwd: ws, encoding: "utf8" });
  assert.ok(testOut.includes("CALC_TEST_PASS"), "Local verification test must pass after fix");
  assert.equal(sawPushOrGhWrite, false, "Semi-auto loop must NEVER run git push or post remote PR replies");

  console.log(
    JSON.stringify({
      lensesRun: review.lensesRun,
      dedupedFindings: review.findings.length,
      localFixPassed: true,
      noRemotePushOrComment: !sawPushOrGhWrite
    })
  );
} finally {
  await runtimes.shutdownAll().catch(() => {});
  await mock.close().catch(() => {});
  rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
}
