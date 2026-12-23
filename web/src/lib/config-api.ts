import { ApiError, apiFetch } from "./api";
import type {
  AgentsOverviewPayload,
  CodebaseIntelOverviewPayload,
  ConfigScope,
  ContextFileContent,
  ContextFilesPayload,
  DefaultProjectTrust,
  DualScopeSettingsPayload,
  HookConfigDocument,
  HooksOverviewPayload,
  KeybindingsPayload,
  LspCustomServerConfig,
  LspOverviewPayload,
  OsSandboxNetworkMode,
  OsSandboxOverviewPayload,
  McpImportApplyItem,
  McpImportScanPayload,
  McpOAuthFlowState,
  McpServerTestResult,
  McpServersPayload,
  PackageRegistryResult,
  PackageResourceFilters,
  PackagesOverviewPayload,
  PromptsOverviewPayload,
  RawConfigPayload,
  SkillsOverviewPayload,
  ThemesOverviewPayload,
  ThinkingLevel,
  TrustStoreAudit,
  TrustStoreState
} from "@shared/types";

function withProjectQuery(base: string, projectId?: string | null, extra?: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  if (projectId) params.set("projectId", projectId);
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== "") params.set(k, v);
    }
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

// 1. Dual-scope settings.json
export function fetchDualScopeSettings(projectId?: string | null): Promise<DualScopeSettingsPayload> {
  return apiFetch<DualScopeSettingsPayload>(withProjectQuery("/api/config/settings", projectId));
}

export function saveDualScopeSettings(params: {
  scope: ConfigScope;
  projectId?: string | null;
  patch: Record<string, unknown>;
  resetKeys?: string[];
}): Promise<DualScopeSettingsPayload & { trustRequired?: boolean; reloaded?: number; deferred?: number }> {
  return apiFetch("/api/config/settings", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

// 2. Schema-validated raw JSON round-trip (auth.json / mcp-auth.json blocked with 403 server-side)
export function fetchRawConfig(params: {
  file: "settings" | "mcp" | "models" | "keybindings" | "theme";
  scope: ConfigScope;
  projectId?: string | null;
  themeName?: string;
}): Promise<RawConfigPayload> {
  return apiFetch<RawConfigPayload>(
    withProjectQuery("/api/config/raw", params.projectId, {
      file: params.file,
      scope: params.scope,
      themeName: params.themeName
    })
  );
}

export async function saveRawConfig(params: {
  file: "settings" | "mcp" | "models" | "keybindings" | "theme";
  scope: ConfigScope;
  projectId?: string | null;
  themeName?: string;
  rawText: string;
  expectedRevision?: string;
  allowWarnings?: boolean;
}): Promise<
  RawConfigPayload & {
    saved: boolean;
    trustRequired?: boolean;
    reloaded?: number;
    deferred?: number;
  }
> {
  try {
    const res = await apiFetch<RawConfigPayload & { trustRequired?: boolean; reloaded?: number; deferred?: number }>(
      "/api/config/raw",
      {
        method: "PUT",
        body: JSON.stringify(params)
      }
    );
    return { ...res, saved: true };
  } catch (err) {
    if (err instanceof ApiError && err.status === 422 && err.payload && typeof err.payload === "object") {
      return { ...(err.payload as RawConfigPayload), saved: false };
    }
    throw err;
  }
}

// 3. Trust ledger & audit
export function fetchTrustStore(): Promise<TrustStoreState> {
  return apiFetch<TrustStoreState>("/api/trust");
}

export function fetchProjectTrustAudit(projectId: string): Promise<TrustStoreAudit> {
  return apiFetch<TrustStoreAudit>(withProjectQuery("/api/trust/audit", projectId));
}

export function setProjectTrustDecision(params: {
  projectId?: string | null;
  path?: string;
  decision: boolean | null;
}): Promise<{ store: TrustStoreState; audit: TrustStoreAudit; reloaded?: number; deferred?: number }> {
  return apiFetch("/api/trust", {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function setDefaultProjectTrustApi(
  defaultProjectTrust: DefaultProjectTrust
): Promise<{ store: TrustStoreState; reloaded?: number; deferred?: number }> {
  return apiFetch("/api/trust/default", {
    method: "PUT",
    body: JSON.stringify({ defaultProjectTrust })
  });
}

// 4. Context & system prompt markdown files
export function fetchContextFiles(projectId?: string | null): Promise<ContextFilesPayload> {
  return apiFetch<ContextFilesPayload>(withProjectQuery("/api/context-files", projectId));
}

export function fetchContextFileContent(id: string, projectId?: string | null): Promise<ContextFileContent> {
  return apiFetch<ContextFileContent>(withProjectQuery("/api/context-files/content", projectId, { id }));
}

export function saveContextFileContent(params: {
  id: string;
  content: string;
  projectId?: string | null;
}): Promise<ContextFileContent & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/context-files/content", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

// 5. Pi packages & registry
export function fetchPackagesOverview(projectId?: string | null): Promise<PackagesOverviewPayload> {
  return apiFetch<PackagesOverviewPayload>(withProjectQuery("/api/packages", projectId));
}

export function installPiPackageApi(params: {
  source: string;
  scope: ConfigScope;
  projectId?: string | null;
}): Promise<PackagesOverviewPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/packages/install", {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function removePiPackageApi(params: {
  source: string;
  scope: ConfigScope;
  projectId?: string | null;
}): Promise<PackagesOverviewPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/packages/remove", {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function updatePiPackagesApi(params: {
  source?: string;
  projectId?: string | null;
}): Promise<PackagesOverviewPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/packages/update", {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function updatePackageFiltersApi(params: {
  source: string;
  scope: ConfigScope;
  projectId?: string | null;
  filters?: PackageResourceFilters;
  builtinEnabled?: boolean;
}): Promise<PackagesOverviewPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/packages/filters", {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function searchPackageRegistryApi(query: string, page = 0): Promise<PackageRegistryResult> {
  return apiFetch<PackageRegistryResult>(
    withProjectQuery("/api/packages/registry", null, { q: query, page: String(page) })
  );
}

