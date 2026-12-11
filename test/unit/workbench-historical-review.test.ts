import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RegisteredProject, SessionSnapshot, Turn } from "../../src/shared/types.js";
import { WorkbenchPane, type WorkbenchTab } from "../../web/src/components/WorkbenchPane.js";
import { clearSessionWorkbenchState, saveSessionWorkbenchTabs } from "../../web/src/lib/session-workbench-state.js";

vi.mock("@shared/workspace-path", async () => await import("../../src/shared/workspace-path.js"));
vi.mock("@shared/generated-images", async () => await import("../../src/shared/generated-images.js"));
vi.mock("@shared/provider-capabilities", async () => await import("../../src/shared/provider-capabilities.js"));

const sessionKey = "p:s";
const path = "same.txt";
const entry = { turnId: "turn-1", userEntryId: "native-a", assistantLeafEntryId: "reply-a" };
const changesTab: WorkbenchTab = { id: "changes", kind: "changes", label: "变更" };
const diffTab: WorkbenchTab = {
  id: "dedicated", kind: "turn-diff", label: path, folderId: "f", relPath: path,
  turnDiff: { ...entry, sessionKey, rawPath: path, folderId: "f", relPath: path }
};
const project = { projectId: "p", folders: [{ folderId: "f", name: "project", path: "/project" }] } as RegisteredProject;
const noop = () => {};
const turn: Turn = {
  id: entry.turnId, userEntryId: entry.userEntryId, assistantLeafEntryId: entry.assistantLeafEntryId,
  index: 0, startedAt: 1, completedAt: 2, status: "completed", userMessage: { text: "edit", timestamp: 1 },
  thinkingBlocks: [], toolCalls: [], assistantText: "done", assistantSegments: [],
  fileChanges: [{ path, folderId: "f", relPath: path, source: "edit", kind: "edited", revertible: true, added: 1, removed: 1 }]
};
let root: HTMLElement;
let fetch: ReturnType<typeof vi.fn>;
let line: string;
const requests = (suffix: string) => fetch.mock.calls.filter(([url]) => String(url).includes(suffix));
const click = (selector: string) => act(async () => root.querySelector<HTMLButtonElement>(selector)!.click());

beforeEach(() => {
  const { document, window } = parseHTML("<html><body><div id='app'></div></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("HTMLElement", window.HTMLElement);
  vi.stubGlobal("Node", window.Node);
  window.HTMLElement.prototype.scrollIntoView = noop;
  window.HTMLElement.prototype.hidePopover = noop;
  root = document.getElementById("app")!;
  line = "original branch line";
  fetch = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes("/diff?") ? {
    turnId: turn.id, ...turn.fileChanges![0], reverted: false, isGitRepo: false, isBinary: false,
    diff: `@@ -1,1 +1,1 @@\n-before\n+${line}\n`
  } : url.includes("/revert") ? {
    turnId: turn.id, revertedPaths: [path], conflicts: [], outcomes: [], fileChanges: []
  } : { folders: [], fileManager: { kind: "file-manager" } })));
  vi.stubGlobal("fetch", fetch);
});

afterEach(() => {
  act(() => render(null, root));
  clearSessionWorkbenchState();
  vi.unstubAllGlobals();
});

function save(activeTab: WorkbenchTab, captured = true) {
  const tab = captured || !activeTab.turnDiff ? activeTab : {
    ...activeTab, turnDiff: { turnId: turn.id, sessionKey, rawPath: path, folderId: "f", relPath: path }
  };
  const targets = { reviewTurnId: turn.id, ...(captured ? { reviewTurn: entry } : {}) };
  saveSessionWorkbenchTabs(sessionKey, {
    tabs: tab.kind === "changes" ? [tab, diffTab] : [changesTab, tab], activeTabId: tab.id,
    mdSourceMode: {}, htmlSourceMode: {}, changesScope: "session", selectedReviewPath: path, ...targets
  });
}

