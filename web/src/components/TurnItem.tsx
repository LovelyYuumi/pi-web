import { serverText, uiText, useLanguage } from "../lib/i18n";
import { formatMessageTimestamp, TurnDetails, type DetailsState } from "./TurnDetails";
import { TaskResult } from "./TaskResult";
import { TurnFiles } from "./TurnFiles";
import type { ComponentProps } from "preact";
import { memo } from "preact/compat";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { SubagentRunSummary, Turn, TurnModelInfo } from "@shared/types";
import {
  extractMarkdownWorkspaceImages,
  SafeMarkdown,
  type GeneratedImageRenderContext,
  type WorkspaceImageRenderContext
} from "../lib/markdown";
import { workspaceAnswerLink, type AnswerLink } from "../lib/answer-links";
import { absoluteChatImagePath, workspaceChatImagePath } from "@shared/markdown-image";
import { workspaceFile } from "@shared/workspace-path";
import { turnSequence } from "../lib/turn-sequence";
import { CheckIcon, ClockIcon, CopyIcon, DownloadIcon, ExpandIcon, ExternalLinkIcon, FolderIcon, GitBranchIcon, KeyIcon, PencilIcon, TargetIcon, UndoIcon } from "./Icons";
import type { AuthorizedFolderRef } from "../lib/turn-file-ui";
import { TurnProcessPanel } from "./TurnProcessPanel";
import { captureHistoricalTurn } from "../lib/session-workbench-state";
import { SubagentRuns } from "./SubagentRuns";
import { downloadMarkdownFile, generatedImageUrl, importTemporaryImage, runMagpieActionApi, saveSessionExport, temporaryImageUrl, workspaceImageUrl } from "../lib/api";
import type { LightboxImageItem } from "../lib/image-lightbox";
import {
  agentCommandPrompt,
  exportCommandPrompt,
  goalCommandPrompt,
  grillMeCommandPrompt,
  imageCommandPrompt,
  leadingSkillCommands,
  parseExportInvocation,
  planCommandPrompt,
  reviewCommandPrompt,
  teamCommandPrompt
} from "@shared/prompt-invocations";
import { redactExportSecrets } from "@shared/export-redact";
import { extractMarkdownGeneratedImageRefs, isGeneratedImagePath } from "@shared/generated-images";
import { PromptTag } from "./PromptTag";

interface TurnItemProps {
  preserveTracePosition: (anchor: HTMLElement, change: () => void) => void;
  cwd: string;
  projectFolders?: ReadonlyArray<AuthorizedFolderRef>;
  sessionKey: string;
  turn: Turn;
  deferOffscreen: boolean;
  highlighted?: boolean;
  cancellingSubagentId?: string | null;
  onOpenFile?: (filePath: string, type?: "file" | "diff", line?: number, override?: { folderId?: string; relPath?: string }) => void;
  onOpenTurnDiff?: ComponentProps<typeof TurnFiles>["onOpenTurnDiff"];
  onReviewTurn?: ComponentProps<typeof TurnFiles>["onReviewTurn"];
  onRepair?: (sessionKey: string, text: string) => void;
  onTurnFilesReverted?: (turnId: string, revertedPaths: string[]) => void;
  onInspectSubagent?: (run: SubagentRunSummary) => void;
  onCancelSubagent?: (runId: string) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  onOpenAnswerLink?: (link: AnswerLink) => void;
  sessionBusy?: boolean;
  onRewindTurnToComposer?: (turn: Turn) => Promise<void> | void;
  onOpenProviderSettings?: () => void;
  onForkTurn?: (entryId: string) => Promise<void>;
  onPreviewImages?: (items: LightboxImageItem[], startIndex: number) => void;
}

const SYSTEM_KIND_LABEL: Record<"command" | "compaction" | "branch_summary" | "goal_continue" | "custom", string> = {
  command: "扩展命令",
  compaction: "上下文压缩摘要",
  branch_summary: "分支摘要",
  goal_continue: "目标模式",
  custom: "系统提示"
};

function reviewText(text: string, onOpen: TurnItemProps["onOpenFile"]) {
  if (!onOpen || !/(?:^|\n)(?:代码审查意见|Code review feedback)\n/.test(text)) return text;
  return text.split("\n").map((line, i) => {
    const match = /^(.+:\d+) \((旧版|新版|Original|Updated)(?:, [^)]*)?\)$/.exec(line);
    const reference = match && workspaceAnswerLink(match[1]!);
    const old = match?.[2] === "旧版" || match?.[2] === "Original";
    return <>{i > 0 && "\n"}{reference?.line ? <button type="button" class="turn-review-link"
      data-tooltip={uiText(old ? "打开当前 Git 差异" : "打开当前源文件")}
      onClick={() => onOpen(reference.path, old ? "diff" : "file", reference.line)}>{line}</button> : line}</>;
  });
}

function processDuration(turn: Turn): string | undefined {
  if (!turn.completedAt || turn.completedAt <= turn.startedAt || (!turn.toolCalls.length && !turn.thinkingBlocks.length)) return;
  const seconds = Math.max(1, Math.round((turn.completedAt - turn.startedAt) / 1000));
  if (seconds < 60) return uiText("用时 {0} 秒", seconds);
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? uiText("用时 {0} 分 {1} 秒", minutes, remainder) : uiText("用时 {0} 分钟", minutes);
}

