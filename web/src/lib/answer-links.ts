import { isGeneratedImagePath } from "../../../src/shared/generated-images";

export type AnswerLink =
  | { type: "file"; path: string; line?: number }
  | { type: "page"; url: string; label: string };

const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const KNOWN_URI_SCHEME = /^(?:javascript|data|vbscript|mailto|tel|http|https|file|ftp|blob|about):/i;
const BARE_FILE_LOCATION = /^[\w.-]+:\d+(?::\d+)?(?:#.*)?$/;
const DISALLOWED = /[\x00-\x1f\x7f]/;

export function generatedImageAnswerLink(raw: string): Extract<AnswerLink, { type: "file" }> | undefined {
  const path = raw.trim();
  if (!path || /^[\\/]{2}/.test(path) || DISALLOWED.test(path)) return;
  const normalized = path.replaceAll("\\", "/");
  const relative = normalized.startsWith("/") || WINDOWS_ABSOLUTE.test(path)
    ? normalized.split("/").slice(-2).join("/") : normalized.replace(/^\.\//, "");
  if (isGeneratedImagePath(relative)) return { type: "file", path };
}

export function inlineFileAnswerLink(raw: string): Extract<AnswerLink, { type: "file" }> | undefined {
  const image = generatedImageAnswerLink(raw);
  if (image) return image;
  const path = raw.trim();
  if (!/^(?:\/(?!\/)|~\/|[A-Za-z]:[\\/])/.test(path) || !/\.[a-z0-9]{1,16}(?::\d+(?::\d+)?)?$/i.test(path)) return;
  return workspaceAnswerLink(path.replaceAll("%", "%25").replaceAll("#", "%23"));
}

export function workspaceAnswerLink(raw: string): Extract<AnswerLink, { type: "file" }> | undefined {
  let href = raw.trim();
  if (!href || href.startsWith("#") || /^[\\/]{2}/.test(href) || DISALLOWED.test(href)) return;
  if (/^file:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      if (url.hostname && url.hostname !== "localhost") return;
      href = url.pathname.replace(/^\/(?=[A-Za-z]:\/)/, "") + url.hash;
    } catch {
      return;
    }
  } else if (SCHEME.test(href) && !WINDOWS_ABSOLUTE.test(href) && (KNOWN_URI_SCHEME.test(href) || !BARE_FILE_LOCATION.test(href))) return;

  const [encoded, anchor] = href.split("#", 2);
  let path: string;
  try { path = decodeURIComponent(encoded ?? ""); } catch { return; }
  if (!path || /^[\\/]{2}/.test(path) || DISALLOWED.test(path) || path.includes("?")
    || (SCHEME.test(path) && !WINDOWS_ABSOLUTE.test(path) && (KNOWN_URI_SCHEME.test(path) || !BARE_FILE_LOCATION.test(path)))) return;
  const inlineLine = /:(\d+)(?::\d+)?$/.exec(path);
  if (inlineLine) path = path.slice(0, inlineLine.index);
  if (!path) return;
  const line = Number(/^L?(\d+)(?:-L?\d+)?$/i.exec(anchor ?? "")?.[1] ?? inlineLine?.[1]);
  return { type: "file", path, line: Number.isSafeInteger(line) && line > 0 ? line : undefined };
}
