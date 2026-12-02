import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  ExtensionDialogRequest,
  ExtensionDialogResponsePayload,
  ExtensionWidget,
  ImageContent,
  SafeCommandInfo,
  SafeModelInfo,
  SafeSessionStats,
  SessionQueueState,
  ThinkingLevel
} from "@shared/types";
import { detectTuiOnlyCommand } from "../lib/commands";
import { ContextMeter } from "./ContextMeter";
import { ModelPicker, ThinkingPicker } from "./Dropdown";
import { ExtensionDialogBanner } from "./ExtensionDialogBanner";
import { CloseIcon, ImageIcon, SendIcon, SlashIcon, StopIcon } from "./Icons";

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
  stats?: SafeSessionStats;
  commands: SafeCommandInfo[];
  queue: SessionQueueState;
  widgets: ExtensionWidget[];
  pendingDialogs: ExtensionDialogRequest[];
  externalDraftInjection?: { text: string; seq: number } | null;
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
  onCompact: () => Promise<void>;
  onOpenModelSettings: () => void;
}

export function Composer({
  isStreaming,
  isCompacting,
  supportsImages,
  model,
  availableModels,
  enabledModels,
  thinkingLevel,
  availableThinkingLevels,
  stats,
  commands,
  queue,
  widgets,
  pendingDialogs,
  externalDraftInjection,
  disabled,
  onSend,
  onAbort,
  onRespondDialog,
  onChangeModel,
  onChangeThinking,
  onCompact,
  onOpenModelSettings
}: ComposerProps) {
  const [text, setText] = useState("");
  const [images, setImages] = useState<ImageContent[]>([]);
  const [streamingMode, setStreamingMode] = useState<"followUp" | "steer">("followUp");
  const [sending, setSending] = useState(false);
  const [aborting, setAborting] = useState(false);
  const [selectedCmdIdx, setSelectedCmdIdx] = useState(0);
  const composingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (externalDraftInjection) {
      setText(externalDraftInjection.text);
      textareaRef.current?.focus();
    }
  }, [externalDraftInjection]);

  // Smooth auto-resize textarea without inline layout thrashing
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(180, Math.max(46, el.scrollHeight))}px`;
  }, [text]);

  const slashQuery = useMemo(() => {
    const trimmed = text.trimStart();
    if (!trimmed.startsWith("/") || trimmed.includes("\n") || trimmed.includes(" ")) {
      return null;
    }
    return trimmed.slice(1).toLowerCase();
  }, [text]);

  const filteredCommands = useMemo(() => {
    if (slashQuery === null) return [];
    return commands.filter((c) => c.name.toLowerCase().includes(slashQuery)).slice(0, 10);
  }, [commands, slashQuery]);

  const tuiOnlyCmd = useMemo(() => detectTuiOnlyCommand(text), [text]);

  const addImageFiles = async (files: FileList | File[]) => {
    if (!supportsImages) return;
    const next: ImageContent[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) continue;
      if (file.size > 5 * 1024 * 1024) continue;
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || "");
          const comma = result.indexOf(",");
          resolve(comma !== -1 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      next.push({ type: "image", data: base64, mimeType: file.type });
    }
    if (next.length > 0) {
      setImages((prev) => [...prev, ...next]);
    }
  };

  const handleSubmit = async () => {
    if (disabled || sending) return;
    const trimmed = text.trim();
    if (!trimmed && images.length === 0) return;

    const savedText = text;
    const savedImages = images;
    setSending(true);
    setText("");
    setImages([]);
    try {
      await onSend({
        message: savedText,
        images: savedImages.length > 0 ? savedImages : undefined,
        streamingBehavior: isStreaming && !trimmed.startsWith("/") ? streamingMode : undefined
      });
    } catch (err) {
      setText(savedText);
      setImages(savedImages);
      throw err;
    } finally {
      setSending(false);
    }
  };

  const handleAbortClick = async () => {
    if (aborting) return;
    setAborting(true);
    try {
      const restored = await onAbort();
      if (restored.length > 0) {
        setText((prev) => {
          const joined = restored.join("\n");
          return prev.trim() ? `${prev}\n${joined}` : joined;
        });
      }
    } finally {
      setAborting(false);
    }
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
      if (e.key === "Tab") {
        e.preventDefault();
        const chosen = filteredCommands[selectedCmdIdx];
        if (chosen) setText(`/${chosen.name} `);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (
        filteredCommands.length > 0 &&
        slashQuery !== null &&
        text.trim() === `/${slashQuery}` &&
        filteredCommands[selectedCmdIdx]?.name !== slashQuery
      ) {
        setText(`/${filteredCommands[selectedCmdIdx]!.name} `);
        return;
      }
      void handleSubmit().catch(() => {});
    }
  };

  const aboveWidgets = widgets.filter((w) => w.widgetPlacement === "aboveEditor");
  const belowWidgets = widgets.filter((w) => w.widgetPlacement === "belowEditor");
  const canSend = !disabled && !sending && (Boolean(text.trim()) || images.length > 0);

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
              <span>插话排队 ({queue.steering.length})：{queue.steering.join(" | ")}</span>
            ) : null}
            {queue.followUp.length > 0 ? (
              <span>追问排队 ({queue.followUp.length})：{queue.followUp.join(" | ")}</span>
            ) : null}
          </div>
        ) : null}

        {tuiOnlyCmd ? (
          <div class="composer-hint-banner">
            提示：<code>/{tuiOnlyCmd}</code> 是 Pi 终端（TUI）内置交互命令，无法通过 RPC 执行；请使用下方控件或在终端 <code>pi</code> 中运行。
          </div>
        ) : null}

        {filteredCommands.length > 0 ? (
          <div class="command-menu" role="listbox" aria-label="可用斜杠命令">
            {filteredCommands.map((cmd, idx) => (
              <button
                key={cmd.name}
                type="button"
                role="option"
                aria-selected={idx === selectedCmdIdx}
                class={`command-option ${idx === selectedCmdIdx ? "selected" : ""}`}
                onClick={() => {
                  setText(`/${cmd.name} `);
                  textareaRef.current?.focus();
                }}
              >
                <span class="command-option-name">/{cmd.name}</span>
                <span class="command-option-desc">{cmd.description || cmd.source}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div class="composer-box">
          {images.length > 0 ? (
            <div class="composer-attachments">
              {images.map((img, i) => (
                <div key={i} class="attachment-chip">
                  <img src={`data:${img.mimeType};base64,${img.data}`} alt={`待发送图片 ${i + 1}`} />
                  <button
                    type="button"
                    class="composer-pill icon-xs"
                    onClick={() => setImages((prev) => prev.filter((_, idx) => idx !== i))}
                    title="移除图片"
                    aria-label="移除图片"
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
            disabled={disabled}
            placeholder={
              isStreaming
                ? "任务执行中：输入追问或插话，也可输入 / 查看扩展命令…"
                : "输入问题，Enter 发送 · Shift+Enter 换行 · 输入 / 查看扩展命令"
            }
            value={text}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onInput={(e) => {
              setText((e.target as HTMLTextAreaElement).value);
              setSelectedCmdIdx(0);
            }}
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
                    onClick={() => fileInputRef.current?.click()}
                    title="添加图片"
                    aria-label="添加图片"
                  >
                    <ImageIcon />
                  </button>
                </>
              ) : null}

              {commands.length > 0 ? (
                <button
                  type="button"
                  class="composer-pill"
                  onClick={() => {
                    setText((prev) => (prev.startsWith("/") ? prev : `/${prev}`));
                    textareaRef.current?.focus();
                  }}
                  title="查看扩展命令与技能"
                >
                  <SlashIcon />
                  <span>命令</span>
                </button>
              ) : null}

              <div class="composer-divider" aria-hidden="true" />

              <ModelPicker
                model={model}
                availableModels={availableModels}
                enabledModels={enabledModels}
                disabled={isStreaming}
                direction="up"
                onSelect={onChangeModel}
                onOpenModelSettings={onOpenModelSettings}
              />

              {availableThinkingLevels.length > 1 ? (
                <ThinkingPicker
                  level={thinkingLevel}
                  levels={availableThinkingLevels}
                  disabled={isStreaming}
                  direction="up"
                  onSelect={onChangeThinking}
                />
              ) : null}
            </div>

            <div class="composer-actions">
              {isStreaming ? (
                <button
                  type="button"
                  class="composer-pill queue-mode-pill"
                  onClick={() => setStreamingMode((m) => (m === "followUp" ? "steer" : "followUp"))}
                  title="切换执行中发送方式：排队追问 (Follow-up) / 插话引导 (Steer)"
                >
                  <span>{streamingMode === "steer" ? "插话引导" : "排队追问"}</span>
                </button>
              ) : null}

              <ContextMeter
                stats={stats}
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
                  title={aborting ? "正在停止…" : "停止生成"}
                  aria-label={aborting ? "正在停止" : "停止生成"}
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
                  title={isStreaming ? (streamingMode === "steer" ? "发送插话" : "加入追问队列") : "发送 (Enter)"}
                  aria-label="发送消息"
                >
                  <SendIcon />
                </button>
              ) : null}
            </div>
          </div>
        </div>

        {belowWidgets.map((w) => (
          <div key={w.widgetKey} class="ext-widget-box">
            {w.widgetLines.join("\n")}
          </div>
        ))}
      </div>
    </div>
  );
}
