import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { useState } from "preact/hooks";
import { act } from "preact/test-utils";
import { expect, it, vi } from "vitest";
import { SessionOverviewCard, SessionOverviewPreview, SessionOverviewToggle } from "../../web/src/components/SessionOverviewCard.js";

vi.mock("../../web/src/lib/turn-file-ui.js", () => ({
  summarizeChangeTotals: () => ({ totalAdded: 0, totalRemoved: 0, hasStats: false, activeCount: 0 }),
  splitDisplayPath: (path: string) => ({ fileName: path, dirPath: "" })
}));

it("keeps the session summary open until the summary button is clicked again", () => {
  const { document, window } = parseHTML("<html><body><div id='app'></div><button id='outside'>Compose</button></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  const root = document.getElementById("app")!;
  const onOpenReview = vi.fn();
  const onOpenFiles = vi.fn();
  const onOpenTerminal = vi.fn();
  function Summary() {
    const [open, setOpen] = useState(false);
    return h("div", null, [
      h(SessionOverviewToggle, { panelId: "summary", open, onToggle: () => setOpen(!open) }),
      h(SessionOverviewCard, {
        id: "summary", open, turnsCount: 2, sessionChanges: [], terminalActive: false,
        onOpenReview, onOpenFiles, onOpenTerminal
      })
    ]);
  }
  try {
    act(() => render(h(Summary, null), root));
    const trigger = root.querySelector<HTMLButtonElement>(".header-summary-trigger")!;
    const card = root.querySelector<HTMLElement>(".header-summary-card")!;
    expect(card.hidden).toBe(true);

    act(() => trigger.click());
    expect(card.hidden).toBe(false);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(trigger.getAttribute("aria-controls")).toBe(card.id);
    act(() => {
      const outside = document.getElementById("outside")!;
      outside.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
      outside.click();
    });
    expect(card.hidden).toBe(false);

    for (const action of card.querySelectorAll<HTMLButtonElement>("button")) act(() => action.click());
    expect(onOpenReview).toHaveBeenCalledOnce();
    expect(onOpenFiles).toHaveBeenCalledOnce();
    expect(onOpenTerminal).toHaveBeenCalledOnce();
    expect(card.hidden).toBe(false);

    act(() => trigger.click());
    expect(card.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  } finally {
    act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});

it("dismisses the temporary summary on outside interaction and keeps its actions usable", () => {
  const { document, window } = parseHTML("<html><body><div id='app'></div><button id='outside'>Compose</button></body></html>");
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("Node", window.Node);
  const root = document.getElementById("app")!;
  const outside = document.getElementById("outside")!;
  const onOpenFiles = vi.fn();
  try {
    act(() => render(h(SessionOverviewPreview, {
      id: "preview", turnsCount: 2, sessionChanges: [], terminalActive: false,
      onOpenReview: vi.fn(), onOpenFiles, onOpenTerminal: vi.fn()
    }), root));
    const trigger = root.querySelector<HTMLButtonElement>(".header-summary-trigger")!;
    const card = root.querySelector<HTMLElement>(".header-summary-card")!;
    expect(card.hidden).toBe(true);

    act(() => trigger.click());
    expect(card.hidden).toBe(false);
    act(() => outside.dispatchEvent(new window.Event("focusin", { bubbles: true })));
    expect(card.hidden).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    act(() => trigger.click());
    act(() => outside.dispatchEvent(new window.Event("pointerdown", { bubbles: true })));
    expect(card.hidden).toBe(true);

    act(() => trigger.click());
    act(() => card.querySelector<HTMLButtonElement>(".header-summary-tools button")!.click());
    expect(onOpenFiles).toHaveBeenCalledOnce();
    expect(card.hidden).toBe(true);
  } finally {
    act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});
