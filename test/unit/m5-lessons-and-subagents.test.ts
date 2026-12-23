import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  normalizeSubagentTasks,
  parseSubagentMessageProtocol,
  SUBAGENT_MESSAGE_PROTOCOL_PREFIX
} from "../../extensions/multi-agent.mjs";
import { addMemoryNote } from "../../src/pi/memory-store.js";
import {
  adoptLessonDraft,
  dismissLessonDraft,
  extractLessonDrafts,
  previewLessonDraftAdoption,
  readLessonDrafts
} from "../../src/pi/memory-lessons.js";
import type { PiRpcProcess, PiRpcProcessOptions } from "../../src/pi/rpc-process.js";
import { SubagentManager } from "../../src/server/subagent-manager.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

class FakeRpc extends EventEmitter {
  isAlive = true;
  readonly options: PiRpcProcessOptions;
  readonly prompts: string[] = [];

  constructor(options: PiRpcProcessOptions) {
    super();
    this.options = options;
  }

  async start(): Promise<void> {
    this.isAlive = true;
  }

  async sendCommand(cmd: { type: string; message?: string }): Promise<unknown> {
    if (cmd.type === "prompt" && typeof cmd.message === "string") {
      this.prompts.push(cmd.message);
      setTimeout(() => {
        const reply = `Reply from ${this.options.cwd} to: ${cmd.message}`;
        this.emit("event", {
          type: "message_update",
          assistantMessageEvent: { type: "text_delta", delta: reply }
        });
        this.emit("event", {
          type: "message_end",
          message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: reply }] }
        });
        this.emit("event", {
          type: "agent_settled",
          aborted: false,
          messages: [{ role: "assistant", stopReason: "stop" }]
        });
      }, 15);
    }
    return {};
  }

  sendExtensionUIResponse(): void {}

  async shutdown(): Promise<void> {
    this.isAlive = false;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("M5 Memory Lesson Drafts & Resumable Worktree Subagents", () => {
  it("extracts redacted AGENTS.md and Project Skill drafts, previews Unified Diff, adopts explicitly, and respects dismiss", () => {
    const memRoot = makeTempDir("pi-m5-mem-");
    const projectDir = makeTempDir("pi-m5-proj-");
    writeFileSync(join(projectDir, "AGENTS.md"), "# Existing Repo Guide\n\n- Keep PRs small.\n", "utf8");

    // 1. Add an explicit rule note with an accidental secret token -> must redact before persisting draft!
    addMemoryNote(
      memRoot,
      "Always run npm run typecheck before build; never commit token sk-1234567890abcdefghijklmnop in tests.",
      "typecheck-rule"
    );
    // 2. Add a multi-line workflow checklist note -> becomes a project-skill draft!
    addMemoryNote(
      memRoot,
      "Release verification checklist workflow:\n1. Run npm run typecheck and npm run build.\n2. Run smoke test and inspect console errors.\n3. Tag only after green CI.",
      "release-checklist"
    );

    const first = extractLessonDrafts(memRoot, {
      projectId: "p1",
      projectName: "demo",
      cwd: projectDir
    });
    expect(first.addedCount).toBe(2);

    // Deduplication: re-extracting adds 0 duplicates
    const second = extractLessonDrafts(memRoot, { projectId: "p1", cwd: projectDir });
    expect(second.addedCount).toBe(0);

    const agentsDraft = first.drafts.find((d) => d.target === "agents-md");
    const skillDraft = first.drafts.find((d) => d.target === "project-skill");
    expect(agentsDraft).toBeTruthy();
    expect(skillDraft).toBeTruthy();
    expect(agentsDraft!.proposedContent).not.toContain("sk-1234567890abcdefghijklmnop");
    expect(agentsDraft!.proposedContent).toContain("[REDACTED_KEY]");

    // Preview Diff for AGENTS.md without mutating disk yet!
    const preview = previewLessonDraftAdoption(memRoot, agentsDraft!.id, projectDir);
    expect(preview.relPath).toBe("AGENTS.md");
    expect(preview.isNewFile).toBe(false);
    expect(preview.unifiedDiff).toContain("Learned Conventions");
    expect(readFileSync(join(projectDir, "AGENTS.md"), "utf8")).not.toContain("Learned Conventions");

    // Explicit adopt writes to AGENTS.md and marks adopted
    const adopted = adoptLessonDraft(memRoot, agentsDraft!.id, projectDir);
    expect(adopted.draft.status).toBe("adopted");
    expect(adopted.relPath).toBe("AGENTS.md");
    const updatedAgentsMd = readFileSync(join(projectDir, "AGENTS.md"), "utf8");
    expect(updatedAgentsMd).toContain("# Existing Repo Guide");
    expect(updatedAgentsMd).toContain("## Learned Conventions");
    expect(updatedAgentsMd).toContain("Always run npm run typecheck before build");

    // Explicit adopt for project skill creates `.pi/skills/<name>/SKILL.md`
    const adoptedSkill = adoptLessonDraft(memRoot, skillDraft!.id, projectDir);
    expect(adoptedSkill.draft.status).toBe("adopted");
    expect(adoptedSkill.relPath).toMatch(/^\.pi\/skills\/[a-z0-9-]+\/SKILL\.md$/);
    expect(existsSync(join(projectDir, adoptedSkill.relPath))).toBe(true);
    const skillContent = readFileSync(join(projectDir, adoptedSkill.relPath), "utf8");
    expect(skillContent).toContain("---\nname:");

    // Add another note, extract, then dismiss -> must stay dismissed on re-extract
    addMemoryNote(memRoot, "Avoid calling sleep in tests; always wait on conditions.", "no-sleep");
    const third = extractLessonDrafts(memRoot);
    expect(third.addedCount).toBe(1);
    const toDismiss = third.drafts.find((d) => d.status === "pending")!;
    dismissLessonDraft(memRoot, toDismiss.id);
    expect(readLessonDrafts(memRoot).find((d) => d.id === toDismiss.id)?.status).toBe("dismissed");
    expect(extractLessonDrafts(memRoot).addedCount).toBe(0);

    // Symlink safety check on AGENTS.md
    const symProj = makeTempDir("pi-m5-sym-");
    const outside = makeTempDir("pi-m5-out-");
    writeFileSync(join(outside, "AGENTS.md"), "outside\n", "utf8");
    symlinkSync(join(outside, "AGENTS.md"), join(symProj, "AGENTS.md"));
    expect(() => adoptLessonDraft(memRoot, agentsDraft!.id, symProj)).toThrow(/符号链接/);
  });

  it("parses workspace:worktree and message_subagent protocols and supports worktree-isolated resumable subagent follow-ups", async () => {
    const normalized = normalizeSubagentTasks([
      { role: "coder", task: "Build widget A", workspace: "worktree", keepSession: true }
    ]);
    expect(normalized[0]?.workspace).toBe("worktree");
    expect(normalized[0]?.keepSession).toBe(true);

    const parsedMsg = parseSubagentMessageProtocol(
      `${SUBAGENT_MESSAGE_PROTOCOL_PREFIX}${JSON.stringify({ runId: "run-abc", message: "Add a unit test too", timeoutMinutes: 5 })}`
    );
    expect(parsedMsg).toEqual({ runId: "run-abc", message: "Add a unit test too", timeoutMinutes: 5 });

    const root = makeTempDir("pi-m5-sub-");
    const mainCwd = join(root, "main-repo");
    const wtDir = join(root, "wt-coder-1");
    const sessionsDir = join(root, "subagent-sessions");
    const agentDir = join(root, "agent");
    for (const d of [mainCwd, wtDir, sessionsDir, agentDir]) mkdirSync(d, { recursive: true });

    const spawned: FakeRpc[] = [];
    const manager = new SubagentManager({
      rpcFactory: (opts) => {
        const fake = new FakeRpc(opts);
        spawned.push(fake);
        return fake as unknown as PiRpcProcess;
      }
    });

    const batch = await manager.dispatchBatch({
      sessionKey: "proj:sess-1",
      cwd: mainCwd,
      agentDir,
      piBin: "pi",
      subagentSessionsDir: sessionsDir,
      createSubagentWorktree: async ({ role }) => ({
        worktreeId: "wt-123",
        worktreePath: wtDir,
        branch: `pi/sub-${role}-abc`
      }),
      tasks: [{ role: "coder", task: "Implement feature A", workspace: "worktree" }]
    });

    expect(batch.runs.length).toBe(1);
    const run1 = batch.runs[0]!.summary;
    expect(run1.status).toBe("completed");
    expect(run1.workspaceMode).toBe("worktree");
    expect(run1.worktreeId).toBe("wt-123");
    expect(run1.worktreeBranch).toBe("pi/sub-coder-abc");
    expect(run1.resumable).toBe(true);
    expect(run1.turnCount).toBe(1);

    expect(spawned.length).toBe(1);
    expect(spawned[0]!.options.cwd).toBe(wtDir);
    expect(spawned[0]!.options.sessionFile).toBeTruthy();
    expect(spawned[0]!.options.extraArgs).not.toContain("--no-session");

    // Now send a follow-up correction message via messageRun -> reuses exact same sessionFile & worktreePath!
    const followUp = await manager.messageRun("proj:sess-1", run1.runId, "Now add edge-case tests");
    expect(followUp.summary.status).toBe("completed");
    expect(followUp.summary.turnCount).toBe(2);
    expect(followUp.outputText).toContain("Now add edge-case tests");
    expect(spawned.length).toBe(2);
    expect(spawned[1]!.options.cwd).toBe(wtDir);
    expect(spawned[1]!.options.sessionFile).toBe(spawned[0]!.options.sessionFile);
  });
});
