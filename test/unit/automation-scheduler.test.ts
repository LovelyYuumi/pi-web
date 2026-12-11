import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AutomationScheduler,
  cronMatchesParts,
  getLocalMinuteParts,
  parseCronExpression
} from "../../src/server/automation-scheduler.js";
import { RuntimeManager } from "../../src/server/runtime-manager.js";

const fakePiPath = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
const tempDirs: string[] = [];
const schedulers: AutomationScheduler[] = [];

function makeEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-auto-test-"));
  tempDirs.push(base);
  const projectDir = path.join(base, "proj");
  const stateDir = path.join(base, "state");
  const agentDir = path.join(base, "agent");
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(agentDir, { recursive: true });
  const runtimes = new RuntimeManager({
    piBin: fakePiPath,
    idleTimeoutMs: 60_000,
    agentDirOverride: agentDir,
    projectsFilePath: path.join(stateDir, "projects.json"),
    sessionUiStateFilePath: path.join(stateDir, "session-ui-state.json"),
    worktreesFilePath: path.join(stateDir, "worktrees.json"),
    worktreesDir: path.join(stateDir, "worktrees")
  });
  const project = runtimes.registerProject(projectDir);
  return { base, projectDir, stateDir, runtimes, project };
}

afterEach(async () => {
  while (schedulers.length > 0) {
    await schedulers.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("§7.1 Scheduled Automations Scheduler", () => {
  it("runs a one-time task without a project and keeps its history across scheduler restarts", async () => {
    const { stateDir, runtimes } = makeEnv();
    const filePath = path.join(stateDir, "automations.json");
    const scheduler = new AutomationScheduler({ filePath, runtimes });
    schedulers.push(scheduler);
    const runAt = Date.now() + 60_000;
    const input = { name: "Weekly planning", projectId: "", prompt: "Draft a plan", cron: "", runAt };
    expect(() => scheduler.createAutomation({ ...input, mode: "isolated-worktree" })).toThrow(/需要选择项目/);
    expect(() => scheduler.createAutomation({ ...input, model: { provider: "qoder-acp", id: "qoder" } }))
      .toThrow(/无人值守的工具权限/);
    const task = scheduler.createAutomation({
      ...input, model: { provider: "fake-openai", id: "fake-fast" }, thinkingLevel: "off"
    });
    expect(scheduler.evaluateTick(runAt - 1, true)).toEqual([]);
    const scheduleSlot = `once:${runAt}`;
    expect(scheduler.evaluateTick(runAt)).toEqual([{ automationId: task.id, scheduleSlot }]);
    // Completion is published after fake Pi reports and exits, not when the tick starts the run.
    const completedRun = await vi.waitFor(() => {
      const run = scheduler.getOverview().runs[0];
      if (!run || run.status === "running") throw new Error("Waiting for the scheduled fake Pi run to finish");
      return run;
    }, { timeout: 10_000 });
    expect(completedRun).toMatchObject({
      projectId: "", status: "completed", scheduleSlot,
      provider: "fake-openai", modelId: "fake-fast", thinkingLevel: "off",
      reportMarkdown: expect.stringContaining("fake-fast")
    });
    expect(scheduler.evaluateTick(runAt + 1000)).toEqual([]);
    const reopened = new AutomationScheduler({ filePath, runtimes });
    schedulers.push(reopened);
    expect(reopened.getOverview().automations[0]).toMatchObject({
      id: task.id, enabled: false, model: { provider: "fake-openai", id: "fake-fast" }, thinkingLevel: "off"
    });
    expect(reopened.getOverview().runs).toEqual([completedRun]);
    expect(reopened.evaluateTick(runAt + 60_000)).toEqual([]);
    expect(() => reopened.updateAutomation(task.id, { thinkingLevel: "extreme" })).toThrow(/思考强度/);
    expect(reopened.updateAutomation(task.id, { model: null, thinkingLevel: null }).model).toBeUndefined();
  });

  it("parses 5-field cron expressions accurately across timezones and rejects invalid syntax", () => {
    const spec = parseCronExpression("30 9 * * 1-5");
    // 2026-12-07 is a Monday; 09:30 Asia/Shanghai == 01:30 UTC
    const monMorning = Date.UTC(2026, 11, 7, 1, 30, 0);
    const parts = getLocalMinuteParts(monMorning, "Asia/Shanghai");
    expect(parts.hour).toBe(9);
    expect(parts.minute).toBe(30);
    expect(parts.weekday).toBe(1);
    expect(cronMatchesParts(spec, parts)).toBe(true);

    // Sunday 09:30 Asia/Shanghai should NOT match 1-5
    const sunMorning = Date.UTC(2026, 11, 6, 1, 30, 0);
    expect(cronMatchesParts(spec, getLocalMinuteParts(sunMorning, "Asia/Shanghai"))).toBe(false);

    expect(() => parseCronExpression("invalid cron")).toThrow();
    expect(() => parseCronExpression("99 * * * *")).toThrow();
  });

  it("records one failure when a scheduled task's project is removed", async () => {
    const { runtimes, project } = makeEnv();
    const scheduler = new AutomationScheduler({ runtimes });
    schedulers.push(scheduler);
    const runAt = Date.now() + 60_000;
    const task = scheduler.createAutomation({
      name: "Review notes", prompt: "Review notes", projectId: project.projectId, cron: "", runAt
    });
    await runtimes.removeProject(project.projectId);
    scheduler.evaluateTick(runAt);
    expect(scheduler.getOverview().runs[0]).toMatchObject({
      automationId: task.id, status: "failed", errorMessage: expect.stringContaining("主目录不可用")
    });
    expect(scheduler.getOverview().automations[0]).toMatchObject({ enabled: false, lastRunStatus: "failed" });
    expect(scheduler.evaluateTick(runAt + 20_000)).toEqual([]);
  });

  it("rejects a virtual model before dispatching the prompt", async () => {
    const { stateDir, runtimes } = makeEnv();
    runtimes.options.agentDirOverride = stateDir;
    fs.writeFileSync(path.join(stateDir, "models.json"), JSON.stringify({ providers: {
      router: { api: "pi-virtual", models: [{ id: "router", name: "Virtual Router" }] }
    } }));
    const scheduler = new AutomationScheduler({ runtimes });
    schedulers.push(scheduler);
    const task = scheduler.createAutomation({
      name: "Review notes", prompt: "Review notes", projectId: "", cron: "0 * * * *",
      model: { provider: "router", id: "router" }
    });
    await scheduler.triggerRun(task.id, "manual");
    await vi.waitFor(() => expect(scheduler.getOverview().runs[0]).toMatchObject({
      status: "failed", errorMessage: expect.stringContaining("不支持无人值守的工具权限")
    }));
    expect(scheduler.getOverview().runs[0]?.reportMarkdown).toBeUndefined();
  });

  it("forbids unattended main-directory write mode, reconciles crashed runs on restart, deduplicates slots, and coalesces misfires", () => {
    const { stateDir, runtimes, project } = makeEnv();
    const filePath = path.join(stateDir, "automations.json");

    // Seed a crashed running record on disk
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        automations: [
          {
            id: "auto-1",
            name: "Daily Audit",
            projectId: project.projectId,
            prompt: "Audit code",
            cron: "0 * * * *",
            timezone: "UTC",
            mode: "read-only",
            enabled: true,
            misfirePolicy: "run-once",
            maxDurationSec: 300,
            maxSubagents: 0,
            createdAt: 1000,
            updatedAt: 1000,
            lastEvaluatedAt: Date.UTC(2026, 11, 7, 0, 0, 0),
            lastRunStatus: "running"
          }
        ],
        runs: [
          {
            runId: "run-crashed",
            automationId: "auto-1",
            automationName: "Daily Audit",
            projectId: project.projectId,
            mode: "read-only",
            trigger: "scheduled",
            scheduleSlot: "2026-12-07T00:00@UTC",
            status: "running",
            startedAt: Date.UTC(2026, 11, 7, 0, 0, 0),
            deniedDialogsCount: 0
          }
        ]
      })
    );

    const scheduler = new AutomationScheduler({ filePath, runtimes });
    schedulers.push(scheduler);

    // Startup crash reconciliation marks ghost running record as interrupted
    const overview = scheduler.getOverview();
    expect(overview.runs[0]?.status).toBe("interrupted");
    expect(overview.automations[0]?.lastRunStatus).toBe("interrupted");

    // Host wakes up 5 hours later (5 missed hourly slots: 01:00..05:00) -> run-once coalesces to AT MOST 1 (05:00)!
    // dryRun=true MUST NOT mutate lastEvaluatedAt in memory
    const prevEval = scheduler.getOverview().automations[0]!.lastEvaluatedAt;
    const dueCatchup = scheduler.evaluateTick(Date.UTC(2026, 11, 7, 5, 10, 0), true);
    expect(dueCatchup).toEqual([{ automationId: "auto-1", scheduleSlot: "2026-12-07T05:00@UTC" }]);
    expect(scheduler.getOverview().automations[0]!.lastEvaluatedAt).toBe(prevEval);

    // Skip policy ignores missed slots when current minute does not match
    scheduler.updateAutomation("auto-1", { misfirePolicy: "skip" });
    const dueSkip = scheduler.evaluateTick(Date.UTC(2026, 11, 7, 6, 10, 0), true);
    expect(dueSkip).toEqual([]);

    // Slot already executed -> deduplicated
    expect(scheduler.hasSlotExecuted("auto-1", "2026-12-07T00:00@UTC")).toBe(true);

    // Permanent ban on direct write mode
    expect(() =>
      scheduler.createAutomation({
        name: "Unsafe",
        projectId: project.projectId,
        prompt: "edit files",
        cron: "0 9 * * *",
        mode: "standard"
      })
    ).toThrow(/永久禁止/);
  });

  it.each(["current", "legacy"])("keeps a %s run-once slot eligible across capacity saturation and restart", async (format) => {
    const { stateDir, runtimes, project } = makeEnv();
    const filePath = path.join(stateDir, "automations.json");
    const seed = new AutomationScheduler({ runtimes, filePath });
    const base = { projectId: project.projectId, prompt: "Summarize [SLOW]", cron: "0 * * * *", timezone: "UTC" };
    const busyTasks = [1, 2].map(index => seed.createAutomation({ ...base, name: `Busy ${index}`, enabled: false }));
    const pending = seed.createAutomation({ ...base, name: "Deferred", misfirePolicy: "run-once" });
    if (format === "legacy") {
      const legacy = { ...pending, lastEvaluatedAt: undefined };
      fs.writeFileSync(filePath, JSON.stringify({ version: 1, automations: [...busyTasks, legacy], runs: [] }));
    }
    const scheduler = new AutomationScheduler({ runtimes, filePath });
    schedulers.push(scheduler);
    const slot = (Math.floor(Date.now() / 3_600_000) + 1) * 3_600_000;
    const due = { automationId: pending.id, scheduleSlot: getLocalMinuteParts(slot, "UTC").slotKey };
    await Promise.all(busyTasks.map(task => scheduler.triggerRun(task.id, "manual")));
    expect(scheduler.getActiveRunCount()).toBe(2);
    const cursor = () => scheduler.getOverview().automations.find(task => task.id === pending.id)?.lastEvaluatedAt;
    const originalCursor = cursor();
    expect(originalCursor).toBe(format === "legacy" ? undefined : pending.lastEvaluatedAt);
    expect(scheduler.evaluateTick(slot)).toEqual([due]);
    expect(scheduler.evaluateTick(slot + 60_000)).toEqual([due]);
    expect(scheduler.getOverview().runs.some(run => run.automationId === pending.id)).toBe(false);
    expect(cursor()).toBe(originalCursor ?? slot - 60_000);
    await scheduler.stop();

    const reopened = new AutomationScheduler({ runtimes, filePath });
    schedulers.push(reopened);
    expect(reopened.evaluateTick(slot + 60_000)).toEqual([due]);
    expect(reopened.evaluateTick(slot + 60_000)).toEqual([]);
    await vi.waitFor(() => expect(reopened.getOverview().runs.filter(run => run.automationId === pending.id)).toMatchObject([
      { ...due, status: "completed" }
    ]), { timeout: 10_000 });
  });

  it("executes a manual read-only automation run against fake-pi, persists Markdown report, and reports busy summary", async () => {
    const { stateDir, runtimes, project } = makeEnv();
    const filePath = path.join(stateDir, "automations.json");
    const scheduler = new AutomationScheduler({ filePath, runtimes });
    schedulers.push(scheduler);

    const auto = scheduler.createAutomation({
      name: "Quick Read-Only Check",
      projectId: project.projectId,
      prompt: "Summarize project health",
      cron: "0 9 * * *",
      timezone: "UTC",
      mode: "read-only"
    });
    expect(auto.maxCostUsd).toBeGreaterThan(0);

    const run = await scheduler.triggerRun(auto.id, "manual");
    expect(run.status).toBe("running");

    // Wait for fake-pi run to complete cleanly
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const latest = scheduler.getOverview().runs.find((r) => r.runId === run.runId);
      if (latest && latest.status !== "running") {
        expect(latest.status).toBe("completed");
        expect(latest.reportMarkdown).toBeTruthy();
        expect(scheduler.getActiveRunCount()).toBe(0);
        return;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("Timed out waiting for fake-pi automation run to finish");
  });
});
