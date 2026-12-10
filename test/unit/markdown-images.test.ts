import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it, vi } from "vitest";
import { extractMarkdownGeneratedImageRefs, resolveGeneratedImageRef } from "../../src/shared/generated-images.js";
import { SafeMarkdown } from "../../web/src/lib/markdown.js";

const imageSource = { projectId: "abcdef", folderId: "secondary", relPath: "docs/README.md" };

function markdownRoot() {
  const { document, window } = parseHTML('<html><body><div id="app"></div></body></html>');
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", window);
  return { root: document.getElementById("app")!, window };
}

afterEach(() => vi.unstubAllGlobals());

it("renders a README's relative raster markup as an authenticated, lazy image with alt text on failure", () => {
  const { root, window } = markdownRoot();
  const text = '[![Workbench screenshot](<../images/Pi Studio.png>)](https://example.com)';
  const preview = (relPath: string) => act(() => render(h(SafeMarkdown, {
    text,
    imageSource: { ...imageSource, relPath }
  }), root));
  preview(imageSource.relPath);

  const img = root.querySelector("a img")!;
  expect(img).not.toBeNull();
  expect(img.getAttribute("alt")).toBe("Workbench screenshot");
  expect(img.getAttribute("loading")).toBe("lazy");
  const src = new URL(img.getAttribute("src")!, "http://127.0.0.1");
  expect(src.pathname).toBe("/api/projects/abcdef/markdown-image");
  expect(Object.fromEntries(src.searchParams)).toEqual({
    folderId: "secondary", relPath: "docs/README.md", href: "../images/Pi Studio.png"
  });
  act(() => img.dispatchEvent(new window.Event("error")));
  expect(root.querySelector("img")).toBeNull();
  expect(root.querySelector("a .md-img-alt")?.textContent).toContain("Workbench screenshot");
  preview("docs/Other.md");
  expect(root.querySelector("img")).not.toBeNull();
});

it("does not create image requests from chat or external Markdown, raw HTML, or unsafe destinations", () => {
  const { root } = markdownRoot();
  const relative = "![Local](docs/images/workbench.jpg)";
  act(() => render(h(SafeMarkdown, { text: relative }), root));
  expect(root.querySelector("img")).toBeNull();
  expect(root.querySelector(".md-img-alt")?.textContent).toContain("Local");

  const blocked = [
    "https://example.com/track.png", "//example.com/track.png", "/images/workbench.jpg",
    "data:image/png;base64,AAAA", "C:/images/workbench.jpg", "~/images/workbench.jpg",
    "%2fimages/workbench.jpg", "https%3a//example.com/track.png", "%5c%5cserver/track.png",
    "bad%00name.png", "bad%zz.png", "./diagram.svg", "./image.png?x=1"
  ];
  const text = blocked.map((href, i) => `![Blocked ${i}](${href})`).join("\n\n") +
    '\n\n<img src="./raw.png" onerror="alert(1)">';
  act(() => render(h(SafeMarkdown, { text, imageSource }), root));
  expect(root.querySelector("img")).toBeNull();
  expect(root.querySelectorAll(".md-img-alt")).toHaveLength(blocked.length);
  expect(root.textContent).toContain('<img src="./raw.png"');
});

it("renders whitelisted turn generated images inline in chat markdown and blocks non-whitelisted paths", () => {
  const { root } = markdownRoot();
  const imgA = ".pi-studio-images/622f8d55-693a-4cc9-a9ba-35907c8244ce.png";
  const imgB = ".pi-studio-images/306ff491-4ca4-4c44-bd7c-e9eeba29834b.png";
  const other = ".pi-studio-images/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.png";

  const md = [
    "**江南雨巷**",
    `![江南雨巷人像](${imgA})`,
    "",
    `![上海街头人像](./${imgB})`,
    "",
    `![未授权图](${other})`,
    "",
    "```markdown",
    `![代码块示例](${imgA})`,
    "```"
  ].join("\n");

  expect(extractMarkdownGeneratedImageRefs(md, [imgB, imgA])).toEqual([
    { path: imgA, alt: "江南雨巷人像" },
    { path: imgB, alt: "上海街头人像" }
  ]);
  expect(resolveGeneratedImageRef(`/Users/me/proj/${imgA}`, new Set([imgA]))).toBe(imgA);
  expect(resolveGeneratedImageRef("../secret.png", new Set([imgA]))).toBeUndefined();

  const renderedCalls: Array<{ path: string; alt: string; block: boolean }> = [];
  act(() =>
    render(
      h(SafeMarkdown, {
        text: md,
        generatedImages: {
          allowedPaths: new Set([imgA, imgB]),
          renderImage: (path, alt, key, block) => {
            renderedCalls.push({ path, alt, block });
            return h("span", { key, class: "mock-gen-img", "data-path": path, "data-block": String(block) }, alt);
          }
        }
      }),
      root
    )
  );

  expect(renderedCalls).toEqual([
    { path: imgA, alt: "江南雨巷人像", block: false },
    { path: imgB, alt: "上海街头人像", block: true }
  ]);
  expect(root.querySelectorAll(".mock-gen-img")).toHaveLength(2);
  // Standalone generated image paragraph renders inside a block gallery wrapper instead of <p>
  expect(root.querySelector(".generated-images.is-inline.is-single .mock-gen-img")?.getAttribute("data-path")).toBe(imgB);
  // Non-whitelisted image still falls back to safe alt text
  expect(root.querySelector(".md-img-alt")?.textContent).toContain("未授权图");
});
