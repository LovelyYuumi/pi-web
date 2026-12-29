/**
 * Zero-dependency bridge between the Pi Studio Web UI and the optional Tauri 2 Desktop Shell.
 * In regular browser sessions every helper cleanly degrades to a no-op / browser default.
 */

export type DesktopPlatform = "macos" | "windows";

export interface DesktopUpdateCheckResult {
  available: boolean;
  currentVersion: string;
  latestVersion?: string;
  releaseNotes?: string;
  releaseUrl?: string;
}

export interface DesktopUpdateProgress {
  phase: "downloading" | "installing" | "restarting";
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
}

interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface PiStudioDesktopMeta {
  platform: DesktopPlatform;
  version?: string;
}

declare global {
  interface Window {
    __PI_STUDIO_DESKTOP__?: PiStudioDesktopMeta;
    __TAURI_INTERNALS__?: TauriInternals;
    __PI_STUDIO_DESKTOP_NAVIGATE__?: (projectId: string) => void;
    __PI_STUDIO_DESKTOP_UPDATE_PROGRESS__?: (progress: DesktopUpdateProgress) => void;
    __PI_STUDIO_DESKTOP_SET_HIDDEN__?: (hidden: boolean) => void;
  }
}

const navigateListeners = new Set<(projectId: string) => void>();
const updateProgressListeners = new Set<(progress: DesktopUpdateProgress) => void>();
const visibilityListeners = new Set<(hidden: boolean) => void>();
let pendingNavigateProjectId: string | null = null;
let desktopWindowHidden = false;
let bridgeInitialized = false;
let lastAppliedDesktopPalette: string | null = null;

export function isDesktopWindowHidden(): boolean {
  return desktopWindowHidden;
}

export function isUiBackgrounded(): boolean {
  return (typeof document !== "undefined" && document.hidden) || desktopWindowHidden;
}

export function subscribeUiVisibility(listener: (hidden: boolean) => void): () => void {
  visibilityListeners.add(listener);
  return () => {
    visibilityListeners.delete(listener);
  };
}

function tauriInvoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const internals = typeof window !== "undefined" ? window.__TAURI_INTERNALS__ : undefined;
  if (!internals || typeof internals.invoke !== "function") {
    return Promise.reject(new Error("Desktop bridge unavailable"));
  }
  return internals.invoke<T>(cmd, args);
}

export function getDesktopPlatform(): DesktopPlatform | null {
  if (typeof window === "undefined") return null;
  const meta = window.__PI_STUDIO_DESKTOP__;
  if (meta?.platform === "macos" || meta?.platform === "windows") return meta.platform;
  if (window.__TAURI_INTERNALS__) {
    return /mac/i.test(navigator.platform || navigator.userAgent) ? "macos" : "windows";
  }
  return null;
}

export function isDesktopApp(): boolean {
  return getDesktopPlatform() !== null;
}

export function getDesktopAppVersion(): string | undefined {
  return typeof window !== "undefined" ? window.__PI_STUDIO_DESKTOP__?.version : undefined;
}

export async function openExternalUrl(url: string): Promise<boolean> {
  if (!isDesktopApp()) return false;
  try {
    await tauriInvoke("desktop_open_external", { url });
    return true;
  } catch {
    return false;
  }
}

export async function openCurrentInBrowser(pathAndHash?: string): Promise<boolean> {
  if (!isDesktopApp()) return false;
  try {
    await tauriInvoke("desktop_open_in_browser", { pathAndHash: pathAndHash ?? "" });
    return true;
  } catch {
    return false;
  }
}

