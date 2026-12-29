#!/usr/bin/env node
/**
 * Generate Pi Studio desktop icons (.png, macOS .icns, Windows .ico, macOS template tray icon)
 * directly from Pi Studio's Faceted Studio Prism SVG using Playwright Chromium + macOS iconutil.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const ICONS_DIR = resolve(HERE, "../src-tauri/icons");

const APP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" fill="none">
  <defs>
    <linearGradient id="bg" x1="96" y1="64" x2="928" y2="960" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#178C7F"/>
      <stop offset="100%" stop-color="#083B36"/>
    </linearGradient>
    <linearGradient id="rim" x1="80" y1="80" x2="944" y2="944" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0.06"/>
    </linearGradient>
  </defs>
  <!-- macOS squircle padding (824x824 centered inside 1024x1024) -->
  <rect x="100" y="100" width="824" height="824" rx="188" fill="url(#bg)"/>
  <rect x="110" y="110" width="804" height="804" rx="178" stroke="url(#rim)" stroke-width="16"/>
  <g transform="translate(100, 100) scale(25.75)">
    <polygon points="16,5 6.2,16 16,16" fill="#CCFBF1" fill-opacity="0.96"/>
    <polygon points="16,5 25.8,16 16,16" fill="#4CC3B4" fill-opacity="0.92"/>
    <polygon points="6.2,16 16,27 16,16" fill="#4CC3B4" fill-opacity="0.72"/>
    <polygon points="25.8,16 16,27 16,16" fill="#0D5B52" fill-opacity="0.92"/>
    <path d="M16 5V27M6.2 16H25.8" stroke="#FFFFFF" stroke-opacity="0.28" stroke-width="0.75"/>
    <path d="M16 10.4C16.38 13.78 18.22 15.62 21.6 16C18.22 16.38 16.38 18.22 16 21.6C15.62 18.22 13.78 16.38 10.4 16C13.78 15.62 15.62 13.78 16 10.4Z" fill="#FFFFFF"/>
    <circle cx="24.2" cy="7.8" r="1.75" fill="#6EE7D8"/>
  </g>
</svg>`;

// Monochrome white template glyph for macOS menu bar (automatically adapts to light/dark menu bar)
const TRAY_TEMPLATE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none">
  <path d="M32 6L10 32L32 58L54 32L32 6ZM32 19.5C33.1 26.8 37.2 30.9 44.5 32C37.2 33.1 33.1 37.2 32 44.5C30.9 37.2 26.8 33.1 19.5 32C26.8 30.9 30.9 26.8 32 19.5Z" fill="#000000" fill-rule="evenodd"/>
  <circle cx="49" cy="15" r="4" fill="#000000"/>
</svg>`;

/** Build a multi-resolution PNG-embedded Windows ICO file (16, 32, 48, 256). */
function buildIco(pngBuffers) {
  const count = pngBuffers.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const entries = [];
  let offset = 6 + count * 16;
  for (const { size, data } of pngBuffers) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...pngBuffers.map((p) => p.data)]);
}

async function renderSvgToPng(page, svg, size) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;width:${size}px;height:${size}px;">${svg.replace(/width="\d+"/, `width="${size}"`).replace(/height="\d+"/, `height="${size}"`)}</body></html>`
  );
  return await page.screenshot({ type: "png", omitBackground: true });
}

const require = createRequire(join(ROOT, "package.json"));
const { chromium } = require("playwright");

async function launchBrowser() {
  for (const opts of [
    { headless: true, channel: "chrome" },
    { headless: true, channel: "msedge" },
    { headless: true }
  ]) {
    try {
      return await chromium.launch(opts);
    } catch {
      // try next browser channel
    }
  }
  throw new Error("Could not launch Chrome/Edge/Chromium to rasterize desktop icons.");
}

mkdirSync(ICONS_DIR, { recursive: true });
const browser = await launchBrowser();
const tmp = mkdtempSync(join(tmpdir(), "pi-studio-icons-"));
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });

  const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];
  const pngBySize = new Map();
  for (const size of sizes) {
    pngBySize.set(size, await renderSvgToPng(page, APP_ICON_SVG, size));
  }

  writeFileSync(join(ICONS_DIR, "32x32.png"), pngBySize.get(32));
  writeFileSync(join(ICONS_DIR, "128x128.png"), pngBySize.get(128));
  writeFileSync(join(ICONS_DIR, "128x128@2x.png"), pngBySize.get(256));
  writeFileSync(join(ICONS_DIR, "icon.png"), pngBySize.get(512));

  // Windows ICO (16, 32, 48, 256)
  writeFileSync(
    join(ICONS_DIR, "icon.ico"),
    buildIco([16, 32, 48, 256].map((size) => ({ size, data: pngBySize.get(size) })))
  );

  // Tray icons (macOS template monochrome 44x44 @2x + Windows color 32x32)
  writeFileSync(join(ICONS_DIR, "tray-template.png"), await renderSvgToPng(page, TRAY_TEMPLATE_SVG, 44));
  writeFileSync(join(ICONS_DIR, "tray-color.png"), pngBySize.get(32));

  // macOS .icns via native iconutil
  if (process.platform === "darwin") {
    const iconset = join(tmp, "PiStudio.iconset");
    mkdirSync(iconset);
    const map = [
      ["icon_16x16.png", 16],
      ["icon_16x16@2x.png", 32],
      ["icon_32x32.png", 32],
      ["icon_32x32@2x.png", 64],
      ["icon_128x128.png", 128],
      ["icon_128x128@2x.png", 256],
      ["icon_256x256.png", 256],
      ["icon_256x256@2x.png", 512],
      ["icon_512x512.png", 512],
      ["icon_512x512@2x.png", 1024]
    ];
    for (const [name, size] of map) {
      writeFileSync(join(iconset, name), pngBySize.get(size));
    }
    const res = spawnSync("iconutil", ["-c", "icns", iconset, "-o", join(ICONS_DIR, "icon.icns")], {
      stdio: "inherit"
    });
    if (res.status !== 0) {
      throw new Error(`iconutil failed with exit code ${res.status}`);
    }
  } else {
    console.warn("Skipping icon.icns generation on non-macOS host.");
  }

  const icnsInfo = process.platform === "darwin" ? `, icon.icns (${readFileSync(join(ICONS_DIR, "icon.icns")).length} B)` : "";
  console.log(`Generated Pi Studio desktop icons in ${ICONS_DIR}${icnsInfo}`);
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
