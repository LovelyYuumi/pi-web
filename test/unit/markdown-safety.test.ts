import { describe, expect, it } from "vitest";
import type { VNode } from "preact";
import { SafeMarkdown, isSafeHref } from "../../web/src/lib/markdown.js";

function serializeVNode(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") {
    return String(node).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  if (Array.isArray(node)) {
    return node.map(serializeVNode).join("");
  }
  if (typeof node === "object") {
    const v = node as VNode<Record<string, unknown>>;
    if (typeof v.type === "function") {
      return serializeVNode((v.type as (p: unknown) => unknown)(v.props));
    }
    const tag = String(v.type);
    const props = v.props || {};
    const attrs = Object.entries(props)
      .filter(([k, val]) => k !== "children" && k !== "key" && val !== undefined && val !== false)
      .map(([k, val]) => `${k}="${String(val).replace(/"/g, "&quot;")}"`)
      .join(" ");
    const open = attrs ? `<${tag} ${attrs}>` : `<${tag}>`;
    return `${open}${serializeVNode(props.children)}</${tag}>`;
  }
  return "";
}

describe("Markdown untrusted rendering safety", () => {
  it("blocks dangerous URL protocols", () => {
    expect(isSafeHref("https://example.com/docs")).toBe("https://example.com/docs");
    expect(isSafeHref("http://127.0.0.1:4721")).toBe("http://127.0.0.1:4721/");
    expect(isSafeHref("mailto:test@example.com")).toBe("mailto:test@example.com");
    expect(isSafeHref("javascript:alert(1)")).toBeNull();
    expect(isSafeHref("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(isSafeHref("//evil.example.com")).toBeNull();
    expect(isSafeHref("file:///etc/passwd")).toBeNull();
  });

  it("renders raw HTML tags and XSS payloads strictly as escaped literal text", () => {
    const html = serializeVNode(
      SafeMarkdown({
        text: [
          "正文开始",
          "<script>window.__xss=1</script>",
          '<img src="x" onerror="alert(1)">',
          "[点我](javascript:alert(1))",
          "[安全链接](https://example.com)"
        ].join("\n\n")
      })
    );

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("&lt;script&gt;window.__xss=1&lt;/script&gt;");
    expect(html).toContain('&lt;img src="x" onerror="alert(1)"&gt;');
    expect(html).toContain('href="https://example.com/"');
  });

  it("renders syntax-highlighted code blocks, accessible GFM tables, and GitHub callouts safely", () => {
    const html = serializeVNode(
      SafeMarkdown({
        text: [
          "> [!WARNING]\n> Careful with `<script>bad()</script>`",
          "",
          "| Col A | Num |",
          "| :--- | ---: |",
          "| ok | 42 |",
          "",
          "```ts",
          'const msg: string = "<script>x</script>";',
          "```"
        ].join("\n")
      })
    );

    expect(html).toContain('class="turn-markdown turn-answer"');
    expect(html).toContain('class="md-callout is-warning"');
    expect(html).toContain('class="md-table-wrap"');
    expect(html).toContain('role="region"');
    expect(html).toContain('class="md-code-block"');
    expect(html).toContain("hljs-keyword");
    expect(html).not.toContain("<script>");
  });
});
