import { execFile } from "node:child_process";

type MacAppearance = { supported: boolean; scheme: "light" | "dark" | null };

let cached: { expires: number; result: Promise<MacAppearance> } | undefined;

export function readMacAppearance(): Promise<MacAppearance> {
  if (process.platform !== "darwin") return Promise.resolve({ supported: false, scheme: null });
  if (cached && cached.expires > Date.now()) return cached.result;

  const result = new Promise<MacAppearance>((resolve) => {
    execFile("/usr/bin/defaults", ["read", "-g", "AppleInterfaceStyle"], {
      timeout: 1500, maxBuffer: 4096, env: { ...process.env, LC_ALL: "C" }
    }, (error, stdout, stderr) => {
      const value = stdout.trim();
      // macOS leaves the global preference unset when the active appearance is light.
      const unset = error?.code === 1 && stderr.includes("AppleInterfaceStyle) does not exist");
      const scheme = !error && value === "Dark" ? "dark"
        : unset || (!error && value === "Light") ? "light" : null;
      resolve({ supported: true, scheme });
    });
  });
  cached = { expires: Date.now() + 2000, result };
  return result;
}
