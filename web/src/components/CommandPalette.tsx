import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  HistoricalSessionMeta,
  RegisteredProject,
  SafeCommandInfo,
  SessionUiStateSnapshot,
  WorkspaceIndexedFile
} from "@shared/types";
import { sessionUiStateId } from "@shared/types";
import { searchProjectFileIndex } from "../lib/api";
import { BUILTIN_PROFILES, readAppearanceProfiles, type AppearanceProfile } from "../lib/appearance-profiles";
import { uiText } from "../lib/i18n";
import { formatShortcutHint } from "../lib/shortcuts";
import { CONFIG_PANELS, type ConfigPanelId } from "./config/types";
import {
  ClockIcon,
  FileCodeIcon,
  FolderIcon,
  GitBranchIcon,
  KeyboardIcon,
  MaximizePaneIcon,
  PanelRightIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  SidebarIcon,
  SlashIcon,
  SlidersIcon,
  SunIcon,
  TerminalIcon
} from "./Icons";

export type CommandPaletteDomain = "all" | "sessions" | "projects" | "files" | "commands" | "actions";

export interface CommandPaletteProps {
  open: boolean;
  projects: RegisteredProject[];
  standalone?: RegisteredProject;
  currentProjectId: string;
  effectiveProject?: RegisteredProject;
  activeSessionKey?: string;
  activeWorktreeFolderId?: string;
  sessionsByProject: Record<string, HistoricalSessionMeta[]>;
  sessionUiState?: SessionUiStateSnapshot | null;
  commands: SafeCommandInfo[];
  hasBranchTree: boolean;
  onClose: () => void;
  onSelectProject: (projectId: string) => void;
  onResumeSession: (projectId: string, session: HistoricalSessionMeta) => void;
  onOpenFile: (folderId: string, relPath: string) => void;
  onAddFileToChat: (mention: string) => void;
  onRunCommand: (commandText: string) => void;
  onNewSession: () => void;
  onOpenCreateWorktree?: () => void;
  onOpenBranchTree: () => void;
  onToggleSidebar: () => void;
  onToggleWorkbench: () => void;
  onMaximizeWorkbench: () => void;
  onToggleTerminal: () => void;
  onToggleTheme: () => void;
  onApplyAppearanceProfile: (profile: AppearanceProfile) => void;
  onOpenSettingsPanel: (panel: ConfigPanelId) => void;
  onOpenAutomations?: () => void;
  onOpenShortcuts: () => void;
  onFocusSidebarSearch: () => void;
}

interface PaletteItem {
  id: string;
  domain: Exclude<CommandPaletteDomain, "all">;
  title: string;
  subtitle?: string;
  badge?: string;
  shortcut?: string;
  keywords: string;
  score: number;
  fileMention?: string;
  run: () => void;
  runSecondary?: () => void;
}

const DOMAIN_ORDER: CommandPaletteDomain[] = ["all", "sessions", "projects", "files", "commands", "actions"];

function parsePrefixQuery(raw: string): { forcedDomain: CommandPaletteDomain | null; query: string } {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith(">")) return { forcedDomain: "actions", query: trimmed.slice(1).trim() };
  if (trimmed.startsWith("/")) return { forcedDomain: "commands", query: trimmed.slice(1).trim() };
  if (trimmed.startsWith("@")) return { forcedDomain: "files", query: trimmed.slice(1).trim() };
  if (trimmed.startsWith("#")) return { forcedDomain: "sessions", query: trimmed.slice(1).trim() };
  if (trimmed.startsWith("!")) return { forcedDomain: "projects", query: trimmed.slice(1).trim() };
  return { forcedDomain: null, query: trimmed.trim() };
}

function matchScore(haystack: string, needleLower: string): number {
  if (!needleLower) return 100;
  const h = haystack.toLowerCase();
  if (h === needleLower) return 1000;
  if (h.startsWith(needleLower)) return 800;
  const idx = h.indexOf(needleLower);
  if (idx >= 0) return 600 - Math.min(200, idx);
  const tokens = needleLower.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every((t) => h.includes(t))) {
    return 420;
  }
  return 0;
}

function formatFileMention(file: WorkspaceIndexedFile, effectiveProject?: RegisteredProject): string {
  const folder = effectiveProject?.folders.find((f) => f.folderId === file.folderId);
  const isDefault = !effectiveProject || file.folderId === effectiveProject.defaultFolderId;
  const raw = isDefault || !folder ? file.relPath : `${folder.path.replace(/[\\/]+$/, "")}/${file.relPath}`;
  return "@" + (/\s/.test(raw) ? JSON.stringify(raw) : raw);
}

