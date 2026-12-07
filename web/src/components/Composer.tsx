import { serverText, uiText } from "../lib/i18n";
import { render, type ComponentChildren, type RefObject } from "preact";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { AGENT_COMMAND, EXPORT_COMMAND, GOAL_COMMAND, GRILL_ME_COMMAND, IMAGE_COMMAND, PLAN_COMMAND, REVIEW_COMMAND, TEAM_COMMAND } from "@shared/prompt-invocations";
import { supportsPiToolGuard } from "@shared/provider-capabilities";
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
  RegisteredProject,
  SafeCommandInfo,
  SafeModelInfo,
  SafeSessionStats,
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
import { readStreamingSendMode, writeStreamingSendMode, type StreamingSendMode } from "../lib/streaming-send-mode";
import { fillPromptEditor, readPromptEditor, readPromptSelection, selectPromptEditor } from "../lib/composer-editor-dom";
import { findProjectFiles, previewTextAttachment } from "../lib/api";
import { toolPath } from "@shared/workspace-path";
import { ContextMeter } from "./ContextMeter";
import { ModelControlPicker } from "./Dropdown";
import { ExtensionDialogBanner } from "./ExtensionDialogBanner";
import { PromptTag } from "./PromptTag";
import { TextAttachmentModal } from "./TextAttachmentModal";
import { ArrowDownIcon, BoltIcon, CheckIcon, CloseIcon, ExpandIcon, FileCodeIcon, ImageIcon, PlusIcon, SendIcon, ShieldIcon, SlashIcon, SparklesIcon, StopIcon, WandIcon } from "./Icons";
import type { LightboxImageItem } from "../lib/image-lightbox";
import "../styles/composer.css";

interface ComposerProps {
  project?: RegisteredProject;
  cwd?: string;
  sessionFile?: string;
  sessionKey: string;
  isStreaming: boolean;
  isGeneratingImage?: boolean;
  isCompacting: boolean;
  supportsImages: boolean;
  model?: SafeModelInfo;
  availableModels: SafeModelInfo[];
  enabledModels?: string[];
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[];
  permissionState?: SessionPermissionState;
  permissionUpdating?: boolean;
  updatingContextWindow?: boolean;
  stats?: SafeSessionStats;
  latestTurnMetrics?: TurnMetrics;
  commands: SafeCommandInfo[];
  queue: SessionQueueState;
  widgets: ExtensionWidget[];
  pendingDialogs: ExtensionDialogRequest[];
  externalDraftInjection?: { sessionKey: string; text: string; images?: ImageContent[]; seq: number; append?: boolean } | null;
  disabled: boolean;
  onSend: (params: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp" | "interrupt";
  }) => Promise<void>;
  onAbort: () => Promise<{ messages: string[]; images?: ImageContent[] }>;
  onPromoteFollowUp: (id: string) => Promise<void>;
  onUpdateFollowUp?: (id: string, message: string) => Promise<void>;
  onReorderFollowUps?: (orderedIds: string[]) => Promise<void>;
  onDeleteFollowUp?: (id: string) => Promise<void>;
  onRespondDialog: (dialogId: string, response: ExtensionDialogResponsePayload) => Promise<void>;
  onChangeModel: (provider: string, modelId: string) => void;
  onChangeThinking: (level: ThinkingLevel) => void;
  onChangePermissionMode?: (mode: SessionPermissionMode) => Promise<void> | void;
  onChangeContextWindow: (provider: string, modelId: string, contextWindow: number | null) => void;
  onCompact: () => Promise<void>;
  onOpenModelSettings: () => void;
  onOpenOnboarding?: () => void;
  onPreviewImages?: (items: LightboxImageItem[], startIndex: number) => void;
  planBanner?: ComponentChildren;
  goalBanner?: ComponentChildren;
  sessionUserPrompts?: readonly string[];
  emptyCentered?: boolean;
}

