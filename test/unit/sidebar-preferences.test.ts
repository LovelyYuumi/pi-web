import { describe, expect, it } from "vitest";
import {
  applySavedOrder,
  readProjectOrder,
  readSessionOrderByProject,
  readSidebarExpanded,
  reorderIds,
  SIDEBAR_EXPANDED_KEY,
  SIDEBAR_PROJECT_ORDER_KEY,
  SIDEBAR_SESSION_ORDER_KEY,
  writeProjectOrder,
  writeSessionOrderByProject,
  writeSidebarExpanded
} from "../../web/src/lib/sidebar-preferences";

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
});
