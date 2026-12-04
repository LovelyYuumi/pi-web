import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const INSTALL_SH = path.join(REPO_ROOT, "install.sh");

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

interface CurlLogEntry {
  url: string;
  headers: string[];
  args: string[];
}

function setupMockInstallEnv(mode: "api_200" | "api_403_redirect_fallback"): {
  tmp: string;
  env: NodeJS.ProcessEnv;
  readCurlLog: () => CurlLogEntry[];
} {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-install-sh-"));
  tempDirs.push(tmp);

  // 1. Build a real minimal pi-web .tgz archive containing bin.piw + dist/cli.js
  const pkgSrc = path.join(tmp, "pkg-src", "package");
  fs.mkdirSync(path.join(pkgSrc, "dist"), { recursive: true });
  fs.writeFileSync(
    path.join(pkgSrc, "package.json"),
    JSON.stringify({ name: "pi-web", version: "0.7.0", bin: { piw: "./dist/cli.js" } }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(pkgSrc, "dist", "cli.js"),
    [
      "#!/usr/bin/env node",
      "const arg = process.argv[2];",
      "if (arg === '--version') { console.log('0.7.0'); process.exit(0); }",
      "if (arg === 'setup') { process.exit(0); }",
      "process.exit(0);"
    ].join("\n"),
    { encoding: "utf8", mode: 0o755 }
  );
  const fixtureTgz = path.join(tmp, "fixture.tgz");
  execFileSync("tar", ["-czf", fixtureTgz, "-C", path.join(tmp, "pkg-src"), "package"]);

  // 2. Prepare mock global npm directories & curl log
  const mockBin = path.join(tmp, "mock-bin");
  const npmRoot = path.join(tmp, "npm-root");
  const npmPrefix = path.join(tmp, "npm-prefix");
  const stateDir = path.join(tmp, "state");
  const curlLogPath = path.join(tmp, "curl.log.jsonl");
  fs.mkdirSync(mockBin, { recursive: true });
  fs.mkdirSync(npmRoot, { recursive: true });
  fs.mkdirSync(path.join(npmPrefix, "bin"), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  // Mock `curl`
  fs.writeFileSync(
    path.join(mockBin, "curl"),
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const headers = [];
let outFile = null;
let writeOut = null;
let url = "";
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "-H") {
    headers.push(args[++i] || "");
  } else if (a === "-o") {
    outFile = args[++i] || null;
  } else if (a === "-w") {
    writeOut = args[++i] || null;
  } else if (!a.startsWith("-") && /^https?:\\/\\//.test(a)) {
    url = a;
  }
}
fs.appendFileSync(${JSON.stringify(curlLogPath)}, JSON.stringify({ url, headers, args }) + "\\n");

if (url.startsWith("https://api.github.com/")) {
  if (${JSON.stringify(mode)} === "api_403_redirect_fallback") {
    process.stderr.write("curl: (22) The requested URL returned error: 403\\n");
    process.exit(22);
  }
  const payload = JSON.stringify({
    tag_name: "v0.7.0",
    assets: [
      {
        name: "pi-web-0.7.0.tgz",
        browser_download_url: "https://github.com/LovelyYuumi/pi-web/releases/download/v0.7.0/pi-web-0.7.0.tgz"
      }
    ]
  });
  if (outFile) fs.writeFileSync(outFile, payload, "utf8");
  else process.stdout.write(payload);
  process.exit(0);
}

if (url.endsWith("/releases/latest")) {
  if (writeOut === "%{url_effective}") {
    process.stdout.write("https://github.com/LovelyYuumi/pi-web/releases/tag/v0.7.0");
  }
  process.exit(0);
}

if (url.endsWith("/pi-web-0.7.0.tgz")) {
  const data = fs.readFileSync(${JSON.stringify(fixtureTgz)});
  if (outFile) fs.writeFileSync(outFile, data);
  else process.stdout.write(data);
  process.exit(0);
}

process.exit(22);
`,
    { encoding: "utf8", mode: 0o755 }
  );

  // Mock `npm`
  fs.writeFileSync(
    path.join(mockBin, "npm"),
    `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (args[0] === "root" && args[1] === "-g") {
  console.log(${JSON.stringify(npmRoot)});
  process.exit(0);
}
if (args[0] === "prefix" && args[1] === "-g") {
  console.log(${JSON.stringify(npmPrefix)});
  process.exit(0);
}
if (args[0] === "install" && args.includes("-g")) {
  const tgz = args.find((a) => a.endsWith(".tgz"));
  const dest = path.join(${JSON.stringify(npmRoot)}, "pi-web");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  execFileSync("tar", ["-xzf", tgz, "--strip-components=1", "-C", dest]);
  fs.symlinkSync(path.join(dest, "dist", "cli.js"), path.join(${JSON.stringify(npmPrefix)}, "bin", "piw"));
  process.exit(0);
}
process.exit(0);
`,
    { encoding: "utf8", mode: 0o755 }
  );

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${mockBin}:${path.join(npmPrefix, "bin")}:${process.env.PATH ?? ""}`,
    PI_WEB_STATE_DIR: stateDir,
    TMPDIR: `${tmp}/` // also verify trailing-slash TMPDIR handling
  };
  delete env.GITHUB_TOKEN;
  delete env.GH_TOKEN;
  delete env.PI_WEB_VERSION;
  delete env.PI_WEB_REF;
  delete env.PI_WEB_FORCE_SOURCE;

  const readCurlLog = (): CurlLogEntry[] => {
    if (!fs.existsSync(curlLogPath)) return [];
    return fs
      .readFileSync(curlLogPath, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as CurlLogEntry);
  };

  return { tmp, env, readCurlLog };
}

