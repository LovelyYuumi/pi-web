import { useEffect, useState } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { SafeMarkdown } from "../../lib/markdown";
import { CheckIcon } from "../Icons";
import { PathText } from "../ui";
import { DirtySaveBar } from "./SettingControls";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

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
  const [dirty, setDirty] = useState(false);
  const [viewMode, setViewMode] = useState<"edit" | "preview">("edit");

  useEffect(() => {
    setContent(initialContent);
    setDirty(false);
    onDirtyChange?.(false);
    setViewMode(readOnly ? "preview" : "edit");
  }, [initialContent, filePath, readOnly, onDirtyChange]);

  const triggerSave = () => {
    if (!onSave || readOnly || !dirty || saving) return;
    void Promise.resolve(onSave(content))
      .then(() => {
        setDirty(false);
        onDirtyChange?.(false);
      })
      .catch(() => {
        // Parent surfaces the error banner; keep `dirty = true` so the user can retry.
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
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          e.stopPropagation();
          triggerSave();
        }
      }}
    >
      <div class="cfg-editor-head">
        <div class="cfg-editor-head-main">
          <div class="cfg-editor-title-row">
            <h4 class="cfg-editor-title">{title}</h4>
            <span class="ui-status">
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
            readOnly={readOnly}
            value={content}
            placeholder={placeholder}
            onInput={(e) => {
              setContent(e.currentTarget.value);
              setDirty(true);
              onDirtyChange?.(true);
            }}
          />
        )}
      </div>

      {!readOnly && onSave && dirty ? (
        <div class="cfg-detail-foot">
          <DirtySaveBar
            dirtyCount={1}
            scopeText={title}
            saving={saving}
            saveLabel={uiText("保存文件")}
            onReset={() => {
              setContent(initialContent);
              setDirty(false);
              onDirtyChange?.(false);
            }}
            onSave={triggerSave}
          />
        </div>
      ) : (
        <div class="cfg-editor-foot">
          <span class="ui-status">
            <CheckIcon size={12} class="cfg-editor-saved-icon" />
            <span>{dirty ? uiText("有未保存修改") : uiText("已保存")}</span>
          </span>
          <span class="num">{uiText("Markdown · {0} 行", lineCount)}</span>
          <span class="cfg-editor-foot-grow" />
          {!readOnly && onSave ? (
            <span class="cfg-editor-shortcut">
              <kbd class="ui-kbd">{IS_MAC ? "⌘S" : "Ctrl+S"}</kbd> {uiText("保存")}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
