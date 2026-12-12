export const REVIEW_WIDTHS = [390,768,1366,1920] as const;
export interface ReviewResult {
  width: number;
  height: number;
  theme: "light" | "dark";
  screenshot?: string;
  overflow?: number;
  covered?: number;
  errors?: number;
  blocked?: number;
  empty?: boolean;
  failed?: boolean;
}

// Only accept an explicit loopback origin. Do not forward paths, credentials or fragments.
export function localReviewOrigin(value: string) {
  const match = /^(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\/?$/i.exec(value.trim());
  if (!match || Number(match[3]) > 65535) return;
  return new URL(value.trim()).origin;
}

export function reviewRequest(input: Record<string,unknown>, port: number) {
  const origin = typeof input.address === "string" && localReviewOrigin(input.address);
  const widths = input.widths;
  if (!origin || Number(new URL(origin).port || (origin.startsWith("https:") ? 443 : 80)) === port ||
      !Array.isArray(widths) || widths.length < 1 || widths.length > REVIEW_WIDTHS.length ||
      widths.some(width => !REVIEW_WIDTHS.includes(width)) || new Set(widths).size !== widths.length) return;
  return {origin,widths:widths as number[]};
}
