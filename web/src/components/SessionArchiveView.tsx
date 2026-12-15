import { useSessionSearch } from "../lib/use-session-search";
import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  HistoricalSessionMeta,
  RegisteredProject,
  SessionLibrary,
  SessionLibraryAction,
  SessionLocation
} from "@shared/types";
import { STANDALONE_SCOPE_ID } from "@shared/types";
import { fetchSessionLibrary, manageSession } from "../lib/api";
import { uiText } from "../lib/i18n";
import {
  ArchiveIcon,
  ChevronLeftIcon,
  CloseIcon,
  FolderIcon,
  RefreshIcon,
  SearchIcon,
  SidebarIcon,
  TrashIcon,
  UndoIcon
} from "./Icons";

interface SessionArchiveViewProps {
  project: RegisteredProject;
  sidebarCollapsed: boolean;
  refreshSeq?: number;
  onToggleSidebar: () => void;
  onClose: () => void;
  onReconnect: (session: HistoricalSessionMeta) => Promise<void>;
  onChanged: (session: HistoricalSessionMeta, from: SessionLocation, action: SessionLibraryAction) => void;
  onRequestDelete: (project: RegisteredProject, session: HistoricalSessionMeta, from: SessionLocation) => void;
  onNotify?: (message: string, level?: "info" | "warning" | "error") => void;
}

interface ArchivedEntry {
  session: HistoricalSessionMeta;
  from: SessionLocation;
}

function sessionTitle(session: HistoricalSessionMeta): string {
  return session.name || session.firstMessage || uiText("未命名会话");
}

function formatArchiveTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SessionArchiveView({
  project,
  sidebarCollapsed,
  refreshSeq = 0,
  onToggleSidebar,
  onClose,
  onReconnect,
  onChanged,
  onRequestDelete,
  onNotify
}: SessionArchiveViewProps) {
  const [library, setLibrary] = useState<SessionLibrary | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [folderFilter, setFolderFilter] = useState("");
  const [restoringPath, setRestoringPath] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const loadSeqRef = useRef(0);

  const loadLibrary = useCallback(async (signal?: AbortSignal) => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError("");
    try {
      const next = await fetchSessionLibrary(project.projectId, signal);
      if (seq === loadSeqRef.current) {
        setLibrary(next);
      }
    } catch (err) {
      if (!signal?.aborted && seq === loadSeqRef.current) {
        setError(err instanceof Error ? err.message : uiText("读取归档失败。"));
      }
    } finally {
      if (!signal?.aborted && seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [project.projectId]);

  useEffect(() => {
    setQuery("");
    setFolderFilter("");
    setLibrary(undefined);
  }, [project.projectId]);

  useEffect(() => {
    const controller = new AbortController();
    void loadLibrary(controller.signal);
    return () => controller.abort();
  }, [refreshSeq, loadLibrary]);

  // Esc returns to Chat unless a confirmation <dialog> or text input has focus.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector("dialog[open]:not(.askq-dock)")) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const archived = useMemo<ArchivedEntry[]>(() => {
    if (!library) return [];
    // Old trash entries remain reachable from Archive View without a filesystem migration.
    return [
      ...library.archive.map((session) => ({ session, from: "archive" as const })),
      ...library.trash.map((session) => ({ session, from: "trash" as const }))
    ].sort((a, b) => b.session.modifiedAt.localeCompare(a.session.modifiedAt));
  }, [library]);

  const folderNames = useMemo(() => {
    const set = new Set<string>();
    for (const item of archived) {
      if (item.session.folderName) set.add(item.session.folderName);
    }
    return Array.from(set);
  }, [archived]);

  const effectiveFolderFilter = folderFilter && folderNames.includes(folderFilter) ? folderFilter : "";

  const bodyMatches = useSessionSearch([project.projectId], query.trim(), library, "archive")?.byProject.get(project.projectId);
  const matchedText = (s: HistoricalSessionMeta) => bodyMatches?.find(hit => hit.filePath === s.filePath)?.excerpt;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return archived.filter(({ session }) => {
      if (effectiveFolderFilter && session.folderName !== effectiveFolderFilter) return false;
      if (!q) return true;
      return (
        (session.name && session.name.toLowerCase().includes(q)) ||
        session.firstMessage.toLowerCase().includes(q) || Boolean(matchedText(session)) ||
        (session.folderName && session.folderName.toLowerCase().includes(q))
      );
    });
  }, [archived, effectiveFolderFilter, query, bodyMatches]);

  const handleRestore = async ({ session, from }: ArchivedEntry) => {
    if (restoringPath) return;
    setRestoringPath(session.filePath);
    setError("");
    try {
      if (session.detached) {
        await onReconnect(session);
        return;
      }
      const next = await manageSession(project.projectId, session, from, "restore");
      setLibrary(next);
      onChanged(session, from, "restore");
      onNotify?.(uiText("已恢复「{0}」", sessionTitle(session)), "info");
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("会话操作失败。"));
    } finally {
      setRestoringPath("");
    }
  };

  const scopeName = project.projectId === STANDALONE_SCOPE_ID ? uiText("无项目会话") : project.name;
  return (
    <section class="archive-view-pane" aria-label={uiText("{0} 的归档会话", scopeName)}>
      <header class="archive-header">
        <div class="archive-header-left">
          {sidebarCollapsed ? (
            <button
              type="button"
              class="btn-ghost btn-icon-xs"
              onClick={onToggleSidebar}
              aria-label={uiText("展开侧栏")}
              data-tooltip={uiText("展开侧栏")}
            >
              <SidebarIcon size={15} />
            </button>
          ) : null}
          <button type="button" class="archive-back-btn" onClick={onClose}>
            <ChevronLeftIcon size={14} />
            <span>{uiText("返回对话")}</span>
          </button>
          <span class="archive-header-sep" aria-hidden="true" />
          <span class="archive-header-title-group">
            <ArchiveIcon size={14} />
            <h1 class="archive-header-title">{uiText("已归档的会话")}</h1>
          </span>
          <span class="archive-project-chip">{scopeName}</span>
        </div>

        <div class="archive-header-right">
          {library ? (
            <span class="archive-count-pill">{uiText("{0} 条", archived.length)}</span>
          ) : null}
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            disabled={loading}
            onClick={() => void loadLibrary()}
            aria-label={uiText("刷新归档列表")}
            data-tooltip={uiText("刷新归档列表")}
          >
            <RefreshIcon size={14} />
          </button>
        </div>
      </header>

      <div class="archive-scroll">
        <div class="archive-container">
          {error ? (
            <div class="archive-error-banner" role="alert">{error}</div>
          ) : null}

          {archived.length > 0 ? (
            <div class="archive-toolbar">
              <div class="archive-search-box">
                <SearchIcon size={14} />
                <input
                  ref={searchRef}
                  type="search"
                  class="clean-input archive-search-input"
                  placeholder={uiText("搜索归档会话标题、内容或目录…")}
                  aria-label={uiText("搜索归档会话")}
                  value={query}
                  onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && query && !e.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      e.stopPropagation();
                      setQuery("");
                    }
                  }}
                />
                {query ? (
                  <button
                    type="button"
                    class="archive-search-clear"
                    onClick={() => {
                      setQuery("");
                      searchRef.current?.focus();
                    }}
                    aria-label={uiText("清空过滤词")}
                  >
                    <CloseIcon size={12} />
                  </button>
                ) : null}
              </div>

              {folderNames.length > 1 ? (
                <div class="archive-folder-filters" role="group" aria-label={uiText("按目录筛选")}>
                  <button
                    type="button"
                    class={`archive-filter-chip ${!effectiveFolderFilter ? "is-active" : ""}`}
                    onClick={() => setFolderFilter("")}
                  >
                    {uiText("全部")}
                  </button>
                  {folderNames.map((name) => (
                    <button
                      key={name}
                      type="button"
                      class={`archive-filter-chip ${effectiveFolderFilter === name ? "is-active" : ""}`}
                      onClick={() => setFolderFilter(effectiveFolderFilter === name ? "" : name)}
                    >
                      <FolderIcon size={11} />
                      <span>{name}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {loading && !library ? (
            <div class="archive-empty" role="status">
              <p class="archive-empty-desc">{uiText("正在读取归档…")}</p>
            </div>
          ) : filtered.length > 0 ? (
            <div class="archive-list" role="list">
              {filtered.map((entry) => {
                const { session, from } = entry;
                const title = sessionTitle(session);
                const showPreview = Boolean(session.name && session.firstMessage && session.name !== session.firstMessage);
                const busyThis = restoringPath === session.filePath;
                return (
                  <div key={session.filePath} class="archive-row" role="listitem">
                    <div class="archive-row-main">
                      <div class="archive-row-title">{title}</div>
                      {matchedText(session) ? <div class="archive-row-preview">{matchedText(session)}</div> : showPreview ? (
                        <div class="archive-row-preview">{session.firstMessage}</div>
                      ) : null}
                      <div class="archive-row-meta">
                        {session.folderName ? (
                          <span class="archive-meta-folder">
                            <FolderIcon size={11} />
                            <span>{session.folderName}</span>
                          </span>
                        ) : null}
                        <span class="archive-meta-time mono">{formatArchiveTime(session.modifiedAt)}</span>
                        {session.messageCount > 0 ? (
                          <span class="archive-meta-count">{uiText("{0} 条消息", session.messageCount)}</span>
                        ) : null}
                      </div>
                    </div>

                    <div class="archive-row-actions">
                      <button
                        type="button"
                        class="btn-secondary archive-restore-btn"
                        disabled={Boolean(restoringPath)}
                        onClick={() => void handleRestore(entry)}
                        data-tooltip={session.detached ? session.cwd : uiText("恢复到项目")}
                      >
                        <UndoIcon size={13} />
                        <span>{busyThis ? uiText("恢复中…") : session.detached ? uiText("重新关联") : uiText("恢复")}</span>
                      </button>
                      {!session.detached && <button
                        type="button"
                        class="btn-ghost-sm danger archive-delete-btn"
                        disabled={Boolean(restoringPath)}
                        onClick={() => onRequestDelete(project, session, from)}
                        aria-label={uiText("永久删除")}
                        data-tooltip={uiText("永久删除")}
                      >
                        <TrashIcon size={13} />
                      </button>}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div class="archive-empty">
              <span class="archive-empty-icon" aria-hidden="true">
                <ArchiveIcon size={20} />
              </span>
              <h2 class="archive-empty-title">
                {archived.length > 0 ? uiText("没有匹配的归档会话") : uiText("暂无归档会话")}
              </h2>
              <p class="archive-empty-desc">
                {archived.length > 0
                  ? uiText("试试更换搜索关键词或清除目录筛选条件。")
                  : uiText("在侧栏会话的「···」菜单中选择「归档会话」后，会收纳到这里，随时可以恢复。")}
              </p>
              {archived.length > 0 ? (
                <button
                  type="button"
                  class="btn-secondary"
                  onClick={() => {
                    setQuery("");
                    setFolderFilter("");
                  }}
                >
                  {uiText("清空筛选")}
                </button>
              ) : (
                <button type="button" class="btn-secondary" onClick={onClose}>
                  {uiText("返回对话")}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
