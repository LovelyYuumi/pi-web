import { serverText, thinkingLevelText, uiText, useLanguage, type Language } from "../lib/i18n";
import { TaskResult } from "./TaskResult";
import { TurnFiles } from "./TurnFiles";
import type { ComponentProps } from "preact";
import { memo } from "preact/compat";
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import type { SubagentRunSummary, Turn, TurnModelInfo } from "@shared/types";
import {
  extractMarkdownWorkspaceImages,
  SafeMarkdown,
  type GeneratedImageRenderContext,
  type WorkspaceImageRenderContext
} from "../lib/markdown";
import { workspaceAnswerLink, type AnswerLink } from "../lib/answer-links";
import { turnSequence } from "../lib/turn-sequence";
import { BoltIcon, CheckIcon, ClockIcon, CopyIcon, DownloadIcon, ExpandIcon, ExternalLinkIcon, FolderIcon, GitBranchIcon, InfoIcon, PencilIcon, TargetIcon, UndoIcon } from "./Icons";
import type { AuthorizedFolderRef } from "../lib/turn-file-ui";
import { TurnProcessPanel } from "./TurnProcessPanel";
import { SubagentRuns } from "./SubagentRuns";
import { downloadMarkdownFile, generatedImageUrl, runMagpieActionApi, saveSessionExport, workspaceImageUrl } from "../lib/api";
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
  canCheckpointRevert?: boolean;
  onCheckpointRevertTurn?: (turnId: string) => void;
  onForkTurn?: (entryId: string) => Promise<void>;
  onEditAndResendTurn?: (entryId: string, editedText: string) => Promise<void>;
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

function formatDurationMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

