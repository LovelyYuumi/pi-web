import { HistoryDeltaBuffer } from "./session-updates";
import { DEFER_HISTORY_AT, RECENT_TURN_COUNT } from "@shared/types";
import { uiText, serverText } from "./i18n";
import type {
  AcpPermissionMode,
  AcpPermissionOverride,
  AcpPermissionsSettings,
  AgentSetupAction,
  AutomationDefinition,
  AutomationMisfirePolicy,
  AutomationMode,
  AutomationRunRecord,
  AutomationsOverviewPayload,
  AvailableEditorInfo,
  BatchManageSessionsResult,
  BgProcessInfo,
  BgProcessLogsResult,
  CheckpointPreviewResponse,
  CheckpointRevertRequest,
  CheckpointRevertResponse,
  ResendRequest,
  ResendResult,
  ClearedSessionQueue,
  CustomProviderUpsertInput,
  DaemonStatusPayload,
  ExternalEditorId,
  ExtensionDialogResponsePayload,
  ForkSessionRequest,
  ForkSessionResponse,
  FsBrowseResponse,
  GitAiCommitMessageResult,
  GitBranchesResponse,
  GitCommitDiffResponse,
  GitCommitFilesResponse,
  GitCommitResult,
  GitCompareDiffResponse,
  GitCompareFilesResponse,
  GitCreatePrRequest,
  GitCreatePrResult,
  GitDeleteBranchResult,
  GitDiscardFileItem,
  GitFetchResult,
  GitFileDiffResponse,
  GitFolderStatus,
  GitLogResponse,
  GitPullMode,
  GitPushResult,
  GitRemoteDeliveryStatus,
  GitSyncActionResult,
  GhCiFailedLogPayload,
  GhCiPrOverviewPayload,
  GhPrCommentReplyResult,
  ReviewFindingStatus,
  StructuredPlanPayload,
  StructuredReviewResult,
  TaskBoardNodeView,
  TaskBoardStatus,
  TaskBoardSummary,
  TaskBoardView,
  TaskNodeStatus,
  HandoffGenerateResponse,
  HistoricalSessionMeta,
  ImageContent,
  RecalledFollowUp,
  ImageGenerationSettings,
  LegacyAntigravityStatus,
  LivePreviewSessionPayload,
  LocateDomSourceResponse,
  MagpieActionKind,
  MagpieQoderSite,
  MagpieStatusInfo,
  MemoryLessonDraft,
  MemoryLessonPreviewPayload,
  MemoryLessonTarget,
  MemoryNoteInfo,
  MemoryOverviewPayload,
  MemorySettings,
  MissionControlPayload,
  ModelConfigPayload,
  NativeDirectoryPickResult,
  PickedDomElementPayload,
  PlatformCapabilities,
  ProjectAgentsInitResponse,
  ProjectAgentsWriteResponse,
  ProviderLoginFlowState,
  ProviderQuotasPayload,
  ProviderStatusInfo,
  QoderPermissionMode,
  QuotaHistoryPayload,
  RegisteredProject,
  SafeCustomProviderConfig,
  SessionContextBreakdown,
  SessionRecapResponse,
  SessionRepoMapPayload,
  SessionSnapshot,
  SideQuestionMessage,
  SideQuestionResponse,
  SessionLibrary,
  SessionLibraryAction,
  SessionLocation,
  SessionPermissionMode,
  SessionPermissionState,
  SessionUiStatePatchRequest,
  SessionUiStateSnapshot,
  SessionTreeResponse,
  SubagentRunDetail,
  TerminalSessionInfo,
  TextAttachmentPreviewResponse,
  ThinkingLevel,
  ThirdPartyAgentId,
  ThirdPartyAgentStatus,
  TreeNavigateRequest,
  TreeNavigateResponse,
  TurnFileDiffResponse,
  TurnRevertResponse,
  UsageAnalyticsPayload,
  UsageAnalyticsRange,
  WebPagePreviewResult,
  WebBrowserMode,
  WebToolsStatus,
  WorktreeBringBackResult,
  WorktreeCleanupCheck,
  WorktreeDiffSummary,
  WorktreeRecord,
  WorktreeSetupRunResult,
  WorktreeSetupScriptInfo,
  WorkspaceFileIndexResponse,
  WorkspaceFilePreview,
  WorkspaceTreeEntry,
  SessionTextMatch,
  WsServerMessage,
  WsTerminalServerMessage
} from "@shared/types";

let csrfToken = "";

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

export class ApiError extends Error {
  readonly status: number;
  readonly isRouteNotFound: boolean;
  readonly isUnauthorized: boolean;
  readonly payload?: unknown;

  constructor(
    message: string,
    status: number,
    opts?: { isRouteNotFound?: boolean; isUnauthorized?: boolean; payload?: unknown }
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.isRouteNotFound = Boolean(opts?.isRouteNotFound);
    this.isUnauthorized = Boolean(opts?.isUnauthorized);
    this.payload = opts?.payload;
  }
}

let apiErrorListeners: {
  onRouteNotFound?: () => void;
  onUnauthorized?: () => void;
} = {};

export function setApiErrorListeners(listeners: {
  onRouteNotFound?: () => void;
  onUnauthorized?: () => void;
}): void {
  apiErrorListeners = listeners;
}

export async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || "GET").toUpperCase();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined)
  };
  if (method !== "GET" && method !== "HEAD") {
    headers["Content-Type"] = "application/json";
    if (csrfToken) {
      headers["x-pi-web-csrf"] = csrfToken;
    }
  }
  const res = await fetch(url, { ...init, headers, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const rawErr = (data as { error?: string }).error || "";
    if (res.status === 404 && rawErr === "API route not found") {
      apiErrorListeners.onRouteNotFound?.();
      throw new ApiError(
        uiText("本地后台服务版本过旧（缺少该接口），请在终端运行 piw restart 重启服务后刷新页面"),
        404,
        { isRouteNotFound: true, payload: data }
      );
    }
    if (res.status === 401 && url !== "/api/auth/exchange") {
      apiErrorListeners.onUnauthorized?.();
      throw new ApiError(serverText(rawErr) || uiText("访问凭证已失效，请重新连接"), 401, {
        isUnauthorized: true,
        payload: data
      });
    }
    throw new ApiError(serverText(rawErr) || uiText("请求失败 ({0})", res.status), res.status, {
      payload: data
    });
  }
  return data as T;
}

export async function checkAuthSession(signal?: AbortSignal): Promise<{
  authenticated: boolean;
  csrfToken?: string;
  instanceId?: string;
  stopping?: boolean;
  buildId?: string;
  staleBuild?: boolean;
  canRestart?: boolean;
}> {
  const res = await apiFetch<{
    authenticated: boolean;
    csrfToken?: string;
    instanceId?: string;
    stopping?: boolean;
    buildId?: string;
    staleBuild?: boolean;
    canRestart?: boolean;
  }>("/api/auth/session", signal ? { signal } : undefined);
  if (res.csrfToken) setCsrfToken(res.csrfToken);
  return res;
}

export async function exchangeAuthCode(code: string, signal?: AbortSignal): Promise<{ authenticated: boolean; csrfToken: string; projectId?: string }> {
  const res = await apiFetch<{ authenticated: boolean; csrfToken: string; projectId?: string }>(
    "/api/auth/exchange",
    {
      method: "POST",
      signal,
      body: JSON.stringify({ code })
    }
  );
  setCsrfToken(res.csrfToken);
  return res;
}

export function fetchProjects(options?: { includeSessions?: boolean; firstProject?: string }): Promise<{
  projects: RegisteredProject[];
  standalone?: RegisteredProject;
  sessionsByProject?: Record<string, HistoricalSessionMeta[]>;
}> {
  if (options?.firstProject) return apiFetch("/api/projects?firstProject=" + encodeURIComponent(options.firstProject));
  return apiFetch(options?.includeSessions === false ? "/api/projects?includeSessions=0" : "/api/projects");
}

export function createProject(payload: {
  name?: string;
  folders: string[];
  defaultFolderPath?: string;
}): Promise<{ project: RegisteredProject }> {
  return apiFetch("/api/projects", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function fetchSessionLibrary(projectId: string, signal?: AbortSignal): Promise<SessionLibrary> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/session-library`, { signal });
}

export function findSessionText(projectId: string, q: string, signal: AbortSignal, location = "active") {
  const params = new URLSearchParams({ q, location });
  return apiFetch<{ matches: SessionTextMatch[]; truncated: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/sessions/search?${params}`, { signal });
}

export function manageSession(projectId: string, session: HistoricalSessionMeta, from: SessionLocation, action: SessionLibraryAction): Promise<SessionLibrary> {
  const { folderId, sessionId, fileName } = session;
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/session-library`, {
    method: "POST", body: JSON.stringify({ folderId, sessionId, fileName, from, action })
  });
}

export function manageSessionsBatch(
  projectId: string,
  sessions: HistoricalSessionMeta[],
  from: SessionLocation,
  action: SessionLibraryAction
): Promise<BatchManageSessionsResult> {
  const items = sessions.map(({ folderId, sessionId, fileName }) => ({ folderId, sessionId, fileName }));
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/session-library/batch`, {
    method: "POST",
    body: JSON.stringify({ items, from, action })
  });
}

