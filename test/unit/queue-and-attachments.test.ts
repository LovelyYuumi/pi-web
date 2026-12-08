import { describe, expect, it } from "vitest";
import {
  isSensitiveAttachmentPath,
  MAX_TEXT_ATTACHMENT_CHARS,
  sanitizeTextAttachment
} from "../../src/shared/secret-file-guard.js";
import { isBlockedExternalSecretFile, isRedactedConfigFile } from "../../src/server/workspace-inspector.js";
import { SessionRuntime } from "../../src/server/session-runtime.js";
import type { ImageContent } from "../../src/shared/types.js";

describe("M3.2 safe text attachments & secret guard", () => {
  it("blocks .env variants, auth/models/mcp configs, private keys, and credentials across shared & server guards", () => {
    const blocked = [
      ".env",
      ".env.local",
      ".env.production",
      "service.env",
      "auth.json",
      "mcp-auth.json",
      "models.json",
      "mcp.json",
      "/Users/demo/.ssh/id_ed25519",
      "/Users/demo/.aws/credentials",
      "/Users/demo/.kube/config",
      "server.key",
      "cert.pem",
      ".npmrc"
    ];
    for (const p of blocked) {
      expect(isSensitiveAttachmentPath(p), `expected sensitive: ${p}`).toBe(true);
    }

    // Server helper parity on .env and auth/models/mcp
    expect(isBlockedExternalSecretFile("/tmp/.env") || isRedactedConfigFile("/tmp/.env")).toBe(true);
    expect(isBlockedExternalSecretFile("/tmp/.env.prod") || isRedactedConfigFile("/tmp/.env.prod")).toBe(true);
    expect(isBlockedExternalSecretFile("/tmp/auth.json") || isRedactedConfigFile("/tmp/auth.json")).toBe(true);
    expect(isBlockedExternalSecretFile("/tmp/models.json") || isRedactedConfigFile("/tmp/models.json")).toBe(true);

    // Benign files pass
    expect(isSensitiveAttachmentPath("README.md")).toBe(false);
    expect(isSensitiveAttachmentPath("src/index.ts")).toBe(false);
    expect(isSensitiveAttachmentPath("notes.txt")).toBe(false);
  });

  it("sanitizes inline secrets, rejects binary content, and caps oversized text", () => {
    const raw = [
      "hello world",
      "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
    ].join("\n");

    const res = sanitizeTextAttachment(raw);
    expect(res.isBinary).toBe(false);
    expect(res.redactedCount).toBe(3);
    expect(res.sanitized).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz");
    expect(res.sanitized).not.toContain("MIIEpAIBAAKCAQEA");
    expect(res.sanitized).toContain("[REDACTED]");
    expect(res.sanitized).toContain("[REDACTED_PRIVATE_KEY]");

    const bin = sanitizeTextAttachment("abc\u0000def");
    expect(bin.isBinary).toBe(true);

    const huge = sanitizeTextAttachment("a".repeat(MAX_TEXT_ATTACHMENT_CHARS + 500));
    expect(huge.truncated).toBe(true);
    expect(huge.charCount).toBe(MAX_TEXT_ATTACHMENT_CHARS);
  });
});

describe("M3.2 host pending queue management", () => {
  it("supports inline edit, reorder, and delete on host-staged follow-up items only", () => {
    const runtime = new SessionRuntime({
      sessionKey: "p1:q-test",
      projectId: "p1",
      cwd: process.cwd(),
      projectName: "demo",
      piBin: "pi"
    });

    // Seed host pending followUps Map directly for deterministic unit testing
    const internal = runtime as unknown as {
      followUps: Map<string, { message: string; images?: ImageContent[]; failed?: boolean }>;
      deliveringFollowUpId: string | null;
    };
    internal.followUps.set("q1", { message: "first follow-up" });
    internal.followUps.set("q2", { message: "second follow-up", failed: true });
    const image: ImageContent = { type: "image", data: "aW1hZ2U=", mimeType: "image/png" };
    internal.followUps.set("q3", { message: "third follow-up", images: [image] });

    // Inline edit clears failed flag and updates text
    const afterEdit = runtime.updateFollowUp("q2", "edited second");
    expect(afterEdit.followUp).toEqual(["first follow-up", "edited second", "third follow-up"]);
    expect(afterEdit.failedFollowUpIds).toBeUndefined();

    // Reorder preserves unlisted concurrent entries cleanly
    const afterReorder = runtime.reorderFollowUps(["q3", "q1"]);
    expect(afterReorder.followUpIds).toEqual(["q3", "q1", "q2"]);
    expect(afterReorder.followUp).toEqual(["third follow-up", "first follow-up", "edited second"]);

    // Reject editing/deleting currently delivering item
    internal.deliveringFollowUpId = "q3";
    expect(() => runtime.updateFollowUp("q3", "nope")).toThrow(/正在投递/);
    expect(() => runtime.deleteFollowUp("q3")).toThrow(/正在投递/);
    expect(() => runtime.recallFollowUp("q3")).toThrow(/正在投递/);
    internal.deliveringFollowUpId = null;

    // Recalling returns the original payload and cannot consume it twice.
    const recalled = { message: "third follow-up", images: [image] };
    expect(runtime.recallFollowUp("q3", "request-1")).toEqual(recalled);
    expect(runtime.recallFollowUp("q3", "request-1")).toEqual(recalled);
    expect(() => runtime.recallFollowUp("q3")).toThrow(/离开队列/);

    const afterDelete = runtime.deleteFollowUp("q1");
    expect(afterDelete.followUpIds).toEqual(["q2"]);
    expect(() => runtime.deleteFollowUp("missing")).toThrow(/离开队列/);
  });
});
