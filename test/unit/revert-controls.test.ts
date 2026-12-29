import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CheckpointPreviewResponse, Turn, TurnFileChangeSummary } from "../../src/shared/types.js";
import { TurnFiles } from "../../web/src/components/TurnFiles.js";
import { TurnItem } from "../../web/src/components/TurnItem.js";
import { CheckpointRevertModal } from "../../web/src/components/tree/CheckpointRevertModal.js";

vi.mock("@shared/workspace-path", async () => await import("../../src/shared/workspace-path.js"));
vi.mock("@shared/generated-images", async () => await import("../../src/shared/generated-images.js"));

let root: HTMLElement;
beforeEach(() => {
  const { document, window } = parseHTML("<html><body><div id='app'></div></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  root = document.getElementById("app")!;
});
afterEach(() => {
  act(() => render(null, root));
  vi.unstubAllGlobals();
});

const click = (selector: string) => act(async () => root.querySelector<HTMLButtonElement>(selector)!.click());
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

it("labels excluded turn changes and confirms ordinary revert using the visible scope", async () => {
  const file = (path: string, source: TurnFileChangeSummary["source"], revertible: boolean): TurnFileChangeSummary =>
    ({ path, source, revertible, kind: "edited", added: 1, removed: 0 });
  const turn: Turn = {
    id: "turn-1", index: 0, startedAt: 1, completedAt: 2, status: "completed",
    userMessage: { text: "edit files", timestamp: 1 }, thinkingBlocks: [], toolCalls: [], assistantText: "done", assistantSegments: [],
    fileChanges: [file("ready.txt", "edit", true), file("shell.txt", "shell", false), file("readonly.txt", "edit", false)]
  };
  const fetch = vi.fn().mockResolvedValue(response({
    turnId: turn.id, revertedPaths: ["ready.txt"], conflicts: [],
    outcomes: [{ path: "ready.txt", status: "reverted" }], fileChanges: []
  }));
  vi.stubGlobal("fetch", fetch);
  const onReverted = vi.fn();
  act(() => render(h(TurnFiles, { turn, cwd: "/project", sessionKey: "p:s", onReverted }), root));
  await click(".tf-head-toggle");
  expect([...root.querySelectorAll(".tf-list .file-badge")].map((node) => node.textContent)).toEqual(["Shell 变更 · 仅可审阅", "仅可审阅"]);
  expect(root.querySelectorAll(".tf-list .is-revert")).toHaveLength(1);
  await click(".tf-icon-action");
  const confirmation = root.querySelector(".turn-files-confirm")!.textContent;
  expect(confirmation).toContain("将尝试撤销 1 个文件：ready.txt");
  expect(confirmation).toContain("不在撤销范围内（2 个文件）：shell.txt, readonly.txt");
  expect(confirmation).toContain("不回退对话");
  expect(fetch).not.toHaveBeenCalled();
  await click(".file-revert-confirm");
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ path: "ready.txt" });
  await vi.waitFor(() => expect(onReverted).toHaveBeenCalledExactlyOnceWith(turn.id, ["ready.txt"]));
});