export function cloneProjectSession(projectId: string, session: HistoricalSessionMeta): Promise<{ snapshot: SessionSnapshot }> {
  const { folderId, sessionId, fileName } = session;
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions/clone`, {
    method: "POST", body: JSON.stringify({ folderId, sessionId, fileName })
  });
}

export function updateProject(
  projectId: string,
  patch: { name?: string; defaultFolderId?: string }
): Promise<{ project: RegisteredProject }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: "PATCH",
    body: JSON.stringify(patch)
  });
}

export function deleteProject(projectId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: "DELETE",
    body: JSON.stringify({})
  });
}

export function addProjectFolder(
  projectId: string,
  path: string,
  makeDefault = false,
  reconnect = false
): Promise<{ project: RegisteredProject }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/folders`, {
    method: "POST",
    body: JSON.stringify({ path, makeDefault, reconnect })
  });
}

export function removeProjectFolder(
  projectId: string,
  folderId: string
): Promise<{ project: RegisteredProject }> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/folders/${encodeURIComponent(folderId)}`,
    {
      method: "DELETE",
      body: JSON.stringify({})
    }
  );
}

export function browseFs(path?: string, showHidden = false): Promise<FsBrowseResponse> {
  const params = new URLSearchParams();
  if (path) params.set("path", path);
  if (showHidden) params.set("showHidden", "1");
  const qs = params.toString();
  return apiFetch(`/api/fs/browse${qs ? `?${qs}` : ""}`);
}

export function pickNativeDirectory(): Promise<NativeDirectoryPickResult> {
  return apiFetch("/api/fs/pick-directory", {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function fetchProjectTree(
  projectId: string,
  folderId?: string,
  relPath = "",
  showHidden = false,
  offset = 0,
  revision?: string
): Promise<{ folderId: string; relPath: string; entries: WorkspaceTreeEntry[]; total?: number; offset?: number; revision?: string }> {
  const params = new URLSearchParams();
  if (offset) params.set("offset", String(offset));
  if (offset && revision) params.set("revision", revision);
  if (folderId) params.set("folderId", folderId);
  if (relPath) params.set("relPath", relPath);
  if (showHidden) params.set("showHidden", "1");
  const qs = params.toString();
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/tree${qs ? `?${qs}` : ""}`);
}

export function findProjectFiles(projectId: string, folderId: string, q: string, hidden: boolean, signal: AbortSignal) {
  const params = new URLSearchParams({ folderId, q, showHidden: hidden ? "1" : "0" });
  return apiFetch<{ entries: WorkspaceTreeEntry[]; truncated: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/tree?${params}`, { signal });
}

export function fetchProjectFile(
  projectId: string,
  folderId: string,
  relPath: string
): Promise<WorkspaceFilePreview> {
  const params = new URLSearchParams({ folderId, relPath });
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/file?${params.toString()}`);
}

export async function pollProjectFile(
  projectId: string,
  folderId: string,
  relPath: string,
  sinceMtimeMs: number,
  sinceSize?: number
): Promise<WorkspaceFilePreview | null> {
  const params = new URLSearchParams({
    folderId,
    relPath,
    sinceMtimeMs: String(sinceMtimeMs),
    ...(typeof sinceSize === "number" && Number.isFinite(sinceSize) ? { sinceSize: String(sinceSize) } : {})
  });
  const res = await apiFetch<WorkspaceFilePreview | { unchanged: true; mtimeMs: number; size?: number }>(
    `/api/projects/${encodeURIComponent(projectId)}/file?${params.toString()}`
  );
  if ("unchanged" in res && res.unchanged) return null;
  return res as WorkspaceFilePreview;
}

export function saveProjectFile(
  projectId: string,
  payload: {
    folderId: string;
    relPath: string;
    content: string;
    expectedMtimeMs?: number;
    expectedSize?: number;
    force?: boolean;
  }
): Promise<WorkspaceFilePreview> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/file`, {
    method: "PUT",
    body: JSON.stringify(payload)
  });
}

export function createProjectPreviewSession(
  projectId: string,
  folderId: string,
  relPath: string
): Promise<{ url: string }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/preview-session`, {
    method: "POST",
    body: JSON.stringify({ folderId, relPath })
  });
}

export function fetchExternalFile(absPath: string): Promise<WorkspaceFilePreview> {
  const params = new URLSearchParams({ path: absPath });
  return apiFetch(`/api/external-file?${params.toString()}`);
}

export async function pollExternalFile(
  absPath: string,
  sinceMtimeMs: number,
  sinceSize?: number
): Promise<WorkspaceFilePreview | null> {
  const params = new URLSearchParams({
    path: absPath,
    sinceMtimeMs: String(sinceMtimeMs),
    ...(typeof sinceSize === "number" && Number.isFinite(sinceSize) ? { sinceSize: String(sinceSize) } : {})
  });
  const res = await apiFetch<WorkspaceFilePreview | { unchanged: true; mtimeMs: number; size?: number }>(
    `/api/external-file?${params.toString()}`
  );
  if ("unchanged" in res && res.unchanged) return null;
  return res as WorkspaceFilePreview;
}

export function saveExternalFile(payload: {
  path: string;
  content: string;
  expectedMtimeMs?: number;
  expectedSize?: number;
  force?: boolean;
}): Promise<WorkspaceFilePreview> {
  return apiFetch("/api/external-file", {
    method: "PUT",
    body: JSON.stringify(payload)
  });
}

export function createExternalPreviewSession(absPath: string): Promise<{ url: string }> {
  return apiFetch("/api/external-preview-session", {
    method: "POST",
    body: JSON.stringify({ path: absPath })
  });
}

export function fetchSubagentDetail(sessionKey: string, runId: string): Promise<{ run: SubagentRunDetail }> {
  return apiFetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/subagents/${encodeURIComponent(runId)}`
  );
}

export function cancelSubagentRun(sessionKey: string, runId: string): Promise<{ ok: boolean }> {
  return apiFetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/subagents/${encodeURIComponent(runId)}/cancel`,
    {
      method: "POST",
      body: JSON.stringify({})
    }
  );
}

export function messageSubagentRun(
  sessionKey: string,
  runId: string,
  message: string,
  timeoutMinutes?: number
): Promise<{ ok: boolean; summary: SubagentRunDetail; outputText: string }> {
  return apiFetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/subagents/${encodeURIComponent(runId)}/message`,
    {
      method: "POST",
      body: JSON.stringify({ message, ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}) })
    }
  );
}

export function fetchBgProcessLogs(
  sessionKey: string,
  processId: string,
  tailLines = 80
): Promise<BgProcessLogsResult> {
  return apiFetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/bg-processes/${encodeURIComponent(processId)}/logs?tailLines=${tailLines}`
  );
}

export function stopBgProcessApi(
  sessionKey: string,
  processId: string
): Promise<{ ok: boolean; process: BgProcessInfo }> {
  return apiFetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/bg-processes/${encodeURIComponent(processId)}/stop`,
    { method: "POST", body: JSON.stringify({}) }
  );
}

export function restartBgProcessApi(
  sessionKey: string,
  processId: string
): Promise<{ ok: boolean; process: BgProcessInfo }> {
  return apiFetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/bg-processes/${encodeURIComponent(processId)}/restart`,
    { method: "POST", body: JSON.stringify({}) }
  );
}

export function verifyArtifactUrl(sessionKey: string, fileName: string): string {
  return `/api/sessions/${encodeURIComponent(sessionKey)}/verify-artifacts/${encodeURIComponent(fileName)}`;
}

export function fetchWebPagePreview(url: string, signal?: AbortSignal): Promise<WebPagePreviewResult> {
  return apiFetch("/api/workbench/page-preview", { method: "POST", body: JSON.stringify({ url }), signal });
}

export function revealProjectEntry(projectId: string, folderId: string, relPath: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/reveal`, {
    method: "POST", body: JSON.stringify({ folderId, relPath })
  });
}

export function revealExternalFile(path: string): Promise<{ ok: boolean }> {
  return apiFetch("/api/external-file/reveal", { method: "POST", body: JSON.stringify({ path }) });
}

export function fetchProjectGit(projectId: string, folderId?: string): Promise<{ folders: GitFolderStatus[] }> {
  const qs = folderId ? `?${new URLSearchParams({ folderId }).toString()}` : "";
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git${qs}`);
}

export function fetchProjectGitDiff(
  projectId: string,
  folderId: string,
  relPath: string,
  options?: { full?: boolean }
): Promise<GitFileDiffResponse> {
  const params = new URLSearchParams({ folderId, relPath });
  if (options?.full) params.set("full", "1");
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/diff?${params.toString()}`);
}

export function fetchProjectGitBranches(projectId: string, folderId?: string): Promise<GitBranchesResponse> {
  const params = new URLSearchParams();
  if (folderId) params.set("folderId", folderId);
  const qs = params.toString();
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/branches${qs ? `?${qs}` : ""}`);
}

