export const MAX_TEXT_ATTACHMENT_BYTES = 128 * 1024;
export const MAX_TEXT_ATTACHMENT_CHARS = 32_000;
export const MAX_TOTAL_TEXT_ATTACHMENT_CHARS = 64_000;
export const MAX_TEXT_ATTACHMENT_FILES = 5;

const BLOCKED_BASENAMES = new Set([
  "auth.json",
  "mcp-auth.json",
  "models.json",
  "mcp.json",
  ".npmrc",
  ".pypirc",
  ".netrc",
  ".pgpass",
  "credentials",
  "credentials.json"
]);

function pathBasename(raw: string): string {
  const unified = raw.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = unified.lastIndexOf("/");
  return idx >= 0 ? unified.slice(idx + 1) : unified;
}

/**
 * Shared client + server secret/config file guard for external text attachments.
 * Mirrors and tightens server `isBlockedExternalSecretFile || isRedactedConfigFile`,
 * explicitly covering `.env` / `.env.*` / `*.env`, Pi auth/model/mcp configs, and private keys.
 */
export function isSensitiveAttachmentPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) return false;
  const normalized = trimmed.replace(/\\/g, "/").toLowerCase();
  const segs = normalized.split("/").filter(Boolean);
  const name = pathBasename(normalized);

  if (BLOCKED_BASENAMES.has(name)) return true;
  if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env")) return true;
  if (segs.includes(".ssh") || segs.includes(".gnupg")) return true;
  if (segs.includes(".aws") && (name === "credentials" || name === "config")) return true;
  if (segs.includes(".kube") && name === "config") return true;
  if (
    name.startsWith("id_rsa") ||
    name.startsWith("id_ed25519") ||
    name.startsWith("id_ecdsa") ||
    name.endsWith(".pem") ||
    name.endsWith(".key") ||
    name.endsWith(".p12") ||
    name.endsWith(".pfx")
  ) {
    return true;
  }
  return false;
}

export interface SanitizedTextAttachment {
  sanitized: string;
  redactedCount: number;
  truncated: boolean;
  charCount: number;
  isBinary: boolean;
}

const SECRET_VALUE_PATTERNS: Array<{ re: RegExp; replace: (...args: string[]) => string }> = [
  {
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => "[REDACTED_PRIVATE_KEY]"
  },
  {
    re: /\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
    replace: () => "[REDACTED]"
  },
  {
    re: /(\bBearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
    replace: (_m, prefix) => `${prefix}[REDACTED]`
  },
  {
    re: /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|auth[_-]?token|secret[_-]?key|private[_-]?key|password|passwd)\b\s*[:=]\s*["']?)(?!\[REDACTED(?:_PRIVATE_KEY)?\])([^\s"',;`\r\n]{8,})(["']?)/gi,
    replace: (_m, prefix, _val, suffix) => `${prefix}[REDACTED]${suffix}`
  }
];

export function sanitizeTextAttachment(rawContent: string): SanitizedTextAttachment {
  if (rawContent.includes("\u0000")) {
    return { sanitized: "", redactedCount: 0, truncated: false, charCount: 0, isBinary: true };
  }

  let controlChars = 0;
  const sampleLen = Math.min(rawContent.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    const code = rawContent.charCodeAt(i);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
      controlChars++;
    }
  }
  if (sampleLen > 0 && controlChars / sampleLen > 0.15) {
    return { sanitized: "", redactedCount: 0, truncated: false, charCount: 0, isBinary: true };
  }

  let text = rawContent.replace(/\r\n?/g, "\n");
  let redactedCount = 0;
  for (const rule of SECRET_VALUE_PATTERNS) {
    text = text.replace(rule.re, (...args) => {
      redactedCount += 1;
      return rule.replace(...(args as string[]));
    });
  }

  let truncated = false;
  if (text.length > MAX_TEXT_ATTACHMENT_CHARS) {
    text = text.slice(0, MAX_TEXT_ATTACHMENT_CHARS);
    truncated = true;
  }

  return {
    sanitized: text,
    redactedCount,
    truncated,
    charCount: text.length,
    isBinary: false
  };
}
