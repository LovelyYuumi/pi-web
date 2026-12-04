import { describe, expect, it } from "vitest";
import {
  clampLightboxPan,
  clampLightboxScale,
  computeFitScale,
  dataUrlToBlob,
  extensionFromMimeType,
  nextZoomStep,
  parseDataUrl,
  resolveDownloadFilename
} from "../../web/src/lib/image-lightbox.js";

describe("image-lightbox helpers", () => {
  it("maps MIME types to extensions with safe defaults", () => {
    expect(extensionFromMimeType("image/png")).toBe("png");
    expect(extensionFromMimeType("image/jpeg; charset=utf-8")).toBe("jpg");
    expect(extensionFromMimeType("image/jpg")).toBe("jpg");
    expect(extensionFromMimeType("image/webp")).toBe("webp");
    expect(extensionFromMimeType("image/svg+xml")).toBe("svg");
    expect(extensionFromMimeType("image/avif")).toBe("avif");
    expect(extensionFromMimeType("application/octet-stream")).toBe("png");
    expect(extensionFromMimeType(undefined)).toBe("png");
  });

  it("parses valid base64 data URLs and rejects invalid inputs", () => {
    expect(parseDataUrl("https://example.com/a.png")).toBeNull();
    expect(parseDataUrl("data:image/png,raw-not-base64")).toBeNull();
    expect(parseDataUrl("data:image/png;base64,")).toBeNull();
    expect(parseDataUrl("data:image/WebP;base64, UklG\nRg== ")).toEqual({
      mimeType: "image/webp",
      base64: "UklGRg=="
    });
  });

  it("decodes base64 data URLs into binary Blobs without fetch()", async () => {
    const payload = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const b64 = Buffer.from(payload).toString("base64");
    const blob = dataUrlToBlob(`data:image/png;base64,${b64}`);
    expect(blob).not.toBeNull();
    expect(blob!.type).toBe("image/png");
    expect(new Uint8Array(await blob!.arrayBuffer())).toEqual(payload);
    expect(dataUrlToBlob("data:image/png;base64,%%%")).toBeNull();
  });

  it("resolves sanitized download filenames with fallback MIME extensions", () => {
    expect(resolveDownloadFilename({
      src: "data:image/jpeg;base64,AA==",
      alt: "shot",
      filename: "dir/my<shot>:1"
    }, 0)).toBe("my_shot__1.jpg");

    expect(resolveDownloadFilename({
      src: "/api/sessions/s1/generated-image?path=out.png",
      alt: "gen",
      workspacePath: ".pi-studio-images/demo-01.png"
    }, 0)).toBe("demo-01.png");

    expect(resolveDownloadFilename({
      src: "data:image/webp;base64,AA==",
      alt: "attachment"
    }, 2)).toBe("image-3.webp");
  });

  it("clamps zoom scale and moves cleanly across discrete zoom steps", () => {
    expect(clampLightboxScale(0.1)).toBe(0.25);
    expect(clampLightboxScale(8)).toBe(5);
    expect(clampLightboxScale(1.234)).toBe(1.23);
    expect(clampLightboxScale(Number.NaN)).toBe(1);

    expect(nextZoomStep(0.82, "in")).toBe(1);
    expect(nextZoomStep(1.0, "in")).toBe(1.25);
    expect(nextZoomStep(5.0, "in")).toBe(5);
    expect(nextZoomStep(1.0, "out")).toBe(0.75);
    expect(nextZoomStep(0.25, "out")).toBe(0.25);
  });

  it("computes fit scale capped at 1 and clamps pan offsets per axis", () => {
    expect(computeFitScale(400, 300, 1000, 800, 32)).toBe(1);
    expect(computeFitScale(2000, 1000, 1032, 832, 32)).toBe(0.5);
    expect(computeFitScale(0, 100, 1000, 800)).toBe(1);

    expect(clampLightboxPan(80, -60, 600, 400, 1000, 800)).toEqual({ x: 0, y: 0 });
    expect(clampLightboxPan(260, -260, 1400, 1000, 1000, 800)).toEqual({ x: 200, y: -100 });
  });
});