export function checkoutProjectGitBranch(
  projectId: string,
  payload: { folderId?: string; branch: string; create?: boolean }
): Promise<{ ok: boolean; folderId: string; branch: string; folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/branch`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function deleteProjectGitBranch(
  projectId: string,
  payload: { folderId?: string; branch: string; force?: boolean }
): Promise<GitDeleteBranchResult & { folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/branch-delete`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function fetchProjectGitRemote(
  projectId: string,
  folderId?: string
): Promise<GitFetchResult & { folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/fetch`, {
    method: "POST",
    body: JSON.stringify({ folderId })
  });
}

export function pullProjectGitBranch(
  projectId: string,
  payload: { folderId?: string; mode?: GitPullMode }
): Promise<GitSyncActionResult & { folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/pull`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function mergeProjectGitBranch(
  projectId: string,
  payload: { folderId?: string; sourceRef: string }
): Promise<GitSyncActionResult & { folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/merge`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function rebaseProjectGitBranch(
  projectId: string,
  payload: { folderId?: string; ontoRef: string }
): Promise<GitSyncActionResult & { folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/rebase`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function abortProjectGitOp(
  projectId: string,
  folderId?: string
): Promise<GitSyncActionResult & { folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/abort`, {
    method: "POST",
    body: JSON.stringify({ folderId })
  });
}

export function compareProjectGitRefs(
  projectId: string,
  params: { folderId?: string; base?: string; target?: string; includeUntracked?: boolean },
  signal?: AbortSignal
): Promise<GitCompareFilesResponse> {
  const qs = new URLSearchParams();
  if (params.folderId) qs.set("folderId", params.folderId);
  if (params.base) qs.set("base", params.base);
  if (params.target) qs.set("target", params.target);
  if (params.includeUntracked) qs.set("includeUntracked", "1");
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/compare?${qs.toString()}`, { signal });
}

export function fetchProjectGitCompareDiff(
  projectId: string,
  params: { folderId?: string; base: string; target?: string; path: string; full?: boolean },
  signal?: AbortSignal
): Promise<GitCompareDiffResponse> {
  const qs = new URLSearchParams({ base: params.base, path: params.path });
  if (params.folderId) qs.set("folderId", params.folderId);
  if (params.target) qs.set("target", params.target);
  if (params.full) qs.set("full", "1");
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/compare-diff?${qs.toString()}`, { signal });
}

export function fetchProjectGitLog(
  projectId: string,
  params: { folderId?: string; ref?: string; all?: boolean; q?: string; limit?: number; skip?: number },
  signal?: AbortSignal
): Promise<GitLogResponse> {
  const qs = new URLSearchParams();
  if (params.folderId) qs.set("folderId", params.folderId);
  if (params.ref) qs.set("ref", params.ref);
  if (params.all) qs.set("all", "1");
  if (params.q) qs.set("q", params.q);
  if (typeof params.limit === "number") qs.set("limit", String(params.limit));
  if (typeof params.skip === "number") qs.set("skip", String(params.skip));
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/log?${qs.toString()}`, { signal });
}

export function fetchProjectGitCommitFiles(
  projectId: string,
  params: { folderId?: string; from?: string; to: string },
  signal?: AbortSignal
): Promise<GitCommitFilesResponse> {
  const qs = new URLSearchParams({ to: params.to });
  if (params.folderId) qs.set("folderId", params.folderId);
  if (params.from) qs.set("from", params.from);
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/commit-files?${qs.toString()}`, { signal });
}

export function fetchProjectGitCommitDiff(
  projectId: string,
  params: { folderId?: string; from?: string; to: string; path: string; full?: boolean },
  signal?: AbortSignal
): Promise<GitCommitDiffResponse> {
  const qs = new URLSearchParams({ to: params.to, path: params.path });
  if (params.folderId) qs.set("folderId", params.folderId);
  if (params.from) qs.set("from", params.from);
  if (params.full) qs.set("full", "1");
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/commit-diff?${qs.toString()}`, { signal });
}

export function stageProjectGitFiles(
  projectId: string,
  folderId: string,
  paths: string[]
): Promise<{ ok: boolean; folderId: string; staged: string[]; folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/stage`, {
    method: "POST",
    body: JSON.stringify({ folderId, paths })
  });
}

export function unstageProjectGitFiles(
  projectId: string,
  folderId: string,
  paths: string[]
): Promise<{ ok: boolean; folderId: string; unstaged: string[]; folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/unstage`, {
    method: "POST",
    body: JSON.stringify({ folderId, paths })
  });
}

export function discardProjectGitFiles(
  projectId: string,
  folderId: string,
  files: GitDiscardFileItem[]
): Promise<{ ok: boolean; folderId: string; discarded: string[]; folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/discard`, {
    method: "POST",
    body: JSON.stringify({ folderId, files })
  });
}

export function commitProjectGitChanges(
  projectId: string,
  payload: { folderId?: string; message: string; expectedFingerprint: string }
): Promise<GitCommitResult & { folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/commit`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export type WorktreeListItem = WorktreeRecord & {
  folderId: string;
  hasActiveSession: boolean;
  isBusy: boolean;
  setupScriptPending: boolean;
};

export function fetchProjectWorktrees(projectId: string): Promise<{ worktrees: WorktreeListItem[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/worktrees`);
}

export function createProjectWorktree(
  projectId: string,
  payload: { folderId?: string; taskLabel?: string; baseBranch?: string }
): Promise<{ worktree: WorktreeRecord; setupScript: WorktreeSetupScriptInfo | null; snapshot: SessionSnapshot }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/worktrees`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function fetchWorktreeSetupScript(
  projectId: string,
  worktreeId: string
): Promise<{ setupScript: WorktreeSetupScriptInfo | null }> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/worktrees/${encodeURIComponent(worktreeId)}/setup`
  );
}

export function runWorktreeSetupScriptApi(
  projectId: string,
  worktreeId: string,
  expectedSha256: string
): Promise<WorktreeSetupRunResult> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/worktrees/${encodeURIComponent(worktreeId)}/setup/run`,
    {
      method: "POST",
      body: JSON.stringify({ expectedSha256 })
    }
  );
}

export function fetchWorktreeDiff(projectId: string, worktreeId: string): Promise<WorktreeDiffSummary> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/worktrees/${encodeURIComponent(worktreeId)}/diff`
  );
}

export function bringBackProjectWorktreeApi(
  projectId: string,
  worktreeId: string
): Promise<WorktreeBringBackResult> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/worktrees/${encodeURIComponent(worktreeId)}/bring-back`,
    {
      method: "POST",
      body: JSON.stringify({})
    }
  );
}

export function fetchWorktreeCleanupCheck(projectId: string, worktreeId: string): Promise<WorktreeCleanupCheck> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/worktrees/${encodeURIComponent(worktreeId)}/cleanup-check`
  );
}

export function deleteProjectWorktreeApi(
  projectId: string,
  worktreeId: string,
  opts?: { force?: boolean; deleteBranch?: boolean }
): Promise<{ ok: true; worktreeId: string; removedBranch: boolean }> {
  const params = new URLSearchParams();
  if (opts?.force) params.set("force", "1");
  if (opts?.deleteBranch) params.set("deleteBranch", "1");
  const qs = params.toString();
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/worktrees/${encodeURIComponent(worktreeId)}${qs ? `?${qs}` : ""}`,
    { method: "DELETE" }
  );
}

export function fetchProjectFileSlice(
  projectId: string,
  folderId: string,
  relPath: string,
  startLine: number,
  endLine: number
): Promise<{ relPath: string; startLine: number; endLine: number; totalLines: number; lines: string[] }> {
  const params = new URLSearchParams({
    folderId,
    relPath,
    startLine: String(startLine),
    endLine: String(endLine)
  });
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/file-slice?${params.toString()}`);
}

export function fetchProjectSessions(projectId: string): Promise<{ project: RegisteredProject; sessions: HistoricalSessionMeta[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions`);
}

const recentHistory = { "x-pi-web-history": "recent" };

export function openProjectDefault(projectId: string, draftKeysByFolder?: Record<string, string>, preview = false): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/open`, {
    method: "POST",
    headers: preview ? recentHistory : undefined,
    body: JSON.stringify({ draftKeysByFolder })
  });
}

export function createNewSession(projectId: string, folderId?: string, previousDraftKey?: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions/new`, {
    method: "POST",
    body: JSON.stringify({ folderId, previousDraftKey })
  });
}

export function resumeProjectSession(projectId: string, session: string | HistoricalSessionMeta, preview = false): Promise<{ snapshot: SessionSnapshot }> {
  const selection = typeof session === "string" ? { sessionId: session }
    : { sessionId: session.sessionId, folderId: session.folderId, fileName: session.fileName };
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions/resume`, {
    method: "POST",
    headers: preview ? recentHistory : undefined,
    body: JSON.stringify(selection)
  });
}

export function fetchSessionSnapshot(sessionKey: string, signal?: AbortSignal, preview = false): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/snapshot`, { signal, headers: preview ? recentHistory : undefined });
}

export function forkSession(sessionKey: string, payload: ForkSessionRequest): Promise<ForkSessionResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/fork`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function setSessionPermissionMode(
  sessionKey: string,
  mode: SessionPermissionMode
): Promise<{ permission: SessionPermissionState; snapshot?: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/permission`, {
    method: "POST",
    body: JSON.stringify({ mode })
  });
}

