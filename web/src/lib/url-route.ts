import type { ConfigScope } from "@shared/types";
import { CONFIG_PANELS, type ConfigPanelId } from "../components/config/types";

export type WorkbenchRouteTab = "overview" | "files" | "changes" | "terminal" | "file";
export type TuiSubTab = "tui" | "keybindings" | "themes";
export type AutomationTab = "schedules" | "runs";

export interface StudioRoute {
  projectId?: string;
  session?: string;
  view: "chat" | "config" | "archive" | "automations";
  automationTab?: AutomationTab;
  automationRunId?: string;
  panel?: ConfigPanelId;
  scope?: ConfigScope;
  editorMode?: "form" | "json";
  tuiTab?: TuiSubTab;
  wb?: WorkbenchRouteTab;
  wbFolder?: string;
  wbFile?: string;
  wbExternal?: string;
  archiveProject?: string;
}

export const VALID_CONFIG_PANELS = new Set<ConfigPanelId>(CONFIG_PANELS.map((p) => p.id));
const VALID_WORKBENCH_TABS = new Set<WorkbenchRouteTab>(["overview", "files", "changes", "terminal", "file"]);

const SETTINGS_PANEL_ALIASES: Record<string, ConfigPanelId> = {
  "custom-endpoints": "custom",
  "third-party-agents": "packages",
  "web-tools": "computer-use",
  keybindings: "tui",
  themes: "tui"
};

export function normalizeSettingsPanelSegment(raw: string | null | undefined): ConfigPanelId {
  const clean = (raw || "").trim().toLowerCase();
  if (!clean) return "appearance";
  if (clean in SETTINGS_PANEL_ALIASES) return SETTINGS_PANEL_ALIASES[clean]!;
  if (VALID_CONFIG_PANELS.has(clean as ConfigPanelId)) return clean as ConfigPanelId;
  return "appearance";
}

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
    view === "config" ? normalizeSettingsPanelSegment(rawPanel) : undefined;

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
  const rawWbExternal = params.get("wbExternal")?.trim() || undefined;
  const hasProjectFileTarget = wb === "file" && Boolean(rawWbFolder && rawWbFile);
  const hasExternalFileTarget = wb === "file" && Boolean(rawWbExternal);

  const route: StudioRoute = {
    ...(projectId ? { projectId } : {}),
    ...(session ? { session } : {}),
    view,
    ...(panel ? { panel } : {}),
    ...(scope ? { scope } : {}),
    ...(editorMode ? { editorMode } : {}),
    ...(tuiTab ? { tuiTab } : {}),
    ...(archiveProject ? { archiveProject } : {}),
    ...(wb && (wb !== "file" || hasProjectFileTarget || hasExternalFileTarget) ? { wb } : {}),
    ...(hasProjectFileTarget ? { wbFolder: rawWbFolder, wbFile: rawWbFile } : {}),
    ...(!hasProjectFileTarget && hasExternalFileTarget ? { wbExternal: rawWbExternal } : {})
  };

  return { route, ...(authCode ? { authCode } : {}) };
}

/**
 * Parses full browser location (`pathname`, `search`, `hash`), supporting standalone
 * History Path settings routes (`/settings/<panel>?project=...&scope=project&mode=json`)
 * as well as chat/archive hash routes on `/` and legacy `#view=config` links.
 */
