#!/usr/bin/env node
/**
 * Generate Pi Studio desktop icons (.png, macOS .icns, Windows .ico, macOS template tray icon,
 * plus 12 theme-adaptive PNG icons for live Dock / taskbar switching) directly from Pi Studio's
 * Concept C (Obsidian Studio Node π) SVG using Playwright Chromium + macOS iconutil.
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

const THEME_PALETTES = {
  jade: {
    bgFrom: "#142221",
    bgTo: "#060B0B",
    aura: "#16867A",
    light: "#E6FFFA",
    mid: "#4FD1C5",
    spark: "#FFFFFF",
    glint: "#5EEAD4",
    rim: "#99F6E4",
    rimOpacity: 0.46
  },
  blueprint: {
    bgFrom: "#111C33",
    bgTo: "#060A14",
    aura: "#2563EB",
    light: "#EFF6FF",
    mid: "#7FB0FF",
    spark: "#FFFFFF",
    glint: "#93C5FD",
    rim: "#BFDBFE",
    rimOpacity: 0.48
  },
  prism: {
    bgFrom: "#18112E",
    bgTo: "#070611",
    aura: "#6D28D9",
    light: "#F5D0FE",
    mid: "#A78BFA",
    spark: "#FEF9C3",
    glint: "#7DD3FC",
    rim: "#C4B5FD",
    rimOpacity: 0.56
  },
  forge: {
    bgFrom: "#221407",
    bgTo: "#0A0603",
    aura: "#B45309",
    light: "#FEF3C7",
    mid: "#F5B942",
    spark: "#FFFBEB",
    glint: "#FDBA74",
    rim: "#FDE68A",
    rimOpacity: 0.54
  },
  aurora: {
    bgFrom: "#0A2126",
    bgTo: "#040B0E",
    aura: "#0D9488",
    light: "#CCFBF1",
    mid: "#34D399",
    spark: "#ECFEFF",
    glint: "#38BDF8",
    rim: "#6EE7B7",
    rimOpacity: 0.52
  },
  sakura: {
    bgFrom: "#2B1220",
    bgTo: "#12060D",
    aura: "#EC4899",
    light: "#FFF5F9",
    mid: "#F472B6",
    spark: "#FFFFFF",
    glint: "#F9A8D4",
    rim: "#FBCFE8",
    rimOpacity: 0.56
  },
  astral: {
    bgFrom: "#111A3D",
    bgTo: "#050816",
    aura: "#4B5FCC",
    light: "#EEF2FF",
    mid: "#8EA8FF",
    spark: "#FDF6E3",
    glint: "#F0D9A8",
    rim: "#C7D4FF",
    rimOpacity: 0.54
  },
  eclipse: {
    bgFrom: "#2B1019",
    bgTo: "#0E0408",
    aura: "#9F1D3C",
    light: "#FFE4EA",
    mid: "#F0567A",
    spark: "#FFF1F3",
    glint: "#E8A6C0",
    rim: "#FBCFE0",
    rimOpacity: 0.54
  },
  abyss: {
    bgFrom: "#0A2534",
    bgTo: "#030C13",
    aura: "#0E7490",
    light: "#D6FBFF",
    mid: "#5BD8F0",
    spark: "#E8FEFF",
    glint: "#5EEAD4",
    rim: "#A5F3FC",
    rimOpacity: 0.54
  },
  xuan: {
    bgFrom: "#2A1712",
    bgTo: "#0C0807",
    aura: "#8F2C1E",
    light: "#FFF3E6",
    mid: "#D0523A",
    spark: "#FFF8F0",
    glint: "#F2B36B",
    rim: "#F6D9B8",
    rimOpacity: 0.5
  },
  fizz: {
    bgFrom: "#0D2B1E",
    bgTo: "#04130C",
    aura: "#15803D",
    light: "#ECFDF5",
    mid: "#4ADE80",
    spark: "#FFFFFF",
    glint: "#A3E635",
    rim: "#BBF7D0",
    rimOpacity: 0.5
  },
  honey: {
    bgFrom: "#2E1B0B",
    bgTo: "#100803",
    aura: "#B45309",
    light: "#FFF7E8",
    mid: "#F2B441",
    spark: "#FFFDF7",
    glint: "#FDBA74",
    rim: "#FDE68A",
    rimOpacity: 0.52
  }
};

function buildDesktopAppIconSvg(p) {
  // macOS squircle padding: 824x824 centered inside 1024x1024 canvas
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024" fill="none">
  <defs>
    <linearGradient id="bg" x1="200" y1="80" x2="824" y2="944" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${p.bgFrom}"/>
      <stop offset="100%" stop-color="${p.bgTo}"/>
    </linearGradient>
    <radialGradient id="aura" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(715 316) rotate(135) scale(590)">
      <stop offset="0%" stop-color="${p.glint}" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="${p.aura}" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="${p.bgTo}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rim" x1="120" y1="100" x2="904" y2="924" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${p.rim}" stop-opacity="${p.rimOpacity}"/>
      <stop offset="48%" stop-color="${p.mid}" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="${p.glint}" stop-opacity="0.28"/>
    </linearGradient>
    <linearGradient id="bar" x1="6.5" y1="9" x2="22" y2="24" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${p.spark}"/>
      <stop offset="55%" stop-color="${p.light}"/>
      <stop offset="100%" stop-color="${p.mid}"/>
    </linearGradient>
    <linearGradient id="dot" x1="21" y1="7" x2="26" y2="13" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${p.spark}"/>
      <stop offset="45%" stop-color="${p.glint}"/>
      <stop offset="100%" stop-color="${p.mid}"/>
    </linearGradient>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="192" fill="url(#bg)"/>
  <rect x="100" y="100" width="824" height="824" rx="192" fill="url(#aura)"/>
  <rect x="110" y="110" width="804" height="804" rx="182" stroke="url(#rim)" stroke-width="18"/>
  <g transform="translate(87.3, 87.3) scale(26.58)">
    <path d="M7.4 10.2C7.4 9.1 8.3 8.2 9.4 8.2H18.4C19.5 8.2 20.4 9.1 20.4 10.2C20.4 11.3 19.5 12.2 18.4 12.2H13.5V22.4C13.5 23.5 12.6 24.4 11.5 24.4C10.4 24.4 9.5 23.5 9.5 22.4V12.2H9.4C8.3 12.2 7.4 11.3 7.4 10.2Z" fill="url(#bar)"/>
    <path d="M16.9 14.5C16.9 13.4 17.8 12.5 18.9 12.5C20 12.5 20.9 13.4 20.9 14.5V19.6C20.9 20.26 21.44 20.8 22.1 20.8H22.8C23.9 20.8 24.8 21.7 24.8 22.8C24.8 23.9 23.9 24.8 22.8 24.8H21.4C18.91 24.8 16.9 22.79 16.9 20.3V14.5Z" fill="${p.mid}"/>
    <circle cx="23.4" cy="10.2" r="4.1" fill="${p.glint}" fill-opacity="0.22"/>
    <circle cx="23.4" cy="10.2" r="2.35" fill="url(#dot)"/>
  </g>
</svg>`;
}

// Monochrome template glyph for macOS menu bar (automatically adapts to light/dark menu bar)
const TRAY_TEMPLATE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="64" height="64" fill="none">
  <path d="M5.4 9.6C5.4 8.27 6.47 7.2 7.8 7.2H18.4C19.73 7.2 20.8 8.27 20.8 9.6C20.8 10.93 19.73 12 18.4 12H12.8V23.8C12.8 25.13 11.73 26.2 10.4 26.2C9.07 26.2 8 25.13 8 23.8V12H7.8C6.47 12 5.4 10.93 5.4 9.6Z" fill="#000000"/>
  <path d="M16.8 14.8C16.8 13.47 17.87 12.4 19.2 12.4C20.53 12.4 21.6 13.47 21.6 14.8V20.5C21.6 21.27 22.23 21.9 23 21.9H23.9C25.23 21.9 26.3 22.97 26.3 24.3C26.3 25.63 25.23 26.7 23.9 26.7H22.2C19.22 26.7 16.8 24.28 16.8 21.3V14.8Z" fill="#000000"/>
  <circle cx="24.5" cy="9.6" r="2.8" fill="#000000"/>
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
  const defaultSvg = buildDesktopAppIconSvg(THEME_PALETTES.jade);

  const sizes = [16, 32, 48, 64, 128, 256, 512, 1024];
  const pngBySize = new Map();
  for (const size of sizes) {
    pngBySize.set(size, await renderSvgToPng(page, defaultSvg, size));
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

  // 12 Theme-adaptive desktop icons (256x256 for macOS Dock / Windows taskbar live switching)
  for (const [id, palette] of Object.entries(THEME_PALETTES)) {
    const svg = buildDesktopAppIconSvg(palette);
    writeFileSync(join(ICONS_DIR, `theme-${id}.png`), await renderSvgToPng(page, svg, 256));
  }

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
  console.log(`Generated Pi Studio Concept C desktop icons + 12 theme variants in ${ICONS_DIR}${icnsInfo}`);
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