export function fetchDefaultPermissionMode(signal?: AbortSignal): Promise<{ defaultMode: SessionPermissionMode }> {
  return apiFetch("/api/settings/default-permission", { signal });
}

export function setDefaultPermissionMode(
  defaultMode: SessionPermissionMode
): Promise<{ defaultMode: SessionPermissionMode }> {
  return apiFetch("/api/settings/default-permission", {
    method: "PUT",
    body: JSON.stringify({ defaultMode })
  });
}

export function setAcpSessionApproval(sessionKey: string, provider: string, autoApprove: boolean): Promise<{ ok: true }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/acp-approval`, {
    method: "POST",
    body: JSON.stringify({ provider, autoApprove })
  });
}

export function fetchCheckpointPreview(
  sessionKey: string,
  turnId: string
): Promise<CheckpointPreviewResponse> {
  return apiFetch<CheckpointPreviewResponse>(
    `/api/sessions/${encodeURIComponent(sessionKey)}/checkpoint/preview?turnId=${encodeURIComponent(turnId)}`
  );
}

export function revertSessionCheckpoint(
  sessionKey: string,
  req: CheckpointRevertRequest
): Promise<CheckpointRevertResponse> {
  return apiFetch<CheckpointRevertResponse>(
    `/api/sessions/${encodeURIComponent(sessionKey)}/checkpoint/revert`,
    {
      method: "POST",
      body: JSON.stringify(req)
    }
  );
}

export function rewindAndResend(sessionKey: string, req: ResendRequest): Promise<ResendResult> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/checkpoint/resend`, {
    method: "POST", body: JSON.stringify(req)
  });
}

export function fetchSessionTree(sessionKey: string): Promise<SessionTreeResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/tree`);
}

export function navigateSessionTree(sessionKey: string, payload: TreeNavigateRequest): Promise<TreeNavigateResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/tree/navigate`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function sendPrompt(
  sessionKey: string,
  payload: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp" | "interrupt";
    clientRequestId: string;
  }
): Promise<{ disposition: string; deduplicated?: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
    method: "POST",
    body: JSON.stringify({ ...payload, promotableFollowUp: true })
  });
}

export function abortSession(sessionKey: string): Promise<{ ok: boolean; cleared: ClearedSessionQueue }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/abort`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function stopSessionGoal(sessionKey: string): Promise<{ ok: boolean; snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/goal-stop`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function updateSessionGoal(
  sessionKey: string,
  params: { goal?: string; maxRounds?: number; steer?: boolean }
): Promise<{ ok: boolean; snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/goal-edit`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function updateSessionOsSandbox(
  sessionKey: string,
  params: { override?: "on" | "off" | "default"; allowDomain?: string }
): Promise<{ ok: boolean; snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/sandbox`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function exportSessionRaw(sessionKey: string): Promise<{ filename: string; markdown: string }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/export-raw`);
}

export function exportHistoricalSessionRaw(
  projectId: string,
  session: HistoricalSessionMeta
): Promise<{ filename: string; markdown: string }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions/export-raw`, {
    method: "POST",
    body: JSON.stringify({
      sessionId: session.sessionId,
      folderId: session.folderId,
      fileName: session.fileName
    })
  });
}

export function saveSessionExport(
  sessionKey: string,
  payload: { markdown: string; turnId?: string; relPath?: string; filename?: string }
): Promise<{ ok: boolean; relPath: string; absPath: string; sizeBytes: number; snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/export-save`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

/** Triggers a browser download for a generated Markdown export string. */
export function downloadMarkdownFile(filename: string, markdown: string): void {
  const safeName = filename.endsWith(".md") ? filename : `${filename}.md`;
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = safeName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function promoteFollowUp(sessionKey: string, id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/promote-follow-up`, {
    method: "POST", body: JSON.stringify({ id })
  });
}

export async function recallFollowUpMessage(
  sessionKey: string,
  itemId: string
): Promise<RecalledFollowUp> {
  const url = `/api/sessions/${encodeURIComponent(sessionKey)}/queue/recall`;
  const options = {
    method: "POST",
    body: JSON.stringify({ id: itemId, requestId: crypto.randomUUID() })
  };
  const recall = async () => {
    const result = await apiFetch<RecalledFollowUp>(url, options);
    if (typeof result.message !== "string") throw new TypeError("Incomplete recall response");
    return result;
  };
  try {
    return await recall();
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return recall();
  }
}

export function reorderFollowUpMessages(
  sessionKey: string,
  orderedIds: string[]
): Promise<{ ok: boolean; queue: SessionSnapshot["queue"] }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/queue/reorder`, {
    method: "POST",
    body: JSON.stringify({ orderedIds })
  });
}

export function deleteFollowUpMessage(
  sessionKey: string,
  itemId: string
): Promise<{ ok: boolean; queue: SessionSnapshot["queue"] }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/queue/${encodeURIComponent(itemId)}`, {
    method: "DELETE"
  });
}

export function previewTextAttachment(
  fileName: string,
  content: string
): Promise<TextAttachmentPreviewResponse> {
  return apiFetch("/api/attachments/preview-text", {
    method: "POST",
    body: JSON.stringify({ fileName, content })
  });
}

export function unloadSession(sessionKey: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/unload`, { method: "POST", body: "{}" });
}

export function respondExtensionDialog(
  sessionKey: string,
  dialogId: string,
  response: ExtensionDialogResponsePayload
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/extension-ui`, {
    method: "POST",
    body: JSON.stringify({ dialogId, ...response })
  });
}

export function changeModel(sessionKey: string, provider: string, modelId: string): Promise<{ model: SessionSnapshot["model"] }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/model`, {
    method: "POST",
    body: JSON.stringify({ provider, modelId })
  });
}

export function changeThinkingLevel(sessionKey: string, level: ThinkingLevel): Promise<{ thinkingLevel: ThinkingLevel }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/thinking`, {
    method: "POST",
    body: JSON.stringify({ level })
  });
}

export function renameSession(sessionKey: string, name: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/name`, {
    method: "POST",
    body: JSON.stringify({ name })
  });
}

export function compactSession(sessionKey: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/compact`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function fetchSessionContextBreakdown(
  sessionKey: string,
  refresh = false
): Promise<{ breakdown: SessionContextBreakdown }> {
  const suffix = refresh ? "?refresh=1" : "";
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/context-breakdown${suffix}`);
}

export function generateSessionHandoff(
  sessionKey: string,
  params: { goal?: string; language?: "zh-CN" | "en" }
): Promise<HandoffGenerateResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/handoff/generate`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function recoverSession(sessionKey: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/recover`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function fetchToolOutputSlice(
  sessionKey: string,
  toolCallId: string,
  offset: number,
  limit = 16384
): Promise<{ chunk: string; offset: number; nextOffset: number; bufferedBytes: number; totalBytes: number; truncated: boolean; hasMore: boolean }> {
  return apiFetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/tool-output/${encodeURIComponent(toolCallId)}?offset=${offset}&limit=${limit}`
  );
}

export function fetchTurnFileDiff(
  sessionKey: string,
  turnId: string,
  path: string,
  hint?: { folderId?: string; relPath?: string; full?: boolean }
): Promise<TurnFileDiffResponse> {
  const query = new URLSearchParams({ path });
  if (hint?.folderId && hint?.relPath) {
    query.set("folderId", hint.folderId);
    query.set("relPath", hint.relPath);
  }
  if (hint?.full) query.set("full", "1");
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/turns/${encodeURIComponent(turnId)}/diff?${query}`);
}

export function fetchSessionFileDiff(
  sessionKey: string,
  path: string,
  hint?: { folderId?: string; relPath?: string; full?: boolean }
): Promise<TurnFileDiffResponse> {
  const query = new URLSearchParams({ path });
  if (hint?.folderId && hint?.relPath) {
    query.set("folderId", hint.folderId);
    query.set("relPath", hint.relPath);
  }
  if (hint?.full) query.set("full", "1");
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/session-diff?${query}`);
}