export function Composer(props: ComposerProps) {
  const drafts = useComposerDrafts(true);
  if (props.project) drafts.bindFile(props.sessionKey, props.project.projectId, props.sessionFile);
  const editorRef = useRef<HTMLDivElement>(null);
  const [streamingMode, setStreamingMode] = useState<StreamingSendMode>(() => readStreamingSendMode());
  const toggleStreamingMode = useCallback(() => {
    setStreamingMode((prev) => {
      const next: StreamingSendMode = prev === "followUp" ? "interrupt" : "followUp";
      writeStreamingSendMode(next);
      return next;
    });
  }, []);
  const injection = props.externalDraftInjection;
  const skills = useMemo(() => new Set(props.commands.filter(command => command.source === "skill" && command.name.startsWith("skill:"))
    .map(command => command.name.slice("skill:".length))), [props.commands]);

  useLayoutEffect(() => {
    if (!injection) return;
    const current = drafts.get(injection.sessionKey).prompt;
    const incoming = recognizePromptTags(injection.text ? [injection.text] : [], injection.text.length, skills).prompt;
    const prompt = injection.append ? joinDraftPrompts(current, incoming) : incoming;
    drafts.update(injection.sessionKey, {
      prompt,
      ...(injection.images ? { images: injection.images } : {})
    });
    if (injection.sessionKey === props.sessionKey) {
      const editor = editorRef.current;
      requestAnimationFrame(() => {
        if (!editor?.isConnected || editor !== editorRef.current || !editor.isContentEditable) return;
        const end = editorPromptText(prompt).length;
        selectPromptEditor(editor, { start: end, end });
      });
    }
  }, [injection]);

  return (
    <SessionComposer
      key={props.sessionKey}
      {...props}
      drafts={drafts}
      skills={skills}
      editorRef={editorRef}
      streamingMode={streamingMode}
      onToggleStreamingMode={toggleStreamingMode}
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
  model,
  availableModels,
  enabledModels,
  thinkingLevel,
  availableThinkingLevels,
  permissionState,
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
  onUpdateFollowUp,
  onReorderFollowUps,
  onDeleteFollowUp,
  onRespondDialog,
  onChangeModel,
  onChangeThinking,
  onChangePermissionMode,
  onChangeContextWindow,
  onCompact,
  onOpenModelSettings,
  onOpenOnboarding,
  onPreviewImages,
  planBanner,
  goalBanner,
  sessionUserPrompts = [],
  emptyCentered = false,
  streamingMode,
  onToggleStreamingMode
}: ComposerProps & {
  drafts: ComposerDrafts;
  skills: ReadonlySet<string>;
  editorRef: RefObject<HTMLDivElement>;
  streamingMode: StreamingSendMode;
  onToggleStreamingMode: () => void;
}) {
  const { prompt, images, sending, reading, attachmentNotice } = drafts.get(sessionKey);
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
    const match = /(?:^|\s)@([^\s@]+)$/.exec(editorText.slice(0, cursorPos));
    if (!match) return null;
    const token = match[1]!;
    const range = /(:\d+(?:-\d+)?)$/.exec(token)?.[0] ?? "";
    const query = range ? token.slice(0, -range.length) : token;
    return query ? { start: cursorPos - token.length - 1, end: cursorPos, query, range } : null;
  }, [editorText, cursorPos]);
  const triggerKey = fileMatch ? "file:" + fileMatch.start + ":" + fileMatch.query + fileMatch.range :
    slashMatch ? slashMatch.start + ":" + slashMatch.query : null;
  const [fileOptions, setFileOptions] = useState<{ key: string; items: { name: string; description: string; source: string }[] }>();
  useEffect(() => {
    if (!fileMatch || !project || !triggerKey || dismissedTriggerKey === triggerKey) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const perFolder = await Promise.all(project.folders.map(async f => {
          const { entries } = await findProjectFiles(project.projectId, f.folderId, fileMatch.query, false, controller.signal);
          return entries.slice(0, 12).map(e => ({ name: (f.path === cwd ? e.relPath : toolPath(f.path, e.relPath)) + fileMatch.range,
            description: f.name, source: f.folderId }));
        }));
        if (!controller.signal.aborted) setFileOptions({ key: triggerKey, items: perFolder.flat().slice(0, 16) });
      } catch { /* Keep editing when the workspace is temporarily unavailable. */ }
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [triggerKey, dismissedTriggerKey, project?.projectId, project?.folders, cwd]);

  useEffect(() => {
    if (!triggerKey) {
      setDismissedTriggerKey(null);
    }
  }, [triggerKey]);

  const toolGuardSupported = supportsPiToolGuard(model?.provider);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const addMenuWrapRef = useRef<HTMLDivElement>(null);
  const [permMenuOpen, setPermMenuOpen] = useState(false);
  const permWrapRef = useRef<HTMLDivElement>(null);
  const textFileInputRef = useRef<HTMLInputElement>(null);
  const [textAttachments, setTextAttachments] = useState<Array<TextAttachmentPreviewResponse & { id: string }>>([]);
  const [pendingTextPreview, setPendingTextPreview] = useState<TextAttachmentPreviewResponse | null>(null);
  const [textAttachmentBusy, setTextAttachmentBusy] = useState(false);
  const [dragOverBox, setDragOverBox] = useState(false);
  const [editingQueueId, setEditingQueueId] = useState<string | null>(null);
  const [editingQueueText, setEditingQueueText] = useState("");
  const [queueOpBusy, setQueueOpBusy] = useState(false);

  const usedTextChars = useMemo(
    () => textAttachments.reduce((acc, item) => acc + item.charCount, 0),
    [textAttachments]
  );

  const openTextFileForPreview = async (file: File) => {
    if (textAttachmentBusy) return;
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
    setTextAttachmentBusy(true);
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
      setTextAttachmentBusy(false);
    }
  };

  useEffect(() => {
    setPermMenuOpen(false);
    setAddMenuOpen(false);
  }, [sessionKey, disabled, toolGuardSupported]);

  useEffect(() => {
    if (!addMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (addMenuWrapRef.current && !addMenuWrapRef.current.contains(e.target as Node)) {
        setAddMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAddMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onEsc);
    };
  }, [addMenuOpen]);

  useEffect(() => {
    if (!permMenuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (permWrapRef.current && !permWrapRef.current.contains(e.target as Node)) {
        setPermMenuOpen(false);
      }
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPermMenuOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onEsc);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onEsc);
    };
  }, [permMenuOpen]);

  const effectiveCommands = useMemo(() => {
    const base = [...commands];
    if (!base.some((c) => c.name === "fork")) {
      base.push({ name: "fork", description: uiText("从最近提问新建独立分叉会话"), source: "extension" });
    }
    if (!base.some((c) => c.name === "tree")) {
      base.push({ name: "tree", description: uiText("打开会话分支树并切换历史叶节点"), source: "extension" });
    }
    if (!base.some((c) => c.name === "permission")) {
      base.push({ name: "permission", description: uiText("切换或查看工具权限模式（read-only / ask-risky / standard）"), source: "extension" });
    }
    return base;
  }, [commands]);
  const filteredCommands = useMemo(() => {
    if (fileMatch) return dismissedTriggerKey !== triggerKey && fileOptions?.key === triggerKey ? fileOptions.items : [];
    if (!slashMatch || (triggerKey && dismissedTriggerKey === triggerKey)) {
      return [];
    }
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
      .slice(0, 12);
  }, [effectiveCommands, slashMatch, triggerKey, dismissedTriggerKey, fileMatch, fileOptions, toolGuardSupported]);

  useEffect(() => {
    if (selectedCmdIdx >= filteredCommands.length) {
      setSelectedCmdIdx(0);
    }
    menuRef.current?.children[selectedCmdIdx]?.scrollIntoView({ block: "nearest" });
  }, [filteredCommands.length, selectedCmdIdx]);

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
      const reference = "@" + (/\s/.test(cmdName) ? JSON.stringify(cmdName) : cmdName) + " ";
      replaceDraftAndFocus(replacePrompt(prompt, fileMatch, reference), fileMatch.start + reference.length);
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
  const handleSubmit = async () => {
    if (!canSend || composition.current) return;
    history.current = { undo: [], redo: [], group: undefined };
    historyStateRef.current = INITIAL_PROMPT_HISTORY_STATE;
    selection.current = { start: 0, end: 0 };
    setCursorPos(0);
    setDismissedTriggerKey(null);
    const trimmedMsg = promptMessage(drafts.get(sessionKey).prompt).trim();
    const isImmediateLocalSlash =
      /^\/(?:goal\s+(?:stop|cancel|status|_preserve)|plan\s+(?:stop|cancel|status|approve(?:\s+.*)?))\s*$/i.test(trimmedMsg) ||
      (/^\/export(?=\s|$)/i.test(trimmedMsg) && /(?:^|\s)--raw(?=\s|$)/.test(trimmedMsg));
    const supportsStreamingMode =
      !isImmediateLocalSlash &&
      (draft.skill || draft.grillMe || draft.goal || draft.plan || draft.review || draft.exportMode || draft.agent || draft.team || !trimmedMsg.startsWith("/"));
    const currentTextAttachments = [...textAttachments];
    const attachmentSuffix = currentTextAttachments
      .map((att) => {
        const backtickRuns = att.sanitized.match(/`+/g);
        const maxRun = backtickRuns ? Math.max(...backtickRuns.map((m) => m.length)) : 0;
        const fence = "`".repeat(Math.max(3, maxRun + 1));
        return `\n\n[外部文本附件: ${att.fileName}]\n${fence}text\n${att.sanitized}\n${fence}`;
      })
      .join("");
    await drafts.send(sessionKey, async (message, attached) => {
      const finalMessage = attachmentSuffix ? `${message}${attachmentSuffix}`.trim() : message;
      await onSend({
        message: finalMessage,
        images: attached.length > 0 ? attached : undefined,
        streamingBehavior: isStreaming && supportsStreamingMode ? streamingMode : undefined
      });
      if (currentTextAttachments.length > 0) {
        setTextAttachments([]);
      }
      if (trimmedMsg && !INTERNAL_CONTROL_PROMPT_RE.test(trimmedMsg)) {
        try {
          if (typeof window !== "undefined") {
            setStoredHistory(appendStoredPromptHistory(trimmedMsg, window.localStorage));
          }
        } catch {
          // Ignore browser storage access restrictions.
        }
      }
    }, currentTextAttachments.length > 0);
  };

  const handleAbortClick = async () => {
    if (aborting) return;
    setAborting(true);
    const editor = editorRef.current;
    try {
      const { messages, images: restoredImages } = await onAbort();
      if (restoredImages?.length) {
        drafts.update(sessionKey, { images: [...drafts.get(sessionKey).images, ...restoredImages] });
      }
      const text = messages.filter(Boolean).join("\n");
      if (text) {
        const returned = recognizePromptTags([text], text.length, skills).prompt;
        const next = joinDraftPrompts(drafts.get(sessionKey).prompt, returned);
        if (editor === editorRef.current) replaceDraftAndFocus(next, editorPromptText(next).length);
        else drafts.update(sessionKey, { prompt: next });
      }
    } finally {
      setAborting(false);
    }
  };

  const handleEnter = () => {
    const chosen = filteredCommands[selectedCmdIdx] ?? filteredCommands[0];
    if (chosen && (fileMatch || (slashMatch && chosen.name.toLowerCase() !== slashMatch.query.toLowerCase()))) selectSuggestion(chosen.name);
    else void handleSubmit().catch(() => {});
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

    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) insertEditorText("\n");
      else handleEnter();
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
  const canSend = !disabled && !isGeneratingImage && !reading && !sending && !modelMismatch && canSubmitPrompt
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
                ? uiText("描述任务，或输入 / 查找命令…")
                : uiText("描述你想完成的任务…");
  const attachmentStatus = modelMismatch
    ? uiText("当前模型不支持已添加的图片。请切换模型或移除图片后发送。")
    : attachmentNotice || (reading ? uiText("正在读取图片…") : "");
  const hasQueuedMessages = queue.steering.length > 0 || queue.followUp.length > 0;
  const stopLabel = isStreaming || isGeneratingImage ? uiText("停止生成") : uiText("撤回队列到输入框");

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
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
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
      <ExtensionDialogBanner dialogs={pendingDialogs} onRespond={onRespondDialog} />

      <div class="composer-inner">
        {aboveWidgets.map((w) => (
          <div key={w.widgetKey} class="ext-widget-box">
            {w.widgetLines.join("\n")}
          </div>
        ))}

        {hasQueuedMessages ? (
          <div class="queue-strip" aria-label={uiText("消息队列")} role="region">
            {queue.steering.length > 0 ? (
              <p class="queue-steering" data-tooltip={queue.steering.join("\n")}>
                {uiText("等待引导 ({0})", queue.steering.length)} · {queue.steering.join(" · ")}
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
                  <div class="queue-strip-head">
                    <p style={{ margin: 0 }}>{uiText("排队追问 ({0})", queue.followUp.length)}</p>
                    {hostIds.length > 0 ? (
                      <span class="queue-strip-caption">{uiText("宿主待投递队列（尚未进入 Pi，支持行内编辑/重排/删除）")}</span>
                    ) : null}
                  </div>
                  <ul class="queue-follow-ups" role="list">
                    {queue.followUp.map((message, index) => {
                      const id = queue.followUpIds?.[index];
                      const hostPos = id ? hostIds.indexOf(id) : -1;
                      const failed = Boolean(id && queue.failedFollowUpIds?.includes(id));
                      const text = message || uiText("[图片]");
                      const isEditing = Boolean(id && editingQueueId === id);
                      return (
                        <li key={id ?? index}>
                          {isEditing && id ? (
                            <form
                              class="queue-edit-row"
                              onSubmit={(e) => {
                                e.preventDefault();
                                if (!onUpdateFollowUp || queueOpBusy) return;
                                setQueueOpBusy(true);
                                void onUpdateFollowUp(id, editingQueueText)
                                  .then(() => setEditingQueueId(null))
                                  .finally(() => setQueueOpBusy(false));
                              }}
                            >
                              <input
                                type="text"
                                class="queue-edit-input"
                                value={editingQueueText}
                                disabled={queueOpBusy}
                                onInput={(e) => setEditingQueueText((e.target as HTMLInputElement).value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    e.preventDefault();
                                    setEditingQueueId(null);
                                  }
                                }}
                              />
                              <button type="submit" class="queue-action-btn" disabled={queueOpBusy || !editingQueueText.trim()}>
                                {uiText("保存")}
                              </button>
                              <button type="button" class="queue-action-btn" disabled={queueOpBusy} onClick={() => setEditingQueueId(null)}>
                                {uiText("取消")}
                              </button>
                            </form>
                          ) : (
                            <>
                              <span class="queue-prompt-preview" data-tooltip={text}>{text}</span>
                              {id ? (
                                <div class="queue-item-actions">
                                  {onReorderFollowUps && hostIds.length > 1 ? (
                                    <>
                                      <button
                                        type="button"
                                        class="queue-action-btn"
                                        disabled={disabled || aborting || queueOpBusy || hostPos <= 0}
                                        aria-label={uiText("上移排队消息")}
                                        data-tooltip={uiText("上移")}
                                        onClick={() => void moveHostItem(id, -1)}
                                      >
                                        ↑
                                      </button>
                                      <button
                                        type="button"
                                        class="queue-action-btn"
                                        disabled={disabled || aborting || queueOpBusy || hostPos >= hostIds.length - 1}
                                        aria-label={uiText("下移排队消息")}
                                        data-tooltip={uiText("下移")}
                                        onClick={() => void moveHostItem(id, 1)}
                                      >
                                        ↓
                                      </button>
                                    </>
                                  ) : null}
                                  {onUpdateFollowUp ? (
                                    <button
                                      type="button"
                                      class="queue-action-btn"
                                      disabled={disabled || aborting || queueOpBusy}
                                      aria-label={uiText("编辑排队消息")}
                                      data-tooltip={uiText("编辑")}
                                      onClick={() => {
                                        setEditingQueueId(id);
                                        setEditingQueueText(message);
                                      }}
                                    >
                                      {uiText("编辑")}
                                    </button>
                                  ) : null}
                                  <button class="queue-promote-btn" type="button"
                                    disabled={disabled || aborting || Boolean(promotingFollowUp) || queueOpBusy}
                                    aria-label={uiText(failed ? "重试追问 {0}" : "引导追问 {0}", index + 1)}
                                    data-tooltip={uiText(failed ? "这条追问尚未送达，点击重试" : "在当前工具调用结束后引导模型")}
                                    onClick={async () => {
                                      setPromotingFollowUp(id);
                                      try {
                                        await onPromoteFollowUp(id);
                                      } finally {
                                        setPromotingFollowUp(undefined);
                                      }
                                    }}>
                                    {uiText(promotingFollowUp === id ? "发送中…" : failed ? "重试" : "引导")}
                                  </button>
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
                                      ×
                                    </button>
                                  ) : null}
                                </div>
                              ) : (
                                <span class="queue-native-tag">{uiText("Pi 内部队列")}</span>
                              )}
                            </>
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

        {filteredCommands.length > 0 ? (
          <div ref={menuRef} id={commandsId} class="command-menu" role="listbox" aria-label={uiText(fileMatch ? "项目文件引用" : "可用斜杠命令与技能")}>
            {filteredCommands.map((cmd, idx) => (
              <button
                key={cmd.name}
                type="button"
                role="option"
                id={`${commandsId}-${idx}`}
                tabIndex={-1}
                aria-selected={idx === selectedCmdIdx}
                class={`command-option ${idx === selectedCmdIdx ? "selected" : ""}`}
                onClick={() => selectSuggestion(cmd.name)}
              >
                <span class="command-option-name">{fileMatch ? "@" : "/"}{cmd.name}</span>
                <span class="command-option-desc">{cmd.description || cmd.source}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div
          class={`composer-box${dragOverBox ? " is-drag-over" : ""}`}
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
                const mention = parsed.mention || (parsed.relPath ? `@${parsed.relPath}` : "");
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
                    onClick={() => setTextAttachments((prev) => prev.filter((item) => item.id !== att.id))}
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
                else handleEnter();
              } else {
                selection.current = currentSelection();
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

                {addMenuOpen ? (
                  <div class="composer-add-menu" role="menu" aria-label={uiText("添加附件或工具")}>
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
                      disabled={disabled || textAttachmentBusy}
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
                  </div>
                ) : null}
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
                  model={model}
                  availableModels={availableModels}
                  enabledModels={enabledModels}
                  thinkingLevel={thinkingLevel}
                  availableThinkingLevels={availableThinkingLevels}
                  isStreaming={isStreaming}
                  disabled={disabled}
                  updatingContextWindow={updatingContextWindow}
                  direction={emptyCentered ? "down" : "up"}
                  onSelectModel={onChangeModel}
                  onSelectThinking={onChangeThinking}
                  onChangeContextWindow={onChangeContextWindow}
                  onOpenModelSettings={onOpenModelSettings}
                />
              )}

              {toolGuardSupported ? (() => {
                const permBase: SessionPermissionMode = permissionState?.baseMode ?? "standard";
                const permLocks = permissionState?.locks ?? [];
                const permForced = Boolean(permissionState?.forced);
                const effectiveRo = Boolean(permissionState?.effectiveReadOnly);
                const permLabel = effectiveRo && permBase !== "read-only"
                  ? uiText("只读锁")
                  : permBase === "read-only"
                    ? uiText("只读")
                    : permBase === "ask-risky"
                      ? uiText("高危确认")
                      : uiText("标准");
                const capsuleClass = effectiveRo || permBase === "read-only"
                  ? "composer-pill perm-capsule-btn is-read-only"
                  : permBase === "ask-risky"
                    ? "composer-pill perm-capsule-btn is-ask-risky"
                    : "composer-pill perm-capsule-btn";
                const permDisabled = disabled || isStreaming || permissionUpdating || !onChangePermissionMode;
                const modeOptions: Array<{ mode: SessionPermissionMode; title: string; desc: string }> = [
                  {
                    mode: "read-only",
                    title: uiText("只读 (read-only)"),
                    desc: uiText("仅允许 read/grep/find/ls 等只读工具，拦截写入与命令执行")
                  },
                  {
                    mode: "ask-risky",
                    title: uiText("高危确认 (ask-risky)"),
                    desc: uiText("项目内常规编辑放行；高危命令、越界写入或敏感文件需 60s 内确认")
                  },
                  {
                    mode: "standard",
                    title: uiText("标准 (standard)"),
                    desc: uiText("允许当前模型已启用的全部工具直接执行")
                  }
                ];

                return (
                  <div class="perm-capsule-wrap" ref={permWrapRef}>
                    <button
                      type="button"
                      class={capsuleClass}
                      disabled={permDisabled}
                      aria-expanded={permMenuOpen}
                      aria-haspopup="dialog"
                      onClick={() => setPermMenuOpen((open) => !open)}
                      data-tooltip={uiText("会话权限模式（点击切换：只读 / 高危确认 / 标准）")}
                    >
                      <ShieldIcon size={13} />
                      <span>{permLabel}</span>
                      {permLocks.length > 0 || (permissionState?.sessionRuleCount ?? 0) > 0 ? (
                        <span class="perm-lock-dot" aria-hidden="true" />
                      ) : null}
                    </button>

                    {permMenuOpen ? (
                      <div class="perm-popover" role="dialog" aria-label={uiText("会话权限模式")}>
                        <div class="perm-popover-head">
                          <span>{uiText("工具权限护栏")}</span>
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
                          const optionDisabled =
                            Boolean(permissionUpdating) || (permForced && item.mode !== "read-only");
                          return (
                            <button
                              key={item.mode}
                              type="button"
                              class={`perm-mode-option ${active ? "is-active" : ""}`}
                              disabled={optionDisabled}
                              onClick={() => {
                                setPermMenuOpen(false);
                                if (!active) {
                                  void onChangePermissionMode?.(item.mode);
                                }
                              }}
                            >
                              <span class="perm-mode-option-title">
                                <span>{item.title}</span>
                                {active ? <CheckIcon size={13} /> : null}
                              </span>
                              <span class="perm-mode-option-desc">{item.desc}</span>
                            </button>
                          );
                        })}

                        {(permissionState?.sessionRuleCount ?? 0) > 0 ? (
                          <div class="perm-popover-rules-row">
                            <span>{uiText("本会话已记住 {0} 项", permissionState!.sessionRuleCount)}</span>
                            <button
                              type="button"
                              class="btn-ghost-sm"
                              disabled={permDisabled}
                              onClick={() => {
                                setPermMenuOpen(false);
                                void onSend({ message: "/permission clear-rules" });
                              }}
                            >
                              {uiText("清空规则")}
                            </button>
                          </div>
                        ) : null}

                        <div class="perm-popover-disclaimer">
                          {uiText("基于 Pi 工具拦截与路径校验，并非操作系统级沙箱")}
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })() : null}
            </div>

            <div class="composer-actions">
              {isStreaming ? (
                <button
                  type="button"
                  class={`composer-pill queue-mode-pill${streamingMode === "interrupt" ? " is-immediate" : ""}`}
                  onClick={onToggleStreamingMode}
                  data-tooltip={
                    streamingMode === "interrupt"
                      ? uiText("当前：立即发送（中止当前生成并立刻发送）。点击切换为「排队追问」")
                      : uiText("当前：排队追问（等本轮完成后自动发送）。点击切换为「立即发送」")
                  }
                  aria-label={streamingMode === "interrupt" ? uiText("立即发送") : uiText("排队追问")}
                >
                  {streamingMode === "interrupt" ? <BoltIcon /> : <ArrowDownIcon />}
                  <span>{streamingMode === "interrupt" ? uiText("立即发送") : uiText("排队追问")}</span>
                </button>
              ) : null}

              {(!emptyCentered || (stats?.contextUsage?.percent ?? 0) > 0 || (stats?.contextUsage?.tokens ?? 0) > 0) ? (
                <ContextMeter
                  stats={stats}
                  latestTurnMetrics={latestTurnMetrics}
                  contextWindowFallback={model?.contextWindow}
                  isStreaming={isStreaming}
                  isCompacting={isCompacting}
                  onCompact={onCompact}
                />
              ) : null}

              {(isStreaming || isGeneratingImage || hasQueuedMessages) ? (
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

              {(!isGeneratingImage && (!isStreaming || canSend)) ? (
                <button
                  type="button"
                  class={`composer-circle-btn ${canSend ? "is-send" : "is-idle"}`}
                  disabled={!canSend}
                  onClick={() => void handleSubmit().catch(() => {})}
                  data-tooltip={isStreaming ? (streamingMode === "interrupt" ? uiText("中止当前生成并立即发送") : uiText("加入追问队列")) : uiText("发送 (Enter)")}
                  aria-label={isStreaming ? (streamingMode === "interrupt" ? uiText("中止当前生成并立即发送") : uiText("加入追问队列")) : uiText("发送消息")}
                >
                  <SendIcon />
                </button>
              ) : null}
            </div>
          </div>
        </div>

        <p id={keyboardHintId} class="composer-keyboard-hint">
          <span><kbd>Enter</kbd>{uiText(" 发送")}</span>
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
            setTextAttachments((prev) => [
              ...prev,
              { ...confirmed, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }
            ]);
            setPendingTextPreview(null);
          }}
        />
      ) : null}
    </div>
  );
}
