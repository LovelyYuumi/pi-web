import { spawn } from "node:child_process";

/** Open a URL in the user's default browser. Resolves false when launching fails. */
export function openBrowserUrl(url: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return Promise.resolve(false);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return Promise.resolve(false);
  // cmd.exe would interpret shell metacharacters; quoting neutralizes them, but a
  // embedded double quote cannot be escaped reliably, so refuse such URLs.
  if (process.platform === "win32" && url.includes('"')) return Promise.resolve(false);

  return new Promise((resolveOpen) => {
    let cmd: string;
    let args: string[];
    if (process.platform === "darwin") {
      cmd = "open";
      args = [url];
    } else if (process.platform === "win32") {
      cmd = "cmd";
      args = ["/d", "/s", "/c", `start "" "${url}"`];
    } else {
      cmd = "xdg-open";
      args = [url];
    }

    const child = spawn(cmd, args, {
      stdio: "ignore",
      detached: true,
      shell: false
    });
    let settled = false;
    child.once("error", () => {
      if (!settled) {
        settled = true;
        resolveOpen(false);
      }
    });
    child.once("exit", (code) => {
      if (!settled) {
        settled = true;
        resolveOpen(code === 0);
      }
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        child.unref();
        resolveOpen(true);
      }
    }, 800).unref();
  });
}