export function revertTurnFiles(
  sessionKey: string,
  turnId: string,
  path?: string,
  hint?: { folderId?: string; relPath?: string },
  expectedEntryId?: string
): Promise<TurnRevertResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/turns/${encodeURIComponent(turnId)}/revert`, {
    method: "POST",
    body: JSON.stringify({
      ...(path !== undefined ? { path } : {}),
      ...(hint?.folderId && hint?.relPath ? { folderId: hint.folderId, relPath: hint.relPath } : {}),
      ...(expectedEntryId ? { expectedEntryId } : {})
    })
  });
}

export function fetchServiceStatus(): Promise<DaemonStatusPayload> {
  return apiFetch("/api/service/status");
}

export function fetchStudioUpdate(refresh = false) {
  return apiFetch<import("@shared/types").StudioUpdateStatus>(`/api/service/update${refresh ? "?refresh=1" : ""}`);
}

export function installStudioUpdate(version: string, projectId?: string) {
  return apiFetch<{ installedVersion: string; handoffCode?: string }>("/api/service/update", {
    method: "POST",
    body: JSON.stringify({ version, projectId })
  });
}

export function fetchPlatformCapabilities(): Promise<PlatformCapabilities> {
  return apiFetch("/api/platform/capabilities");
}

export function fetchSessionUiState(): Promise<SessionUiStateSnapshot> {
  return apiFetch("/api/sessions/ui-state");
}

export function patchSessionUiState(patch: SessionUiStatePatchRequest): Promise<SessionUiStateSnapshot> {
  return apiFetch("/api/sessions/ui-state", {
    method: "PATCH",
    body: JSON.stringify(patch)
  });
}

export function openFileInExternalEditor(params: {
  editorId?: ExternalEditorId;
  projectId?: string;
  folderId?: string;
  relPath?: string;
  absPath?: string;
  folderOnly?: boolean;
  line?: number;
  column?: number;
}): Promise<{ ok: true; editorId: ExternalEditorId }> {
  return apiFetch("/api/open-in-editor", {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function stopService(force: boolean): Promise<{ stopping: boolean }> {
  return apiFetch("/api/service/stop", {
    method: "POST",
    body: JSON.stringify({ confirm: true, force })
  });
}

export function restartService(
  force: boolean,
  projectId?: string
): Promise<{ restarting: boolean; handoffCode: string; url: string }> {
  return apiFetch("/api/service/restart", {
    method: "POST",
    body: JSON.stringify({ confirm: true, force, projectId })
  });
}

export function installManagedPi(options: {
  force?: boolean;
  projectId?: string;
  restart?: boolean;
} = {}): Promise<{
  installed: boolean;
  piVersion: string;
  piBin: string;
  restarting: boolean;
  handoffCode?: string;
  url?: string;
}> {
  return apiFetch("/api/service/install-managed-pi", {
    method: "POST",
    body: JSON.stringify(options)
  });
}

export function fetchModelConfig(forceRefresh = false): Promise<ModelConfigPayload> {
  return apiFetch(`/api/models/config${forceRefresh ? "?refresh=1" : ""}`);
}

export function saveModelConfig(patch: {
  enabledModels?: string[];
  defaultProvider?: string | null;
  defaultModel?: string | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  defaultContextWindow?: number | null;
}): Promise<ModelConfigPayload> {
  return apiFetch("/api/models/config", {
    method: "PUT",
    body: JSON.stringify(patch)
  });
}

export function updateModelContextWindow(params: {
  provider: string;
  modelId: string;
  contextWindow: number | null;
  sessionKey?: string;
}): Promise<{
  ok: boolean;
  providerId: string;
  modelId: string;
  contextWindow: number | null;
  reloaded: number;
  deferred: number;
  settings?: ModelConfigPayload["settings"];
  availableModels: SessionSnapshot["availableModels"];
  snapshot?: SessionSnapshot;
}> {
  return apiFetch("/api/models/context-window", {
    method: "PUT",
    body: JSON.stringify(params)
  });
}

export function fetchThirdPartyAgents(
  signal?: AbortSignal
): Promise<{
  agents: ThirdPartyAgentStatus[];
  acpPermissions?: AcpPermissionsSettings;
  legacyAntigravity?: LegacyAntigravityStatus | null;
}> {
  return apiFetch("/api/agents", { signal });
}

export function updateThirdPartyAgent(
  agent: ThirdPartyAgentId,
  action: AgentSetupAction | "cancel" | "uninstall",
  signal?: AbortSignal
): Promise<{
  agents: ThirdPartyAgentStatus[];
  acpPermissions?: AcpPermissionsSettings;
  legacyAntigravity?: LegacyAntigravityStatus | null;
}> {
  return apiFetch(`/api/agents/${agent}/${action}`, { method: "POST", signal });
}

export function uninstallLegacyAntigravityApi(
  signal?: AbortSignal
): Promise<{
  agents: ThirdPartyAgentStatus[];
  acpPermissions?: AcpPermissionsSettings;
  legacyAntigravity?: LegacyAntigravityStatus | null;
}> {
  return apiFetch("/api/agents/antigravity/uninstall", { method: "POST", signal });
}

export function updateAcpPermissions(
  update: { defaultMode?: AcpPermissionMode; providerId?: string; mode?: AcpPermissionOverride | null },
  signal?: AbortSignal
): Promise<{ agents: ThirdPartyAgentStatus[]; acpPermissions: AcpPermissionsSettings }> {
  return apiFetch("/api/agents/acp-permissions", {
    method: "PUT",
    body: JSON.stringify(update),
    signal
  });
}

export function updateQoderPermissionMode(
  permissionMode: QoderPermissionMode,
  signal?: AbortSignal
): Promise<{ agents: ThirdPartyAgentStatus[]; acpPermissions?: AcpPermissionsSettings }> {
  return apiFetch("/api/agents/qoder/settings", {
    method: "PUT",
    body: JSON.stringify({ permissionMode }),
    signal
  });
}

export function fetchWebTools(signal?: AbortSignal): Promise<WebToolsStatus> {
  return apiFetch("/api/web-tools", { signal });
}

export function setWebToolsEnabled(enabled: boolean, browserMode?: WebBrowserMode, searchOnly = false): Promise<WebToolsStatus> {
  return apiFetch(`/api/web-tools/${enabled ? "enable" : "disable"}`, { method: "POST", body: JSON.stringify({ browserMode, searchOnly }) });
}

export function fetchImageSettings(refresh = false, signal?: AbortSignal): Promise<ImageGenerationSettings> {
  return apiFetch(`/api/images/settings${refresh ? "?refresh=1" : ""}`, { signal });
}

export function setImageModel(model: string): Promise<ImageGenerationSettings> {
  return apiFetch("/api/images/settings", { method: "PUT", body: JSON.stringify({ model }) });
}

export function generatedImageUrl(sessionKey: string, path: string): string {
  return `/api/sessions/${encodeURIComponent(sessionKey)}/generated-image?path=${encodeURIComponent(path)}`;
}

export function workspaceImageUrl(sessionKey: string, path: string, folderId?: string): string {
  const params = new URLSearchParams({ path });
  if (folderId) params.set("folderId", folderId);
  return `/api/sessions/${encodeURIComponent(sessionKey)}/workspace-image?${params}`;
}

export function temporaryImageUrl(sessionKey: string, turnId: string, path: string) {
  return `/api/sessions/${encodeURIComponent(sessionKey)}/temporary-image/${encodeURIComponent(turnId)}?path=${encodeURIComponent(path)}`;
}

export function importTemporaryImage(sessionKey: string, turnId: string, path: string) {
  return apiFetch(temporaryImageUrl(sessionKey, turnId, path), { method: "POST" });
}

export function fetchProviders(refresh = false): Promise<{
  providers: ProviderStatusInfo[];
  customProviders: SafeCustomProviderConfig[];
}> {
  return apiFetch(`/api/providers${refresh ? "?refresh=1" : ""}`);
}

// Both the header and history refresh can wait for model discovery, quota and reset cards.
export const QUOTA_REQUEST_TIMEOUT_MS = 30_000;

export async function fetchProviderQuotas(refresh = false, signal?: AbortSignal): Promise<ProviderQuotasPayload> {
  const data = await apiFetch<ProviderQuotasPayload>(`/api/providers/quotas${refresh ? "?refresh=1" : ""}`, { signal });
  // apiFetch falls back to {} if the connection breaks while reading a JSON body.
  if (!Array.isArray(data?.live) || !Array.isArray(data?.localOnly)) throw new Error("Invalid quota response");
  return data;
}

export function refreshModelCatalog(): Promise<{
  ok: boolean;
  message: string;
  reloaded: number;
  deferred: number;
}> {
  return apiFetch("/api/providers/refresh-catalog", {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function saveProviderApiKey(
  providerId: string,
  apiKey: string
): Promise<{ ok: boolean; message: string; reloaded: number; deferred: number }> {
  return apiFetch(`/api/providers/${encodeURIComponent(providerId)}/api-key`, {
    method: "POST",
    body: JSON.stringify({ apiKey })
  });
}

export function startProviderLoginFlow(providerId: string): Promise<{ flow: ProviderLoginFlowState }> {
  return apiFetch(`/api/providers/${encodeURIComponent(providerId)}/login`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function pollProviderLoginFlow(flowId: string): Promise<{ flow: ProviderLoginFlowState }> {
  return apiFetch(`/api/providers/login/${encodeURIComponent(flowId)}`);
}

export function submitProviderLoginInput(
  flowId: string,
  value: string
): Promise<{ flow: ProviderLoginFlowState }> {
  return apiFetch(`/api/providers/login/${encodeURIComponent(flowId)}/input`, {
    method: "POST",
    body: JSON.stringify({ value })
  });
}

export function cancelProviderLoginFlow(flowId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/providers/login/${encodeURIComponent(flowId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function logoutProvider(
  providerId: string
): Promise<{ ok: boolean; message: string; reloaded: number; deferred: number }> {
  return apiFetch(`/api/providers/${encodeURIComponent(providerId)}/logout`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function upsertCustomProviderApi(
  providerId: string,
  input: CustomProviderUpsertInput
): Promise<{ customProviders: SafeCustomProviderConfig[]; reloaded: number; deferred: number }> {
  return apiFetch(`/api/providers/custom/${encodeURIComponent(providerId)}`, {
    method: "PUT",
    body: JSON.stringify(input)
  });
}

export function deleteCustomProviderApi(
  providerId: string
): Promise<{ customProviders: SafeCustomProviderConfig[]; reloaded: number; deferred: number }> {
  return apiFetch(`/api/providers/custom/${encodeURIComponent(providerId)}`, {
    method: "DELETE",
    body: JSON.stringify({})
  });
}

export function fetchMagpieStatus(
  gatewayUrl?: string,
  signal?: AbortSignal
): Promise<{ status: MagpieStatusInfo }> {
  const qs = gatewayUrl && gatewayUrl.trim() ? `?gatewayUrl=${encodeURIComponent(gatewayUrl.trim())}` : "";
  return apiFetch(`/api/magpie/status${qs}`, { signal });
}

export function syncMagpieToPiApi(
  gatewayUrl?: string,
  modelIds?: string[],
  addToEnabledModels?: boolean
): Promise<{
  status: MagpieStatusInfo;
  syncedModels: number;
  addedToEnabledModels?: number;
  skippedBecauseExtension: boolean;
  reloaded: number;
  deferred: number;
}> {
  return apiFetch("/api/magpie/sync", {
    method: "POST",
    body: JSON.stringify({
      ...(gatewayUrl && gatewayUrl.trim() ? { gatewayUrl: gatewayUrl.trim() } : {}),
      ...(Array.isArray(modelIds) ? { modelIds } : {}),
      ...(typeof addToEnabledModels === "boolean" ? { addToEnabledModels } : {})
    })
  });
}

export function disconnectMagpieApi(): Promise<{
  status: MagpieStatusInfo;
  reloaded: number;
  deferred: number;
}> {
  return apiFetch("/api/magpie/connection", {
    method: "DELETE",
    body: JSON.stringify({})
  });
}

export function fetchUsageAnalytics(
  range: UsageAnalyticsRange,
  signal?: AbortSignal
): Promise<UsageAnalyticsPayload> {
  return apiFetch(`/api/usage/analytics?range=${encodeURIComponent(range)}`, { signal });
}

export function fetchQuotaHistory(
  days: 7 | 30 = 7,
  refresh = false,
  signal?: AbortSignal
): Promise<QuotaHistoryPayload> {
  const qs = new URLSearchParams({ days: String(days) });
  if (refresh) qs.set("refresh", "1");
  return apiFetch(`/api/usage/quota-history?${qs.toString()}`, { signal });
}

export function runMagpieActionApi(
  action: MagpieActionKind,
  gatewayUrl?: string,
  site?: MagpieQoderSite,
  options?: { background?: boolean }
): Promise<{ ok: boolean; message: string; status: MagpieStatusInfo }> {
  return apiFetch("/api/magpie/action", {
    method: "POST",
    body: JSON.stringify({
      action,
      ...(gatewayUrl && gatewayUrl.trim() ? { gatewayUrl: gatewayUrl.trim() } : {}),
      ...(site ? { site } : {}),
      ...(options?.background ? { background: true } : {})
    })
  });
}

export function connectSessionWs(
  sessionKey: string,
  handlers: {
    initialHistory?: boolean;
    currentSnapshot?: () => SessionSnapshot | null;
    onMessage: (msg: WsServerMessage) => void;
    onConnectionChange: (state: "connecting" | "connected" | "disconnected") => void;
  }
): () => void {
  let closedByCaller = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: number | undefined;
  let pingTimer: number | undefined;
  let backoffMs = 500;

  // Turn updates replace objects. Keep only weak identity checks so that a
  // previous branch or a replaced turn can never be spliced into a new one.
  let prefix: { token: string; count: number; indices: WeakMap<object, number> } | undefined;

  const open = () => {
    if (closedByCaller) return;
    handlers.onConnectionChange("connecting");
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const current = handlers.currentSnapshot?.();
    const reconnectHistory = ws && current?.sessionKey === sessionKey &&
      (current.pendingHistory || current.turns.length >= DEFER_HISTORY_AT);
    const history = ((!ws && handlers.initialHistory) || reconnectHistory) ? "&historyHttp=1&streamHistory=1" : "";
    const socket = new WebSocket(`${proto}//${location.host}/ws?sessionKey=${encodeURIComponent(sessionKey)}&thinkingDelta=1${history}`);
    ws = socket;
    let historyRequest: AbortController | undefined;
    let historyBuffer: HistoryDeltaBuffer | undefined;
    let revision: number | undefined;
    let awaitingSnapshot = false;

    ws.onopen = () => {
      backoffMs = 500;
      handlers.onConnectionChange("connected");
      pingTimer = window.setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 20_000);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage;
        if (msg.type === "resync_required" && msg.reason === "initial_history" && history && msg.sessionKey === sessionKey) {
          // Accept a full response only if it covers all updates received in
          // the meantime. A racing stream or failed fetch uses ordered WS resync.
          if (historyRequest) return;
          const loading = new AbortController();
          historyRequest = loading;
          const buffer = historyBuffer = new HistoryDeltaBuffer();
          const recover = () => {
            if (loading.signal.aborted || closedByCaller || socket.readyState !== WebSocket.OPEN) return;
            awaitingSnapshot = true;
            socket.send(JSON.stringify({type:"resync"}));
          };
          const known = handlers.currentSnapshot?.();
          const version = reconnectHistory && known?.sessionKey === sessionKey && !known.pendingHistory &&
            known.historyVersion?.endsWith("." + known.seq) ? known.historyVersion : undefined;
          const saved = prefix;
          const base = reconnectHistory && saved && known?.sessionKey === sessionKey && !known.pendingHistory &&
            known.turns.length === saved.count + RECENT_TURN_COUNT &&
            known.turns.every((turn, i) => i >= saved.count || saved.indices.get(turn) === i) ? saved : undefined;
          void apiFetch<{snapshot:SessionSnapshot; reusedTurns?:number; historyPrefix?:string; reusedPrefix?:number}>(
            "/api/sessions/" + encodeURIComponent(sessionKey) + "/snapshot", {
              signal:loading.signal,
              headers: {
                ...(version ? {"x-pi-web-history-version":version} : {}),
                "x-pi-web-history-prefix": base?.token ?? "offer"
              }
            }).then(({snapshot,reusedTurns,historyPrefix,reusedPrefix}) => {
            if (loading.signal.aborted || closedByCaller || awaitingSnapshot) return;
            if (snapshot.sessionKey !== sessionKey || snapshot.pendingHistory) return recover();
            if (reusedPrefix !== undefined) {
              if (!base || !known || reusedTurns !== undefined || reusedPrefix !== base.count ||
                  historyPrefix !== base.token || snapshot.turns.length !== RECENT_TURN_COUNT ||
                  known !== handlers.currentSnapshot?.() || known.sessionId !== snapshot.sessionId ||
                  known.activeLeafId !== snapshot.activeLeafId || snapshot.seq < known.seq) return recover();
              snapshot.turns = known.turns.slice(0, reusedPrefix).concat(snapshot.turns);
            } else if (reusedTurns !== undefined) {
              if (!version || !known || snapshot.historyVersion !== version || snapshot.seq !== known.seq ||
                  known !== handlers.currentSnapshot?.() || known.sessionId !== snapshot.sessionId ||
                  known.activeLeafId !== snapshot.activeLeafId || known.turns.length !== reusedTurns) return recover();
              snapshot.turns = known.turns;
            }
            const full = buffer.merge(snapshot,revision ?? 0);
            if (!full) return recover();
            const count = full.turns.length - RECENT_TURN_COUNT;
            if (reusedTurns === undefined && reusedPrefix === undefined) {
              prefix = count > 0 && historyPrefix?.startsWith(count + ".") && /^\d+\.[a-f0-9]{64}$/.test(historyPrefix)
                ? { token: historyPrefix, count, indices: new WeakMap(full.turns.slice(0, count).map((t,i) => [t,i])) }
                : undefined;
            }
            revision = full.seq;
            handlers.onMessage({type:"snapshot",sessionKey,snapshot:full});
          }).catch(recover).finally(() => {
            if (historyRequest === loading) {
              historyRequest = undefined;
              historyBuffer = undefined;
            }
          });
          return;
        }
        if ("sessionKey" in msg && msg.sessionKey === sessionKey) historyBuffer?.record(msg);
        if (msg.type === "snapshot") {
          historyRequest?.abort();
          revision = msg.snapshot.seq;
          awaitingSnapshot = false;
        } else if ("seq" in msg && msg.sessionKey === sessionKey) {
          if (awaitingSnapshot) return;
          if ((msg.type === "thinking_delta" || msg.type === "turn_delta") && revision !== undefined && msg.seq > revision + 1) {
            awaitingSnapshot = true;
            ws?.send(JSON.stringify({ type: "resync" }));
            return;
          }
          revision = Math.max(revision ?? 0, msg.seq);
        }
        handlers.onMessage(msg);
      } catch {
        // ignore malformed message
      }
    };

    ws.onclose = () => {
      historyRequest?.abort();
      if (pingTimer) window.clearInterval(pingTimer);
      if (closedByCaller) return;
      handlers.onConnectionChange("disconnected");
      reconnectTimer = window.setTimeout(() => {
        backoffMs = Math.min(5000, Math.round(backoffMs * 1.5));
        open();
      }, backoffMs);
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  open();

  return () => {
    closedByCaller = true;
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    if (pingTimer) window.clearInterval(pingTimer);
    ws?.close();
  };
}

