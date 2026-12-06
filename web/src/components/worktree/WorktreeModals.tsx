import { useEffect, useState } from "preact/hooks";
import type {
  RegisteredProject,
  SessionSnapshot,
  WorktreeBringBackResult,
  WorktreeCleanupCheck,
  WorktreeDiffSummary,
  WorktreeRecord,
  WorktreeSetupRunResult,
  WorktreeSetupScriptInfo
} from "@shared/types";
import {
  bringBackProjectWorktreeApi,
  createProjectWorktree,
  deleteProjectWorktreeApi,
  fetchWorktreeCleanupCheck,
  fetchWorktreeDiff,
  fetchWorktreeSetupScript,
  runWorktreeSetupScriptApi,
  type WorktreeListItem
} from "../../lib/api";
import { serverText, uiText } from "../../lib/i18n";

export function WorktreeCreateModal({
  project,
  onClose,
  onCreated
}: {
  project: RegisteredProject;
  onClose: () => void;
  onCreated: (res: { worktree: WorktreeRecord; setupScript: WorktreeSetupScriptInfo | null; snapshot: SessionSnapshot }) => void;
}) {
  const [folderId, setFolderId] = useState(project.defaultFolderId || project.folders[0]?.folderId || "");
  const [taskLabel, setTaskLabel] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [creating, setCreating] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !creating) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, creating]);

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    if (creating) return;
    setCreating(true);
    setErrorText(null);
    try {
      const res = await createProjectWorktree(project.projectId, {
        folderId: folderId || undefined,
        taskLabel: taskLabel.trim() || undefined,
        baseBranch: baseBranch.trim() || undefined
      });
      onCreated(res);
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("创建隔离 Worktree 会话失败"));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !creating) onClose();
      }}
    >
      <form class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("新建隔离 Worktree 会话")} onSubmit={(e) => void handleSubmit(e)}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("新建隔离 Worktree 会话")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={creating} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        <div class="wb-empty-note" style={{ margin: 0, lineHeight: 1.5 }}>
          {uiText("为当前 Git 仓库创建独立 Worktree 与新分支，会话的读写授权根、文件树、Git 面板、终端与子 Agent 均严格隔离在该副本目录内，不影响母工作区。")}
        </div>

        {project.folders.length > 1 ? (
          <label class="wt-modal-field">
            <span>{uiText("源 Git 仓库目录")}</span>
            <select
              class="wt-modal-input"
              value={folderId}
              disabled={creating}
              onChange={(e) => setFolderId((e.target as HTMLSelectElement).value)}
            >
              {project.folders.map((f) => (
                <option key={f.folderId} value={f.folderId}>
                  {f.name} ({f.path})
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <label class="wt-modal-field">
          <span>{uiText("任务标识（可选，用于生成 pi/<标识>-<id> 分支）")}</span>
          <input
            type="text"
            class="wt-modal-input"
            placeholder={uiText("例如：fix-auth 或 refactor-diff")}
            value={taskLabel}
            disabled={creating}
            onInput={(e) => setTaskLabel((e.target as HTMLInputElement).value)}
          />
        </label>

        <label class="wt-modal-field">
          <span>{uiText("基线分支（可选，默认当前分支）")}</span>
          <input
            type="text"
            class="wt-modal-input"
            placeholder={uiText("留空使用当前 HEAD 所在分支")}
            value={baseBranch}
            disabled={creating}
            onInput={(e) => setBaseBranch((e.target as HTMLInputElement).value)}
          />
        </label>

        {errorText ? <div class="git-commit-error">{errorText}</div> : null}

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" disabled={creating} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button type="submit" class="btn-primary-sm" disabled={creating}>
            {creating ? uiText("正在创建…") : uiText("创建隔离会话")}
          </button>
        </div>
      </form>
    </div>
  );
}

export function WorktreeSetupScriptModal({
  projectId,
  worktreeId,
  branchName,
  initialScript,
  onClose,
  onRan
}: {
  projectId: string;
  worktreeId: string;
  branchName: string;
  initialScript?: WorktreeSetupScriptInfo | null;
  onClose: () => void;
  onRan?: (res: WorktreeSetupRunResult) => void;
}) {
  const [script, setScript] = useState<WorktreeSetupScriptInfo | null>(initialScript ?? null);
  const [loading, setLoading] = useState(!initialScript);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<WorktreeSetupRunResult | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (initialScript !== undefined) return;
    setLoading(true);
    void fetchWorktreeSetupScript(projectId, worktreeId)
      .then((res) => setScript(res.setupScript))
      .catch((err) => setErrorText(err instanceof Error ? serverText(err.message) : uiText("读取初始化脚本失败")))
      .finally(() => setLoading(false));
  }, [projectId, worktreeId, initialScript]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !running) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, running]);

  const handleRun = async () => {
    if (!script || running) return;
    setRunning(true);
    setErrorText(null);
    try {
      const res = await runWorktreeSetupScriptApi(projectId, worktreeId, script.sha256);
      setResult(res);
      onRan?.(res);
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("执行初始化脚本失败"));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !running) onClose();
      }}
    >
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("Worktree 初始化脚本授权")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("审查并单次授权 .pi/worktree-setup.sh")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={running} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        <div class="git-modal-meta">
          <span>{uiText("隔离分支：{0}", branchName)}</span>
        </div>

        {loading ? (
          <div class="wb-empty-note">{uiText("正在读取脚本与 SHA-256 哈希…")}</div>
        ) : !script ? (
          <div class="wb-empty-note">{uiText("当前隔离工作区未包含 .pi/worktree-setup.sh 脚本。")}</div>
        ) : (
          <>
            <div class="wt-modal-warn-box">
              <span>{uiText("安全提示：此授权仅对当前隔离 Worktree 单次生效，不会自动放行其他工作区。请核对以下完整内容与 SHA-256 哈希后再决定是否执行。")}</span>
            </div>
            <div class="wt-modal-hash">SHA-256: {script.sha256}</div>
            <pre class="wt-modal-code">{script.content}</pre>
            {script.truncated ? <div class="wb-empty-note">{uiText("脚本超过 64 KiB，仅展示前段预览（SHA-256 为整文件校验）。")}</div> : null}
          </>
        )}

        {result ? (
          <pre class="wt-modal-code">
            {uiText("退出码：{0}", result.exitCode)}
            {result.stdout ? `\n--- stdout ---\n${result.stdout}` : ""}
            {result.stderr ? `\n--- stderr ---\n${result.stderr}` : ""}
          </pre>
        ) : null}

        {errorText ? <div class="git-commit-error">{errorText}</div> : null}

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" disabled={running} onClick={onClose}>
            {uiText("稍后跳过")}
          </button>
          {script ? (
            <button type="button" class="btn-primary-sm" disabled={running} onClick={() => void handleRun()}>
              {running ? uiText("执行中…") : uiText("单次授权并执行")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function WorktreeBringBackModal({
  projectId,
  worktreeId,
  onClose,
  onMerged
}: {
  projectId: string;
  worktreeId: string;
  onClose: () => void;
  onMerged: (res: WorktreeBringBackResult) => void;
}) {
  const [diff, setDiff] = useState<WorktreeDiffSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [merging, setMerging] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const loadDiff = (preserveError = false) => {
    setLoading(true);
    if (!preserveError) setErrorText(null);
    void fetchWorktreeDiff(projectId, worktreeId)
      .then(setDiff)
      .catch((err) => setErrorText(err instanceof Error ? serverText(err.message) : uiText("读取隔离差异失败")))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    loadDiff();
  }, [projectId, worktreeId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !merging) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, merging]);

  const handleBringBack = async () => {
    if (!diff?.canBringBack || merging) return;
    setMerging(true);
    setErrorText(null);
    try {
      const res = await bringBackProjectWorktreeApi(projectId, worktreeId);
      onMerged(res);
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("保守回流失败"));
      loadDiff(true);
    } finally {
      setMerging(false);
    }
  };

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !merging) onClose();
      }}
    >
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("Worktree 对比与保守回流")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("对比差异与保守回流")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={merging} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        {loading ? (
          <div class="wb-empty-note">{uiText("正在对比 Worktree 与母工作区状态…")}</div>
        ) : diff ? (
          <>
            <div class="git-modal-meta">
              <span>{uiText("隔离分支：{0}", diff.branchName)}</span>
              <span>{uiText("目标基线：{0}", diff.baseBranch)}</span>
              <span>{uiText("母工作区当前分支：{0}", diff.sourceCurrentBranch)}</span>
            </div>

            {diff.blockedReason ? (
              <div class="wt-modal-warn-box">
                <span>{serverText(diff.blockedReason)}</span>
                {diff.sourceDirtyFiles.length > 0 ? (
                  <span style={{ fontFamily: "var(--font-mono)", fontSize: "11px" }}>
                    {diff.sourceDirtyFiles.slice(0, 8).join(", ")}
                  </span>
                ) : null}
              </div>
            ) : null}

            {diff.aheadCommits.length > 0 ? (
              <div class="git-commit-files">
                {diff.aheadCommits.map((c) => (
                  <div key={c.hash} class="git-commit-file-line">
                    <span class="wt-commit-hash">{c.hash.slice(0, 7)}</span>
                    <span>{c.subject}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div class="wb-empty-note">{uiText("尚无新提交。请先在右侧工作台 Git 面板暂存并提交隔离工作区的改动。")}</div>
            )}

            {diff.diffStat ? <pre class="wt-modal-code">{diff.diffStat}</pre> : null}
          </>
        ) : null}

        {errorText ? <div class="git-commit-error">{errorText}</div> : null}

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" disabled={loading || merging} onClick={() => loadDiff()}>
            {uiText("刷新状态")}
          </button>
          <button type="button" class="btn-ghost-sm" disabled={merging} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-primary-sm"
            disabled={loading || merging || !diff?.canBringBack}
            onClick={() => void handleBringBack()}
          >
            {merging
              ? uiText("正在合入…")
              : uiText("合入到 {0}", diff?.baseBranch || "HEAD")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function WorktreeCleanupModal({
  projectId,
  worktreeId,
  branchName,
  onClose,
  onRemoved
}: {
  projectId: string;
  worktreeId: string;
  branchName: string;
  onClose: () => void;
  onRemoved: (worktreeId: string) => void;
}) {
  const [check, setCheck] = useState<WorktreeCleanupCheck | null>(null);
  const [loading, setLoading] = useState(true);
  const [removing, setRemoving] = useState(false);
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [forceConfirm, setForceConfirm] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    void fetchWorktreeCleanupCheck(projectId, worktreeId)
      .then(setCheck)
      .catch((err) => setErrorText(err instanceof Error ? serverText(err.message) : uiText("检查清理条件失败")))
      .finally(() => setLoading(false));
  }, [projectId, worktreeId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !removing) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, removing]);

  const needsForce = Boolean(check && !check.isBusy && (check.uncommittedFiles.length > 0 || check.unmergedCommits.length > 0));

  const handleRemove = async () => {
    if (!check || check.isBusy || removing) return;
    if (needsForce && !forceConfirm) return;
    setRemoving(true);
    setErrorText(null);
    try {
      await deleteProjectWorktreeApi(projectId, worktreeId, { force: needsForce, deleteBranch });
      onRemoved(worktreeId);
    } catch (err) {
      setErrorText(err instanceof Error ? serverText(err.message) : uiText("清理隔离工作区失败"));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !removing) onClose();
      }}
    >
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("安全清理 Worktree")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("安全清理隔离 Worktree")}</h3>
          <button type="button" class="btn-ghost-sm" disabled={removing} onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>

        <div class="git-modal-meta">
          <span>{uiText("隔离分支：{0}", branchName)}</span>
        </div>

        {loading ? (
          <div class="wb-empty-note">{uiText("正在检查活跃进程、未提交改动、忽略文件与未合入提交…")}</div>
        ) : check ? (
          <>
            {check.warnings.length > 0 ? (
              <div class="wt-modal-warn-box">
                {check.warnings.map((w, i) => (
                  <span key={i}>• {serverText(w)}</span>
                ))}
              </div>
            ) : (
              <div class="wb-empty-note" style={{ margin: 0 }}>
                {uiText("未检测到活跃任务、未提交改动或未合入提交，可安全移除。")}
              </div>
            )}

            {check.ignoredFiles.length > 0 ? (
              <div class="git-commit-files">
                <div class="wb-empty-note" style={{ margin: 0 }}>{uiText("被 .gitignore 忽略的文件：")}</div>
                {check.ignoredFiles.slice(0, 10).map((f) => (
                  <div key={f} class="git-commit-file-line">
                    <span>{f}</span>
                  </div>
                ))}
              </div>
            ) : null}

            <label class="wt-modal-checkbox">
              <input
                type="checkbox"
                checked={deleteBranch}
                disabled={removing || check.isBusy}
                onChange={(e) => setDeleteBranch((e.target as HTMLInputElement).checked)}
              />
              <span>{uiText("同时删除本地隔离分支 {0}", branchName)}</span>
            </label>

            {needsForce ? (
              <label class="wt-modal-checkbox">
                <input
                  type="checkbox"
                  checked={forceConfirm}
                  disabled={removing}
                  onChange={(e) => setForceConfirm((e.target as HTMLInputElement).checked)}
                />
                <span>{uiText("我已确认了解风险，仍要强制清理该 Worktree")}</span>
              </label>
            ) : null}
          </>
        ) : null}

        {errorText ? <div class="git-commit-error">{errorText}</div> : null}

        <div class="git-modal-footer">
          <button type="button" class="btn-ghost-sm" disabled={removing} onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-danger-sm"
            disabled={loading || removing || !check || check.isBusy || (needsForce && !forceConfirm)}
            onClick={() => void handleRemove()}
          >
            {removing ? uiText("清理中…") : needsForce ? uiText("确认强制清理") : uiText("确认清理")}
          </button>
        </div>
      </div>
    </div>
  );
}

