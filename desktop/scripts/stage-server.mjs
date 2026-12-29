#!/usr/bin/env node
/**
 * Stage Pi Studio's built Node.js server, extensions, schemas, pruned production
 * node_modules, and a standalone Node.js runtime into `desktop/src-tauri/resources/`
 * for Tauri bundling on macOS and Windows.
 *
 * Options:
 *   --node-bin <path>     Use a specific local Node.js executable instead of process.execPath
 *   --target-arch <arch>  Target arch ("arm64" | "x64"); downloads matching official Node binary
 *                         when different from the current host arch.
 *   --node-version <ver>  Official Node.js version to download when cross-arch staging (default: 22.14.0)
 *   --skip-build          Skip running root `npm run build`
 *   --skip-npm            Reuse existing staged node_modules (fast local Rust iteration)
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = resolve(HERE, "..");
const ROOT = resolve(DESKTOP_DIR, "..");
const RESOURCES_DIR = join(DESKTOP_DIR, "src-tauri", "resources");
const SERVER_DIR = join(RESOURCES_DIR, "server");
const NODE_DIR = join(RESOURCES_DIR, "node");

const args = process.argv.slice(2);
const readFlag = (name) => {
  const idx = args.indexOf(name);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : undefined;
};
const skipBuild = args.includes("--skip-build");
const skipNpm = args.includes("--skip-npm");
const explicitNodeBin = readFlag("--node-bin") || process.env.PI_STUDIO_BUNDLE_NODE_BIN;
const targetArch = readFlag("--target-arch") || process.env.PI_STUDIO_TARGET_ARCH || process.arch;
const nodeVersion = readFlag("--node-version") || process.env.PI_STUDIO_BUNDLE_NODE_VERSION || "22.14.0";

function run(cmd, cmdArgs, cwd, env = process.env) {
  const res = spawnSync(cmd, cmdArgs, {
    cwd,
    env,
    stdio: "inherit",
    shell: process.platform === "win32" && (cmd === "npm" || cmd.endsWith(".cmd"))
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${cmdArgs.join(" ")}`);
  }
}

async function downloadOfficialNode(version, platform, arch, destFile) {
  const plat = platform === "darwin" ? "darwin" : "win";
  const ext = platform === "darwin" ? "tar.gz" : "zip";
  const filename = `node-v${version}-${plat}-${arch}.${ext}`;
  const baseUrl = `https://nodejs.org/dist/v${version}`;

  console.log(`Downloading official Node.js v${version} (${plat}-${arch})...`);
  const sumsRes = await fetch(`${baseUrl}/SHASUMS256.txt`);
  if (!sumsRes.ok) throw new Error(`Failed to fetch Node SHASUMS256.txt: HTTP ${sumsRes.status}`);
  const sumsText = await sumsRes.text();
  const expectedLine = sumsText.split(/\r?\n/).find((l) => l.trim().endsWith(` ${filename}`));
  if (!expectedLine) throw new Error(`Missing checksum for ${filename} in SHASUMS256.txt`);
  const expectedSha = expectedLine.trim().split(/\s+/)[0].toLowerCase();

  const tmp = mkdtempSync(join(tmpdir(), "pi-studio-node-"));
  try {
    const archivePath = join(tmp, filename);
    const binRes = await fetch(`${baseUrl}/${filename}`);
    if (!binRes.ok) throw new Error(`Failed to download ${filename}: HTTP ${binRes.status}`);
    const buf = Buffer.from(await binRes.arrayBuffer());
    const actualSha = createHash("sha256").update(buf).digest("hex");
    if (actualSha !== expectedSha) {
      throw new Error(`SHA-256 mismatch for ${filename}: expected ${expectedSha}, got ${actualSha}`);
    }
    writeFileSync(archivePath, buf);

    const extractDir = join(tmp, "out");
    mkdirSync(extractDir);
    if (platform === "darwin") {
      run("tar", ["-xzf", archivePath, "-C", extractDir], tmp);
      const src = join(extractDir, `node-v${version}-darwin-${arch}`, "bin", "node");
      copyFileSync(src, destFile);
      chmodSync(destFile, 0o755);
    } else {
      run("tar", ["-xf", archivePath, "-C", extractDir], tmp);
      const src = join(extractDir, `node-v${version}-win-${arch}`, "node.exe");
      copyFileSync(src, destFile);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function pruneNodeModules(dir) {
  if (!existsSync(dir)) return;
  const removableNames = new Set([
    ".github",
    "test",
    "tests",
    "__tests__",
    "example",
    "examples",
    "docs",
    "CHANGELOG.md",
    "README.md",
    "HISTORY.md"
  ]);
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (removableNames.has(entry.name)) {
          rmSync(full, { recursive: true, force: true });
        } else {
          walk(full);
        }
      } else if (entry.name.endsWith(".map") || entry.name.endsWith(".d.ts") || entry.name.endsWith(".d.mts")) {
        rmSync(full, { force: true });
      }
    }
  };
  walk(dir);
}

// 1. Build root server + web assets
if (!skipBuild) {
  console.log("Building Pi Studio server & web assets...");
  run(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], ROOT);
}

// 2. Sync version from root package.json into desktop manifests
const rootPkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const version = rootPkg.version;
const desktopPkgPath = join(DESKTOP_DIR, "package.json");
const desktopPkg = JSON.parse(readFileSync(desktopPkgPath, "utf8"));
if (desktopPkg.version !== version) {
  desktopPkg.version = version;
  writeFileSync(desktopPkgPath, `${JSON.stringify(desktopPkg, null, 2)}\n`);
}
const tauriConfPath = join(DESKTOP_DIR, "src-tauri", "tauri.conf.json");
if (existsSync(tauriConfPath)) {
  const tauriConf = JSON.parse(readFileSync(tauriConfPath, "utf8"));
  if (tauriConf.version !== version) {
    tauriConf.version = version;
    writeFileSync(tauriConfPath, `${JSON.stringify(tauriConf, null, 2)}\n`);
  }
}

// 3. Stage server artifacts
mkdirSync(SERVER_DIR, { recursive: true });
mkdirSync(NODE_DIR, { recursive: true });

for (const rel of ["dist", "extensions", "schemas/baseline"]) {
  const dest = join(SERVER_DIR, rel);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(join(ROOT, rel), dest, { recursive: true });
}
for (const file of ["package.json", "package-lock.json", "LICENSE", "NOTICE"]) {
  copyFileSync(join(ROOT, file), join(SERVER_DIR, file));
}

// Install clean production dependencies (no devDependencies, no Playwright browser downloads)
const stagedNodeModules = join(SERVER_DIR, "node_modules");
if (!skipNpm || !existsSync(stagedNodeModules)) {
  console.log("Installing pruned production dependencies into desktop resources...");
  rmSync(stagedNodeModules, { recursive: true, force: true });
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const npmArgs = ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"];
  if (targetArch !== process.arch) {
    npmArgs.push(`--cpu=${targetArch}`);
  }
  run(npmCmd, npmArgs, SERVER_DIR, {
    ...process.env,
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1"
  });
  pruneNodeModules(stagedNodeModules);
}

// 4. Stage standalone Node.js binary
const nodeExeName = process.platform === "win32" ? "node.exe" : "node";
const stagedNodePath = join(NODE_DIR, nodeExeName);

function copyOrThinNode(srcBin, destBin, arch) {
  if (process.platform === "darwin") {
    const lipoArch = arch === "arm64" ? "arm64" : "x86_64";
    const info = spawnSync("lipo", ["-info", srcBin], { encoding: "utf8" });
    if (info.status === 0 && info.stdout.includes("Architectures in the fat file") && info.stdout.includes(lipoArch)) {
      console.log(`Thinning universal Node binary to ${lipoArch}...`);
      run("lipo", ["-thin", lipoArch, srcBin, "-output", destBin], NODE_DIR);
      chmodSync(destBin, 0o755);
      return;
    }
  }
  copyFileSync(srcBin, destBin);
  if (process.platform !== "win32") chmodSync(destBin, 0o755);
}

if (explicitNodeBin) {
  copyOrThinNode(explicitNodeBin, stagedNodePath, targetArch);
} else if (targetArch !== process.arch) {
  // On macOS, if the local Node binary is universal (contains targetArch), thin it offline!
  const lipoArch = targetArch === "arm64" ? "arm64" : "x86_64";
  const info = process.platform === "darwin" ? spawnSync("lipo", ["-info", process.execPath], { encoding: "utf8" }) : null;
  if (info?.status === 0 && info.stdout.includes("Architectures in the fat file") && info.stdout.includes(lipoArch)) {
    copyOrThinNode(process.execPath, stagedNodePath, targetArch);
  } else {
    await downloadOfficialNode(nodeVersion, process.platform, targetArch, stagedNodePath);
  }
} else {
  copyOrThinNode(process.execPath, stagedNodePath, targetArch);
}

const nodeMb = (statSync(stagedNodePath).size / (1024 * 1024)).toFixed(1);
console.log(`Staged Pi Studio v${version} server + Node.js (${targetArch}, ${nodeMb} MB) into ${RESOURCES_DIR}`);
