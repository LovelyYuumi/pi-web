import { afterEach, expect, it, vi } from "vitest";
import { waitingReminders, setTaskNotifications } from "../../web/src/lib/task-notification.js";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("only notifies opted-in background chats still waiting on a live connection", async () => {
  vi.useFakeTimers();
  const prefs = new Map();
  const notify = vi.fn();
  const open = vi.fn();
  vi.stubGlobal("window",{isSecureContext:true,Notification:true,focus:vi.fn()});
  vi.stubGlobal("localStorage",{getItem:(k:string)=>prefs.get(k),setItem:(k:string,v:string)=>prefs.set(k,v)});
  vi.stubGlobal("document",{visibilityState:"hidden"});
  vi.stubGlobal("Notification",class {
    static permission = "granted";
    static requestPermission() { return "granted"; }
    constructor() { notify(this); }
    close() {}
  });
  const reminders = waitingReminders();
  reminders.schedule("disabled",open);
  await setTaskNotifications(true,"waiting");
  reminders.schedule("a",open);
  reminders.schedule("cancelled",open);
  vi.advanceTimersByTime(299999);
  expect(notify).not.toHaveBeenCalled();
  reminders.cancel("cancelled");
  reminders.schedule("a",open);
  vi.advanceTimersByTime(1);
  expect(notify).toHaveBeenCalledTimes(1);
  notify.mock.calls[0][0].onclick();
  expect(open).toHaveBeenCalledOnce();
  reminders.schedule("disconnect",open);
  reminders.clear();
  vi.advanceTimersByTime(300000);
  expect(notify).toHaveBeenCalledOnce();
});