export function WorktreeOrphansModal({
  project,
  orphans,
  onClose,
  onSelectCleanup
}: {
  project: RegisteredProject;
  orphans: WorktreeListItem[];
  onClose: () => void;
  onSelectCleanup: (wt: WorktreeListItem) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      class="git-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div class="git-modal-card" role="dialog" aria-modal="true" aria-label={uiText("孤儿 Worktree 检查")}>
        <div class="git-modal-head">
          <h3 class="git-modal-title">{uiText("孤儿 Worktree 记录（{0}）", project.name)}</h3>
          <button type="button" class="btn-ghost-sm" onClick={onClose}>
            {uiText("关闭")}
          </button>
        </div>
        <div class="wb-empty-note" style={{ margin: 0, lineHeight: 1.5 }}>
          {uiText("启动守护进程时扫描到以下孤儿 Worktree（目录缺失或未登记）。为防误删本地改动，系统不会自动删除，请逐一核对后手动清理。")}
        </div>
        <div class="git-commit-files">
          {orphans.map((wt) => (
            <div key={wt.worktreeId} class="git-commit-file-line" style={{ justifyContent: "space-between" }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {wt.branchName} · {wt.worktreePath}
              </span>
              <button type="button" class="btn-ghost-sm" onClick={() => onSelectCleanup(wt)}>
                {uiText("核对清理")}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
