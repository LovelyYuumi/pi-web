import type { PaletteId } from "./appearance";

export interface BrandIconPalette {
  readonly bgFrom: string;
  readonly bgTo: string;
  readonly facetLight: string;
  readonly facetMid: string;
  readonly facetDark: string;
  readonly spark: string;
  readonly glint: string;
  readonly rim: string;
  readonly rimOpacity?: number;
}

/**
 * Obsidian Studio Node (π) palette definitions for all 12 themes.
 * - bgFrom / bgTo: deep obsidian squircle base tinted per theme
 * - facetDark: subtle upper-right aura bloom tint
 * - spark / facetLight / facetMid: geometric π primary & secondary pillars
 * - glint / rim: floating active node core & glass edge bevel
 */
export const BRAND_ICON_PALETTES: Record<PaletteId, BrandIconPalette> = {
  jade: {
    bgFrom: "#142221",
    bgTo: "#060B0B",
    facetLight: "#E6FFFA",
    facetMid: "#4FD1C5",
    facetDark: "#16867A",
    spark: "#FFFFFF",
    glint: "#5EEAD4",
    rim: "#99F6E4",
    rimOpacity: 0.46
  },
  blueprint: {
    bgFrom: "#111C33",
    bgTo: "#060A14",
    facetLight: "#EFF6FF",
    facetMid: "#7FB0FF",
    facetDark: "#2563EB",
    spark: "#FFFFFF",
    glint: "#93C5FD",
    rim: "#BFDBFE",
    rimOpacity: 0.48
  },
  prism: {
    bgFrom: "#18112E",
    bgTo: "#070611",
    facetLight: "#F5D0FE",
    facetMid: "#A78BFA",
    facetDark: "#6D28D9",
    spark: "#FEF9C3",
    glint: "#7DD3FC",
    rim: "#C4B5FD",
    rimOpacity: 0.56
  },
  forge: {
    bgFrom: "#221407",
    bgTo: "#0A0603",
    facetLight: "#FEF3C7",
    facetMid: "#F5B942",
    facetDark: "#B45309",
    spark: "#FFFBEB",
    glint: "#FDBA74",
    rim: "#FDE68A",
    rimOpacity: 0.54
  },
  aurora: {
    bgFrom: "#0A2126",
    bgTo: "#040B0E",
    facetLight: "#CCFBF1",
    facetMid: "#34D399",
    facetDark: "#0D9488",
    spark: "#ECFEFF",
    glint: "#38BDF8",
    rim: "#6EE7B7",
    rimOpacity: 0.52
  },
  sakura: {
    bgFrom: "#2B1220",
    bgTo: "#12060D",
    facetLight: "#FFF5F9",
    facetMid: "#F472B6",
    facetDark: "#EC4899",
    spark: "#FFFFFF",
    glint: "#F9A8D4",
    rim: "#FBCFE8",
    rimOpacity: 0.56
  },
  astral: {
    bgFrom: "#111A3D",
    bgTo: "#050816",
    facetLight: "#EEF2FF",
    facetMid: "#8EA8FF",
    facetDark: "#4B5FCC",
    spark: "#FDF6E3",
    glint: "#F0D9A8",
    rim: "#C7D4FF",
    rimOpacity: 0.54
  },
  eclipse: {
    bgFrom: "#2B1019",
    bgTo: "#0E0408",
    facetLight: "#FFE4EA",
    facetMid: "#F0567A",
    facetDark: "#9F1D3C",
    spark: "#FFF1F3",
    glint: "#E8A6C0",
    rim: "#FBCFE0",
    rimOpacity: 0.54
  },
  abyss: {
    bgFrom: "#0A2534",
    bgTo: "#030C13",
    facetLight: "#D6FBFF",
    facetMid: "#5BD8F0",
    facetDark: "#0E7490",
    spark: "#E8FEFF",
    glint: "#5EEAD4",
    rim: "#A5F3FC",
    rimOpacity: 0.54
  },
  xuan: {
    bgFrom: "#2A1712",
    bgTo: "#0C0807",
    facetLight: "#FFF3E6",
    facetMid: "#D0523A",
    facetDark: "#8F2C1E",
    spark: "#FFF8F0",
    glint: "#F2B36B",
    rim: "#F6D9B8",
    rimOpacity: 0.5
  },
  fizz: {
    bgFrom: "#0D2B1E",
    bgTo: "#04130C",
    facetLight: "#ECFDF5",
    facetMid: "#4ADE80",
    facetDark: "#15803D",
    spark: "#FFFFFF",
    glint: "#A3E635",
    rim: "#BBF7D0",
    rimOpacity: 0.5
  },
  honey: {
    bgFrom: "#2E1B0B",
    bgTo: "#100803",
    facetLight: "#FFF7E8",
    facetMid: "#F2B441",
    facetDark: "#B45309",
    spark: "#FFFDF7",
    glint: "#FDBA74",
    rim: "#FDE68A",
    rimOpacity: 0.52
  }
};

