import type { RawPiModel } from "../src/shared/types.js";
export const ANTIGRAVITY_PROVIDER: "antigravity-acp";
export const ANTIGRAVITY_POLICY_STATUS: "pi-studio-antigravity-policy";
export function allowsStudioModel(model: Pick<RawPiModel, "provider" | "id" | "thinkingLevelMap">): boolean;
