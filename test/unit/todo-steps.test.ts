import { describe, expect, it, vi } from "vitest";
import todoStepsExtension, {
  TODO_SEED_EVENT,
  TODO_STATE_CUSTOM_TYPE,
  TODO_STATUS_KEY,
  normalizeTodoSteps,
  summarizeTodoState
} from "../../extensions/todo-steps.mjs";
import {
  READ_ONLY_META_TOOLS,
  getSharedExtensionBus,
  isToolAllowedInReadOnly
} from "../../extensions/permission-guard.mjs";
import { parseTodoStatus } from "../../web/src/components/TodoStepsBanner.js";

function createFakePi() {
  const handlers = new Map<string, Array<(...args: any[]) => any>>();
  const tools = new Map<string, any>();
  const appended: Array<{ type: string; data: any }> = [];
  const busListeners = new Map<string, Set<(payload: any) => void>>();
  const pi = {
    events: {
      on(event: string, fn: (payload: any) => void) {
        const set = busListeners.get(event) ?? new Set();
        set.add(fn);
        busListeners.set(event, set);
        return () => set.delete(fn);
      },
      emit(event: string, payload: any) {
        for (const fn of busListeners.get(event) ?? []) fn(payload);
      }
    },
    on(event: string, fn: (...args: any[]) => any) {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
    registerTool(spec: any) {
      tools.set(spec.name, spec);
    },
    appendEntry(type: string, data: any) {
      appended.push({ type, data });
    }
  };
  return { pi, handlers, tools, appended };
}

describe("todo-steps extension (update_steps)", () => {
  it("is allowlisted as a safe built-in meta tool in read-only and guarded modes", () => {
    expect(READ_ONLY_META_TOOLS).toContain("update_steps");
    expect(isToolAllowedInReadOnly("update_steps")).toBe(true);
  });

  it("normalizes, caps at 12 items, persists to native JSONL entries, and broadcasts status", async () => {
    const { pi, tools, appended } = createFakePi();
    todoStepsExtension(pi);
    const tool = tools.get("update_steps");
    expect(tool).toBeDefined();

    const statuses = new Map<string, string | undefined>();
    const ctx = {
      ui: {
        setStatus: vi.fn((key: string, value: string | undefined) => {
          statuses.set(key, value);
        })
      }
    };

    const res = await tool.execute(
      "call-1",
      {
        title: "Refactor auth flow",
        steps: [
          { title: "Audit token storage", status: "done" },
          { title: "Update refresh endpoint", status: "in_progress" },
          { title: "Add regression tests", status: "pending" },
          { title: "   ", status: "pending" }
        ]
      },
      undefined,
      undefined,
      ctx
    );

    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toContain("Checklist updated (1/3 done, active: Update refresh endpoint).");
    expect(res.content[0].text).toContain("1. [x] Audit token storage");
    expect(res.content[0].text).toContain("2. [>] Update refresh endpoint");
    expect(res.content[0].text).toContain("3. [ ] Add regression tests");

    expect(appended).toHaveLength(1);
    expect(appended[0]!.type).toBe(TODO_STATE_CUSTOM_TYPE);
    expect(appended[0]!.data.steps).toHaveLength(3);
    expect(appended[0]!.data.revision).toBe(1);

    const parsed = parseTodoStatus(statuses.get(TODO_STATUS_KEY));
    expect(parsed).not.toBeNull();
    expect(parsed?.title).toBe("Refactor auth flow");
    expect(parsed?.steps).toHaveLength(3);
    expect(parsed?.steps[1]?.status).toBe("in_progress");

    // Passing empty steps clears the live status bar cleanly
    const cleared = await tool.execute("call-2", { steps: [] }, undefined, undefined, ctx);
    expect(cleared.content[0].text).toBe("Checklist cleared.");
    expect(statuses.get(TODO_STATUS_KEY)).toBeUndefined();
    expect(parseTodoStatus(statuses.get(TODO_STATUS_KEY))).toBeNull();
  });

  it("seeds live steps from /plan approval via shared extension bus and restores on branch switch", () => {
    const { pi, handlers, appended } = createFakePi();
    todoStepsExtension(pi);

    const statuses = new Map<string, string | undefined>();
    const ctx = {
      ui: {
        setStatus: (key: string, value: string | undefined) => {
          statuses.set(key, value);
        }
      },
      sessionManager: {
        getBranch: () =>
          appended.map((entry) => ({
            type: "custom",
            customType: entry.type,
            data: entry.data
          }))
      }
    };

    getSharedExtensionBus(pi)?.emit(TODO_SEED_EVENT, {
      title: "Add live checklist",
      steps: [
        { title: "Create extension", status: "in_progress" },
        { title: "Wire Composer banner", status: "pending" },
        { title: "Run tests", status: "pending" }
      ],
      ctx
    });

    const seeded = parseTodoStatus(statuses.get(TODO_STATUS_KEY));
    expect(seeded?.source).toBe("plan");
    expect(seeded?.steps).toHaveLength(3);
    expect(seeded?.steps[0]?.status).toBe("in_progress");

    // Simulate reload / branch switch restoration
    statuses.clear();
    for (const fn of handlers.get("session_tree") ?? []) {
      fn({}, ctx);
    }
    const restored = parseTodoStatus(statuses.get(TODO_STATUS_KEY));
    expect(restored?.title).toBe("Add live checklist");
    expect(restored?.steps).toHaveLength(3);
  });

  it("caps normalized steps at 12 and computes summary counts accurately", () => {
    const raw = Array.from({ length: 16 }, (_, idx) => ({
      title: `Step ${idx + 1}`,
      status: idx < 10 ? "done" : idx === 10 ? "skipped" : "done"
    }));
    const steps = normalizeTodoSteps(raw);
    expect(steps).toHaveLength(12);
    const summary = summarizeTodoState({ steps });
    expect(summary.total).toBe(12);
    expect(summary.done).toBe(11);
    expect(summary.skipped).toBe(1);
    expect(summary.allFinished).toBe(true);
  });
});
