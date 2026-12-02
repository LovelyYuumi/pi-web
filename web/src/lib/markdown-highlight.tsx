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

export function highlightCode(code: string, language: string): ComponentChildren {
  if (lowlight.registered(language)) {
    try {
      const root = lowlight.highlight(language, code);
      return hastToVNode(root.children as HastNode[], "hl");
    } catch {
      // Preserve the source text when the highlighter cannot parse this fence.
    }
  }
  return code;
}
