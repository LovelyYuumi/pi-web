import { constants, lstatSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { extname, posix } from "node:path";
import { pathsEqual } from "../platform/paths.js";
import { markdownRasterMime } from "../shared/markdown-image.js";
import { assertPreviewAssetAllowed, ForbiddenPathError, resolveConfinedPath } from "./workspace-inspector.js";

const MAX_MARKDOWN_IMAGE_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function hasRasterSignature(bytes: Buffer, mime: string): boolean {
  switch (mime) {
    case "image/png": return bytes.subarray(0, 8).equals(PNG_SIGNATURE);
    case "image/jpeg": return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case "image/gif": return /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6));
    case "image/webp": return bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
    default: return false;
  }
}

function confinedPreviewFile(folder: string, relPath: string) {
  const target = resolveConfinedPath(folder, relPath);
  if (!pathsEqual(target.rootReal, folder)) throw new ForbiddenPathError("Preview folder has changed");
  assertPreviewAssetAllowed(target.rootReal, relPath, target.targetReal);
  return target;
}

export async function readMarkdownImage(folder: string, markdownRelPath: string, imagePath: string) {
  const markdown = confinedPreviewFile(folder, markdownRelPath);
  const extension = extname(markdown.targetReal).toLowerCase();
  if ((extension !== ".md" && extension !== ".mdx") || !statSync(markdown.targetReal).isFile()) return;

  // Use the same real, folder-relative location returned in the file preview.
  const imageRelPath = posix.join(posix.dirname(markdown.normalizedRel), imagePath);
  if (imageRelPath.startsWith("../")) throw new ForbiddenPathError("Image path is outside the preview folder");
  const { targetReal } = confinedPreviewFile(folder, imageRelPath);
  const mime = markdownRasterMime(imageRelPath);
  if (!mime || markdownRasterMime(targetReal) !== mime) return;
  const observed = lstatSync(targetReal, { bigint: true });
  if (!observed.isFile() || observed.size > MAX_MARKDOWN_IMAGE_BYTES) return;

  const file = await open(targetReal, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || stat.dev !== observed.dev || stat.ino !== observed.ino || stat.size !== observed.size ||
        !pathsEqual(confinedPreviewFile(folder, imageRelPath).targetReal, targetReal)) return;
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return;
      offset += bytesRead;
    }
    if (hasRasterSignature(bytes, mime)) return { bytes, mime };
  } finally {
    await file.close();
  }
}
