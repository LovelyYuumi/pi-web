import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(import.meta.dirname, "../..");

describe("extension packaging and build-fingerprint registration", () => {
  it("registers every top-level runtime extension in package.json#files and build-fingerprint.ts", () => {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")) as { files: string[] };
    const fingerprintSrc = readFileSync(resolve(ROOT, "src/server/build-fingerprint.ts"), "utf8");
    const runtimeExtensions = readdirSync(resolve(ROOT, "extensions"))
      .filter((name) => /\.(?:js|mjs)$/.test(name))
      .map((name) => `extensions/${name}`);

    expect(runtimeExtensions.length).toBeGreaterThan(0);
    for (const extPath of runtimeExtensions) {
      expect(pkg.files, `${extPath} missing from package.json#files`).toContain(extPath);
      expect(fingerprintSrc, `${extPath} missing from src/server/build-fingerprint.ts`).toContain(`"${extPath}"`);
    }
  });
});
