export type StreamingSendMode = "followUp" | "interrupt";

export const STREAMING_SEND_MODE_KEY = "pi-web-streaming-send-mode";

/**
 * Reads the user's preferred behavior when sending prompts while Pi is running.
 * Defaults to `"followUp"` if storage is unavailable or contains an unknown value.
 */
export function readStreamingSendMode(
  storage?: Pick<Storage, "getItem"> | null
): StreamingSendMode {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    const raw = store?.getItem(STREAMING_SEND_MODE_KEY);
    return raw === "interrupt" ? "interrupt" : "followUp";
  } catch {
    return "followUp";
  }
}

/**
 * Persists the user's streaming send mode across session switches and reloads.
 */
export function writeStreamingSendMode(
  mode: StreamingSendMode,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const store = storage === undefined ? globalThis.localStorage : storage;
    store?.setItem(STREAMING_SEND_MODE_KEY, mode);
  } catch {
    // Ignore storage quota or private-browsing errors.
  }
}
