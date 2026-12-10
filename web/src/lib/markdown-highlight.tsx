import { common, createLowlight } from "lowlight";
import type { ComponentChildren } from "preact";

const lowlight = createLowlight(common);

interface HastText {
  type: "text";
  value: string;
}

interface HastElement {
  type: "element";
  tagName: string;
  properties?: { className?: string[] };
  children?: HastNode[];
}

type HastNode = HastText | HastElement | { type: string; value?: string; children?: HastNode[] };

function hastToVNode(nodes: HastNode[] | undefined, keyPrefix: string): ComponentChildren {
  if (!nodes || nodes.length === 0) return null;
  return nodes.map((node, i) => {
    const key = `${keyPrefix}-${i}`;
    if (node.type === "text") {
      return (node as HastText).value;
    }
    if (node.type === "element") {
      const el = node as HastElement;
      const classes = Array.isArray(el.properties?.className)
        ? el.properties!.className.filter((c) => typeof c === "string" && /^hljs-[a-z0-9_-]+$/i.test(c)).join(" ")
        : "";
      return (
        <span key={key} class={classes || undefined}>
          {hastToVNode(el.children, key)}
        </span>
      );
    }
    return "children" in node && Array.isArray(node.children) ? hastToVNode(node.children, key) : null;
  });
}

// Cache pure HAST trees (never Preact VNodes, which hold `_dom` references to mounted/detached DOM nodes).
const MAX_HIGHLIGHT_ENTRIES = 96;
const MAX_HIGHLIGHT_CHARS = 512 * 1024;
const highlightHastCache = new Map<string, { nodes: HastNode[]; weight: number }>();
let highlightCacheChars = 0;

export function highlightCode(code: string, language: string): ComponentChildren {
  if (lowlight.registered(language)) {
    const cacheKey = `${language}\0${code}`;
    const cached = highlightHastCache.get(cacheKey);
    if (cached !== undefined) {
      // Refresh LRU order
      highlightHastCache.delete(cacheKey);
      highlightHastCache.set(cacheKey, cached);
      return hastToVNode(cached.nodes, "hl");
    }
    try {
      const root = lowlight.highlight(language, code);
      const nodes = root.children as HastNode[];
      const weight = code.length;
      if (weight <= MAX_HIGHLIGHT_CHARS / 2) {
        while (
          highlightHastCache.size >= MAX_HIGHLIGHT_ENTRIES ||
          highlightCacheChars + weight > MAX_HIGHLIGHT_CHARS
        ) {
          const oldestKey = highlightHastCache.keys().next().value;
          if (oldestKey === undefined) break;
          const oldest = highlightHastCache.get(oldestKey);
          highlightCacheChars -= oldest?.weight ?? 0;
          highlightHastCache.delete(oldestKey);
        }
        highlightHastCache.set(cacheKey, { nodes, weight });
        highlightCacheChars += weight;
      }
      return hastToVNode(nodes, "hl");
    } catch {
      // Preserve the source text when the highlighter cannot parse this fence.
    }
  }
  return code;
}
