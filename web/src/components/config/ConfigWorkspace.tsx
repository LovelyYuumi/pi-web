import "../../styles/config.css";
import "../../styles/config-v3.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ConfigScope, ModelConfigPayload, ProjectTrustNotice, ProviderQuotasPayload, SafeModelInfo } from "@shared/types";
import type { AppearancePrefs } from "../../lib/appearance";
import type { MacAppearance } from "../../lib/use-mac-appearance";
import { fetchMcpServers, fetchProjectTrustAudit } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { ImageGenerationSettings } from "../ImageGenerationSettings";
import { AgentsPanel } from "./AgentsPanel";
import { CheckIcon } from "../Icons";
import { ConfigNav } from "./ConfigNav";
import { ContextFilesPanel } from "./ContextFilesPanel";
import { CoreSettingsPanel } from "./CoreSettingsPanel";
import { ComputerControlsPanel } from "./ComputerControlsPanel";
import { McpPanel } from "./McpPanel";
import { CustomEndpointsPanel, ModelsPanel, ProvidersPanel } from "./ModelAuthPanels";
import { PackagesPanel } from "./PackagesPanel";
import { PromptsPanel } from "./PromptsPanel";
import { PageSaveTarget } from "./SettingControls";
import { ScopeBar } from "./ScopeBar";
import { SkillsPanel } from "./SkillsPanel";
import { AppearancePanel, ServicePanel } from "./StudioPanels";
import { TrustPanel } from "./TrustPanel";
import { TuiAdvancedPanel } from "./TuiAdvancedPanel";
import { UsagePanel } from "./UsagePanel";
import {
  CONFIG_PANELS,
  type ActiveProjectSummary,
  type ConfigPanelId,
  type NoticeLevel,
  type NotifyFn
} from "./types";

interface ConfigWorkspaceProps {
  open: boolean;
  activePanel: ConfigPanelId;
  onSelectPanel: (panel: ConfigPanelId) => void;
  scope?: ConfigScope;
  onScopeChange?: (scope: ConfigScope) => void;
  editorMode?: "form" | "json";
  onEditorModeChange?: (mode: "form" | "json") => void;
  tuiTab?: "tui" | "keybindings" | "themes";
  onTuiTabChange?: (tab: "tui" | "keybindings" | "themes") => void;
  onClose: () => void;
  appearance: AppearancePrefs;
  browserDark: boolean;
  macAppearance?: MacAppearance;
  quotas?: ProviderQuotasPayload | null;
  onRefreshQuotas?: (force?: boolean) => void;
  onChangeAppearance: (patch: Partial<AppearancePrefs>) => void;
  onReplaceAppearance: (next: AppearancePrefs) => void;
  onUndoAppearance?: () => void;
  onConfigSynced: (payload?: ModelConfigPayload) => void;
  onServiceStopped: () => void;
  onRestartService?: (force: boolean) => Promise<void>;
  onInstallManagedPi?: (force: boolean) => Promise<void>;
  welcomeGuideCompleted?: boolean;
  onResetWelcomeGuide?: () => void;
  serviceRestarting?: boolean;
  activeProject: ActiveProjectSummary | null;
  projectTrustStatus?: ProjectTrustNotice | null;
  availableModels?: SafeModelInfo[];
  configRevision?: number;
  lastConfigResource?: string;
  onNotify: (message: string, level?: NoticeLevel) => void;
}

const PANELS_WITH_JSON_MODE = new Set<ConfigPanelId>(["core", "mcp", "custom", "tui"]);
const WIDE_PANELS = new Set<ConfigPanelId>([
  "models",
  "providers",
  "custom",
  "usage",
  "core",
  "trust",
  "context",
  "packages",
  "mcp",
  "agents",
  "skills",
  "prompts",
  "tui"
]);

