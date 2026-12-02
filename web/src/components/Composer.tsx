import { uiText } from "../lib/i18n";
import type { RefObject } from "preact";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  ExtensionDialogRequest,
  ExtensionDialogResponsePayload,
  ExtensionWidget,
  ImageContent,
  SafeCommandInfo,
  SafeModelInfo,
  SafeSessionStats,
  SessionQueueState,
  ThinkingLevel,
  TurnMetrics
} from "@shared/types";
import { applySlashCommand, detectTuiOnlyCommand, findSlashTrigger } from "../lib/commands";
import { ComposerDrafts, joinDraftText } from "../lib/composer-drafts";
import { ContextMeter } from "./ContextMeter";
import { ModelControlPicker } from "./Dropdown";
import { ExtensionDialogBanner } from "./ExtensionDialogBanner";
import { CloseIcon, ImageIcon, SendIcon, SlashIcon, StopIcon } from "./Icons";
import "../styles/composer.css";

interface ComposerProps {
  sessionKey: string;
  isStreaming: boolean;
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
    streamingBehavior?: "steer" | "followUp";
  }) => Promise<void>;
  onAbort: () => Promise<string[]>;
  onRespondDialog: (dialogId: string, response: ExtensionDialogResponsePayload) => Promise<void>;
  onChangeModel: (provider: string, modelId: string) => void;
  onChangeThinking: (level: ThinkingLevel) => void;
  onChangeContextWindow: (provider: string, modelId: string, contextWindow: number | null) => void;
  onCompact: () => Promise<void>;
  onOpenModelSettings: () => void;
}

export function Composer(props: ComposerProps) {
  const [, setRevision] = useState(0);
  const [drafts] = useState(() => new ComposerDrafts(() => setRevision((value) => value + 1)));
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const injection = props.externalDraftInjection;

  useLayoutEffect(() => {
    if (!injection) return;
    const current = drafts.get(injection.sessionKey);
    const text = injection.append ? joinDraftText(current.text, injection.text) : injection.text;
    drafts.update(injection.sessionKey, { text });
    if (injection.sessionKey === props.sessionKey) {
      const input = textareaRef.current;
      if (input) {
        input.value = text;
        input.focus();
        input.setSelectionRange(text.length, text.length);
      }
    }
  }, [injection]);

  return <SessionComposer key={props.sessionKey} {...props} drafts={drafts} textareaRef={textareaRef} />;
}