it("confirms only the selected expanded file and cancels on turn replacement", async () => {
  const turn: Turn = {
    id: "turn-1", userEntryId: "native-a", index: 0, startedAt: 1, status: "completed",
    userMessage: { text: "edit files", timestamp: 1 }, thinkingBlocks: [], toolCalls: [], assistantText: "done", assistantSegments: [],
    fileChanges: ["first.txt", "second.txt"].map(path => ({ path, source: "edit", kind: "edited", revertible: true, added: 1, removed: 0 }))
  };
  const fetch = vi.fn().mockResolvedValue(response({
    turnId: turn.id, revertedPaths: ["second.txt"], conflicts: [], outcomes: [], fileChanges: []
  }));
  vi.stubGlobal("fetch", fetch);
  const paint = (current: Turn) => act(() => render(h(TurnFiles, { turn: current, cwd: "/project", sessionKey: "p:s" }), root));
  paint(turn);
  await click(".tf-head-toggle");
  await click(".tf-list li:first-child .is-revert");
  expect(fetch).not.toHaveBeenCalled();
  expect(root.querySelector(".turn-files-confirm")?.textContent).toContain("first.txt");
  paint({ ...turn, userEntryId: "native-b" });
  expect(root.querySelector(".file-revert-confirm")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  await click(".tf-list li:last-child .is-revert");
  expect(root.querySelector(".turn-files-confirm")?.textContent).toContain("second.txt");
  await click(".file-revert-confirm");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({ path: "second.txt", expectedEntryId: "native-b" });
});

const preview: CheckpointPreviewResponse = {
  canRevert: true, targetTurnId: "turn-1", targetEntryId: "entry", targetParentLeafId: "parent",
  activeLeafId: "leaf", planFingerprint: "plan", tailTurnIds: ["turn-1"], tailTurnCount: 1,
  plannedFiles: [], blockers: []
};

it("does not offer conversation-only rewind when atomic preview is blocked", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({
    ...preview, canRevert: false, blockers: [{ code: "unrevertible_change", path: "blocked.txt", message: "blocked.txt 仅可审阅" }]
  })));
  await act(async () => render(h(CheckpointRevertModal, { turnId: "turn-1", sessionKey: "p:s", onReverted: vi.fn(), onClose: vi.fn() }), root));
  await vi.waitFor(() => expect(root.textContent).toContain("预检未通过，不会修改文件或回退对话"));
  expect(root.textContent).toContain("blocked.txt 仅可审阅");
  expect(root.textContent).not.toContain("确认后只回退对话");
  expect(root.querySelector<HTMLButtonElement>(".btn-danger-sm")!.disabled).toBe(true);
});

it("keeps actual compensation failure visible and disallows resubmission until a fresh preview", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(preview))
    .mockResolvedValueOnce(response({ error: "部分文件补偿失败：first.txt" }, 409))
    .mockResolvedValueOnce(response(preview));
  vi.stubGlobal("fetch", fetch);
  const onReverted = vi.fn();
  await act(async () => render(h(CheckpointRevertModal, { turnId: "turn-1", sessionKey: "p:s", onReverted, onClose: vi.fn() }), root));
  await vi.waitFor(() => expect(root.textContent).toContain("确认后只回退对话"));
  await click(".btn-danger-sm");
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain("部分文件补偿失败：first.txt"));
  expect(root.querySelector<HTMLButtonElement>(".btn-danger-sm")!.disabled).toBe(true);
  expect(fetch.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    ["/api/sessions/p%3As/checkpoint/preview?turnId=turn-1", undefined],
    ["/api/sessions/p%3As/checkpoint/revert", "POST"]
  ]);
  expect(onReverted).not.toHaveBeenCalled();
  await click(".git-modal-footer button:first-child");
  expect(fetch.mock.calls.slice(2).map(([url, init]) => [url, init.method])).toEqual([
    ["/api/sessions/p%3As/checkpoint/preview?turnId=turn-1", undefined]
  ]);
  await vi.waitFor(() => expect(root.querySelector<HTMLButtonElement>(".btn-danger-sm")!.disabled).toBe(false));
});

