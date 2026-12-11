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

export const BRAND_ICON_PALETTES: Record<PaletteId, BrandIconPalette> = {
  jade: {
    bgFrom: "#158074",
    bgTo: "#0A4640",
    facetLight: "#CCFBF1",
    facetMid: "#4CC3B4",
    facetDark: "#0D5B52",
    spark: "#FFFFFF",
    glint: "#6EE7D8",
    rim: "#FFFFFF"
  },
  blueprint: {
    bgFrom: "#2B5FB8",
    bgTo: "#122B5B",
    facetLight: "#DBEAFE",
    facetMid: "#7FB0FF",
    facetDark: "#1D4488",
    spark: "#FFFFFF",
    glint: "#93C5FD",
    rim: "#FFFFFF"
  },
  prism: {
    bgFrom: "#1E1442",
    bgTo: "#090A18",
    facetLight: "#F0ABFC",
    facetMid: "#8B5CF6",
    facetDark: "#38BDF8",
    spark: "#FEF9C3",
    glint: "#7DD3FC",
    rim: "#C4B5FD",
    rimOpacity: 0.62
  },
  forge: {
    bgFrom: "#3A2208",
    bgTo: "#110A04",
    facetLight: "#FEF3C7",
    facetMid: "#F5B942",
    facetDark: "#EA580C",
    spark: "#FFFBEB",
    glint: "#FDBA74",
    rim: "#FDE68A",
    rimOpacity: 0.6
  },
  aurora: {
    bgFrom: "#0B3538",
    bgTo: "#050E14",
    facetLight: "#CCFBF1",
    facetMid: "#34D399",
    facetDark: "#0284C7",
    spark: "#ECFEFF",
    glint: "#67E8F9",
    rim: "#6EE7B7",
    rimOpacity: 0.58
  },
  sakura: {
    bgFrom: "#F9D6E5",
    bgTo: "#D94682",
    facetLight: "#FFF5F9",
    facetMid: "#F472B6",
    facetDark: "#BE185D",
    spark: "#FFFFFF",
    glint: "#FBCFE8",
    rim: "#FFFFFF",
    rimOpacity: 0.68
  }
};

/**
 * Generates the Faceted Studio Prism SVG string for a given theme palette.
 * Shared across browser tab favicons and static fallback assets.
 */
export function buildBrandIconSvg(palette: PaletteId): string {
  const c = BRAND_ICON_PALETTES[palette] ?? BRAND_ICON_PALETTES.jade;
  const rimOp = c.rimOpacity ?? 0.3;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none">`,
    `<defs>`,
    `<linearGradient id="bg" x1="3" y1="2" x2="29" y2="30" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${c.bgFrom}"/>`,
    `<stop offset="100%" stop-color="${c.bgTo}"/>`,
    `</linearGradient>`,
    `<linearGradient id="rim" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${c.rim}" stop-opacity="${rimOp}"/>`,
    `<stop offset="100%" stop-color="${c.rim}" stop-opacity="0.06"/>`,
    `</linearGradient>`,
    `</defs>`,
    `<rect x="1" y="1" width="30" height="30" rx="8.5" fill="url(#bg)"/>`,
    `<rect x="1.5" y="1.5" width="29" height="29" rx="8" stroke="url(#rim)" stroke-width="1"/>`,
    `<polygon points="16,5 6.2,16 16,16" fill="${c.facetLight}" fill-opacity="0.96"/>`,
    `<polygon points="16,5 25.8,16 16,16" fill="${c.facetMid}" fill-opacity="0.92"/>`,
    `<polygon points="6.2,16 16,27 16,16" fill="${c.facetMid}" fill-opacity="0.72"/>`,
    `<polygon points="25.8,16 16,27 16,16" fill="${c.facetDark}" fill-opacity="0.92"/>`,
    `<path d="M16 5V27M6.2 16H25.8" stroke="#FFFFFF" stroke-opacity="0.26" stroke-width="0.75"/>`,
    `<path d="M16 10.4C16.38 13.78 18.22 15.62 21.6 16C18.22 16.38 16.38 18.22 16 21.6C15.62 18.22 13.78 16.38 10.4 16C13.78 15.62 15.62 13.78 16 10.4Z" fill="${c.spark}"/>`,
    `<circle cx="24.2" cy="7.8" r="1.75" fill="${c.glint}"/>`,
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
