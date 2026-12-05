import { useEffect, useState } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { SafeMarkdown } from "../../lib/markdown";
import { DirtySaveBar, PathCopyChip } from "./SettingControls";

interface MarkdownResourceEditorProps {
  title: string;
  filePath?: string;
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
    if (!onSave) return;
    void Promise.resolve(onSave(content))
      .then(() => {
        setDirty(false);
        onDirtyChange?.(false);
      })
      .catch(() => {
        // Parent surfaces the error banner; keep `dirty = true` so the user can retry.
      });
  };

  return (
    <div class={embedded ? "cfg-detail-pane" : "cfg-editor-card"} style={embedded ? { height: "100%" } : undefined}>
      <div class={embedded ? "cfg-detail-head" : "cfg-section-head"}>
        <div class={embedded ? "cfg-detail-head-main" : undefined}>
          <div class="cfg-detail-title-row">
            <h4 class="cfg-detail-title">{title}</h4>
            {readOnly && readOnlyReason ? (
              <span class="cfg-origin-pill">{readOnlyReason}</span>
            ) : (
              <span class={`cfg-origin-pill ${dirty ? "is-warn" : ""}`}>
                {dirty ? uiText("已修改（{0} 字符）", content.length) : uiText("内容已同步")}
              </span>
            )}
          </div>
          {filePath ? <PathCopyChip path={filePath} /> : null}
          {symlinkTarget ? (
            <div
              class="cfg-symlink-target-row"
              title={uiText("当前为符号链接；保存将原子写入真实目标文件并保留软链本身")}
            >
              <span class="cfg-origin-pill">{uiText("软链 →")}</span>
              <PathCopyChip path={symlinkTarget} />
            </div>
          ) : null}
        </div>

        <div class="cfg-detail-actions">
          <div class="cfg-mode-toggle" role="group" aria-label={uiText("上下文文档视图")}>
            <button
              type="button"
              class={`cfg-mode-btn ${viewMode === "edit" ? "is-active" : ""}`}
              onClick={() => setViewMode("edit")}
            >
              {readOnly ? uiText("查看源码") : uiText("编辑源码")}
            </button>
            <button
              type="button"
              class={`cfg-mode-btn ${viewMode === "preview" ? "is-active" : ""}`}
              onClick={() => setViewMode("preview")}
            >
              {uiText("渲染预览")}
            </button>
          </div>
        </div>
      </div>

      <div class={embedded ? "cfg-detail-body" : undefined} style={!embedded ? { display: "flex", flexDirection: "column", gap: "14px" } : undefined}>
        {viewMode === "preview" ? (
          <div class="cfg-md-preview">
            {content.trim() ? (
              <SafeMarkdown text={content} />
            ) : (
              <span class="cfg-field-hint">{placeholder || uiText("当前文件为空，切换到编辑源码即可开始撰写。")}</span>
            )}
          </div>
        ) : (
          <textarea
            class="cfg-code-editor"
            style={embedded ? { flex: "1 1 auto", minHeight: "320px" } : undefined}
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
        <div class={embedded ? "cfg-detail-foot" : undefined}>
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
      ) : null}
    </div>
  );
}
