import { useEffect, useState } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { CheckIcon } from "../Icons";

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

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div class="cfg-section-head">
        <div>
          <div style={{ fontWeight: 600, fontSize: "14px" }}>{title}</div>
          {filePath ? <code class="cfg-field-hint">{filePath}</code> : null}
        </div>
        {readOnly && readOnlyReason ? (
          <span class="cfg-origin-pill">{readOnlyReason}</span>
        ) : null}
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
        <div class="cfg-sticky-bar">
          <span class="cfg-field-hint">
            {dirty ? uiText("已修改（{0} 字符）", content.length) : uiText("内容已同步")}
          </span>
          <button
            type="button"
            class="btn-primary"
            disabled={saving || !dirty}
            onClick={() =>
              void Promise.resolve(onSave(content))
                .then(() => setDirty(false))
                .catch(() => {
                  // Parent surfaces the error banner; keep `dirty = true` so the user can retry.
                })
            }
          >
            <CheckIcon size={13} />
            <span>{saving ? uiText("保存中…") : uiText("保存文件")}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