export async function sendDesktopNotification(title: string, body?: string): Promise<boolean> {
  if (!isDesktopApp()) return false;
  try {
    await tauriInvoke("desktop_notify", { title, body: body ?? "" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Syncs the live Desktop App icon (macOS Dock / Windows taskbar & tray) to the active theme palette.
 * Memoized by palette id and cleanly degrades to a no-op outside the Tauri shell.
 */
export function syncDesktopThemeIcon(palette: string): void {
  if (!isDesktopApp()) return;
  if (lastAppliedDesktopPalette === palette) return;
  lastAppliedDesktopPalette = palette;
  void tauriInvoke("desktop_set_theme_icon", { palette }).catch(() => {
    // Allow retry if IPC failed transiently during early boot.
    if (lastAppliedDesktopPalette === palette) {
      lastAppliedDesktopPalette = null;
    }
  });
}

export async function checkDesktopUpdate(): Promise<DesktopUpdateCheckResult | null> {
  if (!isDesktopApp()) return null;
  return tauriInvoke<DesktopUpdateCheckResult>("desktop_check_update");
}

export async function installDesktopUpdate(
  onProgress?: (progress: DesktopUpdateProgress) => void
): Promise<void> {
  if (!isDesktopApp()) throw new Error("Not running inside Desktop App");
  if (onProgress) updateProgressListeners.add(onProgress);
  try {
    await tauriInvoke("desktop_install_update");
  } finally {
    if (onProgress) updateProgressListeners.delete(onProgress);
  }
}

export function listenDesktopNavigate(listener: (projectId: string) => void): () => void {
  navigateListeners.add(listener);
  if (pendingNavigateProjectId) {
    const queued = pendingNavigateProjectId;
    pendingNavigateProjectId = null;
    queueMicrotask(() => listener(queued));
  }
  return () => {
    navigateListeners.delete(listener);
  };
}

/**
 * Initialize DOM markers, macOS titlebar drag fallback, single-window external link interception,
 * and Rust -> Web event callbacks when running inside the Tauri 2 desktop shell.
 */
export function initDesktopBridge(): void {
  if (bridgeInitialized || typeof window === "undefined") return;
  const platform = getDesktopPlatform();
  if (!platform) return;
  bridgeInitialized = true;

  document.documentElement.dataset.desktop = platform;

  window.__PI_STUDIO_DESKTOP_NAVIGATE__ = (projectId: string) => {
    const clean = typeof projectId === "string" ? projectId.trim() : "";
    if (!clean) return;
    if (navigateListeners.size === 0) {
      pendingNavigateProjectId = clean;
      return;
    }
    for (const listener of navigateListeners) listener(clean);
  };

  window.__PI_STUDIO_DESKTOP_UPDATE_PROGRESS__ = (progress: DesktopUpdateProgress) => {
    for (const listener of updateProgressListeners) listener(progress);
  };

  window.__PI_STUDIO_DESKTOP_SET_HIDDEN__ = (hidden: boolean) => {
    const next = Boolean(hidden);
    if (desktopWindowHidden === next) return;
    desktopWindowHidden = next;
    if (next) {
      document.documentElement.dataset.desktopHidden = "1";
    } else {
      delete document.documentElement.dataset.desktopHidden;
    }
    const paused = isUiBackgrounded();
    for (const listener of visibilityListeners) listener(paused);
  };

  // Preserve strict single-window behavior: open `_blank` links and `/guide.html`
  // in the user's system browser rather than spawning stray WebView popups.
  document.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const isBlank = anchor.target === "_blank";
      const rawHref = anchor.getAttribute("href") || "";
      if (!isBlank && !rawHref.startsWith("http://") && !rawHref.startsWith("https://")) return;
      let resolved: URL;
      try {
        resolved = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      const isGuide = resolved.origin === window.location.origin && resolved.pathname === "/guide.html";
      const isExternal = resolved.origin !== window.location.origin && (resolved.protocol === "http:" || resolved.protocol === "https:");
      if (!isExternal && !isGuide) return;
      event.preventDefault();
      void openExternalUrl(resolved.href);
    },
    true
  );

  // macOS overlay titlebar: defer native drag until pointer moves >= 4px so
  // double-click zoom/maximize is never swallowed by performWindowDrag.
  if (platform === "macos") {
    const DRAG_ZONE_SELECTOR = ".brand-row, .header-bar, .wb-tab-bar, .cfg-nav-top, .cfg-header";
    const INTERACTIVE_RE =
      "button, a, input, select, textarea, [role='button'], [role='tab'], [contenteditable='true'], [contenteditable='plaintext-only'], .header-right, .cfg-scope-bar";
    const DRAG_THRESHOLD_PX = 4;

    const isTitlebarDragTarget = (target: EventTarget | null): boolean => {
      const el = target as HTMLElement | null;
      if (!el || typeof el.closest !== "function") return false;
      if (!el.closest(DRAG_ZONE_SELECTOR)) return false;
      return !el.closest(INTERACTIVE_RE);
    };

    let cleanupDragWatch: (() => void) | null = null;
    let pendingDblClickStart: { x: number; y: number } | null = null;
    let lastToggleMaximizeAt = 0;

    const triggerToggleMaximize = () => {
      const now = Date.now();
      if (now - lastToggleMaximizeAt < 250) return;
      lastToggleMaximizeAt = now;
      void tauriInvoke("desktop_toggle_maximize").catch((err) => {
        console.warn("[Pi Studio Desktop] desktop_toggle_maximize failed:", err);
      });
    };

    document.addEventListener("mousedown", (event) => {
      cleanupDragWatch?.();
      cleanupDragWatch = null;
      pendingDblClickStart = null;
      if (event.button !== 0) return;
      if (!isTitlebarDragTarget(event.target)) return;

      // Second press of a double-click: let mouseup/dblclick trigger maximize without dragging.
      if (event.detail === 2) {
        pendingDblClickStart = { x: event.screenX, y: event.screenY };
        event.preventDefault();
        return;
      }
      if (event.detail > 2) return;

      const startX = event.screenX;
      const startY = event.screenY;

      const onMove = (moveEvent: MouseEvent) => {
        if ((moveEvent.buttons & 1) === 0) {
          stopWatching();
          return;
        }
        const dx = moveEvent.screenX - startX;
        const dy = moveEvent.screenY - startY;
        if (dx * dx + dy * dy >= DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) {
          stopWatching();
          void tauriInvoke("desktop_start_dragging").catch((err) => {
            console.warn("[Pi Studio Desktop] desktop_start_dragging failed:", err);
          });
        }
      };

      const stopWatching = () => {
        window.removeEventListener("mousemove", onMove, true);
        window.removeEventListener("mouseup", stopWatching, true);
        window.removeEventListener("blur", stopWatching);
        cleanupDragWatch = null;
      };

      cleanupDragWatch = stopWatching;
      window.addEventListener("mousemove", onMove, true);
      window.addEventListener("mouseup", stopWatching, true);
      window.addEventListener("blur", stopWatching);
    });

    // Match native macOS zoom behavior on double-click mouseup (and keep dblclick fallback).
    document.addEventListener("mouseup", (event) => {
      if (event.button !== 0 || event.detail !== 2 || !pendingDblClickStart) return;
      const start = pendingDblClickStart;
      pendingDblClickStart = null;
      const dx = event.screenX - start.x;
      const dy = event.screenY - start.y;
      if (dx * dx + dy * dy >= DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) return;
      if (!isTitlebarDragTarget(event.target)) return;
      event.preventDefault();
      triggerToggleMaximize();
    });

    document.addEventListener("dblclick", (event) => {
      if (event.button !== 0) return;
      if (!isTitlebarDragTarget(event.target)) return;
      cleanupDragWatch?.();
      cleanupDragWatch = null;
      pendingDblClickStart = null;
      event.preventDefault();
      triggerToggleMaximize();
    });
  }
}