describe.skipIf(process.platform === "win32")("install.sh Unix shell compatibility", () => {
  it("passes `bash -n` syntax validation", () => {
    execFileSync("/bin/bash", ["-n", INSTALL_SH], { encoding: "utf8" });
  });

  it("installs cleanly under /bin/bash (including macOS Bash 3.2 set -euo pipefail) without GITHUB_TOKEN", () => {
    const { env, readCurlLog } = setupMockInstallEnv("api_200");
    const stdout = execFileSync("/bin/bash", [INSTALL_SH], { env, encoding: "utf8" });

    expect(stdout).toContain("Pi Studio (0.7.0) is installed. Command: piw");
    const calls = readCurlLog();
    expect(calls[0]?.url).toBe("https://api.github.com/repos/LovelyYuumi/pi-web/releases/latest");
    expect(calls[0]?.headers.some((h) => h.startsWith("Authorization:"))).toBe(false);
    expect(calls.some((c) => c.url.endsWith("/pi-web-0.7.0.tgz"))).toBe(true);
  });

  it("falls back to releases/latest redirect URL when GitHub API returns 403", () => {
    const { env, readCurlLog } = setupMockInstallEnv("api_403_redirect_fallback");
    const stdout = execFileSync("/bin/bash", [INSTALL_SH], { env, encoding: "utf8" });

    expect(stdout).toContain("Pi Studio (0.7.0) is installed. Command: piw");
    const calls = readCurlLog();
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.github.com/repos/LovelyYuumi/pi-web/releases/latest",
      "https://github.com/LovelyYuumi/pi-web/releases/latest",
      "https://github.com/LovelyYuumi/pi-web/releases/download/v0.7.0/pi-web-0.7.0.tgz"
    ]);
  });

  it("sends GITHUB_TOKEN only to api.github.com and never to download hosts", () => {
    const { env, readCurlLog } = setupMockInstallEnv("api_200");
    const stdout = execFileSync("/bin/bash", [INSTALL_SH], {
      env: { ...env, GITHUB_TOKEN: "ghp_mock_token_123" },
      encoding: "utf8"
    });

    expect(stdout).toContain("Pi Studio (0.7.0) is installed. Command: piw");
    const calls = readCurlLog();
    const apiCall = calls.find((c) => c.url.startsWith("https://api.github.com/"))!;
    const downloadCall = calls.find((c) => c.url.endsWith("/pi-web-0.7.0.tgz"))!;
    expect(apiCall.headers).toContain("Authorization: Bearer ghp_mock_token_123");
    expect(downloadCall.headers.some((h) => h.startsWith("Authorization:"))).toBe(false);
  });
});