function cleanImageCaption(caption: string | undefined, path: string): string {
  const trimmed = caption?.trim() ?? "";
  if (!trimmed) return "";
  const filename = path.split("/").at(-1) ?? "";
  if (trimmed === path || trimmed === filename || isGeneratedImagePath(trimmed)) return "";
  return trimmed;
}

function GeneratedImage({
  sessionKey,
  path,
  index,
  caption,
  inline = false,
  onPreview,
  onOpenWorkbench
}: {
  sessionKey: string;
  path: string;
  index: number;
  caption?: string;
  inline?: boolean;
  onPreview?: () => void;
  onOpenWorkbench?: () => void;
}) {
  const [missing, setMissing] = useState(false);
  const url = generatedImageUrl(sessionKey, path);
  const filename = path.split("/").at(-1) || `image-${index + 1}.png`;
  const cleanCaption = cleanImageCaption(caption, path);
  const label = cleanCaption || uiText("生成的图片 {0}", index + 1);
  const image = <img src={url} alt={label} loading="lazy" decoding="async" onError={() => setMissing(true)} />;

  const media = missing ? (
    <span class="generated-image-missing">{uiText("图片文件已移动或删除。")}</span>
  ) : (
    <span class="generated-image-stage">
      {onPreview ? (
        <button
          type="button"
          class="generated-image-open"
          onClick={onPreview}
          aria-label={uiText("放大查看生成的图片")}
        >
          {image}
        </button>
      ) : onOpenWorkbench ? (
        <button
          type="button"
          class="generated-image-open"
          onClick={onOpenWorkbench}
          aria-label={uiText("在工作台打开生成的图片")}
        >
          {image}
        </button>
      ) : (
        image
      )}
      <span class="generated-image-actions">
        {onPreview ? (
          <button
            type="button"
            class="generated-image-action"
            onClick={onPreview}
            aria-label={uiText("放大查看生成的图片")}
            data-tooltip={uiText("放大查看")}
          >
            <ExpandIcon size={13} />
          </button>
        ) : null}
        <a
          class="generated-image-action"
          href={url}
          download={filename}
          aria-label={uiText("下载图片")}
          data-tooltip={uiText("下载图片")}
        >
          <DownloadIcon size={13} />
        </a>
        {onOpenWorkbench ? (
          <button
            type="button"
            class="generated-image-action"
            onClick={onOpenWorkbench}
            aria-label={uiText("在工作台预览 {0}", path)}
            data-tooltip={uiText("在工作台查看")}
          >
            <FolderIcon size={13} />
          </button>
        ) : null}
      </span>
    </span>
  );

  if (inline) {
    return (
      <span class="generated-image is-inline">
        {media}
        {cleanCaption ? <span class="generated-image-caption">{cleanCaption}</span> : null}
      </span>
    );
  }

  return (
    <figure class="generated-image">
      {media}
      {cleanCaption ? <figcaption class="generated-image-caption">{cleanCaption}</figcaption> : null}
    </figure>
  );
}

function WorkspaceChatImage({
  sessionKey,
  path,
  url,
  temporaryTurnId,
  caption,
  inline = false,
  settled = true,
  onPreview,
  onOpenWorkbench
}: {
  sessionKey: string;
  path: string;
  url: string;
  temporaryTurnId?: string;
  caption?: string;
  inline?: boolean;
  settled?: boolean;
  onPreview?: () => void;
  onOpenWorkbench?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    setFailed(false);
    setError("");
  }, [url, settled]);

  const filename = path.split("/").at(-1) || "image.png";
  const cleanCaption = cleanImageCaption(caption, path);
  const label = cleanCaption || filename;

  const retry = async () => {
    if (pending) return;
    if (temporaryTurnId) {
      if (!window.confirm(uiText("读取这张临时图片，并为当前会话保存本地副本？\n{0}", path))) return;
      setPending(true);
      try {
        await importTemporaryImage(sessionKey, temporaryTurnId, path);
      } catch (err) {
        setError(err instanceof Error ? err.message : uiText("无法读取图片"));
        return;
      } finally {
        setPending(false);
      }
    }
    setError("");
    setFailed(false);
  };

  if (failed || (temporaryTurnId && !settled)) {
    return (
      <span class="chat-image-recovery">
        <span><strong>{label}</strong> · {error || (temporaryTurnId ? uiText("临时图片") : uiText("图片不存在或无法预览"))}</span>
        <button type="button" class="btn-ghost-sm" disabled={pending || !settled} onClick={retry} data-tooltip={path}>
          {pending ? uiText("读取中…") : temporaryTurnId && !error ? uiText("查看并保存") : uiText("重试")}
        </button>
      </span>
    );
  }

  const image = (
    <img
      src={url}
      alt={label}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={event => {
        if (!temporaryTurnId) {
          const resource = performance.getEntriesByName(event.currentTarget.src, "resource").at(-1) as PerformanceResourceTiming | undefined;
          if (resource?.responseStatus === 403) setError(uiText("当前会话无权读取此图片"));
          if (resource?.responseStatus === 404) setError(uiText("未找到图片，请检查路径"));
          if (resource?.responseStatus === 422) setError(uiText("图片格式无效或超过 12 MB。"));
        }
        setFailed(true);
      }}
    />
  );

  const media = (
    <span class="generated-image-stage">
      {onPreview ? (
        <button
          type="button"
          class="generated-image-open"
          onClick={onPreview}
          aria-label={uiText("放大查看图片")}
        >
          {image}
        </button>
      ) : onOpenWorkbench ? (
        <button
          type="button"
          class="generated-image-open"
          onClick={onOpenWorkbench}
          aria-label={uiText("在工作台查看")}
        >
          {image}
        </button>
      ) : (
        image
      )}
      <span class="generated-image-actions">
        {onPreview ? (
          <button
            type="button"
            class="generated-image-action"
            onClick={onPreview}
            aria-label={uiText("放大查看图片")}
            data-tooltip={uiText("放大查看")}
          >
            <ExpandIcon size={13} />
          </button>
        ) : null}
        <a
          class="generated-image-action"
          href={url}
          download={filename}
          aria-label={uiText("下载图片")}
          data-tooltip={uiText("下载图片")}
        >
          <DownloadIcon size={13} />
        </a>
        {onOpenWorkbench ? (
          <button
            type="button"
            class="generated-image-action"
            onClick={onOpenWorkbench}
            aria-label={uiText("在工作台预览 {0}", path)}
            data-tooltip={uiText("在工作台查看")}
          >
            <FolderIcon size={13} />
          </button>
        ) : null}
      </span>
    </span>
  );

  if (inline) {
    return (
      <span class="generated-image is-inline">
        {media}
        {cleanCaption ? <span class="generated-image-caption">{cleanCaption}</span> : null}
      </span>
    );
  }

  return (
    <figure class="generated-image">
      {media}
      {cleanCaption ? <figcaption class="generated-image-caption">{cleanCaption}</figcaption> : null}
    </figure>
  );
}

