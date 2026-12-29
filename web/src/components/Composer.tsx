import { serverText, uiText } from "../lib/i18n";
import { render, type ComponentChildren, type RefObject } from "preact";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { AGENT_COMMAND, EXPORT_COMMAND, GOAL_COMMAND, GRILL_ME_COMMAND, IMAGE_COMMAND, PLAN_COMMAND, REVIEW_COMMAND, TEAM_COMMAND } from "@shared/prompt-invocations";
import { supportsAcpSessionApproval, supportsPiToolGuard } from "@shared/provider-capabilities";
import {
  isSensitiveAttachmentPath,
  MAX_TEXT_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_FILES,
  MAX_TOTAL_TEXT_ATTACHMENT_CHARS
} from "@shared/secret-file-guard";
import type {
  ExtensionDialogRequest,
  ExtensionDialogResponsePayload,
  ExtensionWidget,
  ImageContent,
  ProviderQuotasPayload,
  RecalledFollowUp,
  RegisteredProject,
  SafeCommandInfo,
  SafeModelInfo,
  SafeSessionStats,
  SessionOsSandboxState,
  SessionPermissionMode,
  SessionPermissionState,
  SessionQueueState,
  TextAttachmentPreviewResponse,
  ThinkingLevel,
  TurnMetrics
} from "@shared/types";
import {
  applySlashCommand, describePrompt, detectTuiOnlyCommand, editorPromptText, findSlashTrigger, insertPromptTag,
  promptCommand, promptMessage, recognizePromptTags, replacePrompt, slicePrompt,
  type ComposerPrompt, type ComposerTag, type PromptRange
} from "../lib/commands";
import { type ComposerDrafts, joinDraftPrompts, useComposerDrafts } from "../lib/composer-drafts";
import {
  appendStoredPromptHistory,
  buildMergedPromptHistory,
  INITIAL_PROMPT_HISTORY_STATE,
  loadStoredPromptHistory,
  promptTextToComposerPrompt,
  stepPromptHistoryDown,
  stepPromptHistoryUp,
  type PromptHistoryState
} from "../lib/prompt-history";
import { isMacPlatform } from "../lib/shortcuts";
import { fillPromptEditor, readPromptEditor, readPromptSelection, recoverPromptCaret, selectPromptEditor } from "../lib/composer-editor-dom";
import { previewTextAttachment, searchProjectFileIndex } from "../lib/api";
import { toolPath } from "@shared/workspace-path";
import { ContextMeter } from "./ContextMeter";
import { FloatingPopover } from "./FloatingPopover";
import { PrismComposerHud } from "./prism/PrismComposerHud";
import { ActionMenu } from "./ActionMenu";
import { Select } from "./Select";
import { ModelControlPicker } from "./Dropdown";
import { ExtensionDialogBanner } from "./ExtensionDialogBanner";
import { PromptTag } from "./PromptTag";
import { TextAttachmentModal } from "./TextAttachmentModal";
import { CheckIcon, CloseIcon, ExpandIcon, FileCodeIcon, ImageIcon, PlusIcon, QueueIcon, SendIcon, ShieldIcon, SlashIcon, SparklesIcon, StopIcon, TrashIcon, WandIcon } from "./Icons";
import type { LightboxImageItem } from "../lib/image-lightbox";
import "../styles/composer.css";
import { prefersReducedMotion } from "../lib/appearance";
import { convertChinesePunctuation } from "../lib/smart-punctuation";

const COMMAND_PRIORITY: Record<string, number> = {
  plan: 1,
  review: 2,
  btw: 3,
  recap: 4,
  handoff: 5,
  init: 6,
  goal: 7,
  "grill-me": 8,
  agent: 9,
  team: 10,
  "generate-image": 11,
  fork: 12,
  tree: 13,
  export: 14,
  permission: 15
};

type SlashMenuCategory = "all" | "command" | "skill" | "prompt";
type CommandGroupKind = Exclude<SlashMenuCategory, "all">;

function classifyCommand(cmd: { name: string; source: string }): CommandGroupKind {
  if (cmd.source === "skill" || cmd.name.startsWith("skill:")) return "skill";
  if (cmd.source === "prompt") return "prompt";
  return "command";
}

function commandGroupOrder(kind: CommandGroupKind): number {
  return kind === "command" ? 0 : kind === "skill" ? 1 : 2;
}

function commandGroupLabel(kind: CommandGroupKind): string {
  if (kind === "command") return uiText("内置命令");
  if (kind === "skill") return uiText("Skills 技能");
  return uiText("提示词模板");
}

function commandSortRank(cmd: { name: string; source: string }): number {
  const kind = classifyCommand(cmd);
  if (kind === "command") return COMMAND_PRIORITY[cmd.name] ?? 100;
  return 200;
}

interface ComposerProps {
  project?: RegisteredProject;
  sessionScopeId?: string;
  scopeOptions?: { value: string; label: string }[];
  onChangeDraftScope?: (scopeId: string, moveInput: (target: {
    sessionKey: string; projectId: string; sessionFile?: string;
  }) => void) => Promise<void>;
  cwd?: string;
  sessionFile?: string;
  sessionKey: string;
  isStreaming: boolean;
  isGeneratingImage?: boolean;
  isCompacting: boolean;
  supportsImages: boolean;
  spellcheck?: boolean;
  smartPunctuation?: boolean;
  model?: SafeModelInfo;
  availableModels: SafeModelInfo[];
  execution?: import("@shared/execution").ExecutionView;
  codexFast?: boolean | null;
  enabledModels?: string[];
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[];
  permissionState?: SessionPermissionState;
  osSandbox?: SessionOsSandboxState;
  acpSessionAutoApprove?: readonly string[];
  acpApprovalBusy?: boolean;
  acpApprovalConnected?: boolean;
  permissionUpdating?: boolean;
  updatingContextWindow?: boolean;
  stats?: SafeSessionStats;
  latestTurnMetrics?: TurnMetrics;
  commands: SafeCommandInfo[];
  queue: SessionQueueState;
  widgets: ExtensionWidget[];
  pendingDialogs: ExtensionDialogRequest[];
  externalDraftInjection?: {
    sessionKey: string; text: string; images?: ImageContent[]; seq: number; append?: boolean; onApplied?: () => void;
  } | null;
  disabled: boolean;
  onSend: (params: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp" | "interrupt";
  }) => Promise<void>;
  onAbort: () => Promise<{ messages: string[]; images?: ImageContent[] }>;
  onPromoteFollowUp: (id: string) => Promise<void>;
  onRecallFollowUp?: (id: string) => Promise<RecalledFollowUp | undefined>;
  onReorderFollowUps?: (orderedIds: string[]) => Promise<void>;
  onDeleteFollowUp?: (id: string) => Promise<void>;
  onReviewChanges?: (path:string) => void;
  onRespondDialog: (dialogId: string, response: ExtensionDialogResponsePayload) => Promise<void>;
  onChangeModel: (provider: string, modelId: string) => void;
  onChangeThinking: (level: ThinkingLevel) => void;
  onChangePermissionMode?: (mode: SessionPermissionMode) => Promise<void> | void;
  onOpenPermissionSettings?: () => void;
  onChangeOsSandbox?: (override: "on" | "off" | "default") => void;
  onOpenSandboxSettings?: () => void;
  onSetDefaultPermissionMode?: (mode: SessionPermissionMode) => Promise<void> | void;
  onChangeAcpApproval?: (provider: string, autoApprove: boolean) => Promise<void> | void;
  onChangeContextWindow: (provider: string, modelId: string, contextWindow: number | null) => void;
  onCompact: () => Promise<void>;
  onHandoff?: () => void;
  onOpenModelSettings: () => void;
  onOpenOnboarding?: () => void;
  onPreviewImages?: (items: LightboxImageItem[], startIndex: number) => void;
  planBanner?: ComponentChildren;
  goalBanner?: ComponentChildren;
  todoBanner?: ComponentChildren;
  sessionUserPrompts?: readonly string[];
  emptyCentered?: boolean;
  showPrismHud?: boolean;
  useNebulaSlider?: boolean;
  quotas?: ProviderQuotasPayload | null;
  onOpenUsageAnalytics?: () => void;
}

export function Composer(props: ComposerProps) {
  const drafts = useComposerDrafts(true);
  if (props.sessionScopeId) drafts.bindFile(props.sessionKey, props.sessionScopeId, props.sessionFile);
  const [switchingScope, setSwitchingScope] = useState(false);
  const [focusNonce, setFocusNonce] = useState(0);
  const switching = useRef(false);
  const pendingFocus = useRef<{ key: string; minNonce: number } | undefined>();
  const lastAppliedInjectionSeq = useRef(-1);
  const editorRef = useRef<HTMLDivElement>(null);
  const scopePickerId = useId();
  const { reading, readingText, sending } = drafts.get(props.sessionKey);
  const scopePicker = props.scopeOptions && props.sessionScopeId && props.onChangeDraftScope ? (
    <div class="composer-scope-picker">
      <Select id={scopePickerId} label={uiText("为新会话选择项目")} value={props.sessionScopeId}
        options={props.scopeOptions} disabled={switchingScope || props.disabled || reading || readingText || sending}
        onChange={async (scopeId) => {
          if (switching.current || scopeId === props.sessionScopeId) return;
          switching.current = true;
          setSwitchingScope(true);
          try {
            await props.onChangeDraftScope?.(scopeId, target => {
              drafts.bindFile(target.sessionKey, target.projectId, target.sessionFile);
              if (!drafts.moveInput(props.sessionKey, target.sessionKey)) {
                throw new Error(uiText("目标项目已有未发送的草稿。请先打开目标项目处理草稿，再切换当前会话。"));
              }
              pendingFocus.current = { key: target.sessionKey, minNonce: focusNonce };
            });
          } finally {
            switching.current = false;
            setSwitchingScope(false);
          }
        }} />
    </div>
  ) : null;
  const injection = props.externalDraftInjection;
  const skills = useMemo(() => new Set(props.commands.filter(command => command.source === "skill" && command.name.startsWith("skill:"))
    .map(command => command.name.slice("skill:".length))), [props.commands]);

  // Apply external draft injections first, then commit a follow-up layout pass so
  // SessionComposer syncs the contentEditable DOM before focusing at the end (even
  // when props.sessionKey changes on the same render as the injection).
  useLayoutEffect(() => {
    if (!injection || injection.seq === lastAppliedInjectionSeq.current) return;
    lastAppliedInjectionSeq.current = injection.seq;
    const draft = drafts.get(injection.sessionKey);
    const incoming = recognizePromptTags(injection.text ? [injection.text] : [], injection.text.length, skills).prompt;
    const prompt = injection.append ? joinDraftPrompts(draft.prompt, incoming) : incoming;
    if (injection.sessionKey === props.sessionKey) {
      const nextNonce = focusNonce + 1;
      pendingFocus.current = { key: injection.sessionKey, minNonce: nextNonce };
      setFocusNonce(nextNonce);
    }
    drafts.update(injection.sessionKey, {
      prompt,
      ...(injection.images ? { images: injection.append ? [...draft.images, ...injection.images] : injection.images } : {})
    });
    injection.onApplied?.();
  }, [injection]);

  // SessionComposer has filled the editor by this commit. A later animation
  // frame could collapse a selection the user made on the new text.
  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (switchingScope || !target) return;
    if (focusNonce < target.minNonce) return;
    pendingFocus.current = undefined;
    if (props.sessionKey !== target.key) return;
    const editor = editorRef.current;
    if (editor?.isContentEditable) {
      const end = editorPromptText(drafts.get(props.sessionKey).prompt).length;
      selectPromptEditor(editor, { start: end, end });
    }
  }, [props.sessionKey, switchingScope, focusNonce]);

  return (
    <SessionComposer
      key={props.sessionKey}
      {...props}
      drafts={drafts}
      skills={skills}
      editorRef={editorRef}
      disabled={props.disabled || switchingScope}
      scopePicker={scopePicker}
    />
  );
}

