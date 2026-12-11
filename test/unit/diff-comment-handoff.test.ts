import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { expect, it, vi } from "vitest";
import { DiffComments, type ReviewComment } from "../../web/src/components/DiffComments.js";

it("keeps the review comment until the target composer applies it", async () => {
  const { window, document } = parseHTML("<div id='app'></div>");
  const root = document.getElementById("app")!;
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  const note: ReviewComment = {
    id: "note", path: "sample.ts", source: "turn-a", layer: "turn",
    side: "new", line: "3", code: "return total;", text: "Explain the total"
  };
  const removeSubmitted = vi.fn();
  const onAdd = vi.fn<(message: string, onApplied: () => void) => void>();
  try {
    act(() => render(h(DiffComments, {
      state: { sessionKey: "project:a", comments: [note], update: vi.fn(), select: vi.fn(), removeSubmitted, getLatest: () => [note] },
      isStale: () => false,
      verify: async () => new Map(),
      onAdd
    }), root));
    await act(async () => root.querySelector<HTMLButtonElement>(".btn-secondary")!.click());
    expect(onAdd).toHaveBeenCalledTimes(1);
    const [message, applied] = onAdd.mock.calls[0]!;
    expect(message).toContain("sample.ts:3");
    expect(message).toContain(note.text);
    expect(removeSubmitted).not.toHaveBeenCalled();
    act(applied);
    expect(removeSubmitted).toHaveBeenCalledExactlyOnceWith([note]);
  } finally {
    act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});