export function ConfigWorkspace({
  open,
  activePanel,
  onSelectPanel,
  scope: controlledScope,
  onScopeChange,
  editorMode: controlledEditorMode,
  onEditorModeChange,
  tuiTab: controlledTuiTab,
  onTuiTabChange,
  onClose,
  appearance,
  browserDark,
  macAppearance,
  quotas,
  onRefreshQuotas,
  onChangeAppearance,
  onReplaceAppearance,
  onUndoAppearance,
  onConfigSynced,
  onServiceStopped,
  onRestartService,
  onInstallManagedPi,
  welcomeGuideCompleted,
  onResetWelcomeGuide,
  serviceRestarting = false,
  activeProject,
  projectTrustStatus,
  availableModels = [],
  configRevision = 0,
  lastConfigResource,
  onNotify
}: ConfigWorkspaceProps) {
  const workspaceRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) workspaceRef.current?.focus({ preventScroll: true });
  }, [open]);

  const [internalScope, setInternalScope] = useState<ConfigScope>("global");
  const scope = controlledScope ?? internalScope;
  const setScope = useCallback((next: ConfigScope) => {
    if (onScopeChange) onScopeChange(next);
    else setInternalScope(next);
  }, [onScopeChange]);

  const [internalEditorMode, setInternalEditorMode] = useState<"form" | "json">("form");
  const editorMode = controlledEditorMode ?? internalEditorMode;
  const setEditorMode = useCallback((next: "form" | "json") => {
    if (onEditorModeChange) onEditorModeChange(next);
    else setInternalEditorMode(next);
  }, [onEditorModeChange]);

  const [mcpCount, setMcpCount] = useState(0);
  const [trustSummary, setTrustSummary] = useState<ProjectTrustNotice | null | undefined>(projectTrustStatus);

  useEffect(() => {
    setTrustSummary(projectTrustStatus);
  }, [projectTrustStatus]);

  // Reset scope to global if the active project disappears
  useEffect(() => {
    if (!activeProject && scope === "project") {
      setScope("global");
    }
  }, [activeProject, scope]);

  // Esc from workspace returns to Chat unless a nested <dialog> or text input has focus
  useLayoutEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector("dialog[open]:not(.askq-dock)")) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const activeProjectId = activeProject?.projectId ?? null;
  const [receipt, setReceipt] = useState<{ panel: ConfigPanelId; message: string } | null>(null);
  const notifyInSettings = useCallback<NotifyFn>((message, type) => {
    if (type === "saved") setReceipt({ panel: activePanel, message });
    else onNotify(message, type);
  }, [activePanel, onNotify]);
  useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => setReceipt(null), 4200);
    return () => window.clearTimeout(timer);
  }, [receipt]);
  useEffect(() => { setReceipt(null); }, [activePanel, scope, editorMode, controlledTuiTab, open]);
  const clearReceipt = () => setReceipt(null);
  const [saveTarget, setSaveTarget] = useState<HTMLDivElement | null>(null);
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  const [openAcpPermissions, setOpenAcpPermissions] = useState(false);
  useLayoutEffect(() => {
    if (scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0;
  }, [activePanel]);

  const badgeSeqRef = useRef(0);
  const [visitedPanels, setVisitedPanels] = useState(() => new Set<ConfigPanelId>([activePanel]));

  useEffect(() => {
    setVisitedPanels((prev) => {
      if (prev.has(activePanel)) return prev;
      const next = new Set(prev);
      next.add(activePanel);
      return next;
    });
  }, [activePanel]);

  const refreshBadges = useCallback(async () => {
    const seq = ++badgeSeqRef.current;
    try {
      const mcp = await fetchMcpServers(activeProjectId);
      if (seq !== badgeSeqRef.current) return;
      setMcpCount(mcp.servers.length);
      if (mcp.trustStatus) setTrustSummary(mcp.trustStatus);
      else if (activeProjectId) {
        const audit = await fetchProjectTrustAudit(activeProjectId);
        if (seq !== badgeSeqRef.current) return;
        setTrustSummary({
          status:
            audit.effectiveDecision === "trusted"
              ? "saved_approved"
              : audit.effectiveDecision === "denied"
                ? "saved_denied"
                : "untrusted_skipped",
          hasProtectedResources: audit.resources.length > 0,
          resources: audit.resources.map((r) => r.relPath)
        });
      }
    } catch {
      // keep existing badges
    }
  }, [activeProjectId]);

  useEffect(() => {
    if (open) void refreshBadges();
  }, [open, refreshBadges]);

  const panelMeta = useMemo(
    () => CONFIG_PANELS.find((p) => p.id === activePanel) ?? CONFIG_PANELS[0]!,
    [activePanel]
  );

  const supportsJsonToggle = PANELS_WITH_JSON_MODE.has(activePanel);
  const effectiveScope: ConfigScope =
    panelMeta.scopeMode === "dual-scope" && activeProject ? scope : "global";

  const projectUntrusted = Boolean(
    activeProject &&
      trustSummary?.hasProtectedResources &&
      trustSummary.status !== "saved_approved" &&
      trustSummary.status !== "global_always"
  );

  const handleTrustRequired = () => {
    void refreshBadges();
  };

  return (
    <div class="config-ws-shell config-ws-host" hidden={!open}>
      <div ref={workspaceRef} class="config-workspace" role="region" tabIndex={-1} aria-label={uiText("Pi Studio 配置中心")}>
      <ConfigNav
        activePanel={activePanel}
        onSelectPanel={(id) => {
          onSelectPanel(id);
          setEditorMode("form");
        }}
        onBackToChat={onClose}
        projectUntrusted={projectUntrusted}
        mcpCount={mcpCount}
      />

      <div class="cfg-main-col" onInput={clearReceipt} onClick={clearReceipt}
        data-layout={WIDE_PANELS.has(activePanel) ? "wide" : "standard"}>
        <header class="cfg-header">
          <div class="cfg-header-inner">
            <div class="cfg-header-title-wrap">
              <div class="cfg-page-title-row">
                <h1 class="cfg-header-title">{uiText(panelMeta.label)}</h1>
                <span class="cfg-save-receipt" role="status">
                  {receipt?.panel === activePanel && <>
                    <CheckIcon size={13} />
                    <span title={receipt.message}>{receipt.message}</span>
                  </>}
                </span>
              </div>
              <p class="cfg-header-sub">{uiText(panelMeta.subtitle)}</p>
            </div>

            <ScopeBar
              scopeMode={panelMeta.scopeMode}
              scope={effectiveScope}
              project={activeProject}
              trustStatus={trustSummary}
              onChangeScope={setScope}
              onOpenTrustAudit={() => onSelectPanel("trust")}
              editorMode={supportsJsonToggle ? editorMode : undefined}
              onChangeEditorMode={supportsJsonToggle ? setEditorMode : undefined}
            />
            <div ref={setSaveTarget} class="cfg-page-save-slot" />
          </div>
        </header>

        <div class="cfg-scroll-body" ref={scrollBodyRef}>
          {visitedPanels.has(activePanel) || open ? (
            <PageSaveTarget.Provider value={saveTarget}>
              <div hidden={activePanel !== "appearance"}>
                {(activePanel === "appearance" || visitedPanels.has("appearance")) ? (
                  <AppearancePanel
                    appearance={appearance}
                    browserDark={browserDark}
                    macAppearance={macAppearance}
                    onChangeAppearance={onChangeAppearance}
                    onReplaceAppearance={onReplaceAppearance}
                    onUndoAppearance={onUndoAppearance}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "service"}>
                {(activePanel === "service" || visitedPanels.has("service")) ? (
                  <ServicePanel
                    serviceRestarting={serviceRestarting}
                    onRestartService={onRestartService}
                    onInstallManagedPi={onInstallManagedPi}
                    welcomeGuideCompleted={welcomeGuideCompleted}
                    onResetWelcomeGuide={onResetWelcomeGuide}
                    onServiceStopped={onServiceStopped}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "images"}>
                {(activePanel === "images" || visitedPanels.has("images")) ? (
                  <div class="cfg-panel-inner">
                    <ImageGenerationSettings
                      active={open && activePanel === "images"}
                      configRevision={configRevision}
                      lastConfigResource={lastConfigResource}
                      onOpenProviders={() => onSelectPanel("providers")}
                    />
                  </div>
                ) : null}
              </div>

              <div hidden={activePanel !== "models"}>
                {(activePanel === "models" || visitedPanels.has("models")) ? (
                  <ModelsPanel
                    active={open && activePanel === "models"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    onConfigSynced={onConfigSynced}
                    onNotify={notifyInSettings}
                    onOpenProviders={() => onSelectPanel("providers")}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "providers"}>
                {(activePanel === "providers" || visitedPanels.has("providers")) ? (
                  <ProvidersPanel
                    onOpenModels={() => onSelectPanel("models")}
                    active={open && activePanel === "providers"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    quotas={quotas}
                    onRefreshQuotas={onRefreshQuotas}
                    onConfigSynced={onConfigSynced}
                    onNotify={notifyInSettings}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "custom"}>
                {(activePanel === "custom" || visitedPanels.has("custom")) ? (
                  <CustomEndpointsPanel
                    active={open && activePanel === "custom"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    editorMode={editorMode}
                    onRefreshQuotas={onRefreshQuotas}
                    onConfigSynced={onConfigSynced}
                    onNotify={notifyInSettings}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "usage"}>
                {(activePanel === "usage" || visitedPanels.has("usage")) ? (
                  <UsagePanel active={open && activePanel === "usage"} />
                ) : null}
              </div>

              <div hidden={activePanel !== "core"}>
                {(activePanel === "core" || visitedPanels.has("core")) ? (
                  <CoreSettingsPanel
                    active={open && activePanel === "core"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    scope={effectiveScope}
                    project={activeProject}
                    editorMode={editorMode}
                    onNotify={notifyInSettings}
                    onTrustRequired={handleTrustRequired}
                    onConfigChanged={() => onConfigSynced()}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "trust"}>
                {(activePanel === "trust" || visitedPanels.has("trust")) ? (
                  <TrustPanel
                    active={open && activePanel === "trust"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    project={activeProject}
                    onNotify={notifyInSettings}
                    onTrustUpdated={handleTrustRequired}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "context"}>
                {(activePanel === "context" || visitedPanels.has("context")) ? (
                  <ContextFilesPanel
                    active={open && activePanel === "context"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    project={activeProject}
                    onNotify={notifyInSettings}
                    onTrustRequired={handleTrustRequired}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "packages"}>
                {(activePanel === "packages" || visitedPanels.has("packages")) ? (
                  <PackagesPanel
                    active={open && activePanel === "packages"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    scope={effectiveScope}
                    project={activeProject}
                    onNotify={notifyInSettings}
                    onTrustRequired={handleTrustRequired}
                    onOpenModels={() => onSelectPanel("models")}
                    onConfigSynced={() => onConfigSynced()}
                    openAcpPermissions={openAcpPermissions && activePanel === "packages"}
                    onAcpPermissionsOpened={() => setOpenAcpPermissions(false)}
                  />
                ) : null}
              </div>

              {activePanel === "computer-use" && <ComputerControlsPanel onOpenAcpPermissions={() => {
                setOpenAcpPermissions(true);
                onSelectPanel("packages");
              }} />}

              <div hidden={activePanel !== "mcp"}>
                {(activePanel === "mcp" || visitedPanels.has("mcp")) ? (
                  <McpPanel
                    active={open && activePanel === "mcp"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    scope={effectiveScope}
                    project={activeProject}
                    editorMode={editorMode}
                    onNotify={notifyInSettings}
                    onTrustRequired={handleTrustRequired}
                    onOpenControls={() => onSelectPanel("computer-use")}
                    onServersLoaded={setMcpCount}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "agents"}>
                {(activePanel === "agents" || visitedPanels.has("agents")) ? (
                  <AgentsPanel
                    active={open && activePanel === "agents"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    scope={effectiveScope}
                    project={activeProject}
                    availableModels={availableModels}
                    onNotify={notifyInSettings}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "skills"}>
                {(activePanel === "skills" || visitedPanels.has("skills")) ? (
                  <SkillsPanel
                    active={open && activePanel === "skills"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    scope={effectiveScope}
                    project={activeProject}
                    onNotify={notifyInSettings}
                    onTrustRequired={handleTrustRequired}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "prompts"}>
                {(activePanel === "prompts" || visitedPanels.has("prompts")) ? (
                  <PromptsPanel
                    active={open && activePanel === "prompts"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    scope={effectiveScope}
                    project={activeProject}
                    onNotify={notifyInSettings}
                    onTrustRequired={handleTrustRequired}
                  />
                ) : null}
              </div>

              <div hidden={activePanel !== "tui"}>
                {(activePanel === "tui" || visitedPanels.has("tui")) ? (
                  <TuiAdvancedPanel
                    active={open && activePanel === "tui"}
                    configRevision={configRevision}
                    lastConfigResource={lastConfigResource}
                    scope={effectiveScope}
                    project={activeProject}
                    editorMode={editorMode}
                    subTab={controlledTuiTab}
                    onSubTabChange={onTuiTabChange}
                    onNotify={notifyInSettings}
                    onTrustRequired={handleTrustRequired}
                  />
                ) : null}
              </div>
            </PageSaveTarget.Provider>
          ) : null}
        </div>
      </div>
      </div>
    </div>
  );
}
