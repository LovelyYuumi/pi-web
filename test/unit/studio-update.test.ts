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
