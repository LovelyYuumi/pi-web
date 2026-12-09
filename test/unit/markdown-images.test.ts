import { parseHTML } from "linkedom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, expect, it, vi } from "vitest";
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