// 6. Universal MCP Control Center & Importer
export function fetchMcpServers(projectId?: string | null): Promise<McpServersPayload> {
  return apiFetch<McpServersPayload>(withProjectQuery("/api/mcp/servers", projectId));
}

export function upsertMcpServerApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  name: string;
  config: Record<string, unknown>;
  allowWarnings?: boolean;
}): Promise<McpServersPayload & { trustRequired?: boolean; reloaded?: number; deferred?: number }> {
  return apiFetch("/api/mcp/servers", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

export function deleteMcpServerApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  name: string;
}): Promise<McpServersPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/mcp/servers", {
    method: "DELETE",
    body: JSON.stringify(params)
  });
}

export function setMcpAutoEnableCodemodeApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  autoEnableCodemode: boolean | null;
}): Promise<McpServersPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/mcp/settings", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

export function testSingleMcpServerApi(params: {
  name: string;
  scope: ConfigScope;
  projectId?: string | null;
}): Promise<McpServerTestResult> {
  return apiFetch<McpServerTestResult>(`/api/mcp/servers/${encodeURIComponent(params.name)}/test`, {
    method: "POST",
    body: JSON.stringify({ scope: params.scope, projectId: params.projectId })
  });
}

export function startMcpLoginApi(params: {
  name: string;
  scope: ConfigScope;
  projectId?: string | null;
}): Promise<McpOAuthFlowState> {
  return apiFetch<McpOAuthFlowState>(`/api/mcp/servers/${encodeURIComponent(params.name)}/login`, {
    method: "POST",
    body: JSON.stringify({ scope: params.scope, projectId: params.projectId })
  });
}

export function pollMcpLoginApi(flowId: string): Promise<McpOAuthFlowState> {
  return apiFetch<McpOAuthFlowState>(`/api/mcp/login/${encodeURIComponent(flowId)}`);
}

export function submitMcpLoginInputApi(flowId: string, value: string): Promise<McpOAuthFlowState> {
  return apiFetch<McpOAuthFlowState>(`/api/mcp/login/${encodeURIComponent(flowId)}/input`, {
    method: "POST",
    body: JSON.stringify({ value })
  });
}

