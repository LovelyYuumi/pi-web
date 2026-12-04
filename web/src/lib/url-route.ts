import type { ConfigScope } from "@shared/types";
import { CONFIG_PANELS, type ConfigPanelId } from "../components/config/types";

export type WorkbenchRouteTab = "overview" | "files" | "changes" | "terminal" | "file";
export type TuiSubTab = "tui" | "keybindings" | "themes";

export interface StudioRoute {
  projectId?: string;
  session?: string;
  view: "chat" | "config" | "archive";
  panel?: ConfigPanelId;
  scope?: ConfigScope;
  editorMode?: "form" | "json";
  tuiTab?: TuiSubTab;
  wb?: WorkbenchRouteTab;
  wbFolder?: string;
  wbFile?: string;
  archiveProject?: string;
}

export const VALID_CONFIG_PANELS = new Set<ConfigPanelId>(CONFIG_PANELS.map((p) => p.id));
const VALID_WORKBENCH_TABS = new Set<WorkbenchRouteTab>(["overview", "files", "changes", "terminal", "file"]);

/** Parses a browser hash fragment (`#...`) into a validated `StudioRoute` plus optional auth `code`. */
export function parseStudioRoute(rawHash: string): { route: StudioRoute; authCode?: string } {
  const clean = rawHash.startsWith("#") ? rawHash.slice(1) : rawHash;
  const params = new URLSearchParams(clean);

  const authCode = params.get("code")?.trim() || undefined;
  const projectId = params.get("project")?.trim() || undefined;
  const session = params.get("session")?.trim() || undefined;

  const rawView = params.get("view");
  const view: StudioRoute["view"] =
    rawView === "config" || rawView === "archive" ? rawView : "chat";

  const rawPanel = params.get("panel") as ConfigPanelId | null;
  const panel: ConfigPanelId | undefined =
    view === "config"
      ? rawPanel && VALID_CONFIG_PANELS.has(rawPanel)
        ? rawPanel
        : "appearance"
      : undefined;

  const rawScope = params.get("scope");
  const scope: ConfigScope | undefined =
    view === "config" && (rawScope === "project" || rawScope === "global")
      ? rawScope
      : undefined;

  const rawMode = params.get("mode");
  const editorMode: "form" | "json" | undefined =
    view === "config" && (rawMode === "json" || rawMode === "form")
      ? rawMode
      : undefined;

  const rawTab = params.get("tab");
  const tuiTab: TuiSubTab | undefined =
    view === "config" && panel === "tui" && (rawTab === "tui" || rawTab === "keybindings" || rawTab === "themes")
      ? rawTab
      : undefined;

  const archiveProject =
    view === "archive" ? params.get("archiveProject")?.trim() || projectId : undefined;

  const rawWb = params.get("wb") as WorkbenchRouteTab | null;
  const wb: WorkbenchRouteTab | undefined =
    view === "chat" && rawWb && VALID_WORKBENCH_TABS.has(rawWb) ? rawWb : undefined;

  const rawWbFolder = params.get("wbFolder")?.trim() || undefined;
  const rawWbFile = params.get("wbFile")?.trim() || undefined;
  const hasFileTarget = wb === "file" && Boolean(rawWbFolder && rawWbFile);

  const route: StudioRoute = {
    ...(projectId ? { projectId } : {}),
    ...(session ? { session } : {}),
    view,
    ...(panel ? { panel } : {}),
    ...(scope ? { scope } : {}),
    ...(editorMode ? { editorMode } : {}),
    ...(tuiTab ? { tuiTab } : {}),
    ...(archiveProject ? { archiveProject } : {}),
    ...(wb && (wb !== "file" || hasFileTarget) ? { wb } : {}),
    ...(hasFileTarget ? { wbFolder: rawWbFolder, wbFile: rawWbFile } : {})
  };

  return { route, ...(authCode ? { authCode } : {}) };
}

/** Serializes a `StudioRoute` into a deterministic `#...` hash omitting default values. */
export function serializeStudioRoute(route: StudioRoute): string {
  const params = new URLSearchParams();

  if (route.projectId) params.set("project", route.projectId);
  if (route.session) params.set("session", route.session);

  if (route.view === "config") {
    params.set("view", "config");
    const panel = route.panel && VALID_CONFIG_PANELS.has(route.panel) ? route.panel : "appearance";
    params.set("panel", panel);
    if (route.scope === "project") params.set("scope", "project");
    if (route.editorMode === "json") params.set("mode", "json");
    if (panel === "tui" && route.tuiTab && route.tuiTab !== "tui") {
      params.set("tab", route.tuiTab);
    }
  } else if (route.view === "archive") {
    params.set("view", "archive");
    if (route.archiveProject && route.archiveProject !== route.projectId) {
      params.set("archiveProject", route.archiveProject);
    }
  } else if (route.wb && VALID_WORKBENCH_TABS.has(route.wb)) {
    if (route.wb === "file") {
      if (route.wbFolder && route.wbFile) {
        params.set("wb", "file");
        params.set("wbFolder", route.wbFolder);
        params.set("wbFile", route.wbFile);
      }
    } else if (route.wb !== "overview") {
      params.set("wb", route.wb);
    }
  }

  const encoded = params.toString();
  return encoded ? `#${encoded}` : "";
}

/** Updates `window.location.hash` via History API only when the serialized hash changed. */
export function syncLocationHash(route: StudioRoute, mode: "push" | "replace"): boolean {
  if (typeof window === "undefined" || typeof history === "undefined") return false;
  const nextHash = serializeStudioRoute(route);
  const currentHash = window.location.hash || "";
  if (nextHash === currentHash) return false;
  const targetUrl = nextHash || `${window.location.pathname}${window.location.search}`;
  if (mode === "push") {
    history.pushState(null, "", targetUrl);
  } else {
    history.replaceState(null, "", targetUrl);
  }
  return true;
}
