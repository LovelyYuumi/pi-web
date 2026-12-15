import { createHash } from "node:crypto";
import { constants, lstatSync, realpathSync, statSync } from "node:fs";
import { mkdir, open, readdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, posix, relative, resolve, sep } from "node:path";
import { pathsEqual } from "../platform/paths.js";
import { absoluteChatImagePath, markdownRasterMime, normalizeWorkspaceImageRelPath } from "../shared/markdown-image.js";
import { writeAtomicSecure } from "./state-files.js";
import { assertPreviewAssetAllowed, ForbiddenPathError, resolveConfinedPath } from "./workspace-inspector.js";

const MAX_MARKDOWN_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_WORKSPACE_CHAT_IMAGE_BYTES = 12 * 1024 * 1024;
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

function snapshotParentDirs(rootReal: string, dirSegments: readonly string[]): Array<{ dev: bigint; ino: bigint }> {
  const snapshots: Array<{ dev: bigint; ino: bigint }> = [];
  const rootStat = lstatSync(rootReal, { bigint: true });
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new ForbiddenPathError("Preview folder has changed");
  }
  snapshots.push({ dev: rootStat.dev, ino: rootStat.ino });
  let current = rootReal;
  for (const seg of dirSegments) {
    current = join(current, seg);
    const st = lstatSync(current, { bigint: true });
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new ForbiddenPathError("Image directory path is outside the preview folder");
    }
    snapshots.push({ dev: st.dev, ino: st.ino });
  }
  return snapshots;
}

async function readConfinedRasterImage(folder: string, imageRelPath: string, maxBytes: number, importing = false) {
  const cleanRel = posix.normalize(imageRelPath);
  if (cleanRel.startsWith("../") || cleanRel === "..") {
    throw new ForbiddenPathError("Image path is outside the preview folder");
  }
  const { rootReal, targetReal, normalizedRel } = confinedPreviewFile(folder, cleanRel);
  if (importing && !pathsEqual(resolve(rootReal, cleanRel), targetReal)) return;
  const mime = markdownRasterMime(cleanRel);
  if (!mime || markdownRasterMime(targetReal) !== mime) return;
  const requestedDirs = cleanRel.split("/").slice(0, -1).filter((seg) => seg && seg !== ".");
  const resolvedDirs = normalizedRel.split("/").slice(0, -1).filter(Boolean);
  // Reject symlinked parent directories on the requested path AND pin every ancestor inode
  // before and after open(..., O_NOFOLLOW) so a concurrent swap cannot escape rootReal.
  snapshotParentDirs(rootReal, requestedDirs);
  const beforeParents = snapshotParentDirs(rootReal, resolvedDirs);
  const observed = lstatSync(targetReal, { bigint: true });
  if (observed.isSymbolicLink() || !observed.isFile() || observed.size > maxBytes) return;

  const file = await open(targetReal, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat({ bigint: true });
    if (importing && (stat.nlink !== 1n || (process.getuid && stat.uid !== BigInt(process.getuid())))) return;
    const afterConfined = confinedPreviewFile(folder, cleanRel);
    snapshotParentDirs(rootReal, requestedDirs);
    const afterParents = snapshotParentDirs(rootReal, resolvedDirs);
    const parentsUnchanged =
      afterParents.length === beforeParents.length &&
      afterParents.every((entry, idx) => entry.dev === beforeParents[idx]!.dev && entry.ino === beforeParents[idx]!.ino);
    if (
      !stat.isFile() ||
      stat.dev !== observed.dev ||
      stat.ino !== observed.ino ||
      stat.size !== observed.size ||
      !parentsUnchanged ||
      !pathsEqual(afterConfined.rootReal, rootReal) ||
      !pathsEqual(afterConfined.targetReal, targetReal)
    ) {
      return;
    }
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

export async function readMarkdownImage(folder: string, markdownRelPath: string, imagePath: string) {
  const markdown = confinedPreviewFile(folder, markdownRelPath);
  const extension = extname(markdown.targetReal).toLowerCase();
  if ((extension !== ".md" && extension !== ".mdx") || !statSync(markdown.targetReal).isFile()) return;

  // Use the same real, folder-relative location returned in the file preview.
  const imageRelPath = posix.join(posix.dirname(markdown.normalizedRel), imagePath);
  return readConfinedRasterImage(folder, imageRelPath, MAX_MARKDOWN_IMAGE_BYTES);
}

/**
 * Reads a workspace-relative raster image referenced inside a chat reply (e.g. Playwright verification
 * screenshots saved to `artifacts/verify/*.png`) under the same confinement, symlink, sensitive-path,
 * and magic-byte signature invariants as Markdown file previews.
 */
export async function readWorkspaceChatImage(folder: string, imageRelPath: string) {
  return readConfinedRasterImage(folder, imageRelPath, MAX_WORKSPACE_CHAT_IMAGE_BYTES);
}

export interface ChatImageScope {
  projectId: string;
  sessionId: string;
  cwd: string;
  timestamp: number;
  path: string;
}

type SessionScope = Pick<ChatImageScope, "projectId" | "sessionId" | "cwd">;

function sessionPrefix(scope: SessionScope) {
  return createHash("sha256").update(JSON.stringify([scope.projectId, scope.sessionId, scope.cwd])).digest("hex").slice(0, 32) + "-";
}

function savedImageName(scope: ChatImageScope): string {
  const id = createHash("sha256").update(JSON.stringify([scope.timestamp, scope.path])).digest("hex");
  return sessionPrefix(scope) + id + extname(scope.path).toLowerCase();
}

export async function purgeSavedChatImages(stateDir: string, scope: SessionScope) {
  const root = join(stateDir, "chat-images");
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
  const prefix = sessionPrefix(scope);
  for (const name of await readdir(root)) {
    if (name.startsWith(prefix) && /^[a-f0-9]{64}\.(png|jpe?g|gif|webp)$/.test(name.slice(prefix.length))) {
      await unlink(join(root, name));
    }
  }
}

// Passive image requests can read only the private copy, never the original temp file.
export async function readSavedChatImage(stateDir: string, scope: ChatImageScope) {
  const root = join(stateDir, "chat-images");
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
  const name = savedImageName(scope);
  if (!lstatSync(join(root, name), { throwIfNoEntry: false })?.isFile()) return;
  return readWorkspaceChatImage(realpathSync(root), name);
}

export async function importTemporaryChatImage(stateDir: string, scope: ChatImageScope, markdown: string) {
  const { marked } = await import("marked");
  let referenced = false;
  marked.walkTokens(marked.lexer(markdown), token => {
    if ((token.type === "image" || token.type === "link") && absoluteChatImagePath(token.href) === scope.path) {
      referenced = true;
    }
  });
  if (!referenced) throw new ForbiddenPathError("Missing image reference");
  const roots = process.platform === "win32" ? [tmpdir()] : [tmpdir(), "/tmp"];
  for (const temp of roots) {
    const root = realpathSync(temp);
    for (const prefix of new Set([resolve(temp), root])) {
      const rel = relative(prefix, scope.path).split(sep).join("/");
      if (normalizeWorkspaceImageRelPath(rel) !== rel) continue;
      const image = await readConfinedRasterImage(root, rel, MAX_WORKSPACE_CHAT_IMAGE_BYTES, true);
      if (!image) return false;
      const dir = join(stateDir, "chat-images");
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (!lstatSync(dir).isDirectory()) throw new ForbiddenPathError("Invalid image storage directory");
      writeAtomicSecure(join(dir, savedImageName(scope)), image.bytes);
      return true;
    }
  }
  throw new ForbiddenPathError("Not a temporary image");
}
