export type AppShortcutAction =
  | "command_palette"
  | "toggle_sidebar"
  | "toggle_fullscreen"
  | "toggle_workbench"
  | "maximize_workbench"
  | "toggle_terminal"
  | "focus_search"
  | "new_session"
  | "open_settings"
  | "toggle_theme"
  | "show_shortcuts";

export interface ShortcutItem {
  action: AppShortcutAction;
  guideId?: string;
  group: "布局导航" | "会话与编辑" | "终端与界面";
  label: string;
  macKeys: string[];
  otherKeys: string[];
}

export const SHORTCUT_ITEMS: ShortcutItem[] = [
  {
    action: "command_palette",
    group: "布局导航",
    label: "打开全局命令面板（会话/项目/文件/命令/操作）",
    macKeys: ["⌘", "K"],
    otherKeys: ["Ctrl", "K"]
  },
  {
    action: "focus_search",
    group: "布局导航",
    label: "聚焦过滤项目与会话",
    macKeys: ["⇧", "⌘", "F"],
    otherKeys: ["Shift", "Ctrl", "F"]
  },
  {
    action: "toggle_sidebar",
    group: "布局导航",
    label: "显示 / 隐藏左侧边栏",
    macKeys: ["⌘", "B"],
    otherKeys: ["Ctrl", "B"]
  },
  {
    action: "toggle_fullscreen",
    group: "布局导航",
    label: "进入 / 退出网页全屏",
    macKeys: ["⌥", "⌘", "↵"],
    otherKeys: ["Ctrl", "Alt", "Enter"]
  },
  {
    action: "toggle_workbench",
    group: "布局导航",
    label: "显示 / 隐藏右侧工作台",
    macKeys: ["⌥", "⌘", "B"],
    otherKeys: ["Alt", "Ctrl", "B"]
  },
  {
    action: "toggle_workbench",
    guideId: "toggle_workbench_compat",
    group: "布局导航",
    label: "显示 / 隐藏右侧工作台（兼容键）",
    macKeys: ["⌘", "\\"],
    otherKeys: ["Ctrl", "\\"]
  },
  {
    action: "maximize_workbench",
    group: "布局导航",
    label: "最大化 / 还原右侧工作台",
    macKeys: ["⌥", "⌘", "M"],
    otherKeys: ["Alt", "Ctrl", "M"]
  },
  {
    action: "toggle_terminal",
    group: "终端与界面",
    label: "打开 / 切换工作台终端",
    macKeys: ["⌘", "J"],
    otherKeys: ["Ctrl", "J"]
  },
  {
    action: "new_session",
    group: "会话与编辑",
    label: "在当前项目新建会话",
    macKeys: ["⌥", "⌘", "N"],
    otherKeys: ["Alt", "Ctrl", "N"]
  },
  {
    action: "open_settings",
    group: "终端与界面",
    label: "打开设置中心",
    macKeys: ["⌘", ","],
    otherKeys: ["Ctrl", ","]
  },
  {
    action: "toggle_theme",
    group: "终端与界面",
    label: "切换浅色 / 深色主题",
    macKeys: ["⌥", "⌘", "T"],
    otherKeys: ["Alt", "Ctrl", "T"]
  },
  {
    action: "show_shortcuts",
    group: "终端与界面",
    label: "显示快捷键速查",
    macKeys: ["⌘", "/"],
    otherKeys: ["Ctrl", "/"]
  },
  {
    action: "toggle_terminal",
    guideId: "toggle_terminal_quick",
    group: "终端与界面",
    label: "终端快速切出/切回（通用）",
    macKeys: ["Ctrl", "`"],
    otherKeys: ["Ctrl", "`"]
  }
];

export function isMacPlatform(nav?: Pick<Navigator, "platform" | "userAgent">): boolean {
  const source = nav ?? (typeof navigator !== "undefined" ? navigator : undefined);
  if (!source) return true;
  return /mac|iphone|ipad|ipod/i.test(`${source.platform || ""} ${source.userAgent || ""}`);
}

export function formatShortcutHint(action: AppShortcutAction, isMac = isMacPlatform()): string {
  const found = SHORTCUT_ITEMS.find((item) => item.action === action);
  if (!found) return "";
  return (isMac ? found.macKeys : found.otherKeys).join(isMac ? "" : "+");
}

export interface ShortcutKeyLike {
  code?: string;
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Matches app-level keyboard shortcuts using physical `event.code` (important on macOS where
 * Option+Cmd+B emits "∫") while protecting interactive PTY shells from hijacking Unix control keys.
 */
export function matchAppShortcut(
  e: ShortcutKeyLike,
  opts: { isInsideTerminal?: boolean; isMac?: boolean } = {}
): AppShortcutAction | null {
  const isMac = opts.isMac ?? isMacPlatform();
  const isTerminal = Boolean(opts.isInsideTerminal);

  // Universal Ctrl+` terminal toggle (works even inside xterm)
  if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === "Backquote") {
    return "toggle_terminal";
  }

  const primaryMod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!primaryMod) return null;

  // Inside xterm on Linux/Windows, never swallow bare Ctrl+letter (Ctrl+B, Ctrl+K, etc.)
  if (isTerminal && !isMac && !e.altKey) {
    return null;
  }

  const code = e.code || "";
  const lower = e.key.toLowerCase();

  if (!e.altKey && !e.shiftKey) {
    if (code === "KeyB" || lower === "b") return "toggle_sidebar";
    if (code === "Backslash" || e.key === "\\") return "toggle_workbench";
    if (code === "KeyJ" || lower === "j") return "toggle_terminal";
    if (code === "KeyK" || lower === "k") return "command_palette";
    if (code === "Comma" || e.key === ",") return "open_settings";
    if (code === "Slash" || e.key === "/") return "show_shortcuts";
  }

  if (e.altKey && !e.shiftKey) {
    if (e.key === "Enter" && !isTerminal) return "toggle_fullscreen";
    if (code === "KeyB" || lower === "b") return "toggle_workbench";
    if (code === "KeyM" || lower === "m") return "maximize_workbench";
    if (code === "KeyN" || lower === "n") return "new_session";
    if (code === "KeyT" || lower === "t") return "toggle_theme";
  }

  if (!e.altKey && e.shiftKey) {
    if (code === "KeyF" || lower === "f") return "focus_search";
    if (code === "KeyM" || lower === "m") return "maximize_workbench";
  }

  return null;
}
