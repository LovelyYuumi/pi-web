import { afterEach, describe, expect, it } from "vitest";
import {
  clearSessionWorkbenchState,
  getSessionWorkbenchPane,
  getSessionWorkbenchTabs,
  migrateSessionWorkbenchState,
  resolveSessionWorkbenchKey,
  saveSessionWorkbenchPane,
  saveSessionWorkbenchTabs
} from "../../web/src/lib/session-workbench-state";

afterEach(() => {
  clearSessionWorkbenchState();
});

describe("session-workbench-state", () => {
  it("isolates open/maximized and tab states across sessions", () => {
    const keyA = resolveSessionWorkbenchKey({ projectId: "p1", sessionKey: "p1:s1", sessionId: "s1" });
    const keyB = resolveSessionWorkbenchKey({ projectId: "p1", sessionKey: "p1:s2", sessionId: "s2" });

    saveSessionWorkbenchPane(keyA, { open: true, maximized: false });
    saveSessionWorkbenchTabs(keyA, {
      tabs: [
        { id: "file:f0:README.md", kind: "file", label: "README.md", folderId: "f0", relPath: "README.md" },
        { id: "changes", kind: "changes", label: "变更" }
      ],
      activeTabId: "file:f0:README.md",
      mdSourceMode: { "file:f0:README.md": false },
      htmlSourceMode: {},
      changesScope: "session",
      treeScope: "all"
    });

    saveSessionWorkbenchPane(keyB, { open: false, maximized: false });
    saveSessionWorkbenchTabs(keyB, {
      tabs: [{ id: "terminal", kind: "terminal", label: "终端" }],
      activeTabId: "terminal",
      mdSourceMode: {},
      htmlSourceMode: {},
      changesScope: "git",
      treeScope: "changed"
    });

    expect(getSessionWorkbenchPane(keyA)).toEqual({ open: true, maximized: false });
    expect(getSessionWorkbenchTabs(keyA)?.activeTabId).toBe("file:f0:README.md");
    expect(getSessionWorkbenchTabs(keyA)?.mdSourceMode).toEqual({ "file:f0:README.md": false });

    expect(getSessionWorkbenchPane(keyB)).toEqual({ open: false, maximized: false });
    expect(getSessionWorkbenchTabs(keyB)?.activeTabId).toBe("terminal");
    expect(getSessionWorkbenchTabs(keyB)?.treeScope).toBe("changed");
  });

  it("migrates saved workbench state when a draft session receives a persisted sessionId", () => {
    const draftKey = resolveSessionWorkbenchKey({ projectId: "p1", sessionKey: "p1:draft-1" });
    const persistedKey = resolveSessionWorkbenchKey({ projectId: "p1", sessionKey: "p1:draft-1", sessionId: "uuid-99" });

    saveSessionWorkbenchPane(draftKey, { open: true, maximized: true });
    saveSessionWorkbenchTabs(draftKey, {
      tabs: [{ id: "file:f0:src/app.ts", kind: "file", label: "app.ts", folderId: "f0", relPath: "src/app.ts" }],
      activeTabId: "file:f0:src/app.ts",
      mdSourceMode: {},
      htmlSourceMode: {}
    });

    migrateSessionWorkbenchState(draftKey, persistedKey);

    expect(getSessionWorkbenchPane(draftKey)).toBeUndefined();
    expect(getSessionWorkbenchPane(persistedKey)).toEqual({ open: true, maximized: true });
    expect(getSessionWorkbenchTabs(persistedKey)?.activeTabId).toBe("file:f0:src/app.ts");
  });

  it("evicts oldest entries beyond the 32-session LRU cap", () => {
    for (let i = 0; i < 36; i++) {
      saveSessionWorkbenchPane(`p1:s-${i}`, { open: i % 2 === 0, maximized: false });
    }
    expect(getSessionWorkbenchPane("p1:s-0")).toBeUndefined();
    expect(getSessionWorkbenchPane("p1:s-3")).toBeUndefined();
    expect(getSessionWorkbenchPane("p1:s-4")).toEqual({ open: true, maximized: false });
    expect(getSessionWorkbenchPane("p1:s-35")).toEqual({ open: false, maximized: false });
  });
});
