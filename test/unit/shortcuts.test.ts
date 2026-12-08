import { describe, expect, it } from "vitest";
import { formatShortcutHint, matchAppShortcut, SHORTCUT_ITEMS } from "../../web/src/lib/shortcuts.js";

describe("Keyboard shortcut matching & terminal focus guard", () => {
  it("keeps primary guide links stable and gives alternate bindings distinct anchors", () => {
    const anchors = SHORTCUT_ITEMS.map(item => item.guideId ?? item.action);
    expect(new Set(anchors).size).toBe(anchors.length);
    expect(anchors).toEqual(expect.arrayContaining([
      "toggle_workbench", "toggle_workbench_compat", "toggle_terminal", "toggle_terminal_quick"
    ]));
  });

  it("matches Cmd+B and Option+Cmd+B on macOS even when Option produces Unicode chars", () => {
    expect(
      matchAppShortcut(
        { code: "KeyB", key: "b", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        { isMac: true }
      )
    ).toBe("toggle_sidebar");

    // macOS Option+Cmd+B reports key: "∫" while physical code stays "KeyB"
    expect(
      matchAppShortcut(
        { code: "KeyB", key: "∫", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false },
        { isMac: true }
      )
    ).toBe("toggle_workbench");

    expect(
      matchAppShortcut(
        { code: "KeyJ", key: "j", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        { isMac: true }
      )
    ).toBe("toggle_terminal");

    expect(
      matchAppShortcut(
        { code: "KeyT", key: "†", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false },
        { isMac: true }
      )
    ).toBe("toggle_theme");
  });

  it("protects xterm PTY from hijacking Ctrl+B / Ctrl+K while keeping Cmd+B & Ctrl+` active", () => {
    expect(
      matchAppShortcut(
        { code: "KeyB", key: "b", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
        { isMac: true, isInsideTerminal: true }
      )
    ).toBeNull();

    expect(
      matchAppShortcut(
        { code: "KeyB", key: "b", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
        { isMac: false, isInsideTerminal: true }
      )
    ).toBeNull();

    expect(
      matchAppShortcut(
        { code: "KeyB", key: "b", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        { isMac: true, isInsideTerminal: true }
      )
    ).toBe("toggle_sidebar");

    expect(
      matchAppShortcut(
        { code: "Backquote", key: "`", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
        { isMac: true, isInsideTerminal: true }
      )
    ).toBe("toggle_terminal");
  });

  it("formats platform hints cleanly", () => {
    expect(formatShortcutHint("toggle_sidebar", true)).toBe("⌘B");
    expect(formatShortcutHint("toggle_workbench", true)).toBe("⌥⌘B");
    expect(formatShortcutHint("toggle_workbench", false)).toBe("Alt+Ctrl+B");
    expect(formatShortcutHint("maximize_workbench", true)).toBe("⌥⌘M");
    expect(formatShortcutHint("maximize_workbench", false)).toBe("Alt+Ctrl+M");
    expect(formatShortcutHint("command_palette", true)).toBe("⌘K");
    expect(formatShortcutHint("command_palette", false)).toBe("Ctrl+K");
    expect(formatShortcutHint("focus_search", true)).toBe("⇧⌘F");
    expect(formatShortcutHint("focus_search", false)).toBe("Shift+Ctrl+F");
  });

  it("separates Cmd/Ctrl+K command palette from Shift+Cmd/Ctrl+F sidebar focus without conflict", () => {
    expect(
      matchAppShortcut(
        { code: "KeyK", key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        { isMac: true }
      )
    ).toBe("command_palette");

    expect(
      matchAppShortcut(
        { code: "KeyK", key: "k", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false },
        { isMac: false }
      )
    ).toBe("command_palette");

    expect(
      matchAppShortcut(
        { code: "KeyF", key: "F", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        { isMac: true }
      )
    ).toBe("focus_search");

    expect(
      matchAppShortcut(
        { code: "KeyF", key: "F", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
        { isMac: false }
      )
    ).toBe("focus_search");
  });

  it("matches maximize_workbench with Option/Alt+M and Shift+Cmd/Ctrl+M", () => {
    expect(
      matchAppShortcut(
        { code: "KeyM", key: "µ", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false },
        { isMac: true }
      )
    ).toBe("maximize_workbench");

    expect(
      matchAppShortcut(
        { code: "KeyM", key: "M", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true },
        { isMac: true }
      )
    ).toBe("maximize_workbench");

    expect(
      matchAppShortcut(
        { code: "KeyM", key: "M", metaKey: false, ctrlKey: true, altKey: false, shiftKey: true },
        { isMac: false }
      )
    ).toBe("maximize_workbench");
  });

  it("toggles fullscreen with the dedicated shortcut without capturing ordinary Enter or terminal input", () => {
    const mac = { code: "Enter", key: "Enter", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false };
    const other = { ...mac, metaKey: false, ctrlKey: true };
    expect(matchAppShortcut(mac, { isMac: true })).toBe("toggle_fullscreen");
    expect(matchAppShortcut(other, { isMac: false })).toBe("toggle_fullscreen");
    expect(matchAppShortcut({ ...mac, altKey: false }, { isMac: true })).toBeNull();
    expect(matchAppShortcut(other, { isMac: false, isInsideTerminal: true })).toBeNull();
    expect(formatShortcutHint("toggle_fullscreen", true)).toBe("⌥⌘↵");
    expect(formatShortcutHint("toggle_fullscreen", false)).toBe("Ctrl+Alt+Enter");
  });
});