function SessionComposer({
  sessionKey,
  drafts,
  textareaRef,
  isStreaming,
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
  onRespondDialog,
  onChangeModel,
  onChangeThinking,
  onChangeContextWindow,
  onCompact,
  onOpenModelSettings
}: ComposerProps & { drafts: ComposerDrafts; textareaRef: RefObject<HTMLTextAreaElement> }) {
  const { text, images, sending, reading, attachmentNotice } = drafts.get(sessionKey);
  const imagePreviews = useMemo(() => images.map((img) => `data:${img.mimeType};base64,${img.data}`), [images]);
  const setText = (value: string) => drafts.update(sessionKey, { text: value });
  const [cursorPos, setCursorPos] = useState(text.length);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(null);
  const [streamingMode, setStreamingMode] = useState<"followUp" | "steer">("followUp");
  const [aborting, setAborting] = useState(false);
  const [selectedCmdIdx, setSelectedCmdIdx] = useState(0);
  const composingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const commandsId = useId();
  const keyboardHintId = useId();
  const menuRef = useRef<HTMLDivElement>(null);

  // Keep auto-sizing for browsers without native field-sizing support.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, Math.max(46, el.scrollHeight))}px`;
  }, [text]);

  const slashMatch = useMemo(() => findSlashTrigger(text, cursorPos), [text, cursorPos]);
  const triggerKey = slashMatch ? `${slashMatch.start}:${slashMatch.query}` : null;

  useEffect(() => {
    if (!triggerKey) {
      setDismissedTriggerKey(null);
    }
  }, [triggerKey]);

  const filteredCommands = useMemo(() => {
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
  }, [commands, slashMatch, triggerKey, dismissedTriggerKey]);

  useEffect(() => {
    if (selectedCmdIdx >= filteredCommands.length) {
      setSelectedCmdIdx(0);
    }
    menuRef.current?.children[selectedCmdIdx]?.scrollIntoView({ block: "nearest" });
  }, [filteredCommands.length, selectedCmdIdx]);

  const commandNames = useMemo(() => commands.map((c) => c.name), [commands]);
  const tuiOnlyCmd = useMemo(() => detectTuiOnlyCommand(text, commandNames), [text, commandNames]);

  const selectSlashCommand = (cmdName: string) => {
    if (!slashMatch) return;
    const applied = applySlashCommand(text, slashMatch, cmdName);
    setText(applied.text);
    setCursorPos(applied.cursorPos);
    setDismissedTriggerKey(null);
    setSelectedCmdIdx(0);
    const el = textareaRef.current;
    requestAnimationFrame(() => {
      if (el?.isConnected) {
        el.focus();
        el.setSelectionRange(applied.cursorPos, applied.cursorPos);
      }
    });
  };

  const insertSlashAtCursor = () => {
    const el = textareaRef.current;
    const pos = el ? (el.selectionStart ?? text.length) : text.length;
    if (findSlashTrigger(text, pos)) {
      setDismissedTriggerKey(null);
      setCursorPos(pos);
      el?.focus();
      return;
    }
    const before = text.slice(0, pos);
    const after = text.slice(pos);
    const nextText = `${before}/${after}`;
    const nextPos = before.length + 1;
    setText(nextText);
    setCursorPos(nextPos);
    setDismissedTriggerKey(null);
    setSelectedCmdIdx(0);
    requestAnimationFrame(() => {
      if (el?.isConnected) {
        el.focus();
        el.setSelectionRange(nextPos, nextPos);
      }
    });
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

  const handleSubmit = async () => {
    if (disabled || (!supportsImages && drafts.get(sessionKey).images.length > 0)) return;
    setCursorPos(0);
    setDismissedTriggerKey(null);
    await drafts.send(sessionKey, (message, attached) =>
      onSend({
        message,
        images: attached.length > 0 ? attached : undefined,
        streamingBehavior: isStreaming && !message.trim().startsWith("/") ? streamingMode : undefined
      })
    );
  };

  const handleAbortClick = async () => {
    if (aborting) return;
    setAborting(true);
    try {
      const restored = await onAbort();
      if (restored.length > 0) {
        const next = joinDraftText(drafts.get(sessionKey).text, restored.join("\n"));
        setText(next);
        setCursorPos(next.length);
      }
    } finally {
      setAborting(false);
    }
  };

  const syncCaret = (target: HTMLTextAreaElement) => {
    setCursorPos(target.selectionStart ?? target.value.length);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || composingRef.current || e.keyCode === 229) {
      return;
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
        if (chosen) selectSlashCommand(chosen.name);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const chosen = filteredCommands[selectedCmdIdx] ?? filteredCommands[0];
      if (chosen && slashMatch && chosen.name.toLowerCase() !== slashMatch.query.toLowerCase()) {
        selectSlashCommand(chosen.name);
        return;
      }
      void handleSubmit().catch(() => {});
    }
  };

  const aboveWidgets = widgets.filter((w) => w.widgetPlacement === "aboveEditor");
  const belowWidgets = widgets.filter((w) => w.widgetPlacement === "belowEditor");
  const modelMismatch = images.length > 0 && !supportsImages;
  const canSend = !disabled && !reading && !sending && !modelMismatch && (Boolean(text.trim()) || images.length > 0);
  const attachmentStatus = modelMismatch
    ? uiText("当前模型不支持已添加的图片。请切换模型或移除图片后发送。")
    : attachmentNotice || (reading ? uiText("正在读取图片…") : "");

  return (
    <div class="composer-dock">
      <ExtensionDialogBanner dialogs={pendingDialogs} onRespond={onRespondDialog} />

      <div class="composer-inner">
        {aboveWidgets.map((w) => (
          <div key={w.widgetKey} class="ext-widget-box">
            {w.widgetLines.join("\n")}
          </div>
        ))}

        {queue.steering.length > 0 || queue.followUp.length > 0 ? (
          <div class="queue-strip">
            {queue.steering.length > 0 ? (
              <span>{uiText("插话排队 (")}{queue.steering.length})：{queue.steering.join(" | ")}</span>
            ) : null}
            {queue.followUp.length > 0 ? (
              <span>{uiText("追问排队 (")}{queue.followUp.length})：{queue.followUp.join(" | ")}</span>
            ) : null}
          </div>
        ) : null}

        {tuiOnlyCmd ? (
          <div class="composer-hint-banner">{uiText("提示：")}<code>/{tuiOnlyCmd}</code>{uiText(" 是 Pi 终端（TUI）内置交互命令，无法通过 RPC 执行；请使用下方控件或在终端 ")}<code>pi</code>{uiText(" 中运行。")}</div>
        ) : null}

        {filteredCommands.length > 0 ? (
          <div ref={menuRef} id={commandsId} class="command-menu" role="listbox" aria-label={uiText("可用斜杠命令与技能")}>
            {filteredCommands.map((cmd, idx) => (
              <button
                key={cmd.name}
                type="button"
                role="option"
                id={`${commandsId}-${idx}`}
                tabIndex={-1}
                aria-selected={idx === selectedCmdIdx}
                class={`command-option ${idx === selectedCmdIdx ? "selected" : ""}`}
                onClick={() => selectSlashCommand(cmd.name)}
              >
                <span class="command-option-name">/{cmd.name}</span>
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
                  <img src={url} alt={uiText("待发送图片 {0}", i + 1)} />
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

          <textarea
            ref={textareaRef}
            class="composer-textarea clean-input"
            rows={2}
            aria-label={uiText("消息内容")}
            aria-describedby={keyboardHintId}
            aria-autocomplete={filteredCommands.length ? "list" : undefined}
            aria-controls={filteredCommands.length ? commandsId : undefined}
            aria-activedescendant={filteredCommands[selectedCmdIdx] ? `${commandsId}-${selectedCmdIdx}` : undefined}
            disabled={disabled}
            placeholder={
              isStreaming
                ? uiText("继续追问或补充任务要求…")
                : commands.length ? uiText("描述任务，或输入 / 查找命令…") : uiText("描述你想完成的任务…")
            }
            value={text}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false;
              syncCaret(e.target as HTMLTextAreaElement);
            }}
            onInput={(e) => {
              const target = e.target as HTMLTextAreaElement;
              setText(target.value);
              syncCaret(target);
              setDismissedTriggerKey(null);
              setSelectedCmdIdx(0);
            }}
            onClick={(e) => syncCaret(e.target as HTMLTextAreaElement)}
            onKeyUp={(e) => syncCaret(e.target as HTMLTextAreaElement)}
            onSelect={(e) => syncCaret(e.target as HTMLTextAreaElement)}
            onKeyDown={handleKeyDown}
            onPaste={(e) => {
              const files = e.clipboardData?.files;
              if (files && files.length > 0) {
                void addImageFiles(files);
              }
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

              <div class="composer-divider" aria-hidden="true" />

              <ModelControlPicker
                model={model}
                availableModels={availableModels}
                enabledModels={enabledModels}
                thinkingLevel={thinkingLevel}
                availableThinkingLevels={availableThinkingLevels}
                disabled={isStreaming}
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
                  class="composer-pill queue-mode-pill"
                  onClick={() => setStreamingMode((m) => (m === "followUp" ? "steer" : "followUp"))}
                  data-tooltip={uiText("切换执行中发送方式：排队追问 (Follow-up) / 插话引导 (Steer)")}
                >
                  <span>{streamingMode === "steer" ? uiText("插话引导") : uiText("排队追问")}</span>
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

              {isStreaming ? (
                <button
                  type="button"
                  class="composer-circle-btn is-stop"
                  disabled={aborting}
                  onClick={() => void handleAbortClick()}
                  data-tooltip={aborting ? uiText("正在停止…") : uiText("停止生成")}
                  aria-label={aborting ? uiText("正在停止") : uiText("停止生成")}
                >
                  <StopIcon />
                </button>
              ) : null}

              {(!isStreaming || canSend) ? (
                <button
                  type="button"
                  class={`composer-circle-btn ${canSend ? "is-send" : "is-idle"}`}
                  disabled={!canSend}
                  onClick={() => void handleSubmit().catch(() => {})}
                  data-tooltip={isStreaming ? (streamingMode === "steer" ? uiText("发送插话") : uiText("加入追问队列")) : uiText("发送 (Enter)")}
                  aria-label={isStreaming ? (streamingMode === "steer" ? uiText("发送插话") : uiText("加入追问队列")) : uiText("发送消息")}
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
