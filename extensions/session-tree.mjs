export const TREE_NAV_COMMAND = "pi-studio-tree-nav";
export const TREE_NAV_STATUS_KEY = "pi-studio-tree-nav";

/**
 * Parses internal `/pi-studio-tree-nav <json>` arguments safely.
 */
export function parseTreeNavPayload(rawArgs) {
  const trimmed = typeof rawArgs === "string" ? rawArgs.trim() : "";
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object") return null;
    const reqId = typeof parsed.reqId === "string" ? parsed.reqId.trim() : "";
    const targetId = typeof parsed.targetId === "string" ? parsed.targetId.trim() : "";
    if (!reqId || !targetId) return null;
    return {
      reqId,
      targetId,
      summarize: Boolean(parsed.summarize),
      ...(typeof parsed.customInstructions === "string" && parsed.customInstructions.trim()
        ? { customInstructions: parsed.customInstructions.trim() }
        : {}),
      ...(typeof parsed.label === "string" && parsed.label.trim() ? { label: parsed.label.trim() } : {})
    };
  } catch {
    return null;
  }
}

export default function (pi) {
  const publishResult = (ctx, payload) => {
    ctx?.ui?.setStatus?.(TREE_NAV_STATUS_KEY, JSON.stringify(payload));
  };

  pi.registerCommand(TREE_NAV_COMMAND, {
    description: "Internal Pi Studio session tree navigation bridge",
    async handler(args, ctx) {
      const payload = parseTreeNavPayload(args);
      if (!payload) return;

      if (typeof ctx?.navigateTree !== "function") {
        publishResult(ctx, {
          reqId: payload.reqId,
          targetId: payload.targetId,
          cancelled: true,
          error: "当前 Pi 版本不支持扩展树导航（需要 Pi 1.8.0+）。"
        });
        return;
      }

      try {
        const res = await ctx.navigateTree(payload.targetId, {
          summarize: payload.summarize,
          ...(payload.customInstructions ? { customInstructions: payload.customInstructions } : {}),
          ...(payload.label ? { label: payload.label } : {})
        });
        publishResult(ctx, {
          reqId: payload.reqId,
          targetId: payload.targetId,
          leafId: ctx?.sessionManager?.getLeafId?.() ?? null,
          cancelled: Boolean(res?.cancelled)
        });
      } catch (err) {
        publishResult(ctx, {
          reqId: payload.reqId,
          targetId: payload.targetId,
          leafId: ctx?.sessionManager?.getLeafId?.() ?? null,
          cancelled: true,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  });
}
