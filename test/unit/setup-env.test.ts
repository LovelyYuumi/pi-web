import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Guards the suite's isolation (see `test/setup-env.ts`): running the tests from
 * inside a Pi Studio session must not inherit guard or snapshot configuration.
 */
describe("test isolation", () => {
  it("clears every PI_STUDIO_* variable the extensions read", () => {
    const extensionsDir = join(import.meta.dirname, "..", "..", "extensions");

    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(mjs|js|cjs)$/.test(entry.name)) files.push(full);
      }
    };
    walk(extensionsDir);

    const referenced = new Set<string>();
    for (const file of files) {
      for (const match of readFileSync(file, "utf8").matchAll(/PI_STUDIO_[A-Z0-9_]+/g)) {
        referenced.add(match[0]);
      }
    }

    expect(referenced.size).toBeGreaterThan(0);
    for (const name of referenced) {
      expect(process.env[name], `${name} leaked from the caller's session`).toBeUndefined();
    }
  });
});