import { useEffect, useState } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { DirtySaveBar } from "./SettingControls";

interface MarkdownResourceEditorProps {
  title: string;
  filePath?: string;
  initialContent: string;
  saving?: boolean;
  readOnly?: boolean;
  readOnlyReason?: string;
  onSave?: (content: string) => Promise<void> | void;
  placeholder?: string;
}

export function MarkdownResourceEditor({
  title,
  filePath,
  initialContent,
  saving = false,
  readOnly = false,
  readOnlyReason,
  onSave,
  placeholder
}: MarkdownResourceEditorProps) {
  const [content, setContent] = useState(initialContent);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setContent(initialContent);
    setDirty(false);
  }, [initialContent, filePath]);

  const triggerSave = () => {
    if (!onSave) return;
    void Promise.resolve(onSave(content))
      .then(() => setDirty(false))
      .catch(() => {
        // Parent surfaces the error banner; keep `dirty = true` so the user can retry.
      });
  };

  return (
    <div class="cfg-editor-card">
      <div class="cfg-section-head">
        <div>
          <div style={{ fontWeight: 600, fontSize: "14.5px" }}>{title}</div>
          {filePath ? <code class="cfg-field-hint">{filePath}</code> : null}
        </div>
        {readOnly && readOnlyReason ? (
          <span class="cfg-origin-pill">{readOnlyReason}</span>
        ) : (
          <span class="cfg-field-hint">
            {dirty ? uiText("已修改（{0} 字符）", content.length) : uiText("内容已同步")}
          </span>
        )}
      </div>

      <textarea
        class="cfg-code-editor"
        readOnly={readOnly}
        value={content}
        placeholder={placeholder}
        onInput={(e) => {
          setContent(e.currentTarget.value);
          setDirty(true);
        }}
      />

      {!readOnly && onSave ? (
        <DirtySaveBar
          dirtyCount={dirty ? 1 : 0}
          scopeText={title}
          saving={saving}
          saveLabel={uiText("保存文件")}
          onReset={() => {
            setContent(initialContent);
            setDirty(false);
          }}
          onSave={triggerSave}
        />
      ) : null}
    </div>
  );
}