export function fetchTerminals(projectId?: string): Promise<{ terminals: TerminalSessionInfo[] }> {
  const q = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
  return apiFetch(`/api/terminals${q}`);
}

export function createTerminal(params: {
  projectId: string;
  folderId?: string;
  cols?: number;
  rows?: number;
  forceNew?: boolean;
}): Promise<{ terminal: TerminalSessionInfo }> {
  return apiFetch("/api/terminals", {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function deleteTerminal(terminalId: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/terminals/${encodeURIComponent(terminalId)}`, {
    method: "DELETE"
  });
}

export function startTuiTakeover(
  sessionKey: string,
  cols?: number,
  rows?: number
): Promise<{ terminal: TerminalSessionInfo; snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/tui-takeover`, {
    method: "POST",
    body: JSON.stringify({ cols, rows })
  });
}

export function returnFromTui(sessionKey: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/tui-return`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export async function stageProjectGitHunk(
  projectId: string,
  payload: { folderId: string; relPath: string; diffVersion: string; hunkId: string }
): Promise<{ applied: true; relPath: string; hunkId: string; mode: "stage"; folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/stage-hunk`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function unstageProjectGitHunk(
  projectId: string,
  payload: { folderId: string; relPath: string; diffVersion: string; hunkId: string }
): Promise<{ applied: true; relPath: string; hunkId: string; mode: "unstage"; folders: GitFolderStatus[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/unstage-hunk`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function generateAiGitCommitMessage(
  projectId: string,
  payload: {
    folderId: string;
    provider?: string;
    modelId?: string;
    language?: "zh-CN" | "en";
    expectedFingerprint?: string;
  }
): Promise<GitAiCommitMessageResult> {
  return apiFetch<GitAiCommitMessageResult>(
    `/api/projects/${encodeURIComponent(projectId)}/git/ai-commit-message`,
    {
      method: "POST",
      body: JSON.stringify(payload)
    }
  );
}

export async function fetchProjectGitRemoteStatus(
  projectId: string,
  folderId?: string
): Promise<GitRemoteDeliveryStatus> {
  const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
  return apiFetch<GitRemoteDeliveryStatus>(
    `/api/projects/${encodeURIComponent(projectId)}/git/remote-status${qs}`
  );
}

export async function pushProjectGitBranch(
  projectId: string,
  payload: { folderId: string; expectedBranch: string; expectedHead?: string; remote?: string }
): Promise<GitPushResult & { remoteStatus: GitRemoteDeliveryStatus }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/push`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function createProjectGitPr(
  projectId: string,
  payload: GitCreatePrRequest
): Promise<GitCreatePrResult & { remoteStatus: GitRemoteDeliveryStatus }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/pr`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function fetchAutomations(): Promise<AutomationsOverviewPayload> {
  return apiFetch<AutomationsOverviewPayload>("/api/automations");
}

export async function createAutomationApi(payload: {
  name: string;
  projectId: string;
  prompt: string;
  model?: AutomationDefinition["model"];
  thinkingLevel?: AutomationDefinition["thinkingLevel"];
  cron: string;
  runAt?: number;
  timezone?: string;
  mode: AutomationMode;
  enabled?: boolean;
  misfirePolicy?: AutomationMisfirePolicy;
  maxDurationSec?: number;
  maxSubagents?: number;
  maxCostUsd?: number;
}): Promise<{ automation: AutomationDefinition; overview: AutomationsOverviewPayload }> {
  return apiFetch("/api/automations", {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export async function updateAutomationApi(
  id: string,
  patch: Partial<{
    name: string;
    projectId: string;
    prompt: string;
    model: AutomationDefinition["model"] | null;
    thinkingLevel: AutomationDefinition["thinkingLevel"] | null;
    cron: string;
    runAt: number | null;
    timezone: string;
    mode: AutomationMode;
    enabled: boolean;
    misfirePolicy: AutomationMisfirePolicy;
    maxDurationSec: number;
    maxSubagents: number;
    maxCostUsd: number | null;
  }>
): Promise<{ automation: AutomationDefinition; overview: AutomationsOverviewPayload }> {
  return apiFetch(`/api/automations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch)
  });
}

export async function deleteAutomationApi(id: string): Promise<{ ok: true; overview: AutomationsOverviewPayload }> {
  return apiFetch(`/api/automations/${encodeURIComponent(id)}`, {
    method: "DELETE"
  });
}

export async function runAutomationNowApi(
  id: string
): Promise<{ run: AutomationRunRecord; overview: AutomationsOverviewPayload }> {
  return apiFetch(`/api/automations/${encodeURIComponent(id)}/run`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export async function cancelAutomationRunApi(
  runId: string
): Promise<{ ok: true; overview: AutomationsOverviewPayload }> {
  return apiFetch(`/api/automations/runs/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export async function searchProjectFileIndex(
  projectId: string,
  query: string,
  opts?: { folderId?: string; limit?: number; showHidden?: boolean; signal?: AbortSignal }
): Promise<WorkspaceFileIndexResponse> {
  const qs = new URLSearchParams();
  if (query.trim()) qs.set("q", query.trim());
  if (opts?.folderId) qs.set("folderId", opts.folderId);
  if (opts?.limit) qs.set("limit", String(opts.limit));
  if (opts?.showHidden === false) qs.set("showHidden", "0");
  return apiFetch<WorkspaceFileIndexResponse>(`/api/projects/${encodeURIComponent(projectId)}/files/index?${qs.toString()}`, {
    signal: opts?.signal
  });
}

export function connectTerminalWs(
  terminalId: string,
  handlers: {
    onConnectionChange: (state: "connecting" | "connected" | "disconnected") => void;
    onMessage: (msg: WsTerminalServerMessage) => void;
  }
): {
  sendInput: (dataBase64: string) => void;
  sendResize: (cols: number, rows: number) => void;
  close: () => void;
} {
  let ws: WebSocket | null = null;
  let closedByCaller = false;
  let reconnectTimer: number | undefined;
  let pingTimer: number | undefined;
  let backoffMs = 500;

  const open = () => {
    if (closedByCaller) return;
    handlers.onConnectionChange("connecting");
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws/terminal?terminalId=${encodeURIComponent(terminalId)}`);

    ws.onopen = () => {
      backoffMs = 500;
      handlers.onConnectionChange("connected");
      pingTimer = window.setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 20_000);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsTerminalServerMessage;
        handlers.onMessage(msg);
      } catch {
        // ignore malformed terminal frame
      }
    };

    ws.onclose = () => {
      if (pingTimer) window.clearInterval(pingTimer);
      if (closedByCaller) return;
      handlers.onConnectionChange("disconnected");
      reconnectTimer = window.setTimeout(() => {
        backoffMs = Math.min(5000, Math.round(backoffMs * 1.5));
        open();
      }, backoffMs);
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  open();

  return {
    sendInput: (dataBase64: string) => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", dataBase64 }));
      }
    },
    sendResize: (cols: number, rows: number) => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "resize", cols, rows }));
      }
    },
    close: () => {
      closedByCaller = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (pingTimer) window.clearInterval(pingTimer);
      ws?.close();
    }
  };
}

