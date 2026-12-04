import { describe, expect, it } from "vitest";
import { readWorkbenchPreference, WORKBENCH_OPEN_KEY } from "../../web/src/lib/workspace-layout.js";

describe("workspace-layout workbench default preference", () => {
  it("defaults to closed when unset, unavailable, or throwing", () => {
    expect(readWorkbenchPreference(null)).toBe(false);
    expect(readWorkbenchPreference({ getItem: () => null })).toBe(false);
    expect(readWorkbenchPreference({ getItem: () => "0" })).toBe(false);
    expect(
      readWorkbenchPreference({
        getItem: () => {
          throw new Error("SecurityError");
        }
      })
    ).toBe(false);
  });

  it("restores open state only when explicitly persisted as 1", () => {
    expect(
      readWorkbenchPreference({
        getItem: (key) => (key === WORKBENCH_OPEN_KEY ? "1" : null)
      })
    ).toBe(true);
  });
});