const paint = (activeTurn: Turn = turn, workspaceRefreshSeq = 0) => act(async () => {
  render(h(WorkbenchPane, {
    visible: true, project, snapshot: { projectId: "p", sessionKey, sessionId: "s", cwd: "/project", turns: [activeTurn] } as SessionSnapshot,
    openRequest: null, workspaceRefreshSeq, onError: noop, onRequestHandled: noop, terminalDockMode: "unpinned",
    terminalActive: false, onPinTerminal: noop, onTerminalTabActiveChange: noop, onTerminalSlotRectChange: noop,
    onNewSessionInFolder: noop, onClosePane: noop
  }), root);
});

it.each([changesTab, diffTab])("never loads a saved $kind review for a recycled turn ID", async (tab) => {
  save(tab);
  line = "unrelated branch line";
  await paint({ ...turn, userEntryId: "native-b", assistantLeafEntryId: "reply-b" });
  expect(requests("/diff?")).toHaveLength(0);
  expect(root.textContent).not.toContain(line);
  expect(root.textContent).toContain("无法确认此历史轮次");
});

it.each([changesTab, diffTab])("does not infer a missing captured entry for a saved $kind review", async (tab) => {
  save(tab, false);
  await paint();
  expect(requests("/diff?")).toHaveLength(0);
  expect(root.textContent).toContain("无法确认此历史轮次");
});

it.each([changesTab, diffTab])("hides an already loaded $kind diff after branch replacement and skips refresh", async (tab) => {
  save(tab);
  await paint();
  await vi.waitFor(() => expect(root.textContent).toContain(line));
  const count = requests("/diff?").length;
  expect(count).toBeGreaterThan(0);
  await paint({ ...turn, assistantLeafEntryId: "other-reply" }, 1);
  expect(root.textContent).not.toContain(line);
  expect(requests("/diff?")).toHaveLength(count);
});

it("requires explicit confirmation before reverting a file from the dedicated Diff", async () => {
  save(diffTab);
  await paint();
  await vi.waitFor(() => expect(root.querySelector(".wb-revert-btn")).not.toBeNull());
  await click(".wb-revert-btn");
  expect(requests("/revert")).toHaveLength(0);
  expect(root.querySelector(".turn-files-confirm")?.textContent).toContain(path);
  await click('.wb-dyn-tab-btn[aria-label="变更"]');
  await click(`.wb-dyn-tab-btn[aria-label="${path}"]`);
  expect(root.querySelector(".turn-files-confirm")).toBeNull();
  await click(".wb-revert-btn");
  await click(".file-revert-confirm");
  expect(requests("/revert")).toHaveLength(1);
  expect(JSON.parse(requests("/revert")[0]![1].body)).toEqual({ path, folderId: "f", relPath: path, expectedEntryId: "reply-a" });
});

it("requires a new confirmation after moving to another file in Changes", async () => {
  save(changesTab);
  const other = "other.txt";
  await paint({ ...turn, fileChanges: [...turn.fileChanges!, { ...turn.fileChanges![0]!, path: other, relPath: other }] });
  const chooseRevert = async () => {
    // LinkeDOM does not run the native popover lifecycle.
    const menu = root.querySelector('[role="menu"]')!;
    await act(async () => menu.dispatchEvent(Object.assign(new window.Event("beforetoggle"), { newState: "open" })));
    await vi.waitFor(() => expect(root.querySelector('[role="menuitem"].danger')).not.toBeNull());
    await click('[role="menuitem"].danger');
  };
  await vi.waitFor(() => expect(root.textContent).toContain(line));
  await chooseRevert();
  expect(requests("/revert")).toHaveLength(0);
  expect(root.querySelector(".turn-files-confirm")?.textContent).toContain(path);
  await click('button[aria-label="下一个文件"]');
  expect(root.querySelector(".turn-files-confirm")).toBeNull();
  await vi.waitFor(() => expect(root.textContent).toContain(other));
  await chooseRevert();
  expect(root.querySelector(".turn-files-confirm")?.textContent).toContain(other);
  await click(".file-revert-confirm");
  expect(requests("/revert")).toHaveLength(1);
  expect(JSON.parse(requests("/revert")[0]![1].body)).toEqual({ path: other, folderId: "f", relPath: other, expectedEntryId: "reply-a" });
});
