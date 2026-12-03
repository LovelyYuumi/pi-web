import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import type { WebPagePreviewResult, WebPreviewNode } from "../shared/types.js";

const MAX_RESPONSE_BYTES = 1_500_000;
const MAX_PREVIEW_CHARS = 32_000;
const TIMEOUT_MS = 10_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const READER_TAGS = new Set([
  "p", "h2", "h3", "h4", "ul", "ol", "li", "blockquote", "pre", "code", "strong", "em", "a", "br", "hr",
  "table", "thead", "tbody", "tr", "td", "th"
]);
const OMIT_TAGS = new Set(["script", "style", "template", "form", "iframe", "svg", "object", "noscript", "img"]);
const NON_PUBLIC_HOST = /(?:^|\.)(?:localhost|local|internal|lan|test|invalid|example|onion|home\.arpa)$/i;

const privateV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]
] as const) privateV4.addSubnet(network, prefix);

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const specialV6 = new BlockList();
for (const [network, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  specialV6.addSubnet(network, prefix, "ipv6");
}
const syntheticV4 = new BlockList();
syntheticV4.addSubnet("198.18.0.0", 15);

class BlockedPreview extends Error {}

export function isPublicPreviewAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !privateV4.check(address);
  return family === 6 && globalV6.check(address, "ipv6") && !specialV6.check(address, "ipv6");
}

/** Build a small set of reader nodes. No original HTML or executable attributes reach the frontend. */
function readerContent(body: HTMLElement, url: URL): { content: WebPreviewNode[]; limited: boolean } {
  let remainingText = MAX_PREVIEW_CHARS;
  let remainingNodes = 3000;
  let limited = false;
  function visit(nodes: NodeListOf<ChildNode>, depth: number): WebPreviewNode[] {
    const result: WebPreviewNode[] = [];
    for (const node of nodes) {
      if (remainingText < 1 || remainingNodes < 1 || depth > 32) {
        limited = true;
        break;
      }
      remainingNodes--;
      if (node.nodeType === 3) {
        const raw = node.textContent ?? "";
        result.push(raw.slice(0, remainingText));
        limited ||= raw.length > remainingText;
        remainingText -= raw.length;
        continue;
      }
      if (node.nodeType !== 1) continue;
      const element = node as Element;
      const name = element.localName;
      if (OMIT_TAGS.has(name)) continue;
      const children = visit(element.childNodes, depth + 1);
      const tag = ({ h1: "h2", h5: "h4", h6: "h4", b: "strong", i: "em" } as Record<string, string>)[name] ?? name;
      if (!READER_TAGS.has(tag)) {
        result.push(...children);
        continue;
      }
      let href;
      if (tag === "a") {
        try {
          const source = element.getAttribute("href");
          const link = source && new URL(source, url);
          if (link && link.href.length <= 4096 && /^https?:$/.test(link.protocol) && !link.username && !link.password) href = link.href;
        } catch {
          // Keep the readable label when the destination cannot be used.
        }
      }
      const anchor = element.getAttribute("id")?.slice(0, 180);
      result.push({ tag: tag as Exclude<WebPreviewNode, string>["tag"], children, ...(href && { href }), ...(anchor && { anchor }) });
    }
    return result;
  }
  return { content: visit(body.childNodes, 0), limited };
}

export function publicPreviewUrl(raw: unknown): URL | undefined {
  if (typeof raw !== "string" || raw.length > 4096 || /[\x00-\x1f\x7f]/.test(raw)) return;
  try {
    const target = new URL(raw);
    const host = target.hostname.replace(/\.$/, "");
    if ((target.protocol !== "https:" && target.protocol !== "http:") || target.port || target.username || target.password
      || !host.includes(".") || isIP(host) || NON_PUBLIC_HOST.test(host)) return;
    target.hash = "";
    return target;
  } catch {
    return;
  }
}

interface PinnedAddress { address: string; family: 4 | 6 }
interface PageResponse { status: number; location?: string; contentType: string; body: Buffer }

function download(target: URL, address: PinnedAddress, signal: AbortSignal, accept: string): Promise<PageResponse> {
  return new Promise((resolve, reject) => {
    const transport = target.protocol === "https:" ? https : http;
    const request = transport.get(target, {
      agent: false,
      family: address.family,
      signal,
      // Use the checked address for the socket and keep the original Host and TLS identity.
      lookup: (_host, _options, callback) => callback(null, address.address, address.family),
      headers: { Accept: accept, "Accept-Encoding": "identity", "User-Agent": "Pi Studio webpage preview" }
    }, (response) => {
      response.once("error", reject);
      const status = response.statusCode ?? 502;
      const contentType = response.headers["content-type"] ?? "";
      const location = response.headers.location;
      if (status < 200 || status >= 300) {
        response.destroy();
        resolve({ status, location, contentType, body: Buffer.alloc(0) });
        return;
      }
      const length = Number(response.headers["content-length"]);
      const encoding = response.headers["content-encoding"];
      if (length > MAX_RESPONSE_BYTES || (encoding && encoding !== "identity")) {
        response.destroy(new Error("Unexpected response size or encoding"));
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) response.destroy(new Error("Preview exceeds the response limit"));
        else chunks.push(chunk);
      });
      response.once("end", () => resolve({ status, contentType, body: Buffer.concat(chunks) }));
    });
    request.once("error", reject);
  });
}

