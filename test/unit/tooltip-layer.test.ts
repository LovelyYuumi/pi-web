import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { expect, it, vi } from "vitest";
import { TooltipLayer } from "../../web/src/components/TooltipLayer.js";

it("opens a help tooltip on activation and dismisses it without changing unrelated controls", () => {
  const { document, window } = parseHTML(`
    <html><body><div id="app"></div>
      <button id="help" data-tooltip="Changes the width of the chat column."
        data-tooltip-activate aria-expanded="false" aria-label="About chat width">?</button>
      <button id="outside" data-tooltip="Menu" aria-expanded="true">Outside</button>
    </body></html>`);
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  vi.stubGlobal("Node", window.Node);
  vi.stubGlobal("Element", window.Element);
  vi.stubGlobal("MutationObserver", window.MutationObserver);
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  const root = document.getElementById("app")!;
  const help = document.getElementById("help")!;
  const outside = document.getElementById("outside")!;
  const hint = () => document.getElementById("workspace-tooltip");
  try {
    act(() => render(h(TooltipLayer, null), root));

    help.click();
    expect(hint()?.textContent).toBe("Changes the width of the chat column.");
    expect(help.getAttribute("aria-expanded")).toBe("true");
    expect(help.getAttribute("aria-controls")).toBe(hint()?.id);

    help.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    help.click();
    expect(hint()).not.toBeNull();

    outside.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
    outside.click();
    expect(hint()).toBeNull();
    expect(help.getAttribute("aria-expanded")).toBe("false");
    expect(outside.getAttribute("aria-expanded")).toBe("true");
  } finally {
    act(() => render(null, root));
    vi.unstubAllGlobals();
  }
});
