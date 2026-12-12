#!/usr/bin/env node
/**
 * Sync Pi Studio's pinned Pi CLI baseline (SHA256SUMS + bundled JSON schemas + version constants).
 *
 * Usage:
 *   node scripts/sync-pi-baseline.mjs <version>
 *   node scripts/sync-pi-baseline.mjs 1.10.0
 *
 * Only updates pinned digests & schemas from official `earendil-works/pi` GitHub Releases.
 */
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "earendil-works/pi";
const PLATFORMS = [
  ["darwin-arm64", "pi-darwin-arm64.tar.gz"],
  ["darwin-x64", "pi-darwin-x64.tar.gz"],
  ["linux-arm64", "pi-linux-arm64.tar.gz"],
  ["linux-x64", "pi-linux-x64.tar.gz"],
  ["windows-arm64", "pi-windows-arm64.zip"],
  ["windows-x64", "pi-windows-x64.zip"]
];
const SCHEMAS = [
  "settings.schema.json",
  "mcp.schema.json",
  "models.schema.json",
  "keybindings.schema.json",
  "theme.schema.json"
];

const rawArg = process.argv[2]?.trim();
if (!rawArg || !/^\d+\.\d+\.\d+$/.test(rawArg.replace(/^v/, ""))) {
  console.error("Usage: node scripts/sync-pi-baseline.mjs <X.Y.Z>");
  process.exit(1);
}
const version = rawArg.replace(/^v/, "");
const [, minorStr] = version.split(".");
const minor = Number(minorStr);
const tag = `v${version}`;

async function fetchText(url) {
  const res = await fetch(url, { headers: { "User-Agent": "pi-studio-baseline-sync" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

console.log(`Fetching official SHA256SUMS for ${REPO} ${tag}...`);
const sumsText = await fetchText(`https://github.com/${REPO}/releases/download/${tag}/SHA256SUMS`);
const digestByFile = new Map();
for (const line of sumsText.split(/\r?\n/)) {
  const m = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
  if (m) digestByFile.set(m[2].trim(), m[1].toLowerCase());
}

const digests = {};
for (const [key, filename] of PLATFORMS) {
  const hash = digestByFile.get(filename);
  if (!hash) throw new Error(`Missing SHA-256 for ${filename} in ${tag} SHA256SUMS`);
  digests[key] = hash;
}

// 1. Update src/pi/install.ts
const installPath = resolve(ROOT, "src/pi/install.ts");
let installSrc = readFileSync(installPath, "utf8");
installSrc = installSrc
  .replace(/\/\/ Official Pi GitHub Release assets \(v[\d.]+, SHA256SUMS\)/, `// Official Pi GitHub Release assets (${tag}, SHA256SUMS)`)
  .replace(/export const MANAGED_PI_VERSION = "[^"]+";/, `export const MANAGED_PI_VERSION = "${version}";`)
  .replace(
    /export const MANAGED_PI_SHA256: Record<string, string> = \{[\s\S]*?\};/,
    `export const MANAGED_PI_SHA256: Record<string, string> = {\n${PLATFORMS.map(([k]) => `  "${k}": "${digests[k]}"`).join(",\n")}\n};`
  );
writeFileSync(installPath, installSrc, "utf8");

// 2. Update src/pi/discovery.ts
const discoveryPath = resolve(ROOT, "src/pi/discovery.ts");
let discoverySrc = readFileSync(discoveryPath, "utf8");
discoverySrc = discoverySrc
  .replace(/export const REFERENCE_PI_VERSION = "[^"]+";/, `export const REFERENCE_PI_VERSION = "${version}";`)
  .replace(/const REFERENCE_PI_MINOR = \d+;/, `const REFERENCE_PI_MINOR = ${minor};`);
writeFileSync(discoveryPath, discoverySrc, "utf8");

// 3. Update src/pi/schema-validator.ts
const validatorPath = resolve(ROOT, "src/pi/schema-validator.ts");
let validatorSrc = readFileSync(validatorPath, "utf8");
validatorSrc = validatorSrc.replace(/const BUNDLED_SCHEMA_VERSION = "[^"]+";/, `const BUNDLED_SCHEMA_VERSION = "${version}";`);
writeFileSync(validatorPath, validatorSrc, "utf8");

// 4. Sync bundled schemas into schemas/baseline/
const schemaDir = resolve(ROOT, "schemas/baseline");
mkdirSync(schemaDir, { recursive: true });
for (const name of SCHEMAS) {
  const url = `https://raw.githubusercontent.com/${REPO}/${tag}/packages/coding-agent/schemas/${name}`;
  console.log(`Fetching ${name}...`);
  const text = await fetchText(url);
  JSON.parse(text); // verify valid JSON
  writeFileSync(resolve(schemaDir, name), text, "utf8");
}

// 5. Update test/fixtures/fake-pi.mjs --version output
const fakePiPath = resolve(ROOT, "test/fixtures/fake-pi.mjs");
let fakePiSrc = readFileSync(fakePiPath, "utf8");
fakePiSrc = fakePiSrc.replace(/process\.stdout\.write\("[\d.]+\\n"\);/, `process.stdout.write("${version}\\n");`);
writeFileSync(fakePiPath, fakePiSrc, "utf8");

console.log(`Synced Pi Studio baseline to Pi ${version}. Run typecheck, build, and real-pi-e2e next.`);
