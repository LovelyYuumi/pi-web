import type { WsServerMessage } from "@shared/types";
import { uiText } from "./i18n";

const STORAGE_KEY = "pi-web-notify-completion";
const RECENT_KEY = "pi-web-notified-tasks";

export function canShowTaskNotifications(): boolean {
  return typeof window !== "undefined" && "Notification" in window && window.isSecureContext;
}

export function taskNotificationsEnabled(): boolean {
  try {
    return canShowTaskNotifications() && Notification.permission === "granted" && localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export async function setTaskNotifications(enabled: boolean): Promise<boolean> {
  if (enabled && (!canShowTaskNotifications() || await Notification.requestPermission() !== "granted")) return false;
  localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0");
  return enabled;
}

export function notifyTask(event: Extract<WsServerMessage, { type: "task_finished" }>, openChat: () => void): void {
  if (!taskNotificationsEnabled() || document.visibilityState !== "hidden") return;
  const tag = `pi-studio:${event.sessionKey}:${event.finishedAt}`;
  const display = () => {
    try {
      const recent: string[] = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
      if (recent.includes(tag)) return;
      const title = event.outcome === "completed" ? "Pi Studio 任务已完成" : event.outcome === "interrupted" ? "Pi Studio 任务已中断" : "Pi Studio 任务出错";
      const notice = new Notification(uiText(title), { tag, body: event.projectName });
      localStorage.setItem(RECENT_KEY, JSON.stringify([...recent.slice(-31), tag]));
      notice.onclick = () => { window.focus(); notice.close(); openChat(); };
    } catch {
      // Some tab and device types do not expose desktop notifications.
    }
  };
  if (navigator.locks) void navigator.locks.request(RECENT_KEY, display).catch(() => {});
  else display();
}