export function fetchMemoriesOverview(): Promise<MemoryOverviewPayload> {
  return apiFetch("/api/memories");
}

export function updateMemorySettings(patch: Partial<MemorySettings>): Promise<MemoryOverviewPayload> {
  return apiFetch("/api/memories/settings", {
    method: "PUT",
    body: JSON.stringify(patch)
  });
}

export function updateMemorySummary(markdown: string): Promise<MemoryOverviewPayload> {
  return apiFetch("/api/memories/summary", {
    method: "PUT",
    body: JSON.stringify({ markdown })
  });
}

export function addMemoryNoteApi(
  note: string,
  slug?: string
): Promise<{ note: MemoryNoteInfo; overview: MemoryOverviewPayload }> {
  return apiFetch("/api/memories/notes", {
    method: "POST",
    body: JSON.stringify({ note, ...(slug ? { slug } : {}) })
  });
}

export function deleteMemoryNoteApi(filename: string): Promise<MemoryOverviewPayload> {
  return apiFetch(`/api/memories/notes/${encodeURIComponent(filename)}`, {
    method: "DELETE"
  });
}

export function readMemoryFileApi(
  relPath: string
): Promise<{ relPath: string; content: string; totalLines: number; truncated: boolean }> {
  return apiFetch(`/api/memories/file?path=${encodeURIComponent(relPath)}`);
}

