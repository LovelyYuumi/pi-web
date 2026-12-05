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
  // No shell is involved on any platform, but refuse characters that would split
  // or reinterpret the argument (quotes, whitespace, cmd metacharacters).
  if (/["\s<>|^]/.test(url)) return Promise.resolve(false);

  return new Promise((resolveOpen) => {
    let cmd: string;
    let args: string[];
    if (process.platform === "darwin") {
      cmd = "open";
      args = [url];
    } else if (process.platform === "win32") {
      // rundll32 hands the URL to the shell protocol handler without cmd.exe
      // parsing; quoting through cmd breaks because argv escaping emits \".
      cmd = "rundll32.exe";
      args = ["url.dll,FileProtocolHandler", url];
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
