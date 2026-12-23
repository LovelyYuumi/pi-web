import "../../styles/config.css";
import "../../styles/config-v3.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ConfigScope, ModelConfigPayload, ProjectTrustNotice, ProviderQuotasPayload, SafeModelInfo } from "@shared/types";
import type { AppearanceState } from "../../lib/appearance-state";
import type { AppearancePrefs } from "../../lib/appearance";
import type { MacAppearance } from "../../lib/use-mac-appearance";
import { fetchMcpServers, fetchProjectTrustAudit } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { ImageGenerationSettings } from "../ImageGenerationSettings";
import { AgentsPanel } from "./AgentsPanel";
import { PANEL_HELP, type AppearanceTab, type SettingLink } from "./settings-search";
import "../../styles/settings.css";
import { CheckIcon, HelpCircleIcon } from "../Icons";
import { ConfigNav } from "./ConfigNav";
import { ContextFilesPanel } from "./ContextFilesPanel";
import { CoreSettingsPanel } from "./CoreSettingsPanel";
import { HooksPanel } from "./HooksPanel";
import { SandboxPanel } from "./SandboxPanel";
import { ComputerControlsPanel } from "./ComputerControlsPanel";
import { McpPanel } from "./McpPanel";
import { MemoryPanel } from "./MemoryPanel";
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
  type SaveDefaultPermission,
  type NoticeLevel,
  type NotifyFn
} from "./types";

