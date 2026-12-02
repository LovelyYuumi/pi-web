import { uiText } from "../lib/i18n";
import { useMemo, useState } from "preact/hooks";
import type { Turn } from "@shared/types";
import { fetchRecordedEdits } from "../lib/api";
import { toolPath, workspacePathKey, workspaceRelative } from "@shared/workspace-path";
import { CheckIcon, FileCodeIcon } from "./Icons";

interface ChangedFile {
  path: string;
  name: string;
  revision: string;
  hasDiff: boolean;
  counted: boolean;
  added: number;
  removed: number;
}

function changedFiles(turn: Turn, cwd: string) {
  const files = new Map<string, ChangedFile>();
  for (const call of turn.toolCalls) {
    if (!call.fileChange || !call.filePath || call.status !== "completed" || call.isError) continue;
    const path = toolPath(cwd, call.fileChange.groupPath ?? call.filePath);
    const key = workspacePathKey(path);
    const file = files.get(key) ?? { path, name: workspaceRelative(cwd, path) ?? path, revision: "", hasDiff: false, counted: true, added: 0, removed: 0 };
    file.revision = call.outputKey ?? call.toolCallId;
    if (call.fileChange.lines) {
      file.hasDiff = true;
      file.added += call.fileChange.lines.added;
      file.removed += call.fileChange.lines.removed;
    } else file.counted = false;
    files.set(key, file);
  }
  return [...files.values()];
}

function RecordedDiff({ session, turn, path }: { session: string; turn: string; path: string }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof fetchRecordedEdits>>>();
  const data = result?.edits;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const load = async () => {
    if (loading || result) return;
    setLoading(true);
    setError(false);
    try { setResult(await fetchRecordedEdits(session, turn, path)); }
    catch { setError(true); }
    finally { setLoading(false); }
  };
  return (
    <details class="recorded-edit" onToggle={(e) => { if (e.currentTarget.open) void load(); }}>
      <summary>{uiText("本轮编辑差异")}</summary>
      {loading && <span role="status">{uiText("加载中…")}</span>}
      {error && <button type="button" onClick={() => void load()}>{uiText("无法读取本轮差异，点击重试")}</button>}
      {result && !data && <small>{uiText("无法确认历史文件身份，可查看当前工作区差异。")}</small>}
      {data && <>
        <pre tabIndex={0}>{data.diff}</pre>
        {data.incomplete && <small>{uiText("仅显示可验证的编辑记录。")}</small>}
        {data.truncated && <small>{uiText("差异预览已截断，行数按完整记录统计。")}</small>}
      </>}
    </details>
  );
}

export function TurnFiles({ cwd, sessionKey, turn, onOpenFile, onOpenChanges }: {
  onOpenChanges: () => void;
  sessionKey: string;
  cwd: string; turn: Turn; onOpenFile?: (file: string, type?: "file" | "diff") => void;
}) {
  const files = useMemo(() => changedFiles(turn, cwd), [turn.toolCalls, cwd]);
  const [expanded, setExpanded] = useState(false);
  const [reviewed, setReviewed] = useState<Record<string, string>>({});
  const ranShell = turn.toolCalls.some(call => call.toolName === "bash" || call.toolName === "powershell");
  const shellNote = ranShell && <p class="shell-file-note">
    {uiText("终端命令的文件改动未单独记录。")} <button type="button" onClick={onOpenChanges}>{uiText("查看工作区变更")}</button>
  </p>;
  if (!files.length) return shellNote || null;
  const allCounted = files.every((file) => file.counted);
  return (
    <section class="turn-files" aria-label={uiText("本轮修改")}>
      <header>
        <FileCodeIcon size={16} />
        <strong>{uiText("本轮修改 · ")}{files.length}</strong>
        {allCounted && <span class="file-totals" data-tooltip={uiText("本轮各次编辑记录的增删行数之和")}>
          <b>+{files.reduce((n, f) => n + f.added, 0)}</b> <i>−{files.reduce((n, f) => n + f.removed, 0)}</i>
        </span>}
      </header>
      <ul>
        {(expanded ? files : files.slice(0, 3)).map((file) => {
          const checked = reviewed[file.path] === file.revision;
          return (
            <li key={file.path}>
              <div class="file-row">
                <button class="file-reviewed" type="button" aria-pressed={checked}
                  aria-label={uiText("标记已查看：{0}", file.name)}
                  data-tooltip={checked ? uiText("取消已查看标记") : uiText("标记已查看")}
                  onClick={() => setReviewed((prev) => ({ ...prev, [file.path]: checked ? "" : file.revision }))}>
                  {checked && <CheckIcon size={12} />}
                </button>
                <button class="file-name" type="button" onClick={() => onOpenFile?.(file.path)} data-tooltip={file.name}>
                  {file.name}
                </button>
                {file.counted && <span class="file-totals"><b>+{file.added}</b> <i>−{file.removed}</i></span>}
                <button class="file-diff" type="button" onClick={() => onOpenFile?.(file.path, "diff")}
                  aria-label={uiText("查看当前工作区差异：{0}", file.name)}
                  data-tooltip={uiText("查看该文件当前的 Git 工作区差异")}>{uiText("工作区差异")}</button>
              </div>
              {!file.counted && <small class="file-record-note">{uiText("有写入缺少差异，增删行数未知。")}</small>}
              {file.hasDiff && <RecordedDiff key={file.revision} session={sessionKey} turn={turn.id} path={file.path} />}
            </li>
          );
        })}
      </ul>
      {files.length > 3 && <button class="file-disclosure" type="button" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? uiText("收起列表") : uiText("再显示 {0} 个文件", files.length - 3)}</button>}
      {shellNote}
    </section>
  );
}