it("offers conversation-only rewind to composer when files conflict in unified mode without redundant preview fetch", async () => {
  const conflictPreview: CheckpointPreviewResponse = {
    ...preview,
    canRevert: false,
    plannedFiles: [{ path: "app.ts", action: "restore", turnCount: 1 }],
    blockers: [{ code: "file_conflict", path: "app.ts", message: "app.ts 已被外部修改" }]
  };
  const fetch = vi.fn().mockResolvedValue(response({
    ok: true,
    checkpointId: "conv-1",
    revertedTurnIds: ["turn-1"],
    revertedPaths: [],
    activeLeafId: "parent",
    editorText: "original prompt",
    snapshot: { sessionKey: "p:s", turns: [] }
  }));
  vi.stubGlobal("fetch", fetch);
  const onReverted = vi.fn();
  await act(async () =>
    render(
      h(CheckpointRevertModal, {
        turnId: "turn-1",
        sessionKey: "p:s",
        initialPreview: conflictPreview,
        allowConversationOnly: true,
        onReverted,
        onClose: vi.fn()
      }),
      root
    )
  );
  // Uses initialPreview directly with zero redundant preview fetch
  expect(fetch).not.toHaveBeenCalled();
  const radios = [...root.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  expect(radios).toHaveLength(2);
  expect(Boolean(radios[0]!.checked || radios[0]!.hasAttribute("checked"))).toBe(true);
  expect(radios[1]!.disabled).toBe(true);
  await click(".git-modal-footer .btn-primary");
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
    turnId: "turn-1",
    expectedLeafId: "leaf",
    mode: "conversation"
  });
  await vi.waitFor(() => expect(onReverted).toHaveBeenCalledTimes(1));
});

it("renders account login and rewind-to-composer recovery actions on auth errors without inline edit box", async () => {
  const onRewind = vi.fn();
  const onOpenProviders = vi.fn();
  const authErrorTurn: Turn = {
    id: "turn-auth-err",
    userEntryId: "entry-1",
    index: 0,
    startedAt: 1,
    completedAt: 2,
    status: "error",
    errorMessage: "google-ai-ultra: Your Google AI Ultra plan sign-in is no longer valid. Run /login to re-authenticate.",
    userMessage: { text: "Hello", timestamp: 1 },
    thinkingBlocks: [],
    toolCalls: [],
    assistantText: "",
    assistantSegments: []
  };
  await act(async () =>
    render(
      h(TurnItem, {
        cwd: "/project",
        sessionKey: "p:s",
        turn: authErrorTurn,
        deferOffscreen: false,
        preserveTracePosition: (_anchor, change) => change(),
        onRewindTurnToComposer: onRewind,
        onOpenProviderSettings: onOpenProviders
      }),
      root
    )
  );
  expect(root.querySelector(".turn-inline-edit-box")).toBeNull();
  const buttons = [...root.querySelectorAll<HTMLButtonElement>(".turn-error-recovery button")];
  expect(buttons.map((b) => b.textContent?.trim())).toEqual(["账号与登录", "撤回到输入框"]);
  await act(async () => buttons[0]!.click());
  expect(onOpenProviders).toHaveBeenCalledTimes(1);
  await act(async () => buttons[1]!.click());
  expect(onRewind).toHaveBeenCalledWith(authErrorTurn);
});

it("recognizes Pi 1.12.0 sign-in-again auth errors without /login wording", async () => {
  for (const errorMessage of [
    "Insufficient authentication scopes. Please sign in again.",
    "google-ai-ultra: Your Google AI Ultra plan sign-in is no longer valid. Please sign in again.",
    "Sign in to Radius again"
  ]) {
    const authErrorTurn: Turn = {
      id: "turn-auth-112",
      userEntryId: "entry-1",
      index: 0,
      startedAt: 1,
      completedAt: 2,
      status: "error",
      errorMessage,
      userMessage: { text: "Hello", timestamp: 1 },
      thinkingBlocks: [],
      toolCalls: [],
      assistantText: "",
      assistantSegments: []
    };
    await act(async () =>
      render(
        h(TurnItem, {
          cwd: "/project",
          sessionKey: "p:s",
          turn: authErrorTurn,
          deferOffscreen: false,
          preserveTracePosition: (_anchor, change) => change(),
          onRewindTurnToComposer: vi.fn(),
          onOpenProviderSettings: vi.fn()
        }),
        root
      )
    );
    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".turn-error-recovery button")];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(["账号与登录", "撤回到输入框"]);
  }
});