export function CommandPalette({
  open,
  projects,
  standalone,
  currentProjectId,
  effectiveProject,
  activeSessionKey,
  activeWorktreeFolderId,
  sessionsByProject,
  sessionUiState,
  commands,
  hasBranchTree,
  onClose,
  onSelectProject,
  onResumeSession,
  onOpenFile,
  onAddFileToChat,
  onRunCommand,
  onNewSession,
  onOpenCreateWorktree,
  onOpenBranchTree,
  onToggleSidebar,
  onToggleWorkbench,
  onMaximizeWorkbench,
  onToggleTerminal,
  onToggleTheme,
  onApplyAppearanceProfile,
  onOpenSettingsPanel,
  onOpenAutomations,
  onOpenShortcuts,
  onFocusSidebarSearch
}: CommandPaletteProps) {
  const [rawQuery, setRawQuery] = useState("");
  const [domainTab, setDomainTab] = useState<CommandPaletteDomain>("all");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [indexedFiles, setIndexedFiles] = useState<WorkspaceIndexedFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [filesTruncated, setFilesTruncated] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const { forcedDomain, query } = useMemo(() => parsePrefixQuery(rawQuery), [rawQuery]);
  const activeDomain: CommandPaletteDomain = forcedDomain ?? domainTab;
  const queryLower = query.toLowerCase();

  useEffect(() => {
    if (!open) return;
    setRawQuery("");
    setDomainTab("all");
    setSelectedIdx(0);
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  // Query backend incremental file index when palette is open & Files domain is visible
  useEffect(() => {
    if (!open || !currentProjectId) {
      setIndexedFiles([]);
      setFilesLoading(false);
      return;
    }
    if (activeDomain !== "all" && activeDomain !== "files") {
      return;
    }
    const controller = new AbortController();
    setFilesLoading(true);
    const timer = window.setTimeout(() => {
      void searchProjectFileIndex(currentProjectId, query, {
        folderId: activeWorktreeFolderId,
        limit: activeDomain === "files" ? 40 : 12,
        showHidden: true,
        signal: controller.signal
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setIndexedFiles(res.entries);
          setFilesTruncated(res.truncated);
        })
        .catch(() => {
          if (!controller.signal.aborted) setIndexedFiles([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setFilesLoading(false);
        });
    }, query ? 90 : 0);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, currentProjectId, activeWorktreeFolderId, activeDomain, query]);

  const items = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const results: PaletteItem[] = [];
    const pinnedSet = new Set(sessionUiState?.pinned ?? []);
    const scopes = standalone ? [...projects, standalone] : projects;
    const projectMap = new Map(scopes.map((p) => [p.projectId, p]));

    const includeDomain = (d: Exclude<CommandPaletteDomain, "all">) => activeDomain === "all" || activeDomain === d;

    // 1. Sessions domain
    if (includeDomain("sessions")) {
      const sessionCandidates: PaletteItem[] = [];
      for (const proj of scopes) {
        const scopeName = proj === standalone ? uiText("无项目会话") : proj.name;
        const list = sessionsByProject[proj.projectId] ?? [];
        for (const sess of list) {
          const title = (sess.name || sess.firstMessage || sess.sessionId).trim();
          const uiId = sessionUiStateId(proj.projectId, sess.filePath, sess.sessionId);
          const isPinned = uiId ? pinnedSet.has(uiId) : false;
          const searchStr = `${title} ${sess.firstMessage} ${scopeName} ${sess.worktreeBranch ?? ""} ${sess.folderName ?? ""}`;
          const baseScore = matchScore(searchStr, queryLower);
          if (baseScore <= 0) continue;
          const isCurrentProj = proj.projectId === currentProjectId;
          sessionCandidates.push({
            id: `sess:${proj.projectId}:${sess.filePath}`,
            domain: "sessions",
            title,
            subtitle: sess.worktreeBranch ? `${scopeName} · ${sess.worktreeBranch}` : scopeName,
            badge: isPinned
              ? uiText("已置顶")
              : sess.activeStatus === "running"
                ? uiText("运行中")
                : sess.activeStatus === "waiting_input"
                  ? uiText("等待输入")
                  : undefined,
            keywords: searchStr,
            score: baseScore + (isCurrentProj ? 30 : 0) + (isPinned ? 25 : 0),
            run: () => {
              onClose();
              onResumeSession(proj.projectId, sess);
            }
          });
        }
      }
      sessionCandidates.sort((a, b) => b.score - a.score);
      results.push(...sessionCandidates.slice(0, activeDomain === "sessions" ? 30 : 6));
    }

    // 2. Projects domain
    if (includeDomain("projects")) {
      const projectCandidates: PaletteItem[] = [];
      for (const proj of projects) {
        const folderSummary = proj.folders.map((f) => f.path).join(" · ");
        const searchStr = `${proj.name} ${proj.cwd} ${folderSummary}`;
        const score = matchScore(searchStr, queryLower);
        if (score <= 0) continue;
        projectCandidates.push({
          id: `proj:${proj.projectId}`,
          domain: "projects",
          title: proj.name,
          subtitle: proj.cwd,
          badge: proj.projectId === currentProjectId ? uiText("当前项目") : undefined,
          keywords: searchStr,
          score: score + (proj.projectId === currentProjectId ? 20 : 0),
          run: () => {
            onClose();
            onSelectProject(proj.projectId);
          }
        });
      }
      projectCandidates.sort((a, b) => b.score - a.score);
      results.push(...projectCandidates.slice(0, activeDomain === "projects" ? 24 : 5));
    }

    // 3. Files domain (from backend incremental index)
    if (includeDomain("files")) {
      const showFolderPrefix = (effectiveProject?.folders.length ?? 0) > 1;
      for (let i = 0; i < indexedFiles.length; i++) {
        const file = indexedFiles[i]!;
        const mention = formatFileMention(file, effectiveProject);
        results.push({
          id: `file:${file.folderId}:${file.relPath}`,
          domain: "files",
          title: file.name,
          subtitle: showFolderPrefix ? `${file.folderName} · ${file.relPath}` : file.relPath,
          badge: activeWorktreeFolderId ? uiText("Worktree") : undefined,
          keywords: `${file.name} ${file.relPath}`,
          score: 700 - i,
          fileMention: mention,
          run: () => {
            onClose();
            onOpenFile(file.folderId, file.relPath);
          },
          runSecondary: () => {
            onClose();
            onAddFileToChat(mention);
          }
        });
      }
    }

    // 4. Commands & Skills domain
    if (includeDomain("commands")) {
      const mergedCommands: Array<{ name: string; description: string; source: string }> = [
        ...commands.map((c) => ({ name: c.name, description: c.description || "", source: c.source }))
      ];
      const ensureCmd = (name: string, description: string) => {
        if (!mergedCommands.some((c) => c.name === name)) {
          mergedCommands.push({ name, description, source: "extension" });
        }
      };
      ensureCmd("plan", uiText("只读调研并生成可执行方案"));
      ensureCmd("review", uiText("只读代码审查（工作区或本会话变更）"));
      ensureCmd("tree", uiText("打开会话分支树并切换历史叶节点"));
      ensureCmd("fork", uiText("从最近提问新建独立分叉会话"));
      ensureCmd("permission", uiText("切换工具权限模式（read-only / ask-risky / standard）"));
      ensureCmd("goal", uiText("启动自主目标推进与验收模式"));
      ensureCmd("export", uiText("生成跨 Agent 脱敏交接摘要或原始记录"));
      ensureCmd("grill-me", uiText("发起决策树深度需求访谈"));

      const cmdCandidates: PaletteItem[] = [];
      for (const cmd of mergedCommands) {
        const searchStr = `/${cmd.name} ${cmd.name} ${cmd.description} ${cmd.source}`;
        const score = matchScore(searchStr, queryLower);
        if (score <= 0) continue;
        cmdCandidates.push({
          id: `cmd:${cmd.name}`,
          domain: "commands",
          title: `/${cmd.name}`,
          subtitle: cmd.description || cmd.source,
          badge: cmd.source === "skill" ? "Skill" : cmd.source === "prompt" ? uiText("模板") : undefined,
          keywords: searchStr,
          score,
          run: () => {
            onClose();
            if (cmd.name === "tree" && hasBranchTree) {
              onOpenBranchTree();
            } else {
              onRunCommand(`/${cmd.name} `);
            }
          }
        });
      }
      cmdCandidates.sort((a, b) => b.score - a.score);
      results.push(...cmdCandidates.slice(0, activeDomain === "commands" ? 28 : 6));
    }

    // 5. Actions & Settings domain
    if (includeDomain("actions")) {
      const actionDefs: Array<{
        id: string;
        title: string;
        subtitle: string;
        shortcut?: string;
        keywords: string;
        run: () => void;
      }> = [
        {
          id: "act:new-session",
          title: uiText("新建会话"),
          subtitle: currentProjectId === standalone?.projectId ? uiText("无项目会话")
            : projectMap.get(currentProjectId)?.name || uiText("当前项目"),
          shortcut: formatShortcutHint("new_session"),
          keywords: "new chat session 新建 会话 对话",
          run: () => {
            onClose();
            onNewSession();
          }
        },
        ...(onOpenCreateWorktree
          ? [
              {
                id: "act:new-worktree",
                title: uiText("新建隔离 Worktree 会话"),
                subtitle: uiText("在独立 Git Worktree 分支与沙箱副本目录中并行任务"),
                keywords: "worktree git branch isolated parallel 隔离 并行 分支 工作区",
                run: () => {
                  onClose();
                  onOpenCreateWorktree();
                }
              }
            ]
          : []),
        ...(hasBranchTree && activeSessionKey
          ? [
              {
                id: "act:branch-tree",
                title: uiText("打开会话分支树 (/tree)"),
                subtitle: uiText("查看历史分叉与切换活跃叶节点"),
                keywords: "tree branch history leaf fork 分支 树 节点",
                run: () => {
                  onClose();
                  onOpenBranchTree();
                }
              }
            ]
          : []),
        {
          id: "act:focus-sidebar",
          title: uiText("聚焦侧栏项目与会话过滤"),
          subtitle: uiText("在左侧会话列表搜索标题与正文"),
          shortcut: formatShortcutHint("focus_search"),
          keywords: "search filter sidebar sessions 侧栏 搜索 过滤 会话",
          run: () => {
            onClose();
            onFocusSidebarSearch();
          }
        },
        {
          id: "act:toggle-workbench",
          title: uiText("显示 / 隐藏右侧工作台"),
          subtitle: uiText("文件树、Git 变更、Diff 审阅与终端"),
          shortcut: formatShortcutHint("toggle_workbench"),
          keywords: "workbench files diff git 工作台 文件 变更",
          run: () => {
            onClose();
            onToggleWorkbench();
          }
        },
        {
          id: "act:maximize-workbench",
          title: uiText("最大化 / 还原右侧工作台"),
          subtitle: uiText("全宽浏览代码、Split Diff 与终端"),
          shortcut: formatShortcutHint("maximize_workbench"),
          keywords: "maximize restore split workbench 最大化 还原 工作台",
          run: () => {
            onClose();
            onMaximizeWorkbench();
          }
        },
        {
          id: "act:toggle-terminal",
          title: uiText("打开 / 切换交互终端"),
          subtitle: uiText("会话同步控制台、PTY Shell 与 Pi TUI 接管"),
          shortcut: formatShortcutHint("toggle_terminal"),
          keywords: "terminal shell pty tui console 终端 命令行",
          run: () => {
            onClose();
            onToggleTerminal();
          }
        },
        {
          id: "act:toggle-sidebar",
          title: uiText("显示 / 隐藏左侧边栏"),
          subtitle: uiText("扩展主阅读与对话视野"),
          shortcut: formatShortcutHint("toggle_sidebar"),
          keywords: "sidebar nav 侧边栏 导航",
          run: () => {
            onClose();
            onToggleSidebar();
          }
        },
        {
          id: "act:toggle-theme",
          title: uiText("切换浅色 / 深色主题"),
          subtitle: uiText("在浅色与深色界面外观间即时切换"),
          shortcut: formatShortcutHint("toggle_theme"),
          keywords: "theme dark light appearance 主题 深色 浅色 明暗",
          run: () => {
            onClose();
            onToggleTheme();
          }
        },
        ...(open && queryLower ? [...BUILTIN_PROFILES, ...readAppearanceProfiles()].map((profile, index) => ({
          id: `appearance-profile:${index}`,
          title: "appearance" in profile ? uiText("应用外观方案 {0}", profile.name)
            : uiText("切换外观方案 {0}", uiText(profile.name)),
          subtitle: uiText("外观与排版"),
          keywords: "appearance profile theme reading 外观 方案 主题 排版",
          run: () => {
            onClose();
            onApplyAppearanceProfile(profile);
          }
        })) : []),
        ...(onOpenAutomations
          ? [
              {
                id: "act:automations",
                title: uiText("定时任务"),
                subtitle: uiText("管理 Cron 定时只读/Worktree 巡检任务与查看报告"),
                keywords: "automation cron schedule inspect report 定时 巡检 自动化 调度 报告",
                run: () => {
                  onClose();
                  onOpenAutomations();
                }
              }
            ]
          : []),
        {
          id: "act:shortcuts",
          title: uiText("显示快捷键速查"),
          subtitle: uiText("查看全部导航、工作台与终端快捷键"),
          shortcut: formatShortcutHint("show_shortcuts"),
          keywords: "shortcuts keyboard help 快捷键 帮助",
          run: () => {
            onClose();
            onOpenShortcuts();
          }
        },
        ...CONFIG_PANELS.map((panel) => ({
          id: `cfg:${panel.id}`,
          title: uiText("设置 · {0}", uiText(panel.label)),
          subtitle: uiText(panel.subtitle),
          shortcut: panel.id === "appearance" ? formatShortcutHint("open_settings") : undefined,
          keywords: `settings config 设置 配置 ${panel.label} ${panel.subtitle} ${panel.keywords}`,
          run: () => {
            onClose();
            onOpenSettingsPanel(panel.id);
          }
        }))
      ];

      const actCandidates: PaletteItem[] = [];
      for (const act of actionDefs) {
        const score = matchScore(`${act.title} ${act.subtitle} ${act.keywords}`, queryLower);
        if (score <= 0) continue;
        actCandidates.push({
          ...act,
          domain: "actions",
          score
        });
      }
      actCandidates.sort((a, b) => b.score - a.score);
      results.push(...actCandidates.slice(0, activeDomain === "actions" ? 30 : 8));
    }

    return results;
  }, [
    open,
    activeDomain,
    queryLower,
    projects,
    standalone,
    currentProjectId,
    effectiveProject,
    activeSessionKey,
    activeWorktreeFolderId,
    sessionsByProject,
    sessionUiState,
    indexedFiles,
    commands,
    hasBranchTree,
    onClose,
    onSelectProject,
    onResumeSession,
    onOpenFile,
    onAddFileToChat,
    onRunCommand,
    onNewSession,
    onOpenCreateWorktree,
    onOpenBranchTree,
    onToggleSidebar,
    onToggleWorkbench,
    onMaximizeWorkbench,
    onToggleTerminal,
    onToggleTheme,
    onApplyAppearanceProfile,
    open,
    onOpenSettingsPanel,
    onOpenAutomations,
    onOpenShortcuts,
    onFocusSidebarSearch
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [rawQuery, activeDomain]);

  useEffect(() => {
    if (selectedIdx >= items.length && items.length > 0) {
      setSelectedIdx(items.length - 1);
    }
    const row = listRef.current?.querySelector<HTMLElement>(`[data-palette-idx="${selectedIdx}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, [selectedIdx, items.length]);

  if (!open) return null;

  const domainLabel = (d: CommandPaletteDomain) => {
    switch (d) {
      case "all":
        return uiText("全部");
      case "sessions":
        return uiText("会话");
      case "projects":
        return uiText("项目");
      case "files":
        return uiText("文件");
      case "commands":
        return uiText("命令");
      case "actions":
        return uiText("操作");
    }
  };

  const renderDomainIcon = (d: Exclude<CommandPaletteDomain, "all">, id: string) => {
    if (d === "files") return <FileCodeIcon size={14} />;
    if (d === "projects") return <FolderIcon size={14} />;
    if (d === "sessions") return <PinIcon size={13} />;
    if (d === "commands") return <SlashIcon size={14} />;
    if (id === "act:new-session") return <PlusIcon size={14} />;
    if (id === "act:new-worktree" || id === "act:branch-tree") return <GitBranchIcon size={14} />;
    if (id === "act:toggle-workbench") return <PanelRightIcon size={14} />;
    if (id === "act:maximize-workbench") return <MaximizePaneIcon size={14} />;
    if (id === "act:toggle-terminal") return <TerminalIcon size={14} />;
    if (id === "act:toggle-sidebar") return <SidebarIcon size={14} />;
    if (id === "act:toggle-theme") return <SunIcon size={14} />;
    if (id === "act:automations") return <ClockIcon size={14} />;
    if (id === "act:shortcuts") return <KeyboardIcon size={14} />;
    return <SlidersIcon size={14} />;
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length > 0) setSelectedIdx((i) => (i + 1) % items.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length > 0) setSelectedIdx((i) => (i - 1 + items.length) % items.length);
      return;
    }
    if (e.key === "Tab" && !forcedDomain) {
      e.preventDefault();
      const idx = DOMAIN_ORDER.indexOf(domainTab);
      const next = DOMAIN_ORDER[(idx + (e.shiftKey ? -1 : 1) + DOMAIN_ORDER.length) % DOMAIN_ORDER.length]!;
      setDomainTab(next);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const activeItem = items[selectedIdx];
      if (!activeItem) return;
      if (e.shiftKey && activeItem.runSecondary) {
        activeItem.runSecondary();
      } else {
        activeItem.run();
      }
    }
  };

  return (
    <div
      class="cmdp-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        class="cmdp-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={uiText("全局命令面板")}
        onKeyDown={handleKeyDown}
      >
        <div class="cmdp-search-row">
          <SearchIcon size={15} class="cmdp-search-icon" />
          <input
            ref={inputRef}
            type="text"
            class="cmdp-input"
            value={rawQuery}
            placeholder={uiText("搜索会话、项目、文件、/命令或 >操作…（@ 文件 · # 会话 · / 命令 · > 操作）")}
            aria-label={uiText("全局命令面板搜索框")}
            onInput={(e) => setRawQuery((e.target as HTMLInputElement).value)}
          />
          <kbd class="cmdp-esc-kbd">Esc</kbd>
        </div>

        <div class="cmdp-tabs" role="tablist" aria-label={uiText("命令面板搜索域")}>
          {DOMAIN_ORDER.map((d) => (
            <button
              key={d}
              type="button"
              role="tab"
              aria-selected={activeDomain === d}
              class={`cmdp-tab${activeDomain === d ? " is-active" : ""}`}
              onClick={() => {
                if (forcedDomain) setRawQuery(query);
                setDomainTab(d);
                inputRef.current?.focus();
              }}
            >
              {domainLabel(d)}
            </button>
          ))}
          {filesLoading && (activeDomain === "all" || activeDomain === "files") ? (
            <span class="cmdp-indexing-note">{uiText("索引中…")}</span>
          ) : filesTruncated && (activeDomain === "all" || activeDomain === "files") ? (
            <span class="cmdp-indexing-note">{uiText("大仓已按上限索引")}</span>
          ) : null}
        </div>

        <div ref={listRef} class="cmdp-list" role="listbox" aria-label={uiText("命令面板结果")}>
          {items.length === 0 ? (
            <div class="cmdp-empty">
              {filesLoading ? uiText("正在检索项目文件索引…") : uiText("没有匹配的结果，试试更换关键词或切换分类。")}
            </div>
          ) : (
            items.map((item, idx) => {
              const prevDomain = idx > 0 ? items[idx - 1]!.domain : null;
              const showGroupHeader = activeDomain === "all" && item.domain !== prevDomain;
              const active = idx === selectedIdx;
              return (
                <div key={item.id}>
                  {showGroupHeader ? <div class="cmdp-group-head">{domainLabel(item.domain)}</div> : null}
                  <div
                    role="option"
                    aria-selected={active}
                    data-palette-idx={idx}
                    class={`cmdp-row${active ? " is-active" : ""}`}
                    onMouseEnter={() => setSelectedIdx(idx)}
                    onClick={() => item.run()}
                  >
                    <span class="cmdp-row-icon" aria-hidden="true">
                      {renderDomainIcon(item.domain, item.id)}
                    </span>
                    <div class="cmdp-row-main">
                      <span class="cmdp-row-title">{item.title}</span>
                      {item.subtitle ? <span class="cmdp-row-sub">{item.subtitle}</span> : null}
                    </div>
                    <div class="cmdp-row-right">
                      {item.badge ? <span class="cmdp-badge">{item.badge}</span> : null}
                      {item.runSecondary ? (
                        <button
                          type="button"
                          class="cmdp-inline-btn"
                          title={uiText("添加到聊天输入框 (⇧Enter)")}
                          onClick={(e) => {
                            e.stopPropagation();
                            item.runSecondary?.();
                          }}
                        >
                          @
                        </button>
                      ) : null}
                      {item.shortcut ? <kbd class="cmdp-kbd">{item.shortcut}</kbd> : null}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div class="cmdp-foot">
          <span>
            <kbd class="cmdp-kbd">↑↓</kbd> {uiText("选择")}
          </span>
          <span>
            <kbd class="cmdp-kbd">↵</kbd> {uiText("打开 / 执行")}
          </span>
          <span>
            <kbd class="cmdp-kbd">⇧↵</kbd> {uiText("引用文件到聊天")}
          </span>
          <span>
            <kbd class="cmdp-kbd">Tab</kbd> {uiText("切换分类")}
          </span>
        </div>
      </div>
    </div>
  );
}
