const NON_PUBLIC_HOST = /(?:^|\.)(?:localhost|local|internal|lan|test|invalid|example|onion|home\.arpa)$/i;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function isIpLiteralHostname(host: string): boolean {
  if (!host) return true;
  if (host.startsWith("[") || host.includes(":")) return true;
  if (IPV4_RE.test(host)) return true;
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return true;
  return false;
}

/**
 * Pure URL-level eligibility check shared between the browser UI (to decide whether
 * to show the optional Workbench Reader icon) and the server preview endpoint
 * (which additionally validates DNS resolution and resolved IP ranges).
 */
export function parsePublicPreviewCandidateUrl(raw: unknown): URL | undefined {
  if (typeof raw !== "string" || raw.length > 4096 || /[\x00-\x1f\x7f]/.test(raw)) return undefined;
  try {
    const target = new URL(raw);
    const host = target.hostname.replace(/\.$/, "");
    if (
      (target.protocol !== "https:" && target.protocol !== "http:") ||
      target.port ||
      target.username ||
      target.password ||
      !host.includes(".") ||
      isIpLiteralHostname(host) ||
      NON_PUBLIC_HOST.test(host)
    ) {
      return undefined;
    }
    target.hash = "";
    return target;
  } catch {
    return undefined;
  }
}

export function isPublicPreviewUrlCandidate(raw: unknown): boolean {
  return parsePublicPreviewCandidateUrl(raw) !== undefined;
}