interface PromptEdit {
  prompt: ComposerPrompt;
  selection: PromptRange;
}

const INTERNAL_CONTROL_PROMPT_RE = /^\/(?:goal\s+(?:stop|cancel|status|_preserve)|plan\s+(?:stop|cancel|status|approve(?:\s+.*)?)|cancel-image)\s*$/i;

function isCaretAtVisualBoundary(
  editor: HTMLElement | null,
  prompt: ComposerPrompt,
  range: PromptRange,
  direction: "up" | "down"
): boolean {
  if (range.start !== range.end) return false;
  const text = editorPromptText(prompt);
  if (text.length === 0) return direction === "up";
  if (direction === "up" && range.start === 0) return true;
  if (direction === "down" && range.end === text.length) return true;

  if (editor && typeof window !== "undefined") {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && sel.isCollapsed) {
      const domRange = sel.getRangeAt(0);
      const caretRect = domRange.getClientRects()[0] ?? domRange.getBoundingClientRect();
      const editorRect = editor.getBoundingClientRect();
      if (caretRect && editorRect && editorRect.height > 0 && caretRect.height > 0) {
        const lineHeight = parseFloat(window.getComputedStyle(editor).lineHeight) || caretRect.height || 20;
        const paddingTop = parseFloat(window.getComputedStyle(editor).paddingTop) || 0;
        const paddingBottom = parseFloat(window.getComputedStyle(editor).paddingBottom) || 0;
        if (direction === "up") {
          return caretRect.top <= editorRect.top + paddingTop + lineHeight * 0.65;
        }
        return caretRect.bottom >= editorRect.bottom - paddingBottom - lineHeight * 0.65;
      }
    }
  }

  return direction === "up"
    ? !text.slice(0, range.start).includes("\n")
    : !text.slice(range.end).includes("\n");
}