/**
 * Generates the Obsidian Studio Node (π) SVG string for a given theme palette.
 * Shared across browser tab favicons and static fallback assets.
 */
export function buildBrandIconSvg(palette: PaletteId): string {
  const c = BRAND_ICON_PALETTES[palette] ?? BRAND_ICON_PALETTES.jade;
  const rimOp = c.rimOpacity ?? 0.46;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none">`,
    `<defs>`,
    `<linearGradient id="bg" x1="4" y1="0" x2="28" y2="32" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${c.bgFrom}"/>`,
    `<stop offset="100%" stop-color="${c.bgTo}"/>`,
    `</linearGradient>`,
    `<radialGradient id="aura" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(23.5 9.5) rotate(135) scale(22)">`,
    `<stop offset="0%" stop-color="${c.glint}" stop-opacity="0.34"/>`,
    `<stop offset="55%" stop-color="${c.facetDark}" stop-opacity="0.14"/>`,
    `<stop offset="100%" stop-color="${c.bgTo}" stop-opacity="0"/>`,
    `</radialGradient>`,
    `<linearGradient id="rim" x1="2" y1="1" x2="30" y2="31" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${c.rim}" stop-opacity="${rimOp}"/>`,
    `<stop offset="48%" stop-color="${c.facetMid}" stop-opacity="0.12"/>`,
    `<stop offset="100%" stop-color="${c.glint}" stop-opacity="0.28"/>`,
    `</linearGradient>`,
    `<linearGradient id="bar" x1="6.5" y1="9" x2="22" y2="24" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${c.spark}"/>`,
    `<stop offset="55%" stop-color="${c.facetLight}"/>`,
    `<stop offset="100%" stop-color="${c.facetMid}"/>`,
    `</linearGradient>`,
    `<linearGradient id="dot" x1="21" y1="7" x2="26" y2="13" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${c.spark}"/>`,
    `<stop offset="45%" stop-color="${c.glint}"/>`,
    `<stop offset="100%" stop-color="${c.facetMid}"/>`,
    `</linearGradient>`,
    `</defs>`,
    `<rect x="1" y="1" width="30" height="30" rx="8.2" fill="url(#bg)"/>`,
    `<rect x="1" y="1" width="30" height="30" rx="8.2" fill="url(#aura)"/>`,
    `<rect x="1.5" y="1.5" width="29" height="29" rx="7.7" stroke="url(#rim)" stroke-width="1"/>`,
    `<path d="M7.4 10.2C7.4 9.1 8.3 8.2 9.4 8.2H18.4C19.5 8.2 20.4 9.1 20.4 10.2C20.4 11.3 19.5 12.2 18.4 12.2H13.5V22.4C13.5 23.5 12.6 24.4 11.5 24.4C10.4 24.4 9.5 23.5 9.5 22.4V12.2H9.4C8.3 12.2 7.4 11.3 7.4 10.2Z" fill="url(#bar)"/>`,
    `<path d="M16.9 14.5C16.9 13.4 17.8 12.5 18.9 12.5C20 12.5 20.9 13.4 20.9 14.5V19.6C20.9 20.26 21.44 20.8 22.1 20.8H22.8C23.9 20.8 24.8 21.7 24.8 22.8C24.8 23.9 23.9 24.8 22.8 24.8H21.4C18.91 24.8 16.9 22.79 16.9 20.3V14.5Z" fill="${c.facetMid}"/>`,
    `<circle cx="23.4" cy="10.2" r="4.1" fill="${c.glint}" fill-opacity="0.22"/>`,
    `<circle cx="23.4" cy="10.2" r="2.35" fill="url(#dot)"/>`,
    `</svg>`
  ].join("");
}

export function buildFaviconDataUri(palette: PaletteId): string {
  return `data:image/svg+xml,${encodeURIComponent(buildBrandIconSvg(palette))}`;
}

let lastAppliedFaviconPalette: PaletteId | null = null;

/**
 * Updates the document's <link rel="icon"> to match the active theme palette.
 * Memoized by palette id so redundant theme updates never thrash the DOM.
 */
export function syncThemeFavicon(palette: PaletteId): void {
  if (typeof document === "undefined") return;
  if (lastAppliedFaviconPalette === palette) return;
  lastAppliedFaviconPalette = palette;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    link.type = "image/svg+xml";
    document.head.appendChild(link);
  }
  link.type = "image/svg+xml";
  link.href = buildFaviconDataUri(palette);
}
