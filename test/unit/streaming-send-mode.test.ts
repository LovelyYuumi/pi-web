import { describe, expect, it } from "vitest";
import {
  readStreamingSendMode,
  STREAMING_SEND_MODE_KEY,
  writeStreamingSendMode
} from "../../web/src/lib/streaming-send-mode.js";

describe("streaming-send-mode storage helper", () => {
  it("defaults to followUp when storage is empty, missing, invalid, or throws", () => {
    expect(readStreamingSendMode(null)).toBe("followUp");
    expect(readStreamingSendMode({ getItem: () => null })).toBe("followUp");
    expect(readStreamingSendMode({ getItem: () => "steer" })).toBe("followUp");
    expect(
      readStreamingSendMode({
        getItem: () => {
          throw new Error("SecurityError");
        }
      })
    ).toBe("followUp");
  });

  it("persists interrupt and followUp across reads and ignores write errors", () => {
    const map = new Map<string, string>();
    const storage: Storage = {
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      key: (i) => Array.from(map.keys())[i] ?? null,
      removeItem: (k) => {
        map.delete(k);
      },
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => {
        map.set(k, v);
      }
    };

    writeStreamingSendMode("interrupt", storage);
    expect(map.get(STREAMING_SEND_MODE_KEY)).toBe("interrupt");
    expect(readStreamingSendMode(storage)).toBe("interrupt");

    writeStreamingSendMode("followUp", storage);
    expect(readStreamingSendMode(storage)).toBe("followUp");

    expect(() =>
      writeStreamingSendMode("interrupt", {
        setItem: () => {
          throw new Error("QuotaExceededError");
        }
      })
    ).not.toThrow();
  });
});