const MAGPIE_CONN_ERR_RE =
  /econnrefused|fetch failed|failed to fetch|connection error|connection refused|unable to connect|socket hang up/i;

const AUTH_OR_LOGIN_ERR_RE =
  /sign-?in is no longer valid|run \/login|\/login\b|unauthorized|\b401\b|invalid[_ ]?api[_ ]?key|authentication failed|token (?:has )?expired|not logged in|please (?:log ?in|sign[- ]?in)|sign[- ]?in(?: to [a-z0-9._-]+)? again|re-?authenticate|api key (?:is )?(?:missing|invalid|expired)|凭据已失效|登录已失效|未登录/i;

function isMagpieConnectionError(
  modelsUsed: ReadonlyArray<TurnModelInfo> | undefined,
  errorMessage?: string
): boolean {
  if (!errorMessage || !MAGPIE_CONN_ERR_RE.test(errorMessage)) return false;
  if (modelsUsed?.some((m) => m.provider === "magpie")) return true;
  return /127\.0\.0\.1:3425|localhost:3425|magpie/i.test(errorMessage);
}

function isAuthOrLoginError(errorMessage?: string): boolean {
  return Boolean(errorMessage && AUTH_OR_LOGIN_ERR_RE.test(errorMessage));
}

export const TurnItem = memo(function TurnItem({
  cwd,
  projectFolders,
  sessionKey,
  turn,
  deferOffscreen,
  highlighted = false,
  cancellingSubagentId,
  preserveTracePosition,
  onOpenFile,
  onOpenTurnDiff,
  onReviewTurn,
  onRepair,
  onTurnFilesReverted,
  onInspectSubagent,
  onCancelSubagent,
  onNotify,
  onOpenAnswerLink,
  sessionBusy = false,
  onRewindTurnToComposer,
  onOpenProviderSettings,
  onForkTurn,
  onPreviewImages
}: TurnItemProps) {
  const language = useLanguage();
  const [copied, setCopied] = useState(false);
  const [launchingMagpie, setLaunchingMagpie] = useState(false);
  const [exportCopied, setExportCopied] = useState(false);
  const [savingExport, setSavingExport] = useState(false);
  const [savedExportPath, setSavedExportPath] = useState<string | undefined>(turn.exportMeta?.savedRelPath);
  const [userCopied, setUserCopied] = useState(false);
  const [rewindBusy, setRewindBusy] = useState(false);
  const [forkBusy, setForkBusy] = useState(false);
  const [details, setDetails] = useState<DetailsState | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const exportCopyTimerRef = useRef<number | null>(null);
  const userCopyTimerRef = useRef<number | null>(null);
  useEffect(() => {
    setSavedExportPath(turn.exportMeta?.savedRelPath);
  }, [turn.id, turn.exportMeta?.savedRelPath]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (exportCopyTimerRef.current !== null) {
        window.clearTimeout(exportCopyTimerRef.current);
      }
      if (userCopyTimerRef.current !== null) {
        window.clearTimeout(userCopyTimerRef.current);
      }
    };
  }, []);

  const kind = turn.userMessage.kind;
  const isUserLike = kind === "user" || kind === undefined;
  const imageDescription = kind === "command" ? imageCommandPrompt(turn.userMessage.text) : undefined;
  const grillMeDescription = isUserLike ? grillMeCommandPrompt(turn.userMessage.text) : undefined;
  const goalDescription = isUserLike ? goalCommandPrompt(turn.userMessage.text) : undefined;
  const planDescription = isUserLike ? planCommandPrompt(turn.userMessage.text) : undefined;
  const reviewDescription = isUserLike ? reviewCommandPrompt(turn.userMessage.text) : undefined;
  const exportDescription =
    isUserLike || (kind === "command" && Boolean(turn.exportMeta))
      ? exportCommandPrompt(turn.userMessage.text)
      : undefined;
  const agentDescription = isUserLike ? agentCommandPrompt(turn.userMessage.text) : undefined;
  const teamDescription = isUserLike ? teamCommandPrompt(turn.userMessage.text) : undefined;

  const primaryCmdKind =
    imageDescription !== undefined
      ? "image"
      : grillMeDescription !== undefined
        ? "grill-me"
        : goalDescription !== undefined
          ? "goal"
          : planDescription !== undefined
            ? "plan"
            : reviewDescription !== undefined
              ? "review"
              : exportDescription !== undefined
                ? "export"
                : agentDescription !== undefined
                  ? "agent"
                  : teamDescription !== undefined
                    ? "team"
                    : undefined;
  const primaryCmdBody =
    imageDescription ??
    grillMeDescription ??
    goalDescription ??
    planDescription ??
    reviewDescription ??
    exportDescription ??
    agentDescription ??
    teamDescription;

  const skillSourceText = primaryCmdBody !== undefined ? primaryCmdBody : turn.userMessage.text;
  const leadingSkills = isUserLike || primaryCmdBody !== undefined ? leadingSkillCommands(skillSourceText) : undefined;
  const afterSkillsText = skillSourceText.slice(leadingSkills?.argumentsStart ?? 0);
  const imageWithSkill = !primaryCmdKind && leadingSkills ? imageCommandPrompt(afterSkillsText) : undefined;
  const allSkillNames = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const name of leadingSkills?.names ?? []) {
      if (!seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    for (const name of turn.userMessage.invokedSkills ?? []) {
      if (name && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }, [leadingSkills?.names, turn.userMessage.invokedSkills]);
  const effectiveCmdKind = primaryCmdKind ?? (imageWithSkill !== undefined ? "image" : undefined);

  const promptTag =
    effectiveCmdKind || allSkillNames.length > 0 ? (
      <div class="turn-prompt-tags">
        {effectiveCmdKind ? <PromptTag kind={effectiveCmdKind} /> : null}
        {allSkillNames.map((name) => (
          <PromptTag key={name} kind="skill" name={name} />
        ))}
      </div>
    ) : null;
  const userText = imageWithSkill ?? afterSkillsText;
  const planHeader = isUserLike && /^\[已批准方案 · v\d+\] [^\n]+\n/.exec(userText)?.[0];
  const isGoalContinue = kind === "goal_continue";
  const parsedExportCmd = parseExportInvocation(turn.userMessage.text);
  const effectiveExportMeta =
    turn.exportMeta ??
    (parsedExportCmd && !parsedExportCmd.raw
      ? { mode: "handoff" as const }
      : undefined);
  const effectiveSavedPath = savedExportPath ?? effectiveExportMeta?.savedRelPath;
  const isSystemEntry =
    ((kind === "command" && imageDescription === undefined && !turn.exportMeta) ||
      kind === "custom" ||
      kind === "compaction" ||
      kind === "branch_summary" ||
      isGoalContinue);

  const handleCopyReply = async () => {
    if (!turn.assistantText) return;
    try {
      await navigator.clipboard.writeText(turn.assistantText);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const handleCopyUserMessage = async () => {
    const text = turn.userMessage.text.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setUserCopied(true);
      if (userCopyTimerRef.current !== null) {
        window.clearTimeout(userCopyTimerRef.current);
      }
      userCopyTimerRef.current = window.setTimeout(() => {
        setUserCopied(false);
        userCopyTimerRef.current = null;
      }, 1800);
    } catch {
      // Ignore clipboard permission failure
    }
  };

  const settled = turn.status !== "running" && turn.status !== "waiting_input";
  const canRewindToComposer = Boolean(turn.userEntryId) && Boolean(onRewindTurnToComposer);
  const handleTriggerRewind = () => {
    if (!canRewindToComposer || sessionBusy || forkBusy || rewindBusy) return;
    setRewindBusy(true);
    void Promise.resolve(onRewindTurnToComposer?.(turn))
      .catch(() => {})
      .finally(() => setRewindBusy(false));
  };
  const canShowUserCopy = Boolean(turn.userMessage.text.trim());
  const canShowCopy = Boolean(turn.assistantText) && settled;
  const sequence = useMemo(() => turnSequence(turn), [turn]);
  const userLightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      (turn.userMessage.images ?? []).map((img, idx) => ({
        src: `data:${img.mimeType};base64,${img.data}`,
        alt: uiText("附件图片 {0}", idx + 1),
        title: uiText("附件图片 {0}", idx + 1),
        mimeType: img.mimeType
      })),
    [turn.userMessage.images, language]
  );
  const inlineGeneratedRefs = useMemo(
    () => extractMarkdownGeneratedImageRefs(turn.assistantText, turn.generatedImages ?? []),
    [turn.assistantText, turn.generatedImages]
  );

  const remainingGeneratedImages = useMemo(() => {
    const all = turn.generatedImages ?? [];
    if (!all.length || !inlineGeneratedRefs.length) return all;
    const embedded = new Set(inlineGeneratedRefs.map((ref) => ref.path));
    return all.filter((path) => !embedded.has(path));
  }, [turn.generatedImages, inlineGeneratedRefs]);

  const orderedGeneratedEntries = useMemo(() => {
    const entries: Array<{ path: string; alt: string }> = [];
    const seen = new Set<string>();
    for (const ref of inlineGeneratedRefs) {
      if (!seen.has(ref.path)) {
        seen.add(ref.path);
        entries.push(ref);
      }
    }
    for (const path of remainingGeneratedImages) {
      if (!seen.has(path)) {
        seen.add(path);
        entries.push({ path, alt: "" });
      }
    }
    return entries;
  }, [inlineGeneratedRefs, remainingGeneratedImages]);

  const generatedLightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      orderedGeneratedEntries.map(({ path, alt }, index) => {
        const cleanAlt = cleanImageCaption(alt, path);
        return {
          src: generatedImageUrl(sessionKey, path),
          alt: cleanAlt || uiText("生成的图片 {0}", index + 1),
          title: cleanAlt || path.split("/").at(-1) || uiText("生成的图片 {0}", index + 1),
          filename: path.split("/").at(-1),
          workspacePath: path,
          onOpenInWorkbench: onOpenFile ? () => onOpenFile(path, "file") : undefined
        };
      }),
    [orderedGeneratedEntries, sessionKey, onOpenFile, language]
  );

  const generatedImageIndexByPath = useMemo(() => {
    const map = new Map<string, number>();
    orderedGeneratedEntries.forEach((entry, idx) => map.set(entry.path, idx));
    return map;
  }, [orderedGeneratedEntries]);

  const markdownGeneratedImages = useMemo<GeneratedImageRenderContext | undefined>(() => {
    const all = turn.generatedImages;
    if (!all || !all.length) return undefined;
    const allowedPaths = new Set(all);
    return {
      allowedPaths,
      renderImage: (path, alt, key, block) => {
        const lightboxIdx = generatedImageIndexByPath.get(path) ?? 0;
        return (
          <GeneratedImage
            key={key}
            sessionKey={sessionKey}
            path={path}
            index={lightboxIdx}
            caption={alt}
            inline={!block}
            onPreview={onPreviewImages ? () => onPreviewImages(generatedLightboxItems, lightboxIdx) : undefined}
            onOpenWorkbench={onOpenFile ? () => onOpenFile(path, "file") : undefined}
          />
        );
      }
    };
  }, [turn.generatedImages, sessionKey, generatedImageIndexByPath, generatedLightboxItems, onPreviewImages, onOpenFile]);

  const openWorkspaceImageInWorkbench = useMemo(() => {
    if (!onOpenFile) return undefined;
    return (imagePath: string) => {
      let override: { folderId?: string; relPath?: string } | undefined;
      if (projectFolders?.length) {
        const slashIdx = imagePath.indexOf("/");
        if (slashIdx > 0) {
          const firstSeg = imagePath.slice(0, slashIdx);
          const tailRel = imagePath.slice(slashIdx + 1);
          if (tailRel) {
            const matched = projectFolders.find((f) => {
              const base = f.path.replace(/[\\/]+$/, "").split(/[\\/]/).at(-1) || "";
              return f.name === firstSeg || base === firstSeg;
            });
            if (matched) {
              override = { folderId: matched.folderId, relPath: tailRel };
            }
          }
        }
      }
      onOpenFile(imagePath, "file", undefined, override);
    };
  }, [onOpenFile, projectFolders]);

  const chatImageSource = useMemo(() => {
    const project = { folders: [...(projectFolders ?? [])] };
    const source = (path: string) => {
      if (!/^(?:\/|[a-z]:\/)/i.test(path)) {
        return { src: workspaceImageUrl(sessionKey, path), open: openWorkspaceImageInWorkbench
          ? () => openWorkspaceImageInWorkbench(path) : undefined };
      }
      const target = workspaceFile(project, cwd, path);
      if (target?.folder.folderId) {
        const { relPath, folder: { folderId } } = target;
        return { src: workspaceImageUrl(sessionKey, relPath, folderId), open: onOpenFile
          ? () => onOpenFile(path, "file", undefined, { folderId, relPath }) : undefined };
      }
      return { src: temporaryImageUrl(sessionKey, turn.id, path), temporaryTurnId: turn.id };
    };
    const resolvePath = (href: string) => {
      const absolute = absoluteChatImagePath(href);
      if (!absolute) return workspaceChatImagePath(href);
      if (workspaceFile(project, cwd, absolute)?.folder.folderId) return absolute;
      // The host makes the authoritative temp-directory check after explicit consent.
      return /^(?:\/(?:private\/)?(?:tmp\/|var\/folders\/[^/]+\/[^/]+\/T\/)|[a-z]:\/(?:.*\/)?(?:temp|tmp)\/)/i.test(absolute)
        ? absolute : null;
    };
    return { source, resolvePath };
  }, [projectFolders, cwd, sessionKey, turn.id, openWorkspaceImageInWorkbench, onOpenFile]);

  const previousImages = useRef<ReturnType<typeof extractMarkdownWorkspaceImages>>([]);
  const workspaceImageRefs = useMemo(() => {
    const excluded = turn.generatedImages?.length ? new Set(turn.generatedImages) : undefined;
    const refs = extractMarkdownWorkspaceImages(turn.assistantText, excluded, chatImageSource.resolvePath);
    const prev = previousImages.current;
    if (prev.length === refs.length && refs.every((ref, i) => ref.path === prev[i].path && ref.alt === prev[i].alt)) return prev;
    previousImages.current = refs;
    return refs;
  }, [turn.assistantText, turn.generatedImages, chatImageSource]);

  const markdownWorkspaceImages = useMemo<WorkspaceImageRenderContext | undefined>(() => {
    if (!sessionKey) return undefined;
    const item = (path: string, alt: string): LightboxImageItem => {
      const filename = path.split("/").at(-1) || path;
      const title = cleanImageCaption(alt, path) || filename;
      const { src, open } = chatImageSource.source(path);
      return { src, alt: title, title, filename, workspacePath: path, onOpenInWorkbench: open };
    };
    // A temporary link may not have a saved copy yet. Never page into an unapproved file.
    const gallery = workspaceImageRefs
      .filter(ref => !chatImageSource.source(ref.path).temporaryTurnId)
      .map(ref => item(ref.path, ref.alt));
    return {
      resolvePath: chatImageSource.resolvePath,
      renderImage: (path, alt, key, block) => {
        const { src, open, temporaryTurnId } = chatImageSource.source(path);
        const index = gallery.findIndex(entry => entry.workspacePath === path);
        return (
          <WorkspaceChatImage
            key={key + src}
            sessionKey={sessionKey}
            path={path}
            url={src}
            temporaryTurnId={temporaryTurnId}
            caption={alt}
            inline={!block}
            settled={settled}
            onPreview={onPreviewImages ? () => index >= 0
              ? onPreviewImages(gallery, index)
              : onPreviewImages([item(path, alt)], 0) : undefined}
            onOpenWorkbench={open}
          />
        );
      }
    };
  }, [sessionKey, settled, workspaceImageRefs, chatImageSource, onPreviewImages]);
  const modelsUsed = turn.modelsUsed;
  const duration = processDuration(turn);
  const sentTimeText = useMemo(() => formatMessageTimestamp(turn.userMessage.timestamp), [turn.userMessage.timestamp]);
  const hasDetails = settled && Boolean(turn.metrics || modelsUsed?.length || turn.userMessage.timestamp ||
    turn.completedAt || turn.taskUsage || turn.cacheUsage || turn.contextReuse || turn.inputWaitMs || turn.retryWaitMs);
  const shouldDefer = deferOffscreen && !details;

  return (
    <article
      data-turn-id={turn.id}
      tabIndex={-1}
      class={`turn-card${shouldDefer ? " turn-deferred" : ""}${highlighted ? " is-jump-highlight" : ""}${details && hasDetails ? " has-open-tps" : ""}`}
      aria-label={uiText("对话轮次")}
    >
      {isSystemEntry ? (
        <div class={isGoalContinue ? "turn-system-row turn-goal-continue-row" : "turn-system-row"}>
          <div class={isGoalContinue ? "turn-system-chip turn-goal-continue-chip" : "turn-system-chip"}>
            {isGoalContinue ? <TargetIcon size={12} /> : null}
            <span class="turn-system-kind">{uiText(SYSTEM_KIND_LABEL[kind])}</span>
            <span class="turn-system-text">
              {isGoalContinue && turn.goalMeta
                ? uiText("自动续跑 · 第 {0}/{1} 轮", turn.goalMeta.round, turn.goalMeta.maxRounds)
                : kind === "command"
                  ? turn.userMessage.text
                  : uiText(turn.userMessage.text)}
            </span>
          </div>
        </div>
      ) : (
        <div class="turn-user-row">
          {turn.userMessage.images?.length ? (
            <div class="turn-user-images">
              {turn.userMessage.images.map((img, idx) => {
                const src = `data:${img.mimeType};base64,${img.data}`;
                const alt = uiText("附件图片 {0}", idx + 1);
                return onPreviewImages ? (
                  <button
                    key={idx}
                    type="button"
                    class="turn-user-image-btn"
                    onClick={() => onPreviewImages(userLightboxItems, idx)}
                    aria-label={uiText("放大查看附件图片 {0}", idx + 1)}
                    data-tooltip={uiText("点击放大查看")}
                  >
                    <img src={src} alt={alt} loading="lazy" />
                    <span class="img-zoom-cue" aria-hidden="true"><ExpandIcon size={12} /></span>
                  </button>
                ) : (
                  <img key={idx} src={src} alt={alt} loading="lazy" />
                );
              })}
            </div>
          ) : null}
          {userText ? (
            <div class={`turn-user-bubble${promptTag ? " has-prompt-tag" : ""}`}>
              {promptTag}
              {planHeader ? <details class="approved-plan">
                <summary>{planHeader.trim()}</summary>
                {reviewText(userText.slice(planHeader.length), onOpenFile)}
              </details> : promptTag ? <span class="turn-user-prompt">{reviewText(userText, onOpenFile)}</span> : reviewText(userText, onOpenFile)}
            </div>
          ) : promptTag}
          {(canShowUserCopy || sentTimeText || canRewindToComposer || (turn.userEntryId && onForkTurn)) ? (
            <div class="turn-user-meta">
              {canRewindToComposer ? (
                <button
                  type="button"
                  class="turn-time-trigger"
                  disabled={sessionBusy || forkBusy || rewindBusy}
                  onClick={handleTriggerRewind}
                  aria-label={uiText("修改并重新提问")}
                  data-tooltip={uiText("撤回本轮到输入框重新编辑（原回答保留在 /tree）")}
                >
                  <PencilIcon size={12} />
                </button>
              ) : null}
              {turn.userEntryId && onForkTurn ? (
                <button
                  type="button"
                  class="turn-time-trigger"
                  disabled={sessionBusy || forkBusy || rewindBusy}
                  onClick={() => {
                    setForkBusy(true);
                    void onForkTurn(turn.userEntryId!)
                      .catch(() => {})
                      .finally(() => setForkBusy(false));
                  }}
                  aria-label={uiText("从这里另开新对话")}
                  data-tooltip={uiText("从这里另开新对话（保留原对话）")}
                >
                  <GitBranchIcon size={12} />
                </button>
              ) : null}
              {canShowUserCopy ? (
                <button
                  type="button"
                  class={`turn-time-trigger${userCopied ? " is-copied" : ""}`}
                  onClick={() => void handleCopyUserMessage()}
                  aria-label={userCopied ? uiText("已复制提问") : uiText("复制提问内容")}
                  data-tooltip={userCopied ? uiText("已复制提问") : uiText("复制提问内容")}
                >
                  {userCopied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                </button>
              ) : null}
              {sentTimeText ? (
                <button
                  type="button"
                  class="turn-time-trigger"
                  aria-label={uiText("发送时间")}
                  data-tooltip={uiText("发送于 {0}", sentTimeText)}
                >
                  <ClockIcon size={12} />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {sequence.map((part) => part.kind === "text" ? (
        <div class="turn-assistant-wrap chat-prose" key={`text-${part.offset}`}>
          <SafeMarkdown text={imageDescription !== undefined ? uiText(part.text) : part.text}
            streaming={!settled} onOpenLink={onOpenAnswerLink}
            generatedImages={markdownGeneratedImages}
            workspaceImages={markdownWorkspaceImages} />
        </div>
      ) : (
        <TurnProcessPanel key={`process-${part.offset}`} sessionKey={sessionKey} items={part.items}
          liveStatus={part.liveStatus} onOpenFile={onOpenFile} preservePosition={preserveTracePosition} />
      ))}

      {turn.hookEvents?.length ? (
        <div class="turn-assistant-wrap">
          <div class="turn-hook-trail" role="list" aria-label={uiText("生命周期 Hook 轨迹")}>
            {turn.hookEvents.map((ev, idx) => (
              <span
                key={`${ev.id}-${ev.ts}-${idx}`}
                role="listitem"
                class={`turn-hook-pill is-${ev.outcome}`}
                title={ev.message || ev.additionalContext || `${ev.event} · ${ev.hookName}`}
              >
                <span class="turn-hook-dot" aria-hidden="true" />
                <span class="turn-hook-event">{ev.event}</span>
                <span class="turn-hook-name">{ev.hookName}</span>
                {ev.toolName ? <span class="turn-hook-meta">· {ev.toolName}</span> : null}
                {ev.durationMs > 0 ? <span class="turn-hook-meta">{ev.durationMs}ms</span> : null}
                {ev.outcome === "block" && ev.message ? (
                  <span class="turn-hook-reason">{ev.message}</span>
                ) : null}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {turn.subagentRuns?.length ? (
        <div class="turn-assistant-wrap">
          <SubagentRuns
            runs={turn.subagentRuns}
            onReview={settled && onReviewTurn && turn.userEntryId && turn.fileChanges?.some(f => !f.reverted)
              ? () => onReviewTurn(captureHistoricalTurn(turn)) : undefined}
            cancellingId={cancellingSubagentId}
            onInspect={(runId) => {
              const found = turn.subagentRuns?.find((r) => r.runId === runId);
              if (found) onInspectSubagent?.(found);
            }}
            onCancel={onCancelSubagent}
          />
        </div>
      ) : null}

      {remainingGeneratedImages.length ? (
        <div class={`generated-images${remainingGeneratedImages.length === 1 ? " is-single" : ""}`}>
          {remainingGeneratedImages.map((path) => {
            const lightboxIdx = generatedImageIndexByPath.get(path) ?? 0;
            return (
              <GeneratedImage
                key={path}
                sessionKey={sessionKey}
                path={path}
                index={lightboxIdx}
                onPreview={onPreviewImages ? () => onPreviewImages(generatedLightboxItems, lightboxIdx) : undefined}
                onOpenWorkbench={onOpenFile ? () => onOpenFile(path, "file") : undefined}
              />
            );
          })}
        </div>
      ) : null}

      {effectiveExportMeta && settled && turn.assistantText.trim() ? (
        <div class="turn-assistant-wrap">
          <div class="turn-export-card-bar" role="region" aria-label={uiText("会话导出操作")}>
            <div class="turn-export-card-meta">
              <span class="turn-export-badge">
                <DownloadIcon size={12} />
                <span>
                  {effectiveExportMeta.mode === "raw"
                    ? uiText("原始对话记录")
                    : uiText("跨 Agent 交接摘要")}
                </span>
              </span>
              {effectiveSavedPath ? (
                <span class="turn-export-saved-path">{effectiveSavedPath}</span>
              ) : null}
            </div>
            <div class="turn-export-card-actions">
              <button
                type="button"
                class="btn-secondary turn-export-action-btn"
                onClick={async () => {
                  try {
                    const safeMarkdown = redactExportSecrets(turn.assistantText);
                    await navigator.clipboard.writeText(safeMarkdown);
                    setExportCopied(true);
                    if (exportCopyTimerRef.current !== null) {
                      window.clearTimeout(exportCopyTimerRef.current);
                    }
                    exportCopyTimerRef.current = window.setTimeout(() => {
                      setExportCopied(false);
                      exportCopyTimerRef.current = null;
                    }, 1800);
                    onNotify?.(uiText("已复制交接 Markdown 到剪贴板"), "info");
                  } catch {
                    onNotify?.(uiText("复制失败，请手动选中复制"), "warning");
                  }
                }}
              >
                {exportCopied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                <span>
                  {exportCopied
                    ? uiText("已复制")
                    : effectiveExportMeta.mode === "raw"
                      ? uiText("复制记录")
                      : uiText("一键复制交接提示词")}
                </span>
              </button>
              <button
                type="button"
                class="btn-secondary turn-export-action-btn"
                onClick={() => {
                  const filename =
                    effectiveExportMeta.filename ||
                    `${effectiveExportMeta.mode === "raw" ? "transcript" : "handoff"}-${new Date().toISOString().slice(0, 10)}.md`;
                  downloadMarkdownFile(filename, redactExportSecrets(turn.assistantText));
                }}
              >
                <DownloadIcon size={12} />
                <span>{uiText("下载 .md")}</span>
              </button>
              {effectiveSavedPath && onOpenFile ? (
                <button
                  type="button"
                  class="btn-secondary turn-export-action-btn"
                  onClick={() => onOpenFile(effectiveSavedPath, "file")}
                >
                  <ExternalLinkIcon size={12} />
                  <span>{uiText("在工作台打开")}</span>
                </button>
              ) : (
                <button
                  type="button"
                  class="btn-secondary turn-export-action-btn"
                  disabled={savingExport}
                  onClick={async () => {
                    if (savingExport) return;
                    setSavingExport(true);
                    try {
                      const saved = await saveSessionExport(sessionKey, {
                        markdown: turn.assistantText,
                        turnId: turn.id,
                        filename: effectiveExportMeta.filename
                      });
                      setSavedExportPath(saved.relPath);
                      onNotify?.(uiText("已保存到工作区：{0}", saved.relPath), "info");
                    } catch (err) {
                      onNotify?.(err instanceof Error ? err.message : uiText("保存到工作区失败"), "error");
                    } finally {
                      setSavingExport(false);
                    }
                  }}
                >
                  <span>{uiText(savingExport ? "保存中…" : "保存到工作区")}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {(canShowCopy || hasDetails || duration) ? (
        <div class="turn-assistant-wrap">
          <div class="turn-assistant-actions">
            {canShowCopy ? (
              <button
                type="button"
                class={`turn-action-icon-btn${copied ? " is-copied" : ""}`}
                onClick={() => void handleCopyReply()}
                data-tooltip={copied ? uiText("已复制回答") : uiText("复制回答内容")}
                aria-label={copied ? uiText("已复制回答") : uiText("复制回答内容")}
              >
                {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
              </button>
            ) : null}
            {duration ? <span class="turn-work-duration">{duration}</span> : null}

            {hasDetails && <TurnDetails turn={turn} state={details} onChange={setDetails}/>}
          </div>
        </div>
      ) : null}

      {turn.errorMessage || turn.status === "error" ? (
        <div class="turn-error-box">
          <div class="turn-error-text">
            {turn.status === "interrupted" ? uiText("任务已中断：") : uiText("执行出错：")}
            {serverText(turn.errorMessage) || uiText("模型请求失败")}
          </div>
          {isMagpieConnectionError(modelsUsed, turn.errorMessage) ? (
            <div class="turn-error-recovery">
              <span>{uiText("本机 Magpie 网关似乎未启动，打开 Magpie 后即可重新发送。")}</span>
              <div class="turn-error-recovery-actions">
                <button
                  type="button"
                  class="btn-ghost-sm"
                  disabled={launchingMagpie}
                  onClick={async () => {
                    setLaunchingMagpie(true);
                    try {
                      const res = await runMagpieActionApi("launch");
                      onNotify?.(serverText(res.message), "info");
                    } catch (err) {
                      onNotify?.(
                        err instanceof Error ? serverText(err.message) : uiText("启动 Magpie 失败"),
                        "error"
                      );
                    } finally {
                      setLaunchingMagpie(false);
                    }
                  }}
                >
                  <ExternalLinkIcon size={12} />
                  <span>{launchingMagpie ? uiText("启动中…") : uiText("打开 Magpie")}</span>
                </button>
                {settled && canRewindToComposer ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled={sessionBusy || forkBusy || rewindBusy}
                    onClick={handleTriggerRewind}
                  >
                    <UndoIcon size={12} />
                    <span>{uiText("撤回到输入框")}</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : isAuthOrLoginError(turn.errorMessage) && (onOpenProviderSettings || (settled && canRewindToComposer)) ? (
            <div class="turn-error-recovery">
              <span>{uiText("当前模型账号登录或凭据已失效，可前往重新登录，或撤回到输入框切换其他模型。")}</span>
              <div class="turn-error-recovery-actions">
                {onOpenProviderSettings ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => onOpenProviderSettings()}
                  >
                    <KeyIcon size={12} />
                    <span>{uiText("账号与登录")}</span>
                  </button>
                ) : null}
                {settled && canRewindToComposer ? (
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    disabled={sessionBusy || forkBusy || rewindBusy}
                    onClick={handleTriggerRewind}
                  >
                    <UndoIcon size={12} />
                    <span>{uiText("撤回到输入框")}</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : settled && canRewindToComposer ? (
            <div class="turn-error-recovery">
              <span>{uiText("可撤回本轮到输入框修改、切换模型或直接重发。")}</span>
              <div class="turn-error-recovery-actions">
                <button
                  type="button"
                  class="btn-ghost-sm"
                  disabled={sessionBusy || forkBusy || rewindBusy}
                  onClick={handleTriggerRewind}
                >
                  <UndoIcon size={12} />
                  <span>{uiText("撤回到输入框")}</span>
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {settled && <TaskResult turn={turn} sessionKey={sessionKey} onRepair={onRepair} />}
      {turn.status !== "running" && turn.status !== "waiting_input" && (
        <TurnFiles
          sessionKey={sessionKey}
          cwd={cwd}
          projectFolders={projectFolders}
          turn={turn}
          onOpenFile={onOpenFile}
          onOpenTurnDiff={onOpenTurnDiff}
          onReviewTurn={onReviewTurn}
          onReverted={onTurnFilesReverted}
          onNotify={onNotify}
        />
      )}
    </article>
  );
});
