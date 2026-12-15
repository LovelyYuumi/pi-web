import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { VNode } from "preact";
import { marked } from "marked";
import { extractMarkdownWorkspaceImages, SafeMarkdown, isSafeHref } from "../../web/src/lib/markdown.js";
import { lexStreamingMarkdown, type MarkdownStream } from "../../web/src/lib/markdown-stream.js";
import { inlineFileAnswerLink, workspaceAnswerLink } from "../../web/src/lib/answer-links.js";
import {
  absoluteChatImagePath,
  extractMarkdownWorkspaceImageRefs,
  normalizeWorkspaceImageRelPath,
  workspaceChatImagePath
} from "../../src/shared/markdown-image.js";
import { readWorkspaceChatImage } from "../../src/server/markdown-image-preview.js";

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
      text: "[File](CHANGELOG.md:12) · [Docs](https://docs.python.org/3/) · [Local](http://localhost:3000/app) · [LAN](http://192.168.1.10/app) · [Port](https://docs.python.org:8443/3/) · [Internal](http://app.internal/docs) · [Blocked](javascript:alert(1))",
      onOpenLink: () => {}
    }));
    expect(html).toContain('class="md-workbench-link"');
    expect(html).toContain('href="https://docs.python.org/3/"');
    expect(html).toContain('class="md-link-reader-btn"');
    expect(html).toContain('href="http://localhost:3000/app"');
    // Only standard public default-port URLs get a reader-mode preview button; loopback, private IPs, internal hosts, and non-default ports open directly in browser only.
    expect(html.match(/md-link-reader-btn/g) ?? []).toHaveLength(1);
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

  it("parses local file URLs and drive paths once, independent of browser OS", () => {
    expect(absoluteChatImagePath("file:///tmp/a%20%23%2520.png")).toBe("/tmp/a #%20.png");
    expect(absoluteChatImagePath("file://localhost/Users/me/图.jpg")).toBe("/Users/me/图.jpg");
    expect(absoluteChatImagePath("file:///C:/workspace/test.JPG")).toBe("C:/workspace/test.JPG");
    expect(absoluteChatImagePath("C:\\repo\\test.webp")).toBe("C:/repo/test.webp");
    for (const href of ["//evil.test/track.png", "file://server/test.png", "file:////evil.test/p.png",
      "https://example.com/a.png", "file:///tmp/%2e%2e/a.png", "/tmp/../s.png", "C:/../s.png",
      "file:///tmp/no.svg", "/tmp/t%00st.png", "/tmp/a.png?key=123", "/tmp/bad%xx.png", "/tmp/foo%5Cbar.png"]) {
      expect(absoluteChatImagePath(href), href).toBeNull();
    }
  });

  it("uses the same chat image destinations for plain links, Markdown images and gallery items", () => {
    const text = [
      "[查看天管理](file:///tmp/xxx.png)", "", "![重复](/tmp/xxx.png)", "",
      "正文 [图二](shot%202.jpg)", "", "[外部](https://example.org/a.png)", "",
      "`[代码](skip.png)`", "", "[文档](notes.md)"
    ].join("\n");
    const resolvePath = (href: string) => absoluteChatImagePath(href) ?? workspaceChatImagePath(href);
    expect(extractMarkdownWorkspaceImages(text, undefined, resolvePath)).toEqual([
      { path: "/tmp/xxx.png", alt: "查看天管理" }, { path: "shot 2.jpg", alt: "图二" }
    ]);
    const rendered: string[] = [];
    const html = serializeVNode(SafeMarkdown({ text, workspaceImages: {
      resolvePath, renderImage: (path, alt) => { rendered.push(path); return alt; }
    }}));
    expect(rendered).toEqual(["/tmp/xxx.png", "/tmp/xxx.png", "shot 2.jpg"]);
    expect(html).toContain('href="https://example.org/a.png"');
    expect(html).not.toContain("file://");
  });

  it("renders workspace-relative raster chat screenshots inline while blocking external, traversal, and SVG images", async () => {
    expect(workspaceChatImagePath("artifacts/verify/annotated-01-menu-and-list.png")).toBe(
      "artifacts/verify/annotated-01-menu-and-list.png"
    );
    expect(workspaceChatImagePath("./artifacts/verify/annotated-01.webp")).toBe("artifacts/verify/annotated-01.webp");
    expect(workspaceChatImagePath("https://evil.example/a.png")).toBeNull();
    expect(workspaceChatImagePath("../secret.png")).toBeNull();
    expect(workspaceChatImagePath("/etc/passwd.png")).toBeNull();
    expect(workspaceChatImagePath("artifacts/verify/xss.svg")).toBeNull();
    expect(workspaceChatImagePath("artifacts/verify/a.png?token=1")).toBeNull();

    const md = [
      "![左侧4组菜单与编辑后列表回显](artifacts/verify/annotated-01-menu-and-list.png)",
      "",
      "![外链图片](https://evil.example/track.png)",
      "",
      "![越界图片](../escape.png)",
      "",
      "![SVG](artifacts/verify/diagram.svg)"
    ].join("\n");

    expect(extractMarkdownWorkspaceImageRefs(md)).toEqual([
      { path: "artifacts/verify/annotated-01-menu-and-list.png", alt: "左侧4组菜单与编辑后列表回显" }
    ]);

    const rendered: Array<{ path: string; alt: string; block: boolean }> = [];
    const html = serializeVNode(
      SafeMarkdown({
        text: md,
        workspaceImages: {
          renderImage: (imgPath, alt, key, block) => {
            rendered.push({ path: imgPath, alt, block });
            return { type: "img", props: { src: `/api/sessions/s1/workspace-image?path=${imgPath}`, alt }, key } as unknown as VNode;
          }
        }
      })
    );
    expect(rendered).toEqual([
      { path: "artifacts/verify/annotated-01-menu-and-list.png", alt: "左侧4组菜单与编辑后列表回显", block: true }
    ]);
    expect(html).toContain('class="generated-images is-inline is-single"');
    expect(html).toContain("/api/sessions/s1/workspace-image?path=artifacts/verify/annotated-01-menu-and-list.png");
    expect(html).not.toContain("evil.example");
    expect(html).toContain("[图片: 外链图片]");
    expect(html).toContain("[图片: 越界图片]");
    expect(html).toContain("[图片: SVG]");

    // Server reader verifies confinement and PNG magic-byte signature
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-chat-img-"));
    try {
      const verifyDir = path.join(tmpDir, "artifacts", "verify");
      fs.mkdirSync(verifyDir, { recursive: true });
      const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
      fs.writeFileSync(path.join(verifyDir, "ok.png"), validPng);
      fs.writeFileSync(path.join(verifyDir, "fake.png"), "not actually a png", "utf8");
      const realRoot = fs.realpathSync(tmpDir);
      const loaded = await readWorkspaceChatImage(realRoot, "artifacts/verify/ok.png");
      expect(loaded?.mime).toBe("image/png");
      expect(loaded?.bytes.equals(validPng)).toBe(true);
      expect(await readWorkspaceChatImage(realRoot, "artifacts/verify/fake.png")).toBeUndefined();
      await expect(readWorkspaceChatImage(realRoot, "../outside.png")).rejects.toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("handles # and % filenames without double-decoding, supports reference-style images, and skips indented code blocks", async () => {
    expect(workspaceChatImagePath("artifacts/shot%231.png")).toBe("artifacts/shot#1.png");
    expect(workspaceChatImagePath("artifacts/rate%2550.png")).toBe("artifacts/rate%50.png");
    expect(normalizeWorkspaceImageRelPath("artifacts/shot#1.png")).toBe("artifacts/shot#1.png");
    expect(normalizeWorkspaceImageRelPath("artifacts/rate%50.png")).toBe("artifacts/rate%50.png");
    expect(normalizeWorkspaceImageRelPath("../escape.png")).toBeNull();

    const md = [
      "Reference image: ![ref shot][r1]",
      "",
      "    ![indented code](artifacts/skip-indented.png)",
      "",
      "```md",
      "![fenced code](artifacts/skip-fenced.png)",
      "```",
      "",
      "[r1]: artifacts/verify/shot%231.png"
    ].join("\n");
    expect(extractMarkdownWorkspaceImages(md)).toEqual([
      { path: "artifacts/verify/shot#1.png", alt: "ref shot" }
    ]);

    // Server reader rejects parent-directory symlinks even when pointing inside the workspace
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-chat-sym-"));
    try {
      const realRoot = fs.realpathSync(tmpDir);
      const realDir = path.join(realRoot, "real");
      fs.mkdirSync(realDir, { recursive: true });
      const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
      fs.writeFileSync(path.join(realDir, "shot#1.png"), validPng);
      const loaded = await readWorkspaceChatImage(realRoot, "real/shot#1.png");
      expect(loaded?.mime).toBe("image/png");
      fs.symlinkSync(realDir, path.join(realRoot, "linkdir"));
      await expect(readWorkspaceChatImage(realRoot, "linkdir/shot#1.png")).rejects.toThrow();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

});

describe("Chinese Markdown emphasis boundaries", () => {
  const reply = "- **功能与稳定性：**修复了部分 Codex 问题。\n- **发布校验：**四处版本号必须一致。";
  const render = (text: string) => serializeVNode(SafeMarkdown({ text }));

  it("keeps the colon in each bold label and leaves the following list text plain", () => {
    const html = render(reply);
    expect(html).toContain("<strong>功能与稳定性：</strong>修复了部分 Codex");
    expect(html).toContain("<strong>发布校验：</strong>四处版本号");
    expect(html).not.toContain("**");
  });

  it("separates adjacent labels, nested formatting and later bold text without inserting spaces", () => {
    expect(render("**说明：**修复了**问题**，**版本：**v1.0")).toContain(
      "<strong>说明：</strong>修复了<strong>问题</strong>，<strong>版本：</strong>v1.0"
    );
    expect(render("请**「确认」**后继续，**进度（测试）**已更新")).toContain(
      "请<strong>「确认」</strong>后继续，<strong>进度（测试）</strong>已更新"
    );
    expect(render("**发布 *校验*：**四处")).toContain("<strong>发布 <em>校验</em>：</strong>四处");
    expect(render("**提示:**通过")).toContain("<strong>提示:</strong>通过");
  });

  it("also renders tables, quotes, callouts and formatted links", () => {
    for (const text of ["| 进度 |\n| --- |\n| **结论：**通过 |", "> **结论：**通过",
      "> [!NOTE]\n> **结论：**通过", "[**结论：**通过](https://example.com)"]) {
      expect(render(text), text).toContain("<strong>结论：</strong>通过");
    }
  });

  it("leaves code, escapes, malformed delimiters, regular GFM and link destinations intact", () => {
    const literal = "**提示：**示例";
    const code = render("`" + literal + "`\n\n```md\n" + literal + "\n```");
    expect(code).not.toContain("<strong>");
    expect(code).toContain(literal);
    expect(render("\\*\\*提示：\\*\\*示例")).toContain(literal);
    expect(render("**提示：未完成")).toContain("**提示：未完成");
    expect(render("**提示： **示例")).toContain("**提示： **示例");
    expect(render("**Label:**example")).toContain("**Label:**example");
    expect(render("**提示：**[链接](javascript:alert(1))")).not.toContain("href=");
    expect(render("**示例 `：**内容` 标签：**正文")).toContain("：**内容</code> 标签：</strong>正文");
    expect(render("[示例](https://example.com/**提示：**示例)")).not.toContain("<strong>");
  });

  it("uses the same source offsets in character-by-character streaming and settled replies", () => {
    const intro = "已经完成。\n\n";
    let state = lexStreamingMarkdown(intro + "- ");
    for (const char of reply.slice(2)) {
      state = lexStreamingMarkdown(state.text + char, state);
      expect([...state.tokens]).toEqual([...lexStreamingMarkdown(state.text).tokens]);
      // Marked normalizes trailing list whitespace. Only the stable prefix is reused by offset.
      expect(state.tokens.slice(0, state.stableCount).map(t => t.raw).join("")).toBe(state.text.slice(0, state.stableOffset));
    }
    expect(state.tokens.map(t => t.raw).join("")).toBe(intro + reply);
    expect(state.reusedCount).toBeGreaterThan(0);
    expect(JSON.stringify(state.tokens)).toContain('"type":"strong"');
    expect(render(state.text)).toContain("<strong>发布校验：</strong>四处");
  });
});

describe("Markdown boundaries in mixed-language answers", () => {
  const render = (text: string, streaming = false) => serializeVNode(SafeMarkdown({ text, streaming }));

  it("keeps formatting around code, links, italic and combined emphasis next to Chinese", () => {
    expect(render("运行**`piw`**后，*提示：*成功")).toContain(
      '运行<strong><code class="md-inline-code">piw</code></strong>后，<em>提示：</em>成功'
    );
    expect(render("**[说明](https://example.com)**见下文")).toContain("</a></strong>见下文");
    expect(render("***发布：***四处")).toContain("<em><strong>发布：</strong></em>四处");
    expect(render("**操作 (macOS)**完成")).toContain("<strong>操作 (macOS)</strong>完成");
    expect(render("**说明：**第一项，**版本：**v2")).toContain("<strong>说明：</strong>第一项，<strong>版本：</strong>v2");
    expect(render("a_b_c · 3 * 4 * 5 · **Label:**example")).toContain("a_b_c · 3 * 4 * 5 · **Label:**example");
  });

  it("stops bare URLs at Chinese sentence boundaries while retaining explicit destinations", () => {
    const html = render("参考（https://example.org/docs），详情见 https://example.org/wiki/A_(B)，然后继续。");
    expect(html).toContain('href="https://example.org/docs"');
    expect(html).toContain("</a>），详情见");
    expect(html).toContain('href="https://example.org/wiki/A_(B)"');
    expect(html).toContain("</a>，然后继续。");
    for (const text of ["[资料](https://example.org/章节，续)", "<https://example.org/章节，续>"]) {
      expect(render(text)).toContain('href="https://example.org/' + encodeURIComponent("章节，续") + '"');
    }
    expect(render("https://example.org/资料（草稿）。")).toContain('href="https://example.org/' + encodeURIComponent("资料（草稿）") + '"');
  });

  it("preserves reference links in callouts without converting adjacent text to a callout", () => {
    const html = render("> [!TIP]\n> **文档：**请看 [指南][guide]\n\n[guide]: https://example.org/docs");
    expect(html).toContain('class="md-callout is-tip"');
    expect(html).toContain('href="https://example.org/docs"');
    expect(html).toContain("<strong>文档：</strong>请看");
    expect(render("> [!NOTE]book")).not.toContain("md-callout");
  });

  it("decodes text entities exactly once, keeps literal code and validates decoded link targets", () => {
    const html = render("AT&amp;T &lt;img&gt; &#x4F60; &amp;lt; `&amp;` [A&amp;B](https://example.org/?x=1&amp;y=2)");
    expect(html).toContain('AT&amp;T &lt;img&gt; 你 &amp;lt; <code class="md-inline-code">&amp;amp;</code>');
    expect(html).toContain('href="https://example.org/?x=1&y=2"');
    expect(html).not.toContain("<img");
    const unsafe = serializeVNode(SafeMarkdown({text:"[bad](javascript&colon;alert(1))",onOpenLink:()=>{}}));
    expect(unsafe).not.toMatch(/href=|md-workbench-link/);
  });

  it("renders a plain table line break while keeping HTML attributes and code literal", () => {
    const html = render("| 说明 |\n| --- |\n| 第一行<br/>第二行 <br class=x> `<br>` |");
    expect(html).toContain("第一行<br></br>第二行 &lt;br class=x&gt;");
    expect(html).toContain('class="md-inline-code">&lt;br&gt;</code>');
  });

  it("waits for balanced parentheses before exposing a partial Markdown URL", () => {
    const prefix = "查看[文档](https://example.org/wiki/Page_(draft";
    for (const unfinished of [prefix, prefix + ")"]) {
      const html = render(unfinished, true);
      expect(html).toContain('class="md-streaming-tail">文档');
      expect(html).not.toContain("href=");
    }
    expect(render("| 文档 |\n| --- |\n| " + prefix, true)).toContain('class="md-streaming-tail">文档');
    expect(render("[**A&amp;B**](https://example.org/wiki/Page_(draft)", true))
      .toContain('class="md-streaming-tail">A&amp;B</span>');
    expect(render(prefix + "))", true)).toContain('href="https://example.org/wiki/Page_(draft)"');
    expect(render(prefix + ")) 正文", true)).toContain("</a> 正文");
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
