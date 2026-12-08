import { describe, expect, it } from "vitest";
import type { VNode } from "preact";
import { marked } from "marked";
import { SafeMarkdown, isSafeHref } from "../../web/src/lib/markdown.js";
import { lexStreamingMarkdown, type MarkdownStream } from "../../web/src/lib/markdown-stream.js";
import { inlineFileAnswerLink, workspaceAnswerLink } from "../../web/src/lib/answer-links.js";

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
    expect(workspaceAnswerLink("Makefile:12")).toEqual({ type: "file", path: "Makefile", line: 12 });
    expect(workspaceAnswerLink("Dockerfile:4")).toEqual({ type: "file", path: "Dockerfile", line: 4 });
    expect(workspaceAnswerLink("javascript:1")).toBeUndefined();
    expect(workspaceAnswerLink("data:1")).toBeUndefined();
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

  it("opens inline absolute local file references in the workbench", () => {
    const text = "文件 `/tmp/简报 #1.md`、`~/Downloads/IMG_9648.HEIC`，命令 `open /tmp/notes.md`。";
    const html = serializeVNode(SafeMarkdown({ text, onOpenLink: () => {} }));
    expect(html.match(/<button /g) ?? []).toHaveLength(2);
    expect(inlineFileAnswerLink("/tmp/简报 #1.md")).toMatchObject({ path: "/tmp/简报 #1.md" });
    expect(inlineFileAnswerLink("C:\\My Repo\\notes.md:12")).toMatchObject({ path: "C:\\My Repo\\notes.md", line: 12 });
    expect(inlineFileAnswerLink("//remote/share/notes.md")).toBeUndefined();
    expect(inlineFileAnswerLink("git status")).toBeUndefined();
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

  it("preserves the six semantic heading levels in Markdown", () => {
    const depths = [1, 2, 3, 4, 5, 6];
    const text = depths.map(depth => `${"#".repeat(depth)} Heading ${depth}`).join("\n\n");
    const html = serializeVNode(SafeMarkdown({ text }));
    for (const depth of depths) {
      expect(html).toContain(`<h${depth}>Heading ${depth}</h${depth}>`);
    }
  });

  it("shows an unfinished link as text only while it is streaming", () => {
    const text = "正文 **重点** [使用指南](https://example.com/gui";
    const pending = serializeVNode(SafeMarkdown({ text, streaming: true }));
    expect(pending).toContain('<strong>重点</strong> <span class="md-streaming-tail">使用指南</span>');
    expect(pending).not.toContain("https://example.com/gui");
    const completed = serializeVNode(SafeMarkdown({ text: text + "de)", streaming: true }));
    expect(completed).toContain('href="https://example.com/guide"');
    expect(completed).not.toContain("md-streaming-tail");
    expect(serializeVNode(SafeMarkdown({ text }))).toContain("[使用指南](");

    for (const literal of ["`[示例](https://example.com`", "\\[转义](https://example.com", "![图](https://example.com"]) {
      expect(serializeVNode(SafeMarkdown({ text: literal, streaming: true }))).not.toContain("md-streaming-tail");
    }
  });
  it("keeps partial destinations hidden inside lists, headings and quotes", () => {
    for (const prefix of ["- See ", "> See ", "### See ", "> [!NOTE]\n> See ", "- First\n  - See "]) {
      const text = prefix + "[**docs**](https://example.co?";
      const pending = serializeVNode(SafeMarkdown({ text, streaming: true }));
      expect(pending).toContain('<span class="md-streaming-tail">docs</span>');
      expect(pending).not.toContain('href=');
      expect(serializeVNode(SafeMarkdown({ text: text + "x=1)", streaming: true })))
        .toContain('href="https://example.co/?x=1"');
    }
  });

});

describe("streaming Markdown block reuse", () => {
  const fullTokens = (text: string) => [...marked.lexer(text, { gfm: true, breaks: true })];
  const prose = "First paragraph with [note][ref] and **style**.\n\nA second paragraph.\n\n";

  it("reuses completed paragraphs and keeps the token keys of the changing tail", () => {
    const first = lexStreamingMarkdown(prose + "A third paragraph");
    const next = lexStreamingMarkdown(first.text + " with `code`.", first);
    expect(next.reusedCount).toBe(4);
    expect(next.tokens[0]).toBe(first.tokens[0]);
    expect([...next.tokens]).toEqual(fullTokens(next.text));
  });

  it("matches the full lexer as syntax arrives one character at a time", () => {
    const examples = [
      "Heading\n=======\n\n- first\n\n- next\n  - nested\n\nAfter the list.\n\nTail",
      "| key | value |\n| --- | --- |\n| one | two |\n\nAfter the table.\n\nTail",
      "```ts\nconst val = 20;\n\nconst other = 21;\n```\n\nAfter the fence.\n\nTail",
      "> [!TIP]\n> Tip text\n\n    indented source\n\nAfter a code block.\n\nTail",
      "See the links.\n\n[ref]: /docs.md\n\nLinks defined at the end.",
      "A <pre> literal across\n\nparagraphs &amp; HTML</pre>\n\nTail",
      "Windows\r\n\r\nNewlines\n\nTrailing whitespace\n \n\nTail"
    ];
    for (const sample of examples) {
      const text = prose + sample;
      let previous: MarkdownStream | undefined;
      for (let end = 1; end <= text.length; end++) {
        const chunk = text.slice(0, end);
        previous = lexStreamingMarkdown(chunk, previous);
        expect([...previous.tokens], chunk).toEqual(fullTokens(chunk));
      }
    }
  });

  it("invalidates a reused prefix on replacements and late reference definitions", () => {
    const initial = lexStreamingMarkdown(prose + "Answer\n\n[ref]");
    expect(initial.stableCount).toBeGreaterThan(0);
    const defined = lexStreamingMarkdown(initial.text + ": https://example.test", initial);
    expect(defined.reusedCount).toBe(0);
    expect([...defined.tokens]).toEqual(fullTokens(defined.text));
    const corrected = lexStreamingMarkdown("Corrected.\n\n" + initial.text, initial);
    expect(corrected.reusedCount).toBe(0);
    expect([...corrected.tokens]).toEqual(fullTokens(corrected.text));
  });
});
