import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  RegisteredProject,
  TaskBoardNodeView,
  TaskBoardSummary,
  TaskBoardView,
  TaskNodeStatus
} from "@shared/types";
import {
  addProjectTaskNode,
  createProjectTaskBoard,
  deleteProjectTaskBoard,
  deleteProjectTaskNode,
  fetchProjectTaskBoard,
  fetchProjectTaskBoards,
  fetchProjectTaskNodeRelayBrief,
  updateProjectTaskNode
} from "../../lib/api";
import { uiText } from "../../lib/i18n";
import {
  CheckIcon,
  CloseIcon,
  FileCodeIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  TargetIcon
} from "../Icons";
import "./task-board.css";

export interface TaskBoardPanelProps {
  project?: RegisteredProject;
  activeFolderId?: string;
  preferredBoardId?: string;
  refreshSeq?: number;
  busy?: boolean;
  onOpenFile?: (folderId: string, relPath: string) => void;
  onRunInCurrentSession?: (prompt: string) => Promise<void> | void;
  onRelayInNewSession?: (opts: {
    boardId: string;
    nodeId: string;
    title: string;
    prompt: string;
    folderId: string;
  }) => Promise<void> | void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  onError?: (message: string) => void;
}

const NODE_STATUS_OPTIONS: Array<{ value: TaskNodeStatus; label: string }> = [
  { value: "todo", label: "待办" },
  { value: "in_progress", label: "进行中" },
  { value: "blocked", label: "受阻" },
  { value: "done", label: "已完成" },
  { value: "skipped", label: "已跳过" }
];