export function parseStudioLocation(loc: {
  pathname: string;
  search?: string;
  hash?: string;
}): { route: StudioRoute; authCode?: string } {
  const pathname = (loc.pathname || "/").replace(/\/+$/, "") || "/";
  const hashParsed = parseStudioRoute(loc.hash || "");
  const searchStr = loc.search?.startsWith("?") ? loc.search.slice(1) : (loc.search || "");
  const searchParams = new URLSearchParams(searchStr);

  if (pathname === "/automations") {
    const showRuns = searchParams.get("tab") === "runs";
    const run = searchParams.get("run");
    return {
      route: {
        view: "automations",
        ...(showRuns ? { automationTab: "runs" } : {}),
        ...(showRuns && run && /^[a-zA-Z0-9_-]{1,80}$/.test(run) ? { automationRunId: run } : {})
      },
      ...(hashParsed.authCode ? { authCode: hashParsed.authCode } : {})
    };
  }

  if (pathname === "/settings" || pathname.startsWith("/settings/")) {
    const seg = pathname === "/settings" ? "" : pathname.slice("/settings/".length).split("/")[0] || "";
    const panel = normalizeSettingsPanelSegment(seg);
    const projectId = searchParams.get("project")?.trim() || hashParsed.route.projectId;
    const rawScope = searchParams.get("scope");
    const scope: ConfigScope | undefined =
      rawScope === "project" || rawScope === "global" ? rawScope : hashParsed.route.scope;
    const rawMode = searchParams.get("mode");
    const editorMode: "form" | "json" | undefined =
      rawMode === "json" || rawMode === "form" ? rawMode : hashParsed.route.editorMode;
    const rawTab = searchParams.get("tab") || (seg === "keybindings" || seg === "themes" ? seg : null);
    const tuiTab: TuiSubTab | undefined =
      panel === "tui" && (rawTab === "tui" || rawTab === "keybindings" || rawTab === "themes")
        ? rawTab
        : hashParsed.route.tuiTab;

    return {
      route: {
        ...(projectId ? { projectId } : {}),
        view: "config",
        panel,
        ...(scope ? { scope } : {}),
        ...(editorMode ? { editorMode } : {}),
        ...(tuiTab ? { tuiTab } : {})
      },
      ...(hashParsed.authCode ? { authCode: hashParsed.authCode } : {})
    };
  }

  return hashParsed;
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
      } else if (route.wbExternal) {
        params.set("wb", "file");
        params.set("wbExternal", route.wbExternal);
      }
    } else if (route.wb !== "overview") {
      params.set("wb", route.wb);
    }
  }

  const encoded = params.toString();
  return encoded ? `#${encoded}` : "";
}

/**
 * Serializes a `StudioRoute` into a full URL path (`pathname + search + hash`):
 * - `view === "config"` -> `/settings/<panel>?project=...&scope=project&mode=json`
 * - otherwise -> `/#...`
 */
export function serializeStudioLocation(route: StudioRoute): string {
  if (route.view === "automations") {
    if (route.automationTab !== "runs") return "/automations";
    const params = new URLSearchParams({ tab: "runs" });
    if (route.automationRunId) params.set("run", route.automationRunId);
    return "/automations?" + params.toString();
  }
  if (route.view === "config") {
    const panel = route.panel && VALID_CONFIG_PANELS.has(route.panel) ? route.panel : "appearance";
    const params = new URLSearchParams();
    if (route.projectId) params.set("project", route.projectId);
    if (route.scope === "project") params.set("scope", "project");
    if (route.editorMode === "json") params.set("mode", "json");
    if (panel === "tui" && route.tuiTab && route.tuiTab !== "tui") {
      params.set("tab", route.tuiTab);
    }
    const qs = params.toString();
    return `/settings/${panel}${qs ? `?${qs}` : ""}`;
  }

  const hash = serializeStudioRoute({ ...route, view: route.view === "archive" ? "archive" : "chat" });
  return `/${hash}`;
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

/** Updates full browser location (`pathname + search + hash`) via History API only when changed. */
export function syncLocationRoute(route: StudioRoute, mode: "push" | "replace"): boolean {
  if (typeof window === "undefined" || typeof history === "undefined") return false;
  const targetUrl = serializeStudioLocation(route);
  const currentUrl = `${window.location.pathname || "/"}${window.location.search || ""}${window.location.hash || ""}`;
  if (targetUrl === currentUrl) return false;
  if (mode === "push") {
    history.pushState(null, "", targetUrl);
  } else {
    history.replaceState(null, "", targetUrl);
  }
  return true;
}
