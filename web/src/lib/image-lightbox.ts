export interface LightboxImageItem {
  src: string;
  alt: string;
  title?: string;
  mimeType?: string;
  filename?: string;
  workspacePath?: string;
  onOpenInWorkbench?: () => void;
}

export interface ImageLightboxState {
  items: LightboxImageItem[];
  index: number;
}

export const LIGHTBOX_ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 5] as const;
const ZOOM_MIN = LIGHTBOX_ZOOM_STEPS[0];
const ZOOM_MAX = LIGHTBOX_ZOOM_STEPS[LIGHTBOX_ZOOM_STEPS.length - 1];
const ZOOM_EPSILON = 0.015;

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/bmp": "bmp"
};

/** Maps common image MIME types to file extensions, defaulting to `png`. */
export function extensionFromMimeType(mimeType?: string): string {
  if (!mimeType) return "png";
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return MIME_TO_EXT[normalized] ?? "png";
}

/** Extracts MIME type and base64 payload from an image `data:` URL. */
export function parseDataUrl(src: string): { mimeType: string; base64: string } | null {
  if (!src.startsWith("data:")) return null;
  const comma = src.indexOf(",");
  if (comma < 0) return null;
  const header = src.slice(5, comma);
  const parts = header.split(";").map((part) => part.trim()).filter(Boolean);
  if (!parts.includes("base64")) return null;
  const mimeType = parts.find((part) => part !== "base64" && part.includes("/"))?.toLowerCase() || "application/octet-stream";
  const base64 = src.slice(comma + 1).replace(/\s+/g, "");
  if (!base64) return null;
  return { mimeType, base64 };
}

/**
 * Decodes a base64 `data:` URL into a `Blob` in memory.
 * Avoids `fetch(dataUrl)` which strict `connect-src 'self'` CSP blocks.
 */
export function dataUrlToBlob(src: string): Blob | null {
  const parsed = parseDataUrl(src);
  if (!parsed) return null;
  try {
    const binary = atob(parsed.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: parsed.mimeType });
  } catch {
    return null;
  }
}

function sanitizeFilenameSegment(raw: string): string {
  const base = raw.split(/[\\/]/).pop()?.split("?")[0]?.split("#")[0]?.trim() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, "_").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "";
  return cleaned;
}

/** Computes a safe download filename with extension inferred from path or MIME type. */
export function resolveDownloadFilename(item: LightboxImageItem, index: number): string {
  const explicit = item.filename ? sanitizeFilenameSegment(item.filename) : "";
  const fromPath = !explicit && item.workspacePath ? sanitizeFilenameSegment(item.workspacePath) : "";
  const candidate = explicit || fromPath;
  const parsedData = parseDataUrl(item.src);
  const ext = extensionFromMimeType(item.mimeType || parsedData?.mimeType);
  if (candidate) {
    return /\.[a-z0-9]{1,8}$/i.test(candidate) ? candidate : `${candidate}.${ext}`;
  }
  return `image-${index + 1}.${ext}`;
}

/** Clamps a lightbox zoom scale factor to `[0.25, 5]` rounded to two decimals. */
export function clampLightboxScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, scale));
  return Math.round(clamped * 100) / 100;
}

/** Steps to the next discrete zoom level above or below `current`. */
export function nextZoomStep(current: number, direction: "in" | "out"): number {
  const safe = Number.isFinite(current) ? current : 1;
  if (direction === "in") {
    for (const step of LIGHTBOX_ZOOM_STEPS) {
      if (step > safe + ZOOM_EPSILON) return step;
    }
    return ZOOM_MAX;
  }
  for (let i = LIGHTBOX_ZOOM_STEPS.length - 1; i >= 0; i--) {
    const step = LIGHTBOX_ZOOM_STEPS[i]!;
    if (step < safe - ZOOM_EPSILON) return step;
  }
  return ZOOM_MIN;
}

/** Computes the fit-to-stage scale capped at `1` (never upscaling small images). */
export function computeFitScale(
  naturalWidth: number,
  naturalHeight: number,
  stageWidth: number,
  stageHeight: number,
  padding = 32
): number {
  if (
    !Number.isFinite(naturalWidth) || naturalWidth <= 0 ||
    !Number.isFinite(naturalHeight) || naturalHeight <= 0 ||
    !Number.isFinite(stageWidth) || stageWidth <= 0 ||
    !Number.isFinite(stageHeight) || stageHeight <= 0
  ) {
    return 1;
  }
  const availW = Math.max(1, stageWidth - Math.max(0, padding));
  const availH = Math.max(1, stageHeight - Math.max(0, padding));
  return Math.min(1, availW / naturalWidth, availH / naturalHeight);
}

/** Clamps pan offset so an oversized image stays reachable without drifting offstage. */
export function clampLightboxPan(
  panX: number,
  panY: number,
  scaledWidth: number,
  scaledHeight: number,
  stageWidth: number,
  stageHeight: number
): { x: number; y: number } {
  const maxX = Number.isFinite(scaledWidth) && Number.isFinite(stageWidth) && scaledWidth > stageWidth
    ? (scaledWidth - stageWidth) / 2
    : 0;
  const maxY = Number.isFinite(scaledHeight) && Number.isFinite(stageHeight) && scaledHeight > stageHeight
    ? (scaledHeight - stageHeight) / 2
    : 0;
  const safeX = Number.isFinite(panX) ? panX : 0;
  const safeY = Number.isFinite(panY) ? panY : 0;
  return {
    x: maxX === 0 ? 0 : Math.min(maxX, Math.max(-maxX, safeX)),
    y: maxY === 0 ? 0 : Math.min(maxY, Math.max(-maxY, safeY))
  };
}
