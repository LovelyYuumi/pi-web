export const ANTIGRAVITY_PROVIDER = "antigravity-acp";
export const ANTIGRAVITY_POLICY_STATUS = "pi-studio-antigravity-policy";

function isGemini(id) {
  return typeof id === "string" && /^gemini-[a-z0-9][a-z0-9.-]{0,119}$/.test(id);
}

export function allowsStudioModel(model) {
  if (!model) return false;
  if (model.provider !== ANTIGRAVITY_PROVIDER) return true;
  return isGemini(model.id) && Object.values(model.thinkingLevelMap ?? {}).every(id => id == null || isGemini(id));
}

export default function antigravityPolicy(pi) {
  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.modelRegistry.getRegisteredNativeProvider?.(ANTIGRAVITY_PROVIDER)) return;
    // The installed provider shares a runtime within this Pi process. Change
    // only its in-memory policy, leaving the user's CLI profile untouched.
    const bridge = globalThis[Symbol.for("pi-antigravity-acp:runtime")];
    if (bridge?.provider?.id !== ANTIGRAVITY_PROVIDER || typeof bridge.runtime?.setPermissionMode !== "function") return;
    await bridge.runtime.setPermissionMode("default");
    ctx.ui.setStatus(ANTIGRAVITY_POLICY_STATUS, "ready");
  });
}
