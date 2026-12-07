import { homedir } from "node:os";
import { join } from "node:path";
import { resolveAcpPermissionMode, toAntigravityMode } from "./acp-permissions.mjs";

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

function resolvePiAgentDir() {
  const custom = (process.env.PI_STUDIO_AGENT_DIR || process.env.PI_CODING_AGENT_DIR || "").trim();
  if (custom) {
    return custom === "~" || custom.startsWith("~/") ? join(homedir(), custom.slice(1)) : custom;
  }
  return join(homedir(), ".pi", "agent");
}

function desiredAntigravityPermissionMode() {
  if (process.env.PI_STUDIO_FORCE_READ_ONLY === "1") return "default";
  return toAntigravityMode(resolveAcpPermissionMode(resolvePiAgentDir(), ANTIGRAVITY_PROVIDER));
}

export default function antigravityPolicy(pi) {
  let appliedMode;

  const syncMode = async (ctx, force = false) => {
    if (!ctx.modelRegistry.getRegisteredNativeProvider?.(ANTIGRAVITY_PROVIDER)) return false;
    // The installed provider shares a runtime within this Pi process. Change
    // only its in-memory policy, leaving the user's CLI profile untouched.
    const bridge = globalThis[Symbol.for("pi-antigravity-acp:runtime")];
    if (bridge?.provider?.id !== ANTIGRAVITY_PROVIDER || typeof bridge.runtime?.setPermissionMode !== "function") return false;
    const desired = desiredAntigravityPermissionMode();
    if (force || desired !== appliedMode) {
      await bridge.runtime.setPermissionMode(desired);
      appliedMode = desired;
    }
    return true;
  };

  pi.on("session_start", async (_event, ctx) => {
    if (await syncMode(ctx, true)) {
      ctx.ui.setStatus(ANTIGRAVITY_POLICY_STATUS, "ready");
    }
  });

  pi.on("before_agent_start", async (_event, ctx) => {
    await syncMode(ctx, false);
  });
}
