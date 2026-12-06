import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const runSetupProcessMock = vi.hoisted(() => vi.fn());
vi.mock("../../src/pi/setup-process.js", () => ({
  runSetupProcess: (...args: unknown[]) => runSetupProcessMock(...args)
}));

import { ImageGenerationManager } from "../../src/pi/image-generation.js";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("ImageGenerationManager caching and invalidation", () => {
  const dirs: string[] = [];

  afterEach(() => {
    runSetupProcessMock.mockReset();
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeMgr(): ImageGenerationManager {
    const dir = mkdtempSync(join(tmpdir(), "pi-img-mgr-"));
    dirs.push(dir);
    return new ImageGenerationManager("pi", dir, false);
  }

  it("prevents stale in-flight probes from poisoning cache after invalidateCache()", async () => {
    const firstStarted = deferred();
    const firstFinish = deferred<boolean>();
    let callCount = 0;

    runSetupProcessMock.mockImplementation((_f, _a, _cwd, _sig, opts: { onResultLine?: (line: string) => void }) => {
      callCount++;
      if (callCount === 1) {
        firstStarted.resolve();
        return firstFinish.promise;
      }
      opts.onResultLine?.(JSON.stringify({
        type: "pi_studio_image_catalog",
        automatic: "openai/gpt-image-1",
        models: [{ id: "openai/gpt-image-1", name: "GPT Image 1", provider: "openai" }]
      }));
      return Promise.resolve(true);
    });

    const mgr = makeMgr();
    const firstPromise = mgr.settings(false);
    await firstStarted.promise;

    mgr.invalidateCache();
    firstFinish.resolve(false);
    await firstPromise;

    const fresh = await mgr.settings(false);
    expect(fresh.status).toBe("ready");
    expect(fresh.models).toHaveLength(1);
    expect(callCount).toBe(2);
  });

  it("forces a new probe on refresh=true and hands superseded callers the newer ready result", async () => {
    const firstStarted = deferred();
    const firstFinish = deferred<boolean>();
    const secondStarted = deferred();
    const secondFinish = deferred<boolean>();
    let secondEmit!: (line: string) => void;
    let callCount = 0;

    runSetupProcessMock.mockImplementation((_f, _a, _cwd, _sig, opts: { onResultLine?: (line: string) => void }) => {
      callCount++;
      if (callCount === 1) {
        firstStarted.resolve();
        return firstFinish.promise;
      }
      secondEmit = opts.onResultLine!;
      secondStarted.resolve();
      return secondFinish.promise;
    });

    const mgr = makeMgr();
    const p1 = mgr.settings(false);
    await firstStarted.promise;

    const p2 = mgr.settings(true);
    await secondStarted.promise;

    // Resolve first AFTER second is active -> p1 waits for newer p2 instead of flashing unavailable.
    firstFinish.resolve(false);
    secondEmit(JSON.stringify({
      type: "pi_studio_image_catalog",
      automatic: "codex/image-generation",
      models: [{ id: "codex/image-generation", name: "Codex", provider: "codex" }]
    }));
    secondFinish.resolve(true);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r2.status).toBe("ready");
    expect(r1.status).toBe("ready");
    expect(callCount).toBe(2);
  });

  it("does not cache cancelled probes as unavailable", async () => {
    const firstStarted = deferred();
    let callCount = 0;

    runSetupProcessMock.mockImplementation((_f, _a, _cwd, signal: AbortSignal, opts: { onResultLine?: (line: string) => void }) => {
      callCount++;
      if (callCount === 1) {
        firstStarted.resolve();
        return new Promise<boolean>((resolve) => {
          signal.addEventListener("abort", () => resolve(false));
        });
      }
      opts.onResultLine?.(JSON.stringify({
        type: "pi_studio_image_catalog",
        automatic: "openai/gpt-image-1",
        models: [{ id: "openai/gpt-image-1", name: "GPT Image 1", provider: "openai" }]
      }));
      return Promise.resolve(true);
    });

    const mgr = makeMgr();
    const cancelledPromise = mgr.settings(false);
    await firstStarted.promise;
    mgr.cancel();
    const cancelledResult = await cancelledPromise;
    expect(cancelledResult.status).toBe("unavailable");

    const nextResult = await mgr.settings(false);
    expect(nextResult.status).toBe("ready");
    expect(callCount).toBe(2);
  });
});
