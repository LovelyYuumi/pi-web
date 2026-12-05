import { uiText } from "../lib/i18n";
import { render, type ComponentChildren, type RefObject } from "preact";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { AGENT_COMMAND, EXPORT_COMMAND, GOAL_COMMAND, GRILL_ME_COMMAND, IMAGE_COMMAND, TEAM_COMMAND } from "@shared/prompt-invocations";
import type {
  ExtensionDialogRequest,
  ExtensionDialogResponsePayload,
  ExtensionWidget,
  ImageContent,
  RegisteredProject,
  SafeCommandInfo,
  SafeModelInfo,
  SafeSessionStats,
  SessionQueueState,
  ThinkingLevel,
  TurnMetrics
} from "@shared/types";
import {
  applySlashCommand, describePrompt, detectTuiOnlyCommand, editorPromptText, findSlashTrigger, insertPromptTag,
  promptCommand, promptMessage, recognizePromptTags, replacePrompt, slicePrompt,
  type ComposerPrompt, type ComposerTag, type PromptRange
} from "../lib/commands";
import { type ComposerDrafts, joinDraftPrompts, useComposerDrafts } from "../lib/composer-drafts";
import { readStreamingSendMode, writeStreamingSendMode, type StreamingSendMode } from "../lib/streaming-send-mode";
import { fillPromptEditor, readPromptEditor, readPromptSelection, selectPromptEditor } from "../lib/composer-editor-dom";
import { findProjectFiles } from "../lib/api";
import { toolPath } from "@shared/workspace-path";
import { ContextMeter } from "./ContextMeter";
import { ModelControlPicker } from "./Dropdown";
import { ExtensionDialogBanner } from "./ExtensionDialogBanner";
import { PromptTag } from "./PromptTag";
import { ArrowDownIcon, BoltIcon, CloseIcon, ExpandIcon, ImageIcon, SendIcon, SlashIcon, StopIcon, WandIcon } from "./Icons";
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
  updatingContextWindow?: boolean;
  stats?: SafeSessionStats;
  latestTurnMetrics?: TurnMetrics;
  commands: SafeCommandInfo[];
  queue: SessionQueueState;
  widgets: ExtensionWidget[];
  pendingDialogs: ExtensionDialogRequest[];
  externalDraftInjection?: { sessionKey: string; text: string; seq: number; append?: boolean } | null;
  disabled: boolean;
  onSend: (params: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp" | "interrupt";
  }) => Promise<void>;
  onAbort: () => Promise<{ messages: string[]; images?: ImageContent[] }>;
  onPromoteFollowUp: (id: string) => Promise<void>;
  onRespondDialog: (dialogId: string, response: ExtensionDialogResponsePayload) => Promise<void>;
  onChangeModel: (provider: string, modelId: string) => void;
  onChangeThinking: (level: ThinkingLevel) => void;
  onChangeContextWindow: (provider: string, modelId: string, contextWindow: number | null) => void;
  onCompact: () => Promise<void>;
  onOpenModelSettings: () => void;
  onPreviewImages?: (items: LightboxImageItem[], startIndex: number) => void;
  goalBanner?: ComponentChildren;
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
    drafts.update(injection.sessionKey, { prompt });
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
  onRespondDialog,
  onChangeModel,
  onChangeThinking,
  onChangeContextWindow,
  onCompact,
  onOpenModelSettings,
  onPreviewImages,
  goalBanner,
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

  const filteredCommands = useMemo(() => {
    if (fileMatch) return dismissedTriggerKey !== triggerKey && fileOptions?.key === triggerKey ? fileOptions.items : [];
    if (!slashMatch || (triggerKey && dismissedTriggerKey === triggerKey)) {
      return [];
    }
    const q = slashMatch.query.toLowerCase();
    return commands
      .filter((c) => {
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) ||
          (c.description ? c.description.toLowerCase().includes(q) : false)
        );
      })
      .slice(0, 12);
  }, [commands, slashMatch, triggerKey, dismissedTriggerKey, fileMatch, fileOptions]);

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

  const savePrompt = (next: ComposerPrompt, range: PromptRange, focus = false) => {
    selection.current = range;
    setCursorPos(!composition.current && range.start === range.end ? range.start : null);
    setDismissedTriggerKey(null);
    setSelectedCmdIdx(0);
    if (focus && next !== renderedPrompt.current) restoreSelection.current = range;
    else if (focus && editorRef.current) selectPromptEditor(editorRef.current, range);
    drafts.update(sessionKey, { prompt: next });
  };

  const replaceDraftAndFocus = (next: ComposerPrompt, caret: number) => {
    rememberEdit(snapshot(), caret);
    savePrompt(next, { start: caret, end: caret }, true);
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
    const exportCmd = `/${cmdName}` === EXPORT_COMMAND;
    const agentCmd = `/${cmdName}` === AGENT_COMMAND;
    const teamCmd = `/${cmdName}` === TEAM_COMMAND;
    const skill = cmdName.startsWith("skill:") ? cmdName.slice("skill:".length) : undefined;
    if (image || grillMe || goal || exportCmd || agentCmd || teamCmd || (skill && skills.has(skill))) {
      const next = insertPromptTag(
        prompt,
        slashMatch,
        image
          ? { kind: "image" }
          : grillMe
            ? { kind: "grill-me" }
            : goal
              ? { kind: "goal" }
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
    selection.current = { start: 0, end: 0 };
    setCursorPos(0);
    setDismissedTriggerKey(null);
    const trimmedMsg = promptMessage(drafts.get(sessionKey).prompt).trim();
    const isImmediateLocalSlash =
      /^\/goal\s+(?:stop|cancel|status|_preserve)\s*$/i.test(trimmedMsg) ||
      (/^\/export(?=\s|$)/i.test(trimmedMsg) && /(?:^|\s)--raw(?=\s|$)/.test(trimmedMsg));
    const supportsStreamingMode =
      !isImmediateLocalSlash &&
      (draft.skill || draft.grillMe || draft.goal || draft.exportMode || draft.agent || draft.team || !trimmedMsg.startsWith("/"));
    await drafts.send(sessionKey, (message, attached) =>
      onSend({
        message,
        images: attached.length > 0 ? attached : undefined,
        streamingBehavior: isStreaming && supportsStreamingMode ? streamingMode : undefined
      })
    );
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
    && (draft.image || Boolean(draft.grillMe || draft.goal || draft.exportMode || draft.skill || draft.body.trim()) || images.length > 0);
  const placeholder = draft.image
    ? uiText("描述想生成的图片…")
    : draft.grillMe
      ? uiText("描述你想澄清的需求或直接发送开始访谈…")
      : draft.goal
        ? uiText("描述希望自主推进并验收的目标（可选 --max-rounds N）…")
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

  return (
    <div class="composer-dock">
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
            {queue.followUp.length > 0 ? (
              <>
                <p>{uiText("排队追问 ({0})", queue.followUp.length)}</p>
                <ul class="queue-follow-ups" role="list">
                  {queue.followUp.map((message, index) => {
                    const id = queue.followUpIds?.[index];
                    const failed = Boolean(id && queue.failedFollowUpIds?.includes(id));
                    const text = message || uiText("[图片]");
                    return (
                      <li key={id ?? index}>
                        <span class="queue-prompt-preview" data-tooltip={text}>{text}</span>
                        {id ? (
                          <button class="queue-promote-btn" type="button"
                            disabled={disabled || aborting || Boolean(promotingFollowUp)}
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
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : null}
          </div>
        ) : null}

        {tuiOnlyCmd ? (
          <div class="composer-hint-banner">{uiText("提示：")}<code>/{tuiOnlyCmd}</code>{uiText(" 是 Pi 终端（TUI）内置交互命令，无法通过 RPC 执行；请使用下方控件或在终端 ")}<code>pi</code>{uiText(" 中运行。")}</div>
        ) : null}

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

        <div class="composer-box">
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
              {supportsImages ? (
                <>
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
                  <button
                    type="button"
                    class="composer-pill composer-pill-icon"
                    disabled={disabled || reading}
                    onClick={() => fileInputRef.current?.click()}
                    data-tooltip={uiText("添加图片，每张最多 5 MiB")}
                    aria-label={uiText("添加图片")}
                  >
                    <ImageIcon />
                  </button>
                </>
              ) : null}

              {commands.length > 0 ? (
                <button
                  type="button"
                  class="composer-pill composer-command-trigger"
                  disabled={disabled}
                  aria-label={uiText("插入斜杠命令")}
                  onClick={insertSlashAtCursor}
                  data-tooltip={uiText("在光标处插入 / 查看扩展命令与技能")}
                >
                  <SlashIcon />
                  <span>{uiText("命令")}</span>
                </button>
              ) : null}

              {commands.some((command) => command.name === "generate-image") ? (
                <button type="button" class="composer-pill composer-pill-icon" disabled={disabled || isStreaming || isGeneratingImage}
                  aria-label={uiText("生成图片")} data-tooltip={uiText("生成图片")}
                  aria-pressed={draft.image}
                  onClick={() => {
                    if (draft.image) removeTag.current?.("image");
                    else {
                      const { start } = currentSelection();
                      const next = insertPromptTag(prompt, { start, end: start }, { kind: "image" });
                      replaceDraftAndFocus(next.prompt, next.caret);
                    }
                  }}>
                  <WandIcon />
                </button>
              ) : null}

              <div class="composer-divider" aria-hidden="true" />

              <ModelControlPicker
                model={model}
                availableModels={availableModels}
                enabledModels={enabledModels}
                thinkingLevel={thinkingLevel}
                availableThinkingLevels={availableThinkingLevels}
                isStreaming={isStreaming}
                disabled={disabled}
                updatingContextWindow={updatingContextWindow}
                direction="up"
                onSelectModel={onChangeModel}
                onSelectThinking={onChangeThinking}
                onChangeContextWindow={onChangeContextWindow}
                onOpenModelSettings={onOpenModelSettings}
              />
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

              <ContextMeter
                stats={stats}
                latestTurnMetrics={latestTurnMetrics}
                contextWindowFallback={model?.contextWindow}
                isStreaming={isStreaming}
                isCompacting={isCompacting}
                onCompact={onCompact}
              />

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
    </div>
  );
}