interface ConfigWorkspaceProps {
  open: boolean;
  onSaveDefaultPermission: SaveDefaultPermission;
  activePanel: ConfigPanelId;
  onSelectPanel: (panel: ConfigPanelId) => void;
  scope?: ConfigScope;
  onScopeChange?: (scope: ConfigScope) => void;
  editorMode?: "form" | "json";
  onEditorModeChange?: (mode: "form" | "json") => void;
  tuiTab?: "tui" | "keybindings" | "themes";
  onTuiTabChange?: (tab: "tui" | "keybindings" | "themes") => void;
  onClose: () => void;
  appearanceState: AppearanceState;
  browserDark: boolean;
  macAppearance?: MacAppearance;
  quotas?: ProviderQuotasPayload | null;
  onRefreshQuotas?: (force?: boolean) => void;
  onChangeAppearance: (patch: Partial<AppearancePrefs>) => void;
  onReplaceAppearance: (next: AppearanceState) => void;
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
  "general",
  "appearance",
  "models",
  "providers",
  "custom",
  "usage",
  "core",
  "hooks",
  "sandbox",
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
  onSaveDefaultPermission,
  activePanel,
  onSelectPanel,
  scope: controlledScope,
  onScopeChange,
  editorMode: controlledEditorMode,
  onEditorModeChange,
  tuiTab: controlledTuiTab,
  onTuiTabChange,
  onClose,
  appearanceState,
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
  const [appearanceTab, setAppearanceTab] = useState<AppearanceTab>("theme");
  const [destination, setDestination] = useState<SettingLink>();
  const [helpFor, setHelpFor] = useState<ConfigPanelId>();
  const navigate = (id: ConfigPanelId, link?: SettingLink) => {
    setHelpFor(undefined);
    setDestination(link ? { ...link } : undefined);
    if (id === "appearance") setAppearanceTab(link?.tab ?? "theme");
    if (id === "tui" && link) onTuiTabChange?.("tui");
    onSelectPanel(id);
    if (scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0;
  };

  // A panel can resolve its data after navigation. Reveal the exact setting only once.
  useLayoutEffect(() => {
    const body = scrollBodyRef.current;
    if (!destination) return;
    if (!body || !open || destination.panel !== activePanel) {
      setDestination(undefined);
      return;
    }
    let marked: HTMLElement | undefined;
    const reveal = () => {
      const item = Array.from(body.querySelectorAll<HTMLElement>("[data-setting]"))
        .find(el => el.dataset.setting === uiText(destination.label));
      if (!item) return false;
      for (let node = item.parentElement; node && node !== body; node = node.parentElement) {
        if (node instanceof HTMLDetailsElement) node.open = true;
      }
      marked = item;
      item.tabIndex = -1;
      item.dataset.found = "true";
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block:"center", inline:"nearest" });
      return true;
    };
    const observer = new MutationObserver(() => { if (reveal()) observer.disconnect(); });
    if (!reveal()) observer.observe(body, { childList:true, subtree:true });
    const timer = window.setTimeout(() => setDestination(undefined), 3500);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      if (marked) { delete marked.dataset.found; marked.removeAttribute("tabindex"); }
    };
  }, [destination, activePanel, open]);

  const [openAcpPermissions, setOpenAcpPermissions] = useState(false);
  useLayoutEffect(() => {
    if (helpFor !== activePanel) setHelpFor(undefined);
    if (scrollBodyRef.current && destination?.panel !== activePanel) scrollBodyRef.current.scrollTop = 0;
  }, [activePanel, appearanceTab]);

  const badgeSeqRef = useRef(0);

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

  if (!open) return null;

  return (
    <div class="config-ws-shell config-ws-host">
      <div ref={workspaceRef} class="config-workspace" role="region" tabIndex={-1} aria-label={uiText("Pi Studio 配置中心")}>
      <ConfigNav
        activePanel={activePanel}
        onSelectPanel={navigate}
        onBackToChat={onClose}
        projectUntrusted={projectUntrusted}
        mcpCount={mcpCount}
      />

      <div class="cfg-main-col" data-panel={activePanel} onInput={clearReceipt} onClick={clearReceipt}
        data-layout={WIDE_PANELS.has(activePanel) ? "wide" : "standard"}>
        <header class="cfg-header">
          <div class="cfg-header-inner">
            <div class="cfg-header-title-wrap">
              <div class="cfg-page-title-row">
                <h1 class="cfg-header-title">{uiText(panelMeta.label)}</h1>
                <button type="button" class="settings-about" aria-label={uiText("如何使用这一页")}
                  aria-expanded={helpFor === activePanel} aria-controls="settings-help"
                  onClick={() => {
                    setHelpFor(helpFor === activePanel ? undefined : activePanel);
                    if (scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0;
                  }}><HelpCircleIcon size={16} /></button>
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
          <aside id="settings-help" class="settings-help" hidden={helpFor !== activePanel}>
            {uiText(PANEL_HELP[activePanel])}
          </aside>
          <PageSaveTarget.Provider value={saveTarget}>
            {activePanel === "appearance" || activePanel === "general" ? (
              <AppearancePanel
                key={activePanel}
                general={activePanel === "general"}
                onSaveDefaultPermission={onSaveDefaultPermission}
                models={availableModels}
                tab={appearanceTab}
                onTab={tab => { setDestination(undefined); setAppearanceTab(tab); }}
                navigate={navigate}
                appearanceState={appearanceState}
                browserDark={browserDark}
                macAppearance={macAppearance}
                onChangeAppearance={onChangeAppearance}
                onReplaceAppearance={onReplaceAppearance}
                onUndoAppearance={onUndoAppearance}
              />
            ) : null}

            {activePanel === "service" ? (
              <ServicePanel
                projectId={activeProject?.projectId}
                modelCount={availableModels.length}
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                serviceRestarting={serviceRestarting}
                onRestartService={onRestartService}
                onInstallManagedPi={onInstallManagedPi}
                welcomeGuideCompleted={welcomeGuideCompleted}
                onResetWelcomeGuide={onResetWelcomeGuide}
                onServiceStopped={onServiceStopped}
              />
            ) : null}

            {activePanel === "images" ? (
              <div class="cfg-panel-inner">
                <ImageGenerationSettings
                  active
                  configRevision={configRevision}
                  lastConfigResource={lastConfigResource}
                  onOpenProviders={() => onSelectPanel("providers")}
                />
              </div>
            ) : null}

            {activePanel === "models" ? (
              <ModelsPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                onConfigSynced={onConfigSynced}
                onNotify={notifyInSettings}
                onOpenProviders={() => onSelectPanel("providers")}
              />
            ) : null}

            {activePanel === "providers" ? (
              <ProvidersPanel
                onOpenModels={() => onSelectPanel("models")}
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                quotas={quotas}
                onRefreshQuotas={onRefreshQuotas}
                onConfigSynced={onConfigSynced}
                onNotify={notifyInSettings}
              />
            ) : null}

            {activePanel === "custom" ? (
              <CustomEndpointsPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                editorMode={editorMode}
                onRefreshQuotas={onRefreshQuotas}
                onConfigSynced={onConfigSynced}
                onNotify={notifyInSettings}
              />
            ) : null}

            {activePanel === "usage" ? <UsagePanel active /> : null}

            {activePanel === "memory" ? (
              <MemoryPanel
                active
                projectId={activeProject?.projectId}
                projectName={activeProject?.name}
                availableModels={availableModels}
                onNotify={notifyInSettings}
              />
            ) : null}

            {activePanel === "core" ? (
              <CoreSettingsPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                scope={effectiveScope}
                project={activeProject}
                editorMode={editorMode}
                onNotify={notifyInSettings}
                onTrustRequired={handleTrustRequired}
              />
            ) : null}

            {activePanel === "hooks" ? (
              <HooksPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                scope={effectiveScope}
                project={activeProject}
                onNotify={notifyInSettings}
                onOpenTrust={() => onSelectPanel("trust")}
              />
            ) : null}

            {activePanel === "sandbox" ? (
              <SandboxPanel
                active
                project={activeProject}
                configRevision={configRevision}
                onNotify={notifyInSettings}
              />
            ) : null}

            {activePanel === "trust" ? (
              <TrustPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                project={activeProject}
                onNotify={notifyInSettings}
                onTrustUpdated={handleTrustRequired}
              />
            ) : null}

            {activePanel === "context" ? (
              <ContextFilesPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                project={activeProject}
                onNotify={notifyInSettings}
                onTrustRequired={handleTrustRequired}
              />
            ) : null}

            {activePanel === "packages" ? (
              <PackagesPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                scope={effectiveScope}
                project={activeProject}
                onNotify={notifyInSettings}
                onTrustRequired={handleTrustRequired}
                onOpenModels={() => onSelectPanel("models")}
                onConfigSynced={() => onConfigSynced()}
                openAcpPermissions={openAcpPermissions}
                onAcpPermissionsOpened={() => setOpenAcpPermissions(false)}
              />
            ) : null}

            {activePanel === "computer-use" ? (
              <ComputerControlsPanel
                onOpenAcpPermissions={() => {
                  setOpenAcpPermissions(true);
                  onSelectPanel("packages");
                }}
              />
            ) : null}

            {activePanel === "mcp" ? (
              <McpPanel
                active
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

            {activePanel === "agents" ? (
              <AgentsPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                scope={effectiveScope}
                project={activeProject}
                availableModels={availableModels}
                onNotify={notifyInSettings}
              />
            ) : null}

            {activePanel === "skills" ? (
              <SkillsPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                scope={effectiveScope}
                project={activeProject}
                onNotify={notifyInSettings}
                onTrustRequired={handleTrustRequired}
              />
            ) : null}

            {activePanel === "prompts" ? (
              <PromptsPanel
                active
                configRevision={configRevision}
                lastConfigResource={lastConfigResource}
                scope={effectiveScope}
                project={activeProject}
                onNotify={notifyInSettings}
                onTrustRequired={handleTrustRequired}
              />
            ) : null}

            {activePanel === "tui" ? (
              <TuiAdvancedPanel
                active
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
          </PageSaveTarget.Provider>
        </div>
      </div>
      </div>
    </div>
  );
}