export function consolidateMemoriesApi(): Promise<MemoryOverviewPayload> {
  return apiFetch("/api/memories/consolidate", {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function resetMemoriesApi(): Promise<MemoryOverviewPayload> {
  return apiFetch("/api/memories/reset", {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function extractMemoryLessonsApi(projectId?: string): Promise<{
  addedCount: number;
  overview: MemoryOverviewPayload;
}> {
  return apiFetch("/api/memories/lessons/extract", {
    method: "POST",
    body: JSON.stringify(projectId ? { projectId } : {})
  });
}

export function previewMemoryLessonApi(
  draftId: string,
  projectId: string,
  opts?: { target?: MemoryLessonTarget; skillName?: string }
): Promise<MemoryLessonPreviewPayload> {
  const qs = new URLSearchParams({ projectId });
  if (opts?.target) qs.set("target", opts.target);
  if (opts?.skillName) qs.set("skillName", opts.skillName);
  return apiFetch(`/api/memories/lessons/${encodeURIComponent(draftId)}/preview?${qs.toString()}`);
}

export function adoptMemoryLessonApi(
  draftId: string,
  params: { projectId: string; target?: MemoryLessonTarget; skillName?: string; content?: string }
): Promise<{ draft: MemoryLessonDraft; targetPath: string; relPath: string; overview: MemoryOverviewPayload }> {
  return apiFetch(`/api/memories/lessons/${encodeURIComponent(draftId)}/adopt`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function dismissMemoryLessonApi(
  draftId: string
): Promise<{ draft: MemoryLessonDraft; overview: MemoryOverviewPayload }> {
  return apiFetch(`/api/memories/lessons/${encodeURIComponent(draftId)}/dismiss`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function fetchMissionControlApi(): Promise<MissionControlPayload> {
  return apiFetch("/api/mission-control");
}

export function askSessionSideQuestion(
  sessionKey: string,
  params: { question: string; history?: SideQuestionMessage[]; language?: "zh-CN" | "en" },
  signal?: AbortSignal
): Promise<SideQuestionResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/btw`, {
    method: "POST",
    body: JSON.stringify(params),
    signal
  });
}

export function generateSessionRecapApi(
  sessionKey: string,
  params?: { language?: "zh-CN" | "en" },
  signal?: AbortSignal
): Promise<SessionRecapResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/recap`, {
    method: "POST",
    body: JSON.stringify(params || {}),
    signal
  });
}

export function generateInitAgentsApi(
  sessionKey: string,
  params?: { guidance?: string; language?: "zh-CN" | "en" },
  signal?: AbortSignal
): Promise<ProjectAgentsInitResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/init-agents/generate`, {
    method: "POST",
    body: JSON.stringify(params || {}),
    signal
  });
}

export function writeInitAgentsApi(
  sessionKey: string,
  content: string
): Promise<ProjectAgentsWriteResponse> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/init-agents/write`, {
    method: "POST",
    body: JSON.stringify({ content })
  });
}

export function fetchSessionRepoMap(
  sessionKey: string,
  opts?: { path?: string; focus?: string; maxTokens?: number; rebuild?: boolean },
  signal?: AbortSignal
): Promise<SessionRepoMapPayload> {
  const qs = new URLSearchParams();
  if (opts?.path) qs.set("path", opts.path);
  if (opts?.focus) qs.set("focus", opts.focus);
  if (opts?.maxTokens) qs.set("maxTokens", String(opts.maxTokens));
  if (opts?.rebuild) qs.set("rebuild", "1");
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return apiFetch<SessionRepoMapPayload>(
    `/api/sessions/${encodeURIComponent(sessionKey)}/repo-map${suffix}`,
    { signal }
  );
}

// === M8: Structured Code Review & GitHub CI / PR Loop ===

export function fetchProjectStructuredReview(
  projectId: string,
  folderId?: string,
  signal?: AbortSignal
): Promise<{ review: StructuredReviewResult | null }> {
  const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/structured-review${qs}`, { signal });
}

export function runProjectStructuredReview(
  projectId: string,
  params: {
    folderId?: string;
    mode?: "single" | "multi-lens";
    scope?: "uncommitted" | "base" | "commit";
    baseRef?: string;
    focus?: string;
    provider?: string;
    modelId?: string;
    language?: "zh-CN" | "en";
  }
): Promise<{ review: StructuredReviewResult }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/structured-review`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function updateProjectReviewFindingStatus(
  projectId: string,
  params: { folderId?: string; findingId: string; status: ReviewFindingStatus }
): Promise<{ review: StructuredReviewResult | null }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/structured-review-status`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function fetchProjectGitHubCiPr(
  projectId: string,
  folderId?: string,
  signal?: AbortSignal
): Promise<GhCiPrOverviewPayload> {
  const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/ci-pr${qs}`, { signal });
}

export function fetchProjectGitHubCiLog(
  projectId: string,
  runId: string,
  folderId?: string
): Promise<GhCiFailedLogPayload> {
  const qs = new URLSearchParams({ runId });
  if (folderId) qs.set("folderId", folderId);
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/ci-log?${qs.toString()}`);
}

export function replyToProjectPrComment(
  projectId: string,
  params: {
    folderId?: string;
    prNumber: number;
    commentId: string;
    body: string;
    confirmedByUser: true;
  }
): Promise<GhPrCommentReplyResult> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/git/pr-comment-reply`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}

// === M9: Persistent Cross-Session Task DAG (.pi/tasks/) ===

export function fetchProjectTaskBoards(
  projectId: string,
  folderId?: string,
  signal?: AbortSignal
): Promise<{ folderId: string; boards: TaskBoardSummary[] }> {
  const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/tasks${qs}`, { signal });
}

export function fetchProjectTaskBoard(
  projectId: string,
  boardId: string,
  folderId?: string,
  signal?: AbortSignal
): Promise<{ folderId: string; board: TaskBoardView }> {
  const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(boardId)}${qs}`,
    { signal }
  );
}

export function createProjectTaskBoard(
  projectId: string,
  params: {
    folderId?: string;
    boardId?: string;
    title?: string;
    summary?: string;
    fromPlan?: StructuredPlanPayload;
    dependencyMode?: "sequential" | "parallel";
    nodes?: Array<{
      id?: string;
      title: string;
      description?: string;
      dependsOn?: string[];
      ownedPaths?: string[];
      verification?: string;
      required?: boolean;
    }>;
  }
): Promise<{ folderId: string; board: TaskBoardView }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/tasks`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}

export function updateProjectTaskBoard(
  projectId: string,
  boardId: string,
  params: {
    folderId?: string;
    title?: string;
    summary?: string;
    status?: TaskBoardStatus;
  }
): Promise<{ folderId: string; board: TaskBoardView }> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(boardId)}`,
    {
      method: "PUT",
      body: JSON.stringify(params)
    }
  );
}

export function deleteProjectTaskBoard(
  projectId: string,
  boardId: string,
  folderId?: string
): Promise<{ ok: true }> {
  const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(boardId)}${qs}`,
    { method: "DELETE" }
  );
}

export function addProjectTaskNode(
  projectId: string,
  boardId: string,
  params: {
    folderId?: string;
    id?: string;
    title: string;
    description?: string;
    dependsOn?: string[];
    ownedPaths?: string[];
    verification?: string;
    required?: boolean;
  }
): Promise<{ folderId: string; board: TaskBoardView; node: TaskBoardNodeView }> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(boardId)}/nodes`,
    {
      method: "POST",
      body: JSON.stringify(params)
    }
  );
}

export function updateProjectTaskNode(
  projectId: string,
  boardId: string,
  nodeId: string,
  params: {
    folderId?: string;
    title?: string;
    description?: string;
    status?: TaskNodeStatus;
    dependsOn?: string[];
    required?: boolean;
    ownedPaths?: string[];
    verification?: string;
    contractNotes?: string;
    changedFiles?: string[];
    verificationResult?: string;
  }
): Promise<{
  folderId: string;
  board: TaskBoardView;
  node: TaskBoardNodeView;
  newlyReadyNodes: TaskBoardNodeView[];
}> {
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(nodeId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(params)
    }
  );
}

export function deleteProjectTaskNode(
  projectId: string,
  boardId: string,
  nodeId: string,
  folderId?: string
): Promise<{ folderId: string; board: TaskBoardView }> {
  const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(nodeId)}${qs}`,
    { method: "DELETE" }
  );
}

export function fetchProjectTaskNodeRelayBrief(
  projectId: string,
  boardId: string,
  nodeId: string,
  folderId?: string
): Promise<{ folderId: string; board: TaskBoardView; node?: TaskBoardNodeView; prompt: string }> {
  const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : "";
  return apiFetch(
    `/api/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(boardId)}/nodes/${encodeURIComponent(nodeId)}/relay-brief${qs}`
  );
}

// === M10: Isolated Live Web Preview & Zero-Plugin DOM Source Locator ===

export function createLivePreviewSessionApi(
  projectId: string,
  url: string
): Promise<{ session: LivePreviewSessionPayload }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/preview/session`, {
    method: "POST",
    body: JSON.stringify({ url })
  });
}

export function locateDomElementSourceApi(
  projectId: string,
  params: {
    folderId?: string;
    element: PickedDomElementPayload;
  }
): Promise<LocateDomSourceResponse> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/preview/locate-source`, {
    method: "POST",
    body: JSON.stringify(params)
  });
}
