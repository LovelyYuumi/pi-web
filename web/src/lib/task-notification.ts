import type { WsServerMessage } from "@shared/types";
import { isDesktopApp, sendDesktopNotification } from "./desktop-bridge";
import { uiText } from "./i18n";

const STORAGE_KEY = "pi-web-notify-completion";
const WAITING_KEY = "pi-web-notify-waiting";
const RECENT_KEY = "pi-web-notified-tasks";

export function canShowTaskNotifications(): boolean {
  if (isDesktopApp()) return true;
  return typeof window !== "undefined" && "Notification" in window && window.isSecureContext;
}

export function taskNotificationsEnabled(kind: "completion" | "waiting" = "completion"): boolean {
  try {
    if (isDesktopApp()) {
      return localStorage.getItem(kind === "waiting" ? WAITING_KEY : STORAGE_KEY) === "1";
    }
    return canShowTaskNotifications() && Notification.permission === "granted" && localStorage.getItem(kind === "waiting" ? WAITING_KEY : STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export async function setTaskNotifications(enabled: boolean, kind: "completion" | "waiting" = "completion"): Promise<boolean> {
  if (isDesktopApp()) {
    localStorage.setItem(kind === "waiting" ? WAITING_KEY : STORAGE_KEY, enabled ? "1" : "0");
    return enabled;
  }
  if (enabled && (!canShowTaskNotifications() || await Notification.requestPermission() !== "granted")) return false;
  localStorage.setItem(kind === "waiting" ? WAITING_KEY : STORAGE_KEY, enabled ? "1" : "0");
  return enabled;
}

// A disconnected socket can no longer confirm that a question is still open.
export function waitingReminders() {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  function cancel(key: string) {
    clearTimeout(timers.get(key));
    timers.delete(key);
  }
  return {
    cancel,
    clear() { for (const key of timers.keys()) cancel(key); },
    schedule(key: string, openChat: () => void) {
      if (timers.has(key) || !taskNotificationsEnabled("waiting")) return;
      const timer = setTimeout(() => {
        if (!taskNotificationsEnabled("waiting") || document.visibilityState !== "hidden") return;
        if (isDesktopApp()) {
          void sendDesktopNotification(uiText("Pi Studio 有任务等你回复"));
          return;
        }
        try {
          const notice = new Notification(uiText("Pi Studio 有任务等你回复"), {
            tag: "pi-studio:waiting:" + key, silent: true
          });
          notice.onclick = () => {
            window.focus();
            notice.close();
            if (timers.get(key) === timer) openChat();
          };
        } catch { /* System notification settings can change while waiting. */ }
      }, 5 * 60_000);
      timers.set(key,timer);
    }
  };
}

export function notifyTask(event: Extract<WsServerMessage, { type: "task_finished" }>, openChat: () => void): void {
  if (!taskNotificationsEnabled() || document.visibilityState !== "hidden") return;
  const tag = `pi-studio:${event.sessionKey}:${event.finishedAt}`;
  const display = () => {
    try {
      const recent: string[] = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
      if (recent.includes(tag)) return;
      const title = event.outcome === "completed" ? "Pi Studio 任务已完成" : event.outcome === "interrupted" ? "Pi Studio 任务已中断" : "Pi Studio 任务出错";
      localStorage.setItem(RECENT_KEY, JSON.stringify([...recent.slice(-31), tag]));
      if (isDesktopApp()) {
        void sendDesktopNotification(uiText(title), event.projectName);
        return;
      }
      const notice = new Notification(uiText(title), { tag, body: event.projectName });
      notice.onclick = () => { window.focus(); notice.close(); openChat(); };
    } catch {
      // Some tab and device types do not expose desktop notifications.
    }
  };
  if (navigator.locks) void navigator.locks.request(RECENT_KEY, display).catch(() => {});
  else display();
}
