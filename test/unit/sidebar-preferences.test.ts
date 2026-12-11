import { describe, expect, it } from "vitest";
import {
  applySavedOrder,
  clampSidebarWidth,
  computeSidebarMaxWidthForLayout,
  readProjectOrder,
  readSessionOrderByProject,
  readSidebarExpanded,
  readSidebarWidth,
  reorderIds,
  resolveEffectiveSidebarWidth,
  resolveEffectiveWorkbenchWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_EXPANDED_KEY,
  SIDEBAR_MAIN_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_PROJECT_ORDER_KEY,
  SIDEBAR_SESSION_ORDER_KEY,
  SIDEBAR_WIDTH_KEY,
  WORKBENCH_DIVIDER_WIDTH,
  writeProjectOrder,
  writeSessionOrderByProject,
  writeSidebarExpanded,
  writeSidebarWidth
} from "../../web/src/lib/sidebar-preferences";
import { parseSessionDisplayTitle } from "../../web/src/lib/sidebar-visuals";

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem(key: string) {
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      data.set(key, value);
    }
  };
}

describe("sidebar preferences", () => {
  it("persists and restores project expand/collapse states safely", () => {
    const store = createMemoryStorage();
    expect(readSidebarExpanded(store)).toEqual({});

    writeSidebarExpanded({ p1: true, p2: false, p3: true }, store);
    expect(readSidebarExpanded(store)).toEqual({ p1: true, p2: false, p3: true });

    store.setItem(SIDEBAR_EXPANDED_KEY, "{broken");
    expect(readSidebarExpanded(store)).toEqual({});
  });

  it("persists deduplicated project and per-project session orders", () => {
    const store = createMemoryStorage();
    writeProjectOrder(["p2", "p1", "p2", "p3"], store);
    expect(readProjectOrder(store)).toEqual(["p2", "p1", "p3"]);

    writeSessionOrderByProject({ p1: ["s2", "s1", "s2"], p2: ["s9"] }, store);
    expect(readSessionOrderByProject(store)).toEqual({ p1: ["s2", "s1"], p2: ["s9"] });

    store.setItem(SIDEBAR_PROJECT_ORDER_KEY, "null");
    store.setItem(SIDEBAR_SESSION_ORDER_KEY, "[]");
    expect(readProjectOrder(store)).toEqual([]);
    expect(readSessionOrderByProject(store)).toEqual({});
  });

  it("applies saved order with configurable placement for unseen items", () => {
    const projects = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    // Unknown projects append at end
    expect(applySavedOrder(projects, (p) => p.id, ["c", "a"], "end").map((p) => p.id)).toEqual([
      "c", "a", "b", "d"
    ]);
    // Newly created sessions appear at start while keeping saved order for existing sessions
    expect(applySavedOrder(projects, (p) => p.id, ["c", "a"], "start").map((p) => p.id)).toEqual([
      "b", "d", "c", "a"
    ]);
  });

  it("reorders ids cleanly and ignores out-of-range moves", () => {
    expect(reorderIds(["a", "b", "c", "d"], 3, 1)).toEqual(["a", "d", "b", "c"]);
    expect(reorderIds(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(reorderIds(["a", "b", "c"], 1, 1)).toEqual(["a", "b", "c"]);
    expect(reorderIds(["a", "b", "c"], -1, 2)).toEqual(["a", "b", "c"]);
  });

  it("extracts clean session command badges without duplicating bare commands", () => {
    expect(parseSessionDisplayTitle("普通会话标题")).toEqual({ badges: [], text: "普通会话标题" });
    expect(parseSessionDisplayTitle("/goal /skill:chinese-novelist 续写第三章")).toEqual({
      badges: ["goal"],
      text: "续写第三章"
    });
    expect(parseSessionDisplayTitle("/skill:code-review 检查安全边界")).toEqual({
      badges: ["code-review"],
      text: "检查安全边界"
    });
    expect(parseSessionDisplayTitle("/goal")).toEqual({
      badges: [],
      text: "/goal"
    });
  });

  it("clamps and persists resizable sidebar width within safe bounds", () => {
    const store = createMemoryStorage();
    expect(readSidebarWidth(store)).toBe(SIDEBAR_DEFAULT_WIDTH);

    writeSidebarWidth(312, store);
    expect(readSidebarWidth(store)).toBe(312);

    // Clamps below min and above max
    expect(clampSidebarWidth(120)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampSidebarWidth(999)).toBe(SIDEBAR_MAX_WIDTH);
    expect(clampSidebarWidth(380, 320)).toBe(320);

    writeSidebarWidth(80, store);
    expect(readSidebarWidth(store)).toBe(SIDEBAR_MIN_WIDTH);

    store.setItem(SIDEBAR_WIDTH_KEY, "not-a-number");
    expect(readSidebarWidth(store)).toBe(SIDEBAR_DEFAULT_WIDTH);

    // At 1230px with a 410px docked Workbench (+5px divider) and 560px chat minimum,
    // a saved 400px sidebar must clamp to 255px so the Workbench is never clipped.
    expect(computeSidebarMaxWidthForLayout(1230, 410)).toBe(255);
    expect(resolveEffectiveSidebarWidth(400, 1230, 410)).toBe(255);
    // When Workbench closes, the full saved preference (400px) is restored cleanly.
    expect(resolveEffectiveSidebarWidth(400, 1440, 0)).toBe(400);

    // At 1230px with a saved 500px docked Workbench, effective Workbench width caps so all 3 columns fit within 1230px.
    const effSidebar1230 = resolveEffectiveSidebarWidth(248, 1230, 500);
    const effWb1230 = resolveEffectiveWorkbenchWidth(500, 1230, effSidebar1230);
    expect(effSidebar1230 + SIDEBAR_MAIN_MIN_WIDTH + WORKBENCH_DIVIDER_WIDTH + effWb1230).toBeLessThanOrEqual(1230);
  });
});