async function resolvePublicAddress(hostname: string, signal: AbortSignal): Promise<PinnedAddress> {
  const results = await lookup(hostname, { all: true, verbatim: true });
  let addresses = results.map(({ address }) => address);
  if (addresses.length && addresses.every((address) => isIP(address) === 4 && syntheticV4.check(address))) {
    // Fake-IP proxies return placeholders instead of public addresses. Resolve only
    // the hostname using public DNS, then connect to an address verified above the proxy.
    const resolver = new URL("https://dns.google/resolve");
    resolver.searchParams.set("name", hostname);
    resolver.searchParams.set("type", "A");
    const { status, body } = await download(resolver, { address: "8.8.8.8", family: 4 }, signal, "application/dns-json");
    if (status !== 200) throw new Error("Public DNS lookup failed");
    const result = JSON.parse(body.toString("utf8")) as { Status?: number; Answer?: Array<{ type: number; data: string }> };
    addresses = result.Status === 0 && Array.isArray(result.Answer)
      ? result.Answer.filter((answer) => answer?.type === 1 && typeof answer.data === "string").map((answer) => answer.data)
      : [];
  }
  const address = addresses.find((candidate) => isIP(candidate) === 4) ?? addresses[0];
  if (!address || !addresses.every(isPublicPreviewAddress)) throw new BlockedPreview();
  return { address, family: isIP(address) === 4 ? 4 : 6 };
}

export function extractPageText(url: URL, contentType: string, body: Buffer): WebPagePreviewResult {
  const type = contentType.split(";", 1)[0]?.trim().toLowerCase();
  const html = type === "text/html" || type === "application/xhtml+xml";
  if (!html && type !== "text/plain" && type !== "text/markdown") return { status: "unavailable" };
  const charset = /\bcharset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
  let decoder: TextDecoder;
  try { decoder = new TextDecoder(charset ?? "utf-8"); } catch { decoder = new TextDecoder(); }
  let text = decoder.decode(body);
  let title = url.hostname;
  let reader: ReturnType<typeof readerContent> | undefined;
  if (html) {
    const { document } = parseHTML(text);
    const article = new Readability(document, { maxElemsToParse: 60_000 }).parse();
    if (!article?.content) return { status: "unavailable" };
    title = article.title?.trim() || title;

    // Extract text with paragraph breaks without serving the website's HTML.
    const reading = parseHTML(`<html><body>${article.content}</body></html>`).document;
    reader = readerContent(reading.body, url);
    for (const node of reading.querySelectorAll("p, h1, h2, h3, h4, h5, h6, pre, li, blockquote, tr, br")) {
      const whitespace = node.nextSibling;
      if (whitespace?.nodeType === 3 && !whitespace.textContent?.trim()) whitespace.textContent = "";
      node.after(reading.createTextNode(node.localName === "li" || node.localName === "br" ? "\n" : "\n\n"));
    }
    text = reading.body.textContent ?? article.textContent ?? "";
  }
  text = text.replace(/\r\n?/g, "\n").replace(/\n[\t \n]*\n/g, "\n\n").trim();
  if (!text) return { status: "unavailable" };
  return {
    status: "ready", url: url.href, title: title.slice(0, 240),
    text: text.slice(0, MAX_PREVIEW_CHARS), truncated: text.length > MAX_PREVIEW_CHARS || Boolean(reader?.limited),
    ...(reader?.content.length && { content: reader.content })
  };
}

export async function readWebPagePreview(raw: unknown, cancel: AbortSignal): Promise<WebPagePreviewResult> {
  let target = publicPreviewUrl(raw);
  if (!target) return { status: "blocked" };
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(TIMEOUT_MS)]);
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const address = await resolvePublicAddress(target.hostname, signal);
      signal.throwIfAborted();
      const result = await download(target, address, signal, "text/html, application/xhtml+xml, text/plain, text/markdown");
      if (REDIRECTS.has(result.status) && result.location) {
        target = publicPreviewUrl(new URL(result.location, target).href);
        if (!target) return { status: "blocked" };
        continue;
      }
      if (result.status !== 200) break;
      return extractPageText(target, result.contentType, result.body);
    }
  } catch (error) {
    if (error instanceof BlockedPreview) return { status: "blocked" };
  }
  return { status: "unavailable" };
}
