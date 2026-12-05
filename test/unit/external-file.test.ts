import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FileConflictError,
  FileNotFoundError,
  ForbiddenPathError,
  isBlockedExternalSecretFile,
  readExternalFilePreview,
  statExternalFileMeta,
  writeExternalFile
} from "../../src/server/workspace-inspector.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!();
});

describe("Out-of-project external file preview, editing & minimal security redlines", () => {
  it("allows reading, statting, and writing non-secret external text/markdown files with mtime conflict checks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-ext-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const mdPath = path.join(tmp, "notes.md");
    fs.writeFileSync(mdPath, "# Notes\nHello\n", "utf8");

    const preview = readExternalFilePreview(mdPath);
    expect(preview.external).toBe(true);
    expect(preview.kind).toBe("markdown");
    expect(preview.content).toBe("# Notes\nHello\n");
    expect(preview.readOnlyReason).toBeUndefined();

    const meta = statExternalFileMeta(mdPath);
    expect(meta.size).toBe(preview.size);

    // Concurrent edit detection (409 conflict class)
    expect(() =>
      writeExternalFile(mdPath, "# Updated\n", {
        expectedMtimeMs: (preview.mtimeMs ?? 0) - 5000,
        expectedSize: preview.size
      })
    ).toThrow(FileConflictError);

    const saved = writeExternalFile(mdPath, "# Updated\nWorld\n", {
      expectedMtimeMs: preview.mtimeMs,
      expectedSize: preview.size
    });
    expect(saved.content).toBe("# Updated\nWorld\n");
    expect(fs.readFileSync(mdPath, "utf8")).toBe("# Updated\nWorld\n");

    expect(() => readExternalFilePreview(path.join(tmp, "missing.txt"))).toThrow(FileNotFoundError);
  });

  it("redacts models.json, mcp.json, and .env* as read-only", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-ext-redact-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const envPath = path.join(tmp, ".env.local");
    fs.writeFileSync(envPath, "OPENAI_API_KEY=sk-1234567890\n", "utf8");
    const envPreview = readExternalFilePreview(envPath);
    expect(envPreview.readOnlyReason).toBeTruthy();
    expect(envPreview.content).not.toContain("sk-1234567890");
    expect(envPreview.content).toContain("__PI_STUDIO_REDACTED__");
    expect(() => writeExternalFile(envPath, "x=1")).toThrow(ForbiddenPathError);

    const modelsPath = path.join(tmp, "models.json");
    fs.writeFileSync(modelsPath, '{"providers":{"custom":{"apiKey":"secret-xyz"}}}', "utf8");
    const modelsPreview = readExternalFilePreview(modelsPath);
    expect(modelsPreview.readOnlyReason).toBeTruthy();
    expect(modelsPreview.content).not.toContain("secret-xyz");
  });

  it("blocks auth.json, .ssh, .gnupg, .aws/credentials, .kube/config, .pem, .key, and symlinks to secrets", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-ext-block-"));
    cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const blockedPaths = [
      path.join(tmp, "auth.json"),
      path.join(tmp, "mcp-auth.json"),
      path.join(tmp, ".ssh", "config"),
      path.join(tmp, ".ssh", "id_ed25519"),
      path.join(tmp, ".gnupg", "secring.gpg"),
      path.join(tmp, ".aws", "credentials"),
      path.join(tmp, ".kube", "config"),
      path.join(tmp, "server.pem"),
      path.join(tmp, "private.key")
    ];

    for (const p of blockedPaths) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, "SECRET", "utf8");
      expect(isBlockedExternalSecretFile(p)).toBe(true);
      expect(() => readExternalFilePreview(p)).toThrow(ForbiddenPathError);
      expect(() => writeExternalFile(p, "overwrite")).toThrow(ForbiddenPathError);
    }

    // Benign-named symlink pointing to blocked secret must also be blocked after realpath check
    const innocentLink = path.join(tmp, "readme.txt");
    try {
      fs.symlinkSync(blockedPaths[0]!, innocentLink);
      expect(() => readExternalFilePreview(innocentLink)).toThrow(ForbiddenPathError);
    } catch {
      // ignore if platform disallows symlinks
    }
  });
});
