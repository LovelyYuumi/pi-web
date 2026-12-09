const RASTER_MIME_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp"
};

export function markdownRasterMime(path: string): string | undefined {
  const extension = /\.(png|jpe?g|gif|webp)$/i.exec(path)?.[1];
  return extension ? RASTER_MIME_TYPES[extension.toLowerCase()] : undefined;
}

/** Decode Markdown URL escaping once, without URL resolution or filesystem access. */
export function relativeMarkdownImagePath(href: string): string | null {
  if (!href || href.length > 4096 || /[?#]/.test(href)) return null;
  let path: string;
  try {
    path = decodeURIComponent(href);
  } catch {
    return null;
  }
  if (path.startsWith("/") || path.startsWith("~/") || /[\\:?\u0000-\u001f\u007f]/.test(path)) return null;
  return markdownRasterMime(path) ? path : null;
}
