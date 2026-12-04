/**
 * Redacts common secret formats (PEM private keys, Bearer/Basic auth headers,
 * API keys, GitHub/Google/Slack tokens, and quoted/unquoted credential pairs)
 * before exporting, copying, downloading, or saving session transcripts/handoffs.
 */
export function redactExportSecrets(text: string): string {
  if (typeof text !== "string" || !text) return "";
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]")
    .replace(/\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]")
    .replace(/\b(?:sk-ant-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g, "[REDACTED_TOKEN]")
    .replace(/(["']?(?:api[_-]?key|x-api-key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|cookie|set-cookie|authorization|password|passwd|private[_-]?key)["']?\s*[:=]\s*["']?)(?:(?:Bearer|Basic)\s+)?([^\s"'`,;}\]\n]{6,})(["']?)/gi, "$1[REDACTED]$3");
}