export function cancelMcpLoginApi(flowId: string): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/api/mcp/login/${encodeURIComponent(flowId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function logoutMcpServerApi(params: {
  name: string;
  scope: ConfigScope;
  projectId?: string | null;
}): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/api/mcp/servers/${encodeURIComponent(params.name)}/logout`, {
    method: "POST",
    body: JSON.stringify({ scope: params.scope, projectId: params.projectId })
  });
}

export function fetchMcpLogApi(): Promise<{ exists: boolean; content: string }> {
  return apiFetch<{ exists: boolean; content: string }>("/api/mcp/log");
}

export function scanMcpImportApi(projectId?: string | null): Promise<McpImportScanPayload> {
  return apiFetch<McpImportScanPayload>(withProjectQuery("/api/mcp/import/scan", projectId));
}

export function applyMcpImportApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  items: McpImportApplyItem[];
}): Promise<{
  imported: string[];
  skipped: string[];
  payload: McpServersPayload;
  trustRequired: boolean;
  reloaded?: number;
  deferred?: number;
}> {
  return apiFetch("/api/mcp/import/apply", {
    method: "POST",
    body: JSON.stringify(params)
  });
}

// 7. Skills & Prompt Templates
export function fetchSkillsOverview(projectId?: string | null): Promise<SkillsOverviewPayload> {
  return apiFetch<SkillsOverviewPayload>(withProjectQuery("/api/skills", projectId));
}

export function upsertSkillApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  dirName: string;
  name: string;
  description: string;
  disableModelInvocation?: boolean;
  body: string;
  rawMarkdown?: string;
}): Promise<SkillsOverviewPayload & { trustRequired?: boolean; reloaded?: number; deferred?: number }> {
  return apiFetch("/api/skills", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

export function deleteSkillApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  dirName: string;
}): Promise<SkillsOverviewPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/skills", {
    method: "DELETE",
    body: JSON.stringify(params)
  });
}

export function fetchPromptsOverview(projectId?: string | null): Promise<PromptsOverviewPayload> {
  return apiFetch<PromptsOverviewPayload>(withProjectQuery("/api/prompts", projectId));
}

export function upsertPromptApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  fileName: string;
  description: string;
  argumentHint?: string;
  body: string;
}): Promise<PromptsOverviewPayload & { trustRequired?: boolean; reloaded?: number; deferred?: number }> {
  return apiFetch("/api/prompts", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

export function deletePromptApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  fileName: string;
}): Promise<PromptsOverviewPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/prompts", {
    method: "DELETE",
    body: JSON.stringify(params)
  });
}

// 8. Keybindings & Themes
export function fetchKeybindingsApi(): Promise<KeybindingsPayload> {
  return apiFetch<KeybindingsPayload>("/api/config/keybindings");
}

export function saveKeybindingsApi(params: {
  bindings: Record<string, string | string[]>;
  allowWarnings?: boolean;
}): Promise<KeybindingsPayload> {
  return apiFetch<KeybindingsPayload>("/api/config/keybindings", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

export function fetchThemesOverview(projectId?: string | null): Promise<ThemesOverviewPayload> {
  return apiFetch<ThemesOverviewPayload>(withProjectQuery("/api/config/themes", projectId));
}

export function upsertThemeApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  name: string;
  rawText: string;
  allowWarnings?: boolean;
}): Promise<ThemesOverviewPayload & { trustRequired?: boolean }> {
  return apiFetch("/api/config/themes", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

export function deleteThemeApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  name: string;
}): Promise<ThemesOverviewPayload> {
  return apiFetch<ThemesOverviewPayload>("/api/config/themes", {
    method: "DELETE",
    body: JSON.stringify(params)
  });
}

// 9. Multi-Agent Role Presets
export function fetchAgentsOverview(projectId?: string | null): Promise<AgentsOverviewPayload> {
  return apiFetch<AgentsOverviewPayload>(withProjectQuery("/api/config/agents", projectId));
}

export function upsertAgentRoleApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  name: string;
  description: string;
  model?: string;
  thinking?: ThinkingLevel | "";
  tools: string[];
  body: string;
}): Promise<AgentsOverviewPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/config/agents", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

export function deleteAgentRoleApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  name: string;
}): Promise<AgentsOverviewPayload & { reloaded?: number; deferred?: number }> {
  return apiFetch("/api/config/agents", {
    method: "DELETE",
    body: JSON.stringify(params)
  });
}

// 10. Deterministic Lifecycle Hooks
export function fetchHooksOverview(projectId?: string | null): Promise<HooksOverviewPayload> {
  return apiFetch<HooksOverviewPayload>(withProjectQuery("/api/config/hooks", projectId));
}

export function saveHooksConfigApi(params: {
  scope: ConfigScope;
  projectId?: string | null;
  document: HookConfigDocument;
}): Promise<HooksOverviewPayload> {
  return apiFetch<HooksOverviewPayload>("/api/config/hooks", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

// 11. LSP Code Intelligence
export function fetchLspOverview(projectId?: string | null): Promise<LspOverviewPayload> {
  return apiFetch<LspOverviewPayload>(withProjectQuery("/api/config/lsp", projectId));
}

export function saveLspSettingsApi(params: {
  projectId?: string | null;
  enabled?: boolean;
  postEditDiagnostics?: boolean;
  customServers?: Record<string, LspCustomServerConfig>;
}): Promise<LspOverviewPayload> {
  return apiFetch<LspOverviewPayload>("/api/config/lsp", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

// 12. OS-Level Kernel Sandbox & Egress Domain Allowlist
export function fetchOsSandboxOverview(projectId?: string | null): Promise<OsSandboxOverviewPayload> {
  return apiFetch<OsSandboxOverviewPayload>(withProjectQuery("/api/config/sandbox", projectId));
}

export function saveOsSandboxSettingsApi(params: {
  projectId?: string | null;
  enabled?: boolean;
  networkMode?: OsSandboxNetworkMode;
  allowedDomains?: string[];
  extraWritablePaths?: string[];
  sandboxInFullMode?: boolean;
}): Promise<OsSandboxOverviewPayload> {
  return apiFetch<OsSandboxOverviewPayload>("/api/config/sandbox", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

// 13. Incremental Repo Map & Codebase Intelligence
export function fetchCodebaseIntelOverview(
  projectId?: string | null,
  rebuild = false
): Promise<CodebaseIntelOverviewPayload> {
  return apiFetch<CodebaseIntelOverviewPayload>(
    withProjectQuery("/api/config/codebase-intel", projectId, rebuild ? { rebuild: "1" } : undefined)
  );
}

export function saveCodebaseIntelSettingsApi(params: {
  projectId?: string | null;
  enabled?: boolean;
  defaultMaxTokens?: number;
}): Promise<CodebaseIntelOverviewPayload> {
  return apiFetch<CodebaseIntelOverviewPayload>("/api/config/codebase-intel", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}
