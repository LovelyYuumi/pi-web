import { describe, expect, it } from "vitest";
import type { VNode } from "preact";
import { SafeMarkdown, isSafeHref } from "../../web/src/lib/markdown.js";
import { workspaceAnswerLink } from "../../web/src/lib/answer-links.js";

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

  it("routes answer file links with line numbers into a button while retaining web anchors", () => {
    const html = serializeVNode(SafeMarkdown({
      text: "[File](CHANGELOG.md:12) · [Docs](https://example.com/docs) · [Blocked](javascript:alert(1))",
      onOpenLink: () => {}
    }));
    expect(html).toContain('class="md-workbench-link"');
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).not.toContain('href="javascript:');
    expect(workspaceAnswerLink("CHANGELOG.md:12")).toEqual({ type: "file", path: "CHANGELOG.md", line: 12 });
    expect(workspaceAnswerLink("./docs/Foo%20Bar.md#L7-L10")).toEqual({ type: "file", path: "./docs/Foo Bar.md", line: 7 });
    expect(workspaceAnswerLink("file:///C:/My%20Repo/a.ts#L4")).toEqual({ type: "file", path: "C:/My Repo/a.ts", line: 4 });
    expect(workspaceAnswerLink("file://external-host/share/file.ts")).toBeUndefined();
    expect(workspaceAnswerLink("javascript%3Aalert(1)")).toBeUndefined();
  });

  it("makes inline generated-image paths openable while preserving ordinary inline code", () => {
    const image = ".pi-studio-images/84ba8b6a-9b48-4926-8196-8f3a94100700.png";
    const paths = [image, `/Users/example/Project #1/${image}`, `C:\\My Repo\\${image.replaceAll("/", "\\")}`];
    const text = paths.map((path) => `文件 \`${path}\``).join("\n\n") +
      `\n\n\`https://example.com/${image}\` · \`git status\` · \`ls /tmp/${image}\``;
    const html = serializeVNode(SafeMarkdown({ text, onOpenLink: () => {} }));
    expect(html.match(/<button /g) ?? []).toHaveLength(paths.length);
    expect(html).toContain(`<code class="md-inline-code">https://example.com/${image}</code>`);
    expect(html).toContain('<code class="md-inline-code">git status</code>');
    expect(serializeVNode(SafeMarkdown({ text }))).not.toContain("<button ");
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