function SessionComposer({
  project, cwd,
  sessionKey,
  drafts,
  skills,
  editorRef,
  isStreaming,
  isGeneratingImage = false,
  isCompacting,
  supportsImages,
  spellcheck,
  smartPunctuation,
  model,
  availableModels,
  execution,
  codexFast,
  enabledModels,
  thinkingLevel,
  availableThinkingLevels,
  permissionState,
  osSandbox,
  acpSessionAutoApprove,
  acpApprovalBusy = false,
  acpApprovalConnected = false,
  permissionUpdating = false,
  updatingContextWindow = false,
  stats,
  latestTurnMetrics,
  commands,
  queue,
  widgets,
  pendingDialogs,
  disabled,
  onSend,
  onAbort,
  onPromoteFollowUp,
  onRecallFollowUp,
  onReorderFollowUps,
  onDeleteFollowUp,
  onRespondDialog,
  onReviewChanges,
  onChangeModel,
  onChangeThinking,
  onChangePermissionMode,
  onSetDefaultPermissionMode,
  onOpenPermissionSettings,
  onChangeOsSandbox,
  onOpenSandboxSettings,
  onChangeAcpApproval,
  onChangeContextWindow,
  onCompact,
  onHandoff,
  onOpenModelSettings,
  onOpenOnboarding,
  onPreviewImages,
  planBanner,
  goalBanner,
  todoBanner,
  scopePicker,
  sessionUserPrompts = [],
  emptyCentered = false,
  showPrismHud = false,
  useNebulaSlider = false,
  quotas,
  onOpenUsageAnalytics
}: ComposerProps & {
  drafts: ComposerDrafts;
  skills: ReadonlySet<string>;
  editorRef: RefObject<HTMLDivElement>;
  scopePicker?: ComponentChildren;
}) {
  const { prompt, images, textAttachments, sending, reading, readingText, attachmentNotice } = drafts.get(sessionKey);
  const draft = describePrompt(prompt);
  const editorText = editorPromptText(prompt);
  const imagePreviews = useMemo(() => images.map((img) => `data:${img.mimeType};base64,${img.data}`), [images]);
  const draftLightboxItems = useMemo<LightboxImageItem[]>(
    () =>
      images.map((img, i) => ({
        src: imagePreviews[i] ?? `data:${img.mimeType};base64,${img.data}`,
        alt: uiText("待发送图片 {0}", i + 1),
        title: uiText("待发送图片 {0}", i + 1),
        mimeType: img.mimeType
      })),
    [images, imagePreviews]
  );
  const selection = useRef<PromptRange>({ start: editorText.length, end: editorText.length });
  const restoreSelection = useRef<PromptRange>();
  const renderedPrompt = useRef<ComposerPrompt>();
  const removeTag = useRef<(kind: ComposerTag["kind"]) => void>();
  const history = useRef({ undo: [] as PromptEdit[], redo: [] as PromptEdit[], group: undefined as { kind: string; caret: number; time: number } | undefined });
  const historyStateRef = useRef<PromptHistoryState>(INITIAL_PROMPT_HISTORY_STATE);
  const [storedHistory, setStoredHistory] = useState<string[]>(() => {
    try {
      return typeof window !== "undefined" ? loadStoredPromptHistory(window.localStorage) : [];
    } catch {
      return [];
    }
  });
  const mergedPromptHistory = useMemo(
    () => buildMergedPromptHistory(sessionUserPrompts, storedHistory),
    [sessionUserPrompts, storedHistory]
  );
  const [cursorPos, setCursorPos] = useState<number | null>(editorText.length);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [aborting, setAborting] = useState(false);
  const [promotingFollowUp, setPromotingFollowUp] = useState<string>();
  const [selectedCmdIdx, setSelectedCmdIdx] = useState(0);
  const composition = useRef<PromptEdit>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const commandsId = useId();
  const keyboardHintId = useId();
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (spellcheck === undefined) editor?.removeAttribute("spellcheck");
    else editor?.setAttribute("spellcheck", String(spellcheck));
  }, [spellcheck]);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (renderedPrompt.current !== prompt) {
      fillPromptEditor(editor, prompt, (tag) => {
        const inline = editor.ownerDocument.createElement("span");
        inline.className = "composer-inline-tag";
        inline.contentEditable = "false";
        inline.dataset.promptTag = tag.kind;
        if (tag.kind === "skill") inline.dataset.skill = tag.name;
        render(<PromptTag {...tag} onRemove={() => removeTag.current?.(tag.kind)} disabled={disabled} />, inline);
        return inline;
      });
      renderedPrompt.current = prompt;
    }
    for (const button of editor.querySelectorAll<HTMLButtonElement>("button.prompt-tag-remove")) button.disabled = disabled;
    if (restoreSelection.current) {
      if (!disabled) selectPromptEditor(editor, restoreSelection.current);
      restoreSelection.current = undefined;
    }
  }, [prompt, disabled]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const updateSelection = () => {
      const current = readPromptSelection(editor);
      if (!current) return;
      selection.current = current;
      setCursorPos(!composition.current && current.start === current.end ? current.start : null);
    };
    editor.ownerDocument.addEventListener("selectionchange", updateSelection);
    return () => editor.ownerDocument.removeEventListener("selectionchange", updateSelection);
  }, []);

  const slashMatch = useMemo(() => cursorPos === null ? null : findSlashTrigger(editorText, cursorPos), [editorText, cursorPos]);
  const fileMatch = useMemo(() => {
    if (cursorPos === null) return null;
    const match = /(?:^|\s)@([^\s@]*)$/.exec(editorText.slice(0, cursorPos));
    if (!match) return null;
    const token = match[1] ?? "";
    const range = /(:\d+(?:-\d+)?)$/.exec(token)?.[0] ?? "";
    const query = range ? token.slice(0, -range.length) : token;
    return { start: cursorPos - token.length - 1, end: cursorPos, query, range };
  }, [editorText, cursorPos]);
  const skillMatch = useMemo(() => {
    if (cursorPos === null || fileMatch || slashMatch) return null;
    const match = /(?:^|\s)\$([^\s$]*)$/.exec(editorText.slice(0, cursorPos));
    if (!match) return null;
    const query = match[1] ?? "";
    return { start: cursorPos - query.length - 1, end: cursorPos, query };
  }, [editorText, cursorPos, fileMatch, slashMatch]);
  const triggerKey = fileMatch
    ? "file:" + fileMatch.start + ":" + fileMatch.query + fileMatch.range
    : skillMatch
      ? "skill:" + skillMatch.start + ":" + skillMatch.query
      : slashMatch
        ? "slash:" + slashMatch.start + ":" + slashMatch.query
        : null;
  const [slashCategory, setSlashCategory] = useState<SlashMenuCategory>("all");
  const [fileOptions, setFileOptions] = useState<{ key: string; items: { name: string; description: string; source: string }[] }>();
  useEffect(() => {
    if (!slashMatch) setSlashCategory("all");
  }, [slashMatch]);
  useEffect(() => {
    if (!fileMatch || !project || !triggerKey || dismissedTriggerKey === triggerKey) return;
    const controller = new AbortController();
    const delay = fileMatch.query ? 100 : 0;
    const timer = window.setTimeout(async () => {
      try {
        const res = await searchProjectFileIndex(project.projectId, fileMatch.query, {
          limit: 30,
          showHidden: false,
          signal: controller.signal
        });
        const folderById = new Map(project.folders.map((f) => [f.folderId, f]));
        const items = res.entries.map((entry) => {
          const folder = folderById.get(entry.folderId);
          const displayPath = folder && folder.path !== cwd ? toolPath(folder.path, entry.relPath) : entry.relPath;
          return {
            name: displayPath + fileMatch.range,
            description: folder?.name || "",
            source: entry.folderId
          };
        });
        if (!controller.signal.aborted) setFileOptions({ key: triggerKey, items });
      } catch { /* Keep editing when the workspace is temporarily unavailable. */ }
    }, delay);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [triggerKey, dismissedTriggerKey, project?.projectId, project?.folders, cwd]);

  useEffect(() => {
    if (!triggerKey) {
      setDismissedTriggerKey(null);
    }
  }, [triggerKey]);

  const toolGuardSupported = supportsPiToolGuard(model?.provider);
  const provider = model?.provider.trim().toLowerCase();
  const acpProvider = acpSessionAutoApprove && supportsAcpSessionApproval(provider) ? provider : undefined;
  const acpAutoApprove = acpProvider !== undefined && acpSessionAutoApprove?.includes(acpProvider);
  const acpApprovalLocked = Boolean(permissionState?.forced || permissionState?.effectiveReadOnly || permissionState?.locks.length ||
    (permissionState && permissionState.baseMode !== "standard"));
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuWrapRef = useRef<HTMLDivElement>(null);
  const permMenuKey = JSON.stringify([sessionKey, provider]);
  const [openPermMenuKey, setOpenPermMenuKey] = useState<string>();
  const permMenuOpen = openPermMenuKey === permMenuKey;
  const togglePermissionMenu = () => setOpenPermMenuKey(permMenuOpen ? undefined : permMenuKey);
  const permWrapRef = useRef<HTMLDivElement>(null);
  const permPopoverRef = useRef<HTMLDivElement>(null);
  const textFileInputRef = useRef<HTMLInputElement>(null);
  const [pendingTextPreview, setPendingTextPreview] = useState<TextAttachmentPreviewResponse | null>(null);
  const [dragOverBox, setDragOverBox] = useState(false);
  const [queueOpBusy, setQueueOpBusy] = useState(false);

  const usedTextChars = useMemo(
    () => textAttachments.reduce((acc, item) => acc + item.charCount, 0),
    [textAttachments]
  );

  const openTextFileForPreview = async (file: File) => {
    if (drafts.get(sessionKey).readingText) return;
    if (isSensitiveAttachmentPath(file.name)) {
      drafts.update(sessionKey, {
        attachmentNotice: uiText("出于安全保护，拒绝附加包含凭据、私钥或环境密钥的文件：{0}", file.name)
      });
      return;
    }
    if (textAttachments.length >= MAX_TEXT_ATTACHMENT_FILES) {
      drafts.update(sessionKey, {
        attachmentNotice: uiText("每轮最多附加 {0} 个外部文本文件。", MAX_TEXT_ATTACHMENT_FILES)
      });
      return;
    }
    if (file.size > MAX_TEXT_ATTACHMENT_BYTES) {
      drafts.update(sessionKey, {
        attachmentNotice: uiText("外部文本文件 {0} 超过 128 KiB 上限。", file.name)
      });
      return;
    }
    drafts.update(sessionKey, { readingText: true });
    try {
      const rawText = await file.text();
      const preview = await previewTextAttachment(file.name, rawText);
      drafts.update(sessionKey, { attachmentNotice: "" });
      setPendingTextPreview(preview);
    } catch (err) {
      drafts.update(sessionKey, {
        attachmentNotice: err instanceof Error ? serverText(err.message) : uiText("读取或校验文本附件失败。")
      });
    } finally {
      drafts.update(sessionKey, { readingText: false });
    }
  };

  useEffect(() => {
    setOpenPermMenuKey(undefined);
    setAddMenuOpen(false);
  }, [sessionKey, disabled, provider]);

  const closePermissionMenu = () => {
    setOpenPermMenuKey(undefined);
    permWrapRef.current?.querySelector<HTMLButtonElement>(".perm-capsule-btn")?.focus();
  };

  useEffect(() => {
    if (!permMenuOpen || !acpProvider) return;
    const raf = requestAnimationFrame(() => {
      const target = permPopoverRef.current?.querySelector<HTMLButtonElement>(".perm-mode-option.is-active:not(:disabled)") ??
        permPopoverRef.current?.querySelector<HTMLButtonElement>(".perm-mode-option:not(:disabled)");
      target?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [permMenuOpen, acpProvider]);

  const effectiveCommands = useMemo(() => {
    const base = [...commands];
    if (!base.some((c) => c.name === "fork")) {
      base.push({ name: "fork", description: uiText("从最近提问新建独立分叉会话"), source: "extension" });
    }
    if (!base.some((c) => c.name === "tree")) {
      base.push({ name: "tree", description: uiText("打开会话分支树并切换历史叶节点"), source: "extension" });
    }
    if (!base.some((c) => c.name === "handoff")) {
      base.push({ name: "handoff", description: uiText("提炼当前上下文并交接到新会话"), source: "extension" });
    }
    if (!base.some((c) => c.name === "btw")) {
      base.push({ name: "btw", description: uiText("零污染旁白快问（不写入主会话，运行中也可提问）"), source: "extension" });
    }
    if (!base.some((c) => c.name === "recap")) {
      base.push({ name: "recap", description: uiText("只读提炼当前会话进展与下一步建议"), source: "extension" });
    }
    if (!base.some((c) => c.name === "init")) {
      base.push({ name: "init", description: uiText("扫描当前项目并生成 AGENTS.md 协作指南"), source: "extension" });
    }
    if (!base.some((c) => c.name === "permission")) {
      base.push({ name: "permission", description: uiText("切换或查看工具权限模式（read-only / ask-risky / standard）"), source: "extension" });
    }
    return base;
  }, [commands]);
  const allMatchedSlashCommands = useMemo(() => {
    if (!slashMatch || (triggerKey && dismissedTriggerKey === triggerKey)) return [];
    const q = slashMatch.query.toLowerCase();
    return effectiveCommands
      .filter((c) => {
        if (!toolGuardSupported && (c.name === "plan" || c.name === "review")) return false;
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          (c.description ? c.description.toLowerCase().includes(q) : false)
        );
      })
      .sort((a, b) => {
        const ga = commandGroupOrder(classifyCommand(a));
        const gb = commandGroupOrder(classifyCommand(b));
        if (ga !== gb) return ga - gb;
        const ra = commandSortRank(a);
        const rb = commandSortRank(b);
        if (ra !== rb) return ra - rb;
        return a.name.localeCompare(b.name);
      });
  }, [effectiveCommands, slashMatch, triggerKey, dismissedTriggerKey, toolGuardSupported]);

  const slashTabCounts = useMemo(() => {
    const counts = { all: allMatchedSlashCommands.length, command: 0, skill: 0, prompt: 0 };
    for (const c of allMatchedSlashCommands) {
      counts[classifyCommand(c)]++;
    }
    return counts;
  }, [allMatchedSlashCommands]);

  const availableSlashTabs = useMemo(() => {
    const tabs: Array<{ id: SlashMenuCategory; label: string; count: number }> = [
      { id: "all", label: uiText("全部"), count: slashTabCounts.all }
    ];
    if (slashTabCounts.command > 0) tabs.push({ id: "command", label: uiText("命令"), count: slashTabCounts.command });
    if (slashTabCounts.skill > 0) tabs.push({ id: "skill", label: uiText("Skills"), count: slashTabCounts.skill });
    if (slashTabCounts.prompt > 0) tabs.push({ id: "prompt", label: uiText("模板"), count: slashTabCounts.prompt });
    return tabs;
  }, [slashTabCounts]);

  const activeSlashCategory: SlashMenuCategory =
    slashCategory !== "all" && slashTabCounts[slashCategory] === 0 ? "all" : slashCategory;

  const filteredCommands = useMemo(() => {
    if (fileMatch) return dismissedTriggerKey !== triggerKey && fileOptions?.key === triggerKey ? fileOptions.items : [];
    if (skillMatch) {
      if (triggerKey && dismissedTriggerKey === triggerKey) return [];
      const q = skillMatch.query.toLowerCase();
      return effectiveCommands
        .filter((c) => classifyCommand(c) === "skill")
        .filter((c) => {
          if (!q) return true;
          const shortName = c.name.startsWith("skill:") ? c.name.slice("skill:".length) : c.name;
          return (
            shortName.toLowerCase().includes(q) ||
            c.name.toLowerCase().includes(q) ||
            (c.description ? c.description.toLowerCase().includes(q) : false)
          );
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    }
    if (!slashMatch || (triggerKey && dismissedTriggerKey === triggerKey)) {
      return [];
    }
    if (activeSlashCategory === "all") return allMatchedSlashCommands;
    return allMatchedSlashCommands.filter((c) => classifyCommand(c) === activeSlashCategory);
  }, [
    fileMatch,
    skillMatch,
    slashMatch,
    triggerKey,
    dismissedTriggerKey,
    fileOptions,
    effectiveCommands,
    allMatchedSlashCommands,
    activeSlashCategory
  ]);

  useEffect(() => {
    if (selectedCmdIdx >= filteredCommands.length) {
      setSelectedCmdIdx(0);
    }
    const target = menuRef.current?.querySelector(`[data-option-idx="${selectedCmdIdx}"]`);
    target?.scrollIntoView({ block: "nearest" });
  }, [filteredCommands.length, selectedCmdIdx, activeSlashCategory]);

  const commandNames = useMemo(() => commands.map((c) => c.name), [commands]);
  const tuiOnlyCmd = detectTuiOnlyCommand(promptMessage(prompt), commandNames);
  const currentSelection = () => (editorRef.current && readPromptSelection(editorRef.current)) ?? selection.current;
  const snapshot = (range = currentSelection()): PromptEdit => ({ prompt: drafts.get(sessionKey).prompt, selection: range });

  const rememberEdit = (before: PromptEdit, caret: number, inputType?: string) => {
    const state = history.current;
    const time = Date.now();
    const groupable = inputType === "insertText" || inputType === "deleteContentBackward" || inputType === "deleteContentForward";
    const group = state.group;
    if (!groupable || group?.kind !== inputType || group.caret !== before.selection.start
      || before.selection.start !== before.selection.end || time - group.time > 750) {
      state.undo.push(before);
      if (state.undo.length > 60) state.undo.shift();
    }
    state.group = groupable ? { kind: inputType, caret, time } : undefined;
    state.redo.length = 0;
  };

  useEffect(() => {
    historyStateRef.current = INITIAL_PROMPT_HISTORY_STATE;
  }, [sessionKey]);

  const savePrompt = (next: ComposerPrompt, range: PromptRange, focus = false, opts?: { keepHistoryState?: boolean }) => {
    if (!opts?.keepHistoryState) {
      historyStateRef.current = INITIAL_PROMPT_HISTORY_STATE;
    }
    selection.current = range;
    setCursorPos(!composition.current && range.start === range.end ? range.start : null);
    setDismissedTriggerKey(null);
    setSelectedCmdIdx(0);
    if (focus && next !== renderedPrompt.current) restoreSelection.current = range;
    else if (focus && editorRef.current) selectPromptEditor(editorRef.current, range);
    drafts.update(sessionKey, { prompt: next });
  };

  const replaceDraftAndFocus = (next: ComposerPrompt, caret: number, opts?: { keepHistoryState?: boolean }) => {
    rememberEdit(snapshot(), caret);
    savePrompt(next, { start: caret, end: caret }, true, opts);
  };

  const restoreEdit = (undoing: boolean) => {
    const { undo, redo } = history.current;
    const previous = (undoing ? undo : redo).pop();
    if (!previous) return;
    (undoing ? redo : undo).push(snapshot());
    history.current.group = undefined;
    savePrompt(previous.prompt, previous.selection, true);
  };

  const selectSuggestion = (cmdName: string) => {
    if (fileMatch) {
      // Align with Pi 1.11+ (#12758): `@` triggers completion, inserted path has no leading `@`.
      const reference = (/\s/.test(cmdName) ? JSON.stringify(cmdName) : cmdName) + " ";
      replaceDraftAndFocus(replacePrompt(prompt, fileMatch, reference), fileMatch.start + reference.length);
      return;
    }
    if (skillMatch) {
      const skillName = cmdName.startsWith("skill:") ? cmdName.slice("skill:".length) : cmdName;
      if (skills.has(skillName)) {
        const next = insertPromptTag(prompt, skillMatch, { kind: "skill", name: skillName });
        replaceDraftAndFocus(next.prompt, next.caret);
      } else {
        const inserted = `/skill:${skillName} `;
        replaceDraftAndFocus(replacePrompt(prompt, skillMatch, inserted), skillMatch.start + inserted.length);
      }
      return;
    }
    if (!slashMatch) return;
    const image = `/${cmdName}` === IMAGE_COMMAND;
    const grillMe = `/${cmdName}` === GRILL_ME_COMMAND;
    const goal = `/${cmdName}` === GOAL_COMMAND;
    const plan = `/${cmdName}` === PLAN_COMMAND;
    const review = `/${cmdName}` === REVIEW_COMMAND;
    const exportCmd = `/${cmdName}` === EXPORT_COMMAND;
    const agentCmd = `/${cmdName}` === AGENT_COMMAND;
    const teamCmd = `/${cmdName}` === TEAM_COMMAND;
    const skill = cmdName.startsWith("skill:") ? cmdName.slice("skill:".length) : undefined;
    if (image || grillMe || goal || plan || review || exportCmd || agentCmd || teamCmd || (skill && skills.has(skill))) {
      const next = insertPromptTag(
        prompt,
        slashMatch,
        image
          ? { kind: "image" }
          : grillMe
            ? { kind: "grill-me" }
            : goal
              ? { kind: "goal" }
              : plan
                ? { kind: "plan" }
                : review
                  ? { kind: "review" }
                  : exportCmd
                  ? { kind: "export" }
                  : agentCmd
                    ? { kind: "agent" }
                    : teamCmd
                      ? { kind: "team" }
                      : { kind: "skill", name: skill! }
      );
      replaceDraftAndFocus(next.prompt, next.caret);
      return;
    }
    const applied = applySlashCommand(editorText, slashMatch, cmdName);
    replaceDraftAndFocus(replacePrompt(prompt, slashMatch, applied.text.slice(slashMatch.start, applied.cursorPos)), applied.cursorPos);
  };

  const insertSlashAtCursor = () => {
    const range = currentSelection();
    const { start, end } = range;
    if (start === end && findSlashTrigger(editorText, start)) {
      setDismissedTriggerKey(null);
      setCursorPos(start);
      if (editorRef.current) selectPromptEditor(editorRef.current, range);
      return;
    }
    const inserted = findSlashTrigger(`${editorText.slice(0, start)}/`, start + 1) ? "/" : " /";
    replaceDraftAndFocus(replacePrompt(prompt, range, inserted), start + inserted.length);
  };

  removeTag.current = (kind) => {
    if (disabled) return;
    let index = 0;
    for (const part of prompt) {
      if (typeof part !== "string" && part.kind === kind) {
        const { start } = currentSelection();
        replaceDraftAndFocus(replacePrompt(prompt, { start: index, end: index + 1 }, ""), start > index ? start - 1 : start);
        return;
      }
      index += typeof part === "string" ? part.length : 1;
    }
  };

  const updateEditor = (editor: HTMLElement, eventType?: string, before = snapshot(selection.current)) => {
    const entered = readPromptEditor(editor);
    const end = editorPromptText(entered).length;
    const range = readPromptSelection(editor) ?? { start: end, end };
    if (composition.current) {
      renderedPrompt.current = entered;
      savePrompt(entered, range);
      return;
    }
    const next = recognizePromptTags(entered, range.end, skills);
    rememberEdit(before, next.caret, eventType);
    const hasEmptyLinePlaceholder = !entered.length && editor.childNodes.length > 0;
    if (next.prompt === entered && !hasEmptyLinePlaceholder) {
      renderedPrompt.current = entered;
      savePrompt(entered, range);
    } else {
      history.current.group = undefined;
      savePrompt(next.prompt, { start: next.caret, end: next.caret }, true);
    }
  };

  const insertEditorText = (value: string) => {
    const range = currentSelection();
    const next = recognizePromptTags(replacePrompt(prompt, range, value), range.start + value.length, skills);
    replaceDraftAndFocus(next.prompt, next.caret);
  };

  const addImageFiles = async (files: FileList | File[]) => {
    if (disabled) return;
    if (!supportsImages) {
      drafts.update(sessionKey, { attachmentNotice: uiText("请先选择支持图片的模型，再添加图片。") });
      return;
    }
    if (drafts.get(sessionKey).reading) {
      drafts.update(sessionKey, { attachmentNotice: uiText("当前图片正在读取，请稍后再添加。") });
      return;
    }
    drafts.update(sessionKey, { reading: true, attachmentNotice: "" });
    const next: ImageContent[] = [];
    const issues = new Set<string>();
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) {
        issues.add(uiText("仅支持图片文件。"));
      } else if (file.size > 5 * 1024 * 1024) {
        issues.add(uiText("单张图片不能超过 5 MiB。"));
      } else {
        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const result = String(reader.result || "");
              resolve(result.slice(result.indexOf(",") + 1));
            };
            reader.onerror = reader.onabort = () => reject(reader.error);
            reader.readAsDataURL(file);
          });
          next.push({ type: "image", data: base64, mimeType: file.type });
        } catch {
          issues.add(uiText("有图片读取失败，请重新添加。"));
        }
      }
    }
    drafts.update(sessionKey, {
      reading: false,
      images: [...drafts.get(sessionKey).images, ...next],
      attachmentNotice: Array.from(issues).join("")
    });
  };

  const canSubmitPrompt = !draft.image || (Boolean(draft.body.trim()) && (!isStreaming || Boolean(draft.skill)));
  const promptText = promptMessage(prompt).trim();
  const canSendFollowUp = isStreaming && !INTERNAL_CONTROL_PROMPT_RE.test(promptText)
    && !(/^\/export(?=\s|$)/i.test(promptText) && /(?:^|\s)--raw(?=\s|$)/.test(promptText))
    && Boolean(draft.skill || draft.grillMe || draft.goal || draft.plan || draft.review || draft.exportMode || draft.agent || draft.team || !promptText.startsWith("/"));
  const macShortcuts = isMacPlatform();
  const queueShortcut = macShortcuts ? "⌘ Enter" : "Ctrl+Enter";

  const handleSubmit = async (streamingBehavior: "steer" | "followUp" = "steer") => {
    if (!canSend || composition.current) return;
    history.current = { undo: [], redo: [], group: undefined };
    historyStateRef.current = INITIAL_PROMPT_HISTORY_STATE;
    selection.current = { start: 0, end: 0 };
    setCursorPos(0);
    setDismissedTriggerKey(null);
    const trimmedMsg = promptMessage(drafts.get(sessionKey).prompt).trim();
    await drafts.send(sessionKey, async (message, attached, attachedText) => {
      const attachmentSuffix = attachedText
        .map((att) => {
          const backtickRuns = att.sanitized.match(/`+/g);
          const maxRun = backtickRuns ? Math.max(...backtickRuns.map((m) => m.length)) : 0;
          const fence = "`".repeat(Math.max(3, maxRun + 1));
          return `\n\n[外部文本附件: ${att.fileName}]\n${fence}text\n${att.sanitized}\n${fence}`;
        })
        .join("");
      const finalMessage = attachmentSuffix ? `${message}${attachmentSuffix}`.trim() : message;
      await onSend({
        message: finalMessage,
        images: attached.length > 0 ? attached : undefined,
        streamingBehavior: canSendFollowUp ? streamingBehavior : undefined
      });
      if (trimmedMsg && !INTERNAL_CONTROL_PROMPT_RE.test(trimmedMsg)) {
        try {
          if (typeof window !== "undefined") {
            setStoredHistory(appendStoredPromptHistory(trimmedMsg, window.localStorage));
          }
        } catch {
          // Ignore browser storage access restrictions.
        }
      }
    });
  };

  const restoreQueuedDraft = (text: string, images: ImageContent[] | undefined, editor: HTMLDivElement | null) => {
    const draft = drafts.get(sessionKey);
    if (images?.length) drafts.update(sessionKey, { images: [...draft.images, ...images] });
    if (!text && !images?.length) return;

    const returned = text ? recognizePromptTags([text], text.length, skills).prompt : [];
    const hasConflictingTag = returned.some(part => typeof part !== "string" &&
      draft.prompt.some(existing => typeof existing !== "string" && existing.kind === part.kind));
    const prompt = joinDraftPrompts(draft.prompt, hasConflictingTag ? [text] : returned);
    if (editor && editor === editorRef.current && editor.isContentEditable) {
      replaceDraftAndFocus(prompt, editorPromptText(prompt).length);
    } else {
      drafts.update(sessionKey, { prompt });
    }
  };

  const handleRecallFollowUp = async (id: string) => {
    if (!onRecallFollowUp || queueOpBusy) return;
    const editor = editorRef.current;
    setQueueOpBusy(true);
    try {
      const recalled = await onRecallFollowUp(id);
      if (recalled) restoreQueuedDraft(recalled.message, recalled.images, editor);
    } finally {
      setQueueOpBusy(false);
    }
  };

  const handleAbortClick = async () => {
    if (aborting) return;
    setAborting(true);
    const editor = editorRef.current;
    try {
      const { messages, images: restoredImages } = await onAbort();
      restoreQueuedDraft(messages.filter(Boolean).join("\n"), restoredImages, editor);
    } finally {
      setAborting(false);
    }
  };

  const handleEnter = (streamingBehavior: "steer" | "followUp") => {
    const chosen = filteredCommands[selectedCmdIdx] ?? filteredCommands[0];
    if (chosen && (fileMatch || skillMatch || (slashMatch && chosen.name.toLowerCase() !== slashMatch.query.toLowerCase()))) {
      selectSuggestion(chosen.name);
    } else {
      void handleSubmit(streamingBehavior).catch(() => {});
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.target !== editorRef.current || e.isComposing || composition.current || e.keyCode === 229) return;
    const key = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && !e.altKey && (key === "z" || key === "y")) {
      e.preventDefault();
      restoreEdit(key === "z" && !e.shiftKey);
      return;
    }
    if (e.key === "Backspace" || e.key === "Delete") {
      const { start, end } = currentSelection();
      const from = start === end && e.key === "Backspace" ? Math.max(0, start - 1) : start;
      const to = start === end && e.key === "Delete" ? end + 1 : end;
      if (slicePrompt(prompt, from, to).some((part) => typeof part !== "string")) {
        e.preventDefault();
        replaceDraftAndFocus(replacePrompt(prompt, { start: from, end: to }, ""), from);
        return;
      }
    }
    if (filteredCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedCmdIdx((i) => (i + 1) % filteredCommands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedCmdIdx((i) => (i - 1 + filteredCommands.length) % filteredCommands.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (triggerKey) setDismissedTriggerKey(triggerKey);
        return;
      }
      if (e.key === "Tab" && e.shiftKey && slashMatch && availableSlashTabs.length > 1) {
        e.preventDefault();
        const curIdx = availableSlashTabs.findIndex((t) => t.id === activeSlashCategory);
        const nextTab = availableSlashTabs[(curIdx + 1) % availableSlashTabs.length]!;
        setSlashCategory(nextTab.id);
        setSelectedCmdIdx(0);
        return;
      }
      if (e.key === "Tab" && !e.shiftKey) {
        e.preventDefault();
        const chosen = filteredCommands[selectedCmdIdx];
        if (chosen) selectSuggestion(chosen.name);
        return;
      }
    }

    if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      if (e.key === "ArrowUp" && isCaretAtVisualBoundary(editorRef.current, prompt, currentSelection(), "up")) {
        const result = stepPromptHistoryUp(historyStateRef.current, mergedPromptHistory, drafts.get(sessionKey).prompt);
        if (result.changed && result.restoredText !== undefined) {
          e.preventDefault();
          const nextPrompt = promptTextToComposerPrompt(result.restoredText, skills);
          replaceDraftAndFocus(nextPrompt, editorPromptText(nextPrompt).length, { keepHistoryState: true });
          historyStateRef.current = result.state;
          return;
        }
      }
      if (
        e.key === "ArrowDown" &&
        historyStateRef.current.cursor !== null &&
        isCaretAtVisualBoundary(editorRef.current, prompt, currentSelection(), "down")
      ) {
        const result = stepPromptHistoryDown(historyStateRef.current, mergedPromptHistory);
        if (result.changed) {
          e.preventDefault();
          const nextPrompt =
            result.restoredDraft ?? promptTextToComposerPrompt(result.restoredText ?? "", skills);
          replaceDraftAndFocus(nextPrompt, editorPromptText(nextPrompt).length, { keepHistoryState: true });
          historyStateRef.current = result.state;
          return;
        }
      }
    }

    if (e.key === "Enter" && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) insertEditorText("\n");
      else handleEnter((macShortcuts ? e.metaKey : e.ctrlKey) ? "followUp" : "steer");
    }
  };

  const copyPrompt = (event: ClipboardEvent, cut = false) => {
    const range = currentSelection();
    if (!event.clipboardData || range.start === range.end) return;
    const chosen = slicePrompt(prompt, range.start, range.end);
    event.preventDefault();
    event.clipboardData.setData("text/plain", chosen.map((part) => typeof part === "string" ? part : ` ${promptCommand(part)} `).join(""));
    if (cut && !disabled) replaceDraftAndFocus(replacePrompt(prompt, range, ""), range.start);
  };

  const aboveWidgets = widgets.filter((w) => w.widgetPlacement === "aboveEditor");
  const belowWidgets = widgets.filter((w) => w.widgetPlacement === "belowEditor");
  const modelMismatch = images.length > 0 && !supportsImages;
  const canSend = !disabled && !isCompacting && !permissionUpdating && !isGeneratingImage && !reading && !readingText && !sending && !modelMismatch && canSubmitPrompt
    && (draft.image || Boolean(draft.grillMe || draft.goal || draft.plan || draft.review || draft.exportMode || draft.skill || draft.body.trim()) || images.length > 0 || textAttachments.length > 0);
  const placeholder = draft.image
    ? uiText("描述想生成的图片…")
    : draft.grillMe
      ? uiText("描述你想澄清的需求或直接发送开始访谈…")
      : draft.goal
        ? uiText("描述希望自主推进并验收的目标（可选 --max-rounds N）…")
        : draft.plan
          ? uiText("描述你想先只读规划并审批执行的任务…")
          : draft.review
            ? uiText("可选 --base <分支> / --commit <SHA> / --focus <侧重点>，直接发送启动只读代码审查…")
            : draft.exportMode
          ? uiText("可选补充交接侧重点或 --raw / --save，直接发送生成导出…")
          : draft.skill
            ? uiText("补充技能要求…")
            : isStreaming
              ? uiText("继续追问或补充任务要求…")
              : commands.length
                ? uiText("描述任务，输入 / 命令 · @ 文件 · $ 技能…")
                : uiText("描述你想完成的任务…");
  const attachmentStatus = modelMismatch
    ? uiText("当前模型不支持已添加的图片。请切换模型或移除图片后发送。")
    : attachmentNotice || (reading ? uiText("正在读取图片…") : "");
  const hasQueuedMessages = queue.steering.length > 0 || queue.followUp.length > 0;
  const stopLabel = isStreaming || isGeneratingImage
    ? uiText("停止生成")
    : isCompacting
      ? uiText("取消压缩")
      : uiText("撤回队列到输入框");

  const dockRef = useRef<HTMLDivElement>(null);
  const prevCenteredRef = useRef(emptyCentered);
  const prevDockTopRef = useRef<number | null>(null);

  // Smooth FLIP dock animation when transitioning from centered empty hero -> docked active chat
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const wasCentered = prevCenteredRef.current;
    const prevTop = prevDockTopRef.current;
    prevCenteredRef.current = emptyCentered;
    prevDockTopRef.current = rect.top;

    if (
      wasCentered &&
      !emptyCentered &&
      prevTop !== null &&
      typeof el.animate === "function" &&
      !prefersReducedMotion()
    ) {
      const dy = prevTop - rect.top;
      if (Math.abs(dy) > 4) {
        el.animate(
          [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
          { duration: 280, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
        );
      }
    }
  }, [emptyCentered]);

  return (
    <div ref={dockRef} class={`composer-dock ${emptyCentered ? "is-centered" : ""}`}>
      <ExtensionDialogBanner dialogs={pendingDialogs} onRespond={onRespondDialog} onReviewChanges={onReviewChanges} />

      <div class="composer-inner">
        {scopePicker}
        {aboveWidgets.map((w) => (
          <div key={w.widgetKey} class="ext-widget-box">
            {w.widgetLines.join("\n")}
          </div>
        ))}

        {hasQueuedMessages ? (
          <div class="queue-strip" aria-label={uiText("消息队列")} role="region">
            {queue.steering.length > 0 ? (
              <p class="queue-steering" data-tooltip={queue.steering.join("\n")}>
                {uiText("当前工具完成后发送（{0}）", queue.steering.length)} · {queue.steering.join(" · ")}
              </p>
            ) : null}
            {queue.followUp.length > 0 ? (() => {
              const hostIds = (queue.followUpIds ?? []).filter((x): x is string => Boolean(x));
              const moveHostItem = async (id: string, delta: -1 | 1) => {
                if (!onReorderFollowUps || queueOpBusy) return;
                const pos = hostIds.indexOf(id);
                const nextPos = pos + delta;
                if (pos < 0 || nextPos < 0 || nextPos >= hostIds.length) return;
                const nextOrder = [...hostIds];
                [nextOrder[pos], nextOrder[nextPos]] = [nextOrder[nextPos]!, nextOrder[pos]!];
                setQueueOpBusy(true);
                try {
                  await onReorderFollowUps(nextOrder);
                } finally {
                  setQueueOpBusy(false);
                }
              };
              return (
                <>
                  <p class="queue-strip-head">{uiText("排队消息（{0}）", queue.followUp.length)}</p>
                  <ul class="queue-follow-ups" role="list">
                    {queue.followUp.map((message, index) => {
                      const id = queue.followUpIds?.[index];
                      const hostPos = id ? hostIds.indexOf(id) : -1;
                      const failed = Boolean(id && queue.failedFollowUpIds?.includes(id));
                      const text = message || uiText("[图片]");
                      return (
                        <li key={id ?? index}>
                          <QueueIcon size={14} class="queue-row-icon" />
                          <span class="queue-item-text">
                            <span class="queue-prompt-preview" data-tooltip={text}>{text}</span>
                            {failed ? <span class="queue-failed">{uiText("发送失败")}</span> : null}
                          </span>
                          {id ? (
                            <div class="queue-item-actions">
                              {isStreaming || failed ? <button class="queue-promote-btn" type="button"
                                disabled={disabled || aborting || Boolean(promotingFollowUp) || queueOpBusy}
                                aria-label={uiText(failed ? "重试追问 {0}" : "插入排队消息 {0}", index + 1)}
                                data-tooltip={uiText(failed ? "这条追问尚未送达，点击重试" : "当前工具完成后，将这条追问加入本轮")}
                                onClick={async () => {
                                  setPromotingFollowUp(id);
                                  try {
                                    await onPromoteFollowUp(id);
                                  } finally {
                                    setPromotingFollowUp(undefined);
                                  }
                                }}>
                                {uiText(promotingFollowUp === id ? "发送中…" : failed ? "重试" : "插入")}
                              </button> : null}
                              {onDeleteFollowUp ? (
                                <button
                                  type="button"
                                  class="queue-action-btn danger"
                                  disabled={disabled || aborting || queueOpBusy}
                                  aria-label={uiText("移除排队消息")}
                                  data-tooltip={uiText("移除")}
                                  onClick={() => {
                                    setQueueOpBusy(true);
                                    void onDeleteFollowUp(id).finally(() => setQueueOpBusy(false));
                                  }}
                                >
                                  <TrashIcon size={14} />
                                </button>
                              ) : null}
                              {(onRecallFollowUp || (onReorderFollowUps && hostIds.length > 1)) && !queueOpBusy
                                && !disabled && !aborting ? (
                                <ActionMenu label={uiText("排队消息操作")} triggerClass="queue-action-btn" entries={() => [
                                  ...(onRecallFollowUp ? [{
                                    label: uiText("编辑排队消息"),
                                    onSelect: () => handleRecallFollowUp(id)
                                  }] : []),
                                  ...(onReorderFollowUps && hostPos > 0 ? [{
                                    label: uiText("上移排队消息"),
                                    onSelect: () => moveHostItem(id, -1)
                                  }] : []),
                                  ...(onReorderFollowUps && hostPos < hostIds.length - 1 ? [{
                                    label: uiText("下移排队消息"),
                                    onSelect: () => moveHostItem(id, 1)
                                  }] : [])
                                ]} />
                              ) : null}
                            </div>
                          ) : (
                            <span class="queue-native-tag">{uiText("Pi 内部队列")}</span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              );
            })() : null}
          </div>
        ) : null}

        {tuiOnlyCmd ? (
          <div class="composer-hint-banner">{uiText("提示：")}<code>/{tuiOnlyCmd}</code>{uiText(" 是 Pi 终端（TUI）内置交互命令，无法通过 RPC 执行；请使用下方控件或在终端 ")}<code>pi</code>{uiText(" 中运行。")}</div>
        ) : null}

        {planBanner}
        {goalBanner}
        {todoBanner}
        {isCompacting && (
          <div class="composer-hint-banner" role="status">
            {uiText("正在压缩上下文，可继续编辑草稿。请勿重复发送。")}
          </div>
        )}

        {filteredCommands.length > 0 ? (
          <div
            ref={menuRef}
            id={commandsId}
            class="command-menu"
            role="listbox"
            aria-label={uiText(fileMatch ? "项目文件引用" : skillMatch ? "Skills 技能列表" : "可用斜杠命令与技能")}
          >
            <div class="command-menu-head">
              {slashMatch && availableSlashTabs.length > 1 ? (
                <div class="command-menu-tabs" role="tablist" aria-label={uiText("命令分类")}>
                  {availableSlashTabs.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      tabIndex={-1}
                      aria-selected={activeSlashCategory === t.id}
                      class={`command-menu-tab${activeSlashCategory === t.id ? " is-active" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setSlashCategory(t.id);
                        setSelectedCmdIdx(0);
                      }}
                    >
                      <span>{t.label}</span>
                      <span class="command-menu-tab-count">{t.count}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <span class="command-menu-title">
                  {fileMatch
                    ? uiText("引用项目文件（支持 @文件:行号）")
                    : skillMatch
                      ? uiText("Skills 技能")
                      : uiText("可用命令")}
                </span>
              )}
              <span class="command-menu-total mono">{uiText("共 {0} 项", filteredCommands.length)}</span>
            </div>

            <div class="command-menu-list">
              {filteredCommands.map((cmd, idx) => {
                const kind = fileMatch ? null : classifyCommand(cmd);
                const prevKind = !fileMatch && idx > 0 ? classifyCommand(filteredCommands[idx - 1]!) : null;
                const showGroupHeader =
                  Boolean(slashMatch) &&
                  activeSlashCategory === "all" &&
                  availableSlashTabs.length > 2 &&
                  kind !== null &&
                  kind !== prevKind;
                const displayName = fileMatch
                  ? cmd.name
                  : skillMatch
                    ? `$${cmd.name.startsWith("skill:") ? cmd.name.slice("skill:".length) : cmd.name}`
                    : `/${cmd.name}`;
                return (
                  <div key={cmd.name}>
                    {showGroupHeader && kind ? (
                      <div class="command-group-label" role="presentation">
                        {commandGroupLabel(kind)}
                      </div>
                    ) : null}
                    <button
                      type="button"
                      role="option"
                      id={`${commandsId}-${idx}`}
                      data-option-idx={idx}
                      tabIndex={-1}
                      aria-selected={idx === selectedCmdIdx}
                      class={`command-option ${idx === selectedCmdIdx ? "selected" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setSelectedCmdIdx(idx)}
                      onClick={() => selectSuggestion(cmd.name)}
                    >
                      <span class="command-option-left">
                        <span class="command-option-name">{displayName}</span>
                        {!fileMatch && !skillMatch && kind === "skill" ? (
                          <span class="command-kind-pill">Skill</span>
                        ) : !fileMatch && !skillMatch && kind === "prompt" ? (
                          <span class="command-kind-pill">{uiText("模板")}</span>
                        ) : null}
                      </span>
                      <span class="command-option-desc">{cmd.description || cmd.source}</span>
                    </button>
                  </div>
                );
              })}
            </div>

            <div class="command-menu-foot">
              <span>
                {slashMatch && availableSlashTabs.length > 1
                  ? uiText("↑↓ 选择 · Enter 确认 · Shift+Tab 切分类 · Esc 关闭")
                  : uiText("↑↓ 选择 · Enter 确认 · Esc 关闭")}
              </span>
            </div>
          </div>
        ) : null}

        <div
          class={`composer-box${dragOverBox ? " is-drag-over" : ""}${isStreaming ? " is-streaming" : ""}`}
          onMouseDown={(event) => {
            const editor = editorRef.current;
            if (disabled || !editor?.isContentEditable || event.button !== 0 || event.defaultPrevented) return;
            // Only bare non-interactive chrome surfaces delegate focus. Editor text and controls own their clicks.
            const target = event.target;
            if (target instanceof Node && editor.contains(target)) return;
            if (
              target instanceof Element &&
              target.closest(
                "button, a, input, select, textarea, [role='button'], [role='slider'], [tabindex]:not([tabindex='-1']), .composer-inline-tag, .composer-attachments, .composer-text-attachments, .composer-file-feedback, .prism-composer-hud"
              )
            ) {
              return;
            }
            event.preventDefault();
            const end = editorText.length;
            selectPromptEditor(editor, { start: end, end });
          }}
          onDragOver={(e) => {
            if (disabled) return;
            e.preventDefault();
            if (!dragOverBox) setDragOverBox(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
            setDragOverBox(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverBox(false);
            if (disabled || !e.dataTransfer) return;
            const internalPayload = e.dataTransfer.getData("application/x-pi-studio-file");
            if (internalPayload) {
              try {
                const parsed = JSON.parse(internalPayload) as { relPath?: string; mention?: string };
                const mention = parsed.mention || (parsed.relPath ? (/\s/.test(parsed.relPath) ? JSON.stringify(parsed.relPath) : parsed.relPath) : "");
                if (mention) {
                  insertEditorText(`${mention} `);
                  return;
                }
              } catch {
                // Ignore invalid internal drag payload
              }
            }
            const droppedFiles = Array.from(e.dataTransfer.files ?? []);
            if (droppedFiles.length === 0) return;
            const imgFiles = droppedFiles.filter((f) => f.type.startsWith("image/"));
            const textFiles = droppedFiles.filter((f) => !f.type.startsWith("image/"));
            if (imgFiles.length > 0 && supportsImages) {
              void addImageFiles(imgFiles);
            }
            if (textFiles.length > 0) {
              void openTextFileForPreview(textFiles[0]!);
            }
          }}
        >
          {textAttachments.length > 0 ? (
            <div class="composer-text-attachments" aria-label={uiText("已确认的外部文本附件")}>
              {textAttachments.map((att) => (
                <span key={att.id} class="text-att-chip" data-tooltip={uiText("{0}（{1} 字）", att.fileName, att.charCount)}>
                  <FileCodeIcon size={12} />
                  <span class="text-att-name">{att.fileName}</span>
                  <span class="text-att-meta">{att.charCount}</span>
                  <button
                    type="button"
                    class="text-att-remove"
                    aria-label={uiText("移除附件 {0}", att.fileName)}
                    onClick={() => drafts.update(sessionKey, { textAttachments: drafts.get(sessionKey).textAttachments.filter(item => item.id !== att.id) })}
                  >
                    ×
                  </button>
                </span>
              ))}
              <span class="text-att-quota">
                {uiText("{0}/{1} 字", usedTextChars, MAX_TOTAL_TEXT_ATTACHMENT_CHARS)}
              </span>
            </div>
          ) : null}
          {attachmentStatus ? (
            <div class="composer-file-feedback" role="status">
              <span>{attachmentStatus}</span>
              {attachmentNotice && !modelMismatch ? (
                <button
                  type="button"
                  class="composer-pill icon-xs"
                  aria-label={uiText("关闭附件提示")}
                  onClick={() => drafts.update(sessionKey, { attachmentNotice: "" })}
                >
                  <CloseIcon size={12} />
                </button>
              ) : null}
            </div>
          ) : null}
          {images.length > 0 ? (
            <div class="composer-attachments" role="group" aria-label={uiText("待发送图片，共 {0} 张", images.length)}>
              {imagePreviews.map((url, i) => (
                <div key={i} class="attachment-chip">
                  {onPreviewImages ? (
                    <button
                      type="button"
                      class="attachment-thumb-btn"
                      onClick={() => onPreviewImages(draftLightboxItems, i)}
                      data-tooltip={uiText("点击放大预览")}
                      aria-label={uiText("放大查看待发送图片 {0}", i + 1)}
                    >
                      <img src={url} alt={uiText("待发送图片 {0}", i + 1)} />
                      <span class="img-zoom-cue is-compact" aria-hidden="true"><ExpandIcon size={10} /></span>
                    </button>
                  ) : (
                    <img src={url} alt={uiText("待发送图片 {0}", i + 1)} />
                  )}
                  <button
                    type="button"
                    class="composer-pill icon-xs"
                    onClick={() => drafts.update(sessionKey, { images: images.filter((_, idx) => idx !== i) })}
                    data-tooltip={uiText("移除图片")}
                    aria-label={uiText("移除第 {0} 张图片", i + 1)}
                  >
                    <CloseIcon size={12} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          <div
            ref={editorRef}
            class="composer-editor"
            role="textbox"
            contentEditable={disabled ? "false" : "plaintext-only"}
            aria-disabled={disabled || undefined}
            aria-multiline="true"
            aria-label={uiText("消息内容")}
            aria-describedby={keyboardHintId}
            aria-placeholder={placeholder}
            aria-autocomplete={filteredCommands.length ? "list" : undefined}
            aria-controls={filteredCommands.length ? commandsId : undefined}
            aria-activedescendant={filteredCommands[selectedCmdIdx] ? `${commandsId}-${selectedCmdIdx}` : undefined}
            data-placeholder={!draft.body && !composition.current ? placeholder : undefined}
            onClick={event => {
              if (event.target !== event.currentTarget || event.button !== 0 || event.detail > 1 ||
                  event.defaultPrevented || !event.currentTarget.isContentEditable || composition.current) return;
              recoverPromptCaret(event.currentTarget, event.clientX, event.clientY);
            }}
            onCompositionStart={() => {
              composition.current = snapshot();
              setCursorPos(null);
            }}
            onCompositionEnd={(e) => {
              const before = composition.current;
              composition.current = undefined;
              updateEditor(e.currentTarget, undefined, before);
            }}
            onBeforeInput={(e) => {
              if (!e.cancelable || e.isComposing || composition.current) return;
              if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
                e.preventDefault();
                restoreEdit(e.inputType === "historyUndo");
              } else if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") {
                e.preventDefault();
                if (e.inputType === "insertLineBreak") insertEditorText("\n");
                else handleEnter("steer");
              } else {
                const range = currentSelection();
                selection.current = range;
                if (smartPunctuation && e.inputType === "insertText" && e.data && range.start === range.end && !draft.skill) {
                  const replacement = convertChinesePunctuation(editorText, range.start, e.data);
                  if (replacement !== e.data) {
                    e.preventDefault();
                    insertEditorText(replacement);
                  }
                }
              }
            }}
            onInput={(e) => updateEditor(e.currentTarget, e.inputType)}
            onKeyDown={handleKeyDown}
            onCopy={copyPrompt}
            onCut={(e) => copyPrompt(e, true)}
            onPaste={(e) => {
              e.preventDefault();
              if (disabled) return;
              const files = e.clipboardData?.files;
              if (files?.length) void addImageFiles(files);
              const text = e.clipboardData?.getData("text/plain");
              if (text) insertEditorText(text.replace(/\r\n?/g, "\n"));
            }}
          />

          <div class="composer-toolbar">
            <div class="composer-left-tools">
              <div class="composer-add-wrap" ref={addMenuWrapRef}>
                {supportsImages ? (
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => {
                      const files = (e.target as HTMLInputElement).files;
                      if (files) void addImageFiles(files);
                      (e.target as HTMLInputElement).value = "";
                    }}
                  />
                ) : null}

                <input
                  ref={textFileInputRef}
                  type="file"
                  accept=".txt,.md,.json,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.go,.rs,.yaml,.yml,.toml,.css,.html,.xml,.csv,.log,.sql,.sh"
                  hidden
                  onChange={(e) => {
                    const files = (e.target as HTMLInputElement).files;
                    if (files?.[0]) void openTextFileForPreview(files[0]);
                    (e.target as HTMLInputElement).value = "";
                  }}
                />

                <button
                  type="button"
                  class={`composer-add-btn${addMenuOpen ? " is-open" : ""}${draft.image ? " is-has-active" : ""}`}
                  disabled={disabled}
                  aria-expanded={addMenuOpen}
                  aria-haspopup="menu"
                  aria-label={uiText("添加附件或工具")}
                  data-tooltip={uiText("添加图片、文件或命令")}
                  onClick={() => setAddMenuOpen((open) => !open)}
                >
                  <PlusIcon size={15} />
                </button>

                <FloatingPopover
                  open={addMenuOpen}
                  anchorRef={addMenuWrapRef}
                  onClose={() => setAddMenuOpen(false)}
                  preferredSide="up"
                  align="start"
                  className="composer-add-menu"
                  role="menu"
                  ariaLabel={uiText("添加附件或工具")}
                >
                    {supportsImages ? (
                      <button
                        type="button"
                        role="menuitem"
                        class="composer-add-item"
                        disabled={disabled || reading}
                        onClick={() => {
                          setAddMenuOpen(false);
                          fileInputRef.current?.click();
                        }}
                      >
                        <span class="composer-add-item-icon"><ImageIcon /></span>
                        <span class="composer-add-item-label">{uiText("添加图片")}</span>
                        <span class="composer-add-item-hint">≤ 5 MiB</span>
                      </button>
                    ) : null}

                    <button
                      type="button"
                      role="menuitem"
                      class="composer-add-item"
                      disabled={disabled || readingText}
                      onClick={() => {
                        setAddMenuOpen(false);
                        textFileInputRef.current?.click();
                      }}
                    >
                      <span class="composer-add-item-icon"><FileCodeIcon size={14} /></span>
                      <span class="composer-add-item-label">{uiText("附加文本文件")}</span>
                      <span class="composer-add-item-hint">{uiText("安全预览")}</span>
                    </button>

                    {commands.length > 0 ? (
                      <button
                        type="button"
                        role="menuitem"
                        class="composer-add-item"
                        disabled={disabled}
                        onClick={() => {
                          setAddMenuOpen(false);
                          insertSlashAtCursor();
                        }}
                      >
                        <span class="composer-add-item-icon"><SlashIcon /></span>
                        <span class="composer-add-item-label">{uiText("插入斜杠命令")}</span>
                        <kbd class="composer-add-item-kbd">/</kbd>
                      </button>
                    ) : null}

                    {commands.some((command) => command.name === "generate-image") ? (
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={draft.image}
                        class={`composer-add-item${draft.image ? " is-active" : ""}`}
                        disabled={disabled || isStreaming || isGeneratingImage}
                        onClick={() => {
                          setAddMenuOpen(false);
                          if (draft.image) removeTag.current?.("image");
                          else {
                            const { start } = currentSelection();
                            const next = insertPromptTag(prompt, { start, end: start }, { kind: "image" });
                            replaceDraftAndFocus(next.prompt, next.caret);
                          }
                        }}
                      >
                        <span class="composer-add-item-icon"><WandIcon /></span>
                        <span class="composer-add-item-label">{uiText("生成图片")}</span>
                        {draft.image ? <CheckIcon size={13} /> : null}
                      </button>
                    ) : null}
                </FloatingPopover>
              </div>

              {availableModels.length === 0 &&
              (!model || !model.id || model.id === "unknown" || !model.provider || model.provider === "unknown") &&
              onOpenOnboarding ? (
                <button
                  type="button"
                  class="composer-connect-model-pill"
                  onClick={onOpenOnboarding}
                >
                  <SparklesIcon size={12} />
                  <span>{uiText("连接模型")}</span>
                </button>
              ) : (
                <ModelControlPicker
                  sessionKey={sessionKey}
                  execution={execution}
                  codexFast={codexFast}
                  model={model}
                  availableModels={availableModels}
                  enabledModels={enabledModels}
                  thinkingLevel={thinkingLevel}
                  availableThinkingLevels={availableThinkingLevels}
                  isStreaming={isStreaming}
                  disabled={disabled}
                  updatingContextWindow={updatingContextWindow}
                  prismMode={useNebulaSlider}
                  direction={emptyCentered ? "down" : "up"}
                  onSelectModel={onChangeModel}
                  onSelectThinking={onChangeThinking}
                  onChangeContextWindow={onChangeContextWindow}
                  onOpenModelSettings={onOpenModelSettings}
                />
              )}

              {acpProvider ? (
                <div class="perm-capsule-wrap" ref={permWrapRef}>
                  <button
                    type="button"
                    class="composer-pill perm-capsule-btn"
                    disabled={disabled || !onChangeAcpApproval}
                    aria-expanded={permMenuOpen}
                    aria-haspopup="dialog"
                    aria-label={uiText("ACP 会话审批：{0}", uiText(acpAutoApprove ? "本会话自动确认" : "跟随 ACP 设置"))}
                    onClick={togglePermissionMenu}
                  >
                    <ShieldIcon size={13} />
                    <span>{uiText(acpAutoApprove ? "自动确认" : "ACP 审批")}</span>
                  </button>
                  <FloatingPopover
                    open={permMenuOpen}
                    anchorRef={permWrapRef}
                    panelRef={permPopoverRef}
                    onClose={() => setOpenPermMenuKey(undefined)}
                    preferredSide="up"
                    align="start"
                    className="perm-popover"
                    role="dialog"
                    ariaLabel={uiText("ACP 会话审批")}
                  >
                      <div class="perm-popover-head">{uiText("{0} · ACP 会话审批", acpProvider)}</div>
                      {!acpApprovalConnected ? (
                        <div class="perm-lock-note">{uiText("重新连接后可切换 ACP 审批。")}</div>
                      ) : isStreaming || isGeneratingImage || acpApprovalBusy ? (
                        <div class="perm-lock-note">{uiText("本轮结束后可切换审批模式。")}</div>
                      ) : acpApprovalLocked ? (
                        <div class="perm-lock-note">{uiText("当前会话受权限护栏限制，无法开启 ACP 自动确认。")}</div>
                      ) : null}
                      {permissionState?.baseMode === "ask-risky" && !permissionState.effectiveReadOnly && !permissionState.forced && onChangePermissionMode ? (
                        <button
                          type="button"
                          class="perm-mode-option"
                          disabled={!acpApprovalConnected || isStreaming || isGeneratingImage || permissionUpdating}
                          onClick={() => {
                            closePermissionMenu();
                            void onChangePermissionMode("standard");
                          }}
                        >
                          <span class="perm-mode-option-title">{uiText("允许本会话使用 ACP 工具")}</span>
                          <span class="perm-mode-option-desc">{uiText("将本会话切为完全放行，工具审批交给 ACP 设置；这不会开启 ACP 自动确认。")}</span>
                        </button>
                      ) : null}
                      {[false, true].map((autoApprove) => {
                        const active = Boolean(acpAutoApprove) === autoApprove;
                        return (
                          <button
                            key={String(autoApprove)}
                            type="button"
                            class={`perm-mode-option ${active ? "is-active" : ""}`}
                            aria-pressed={active}
                            disabled={!acpApprovalConnected || isStreaming || isGeneratingImage || acpApprovalBusy || permissionUpdating || (autoApprove && acpApprovalLocked)}
                            onClick={() => {
                              closePermissionMenu();
                              if (!active || !autoApprove) void onChangeAcpApproval?.(acpProvider, autoApprove);
                            }}
                          >
                            <span class="perm-mode-option-title">
                              <span>{uiText(autoApprove ? "本会话自动确认" : "跟随 ACP 设置")}</span>
                              {active ? <CheckIcon size={13} /> : null}
                            </span>
                            <span class="perm-mode-option-desc">{uiText(autoApprove
                              ? "自动确认本会话中 Pi Studio 能识别的 ACP 工具审批请求。"
                              : "仅撤销本会话的自动确认，继续使用设置中的 ACP 审批策略。")}</span>
                          </button>
                        );
                      })}
                      <div class="perm-popover-disclaimer">{uiText("仅影响当前会话和当前 Provider，不修改全局设置，也不提供只读保护。")}</div>
                  </FloatingPopover>
                </div>
              ) : toolGuardSupported ? (() => {
                const permBase: SessionPermissionMode = permissionState?.baseMode ?? "ask-risky";
                const defaultPermMode: SessionPermissionMode = permissionState?.defaultMode ?? "ask-risky";
                const permLocks = permissionState?.locks ?? [];
                const permForced = Boolean(permissionState?.forced);
                const effectiveRo = Boolean(permissionState?.effectiveReadOnly);
                const permBaseLabel = permBase === "read-only"
                  ? uiText("只读")
                  : permBase === "ask-risky"
                    ? uiText("敏感确认")
                    : permBase === "auto"
                      ? uiText("智能自动")
                      : uiText("完全放行");
                const permLabel = effectiveRo && permBase !== "read-only"
                  ? uiText("只读锁")
                  : permBaseLabel;
                const capsuleClass = effectiveRo || permBase === "read-only"
                  ? "composer-pill perm-capsule-btn is-read-only"
                  : permBase === "ask-risky"
                    ? "composer-pill perm-capsule-btn is-ask-risky"
                    : permBase === "auto"
                      ? "composer-pill perm-capsule-btn is-auto"
                      : "composer-pill perm-capsule-btn";
                const permDisabled = disabled || isStreaming || permissionUpdating || !onChangePermissionMode;
                const modeOptions: Array<{ mode: SessionPermissionMode; title: string; desc: string }> = [
                  {
                    mode: "read-only",
                    title: uiText("只读"),
                    desc: uiText("仅允许阅读与检索，拦截文件修改、命令执行与桌面控制")
                  },
                  {
                    mode: "ask-risky",
                    title: uiText("敏感确认"),
                    desc: uiText("项目内常规编辑直接执行；高危命令、越界写入及 Computer Use 按范围询问")
                  },
                  {
                    mode: "auto",
                    title: uiText("智能自动"),
                    desc: uiText("常规操作本地 AST 秒级放行，灰区自动调用分类器判险，硬红线与离线回退人工确认")
                  },
                  {
                    mode: "standard",
                    title: uiText("完全放行"),
                    desc: uiText("已启用的代码工具、命令与 Computer Use 全部自动执行，无确认弹窗")
                  }
                ];

                return (
                  <div class="perm-capsule-wrap" ref={permWrapRef}>
                    <button
                      type="button"
                      class={capsuleClass}
                      aria-label={permLabel}
                      disabled={permDisabled}
                      aria-expanded={permMenuOpen}
                      aria-haspopup="dialog"
                      onClick={togglePermissionMenu}
                      data-tooltip={uiText("本地权限模式（点击切换：只读 / 敏感确认 / 智能自动 / 完全放行）")}
                    >
                      <ShieldIcon size={13} />
                      <span>{permLabel}</span>
                      {osSandbox?.active ? (
                        <span class="perm-sandbox-pill" title={osSandbox.engineLabel}>{uiText("沙箱")}</span>
                      ) : null}
                      {permLocks.length > 0 || (permissionState?.sessionRuleCount ?? 0) > 0 ? (
                        <span class="perm-lock-dot" aria-hidden="true" />
                      ) : null}
                    </button>

                    <FloatingPopover
                      open={permMenuOpen}
                      anchorRef={permWrapRef}
                      panelRef={permPopoverRef}
                      onClose={() => setOpenPermMenuKey(undefined)}
                      preferredSide="up"
                      align="start"
                      className="perm-popover"
                      role="dialog"
                      ariaLabel={uiText("本地权限模式")}
                    >
                        <div class="perm-popover-head">
                          <span>{uiText("当前会话权限")}</span>
                          {(permissionState?.sessionRuleCount ?? 0) > 0 ? (
                            <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: 500 }}>
                              {uiText("本会话已记住 {0} 项", permissionState!.sessionRuleCount)}
                            </span>
                          ) : null}
                        </div>

                        {permLocks.length > 0 ? (
                          <div class="perm-lock-note">
                            {uiText("当前存在只读锁（{0}），结束对应流程后将恢复你选择的模式。", permLocks.join(", "))}
                          </div>
                        ) : null}

                        {modeOptions.map((item) => {
                          const active = permBase === item.mode;
                          const isDefault = defaultPermMode === item.mode;
                          const optionDisabled =
                            Boolean(permissionUpdating) || (permForced && item.mode !== "read-only");
                          return (
                            <button
                              key={item.mode}
                              type="button"
                              class={`perm-mode-option ${active ? "is-active" : ""}`}
                              disabled={optionDisabled}
                              onClick={() => {
                                setOpenPermMenuKey(undefined);
                                if (!active) {
                                  void onChangePermissionMode?.(item.mode);
                                }
                              }}
                            >
                              <span class="perm-mode-option-title">
                                <span class="perm-mode-option-head-left">
                                  <span>{item.title}</span>
                                  {isDefault ? (
                                    <span class="perm-default-badge">{uiText("新会话默认")}</span>
                                  ) : null}
                                </span>
                                {active ? <CheckIcon size={13} /> : null}
                              </span>
                              <span class="perm-mode-option-desc">{item.desc}</span>
                            </button>
                          );
                        })}

                        {!permForced && onSetDefaultPermissionMode ? (
                          <div class="perm-popover-default-row">
                            {permBase !== defaultPermMode ? (
                              <>
                                <span>{uiText("仅当前会话生效")}</span>
                                <button
                                  type="button"
                                  class="perm-popover-default-btn"
                                  disabled={Boolean(permissionUpdating)}
                                  onClick={() => {
                                    void onSetDefaultPermissionMode(permBase);
                                  }}
                                >
                                  {uiText("将「{0}」设为全局默认", permBaseLabel)}
                                </button>
                              </>
                            ) : (
                              <>
                                <span>{uiText("当前使用新会话默认权限")}</span>
                                {onOpenPermissionSettings && (
                                  <button type="button" class="perm-popover-default-btn" onClick={() => {
                                    setOpenPermMenuKey(undefined);
                                    onOpenPermissionSettings();
                                  }}>
                                    {uiText("更改默认权限")}
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        ) : null}

                        {(permissionState?.sessionRuleCount ?? 0) > 0 ? (
                          <div class="perm-popover-rules-row">
                            <span>{uiText("本会话已记住 {0} 项", permissionState!.sessionRuleCount)}</span>
                            <button
                              type="button"
                              class="btn-ghost-sm"
                              disabled={permDisabled}
                              onClick={() => {
                                setOpenPermMenuKey(undefined);
                                void onSend({ message: "/permission clear-rules" });
                              }}
                            >
                              {uiText("清空规则")}
                            </button>
                          </div>
                        ) : null}

                        {osSandbox ? (
                          <div class="perm-popover-sandbox-row">
                            <div class="perm-sandbox-info">
                              <span class="perm-sandbox-title">
                                <span>{uiText("OS 级真沙箱")}</span>
                                <span class={`perm-sandbox-status ${osSandbox.active ? "is-on" : ""}`}>
                                  {!osSandbox.supported
                                    ? uiText("仅 AST")
                                    : osSandbox.active
                                      ? uiText("已隔离")
                                      : uiText("未启用")}
                                </span>
                              </span>
                              <span class="perm-sandbox-sub">
                                {osSandbox.engineLabel}
                                {osSandbox.sessionAllowedDomains.length > 0
                                  ? ` · ${uiText("本会话放行 {0} 个域名", osSandbox.sessionAllowedDomains.length)}`
                                  : ""}
                              </span>
                            </div>
                            <div class="perm-sandbox-actions">
                              {osSandbox.supported && onChangeOsSandbox ? (
                                <button
                                  type="button"
                                  class="btn-ghost-sm"
                                  disabled={permDisabled}
                                  onClick={() => onChangeOsSandbox(osSandbox.active ? "off" : "on")}
                                >
                                  {osSandbox.active ? uiText("本会话关闭") : uiText("本会话开启")}
                                </button>
                              ) : null}
                              {onOpenSandboxSettings ? (
                                <button
                                  type="button"
                                  class="perm-popover-default-btn"
                                  onClick={() => {
                                    setOpenPermMenuKey(undefined);
                                    onOpenSandboxSettings();
                                  }}
                                >
                                  {uiText("配置")}
                                </button>
                              ) : null}
                            </div>
                          </div>
                        ) : null}

                        <div class="perm-popover-disclaimer">
                          {uiText("代码工具、命令与 Computer Use 统一受此四档控制；系统隐私权限仍由操作系统守护")}
                        </div>
                    </FloatingPopover>
                  </div>
                );
              })() : null}
            </div>

            <div class="composer-actions">
              {showPrismHud ? (
                <PrismComposerHud
                  latestTurnMetrics={latestTurnMetrics}
                  stats={stats}
                  quotas={quotas}
                  onOpenUsageAnalytics={onOpenUsageAnalytics}
                />
              ) : null}
              {(!emptyCentered || (stats?.contextUsage?.percent ?? 0) > 0 || (stats?.contextUsage?.tokens ?? 0) > 0) ? (
                <ContextMeter
                  sessionKey={sessionKey}
                  stats={stats}
                  latestTurnMetrics={latestTurnMetrics}
                  contextWindowFallback={model?.contextWindow}
                  isStreaming={isStreaming}
                  isCompacting={isCompacting}
                  onCompact={onCompact}
                  onHandoff={onHandoff}
                />
              ) : null}

              {(isStreaming || isGeneratingImage || isCompacting || hasQueuedMessages) ? (
                <button
                  type="button"
                  class="composer-circle-btn is-stop"
                  disabled={aborting}
                  onClick={() => void handleAbortClick()}
                  data-tooltip={aborting ? uiText("正在停止…") : stopLabel}
                  aria-label={aborting ? uiText("正在停止") : stopLabel}
                >
                  <StopIcon />
                </button>
              ) : null}

              {canSendFollowUp && canSend ? (
                <button
                  type="button"
                  class="composer-pill composer-queue-btn"
                  onClick={() => void handleSubmit("followUp").catch(() => {})}
                  data-tooltip={uiText("排队 · 本轮结束后发送（{0}）", queueShortcut)}
                  aria-label={uiText("排队发送")}
                  aria-keyshortcuts={macShortcuts ? "Meta+Enter" : "Control+Enter"}
                >
                  <QueueIcon size={15} />
                  <span>{uiText("排队")}</span>
                </button>
              ) : null}

              {(!isGeneratingImage && !isCompacting && (!isStreaming || canSend)) ? (
                <button
                  type="button"
                  class={`composer-circle-btn ${canSend ? "is-send" : "is-idle"}`}
                  disabled={!canSend}
                  onClick={() => void handleSubmit().catch(() => {})}
                  data-tooltip={canSendFollowUp ? uiText("插入本轮（Enter）") : uiText("发送 (Enter)")}
                  aria-label={canSendFollowUp ? uiText("插入本轮") : uiText("发送消息")}
                  aria-keyshortcuts="Enter"
                >
                  <SendIcon />
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <p id={keyboardHintId} class="composer-keyboard-hint">
          <span><kbd>Enter</kbd> {canSendFollowUp ? uiText("插入本轮") : uiText("发送")}</span>
          {canSendFollowUp ? <span><kbd>{queueShortcut}</kbd> {uiText("排队")}</span> : null}
          <span><kbd>Shift</kbd> + <kbd>Enter</kbd>{uiText(" 换行")}</span>
        </p>

        {belowWidgets.map((w) => (
          <div key={w.widgetKey} class="ext-widget-box">
            {w.widgetLines.join("\n")}
          </div>
        ))}
      </div>
      {pendingTextPreview ? (
        <TextAttachmentModal
          candidate={pendingTextPreview}
          usedChars={usedTextChars}
          usedFiles={textAttachments.length}
          onClose={() => setPendingTextPreview(null)}
          onConfirm={(confirmed) => {
            drafts.update(sessionKey, { textAttachments: [
              ...drafts.get(sessionKey).textAttachments,
              { ...confirmed, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }
            ] });
            setPendingTextPreview(null);
          }}
        />
      ) : null}
    </div>
  );
}
