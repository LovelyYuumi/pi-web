import { useLayoutEffect, useState } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { SafeMarkdown } from "../../lib/markdown";
import { PathText } from "../ui";
import { SaveActions } from "./SettingControls";

interface MarkdownResourceEditorProps {
  title: string;
  filePath?: string;
  effective?: boolean;
  exists?: boolean;
  symlinkTarget?: string;
  initialContent: string;
  saving?: boolean;
  readOnly?: boolean;
  readOnlyReason?: string;
  embedded?: boolean;
  onSave?: (content: string) => Promise<void> | void;
  onDirtyChange?: (dirty: boolean) => void;
  placeholder?: string;
}

export function MarkdownResourceEditor({
  title,
  filePath,
  effective,
  exists,
  symlinkTarget,
  initialContent,
  saving = false,
  readOnly = false,
  readOnlyReason,
  embedded = false,
  onSave,
  onDirtyChange,
  placeholder
}: MarkdownResourceEditorProps) {
  const [content, setContent] = useState(initialContent);
  const dirty = content !== initialContent;
  const [viewMode, setViewMode] = useState<"edit" | "preview">(readOnly ? "preview" : "edit");

  useLayoutEffect(() => { setContent(initialContent); }, [initialContent]);
  useLayoutEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);

  const triggerSave = () => {
    if (!onSave || readOnly || !dirty || saving) return;
    void Promise.resolve(onSave(content)).catch(() => {
      // The owner reports the error. Keep the draft until the saved file is returned.
    });
  };

  const lineCount = content ? content.split(/\r?\n/).length : 0;
  const statusDot = dirty ? "ui-dot-wait" : effective ? "ui-dot-active" : exists === false ? "ui-dot-off" : "ui-dot-active";
  const statusLabel = readOnly && readOnlyReason
    ? readOnlyReason
    : dirty
      ? uiText("未保存")
      : effective
        ? uiText("生效中")
        : exists === false
          ? uiText("未创建")
          : uiText("已保存");

  return (
    <div
      class={embedded ? "cfg-editor-pane" : "cfg-editor-card"}
      onKeyDown={(e) => {
        if (!e.isComposing && !e.altKey && !e.shiftKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          e.stopPropagation();
          triggerSave();
        }
      }}
    >
      <div class="cfg-editor-head">
        <div class="cfg-editor-head-main">
          <div class="cfg-editor-title-row">
            <h3 class="cfg-editor-title">{title}</h3>
            <span class="ui-status" role="status">
              <span class={`ui-dot ${statusDot}`} aria-hidden="true" />
              <span>{statusLabel}</span>
            </span>
          </div>
          {filePath ? <PathText path={filePath} maxChars={62} copyable /> : null}
          {symlinkTarget ? (
            <div
              class="cfg-symlink-target-row"
              title={uiText("当前为符号链接；保存将原子写入真实目标文件并保留软链本身")}
            >
              <span class="faint" style={{ fontSize: "var(--text-xs)" }}>{uiText("软链 →")}</span>
              <PathText path={symlinkTarget} maxChars={52} copyable />
            </div>
          ) : null}
        </div>

        <div class="ui-seg" role="group" aria-label={uiText("上下文文档视图")}>
          <button
            type="button"
            class="ui-seg-btn"
            aria-pressed={viewMode === "edit"}
            onClick={() => setViewMode("edit")}
          >
            {readOnly ? uiText("源码") : uiText("编辑")}
          </button>
          <button
            type="button"
            class="ui-seg-btn"
            aria-pressed={viewMode === "preview"}
            onClick={() => setViewMode("preview")}
          >
            {uiText("预览")}
          </button>
        </div>
        {!readOnly && onSave && <SaveActions dirtyCount={dirty ? 1 : 0} showStatus={false}
          scopeText={title} saving={saving} saveLabel={uiText("保存文件")} onSave={triggerSave}
          onReset={() => setContent(initialContent)}
        />}
      </div>

      <div class="cfg-editor-body">
        {viewMode === "preview" ? (
          <div class="cfg-md-preview">
            {content.trim() ? (
              <SafeMarkdown text={content} />
            ) : (
              <span class="cfg-field-hint">{placeholder || uiText("当前文件为空，切换到编辑即可开始撰写。")}</span>
            )}
          </div>
        ) : (
          <textarea
            class="cfg-code-editor cfg-editor-textarea"
            readOnly={readOnly || saving}
            value={content}
            placeholder={placeholder}
            onInput={e => setContent(e.currentTarget.value)}
          />
        )}
      </div>

      <div class="cfg-editor-foot">
        <span class="num">{uiText("Markdown · {0} 行", lineCount)}</span>
        {!readOnly && onSave ? (
          <span class="faint">{uiText("⌘S / Ctrl+S 保存")}</span>
        ) : null}
      </div>
    </div>
  );
}