function formatMessageTimestamp(ts: number | undefined): string {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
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
  caption,
  inline = false,
  settled = true,
  onPreview,
  onOpenWorkbench
}: {
  sessionKey: string;
  path: string;
  caption?: string;
  inline?: boolean;
  settled?: boolean;
  onPreview?: () => void;
  onOpenWorkbench?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const url = workspaceImageUrl(sessionKey, path);
  useEffect(() => {
    setFailed(false);
  }, [url, settled]);

  const filename = path.split("/").at(-1) || "image.png";
  const cleanCaption = cleanImageCaption(caption, path);
  const label = cleanCaption || filename;

  if (failed) {
    return <span class="md-img-alt">{uiText("[图片: ")}{label}]</span>;
  }

  const image = (
    <img
      src={url}
      alt={label}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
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

function ReplyModelDetails({ model, language }: { model: TurnModelInfo; language: Language }) {
  return (
    <dl class="tps-tooltip-grid tps-model-fields">
      {model.name && model.name !== model.id ? (
        <div class="tps-tooltip-row"><dt>{uiText("模型名称")}</dt><dd>{model.name}</dd></div>
      ) : null}
      <div class="tps-tooltip-row"><dt>{uiText("模型 ID")}</dt><dd class="mono">{model.id}</dd></div>
      <div class="tps-tooltip-row"><dt>{uiText("供应商")}</dt><dd class="mono">{model.provider}</dd></div>
      {model.thinkingLevel ? (
        <div class="tps-tooltip-row"><dt>{uiText("思考强度")}</dt><dd>{thinkingLevelText(model.thinkingLevel)}</dd></div>
      ) : null}
      {model.contextWindow !== undefined ? (
        <div class="tps-tooltip-row"><dt>{uiText("上下文窗口")}</dt><dd class="mono">{model.contextWindow.toLocaleString(language)}</dd></div>
      ) : null}
      {model.maxTokens !== undefined ? (
        <div class="tps-tooltip-row"><dt>{uiText("模型输出上限")}</dt><dd class="mono">{model.maxTokens.toLocaleString(language)}</dd></div>
      ) : null}
    </dl>
  );
}

const MAGPIE_CONN_ERR_RE =
  /econnrefused|fetch failed|failed to fetch|connection error|connection refused|unable to connect|socket hang up/i;

function isMagpieConnectionError(
  modelsUsed: ReadonlyArray<TurnModelInfo> | undefined,
  errorMessage?: string
): boolean {
  if (!errorMessage || !MAGPIE_CONN_ERR_RE.test(errorMessage)) return false;
  if (modelsUsed?.some((m) => m.provider === "magpie")) return true;
  return /127\.0\.0\.1:3425|localhost:3425|magpie/i.test(errorMessage);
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
  canCheckpointRevert = false,
  onCheckpointRevertTurn,
  onForkTurn,
  onEditAndResendTurn,
  onPreviewImages
}: TurnItemProps) {
  const language = useLanguage();
  const [copied, setCopied] = useState(false);
  const [launchingMagpie, setLaunchingMagpie] = useState(false);
  const [exportCopied, setExportCopied] = useState(false);
  const [savingExport, setSavingExport] = useState(false);
  const [savedExportPath, setSavedExportPath] = useState<string | undefined>(turn.exportMeta?.savedRelPath);
  const [userCopied, setUserCopied] = useState(false);
  const [editingPrompt, setEditingPrompt] = useState(false);
  const [editDraftText, setEditDraftText] = useState("");
  const [forkBusy, setForkBusy] = useState(false);
  const [tpsTipOpen, setTpsTipOpen] = useState(false);
  const [tpsHover, setTpsHover] = useState(false);
  const [tpsPlacement, setTpsPlacement] = useState<{ down: boolean; maxHeight?: number; left?: number }>({ down: false });
  const copyTimerRef = useRef<number | null>(null);
  const exportCopyTimerRef = useRef<number | null>(null);
  const userCopyTimerRef = useRef<number | null>(null);
  const tpsHoverCloseRef = useRef<number | null>(null);
  const tpsWrapRef = useRef<HTMLDivElement>(null);
  const tpsPanelRef = useRef<HTMLDivElement>(null);
  const tpsId = useId();
  const tpsVisible = tpsTipOpen || tpsHover;

  const cancelTpsHoverClose = () => {
    if (tpsHoverCloseRef.current === null) return;
    window.clearTimeout(tpsHoverCloseRef.current);
    tpsHoverCloseRef.current = null;
  };

  const closeTpsPopup = () => {
    cancelTpsHoverClose();
    setTpsTipOpen(false);
    setTpsHover(false);
  };

  const positionTpsPanel = () => {
    const rect = tpsWrapRef.current?.getBoundingClientRect();
    const panel = tpsPanelRef.current;
    if (!rect || !panel) return;
    const above = rect.top - 16;
    const below = window.innerHeight - rect.bottom - 16;
    const down = above < panel.scrollHeight && below > above;
    setTpsPlacement({
      down,
      maxHeight: Math.max(60, down ? below : above),
      left: Math.min(0, window.innerWidth - rect.left - panel.offsetWidth - 12)
    });
  };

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
      cancelTpsHoverClose();
    };
  }, []);

  useEffect(() => {
    if (!tpsVisible) return;
    const onPointerDown = (e: PointerEvent) => {
      if (tpsWrapRef.current && !tpsWrapRef.current.contains(e.target as Node)) {
        closeTpsPopup();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeTpsPopup();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", positionTpsPanel);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", positionTpsPanel);
    };
  }, [tpsVisible]);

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
  const showCheckpointRevert = canCheckpointRevert && Boolean(turn.userEntryId) && Boolean(onCheckpointRevertTurn);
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

  const previousImages = useRef<ReturnType<typeof extractMarkdownWorkspaceImages>>([]);
  const workspaceImageRefs = useMemo(() => {
    const excluded = turn.generatedImages?.length ? new Set(turn.generatedImages) : undefined;
    const refs = extractMarkdownWorkspaceImages(turn.assistantText, excluded);
    // Preserve the render context when streaming only changes the surrounding text.
    const prev = previousImages.current;
    if (prev.length === refs.length && refs.every((ref, i) => ref.path === prev[i].path && ref.alt === prev[i].alt)) return prev;
    previousImages.current = refs;
    return refs;
  }, [turn.assistantText, turn.generatedImages]);

  const workspaceLightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      workspaceImageRefs.map(({ path, alt }) => {
        const cleanAlt = cleanImageCaption(alt, path);
        const filename = path.split("/").at(-1) || path;
        return {
          src: workspaceImageUrl(sessionKey, path),
          alt: cleanAlt || filename,
          title: cleanAlt || filename,
          filename,
          workspacePath: path,
          onOpenInWorkbench: openWorkspaceImageInWorkbench ? () => openWorkspaceImageInWorkbench(path) : undefined
        };
      }),
    [workspaceImageRefs, sessionKey, openWorkspaceImageInWorkbench]
  );

  const workspaceImageIndexByPath = useMemo(() => {
    const map = new Map<string, number>();
    workspaceImageRefs.forEach((entry, idx) => map.set(entry.path, idx));
    return map;
  }, [workspaceImageRefs]);

  const markdownWorkspaceImages = useMemo<WorkspaceImageRenderContext | undefined>(() => {
    if (!sessionKey) return undefined;
    return {
      renderImage: (path, alt, key, block) => {
        const lightboxIdx = workspaceImageIndexByPath.get(path);
        const fallbackItem: LightboxImageItem = {
          src: workspaceImageUrl(sessionKey, path),
          alt: cleanImageCaption(alt, path) || path.split("/").at(-1) || path,
          title: cleanImageCaption(alt, path) || path.split("/").at(-1) || path,
          filename: path.split("/").at(-1),
          workspacePath: path,
          onOpenInWorkbench: openWorkspaceImageInWorkbench ? () => openWorkspaceImageInWorkbench(path) : undefined
        };
        return (
          <WorkspaceChatImage
            key={key}
            sessionKey={sessionKey}
            path={path}
            caption={alt}
            inline={!block}
            settled={settled}
            onPreview={
              onPreviewImages
                ? () =>
                    lightboxIdx !== undefined && workspaceLightboxItems.length > 0
                      ? onPreviewImages(workspaceLightboxItems, lightboxIdx)
                      : onPreviewImages([fallbackItem], 0)
                : undefined
            }
            onOpenWorkbench={openWorkspaceImageInWorkbench ? () => openWorkspaceImageInWorkbench(path) : undefined}
          />
        );
      }
    };
  }, [sessionKey, settled, workspaceImageIndexByPath, workspaceLightboxItems, onPreviewImages, openWorkspaceImageInWorkbench]);
  const metrics = turn.metrics;
  const decodeTps = metrics?.decodeTps?.toFixed(1);
  const modelsUsed = turn.modelsUsed;
  const duration = processDuration(turn);
  const sentTimeText = useMemo(() => formatMessageTimestamp(turn.userMessage.timestamp), [turn.userMessage.timestamp]);
  const completedTimeText = useMemo(
    () => (settled ? formatMessageTimestamp(turn.completedAt) : ""),
    [settled, turn.completedAt]
  );
  const hasDetails = settled && Boolean(decodeTps || modelsUsed?.length || sentTimeText || completedTimeText);
  const shouldDefer = deferOffscreen && !tpsVisible;

  return (
    <article
      data-turn-id={turn.id}
      tabIndex={-1}
      class={`turn-card${shouldDefer ? " turn-deferred" : ""}${highlighted ? " is-jump-highlight" : ""}${tpsVisible && hasDetails ? " has-open-tps" : ""}`}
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
          {(canShowUserCopy || sentTimeText || showCheckpointRevert || (turn.userEntryId && (onEditAndResendTurn || onForkTurn))) ? (
            <div class="turn-user-meta">
              {turn.userEntryId && onEditAndResendTurn ? (
                <button
                  type="button"
                  class="turn-time-trigger"
                  disabled={sessionBusy || forkBusy}
                  onClick={() => {
                    setEditDraftText(turn.userMessage.text);
                    setEditingPrompt((prev) => !prev);
                  }}
                  aria-label={uiText("修改并重新提问")}
                  data-tooltip={uiText("修改并重新提问")}
                >
                  <PencilIcon size={12} />
                </button>
              ) : null}
              {showCheckpointRevert ? (
                <button
                  type="button"
                  class="turn-time-trigger"
                  disabled={sessionBusy || forkBusy}
                  onClick={() => onCheckpointRevertTurn?.(turn.id)}
                  aria-label={uiText("原子联合 Checkpoint 回退")}
                  data-tooltip={uiText("预检对话和文件的联合回退；任一阻碍都会阻止执行。")}
                >
                  <UndoIcon size={12} />
                </button>
              ) : null}
              {turn.userEntryId && onForkTurn ? (
                <button
                  type="button"
                  class="turn-time-trigger"
                  disabled={sessionBusy || forkBusy}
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
          {editingPrompt && turn.userEntryId && onEditAndResendTurn ? (
            <form
              class="turn-inline-edit-box"
              onSubmit={(e) => {
                e.preventDefault();
                if (!editDraftText.trim() || forkBusy || sessionBusy) return;
                setForkBusy(true);
                void onEditAndResendTurn(turn.userEntryId!, editDraftText)
                  .then(() => setEditingPrompt(false))
                  .catch(() => {})
                  .finally(() => setForkBusy(false));
              }}
            >
              <textarea
                class="turn-inline-edit-textarea"
                rows={3}
                value={editDraftText}
                onInput={(e) => setEditDraftText((e.target as HTMLTextAreaElement).value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    if (editDraftText.trim() && !forkBusy && !sessionBusy) {
                      setForkBusy(true);
                      void onEditAndResendTurn(turn.userEntryId!, editDraftText)
                        .then(() => setEditingPrompt(false))
                        .catch(() => {})
                        .finally(() => setForkBusy(false));
                    }
                  } else if (e.key === "Escape") {
                    setEditingPrompt(false);
                  }
                }}
              />
              <div class="turn-inline-edit-foot">
                <span class="turn-inline-edit-note">
                  {turn.userMessage.images?.length
                    ? uiText("将保留原消息附带的 {0} 张图片并在新分叉中发送", turn.userMessage.images.length)
                    : uiText("将在独立分叉会话中发送（原会话保持不变）")}
                </span>
                <div class="turn-inline-edit-actions">
                  <button type="button" class="btn-ghost-sm" disabled={forkBusy} onClick={() => setEditingPrompt(false)}>
                    {uiText("取消")}
                  </button>
                  <button type="submit" class="btn-primary btn-xs" disabled={forkBusy || sessionBusy || !editDraftText.trim()}>
                    {forkBusy ? uiText("分叉中…") : uiText("分叉并发送")}
                  </button>
                </div>
              </div>
            </form>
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

      {turn.subagentRuns?.length ? (
        <div class="turn-assistant-wrap">
          <SubagentRuns
            runs={turn.subagentRuns}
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

            {hasDetails ? (
              <div
                ref={tpsWrapRef}
                class={`turn-tps-wrap ${tpsVisible ? "is-open" : ""}`}
                onMouseEnter={() => {
                  cancelTpsHoverClose();
                  if (!tpsHover) positionTpsPanel();
                  setTpsHover(true);
                }}
                onMouseLeave={() => {
                  if (!tpsHover) return;
                  // The absolutely positioned panel is separated from its trigger by an 8px gap.
                  cancelTpsHoverClose();
                  tpsHoverCloseRef.current = window.setTimeout(() => {
                    tpsHoverCloseRef.current = null;
                    setTpsHover(false);
                  }, 180);
                }}
              >
                {decodeTps ? (
                  <span class="turn-tps-pill" aria-label={uiText("输出速度 {0} tokens 每秒", decodeTps)}>
                    <BoltIcon size={12} />
                    <span class="mono">{decodeTps}</span>
                    <span>tok/s</span>
                  </span>
                ) : null}
                <button
                  type="button"
                  class="turn-tps-info-btn"
                  aria-label={decodeTps ? uiText("查看输出速度和模型参数") : uiText("查看回答详情")}
                  aria-expanded={tpsVisible}
                  aria-controls={tpsId}
                  onClick={() => {
                    if (tpsTipOpen) {
                      closeTpsPopup();
                    } else {
                      positionTpsPanel();
                      setTpsTipOpen(true);
                    }
                  }}
                >
                  <InfoIcon size={13} />
                </button>

                <div id={tpsId} ref={tpsPanelRef} class={`tps-tooltip ${tpsPlacement.down ? "dir-down" : ""}`}
                  style={{ left: tpsPlacement.left, maxHeight: tpsPlacement.maxHeight }} role="region" aria-labelledby={`${tpsId}-title`}>
                  <div class="tps-tooltip-head">
                    <span id={`${tpsId}-title`}>{decodeTps ? uiText("输出速度（Decode TPS）") : uiText("回答详情")}</span>
                    {decodeTps ? <span class="tps-tooltip-value mono">{decodeTps} tok/s</span> : null}
                  </div>
                  {decodeTps ? <p class="tps-tooltip-desc">{uiText("公式：输出总 Tokens ÷ 纯生成耗时。Token 数取自模型返回的权威 ")}<code>usage.output</code>{uiText("（含思考、正文与工具调用参数）。通常从首个输出分片计时；分片缺失或解码太短时，改用含首字等待的本次模型调用耗时。不计本地工具执行时间。")}</p> : null}
                  {(metrics || sentTimeText || completedTimeText) ? <div class="tps-tooltip-grid">
                    {metrics ? (
                      <>
                        <div class="tps-tooltip-row">
                          <span>{uiText("输出 Tokens")}</span>
                          <span class="mono">
                            {metrics.outputTokens.toLocaleString(language)}
                            {metrics.reasoningTokens ? uiText("（含思考 {0}）", metrics.reasoningTokens.toLocaleString(language)) : ""}
                          </span>
                        </div>
                        {metrics.decodeDurationMs ? (
                          <div class="tps-tooltip-row">
                            <span>{uiText("纯生成耗时")}</span>
                            <span class="mono">{formatDurationMs(metrics.decodeDurationMs)}</span>
                          </div>
                        ) : null}
                        {metrics.ttftMs !== undefined ? (
                          <div class="tps-tooltip-row">
                            <span>{uiText("首字延迟 (TTFT)")}</span>
                            <span class="mono">{formatDurationMs(metrics.ttftMs)}</span>
                          </div>
                        ) : null}
                        {metrics.e2eTps !== undefined ? (
                          <div class="tps-tooltip-row">
                            <span>{uiText("含首字均速 (E2E)")}</span>
                            <span class="mono">{metrics.e2eTps.toFixed(1)} tok/s</span>
                          </div>
                        ) : null}
                        {metrics.llmCallCount > 1 ? (
                          <div class="tps-tooltip-row">
                            <span>{uiText("模型调用步数")}</span>
                            <span class="mono">{metrics.llmCallCount}{uiText(" 次")}</span>
                          </div>
                        ) : null}
                      </>
                    ) : null}
                    {sentTimeText ? (
                      <div class="tps-tooltip-row">
                        <span>{uiText("发送时间")}</span>
                        <span class="mono">{sentTimeText}</span>
                      </div>
                    ) : null}
                    {completedTimeText ? (
                      <div class="tps-tooltip-row">
                        <span>{uiText("完成时间")}</span>
                        <span class="mono">{completedTimeText}</span>
                      </div>
                    ) : null}
                  </div> : null}
                  {modelsUsed?.length ? (
                    <div class="tps-model-details">
                      <div class="tps-tooltip-head">{uiText("本轮模型参数")}</div>
                      {modelsUsed.map((model, index) => <ReplyModelDetails key={index} model={model} language={language} />)}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {turn.errorMessage || turn.status === "error" ? (
        <div class="turn-error-box">
          <div>
            {turn.status === "interrupted" ? uiText("任务已中断：") : uiText("执行出错：")}
            {serverText(turn.errorMessage) || uiText("模型请求失败")}
          </div>
          {isMagpieConnectionError(modelsUsed, turn.errorMessage) ? (
            <div class="turn-error-recovery">
              <span>{uiText("本机 Magpie 网关似乎未启动，打开 Magpie 后即可重新发送。")}</span>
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
