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

/**
 * Validates and normalizes an ALREADY-DECODED workspace-relative raster image path
 * (e.g. from `url.searchParams.get("path")` on the server, or after decoding a Markdown href once).
 * Permits `#` and `%` in actual filenames without double-decoding, while strictly blocking
 * absolute paths, `~/`, `..` traversal, backslashes, drive/scheme colons, `?`, control chars,
 * and non-raster extensions.
 */
export function normalizeWorkspaceImageRelPath(rawPath: string): string | null {
  const path = rawPath.trim();
  if (!path || path.length > 4096) return null;
  if (path.startsWith("/") || path.startsWith("~/") || /[\\:?\u0000-\u001f\u007f]/.test(path)) return null;
  const parts: string[] = [];
  for (const seg of path.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") return null;
    parts.push(seg);
  }
  if (parts.length === 0) return null;
  const normalized = parts.join("/");
  return markdownRasterMime(normalized) ? normalized : null;
}

/**
 * Validates and normalizes a workspace-relative raster image Markdown href referenced in a chat turn
 * (e.g. `artifacts/verify/annotated-01.png` or `artifacts/shot%231.png`).
 * Decodes Markdown URL escaping ONCE, then applies `normalizeWorkspaceImageRelPath`.
 */
export function workspaceChatImagePath(href: string): string | null {
  const rel = relativeMarkdownImagePath(href.trim());
  if (!rel) return null;
  return normalizeWorkspaceImageRelPath(rel);
}

/** Parse a local filename, without granting access or resolving URL dot segments. */
export function absoluteChatImagePath(href: string): string | null {
  const raw = href.trim();
  if (!raw || raw.length > 4096 || /[?#]/.test(raw)) return null;
  const file = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(raw);
  let path: string;
  try {
    path = decodeURIComponent(file ? file[1]! : raw);
  } catch {
    return null;
  }
  if (file) path = path.replace(/^\/(?=[a-z]:\/)/i, "");
  if (/^[a-z]:[\\/]/i.test(path)) path = path.replaceAll("\\", "/");
  if (!/^(?:\/(?!\/)|[a-z]:\/(?!\/))/i.test(path) || !markdownRasterMime(path)) return null;
  const tail = path.replace(/^(?:[a-z]:)?\//i, "");
  if (/[\\:?\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(tail) ||
      tail.split("/").some(part => !part || part === "." || part === "..")) return null;
  return path;
}

const MARKDOWN_IMAGE_RE = /!\[([^\]\r\n]*)\]\(\s*(?:<([^>\r\n]+)>|([^\s)\r\n]+))(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\s*\)/g;

/**
 * Extracts deduplicated workspace-relative raster image references from Markdown text,
 * skipping fenced code blocks and inline code spans (for Lightbox gallery ordering).
 */
export function extractMarkdownWorkspaceImageRefs(
  markdown: string,
  excludedPaths?: ReadonlySet<string>
): Array<{ path: string; alt: string }> {
  if (!markdown || !markdown.includes("![")) return [];
  const stripped = markdown
    .replace(/(?:^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]{0,3}\1[ \t]*(?=\n|$)/g, "\n")
    .replace(/`[^`\r\n]+`/g, "");
  const out: Array<{ path: string; alt: string }> = [];
  const seen = new Set<string>();
  MARKDOWN_IMAGE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKDOWN_IMAGE_RE.exec(stripped)) !== null) {
    const alt = (match[1] ?? "").trim();
    const rawHref = (match[2] ?? match[3] ?? "").trim();
    const resolved = workspaceChatImagePath(rawHref);
    if (!resolved || excludedPaths?.has(resolved) || seen.has(resolved)) continue;
    seen.add(resolved);
    out.push({ path: resolved, alt });
    if (out.length >= 32) break;
  }
  return out;
}
