export const GENERATED_IMAGE_DIRECTORY = ".pi-studio-images";

const GENERATED_IMAGE_NAME = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}\.(?:png|jpg|webp)$/;

export function isGeneratedImagePath(path: string): boolean {
  const prefix = `${GENERATED_IMAGE_DIRECTORY}/`;
  return path.startsWith(prefix) && GENERATED_IMAGE_NAME.test(path.slice(prefix.length));
}

/**
 * Resolves a Markdown image href (relative `.pi-studio-images/...`, `./.pi-studio-images/...`,
 * absolute workspace path ending in `.pi-studio-images/<uuid>.<ext>`, or bare UUID filename)
 * against the turn's validated generated image paths. Returns undefined for any untrusted target.
 */
export function resolveGeneratedImageRef(
  href: string | undefined,
  allowedPaths?: ReadonlySet<string>
): string | undefined {
  if (!href) return undefined;
  let cleaned = href.trim();
  if (!cleaned) return undefined;
  if (cleaned.startsWith("<") && cleaned.endsWith(">")) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  const hashIdx = cleaned.indexOf("#");
  if (hashIdx >= 0) cleaned = cleaned.slice(0, hashIdx);
  const queryIdx = cleaned.indexOf("?");
  if (queryIdx >= 0) cleaned = cleaned.slice(0, queryIdx);
  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Keep raw path if percent-decoding fails
  }
  cleaned = cleaned.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned) return undefined;

  const accept = (candidate: string): string | undefined => {
    if (!isGeneratedImagePath(candidate)) return undefined;
    if (allowedPaths && !allowedPaths.has(candidate)) return undefined;
    return candidate;
  };

  const direct = accept(cleaned);
  if (direct) return direct;

  const marker = `${GENERATED_IMAGE_DIRECTORY}/`;
  const markerIdx = cleaned.lastIndexOf(marker);
  if (markerIdx >= 0) {
    const suffix = accept(cleaned.slice(markerIdx));
    if (suffix) return suffix;
  }

  if (allowedPaths && GENERATED_IMAGE_NAME.test(cleaned)) {
    const bare = accept(`${marker}${cleaned}`);
    if (bare) return bare;
  }

  return undefined;
}

const FENCED_CODE_BLOCK_RE = /(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\2[ \t]*(?=\n|$)|$)/g;
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\((<[^>]+>|[^)\s]+)(?:\s+["'][^"']*["'])?\)/g;

/**
 * Extracts unique inline Markdown references to generated images in reading order,
 * ignoring fenced code blocks so code examples are never mistakenly deduplicated.
 */
export function extractMarkdownGeneratedImageRefs(
  markdown: string,
  allowedPaths: readonly string[]
): Array<{ path: string; alt: string }> {
  if (!markdown || !allowedPaths.length || !markdown.includes("![")) return [];
  const allowed = new Set(allowedPaths);
  const stripped = markdown.replace(FENCED_CODE_BLOCK_RE, "\n");
  const out: Array<{ path: string; alt: string }> = [];
  const seen = new Set<string>();
  MARKDOWN_IMAGE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MARKDOWN_IMAGE_RE.exec(stripped)) !== null) {
    const resolved = resolveGeneratedImageRef(match[2], allowed);
    if (!resolved || seen.has(resolved)) continue;
    seen.add(resolved);
    out.push({ path: resolved, alt: (match[1] ?? "").trim() });
  }
  return out;
}
