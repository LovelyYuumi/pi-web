export const PROJECT_SCOPE_CUSTOM_TYPE = "pi-studio:project";

/**
 * Stamps the owning Pi Studio `projectId` into Pi native JSONL sessions via a custom
 * metadata entry (ignored by LLM context & TUI), enabling strict per-project session
 * isolation even when multiple projects share local directories.
 */
export default function (pi) {
  const projectId =
    typeof process.env.PI_STUDIO_PROJECT_ID === "string"
      ? process.env.PI_STUDIO_PROJECT_ID.trim()
      : "";
  if (!projectId) return;

  pi.on("session_start", (_event, ctx) => {
    try {
      const entries =
        typeof ctx?.sessionManager?.getEntries === "function"
          ? ctx.sessionManager.getEntries()
          : [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry?.type === "custom" && entry?.customType === PROJECT_SCOPE_CUSTOM_TYPE) {
          const existing =
            typeof entry?.data?.projectId === "string" ? entry.data.projectId.trim() : "";
          if (existing === projectId) return;
          break;
        }
      }
      pi.appendEntry(PROJECT_SCOPE_CUSTOM_TYPE, { projectId });
    } catch {
      // Never block Pi session startup on custom entry write errors.
    }
  });
}