export function TaskBoardPanel({
  project,
  activeFolderId,
  preferredBoardId,
  refreshSeq = 0,
  busy = false,
  onOpenFile,
  onRunInCurrentSession,
  onRelayInNewSession,
  onNotify,
  onError
}: TaskBoardPanelProps) {
  const defaultFolderId = activeFolderId || project?.defaultFolderId || project?.folders[0]?.folderId || "";
  const [folderId, setFolderId] = useState(defaultFolderId);
  const [boards, setBoards] = useState<TaskBoardSummary[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string>(preferredBoardId || "");
  const [board, setBoard] = useState<TaskBoardView | null>(null);
  const [loading, setLoading] = useState(false);

  const [creatingBoard, setCreatingBoard] = useState(false);
  const [newBoardTitle, setNewBoardTitle] = useState("");
  const [newBoardSummary, setNewBoardSummary] = useState("");
  const [newBoardFirstTask, setNewBoardFirstTask] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [addingNode, setAddingNode] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [nodeTitle, setNodeTitle] = useState("");
  const [nodeDesc, setNodeDesc] = useState("");
  const [nodeDeps, setNodeDeps] = useState<string[]>([]);
  const [nodePaths, setNodePaths] = useState("");
  const [nodeVerify, setNodeVerify] = useState("");
  const [nodeContractNotes, setNodeContractNotes] = useState("");
  const [relayBusyNodeId, setRelayBusyNodeId] = useState<string | null>(null);
  const [confirmDeleteBoard, setConfirmDeleteBoard] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const boardTitleInputRef = useRef<HTMLInputElement>(null);
  const nodeTitleInputRef = useRef<HTMLInputElement>(null);
  const loadSeqRef = useRef(0);
  const lastProjectIdRef = useRef(project?.projectId);

  useEffect(() => {
    if (lastProjectIdRef.current !== project?.projectId) {
      lastProjectIdRef.current = project?.projectId;
      loadSeqRef.current++;
      setFolderId(defaultFolderId);
      setBoards([]);
      setBoard(null);
      setSelectedBoardId(preferredBoardId || "");
      setCreatingBoard(false);
      setAddingNode(false);
      setEditingNodeId(null);
      setConfirmDeleteBoard(false);
      return;
    }
    if (activeFolderId && activeFolderId !== folderId) {
      setFolderId(activeFolderId);
    } else if (!folderId && defaultFolderId) {
      setFolderId(defaultFolderId);
    }
  }, [project?.projectId, activeFolderId, defaultFolderId]);

  useEffect(() => {
    if (preferredBoardId) {
      setSelectedBoardId(preferredBoardId);
    }
  }, [preferredBoardId]);

  const loadBoardsAndCurrent = useCallback(
    async (targetBoardId?: string) => {
      if (!project || !folderId) return;
      const seq = ++loadSeqRef.current;
      setLoading(true);
      try {
        const listRes = await fetchProjectTaskBoards(project.projectId, folderId);
        if (loadSeqRef.current !== seq) return;
        setBoards(listRes.boards);
        const pickId =
          targetBoardId && listRes.boards.some((b) => b.id === targetBoardId)
            ? targetBoardId
            : preferredBoardId && listRes.boards.some((b) => b.id === preferredBoardId)
              ? preferredBoardId
              : selectedBoardId && listRes.boards.some((b) => b.id === selectedBoardId)
                ? selectedBoardId
                : listRes.boards[0]?.id || "";
        setSelectedBoardId(pickId);
        if (pickId) {
          const detail = await fetchProjectTaskBoard(project.projectId, pickId, folderId);
          if (loadSeqRef.current !== seq) return;
          setBoard(detail.board);
        } else {
          setBoard(null);
        }
      } catch (err) {
        if (loadSeqRef.current === seq) {
          onError?.(err instanceof Error ? err.message : uiText("读取任务板失败"));
        }
      } finally {
        if (loadSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [project?.projectId, folderId, preferredBoardId, selectedBoardId, onError]
  );

  useEffect(() => {
    void loadBoardsAndCurrent();
  }, [project?.projectId, folderId, refreshSeq]);

  const handleSelectBoard = async (nextId: string) => {
    setSelectedBoardId(nextId);
    setConfirmDeleteBoard(false);
    setAddingNode(false);
    setEditingNodeId(null);
    if (!project || !nextId) {
      setBoard(null);
      return;
    }
    setLoading(true);
    try {
      const detail = await fetchProjectTaskBoard(project.projectId, nextId, folderId);
      setBoard(detail.board);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : uiText("读取任务板失败"));
    } finally {
      setLoading(false);
    }
  };

  const resetNodeForm = () => {
    setNodeTitle("");
    setNodeDesc("");
    setNodeDeps([]);
    setNodePaths("");
    setNodeVerify("");
    setNodeContractNotes("");
    setAddingNode(false);
    setEditingNodeId(null);
  };

  const handleCreateBoard = async () => {
    if (!project || !newBoardTitle.trim() || submitting) return;
    setSubmitting(true);
    try {
      const firstTitle = newBoardFirstTask.trim();
      const created = await createProjectTaskBoard(project.projectId, {
        folderId,
        title: newBoardTitle.trim(),
        ...(newBoardSummary.trim() ? { summary: newBoardSummary.trim() } : {}),
        ...(firstTitle ? { nodes: [{ id: "T1", title: firstTitle, description: firstTitle }] } : {})
      });
      setCreatingBoard(false);
      setNewBoardTitle("");
      setNewBoardSummary("");
      setNewBoardFirstTask("");
      setSelectedBoardId(created.board.id);
      setBoard(created.board);
      await loadBoardsAndCurrent(created.board.id);
      onNotify?.(uiText("已创建任务板：{0}", created.board.title), "info");
    } catch (err) {
      onError?.(err instanceof Error ? err.message : uiText("创建任务板失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteBoard = async () => {
    if (!project || !board || submitting) return;
    setSubmitting(true);
    try {
      const deletedTitle = board.title;
      await deleteProjectTaskBoard(project.projectId, board.id, folderId);
      setConfirmDeleteBoard(false);
      setSelectedBoardId("");
      setBoard(null);
      await loadBoardsAndCurrent("");
      onNotify?.(uiText("已删除任务板：{0}", deletedTitle), "info");
    } catch (err) {
      onError?.(err instanceof Error ? err.message : uiText("删除任务板失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const startAddNode = () => {
    resetNodeForm();
    const lastNode = board?.nodes[board.nodes.length - 1];
    if (lastNode) {
      setNodeDeps([lastNode.id]);
    }
    setAddingNode(true);
    scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    window.setTimeout(() => nodeTitleInputRef.current?.focus(), 20);
  };

  const startEditNode = (node: TaskBoardNodeView) => {
    setAddingNode(false);
    setEditingNodeId(node.id);
    setNodeTitle(node.title);
    setNodeDesc(node.description || "");
    setNodeDeps(node.dependsOn);
    setNodePaths((node.ownedPaths ?? []).join(", "));
    setNodeVerify(node.verification || "");
    setNodeContractNotes(node.contractNotes || "");
  };

  const handleSaveNode = async () => {
    if (!project || !board || !nodeTitle.trim() || submitting) return;
    setSubmitting(true);
    const parsedPaths = nodePaths
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      if (editingNodeId) {
        const res = await updateProjectTaskNode(project.projectId, board.id, editingNodeId, {
          folderId,
          title: nodeTitle.trim(),
          description: nodeDesc.trim(),
          dependsOn: nodeDeps,
          ownedPaths: parsedPaths,
          verification: nodeVerify.trim(),
          contractNotes: nodeContractNotes.trim()
        });
        setBoard(res.board);
        resetNodeForm();
        await loadBoardsAndCurrent(board.id);
      } else {
        const res = await addProjectTaskNode(project.projectId, board.id, {
          folderId,
          title: nodeTitle.trim(),
          description: nodeDesc.trim() || nodeTitle.trim(),
          dependsOn: nodeDeps,
          ownedPaths: parsedPaths,
          verification: nodeVerify.trim()
        });
        setBoard(res.board);
        resetNodeForm();
        await loadBoardsAndCurrent(board.id);
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : uiText("保存任务节点失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickStatusChange = async (nodeId: string, status: TaskNodeStatus) => {
    if (!project || !board) return;
    try {
      const res = await updateProjectTaskNode(project.projectId, board.id, nodeId, {
        folderId,
        status
      });
      setBoard(res.board);
      await loadBoardsAndCurrent(board.id);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : uiText("更新节点状态失败"));
    }
  };

  const handleDeleteNode = async (nodeId: string) => {
    if (!project || !board || submitting) return;
    setSubmitting(true);
    try {
      const res = await deleteProjectTaskNode(project.projectId, board.id, nodeId, folderId);
      setBoard(res.board);
      if (editingNodeId === nodeId) resetNodeForm();
      await loadBoardsAndCurrent(board.id);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : uiText("删除节点失败"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleExecuteNode = async (node: TaskBoardNodeView, mode: "current" | "new_session") => {
    if (!project || !board || relayBusyNodeId) return;
    setRelayBusyNodeId(node.id);
    try {
      const res = await fetchProjectTaskNodeRelayBrief(project.projectId, board.id, node.id, folderId);
      if (mode === "new_session" && onRelayInNewSession) {
        await onRelayInNewSession({
          boardId: board.id,
          nodeId: node.id,
          title: `[${node.id}] ${node.title}`,
          prompt: res.prompt,
          folderId
        });
      } else if (onRunInCurrentSession) {
        await onRunInCurrentSession(res.prompt);
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : uiText("启动节点执行失败"));
    } finally {
      setRelayBusyNodeId(null);
    }
  };

  const handleRunBoardWithGoal = async () => {
    if (!board || !onRunInCurrentSession) return;
    const cmd = `/goal --board ${board.id} ${uiText("按依赖顺序完成任务板「{0}」全部必选节点并逐项写回契约笔记与验证证据", board.title)}`;
    await onRunInCurrentSession(cmd);
  };

  const layers = useMemo(() => {
    if (!board) return [];
    const grouped = new Map<number, TaskBoardNodeView[]>();
    for (const node of board.nodes) {
      const list = grouped.get(node.layer) ?? [];
      list.push(node);
      grouped.set(node.layer, list);
    }
    return Array.from(grouped.entries()).sort((a, b) => a[0] - b[0]);
  }, [board]);

  const nodeStatusMap = useMemo(() => {
    const map = new Map<string, TaskNodeStatus>();
    for (const n of board?.nodes ?? []) {
      map.set(n.id, n.status);
    }
    return map;
  }, [board]);

  if (!project) {
    return (
      <div class="tb-panel">
        <div class="tb-empty-state">
          <h4>{uiText("需要项目工作区")}</h4>
          <p>{uiText("持久化任务板存储在项目目录的 .pi/tasks/ 下，请先打开或关联一个项目。")}</p>
        </div>
      </div>
    );
  }

  const finishedCount = board ? board.stats.done + board.stats.skipped : 0;
  const totalCount = board ? board.stats.total : 0;
  const progressPct = totalCount > 0 ? Math.round((finishedCount / totalCount) * 100) : 0;

  const renderNodeEditor = (excludeSelfId?: string) => {
    const candidateDeps = (board?.nodes ?? []).filter((n) => n.id !== excludeSelfId);
    return (
      <div class="tb-form-card">
        <div class="tb-form-title">
          {excludeSelfId ? uiText("编辑节点 {0}", excludeSelfId) : uiText("新增 DAG 任务节点")}
        </div>
        <input
          ref={nodeTitleInputRef}
          type="text"
          class="tb-input"
          placeholder={uiText("节点标题（例如：实现后端 API 与鉴权校验）")}
          value={nodeTitle}
          onInput={(e) => setNodeTitle((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.isComposing && nodeTitle.trim()) {
              e.preventDefault();
              void handleSaveNode();
            }
          }}
        />
        <textarea
          class="tb-textarea"
          placeholder={uiText("节点具体说明、接口边界与交付物…")}
          value={nodeDesc}
          onInput={(e) => setNodeDesc((e.target as HTMLTextAreaElement).value)}
        />
        {candidateDeps.length > 0 ? (
          <div>
            <div class="tb-contract-label" style={{ marginBottom: "4px" }}>
              {uiText("前置依赖节点（无环 DAG）")}
            </div>
            <div class="tb-deps-picker">
              {candidateDeps.map((cand) => {
                const checked = nodeDeps.includes(cand.id);
                return (
                  <label key={cand.id} class={`tb-dep-check ${checked ? "is-checked" : ""}`}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setNodeDeps((prev) =>
                          prev.includes(cand.id) ? prev.filter((x) => x !== cand.id) : [...prev, cand.id]
                        )
                      }
                    />
                    <span class="mono">{cand.id}</span>
                    <span>{cand.title.slice(0, 24)}</span>
                  </label>
                );
              })}
            </div>
          </div>
        ) : null}
        <input
          type="text"
          class="tb-input mono"
          placeholder={uiText("建议文件范围（逗号分隔，例如 src/api.ts, src/types.ts）")}
          value={nodePaths}
          onInput={(e) => setNodePaths((e.target as HTMLInputElement).value)}
        />
        <input
          type="text"
          class="tb-input mono"
          placeholder={uiText("预期验证命令或验收口径（例如 npm test）")}
          value={nodeVerify}
          onInput={(e) => setNodeVerify((e.target as HTMLInputElement).value)}
        />
        {excludeSelfId ? (
          <textarea
            class="tb-textarea"
            placeholder={uiText("契约笔记（供下游依赖节点或新会话继承的关键约定）…")}
            value={nodeContractNotes}
            onInput={(e) => setNodeContractNotes((e.target as HTMLTextAreaElement).value)}
          />
        ) : null}
        <div class="tb-form-actions">
          <button type="button" class="btn-ghost-sm" onClick={resetNodeForm}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-primary btn-xs"
            disabled={!nodeTitle.trim() || submitting}
            onClick={() => void handleSaveNode()}
          >
            {submitting ? uiText("保存中…") : uiText("保存节点")}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div class="tb-panel">
      <div class="tb-toolbar">
        {project.folders.length > 1 ? (
          <select
            class="tb-select"
            aria-label={uiText("选择任务板所在目录")}
            value={folderId}
            onChange={(e) => setFolderId((e.target as HTMLSelectElement).value)}
          >
            {project.folders.map((f) => (
              <option key={f.folderId} value={f.folderId}>
                {f.name}
              </option>
            ))}
          </select>
        ) : null}

        {boards.length > 0 ? (
          <select
            class="tb-select"
            aria-label={uiText("切换任务板")}
            value={selectedBoardId}
            onChange={(e) => void handleSelectBoard((e.target as HTMLSelectElement).value)}
          >
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title} ({b.stats.done + b.stats.skipped}/{b.stats.total})
              </option>
            ))}
          </select>
        ) : null}

        <button
          type="button"
          class="btn-secondary btn-xs"
          onClick={() => {
            setCreatingBoard((v) => {
              const next = !v;
              if (next) {
                scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
                window.setTimeout(() => boardTitleInputRef.current?.focus(), 20);
              }
              return next;
            });
            resetNodeForm();
          }}
        >
          <PlusIcon size={12} />
          <span>{uiText("新建任务板")}</span>
        </button>

        <div class="tb-toolbar-spacer" />

        {board && board.stats.requiredRemaining > 0 && onRunInCurrentSession ? (
          <button
            type="button"
            class="btn-primary btn-xs"
            disabled={busy}
            onClick={() => void handleRunBoardWithGoal()}
            data-tooltip={uiText("启动 /goal --board {0}，未完成全部必选节点前硬阻断提前结束", board.id)}
          >
            <TargetIcon size={12} />
            <span>{uiText("按 /goal 推进全板")}</span>
          </button>
        ) : null}

        <button
          type="button"
          class="btn-ghost btn-icon-xs"
          disabled={loading}
          onClick={() => void loadBoardsAndCurrent(selectedBoardId)}
          aria-label={uiText("刷新任务板")}
          data-tooltip={uiText("刷新任务板")}
        >
          <RefreshIcon size={13} />
        </button>
      </div>

      {board ? (
        <div class="tb-summary-card">
          <div class="tb-summary-top">
            <div class="tb-board-title-wrap">
              <div class="tb-board-title-row">
                <h3 class="tb-board-title">{board.title}</h3>
                <span class="tb-path-pill mono">.pi/tasks/{board.id}.json</span>
              </div>
              {board.summary ? <p class="tb-board-desc">{board.summary}</p> : null}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
              <button type="button" class="btn-secondary btn-xs" onClick={startAddNode}>
                <PlusIcon size={11} />
                <span>{uiText("添加节点")}</span>
              </button>
              {confirmDeleteBoard ? (
                <>
                  <button
                    type="button"
                    class="btn-danger-sm"
                    disabled={submitting}
                    onClick={() => void handleDeleteBoard()}
                  >
                    {uiText("确认删除")}
                  </button>
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => setConfirmDeleteBoard(false)}
                  >
                    {uiText("取消")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  class="btn-ghost btn-icon-xs"
                  aria-label={uiText("删除任务板")}
                  data-tooltip={uiText("删除任务板文件")}
                  onClick={() => setConfirmDeleteBoard(true)}
                >
                  <CloseIcon size={13} />
                </button>
              )}
            </div>
          </div>

          <div class="tb-progress-row">
            <div class="tb-progress-track" role="progressbar" aria-valuenow={progressPct} aria-valuemin={0} aria-valuemax={100}>
              <div
                class={`tb-progress-fill ${progressPct === 100 && totalCount > 0 ? "is-done" : ""}`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
            <span class="mono" style={{ fontSize: "11px", color: "var(--ink-2)" }}>
              {finishedCount}/{totalCount} ({progressPct}%)
            </span>
          </div>

          <div class="tb-stat-pills">
            <span class={`tb-stat-pill ${board.stats.ready > 0 ? "is-ready" : ""}`}>
              {uiText("就绪 {0}", board.stats.ready)}
            </span>
            <span class="tb-stat-pill">{uiText("进行中 {0}", board.stats.inProgress)}</span>
            <span class={`tb-stat-pill ${board.stats.done > 0 ? "is-done" : ""}`}>
              <CheckIcon size={11} />
              <span>{uiText("完成 {0}", board.stats.done)}</span>
            </span>
            {board.stats.blocked > 0 ? (
              <span class="tb-stat-pill is-blocked">{uiText("受阻 {0}", board.stats.blocked)}</span>
            ) : null}
          </div>
        </div>
      ) : null}

      <div ref={scrollRef} class="tb-scroll">
        {creatingBoard ? (
          <div class="tb-form-card">
            <div class="tb-form-title">{uiText("创建跨会话持久化任务板 (.pi/tasks/)")}</div>
            <input
              ref={boardTitleInputRef}
              type="text"
              class="tb-input"
              placeholder={uiText("任务板标题（例如：支付模块重构与全链路验收）")}
              value={newBoardTitle}
              onInput={(e) => setNewBoardTitle((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.isComposing && newBoardTitle.trim()) {
                  e.preventDefault();
                  void handleCreateBoard();
                }
              }}
            />
            <textarea
              class="tb-textarea"
              placeholder={uiText("总目标与关键架构约束（选填，会自动注入各接力会话）…")}
              value={newBoardSummary}
              onInput={(e) => setNewBoardSummary((e.target as HTMLTextAreaElement).value)}
            />
            <input
              type="text"
              class="tb-input"
              placeholder={uiText("首个节点 T1 标题（选填，例如：梳理数据模型与接口契约）")}
              value={newBoardFirstTask}
              onInput={(e) => setNewBoardFirstTask((e.target as HTMLInputElement).value)}
            />
            <div class="tb-form-actions">
              <button type="button" class="btn-ghost-sm" onClick={() => setCreatingBoard(false)}>
                {uiText("取消")}
              </button>
              <button
                type="button"
                class="btn-primary btn-xs"
                disabled={!newBoardTitle.trim() || submitting}
                onClick={() => void handleCreateBoard()}
              >
                {submitting ? uiText("创建中…") : uiText("创建任务板")}
              </button>
            </div>
          </div>
        ) : null}

        {addingNode && board ? renderNodeEditor() : null}

        {board ? (
          board.nodes.length > 0 ? (
            layers.map(([layerIndex, layerNodes]) => (
              <div key={layerIndex} class="tb-layer-group">
                <div class="tb-layer-header">
                  <span>{uiText("拓扑阶段 L{0}", layerIndex)}</span>
                  <span class="tb-layer-line" />
                </div>

                {layerNodes.map((node) =>
                  editingNodeId === node.id ? (
                    <div key={node.id}>{renderNodeEditor(node.id)}</div>
                  ) : (
                    <article
                      key={node.id}
                      class={`tb-node-card st-${node.status} ${node.ready ? "is-ready" : ""}`}
                      data-node-id={node.id}
                    >
                      <div class="tb-node-head">
                        <div class="tb-node-title-group">
                          <span class="tb-node-id mono">{node.id}</span>
                          <span class="tb-node-title">{node.title}</span>
                          {node.ready ? <span class="tb-ready-badge">{uiText("就绪")}</span> : null}
                        </div>

                        <select
                          class="tb-status-select"
                          aria-label={uiText("节点 {0} 状态", node.id)}
                          value={node.status}
                          onChange={(e) =>
                            void handleQuickStatusChange(
                              node.id,
                              (e.target as HTMLSelectElement).value as TaskNodeStatus
                            )
                          }
                        >
                          {NODE_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {uiText(opt.label)}
                            </option>
                          ))}
                        </select>
                      </div>

                      {node.description && node.description !== node.title ? (
                        <p class="tb-node-desc">{node.description}</p>
                      ) : null}

                      {node.dependsOn.length > 0 ||
                      (node.ownedPaths && node.ownedPaths.length > 0) ||
                      (node.changedFiles && node.changedFiles.length > 0) ? (
                        <div class="tb-meta-row">
                          {node.dependsOn.map((depId) => {
                            const depStatus = nodeStatusMap.get(depId);
                            const resolved = depStatus === "done" || depStatus === "skipped";
                            return (
                              <span
                                key={depId}
                                class={`tb-dep-pill mono ${resolved ? "is-resolved" : "is-pending"}`}
                              >
                                {resolved ? "✓" : "⏳"} {uiText("依赖")} {depId}
                              </span>
                            );
                          })}
                          {[...new Set([...(node.changedFiles ?? []), ...(node.ownedPaths ?? [])])].map(
                            (relPath) => (
                              <button
                                key={relPath}
                                type="button"
                                class="tb-file-pill mono"
                                onClick={() => onOpenFile?.(folderId, relPath)}
                                data-tooltip={uiText("在工作台打开 {0}", relPath)}
                              >
                                <FileCodeIcon size={11} />
                                <span>{relPath}</span>
                              </button>
                            )
                          )}
                        </div>
                      ) : null}

                      {node.contractNotes ? (
                        <div class="tb-contract-box">
                          <span class="tb-contract-label">{uiText("交付契约笔记 (Contract Notes)")}</span>
                          <span>{node.contractNotes}</span>
                        </div>
                      ) : null}

                      {node.verificationResult ? (
                        <div class="tb-contract-box" style={{ borderLeftColor: "var(--success)" }}>
                          <span class="tb-contract-label">{uiText("已通过验证")}</span>
                          <span class="mono">{node.verificationResult}</span>
                        </div>
                      ) : node.verification ? (
                        <div class="tb-meta-row">
                          <span class="tb-path-pill mono">
                            {uiText("验收")}: {node.verification}
                          </span>
                        </div>
                      ) : null}

                      <div class="tb-node-actions">
                        <div class="tb-node-actions-left">
                          {node.status !== "done" && node.status !== "skipped" ? (
                            <>
                              {onRunInCurrentSession ? (
                                <button
                                  type="button"
                                  class="btn-secondary btn-xs"
                                  disabled={busy || relayBusyNodeId === node.id}
                                  onClick={() => void handleExecuteNode(node, "current")}
                                >
                                  {uiText("当前会话执行")}
                                </button>
                              ) : null}
                              {onRelayInNewSession ? (
                                <button
                                  type="button"
                                  class="btn-primary btn-xs"
                                  disabled={relayBusyNodeId === node.id}
                                  onClick={() => void handleExecuteNode(node, "new_session")}
                                  data-tooltip={uiText("开启全新干净上下文会话，并自动注入前置契约笔记与本节点目标")}
                                >
                                  {relayBusyNodeId === node.id
                                    ? uiText("准备接力…")
                                    : uiText("开新会话接力")}
                                </button>
                              ) : null}
                            </>
                          ) : null}
                        </div>

                        <div class="tb-node-actions-right">
                          <button
                            type="button"
                            class="btn-ghost btn-icon-xs"
                            aria-label={uiText("编辑节点 {0}", node.id)}
                            data-tooltip={uiText("编辑节点与契约笔记")}
                            onClick={() => startEditNode(node)}
                          >
                            <PencilIcon size={12} />
                          </button>
                          <button
                            type="button"
                            class="btn-ghost btn-icon-xs"
                            aria-label={uiText("删除节点 {0}", node.id)}
                            data-tooltip={uiText("删除节点")}
                            onClick={() => void handleDeleteNode(node.id)}
                          >
                            <CloseIcon size={12} />
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                )}
              </div>
            ))
          ) : (
            <div class="tb-empty-state">
              <h4>{uiText("任务板尚无节点")}</h4>
              <p>{uiText("点击右上角「添加节点」拆解步骤与前置依赖，或让 Agent 通过 task_board 工具自动写入。")}</p>
              <button type="button" class="btn-primary btn-xs" onClick={startAddNode}>
                <PlusIcon size={12} />
                <span>{uiText("添加第一个节点")}</span>
              </button>
            </div>
          )
        ) : !creatingBoard ? (
          <div class="tb-empty-state">
            <TargetIcon size={24} />
            <h4>{uiText("跨会话持久化任务图 (.pi/tasks/)")}</h4>
            <p>
              {uiText(
                "将复杂工程拆解为带依赖关系的 DAG 节点落盘到仓库中：前置节点完成后沉淀契约笔记，随时可开启全新干净会话无缝接力，彻底告别长对话上下文腐烂。"
              )}
            </p>
            <button
              type="button"
              class="btn-primary btn-xs"
              onClick={() => setCreatingBoard(true)}
            >
              <PlusIcon size={12} />
              <span>{uiText("新建第一个任务板")}</span>
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
