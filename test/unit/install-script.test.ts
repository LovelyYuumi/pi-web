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
const blocked = process.env.TEST_BLOCKED_PATH;
const prefix = blocked ? process.env.npm_config_prefix || blocked : ${JSON.stringify(npmPrefix)};
const globalRoot = blocked ? path.join(prefix, "lib", "node_modules") : ${JSON.stringify(npmRoot)};
if (args[0] === "config") { console.log(blocked || ""); process.exit(0); }
if (args[0] === "root" && args[1] === "-g") {
  console.log(globalRoot);
  process.exit(0);
}
if (args[0] === "prefix" && args[1] === "-g") {
  console.log(prefix);
  process.exit(0);
}
if (args[0] === "install" && args.includes("-g")) {
  const tgz = args.find((a) => a.endsWith(".tgz"));
  if (blocked && !process.env.npm_config_cache?.endsWith("/npm-cache")) process.exit(3);
  fs.mkdirSync(path.join(prefix, "bin"), { recursive: true });
  const dest = path.join(globalRoot, "pi-web");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  execFileSync("tar", ["-xzf", tgz, "--strip-components=1", "-C", dest]);
  fs.symlinkSync(path.join(dest, "dist", "cli.js"), path.join(prefix, "bin", "piw"));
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

it.runIf(process.platform === "win32")("uses npm.cmd and a private prefix with a blocked Windows cache and global root", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "piw installer "));
  tempDirs.push(tmp);
  const blocked = path.join(tmp, "blocked");
  fs.writeFileSync(blocked, "keep");
  fs.writeFileSync(path.join(tmp, "npm.ps1"), "throw 'wrong npm shim'");
  fs.writeFileSync(path.join(tmp, "npm.cmd"), '@echo off\r\nnode "%~dp0npm.cjs" %*\r\n');
  fs.writeFileSync(path.join(tmp, "npm.cjs"), `
    const fs = require("node:fs");
    const path = require("node:path");
    const prefix = process.env.npm_config_prefix;
    const root = path.join(prefix, "node_modules");
    switch (process.argv[2]) {
      case "config": console.log(process.env.npm_config_cache); break;
      case "prefix": console.log(prefix); break;
      case "root": console.log(root); break;
      case "install": {
        if (fs.readFileSync(process.argv[4], "utf8") !== "fixture") process.exit(6);
        if (prefix !== path.join(__dirname, "Pi Studio", "npm") ||
            !process.env.npm_config_cache.endsWith("npm-cache")) process.exit(5);
        const pkg = path.join(root, "pi-web");
        fs.mkdirSync(path.join(pkg, "dist"), {recursive:true});
        fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({bin:{piw:"dist/cli.js"}}));
        fs.writeFileSync(path.join(pkg, "dist", "cli.js"), 'console.log("0.7.0")');
        break;
      }
      default: process.exit(2);
    }
  `);
  const script = `
    $ErrorActionPreference = 'Stop'
    $env:Path = $env:LOCALAPPDATA + ';' + $env:Path
    if ((Get-Command npm -CommandType Application | Select-Object -First 1).Source -ne (Join-Path $env:LOCALAPPDATA 'npm.cmd')) { throw 'fixture not active' }
    function Invoke-RestMethod { return @{ assets = @(@{name='pi-web-0.7.0.tgz';browser_download_url='https://example.invalid/package'}) } }
    $env:TEST_DOWNLOADS = '0'
    function Invoke-WebRequest {
      param($Uri, $OutFile, [switch]$UseBasicParsing, [int]$TimeoutSec)
      if ($Uri -ne 'https://example.invalid/package' -or $TimeoutSec -le 0) { throw 'unexpected download' }
      $env:TEST_DOWNLOADS = [int]$env:TEST_DOWNLOADS + 1
      if ($env:TEST_DOWNLOADS -eq '1') {
        [IO.File]::WriteAllText($OutFile,'partial')
        throw 'interrupted download'
      }
      [IO.File]::WriteAllText($OutFile,'fixture')
    }
    & ([scriptblock]::Create([IO.File]::ReadAllText($env:TEST_INSTALLER)))
    if ($env:TEST_DOWNLOADS -ne '2') { throw 'expected one retry' }
    if ($env:npm_config_prefix -ne $env:TEST_BLOCKED -or $env:npm_config_cache -ne $env:TEST_BLOCKED) { throw 'npm overrides leaked' }
  `;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(npm_config_(cache|prefix)|LOCALAPPDATA|GITHUB_TOKEN|GH_TOKEN)$/i.test(key)));
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: {...env, LOCALAPPDATA:tmp, PI_WEB_STATE_DIR:path.join(tmp,"state"), PI_WEB_VERSION:"0.7.0",
      PI_WEB_FORCE_SOURCE:"0", TEST_INSTALLER:path.join(REPO_ROOT,"install.ps1"), TEST_BLOCKED:blocked,
      npm_config_prefix:blocked, npm_config_cache:blocked}, timeout:25000
  });
  expect(fs.existsSync(path.join(tmp,"Pi Studio","npm","node_modules","pi-web","dist","cli.js"))).toBe(true);
  expect(fs.readFileSync(blocked,"utf8")).toBe("keep");
}, 30000);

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

  it("installs in a user prefix with a private cache when both npm targets are blocked", () => {
    const { tmp, env } = setupMockInstallEnv("api_200");
    const home = path.join(tmp, "用户 home");
    fs.mkdirSync(home);
    const blocked = path.join(tmp, "not a directory");
    fs.writeFileSync(blocked, "keep");
    delete env.npm_config_prefix;
    const log = execFileSync("/bin/bash", [INSTALL_SH], {
      env: { ...env, HOME:home, TEST_BLOCKED_PATH:blocked }, encoding:"utf8"
    });
    expect(log).toContain("private temporary cache");
    expect(log).toContain(path.join(home, ".local", "bin", "piw"));
    expect(fs.existsSync(path.join(home, ".local", "bin", "piw"))).toBe(true);
    expect(fs.readFileSync(blocked,"utf8")).toBe("keep");
    expect(fs.existsSync(path.join(home,".npmrc"))).toBe(false);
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
