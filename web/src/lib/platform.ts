import { useEffect, useState } from "preact/hooks";
import type { AvailableEditorInfo, ExternalEditorId, FileManagerKind, PlatformCapabilities } from "@shared/types";
import { fetchPlatformCapabilities } from "./api";
import { uiText } from "./i18n";

let cached: PlatformCapabilities | null = null;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

/** Best guess from the browser until the daemon reports the real host platform. */
export function guessFileManagerKind(nav?: Pick<Navigator, "platform" | "userAgent">): FileManagerKind {
  const source = nav ?? (typeof navigator !== "undefined" ? navigator : undefined);
  const text = `${source?.platform || ""} ${source?.userAgent || ""}`;
  if (/mac|iphone|ipad|ipod/i.test(text)) return "finder";
  if (/win/i.test(text)) return "explorer";
  return "file-manager";
}

export function loadPlatformCapabilities(force = false): Promise<void> {
  if (cached && !force) return Promise.resolve();
  if (inflight) return inflight;
  inflight = fetchPlatformCapabilities()
    .then((value) => {
      cached = value;
      for (const notify of listeners) notify();
    })
    .catch(() => {
      // Not authenticated yet or the daemon is restarting; a later component mount retries.
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function usePlatformCapabilities(): PlatformCapabilities | null {
  const [value, setValue] = useState<PlatformCapabilities | null>(cached);
  useEffect(() => {
    const notify = () => setValue(cached);
    listeners.add(notify);
    void loadPlatformCapabilities();
    return () => {
      listeners.delete(notify);
    };
  }, []);
  return value;
}

export function useFileManagerKind(): FileManagerKind {
  const platform = usePlatformCapabilities();
  return platform?.fileManager.kind ?? guessFileManagerKind();
}

export function revealMenuLabel(kind: FileManagerKind): string {
  if (kind === "finder") return uiText("在访达中打开");
  if (kind === "explorer") return uiText("在资源管理器中显示");
  return uiText("在文件管理器中打开");
}

export function revealAriaLabel(kind: FileManagerKind, name: string): string {
  if (kind === "finder") return uiText("在访达中打开 {0}", name);
  if (kind === "explorer") return uiText("在资源管理器中显示 {0}", name);
  return uiText("在文件管理器中打开 {0}", name);
}

export function chooseFolderLabel(kind: FileManagerKind): string {
  return kind === "finder" ? uiText("在访达中选择…") : uiText("选择本地目录…");
}

const PREFERRED_EDITOR_STORAGE_KEY = "pi-web-preferred-editor";

export function useAvailableEditors(): AvailableEditorInfo[] {
  const platform = usePlatformCapabilities();
  return platform?.availableEditors ?? [];
}

export function readPreferredEditorId(): ExternalEditorId | undefined {
  try {
    const raw = localStorage.getItem(PREFERRED_EDITOR_STORAGE_KEY);
    if (raw === "antigravity" || raw === "cursor" || raw === "vscode" || raw === "zed" || raw === "idea") {
      return raw;
    }
  } catch {
    // Storage optional.
  }
  return undefined;
}

export function writePreferredEditorId(id: ExternalEditorId): void {
  try {
    localStorage.setItem(PREFERRED_EDITOR_STORAGE_KEY, id);
  } catch {
    // Storage optional.
  }
}
