import { useCallback, useEffect, useState } from "preact/hooks";
import type { ContextFileContent, ContextFileEntry } from "@shared/types";
import { fetchContextFileContent, fetchContextFiles, saveContextFileContent } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { RefreshIcon } from "../Icons";
import { MarkdownResourceEditor } from "./MarkdownResourceEditor";
import type { ActiveProjectSummary, NotifyFn } from "./types";

interface ContextFilesPanelProps {
  project: ActiveProjectSummary | null;
  onNotify: NotifyFn;
  onTrustRequired?: () => void;
}

export function ContextFilesPanel({ project, onNotify, onTrustRequired }: ContextFilesPanelProps) {
  const [files, setFiles] = useState<ContextFileEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [opened, setOpened] = useState<ContextFileContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const loadList = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await fetchContextFiles(project?.projectId);
      setFiles(res.files);
      setSelectedId((prev) => (prev && res.files.some((f) => f.id === prev) ? prev : res.files[0]?.id || ""));
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取上下文文件链失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setOpened(null);
      return;
    }
    let cancelled = false;
    void fetchContextFileContent(selectedId, project?.projectId)
      .then((res) => {
        if (!cancelled) setOpened(res);
      })
      .catch((err) => {
        if (!cancelled) setErrMsg(err instanceof Error ? err.message : uiText("读取文件内容失败"));
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, project?.projectId]);

  return (
    <div class="cfg-panel-inner">
      <div class="cfg-banner">
        <div class="cfg-banner-content">
          <strong>{uiText("Pi 上下文加载链路（按优先级从全局到当前目录叠加）")}</strong>
          <span class="cfg-field-hint">
            {uiText("同一目录优先加载 AGENTS.override.md > AGENTS.md > CLAUDE.md；项目级 .pi/SYSTEM.md 受 trust.json 门禁保护。")}
          </span>
        </div>
        <button type="button" class="btn-secondary" disabled={loading} onClick={() => void loadList()}>
          <RefreshIcon size={13} />
          <span>{uiText("刷新")}</span>
        </button>
      </div>

      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      <div class="cfg-split">
        <div class="cfg-list">
          {files.map((f) => (
            <button
              key={f.id}
              type="button"
              class={`cfg-list-row ${selectedId === f.id ? "is-selected" : ""}`}
              style={{ width: "100%", borderLeft: "none", borderRight: "none", textAlign: "left", cursor: "pointer", background: selectedId === f.id ? "var(--accent-soft)" : "transparent" }}
              onClick={() => setSelectedId(f.id)}
            >
              <div class="cfg-list-row-main">
                <div class="cfg-list-row-title">
                  <span>{f.name}</span>
                  <span class={`cfg-origin-pill ${f.scope === "project" ? "is-project" : ""}`}>
                    {f.scope === "global" ? uiText("全局") : f.scope === "project" ? uiText("项目") : uiText("上级")}
                  </span>
                  {f.effective ? <span class="primary-badge">{uiText("生效中")}</span> : null}
                  {!f.exists ? <span class="mini-tag">{uiText("未创建")}</span> : null}
                  {f.trustGated ? <span class="cfg-origin-pill is-warn">{uiText("受信任门禁")}</span> : null}
                </div>
                {f.note ? <div class="cfg-list-row-sub">{f.note}</div> : null}
              </div>
            </button>
          ))}
        </div>

        <div>
          {opened ? (
            <MarkdownResourceEditor
              title={opened.entry.name}
              filePath={opened.entry.path}
              initialContent={opened.content}
              saving={saving}
              placeholder={uiText("在此编写 Markdown 指令或系统提示词，保存后自动创建文件…")}
              onSave={async (nextContent) => {
                setSaving(true);
                setErrMsg("");
                try {
                  const res = await saveContextFileContent({
                    id: opened.entry.id,
                    content: nextContent,
                    projectId: project?.projectId
                  });
                  setOpened(res);
                  await loadList();
                  if (opened.entry.trustGated) onTrustRequired?.();
                  onNotify(uiText("已保存 {0}", opened.entry.name), "info");
                } catch (err) {
                  setErrMsg(err instanceof Error ? err.message : uiText("保存失败"));
                  throw err;
                } finally {
                  setSaving(false);
                }
              }}
            />
          ) : (
            <div class="wb-empty-note">{uiText("请从左侧选择上下文或系统提示词文件进行查看和编辑。")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
