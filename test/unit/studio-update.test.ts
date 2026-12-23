import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_RELEASE_API, STUDIO_RELEASES_URL, type UpdateCheckResult } from "../../src/cli/update.js";
import { StudioUpdate } from "../../src/server/studio-update.js";

function releaseResult(currentVersion: string, newer: boolean): UpdateCheckResult {
  const latestVersion = newer ? currentVersion.replace(/\d+$/, (patch) => String(Number(patch) + 1)) : currentVersion;
  return {
    status: newer ? "update_available" : "up_to_date",
    currentVersion,
    latestVersion,
    release: {
      tagName: `v${latestVersion}`,
      version: latestVersion,
      htmlUrl: `${STUDIO_RELEASES_URL}/tag/v${latestVersion}`
    }
  };
}

afterEach(() => vi.useRealTimers());

it("finds a release on the next regular check after five minutes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const check = vi.fn(async (currentVersion: string) => releaseResult(currentVersion, false));
  const updater = new StudioUpdate({ offline: false, canRestart: true, check });

  const initial = await updater.status();
  expect(initial.state).toBe("current");
  expect(check).toHaveBeenCalledWith(initial.currentVersion, DEFAULT_RELEASE_API);

  check.mockImplementation(async (version) => releaseResult(version, true));
  vi.setSystemTime(Date.now() + 4 * 60_000);
  expect((await updater.status()).state).toBe("current");
  expect(check).toHaveBeenCalledTimes(1);

  vi.setSystemTime(Date.now() + 60_000);
  expect(await updater.status()).toMatchObject({
    state: "available",
    latestVersion: releaseResult(initial.currentVersion, true).latestVersion
  });
  expect(check).toHaveBeenCalledTimes(2);
});

it("rechecks early on request while coalescing concurrent refreshes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const check = vi.fn(async (version: string) => releaseResult(version, false));
  const updater = new StudioUpdate({ offline: false, canRestart: true, check });
  await updater.status();

  check.mockImplementation(async (version) => releaseResult(version, true));
  expect((await updater.status(true)).state).toBe("current");
  expect(check).toHaveBeenCalledTimes(1);

  vi.setSystemTime(Date.now() + 60_000);
  const results = await Promise.all([updater.status(true), updater.status(true), updater.status()]);
  expect(results.map((status) => status.state)).toEqual(["available", "available", "available"]);
  expect(check).toHaveBeenCalledTimes(2);
});

it("reports monotonic update progress through status() without re-querying GitHub while installing", async () => {
  const check = vi.fn(async (currentVersion: string) => {
    const res = releaseResult(currentVersion, true);
    if (res.status === "update_available") {
      res.release.tarballAssetUrl = `${STUDIO_RELEASES_URL}/download/v${res.latestVersion}/pi-web-${res.latestVersion}.tgz`;
    }
    return res;
  });

  let finishInstall!: (ok: boolean) => void;
  let emitProgress!: (patch: {
    phase: "preparing" | "downloading" | "installing" | "setup";
    percent: number;
    downloadedBytes?: number;
    totalBytes?: number;
  }) => void;

  const install = vi.fn(async (_url: string, onProgress?: typeof emitProgress) => {
    emitProgress = onProgress!;
    return new Promise<boolean>((resolve) => {
      finishInstall = resolve;
    });
  });

  const updater = new StudioUpdate({ offline: false, canRestart: true, check, install });
  const initial = await updater.status();
  expect(initial.canInstall).toBe(true);
  expect(check).toHaveBeenCalledTimes(1);

  const targetVersion = initial.latestVersion!;
  updater.installing = true;
  const applyPromise = updater.apply(targetVersion);

  const s1 = await updater.status(true);
  expect(check).toHaveBeenCalledTimes(1);
  expect(s1.progress).toMatchObject({ active: true, phase: "preparing", percent: 4, version: targetVersion });

  emitProgress({ phase: "downloading", percent: 36, downloadedBytes: 1_500_000, totalBytes: 3_000_000 });
  const s2 = await updater.status(true);
  expect(s2.progress).toMatchObject({
    active: true,
    phase: "downloading",
    percent: 36,
    downloadedBytes: 1_500_000,
    totalBytes: 3_000_000
  });

  // Lower percent must never move the bar backwards
  emitProgress({ phase: "downloading", percent: 20 });
  expect((await updater.status()).progress?.percent).toBe(36);

  emitProgress({ phase: "installing", percent: 72 });
  expect((await updater.status()).progress).toMatchObject({ phase: "installing", percent: 72 });

  finishInstall(true);
  expect(await applyPromise).toBe(true);
  updater.installing = false;

  const afterApply = await updater.status();
  expect(afterApply.installedVersion).toBe(targetVersion);
  expect(afterApply.progress).toMatchObject({ active: true, phase: "restarting", percent: 94 });
});

it("clears progress cleanly when update installation fails", async () => {
  const check = vi.fn(async (currentVersion: string) => releaseResult(currentVersion, true));
  const install = vi.fn(async (_url: string, onProgress?: (p: { phase: "downloading"; percent: number }) => void) => {
    onProgress?.({ phase: "downloading", percent: 40 });
    return false;
  });
  const updater = new StudioUpdate({ offline: false, canRestart: true, check, install });
  updater.installing = true;
  expect(await updater.apply("9.9.9")).toBe(false);
  updater.installing = false;
  expect(updater.getProgress()).toBeUndefined();
});
