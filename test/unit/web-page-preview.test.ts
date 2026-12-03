import { describe, expect, it } from "vitest";
import { extractPageText, isPublicPreviewAddress, publicPreviewUrl } from "../../src/server/web-page-preview.js";

describe("Workbench webpage previews", () => {
  it("rejects private, credential-bearing and out-of-protocol URLs", () => {
    for (const url of [
      "http://127.1/", "https://[::ffff:127.0.0.1]/", "http://router.local/", "https://user:pass@example.com/",
      "http://example.com:8080/", "file:///etc/passwd", "https://localhost./"
    ]) expect(publicPreviewUrl(url), url).toBeUndefined();
    expect(publicPreviewUrl("https://example.com/a?item=2#title")?.href).toBe("https://example.com/a?item=2");
  });

  it("allows public addresses and rejects local, synthetic and embedded private IP addresses", () => {
    expect(isPublicPreviewAddress("8.8.8.8")).toBe(true);
    expect(isPublicPreviewAddress("2606:4700:4700::1111")).toBe(true);
    for (const address of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "198.18.0.2", "fe80::1", "fc00::1", "::ffff:10.0.0.1", "2002:7f00:1::1"]) {
      expect(isPublicPreviewAddress(address), address).toBe(false);
    }
  });

  it("extracts article text and leaves scripts, images and forms out of the result", () => {
    const url = new URL("https://example.com/a");
    const html = `<html><head><title>Preview fixture</title></head><body><article>
      <h1>Preview fixture</h1><p>The first paragraph contains a normal sentence with enough characters to be readable.</p>
      <p>The second paragraph is shown independently, so the preview is easy to scan. <a href="/docs/example" onclick="doNotRender()">Open the guide</a></p>
      <h2 id="details">Details</h2><pre><code>const sample = true;</code></pre>
      <script>doNotRender()</script><img src="https://example.com/private.png"><form action="https://example.com/submit"><input name="secret"></form>
      </article></body></html>`;
    const result = extractPageText(url, "text/html; charset=utf-8", Buffer.from(html));
    expect(result).toMatchObject({ status: "ready", title: "Preview fixture", url: url.href });
    if (result.status !== "ready") throw new Error("Missing preview");
    expect(result.text).toMatch(/readable\.\n\nThe second paragraph/);
    expect(result.text).not.toMatch(/doNotRender|private\.png|<form/);
    expect(JSON.stringify(result.content)).toContain('"href":"https://example.com/docs/example"');
    expect(JSON.stringify(result.content)).toContain('"tag":"pre"');
    expect(JSON.stringify(result.content)).not.toMatch(/doNotRender|onclick|private\.png/);
    expect(extractPageText(url, "image/svg+xml", Buffer.from("<svg></svg>"))).toEqual({ status: "unavailable" });
  });
});
