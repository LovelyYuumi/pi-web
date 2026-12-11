// Run after npm run build:server. Measures backend Git work, not browser rendering.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { getFolderGitDiff, getProjectGitStatus } from "../../dist/server/workspace-inspector.js";

const files = 20_000;
const changed = 200;
const lines = 3_000;
const samples = 30;
const root = realpathSync(mkdtempSync(path.join(tmpdir(), "piw-large-git-")));
const repo = path.join(root, "repo");
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true, timeout: 30_000 });

function makePath(index) {
  return path.join(`group-${Math.floor(index / 200)}`, `file-${index}.txt`);
}

async function measure(label, operation) {
  for (let i = 0; i < 3; i++) await operation();
  const timings = [];
  for (let i = 0; i < samples; i++) {
    const start = performance.now();
    await operation();
    timings.push(performance.now() - start);
  }
  timings.sort((a, b) => a - b);
  const percentile = (p) => timings[Math.ceil(timings.length * p) - 1].toFixed(2);
  console.log(`${label}: p50=${percentile(0.5)} ms, p95=${percentile(0.95)} ms (${samples} warm samples)`);
}

try {
  for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name];
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  process.env.GIT_CONFIG_GLOBAL = path.join(root, "empty-gitconfig");
  mkdirSync(repo);
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  const large = Array.from({ length: lines }, (_, i) => `before ${i}\n`).join("");
  for (let i = 0; i < files; i++) {
    const file = path.join(repo, makePath(i));
    if (i % 200 === 0) mkdirSync(path.dirname(file));
    writeFileSync(file, i === 0 ? large : `before ${i}\n`);
  }
  git("add", "--all");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-q", "-m", "Synthetic baseline");
  for (let i = 0; i < changed; i++) {
    writeFileSync(path.join(repo, makePath(i)), i === 0 ? large.replaceAll("before ", "after ") : `after ${i}\n`);
  }

  const folder = { folderId: "bench", name: "benchmark", path: repo };
  console.log(`${process.platform}-${process.arch} Node ${process.version} / ${git("--version").trim()}: ${files} tracked, ${changed} changed, ${lines} rewritten source lines`);
  await measure("Get project Git status", async () => {
    const [status] = await getProjectGitStatus([folder]);
    assert.equal(status.isGitRepo, true);
    assert.equal(status.changes.length, changed);
  });
  await measure("Get large file diff", async () => {
    const diff = await getFolderGitDiff(folder.folderId, repo, "group-0/file-0.txt");
    assert.equal(diff.truncated, false);
    assert.equal(diff.diff.match(/^\+after \d+$/gm)?.length, lines);
    assert.equal(diff.diff.match(/^-before \d+$/gm)?.length, lines);
  });
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
}
