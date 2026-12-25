import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type {
  StructuredPlanPayload,
  TaskBoardDocument,
  TaskBoardNode,
  TaskBoardNodeView,
  TaskBoardStats,
  TaskBoardStatus,
  TaskBoardSummary,
  TaskBoardView,
  TaskNodeStatus
} from "../shared/types.js";
import { writeAtomicSecure } from "./state-files.js";

const BOARD_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9-_]{0,63}$/;
const NODE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9-_]{0,47}$/;
const MAX_BOARD_FILE_BYTES = 512 * 1024;
const MAX_NODES_PER_BOARD = 120;
const MAX_PATHS_PER_NODE = 80;

const VALID_NODE_STATUSES = new Set<TaskNodeStatus>([
  "todo",
  "in_progress",
  "blocked",
  "done",
  "skipped"
]);
const VALID_BOARD_STATUSES = new Set<TaskBoardStatus>(["active", "completed", "archived"]);

export interface TaskNodeInput {
  id?: string;
  title: string;
  description?: string;
  status?: TaskNodeStatus;
  dependsOn?: string[];
  required?: boolean;
  ownedPaths?: string[];
  verification?: string;
  contractNotes?: string;
  changedFiles?: string[];
  verificationResult?: string;
  lastSessionId?: string;
}

export interface CreateTaskBoardInput {
  boardId?: string;
  title: string;
  summary?: string;
  sourcePlanTitle?: string;
  nodes?: TaskNodeInput[];
}

export interface UpdateTaskNodePatch {
  title?: string;
  description?: string;
  status?: TaskNodeStatus;
  dependsOn?: string[];
  required?: boolean;
  ownedPaths?: string[];
  verification?: string;
  contractNotes?: string;
  changedFiles?: string[];
  verificationResult?: string;
  lastSessionId?: string;
}

export interface GoalBoardGateVerdict {
  ok: boolean;
  boardId: string;
  boardTitle?: string;
  error?: string;
  remainingNodes?: Array<{
    id: string;
    title: string;
    status: TaskNodeStatus;
    ready: boolean;
  }>;
}

export function isValidTaskBoardId(boardId: string): boolean {
  return BOARD_ID_RE.test(boardId);
}

export function slugifyTaskBoardId(rawTitle: string, fallbackPrefix = "board"): string {
  const ascii = rawTitle
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 44);
  if (ascii && /^[a-z0-9]/.test(ascii)) {
    return ascii;
  }
  const stamp = Date.now().toString(36).slice(-6);
  return `${fallbackPrefix}-${stamp}`;
}

function clampString(value: unknown, maxLen: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

function sanitizeStringArray(value: unknown, maxItems: number, maxItemLen = 320): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const clean = item.trim().slice(0, maxItemLen);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function isInsideRealRoot(candidateReal: string, rootReal: string): boolean {
  const rel = relative(rootReal, candidateReal);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function resolveConfinedTasksDir(
  workspaceRoot: string,
  authorizedRoots?: readonly string[],
  createIfMissing = false
): { realWorkspace: string; tasksDir: string } {
  if (!workspaceRoot || !existsSync(workspaceRoot)) {
    throw new Error("工作区目录不存在。");
  }
  const realWorkspace = realpathSync(workspaceRoot);
  if (authorizedRoots && authorizedRoots.length > 0) {
    const allowed = authorizedRoots.some((root) => {
      try {
        if (!existsSync(root)) return false;
        return isInsideRealRoot(realWorkspace, realpathSync(root));
      } catch {
        return false;
      }
    });
    if (!allowed) {
      throw new Error("任务板目录超出当前会话授权项目范围。");
    }
  }

  const piDir = join(realWorkspace, ".pi");
  if (existsSync(piDir)) {
    const piStat = lstatSync(piDir);
    if (piStat.isSymbolicLink() || !isInsideRealRoot(realpathSync(piDir), realWorkspace)) {
      throw new Error("检测到非法的 .pi 符号链接，已拒绝访问任务板目录。");
    }
  } else if (createIfMissing) {
    mkdirSync(piDir, { recursive: true });
  }

  const tasksDir = join(piDir, "tasks");
  if (existsSync(tasksDir)) {
    const tasksStat = lstatSync(tasksDir);
    if (tasksStat.isSymbolicLink() || !isInsideRealRoot(realpathSync(tasksDir), realWorkspace)) {
      throw new Error("检测到非法的 .pi/tasks 符号链接，已拒绝访问任务板目录。");
    }
  } else if (createIfMissing) {
    mkdirSync(tasksDir, { recursive: true });
  }

  return { realWorkspace, tasksDir };
}

function assertSafeBoardFilePath(tasksDir: string, boardId: string): string {
  const cleanId = boardId.trim();
  if (!isValidTaskBoardId(cleanId)) {
    throw new Error(`无效的任务板 ID「${boardId}」（仅允许字母、数字、连字符与下划线，最长 64 字符）。`);
  }
  const filePath = join(tasksDir, `${cleanId}.json`);
  if (existsSync(filePath)) {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`任务板文件「${cleanId}.json」不是普通文件，已拒绝访问。`);
    }
    if (st.size > MAX_BOARD_FILE_BYTES) {
      throw new Error(`任务板文件「${cleanId}.json」超过 512 KiB 大小限制。`);
    }
  }
  return filePath;
}

function isCompletedLike(status: TaskNodeStatus): boolean {
  return status === "done" || status === "skipped";
}

/**
 * Validates acyclic DAG constraints via Kahn's topological sort and projects derived
 * `layer`, `ready`, `unresolvedDeps`, and board `stats`.
 */
export function validateAndProjectTaskBoard(doc: TaskBoardDocument): TaskBoardView {
  if (doc.nodes.length > MAX_NODES_PER_BOARD) {
    throw new Error(`单个任务板最多支持 ${MAX_NODES_PER_BOARD} 个节点。`);
  }

  const nodeById = new Map<string, TaskBoardNode>();
  for (const node of doc.nodes) {
    if (!NODE_ID_RE.test(node.id)) {
      throw new Error(`无效的任务节点 ID「${node.id}」（仅允许字母、数字、连字符与下划线）。`);
    }
    if (nodeById.has(node.id)) {
      throw new Error(`任务节点 ID 重复：「${node.id}」。`);
    }
    if (!node.title.trim()) {
      throw new Error(`任务节点「${node.id}」缺少标题。`);
    }
    if (!VALID_NODE_STATUSES.has(node.status)) {
      throw new Error(`任务节点「${node.id}」状态无效：${String(node.status)}`);
    }
    nodeById.set(node.id, node);
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const dedupedDeps = new Map<string, string[]>();

  for (const node of doc.nodes) {
    inDegree.set(node.id, 0);
    dependents.set(node.id, []);
  }

  for (const node of doc.nodes) {
    const seenDeps = new Set<string>();
    const cleanDeps: string[] = [];
    for (const rawDep of node.dependsOn) {
      const depId = rawDep.trim();
      if (!depId || seenDeps.has(depId)) continue;
      if (depId === node.id) {
        throw new Error(`任务节点「${node.id}」不能依赖自身。`);
      }
      if (!nodeById.has(depId)) {
        throw new Error(`任务节点「${node.id}」引用了不存在的前置节点「${depId}」。`);
      }
      seenDeps.add(depId);
      cleanDeps.push(depId);
      inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
      dependents.get(depId)!.push(node.id);
    }
    dedupedDeps.set(node.id, cleanDeps);
  }

  const layerById = new Map<string, number>();
  const queue: string[] = [];
  for (const node of doc.nodes) {
    if ((inDegree.get(node.id) ?? 0) === 0) {
      queue.push(node.id);
      layerById.set(node.id, 0);
    }
  }

  let visited = 0;
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    visited++;
    const currentLayer = layerById.get(currentId) ?? 0;
    for (const nextId of dependents.get(currentId) ?? []) {
      const prevLayer = layerById.get(nextId) ?? 0;
      if (currentLayer + 1 > prevLayer) {
        layerById.set(nextId, currentLayer + 1);
      }
      const nextDeg = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) {
        queue.push(nextId);
      }
    }
  }

  if (visited < doc.nodes.length) {
    const cycleNodes = doc.nodes
      .filter((n) => (inDegree.get(n.id) ?? 0) > 0)
      .map((n) => n.id);
    throw new Error(`任务依赖存在环路（DAG 校验未通过）：${cycleNodes.join(" -> ")}`);
  }

  const stats: TaskBoardStats = {
    total: doc.nodes.length,
    done: 0,
    skipped: 0,
    inProgress: 0,
    blocked: 0,
    todo: 0,
    ready: 0,
    requiredRemaining: 0
  };

  const projectedNodes: TaskBoardNodeView[] = doc.nodes.map((node) => {
    const cleanDeps = dedupedDeps.get(node.id) ?? [];
    const unresolvedDeps = cleanDeps.filter((depId) => {
      const depNode = nodeById.get(depId);
      return !depNode || !isCompletedLike(depNode.status);
    });
    const ready = node.status === "todo" && unresolvedDeps.length === 0;
    const layer = layerById.get(node.id) ?? 0;

    if (node.status === "done") stats.done++;
    else if (node.status === "skipped") stats.skipped++;
    else if (node.status === "in_progress") stats.inProgress++;
    else if (node.status === "blocked") stats.blocked++;
    else stats.todo++;

    if (ready) stats.ready++;
    if (node.required !== false && !isCompletedLike(node.status)) {
      stats.requiredRemaining++;
    }

    return {
      ...node,
      dependsOn: cleanDeps,
      ready,
      layer,
      unresolvedDeps
    };
  });

  return {
    version: 1,
    id: doc.id,
    title: doc.title,
    ...(doc.summary ? { summary: doc.summary } : {}),
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
    ...(doc.sourcePlanTitle ? { sourcePlanTitle: doc.sourcePlanTitle } : {}),
    nodes: projectedNodes,
    stats
  };
}

function normalizeParsedBoard(raw: unknown, expectedId: string): TaskBoardDocument {
  if (!raw || typeof raw !== "object") {
    throw new Error(`任务板「${expectedId}」JSON 格式无效。`);
  }
  const obj = raw as Record<string, unknown>;
  const title = clampString(obj.title, 240);
  if (!title) {
    throw new Error(`任务板「${expectedId}」缺少标题。`);
  }
  const summary = clampString(obj.summary, 4000);
  const sourcePlanTitle = clampString(obj.sourcePlanTitle, 240);
  const rawStatus = typeof obj.status === "string" ? (obj.status as TaskBoardStatus) : "active";
  const status: TaskBoardStatus = VALID_BOARD_STATUSES.has(rawStatus) ? rawStatus : "active";
  const now = Date.now();
  const createdAt = typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : now;
  const updatedAt = typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt;

  const rawNodes = Array.isArray(obj.nodes) ? obj.nodes : [];
  const nodes: TaskBoardNode[] = rawNodes.map((entry, index) => {
    if (!entry || typeof entry !== "object") {
      throw new Error(`任务板「${expectedId}」第 ${index + 1} 个节点格式无效。`);
    }
    const n = entry as Record<string, unknown>;
    const id = clampString(n.id, 48) || `T${index + 1}`;
    const nodeTitle = clampString(n.title, 240);
    const description = clampString(n.description, 8000);
    const nodeStatusRaw = typeof n.status === "string" ? (n.status as TaskNodeStatus) : "todo";
    const nodeStatus: TaskNodeStatus = VALID_NODE_STATUSES.has(nodeStatusRaw) ? nodeStatusRaw : "todo";
    const dependsOn = sanitizeStringArray(n.dependsOn, MAX_NODES_PER_BOARD, 48) ?? [];
    const ownedPaths = sanitizeStringArray(n.ownedPaths, MAX_PATHS_PER_NODE, 320);
    const changedFiles = sanitizeStringArray(n.changedFiles, MAX_PATHS_PER_NODE, 320);
    const verification = clampString(n.verification, 2000);
    const contractNotes = clampString(n.contractNotes, 8000);
    const verificationResult = clampString(n.verificationResult, 4000);
    const lastSessionId = clampString(n.lastSessionId, 120);
    const nodeUpdatedAt = typeof n.updatedAt === "number" && Number.isFinite(n.updatedAt) ? n.updatedAt : updatedAt;

    return {
      id,
      title: nodeTitle,
      description,
      status: nodeStatus,
      dependsOn,
      ...(typeof n.required === "boolean" ? { required: n.required } : {}),
      ...(ownedPaths && ownedPaths.length > 0 ? { ownedPaths } : {}),
      ...(verification ? { verification } : {}),
      ...(contractNotes ? { contractNotes } : {}),
      ...(changedFiles && changedFiles.length > 0 ? { changedFiles } : {}),
      ...(verificationResult ? { verificationResult } : {}),
      ...(lastSessionId ? { lastSessionId } : {}),
      updatedAt: nodeUpdatedAt
    };
  });

  return {
    version: 1,
    id: expectedId,
    title,
    ...(summary ? { summary } : {}),
    status,
    createdAt,
    updatedAt,
    ...(sourcePlanTitle ? { sourcePlanTitle } : {}),
    nodes
  };
}

function stripViewToDocument(view: TaskBoardView, overrideStatus?: TaskBoardStatus): TaskBoardDocument {
  let nextStatus = overrideStatus ?? view.status;
  if (nextStatus !== "archived") {
    const allFinished =
      view.nodes.length > 0 && view.nodes.every((n) => isCompletedLike(n.status));
    if (allFinished && nextStatus === "active") {
      nextStatus = "completed";
    } else if (!allFinished && nextStatus === "completed") {
      nextStatus = "active";
    }
  }
  return {
    version: 1,
    id: view.id,
    title: view.title,
    ...(view.summary ? { summary: view.summary } : {}),
    status: nextStatus,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
    ...(view.sourcePlanTitle ? { sourcePlanTitle: view.sourcePlanTitle } : {}),
    nodes: view.nodes.map((node) => ({
      id: node.id,
      title: node.title,
      description: node.description,
      status: node.status,
      dependsOn: node.dependsOn,
      ...(typeof node.required === "boolean" ? { required: node.required } : {}),
      ...(node.ownedPaths && node.ownedPaths.length > 0 ? { ownedPaths: node.ownedPaths } : {}),
      ...(node.verification ? { verification: node.verification } : {}),
      ...(node.contractNotes ? { contractNotes: node.contractNotes } : {}),
      ...(node.changedFiles && node.changedFiles.length > 0 ? { changedFiles: node.changedFiles } : {}),
      ...(node.verificationResult ? { verificationResult: node.verificationResult } : {}),
      ...(node.lastSessionId ? { lastSessionId: node.lastSessionId } : {}),
      updatedAt: node.updatedAt
    }))
  };
}

function nextAutoNodeId(existingNodes: readonly { id: string }[]): string {
  const existing = new Set(existingNodes.map((n) => n.id));
  let idx = existingNodes.length + 1;
  while (existing.has(`T${idx}`)) {
    idx++;
  }
  return `T${idx}`;
}

/**
 * Builds a clean-context relay prompt for executing a single task board node in either
 * the current session or a brand-new session without context rot.
 */
export function buildTaskNodeRelayPrompt(board: TaskBoardView, nodeId: string): string {
  const target = board.nodes.find((n) => n.id === nodeId);
  if (!target) {
    throw new Error(`任务板「${board.id}」中不存在节点「${nodeId}」。`);
  }

  const nodeMap = new Map(board.nodes.map((n) => [n.id, n]));
  const upstreamIds = new Set<string>();
  const collectAncestors = (current: TaskBoardNodeView) => {
    for (const depId of current.dependsOn) {
      if (upstreamIds.has(depId)) continue;
      upstreamIds.add(depId);
      const dep = nodeMap.get(depId);
      if (dep) collectAncestors(dep);
    }
  };
  collectAncestors(target);

  const upstreamNodes = board.nodes
    .filter((n) => upstreamIds.has(n.id))
    .sort((a, b) => a.layer - b.layer);

  const lines: string[] = [
    `请推进持久化任务板 \`.pi/tasks/${board.id}.json\`（${board.title}）中的节点 **[${target.id}] ${target.title}**。`,
    ""
  ];

  if (board.summary) {
    lines.push(`### 任务板总目标`, board.summary, "");
  }

  if (upstreamNodes.length > 0) {
    lines.push(`### 前置依赖交付与契约笔记（直接复用，无需重复造轮子）`);
    for (const dep of upstreamNodes) {
      lines.push(`- **[${dep.id}] ${dep.title}**（状态：\`${dep.status}\`）`);
      if (dep.contractNotes) {
        lines.push(`  - 契约笔记：${dep.contractNotes}`);
      }
      if (dep.changedFiles && dep.changedFiles.length > 0) {
        lines.push(`  - 涉及文件：${dep.changedFiles.map((f) => `\`${f}\``).join(", ")}`);
      }
      if (dep.verificationResult) {
        lines.push(`  - 已过验证：${dep.verificationResult}`);
      }
    }
    lines.push("");
  }

  lines.push(`### 本次负责节点：[${target.id}] ${target.title}`);
  if (target.description) {
    lines.push(target.description);
  }
  if (target.ownedPaths && target.ownedPaths.length > 0) {
    lines.push(`- 建议文件范围：${target.ownedPaths.map((p) => `\`${p}\``).join(", ")}`);
  }
  if (target.verification) {
    lines.push(`- 验收要求：${target.verification}`);
  }

  lines.push(
    "",
    `### 执行与回写规约`,
    `1. 开工前先调用 \`task_board({ action: "claim_node", boardId: "${board.id}", nodeId: "${target.id}" })\` 标记进行中；`,
    `2. 聚焦完成本节点并运行对应验证；`,
    `3. 验证通过后调用 \`task_board({ action: "complete_node", boardId: "${board.id}", nodeId: "${target.id}", contractNotes: "<关键接口/改动约定>", changedFiles: [...], verificationResult: "<实际跑过的验证摘要>" })\` 写回契约笔记，供下游节点无缝继承。`
  );

  return lines.join("\n");
}

/**
 * Process-level serialized store for `.pi/tasks/<boardId>.json` inside workspace roots.
 * Treats task JSON files strictly as data (never executes embedded strings).
 */
export class TaskBoardStore {
  private readonly workspaceQueues = new Map<string, Promise<unknown>>();

  private enqueueWorkspace<T>(realWorkspace: string, fn: () => T | Promise<T>): Promise<T> {
    const prev = this.workspaceQueues.get(realWorkspace) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tracked = next.then(
      () => undefined,
      () => undefined
    );
    this.workspaceQueues.set(realWorkspace, tracked);
    tracked.finally(() => {
      if (this.workspaceQueues.get(realWorkspace) === tracked) {
        this.workspaceQueues.delete(realWorkspace);
      }
    });
    return next;
  }

  listBoards(workspaceRoot: string, authorizedRoots?: readonly string[]): TaskBoardSummary[] {
    const { tasksDir } = resolveConfinedTasksDir(workspaceRoot, authorizedRoots, false);
    if (!existsSync(tasksDir)) return [];

    const entries = readdirSync(tasksDir, { withFileTypes: true });
    const summaries: TaskBoardSummary[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const boardId = entry.name.slice(0, -".json".length);
      if (!isValidTaskBoardId(boardId)) continue;
      try {
        const filePath = join(tasksDir, entry.name);
        const st = statSync(filePath);
        if (st.size > MAX_BOARD_FILE_BYTES) continue;
        const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
        const doc = normalizeParsedBoard(parsed, boardId);
        const view = validateAndProjectTaskBoard(doc);
        summaries.push({
          id: view.id,
          title: view.title,
          ...(view.summary ? { summary: view.summary } : {}),
          status: view.status,
          createdAt: view.createdAt,
          updatedAt: view.updatedAt,
          ...(view.sourcePlanTitle ? { sourcePlanTitle: view.sourcePlanTitle } : {}),
          stats: view.stats
        });
      } catch {
        // Skip malformed user-edited files without breaking listing of valid boards.
      }
    }

    summaries.sort((a, b) => {
      const rank = (s: TaskBoardStatus) => (s === "active" ? 0 : s === "completed" ? 1 : 2);
      const rDiff = rank(a.status) - rank(b.status);
      if (rDiff !== 0) return rDiff;
      return b.updatedAt - a.updatedAt;
    });
    return summaries;
  }

  getBoard(workspaceRoot: string, boardId: string, authorizedRoots?: readonly string[]): TaskBoardView {
    const { tasksDir } = resolveConfinedTasksDir(workspaceRoot, authorizedRoots, false);
    const filePath = assertSafeBoardFilePath(tasksDir, boardId);
    if (!existsSync(filePath)) {
      throw new Error(`任务板「${boardId}」不存在。`);
    }
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    const doc = normalizeParsedBoard(raw, boardId.trim());
    return validateAndProjectTaskBoard(doc);
  }

  inspectGoalBoardGate(
    workspaceRoot: string,
    authorizedRoots: readonly string[] | undefined,
    boardId: string
  ): GoalBoardGateVerdict {
    const cleanId = boardId.trim();
    if (!isValidTaskBoardId(cleanId)) {
      return {
        ok: false,
        boardId: cleanId,
        error: `无效的任务板 ID「${boardId}」。`
      };
    }
    try {
      const view = this.getBoard(workspaceRoot, cleanId, authorizedRoots);
      const remaining = view.nodes
        .filter((n) => n.required !== false && !isCompletedLike(n.status))
        .map((n) => ({
          id: n.id,
          title: n.title,
          status: n.status,
          ready: n.ready
        }));
      if (remaining.length > 0) {
        return {
          ok: false,
          boardId: view.id,
          boardTitle: view.title,
          remainingNodes: remaining
        };
      }
      return {
        ok: true,
        boardId: view.id,
        boardTitle: view.title
      };
    } catch (err) {
      return {
        ok: false,
        boardId: cleanId,
        error: err instanceof Error ? err.message : "读取绑定任务板失败。"
      };
    }
  }

  async createBoard(
    workspaceRoot: string,
    input: CreateTaskBoardInput,
    authorizedRoots?: readonly string[]
  ): Promise<TaskBoardView> {
    const { realWorkspace, tasksDir } = resolveConfinedTasksDir(workspaceRoot, authorizedRoots, true);
    return this.enqueueWorkspace(realWorkspace, () => {
      const title = clampString(input.title, 240);
      if (!title) {
        throw new Error("请填写任务板标题。");
      }

      let boardId = input.boardId ? input.boardId.trim() : "";
      if (boardId) {
        const targetFile = assertSafeBoardFilePath(tasksDir, boardId);
        if (existsSync(targetFile)) {
          throw new Error(`任务板「${boardId}」已存在，请换一个 ID 或直接读取该任务板。`);
        }
      } else {
        const baseSlug = slugifyTaskBoardId(title);
        boardId = baseSlug;
        let suffix = 2;
        while (existsSync(join(tasksDir, `${boardId}.json`))) {
          boardId = `${baseSlug.slice(0, 56)}-${suffix}`;
          suffix++;
        }
      }

      const filePath = assertSafeBoardFilePath(tasksDir, boardId);
      const now = Date.now();
      const nodes: TaskBoardNode[] = [];
      for (const rawNode of input.nodes ?? []) {
        const nodeId = rawNode.id?.trim() || nextAutoNodeId(nodes);
        const nodeTitle = clampString(rawNode.title, 240);
        if (!nodeTitle) {
          throw new Error(`任务节点「${nodeId}」缺少标题。`);
        }
        const status: TaskNodeStatus =
          rawNode.status && VALID_NODE_STATUSES.has(rawNode.status) ? rawNode.status : "todo";
        const ownedPaths = sanitizeStringArray(rawNode.ownedPaths, MAX_PATHS_PER_NODE);
        const changedFiles = sanitizeStringArray(rawNode.changedFiles, MAX_PATHS_PER_NODE);
        const verification = clampString(rawNode.verification, 2000);
        const contractNotes = clampString(rawNode.contractNotes, 8000);
        const verificationResult = clampString(rawNode.verificationResult, 4000);
        const lastSessionId = clampString(rawNode.lastSessionId, 120);

        nodes.push({
          id: nodeId,
          title: nodeTitle,
          description: clampString(rawNode.description, 8000),
          status,
          dependsOn: sanitizeStringArray(rawNode.dependsOn, MAX_NODES_PER_BOARD, 48) ?? [],
          ...(typeof rawNode.required === "boolean" ? { required: rawNode.required } : {}),
          ...(ownedPaths && ownedPaths.length > 0 ? { ownedPaths } : {}),
          ...(verification ? { verification } : {}),
          ...(contractNotes ? { contractNotes } : {}),
          ...(changedFiles && changedFiles.length > 0 ? { changedFiles } : {}),
          ...(verificationResult ? { verificationResult } : {}),
          ...(lastSessionId ? { lastSessionId } : {}),
          updatedAt: now
        });
      }

      const summary = clampString(input.summary, 4000);
      const sourcePlanTitle = clampString(input.sourcePlanTitle, 240);
      const initialDoc: TaskBoardDocument = {
        version: 1,
        id: boardId,
        title,
        ...(summary ? { summary } : {}),
        status: "active",
        createdAt: now,
        updatedAt: now,
        ...(sourcePlanTitle ? { sourcePlanTitle } : {}),
        nodes
      };

      const projected = validateAndProjectTaskBoard(initialDoc);
      const toPersist = stripViewToDocument(projected);
      writeAtomicSecure(filePath, `${JSON.stringify(toPersist, null, 2)}\n`);
      return validateAndProjectTaskBoard(toPersist);
    });
  }

  async createBoardFromPlan(
    workspaceRoot: string,
    plan: StructuredPlanPayload,
    options?: {
      boardId?: string;
      dependencyMode?: "sequential" | "parallel";
      authorizedRoots?: readonly string[];
    }
  ): Promise<TaskBoardView> {
    const title = clampString(plan.title, 240) || "实施计划任务板";
    const steps = Array.isArray(plan.steps) && plan.steps.length > 0
      ? plan.steps
      : [{ title, detail: plan.summary }];
    const planFiles = Array.isArray(plan.files) ? plan.files : [];
    const verifications = Array.isArray(plan.verification)
      ? plan.verification.map((v) => v.trim()).filter(Boolean)
      : [];
    const sequential = (options?.dependencyMode ?? "sequential") !== "parallel";

    const nodes: TaskNodeInput[] = steps.map((step, index) => {
      const id = `T${index + 1}`;
      const stepTitle = clampString(step.title, 240) || `步骤 ${index + 1}`;
      const stepDetail = clampString(step.detail, 8000);
      const haystack = `${stepTitle}\n${stepDetail}`.toLowerCase();

      const matchedPaths = planFiles
        .filter((f) => {
          const clean = f.path.trim();
          if (!clean) return false;
          const base = clean.split("/").pop()?.toLowerCase() ?? "";
          return haystack.includes(clean.toLowerCase()) || (base.length >= 4 && haystack.includes(base));
        })
        .map((f) => f.path.trim());

      const isLast = index === steps.length - 1;
      const ownedPaths =
        matchedPaths.length > 0
          ? matchedPaths
          : index === 0 && planFiles.length > 0 && steps.length === 1
            ? planFiles.map((f) => f.path.trim())
            : undefined;

      return {
        id,
        title: stepTitle,
        description: stepDetail || stepTitle,
        dependsOn: sequential && index > 0 ? [`T${index}`] : [],
        required: true,
        ...(ownedPaths && ownedPaths.length > 0 ? { ownedPaths } : {}),
        ...(isLast && verifications.length > 0
          ? { verification: verifications.join(" ; ") }
          : {})
      };
    });

    return this.createBoard(
      workspaceRoot,
      {
        boardId: options?.boardId,
        title,
        summary: plan.summary,
        sourcePlanTitle: title,
        nodes
      },
      options?.authorizedRoots
    );
  }

  async updateBoardMeta(
    workspaceRoot: string,
    boardId: string,
    patch: {
      title?: string;
      summary?: string;
      status?: TaskBoardStatus;
      nodes?: TaskNodeInput[];
    },
    authorizedRoots?: readonly string[]
  ): Promise<TaskBoardView> {
    const { realWorkspace, tasksDir } = resolveConfinedTasksDir(workspaceRoot, authorizedRoots, false);
    return this.enqueueWorkspace(realWorkspace, () => {
      const filePath = assertSafeBoardFilePath(tasksDir, boardId);
      if (!existsSync(filePath)) {
        throw new Error(`任务板「${boardId}」不存在。`);
      }
      const existing = normalizeParsedBoard(JSON.parse(readFileSync(filePath, "utf8")) as unknown, boardId.trim());
      const now = Date.now();

      const nextTitle = patch.title !== undefined ? clampString(patch.title, 240) : existing.title;
      if (!nextTitle) {
        throw new Error("任务板标题不能为空。");
      }
      const nextSummary = patch.summary !== undefined ? clampString(patch.summary, 4000) : (existing.summary ?? "");
      const explicitStatus =
        patch.status && VALID_BOARD_STATUSES.has(patch.status) ? patch.status : undefined;

      let nextNodes = existing.nodes;
      if (Array.isArray(patch.nodes)) {
        const prevMap = new Map(existing.nodes.map((n) => [n.id, n]));
        const built: TaskBoardNode[] = [];
        for (const item of patch.nodes) {
          const id = item.id?.trim() || nextAutoNodeId(built);
          const prev = prevMap.get(id);
          const nodeTitle = clampString(item.title, 240);
          const status: TaskNodeStatus =
            item.status && VALID_NODE_STATUSES.has(item.status)
              ? item.status
              : (prev?.status ?? "todo");
          const ownedPaths =
            item.ownedPaths !== undefined
              ? sanitizeStringArray(item.ownedPaths, MAX_PATHS_PER_NODE)
              : prev?.ownedPaths;
          const changedFiles =
            item.changedFiles !== undefined
              ? sanitizeStringArray(item.changedFiles, MAX_PATHS_PER_NODE)
              : prev?.changedFiles;
          const verification =
            item.verification !== undefined
              ? clampString(item.verification, 2000)
              : (prev?.verification ?? "");
          const contractNotes =
            item.contractNotes !== undefined
              ? clampString(item.contractNotes, 8000)
              : (prev?.contractNotes ?? "");
          const verificationResult =
            item.verificationResult !== undefined
              ? clampString(item.verificationResult, 4000)
              : (prev?.verificationResult ?? "");
          const lastSessionId =
            item.lastSessionId !== undefined
              ? clampString(item.lastSessionId, 120)
              : (prev?.lastSessionId ?? "");

          built.push({
            id,
            title: nodeTitle,
            description:
              item.description !== undefined
                ? clampString(item.description, 8000)
                : (prev?.description ?? ""),
            status,
            dependsOn:
              item.dependsOn !== undefined
                ? (sanitizeStringArray(item.dependsOn, MAX_NODES_PER_BOARD, 48) ?? [])
                : (prev?.dependsOn ?? []),
            ...(typeof item.required === "boolean"
              ? { required: item.required }
              : typeof prev?.required === "boolean"
                ? { required: prev.required }
                : {}),
            ...(ownedPaths && ownedPaths.length > 0 ? { ownedPaths } : {}),
            ...(verification ? { verification } : {}),
            ...(contractNotes ? { contractNotes } : {}),
            ...(changedFiles && changedFiles.length > 0 ? { changedFiles } : {}),
            ...(verificationResult ? { verificationResult } : {}),
            ...(lastSessionId ? { lastSessionId } : {}),
            updatedAt: now
          });
        }
        nextNodes = built;
      }

      const candidate: TaskBoardDocument = {
        ...existing,
        title: nextTitle,
        ...(nextSummary ? { summary: nextSummary } : {}),
        ...(explicitStatus ? { status: explicitStatus } : {}),
        updatedAt: now,
        nodes: nextNodes
      };
      if (!nextSummary) {
        delete candidate.summary;
      }

      const projected = validateAndProjectTaskBoard(candidate);
      const toPersist = stripViewToDocument(projected, explicitStatus);
      writeAtomicSecure(filePath, `${JSON.stringify(toPersist, null, 2)}\n`);
      return validateAndProjectTaskBoard(toPersist);
    });
  }

  async addNode(
    workspaceRoot: string,
    boardId: string,
    nodeInput: TaskNodeInput,
    authorizedRoots?: readonly string[]
  ): Promise<{ board: TaskBoardView; node: TaskBoardNodeView }> {
    const { realWorkspace, tasksDir } = resolveConfinedTasksDir(workspaceRoot, authorizedRoots, false);
    return this.enqueueWorkspace(realWorkspace, () => {
      const filePath = assertSafeBoardFilePath(tasksDir, boardId);
      if (!existsSync(filePath)) {
        throw new Error(`任务板「${boardId}」不存在。`);
      }
      const existing = normalizeParsedBoard(JSON.parse(readFileSync(filePath, "utf8")) as unknown, boardId.trim());
      const now = Date.now();
      const nodeId = nodeInput.id?.trim() || nextAutoNodeId(existing.nodes);
      const nodeTitle = clampString(nodeInput.title, 240);
      if (!nodeTitle) {
        throw new Error("请填写任务节点标题。");
      }
      const status: TaskNodeStatus =
        nodeInput.status && VALID_NODE_STATUSES.has(nodeInput.status) ? nodeInput.status : "todo";
      const ownedPaths = sanitizeStringArray(nodeInput.ownedPaths, MAX_PATHS_PER_NODE);
      const changedFiles = sanitizeStringArray(nodeInput.changedFiles, MAX_PATHS_PER_NODE);
      const verification = clampString(nodeInput.verification, 2000);
      const contractNotes = clampString(nodeInput.contractNotes, 8000);
      const verificationResult = clampString(nodeInput.verificationResult, 4000);
      const lastSessionId = clampString(nodeInput.lastSessionId, 120);

      const newNode: TaskBoardNode = {
        id: nodeId,
        title: nodeTitle,
        description: clampString(nodeInput.description, 8000),
        status,
        dependsOn: sanitizeStringArray(nodeInput.dependsOn, MAX_NODES_PER_BOARD, 48) ?? [],
        ...(typeof nodeInput.required === "boolean" ? { required: nodeInput.required } : {}),
        ...(ownedPaths && ownedPaths.length > 0 ? { ownedPaths } : {}),
        ...(verification ? { verification } : {}),
        ...(contractNotes ? { contractNotes } : {}),
        ...(changedFiles && changedFiles.length > 0 ? { changedFiles } : {}),
        ...(verificationResult ? { verificationResult } : {}),
        ...(lastSessionId ? { lastSessionId } : {}),
        updatedAt: now
      };

      const candidate: TaskBoardDocument = {
        ...existing,
        updatedAt: now,
        nodes: [...existing.nodes, newNode]
      };
      const projected = validateAndProjectTaskBoard(candidate);
      const toPersist = stripViewToDocument(projected);
      writeAtomicSecure(filePath, `${JSON.stringify(toPersist, null, 2)}\n`);
      const finalBoard = validateAndProjectTaskBoard(toPersist);
      const createdNode = finalBoard.nodes.find((n) => n.id === nodeId)!;
      return { board: finalBoard, node: createdNode };
    });
  }

  async updateNode(
    workspaceRoot: string,
    boardId: string,
    nodeId: string,
    patch: UpdateTaskNodePatch,
    authorizedRoots?: readonly string[]
  ): Promise<{
    board: TaskBoardView;
    node: TaskBoardNodeView;
    newlyReadyNodes: TaskBoardNodeView[];
  }> {
    const { realWorkspace, tasksDir } = resolveConfinedTasksDir(workspaceRoot, authorizedRoots, false);
    return this.enqueueWorkspace(realWorkspace, () => {
      const filePath = assertSafeBoardFilePath(tasksDir, boardId);
      if (!existsSync(filePath)) {
        throw new Error(`任务板「${boardId}」不存在。`);
      }
      const existing = normalizeParsedBoard(JSON.parse(readFileSync(filePath, "utf8")) as unknown, boardId.trim());
      const beforeView = validateAndProjectTaskBoard(existing);
      const wasReadyIds = new Set(beforeView.nodes.filter((n) => n.ready).map((n) => n.id));

      const cleanNodeId = nodeId.trim();
      const idx = existing.nodes.findIndex((n) => n.id === cleanNodeId);
      if (idx < 0) {
        throw new Error(`任务板「${boardId}」中不存在节点「${cleanNodeId}」。`);
      }

      const prev = existing.nodes[idx]!;
      const now = Date.now();
      const nextTitle = patch.title !== undefined ? clampString(patch.title, 240) : prev.title;
      if (!nextTitle) {
        throw new Error("任务节点标题不能为空。");
      }
      const nextDescription =
        patch.description !== undefined ? clampString(patch.description, 8000) : prev.description;
      const nextStatus: TaskNodeStatus =
        patch.status !== undefined
          ? (() => {
              if (!VALID_NODE_STATUSES.has(patch.status)) {
                throw new Error(`无效的任务节点状态：${String(patch.status)}`);
              }
              return patch.status;
            })()
          : prev.status;

      const nextDependsOn =
        patch.dependsOn !== undefined
          ? (sanitizeStringArray(patch.dependsOn, MAX_NODES_PER_BOARD, 48) ?? [])
          : prev.dependsOn;
      const nextOwnedPaths =
        patch.ownedPaths !== undefined
          ? sanitizeStringArray(patch.ownedPaths, MAX_PATHS_PER_NODE)
          : prev.ownedPaths;
      const nextChangedFiles =
        patch.changedFiles !== undefined
          ? sanitizeStringArray(patch.changedFiles, MAX_PATHS_PER_NODE)
          : prev.changedFiles;
      const nextVerification =
        patch.verification !== undefined
          ? clampString(patch.verification, 2000)
          : (prev.verification ?? "");
      const nextContractNotes =
        patch.contractNotes !== undefined
          ? clampString(patch.contractNotes, 8000)
          : (prev.contractNotes ?? "");
      const nextVerificationResult =
        patch.verificationResult !== undefined
          ? clampString(patch.verificationResult, 4000)
          : (prev.verificationResult ?? "");
      const nextLastSessionId =
        patch.lastSessionId !== undefined
          ? clampString(patch.lastSessionId, 120)
          : (prev.lastSessionId ?? "");
      const nextRequired =
        typeof patch.required === "boolean" ? patch.required : prev.required;

      const updatedNode: TaskBoardNode = {
        id: prev.id,
        title: nextTitle,
        description: nextDescription,
        status: nextStatus,
        dependsOn: nextDependsOn,
        ...(typeof nextRequired === "boolean" ? { required: nextRequired } : {}),
        ...(nextOwnedPaths && nextOwnedPaths.length > 0 ? { ownedPaths: nextOwnedPaths } : {}),
        ...(nextVerification ? { verification: nextVerification } : {}),
        ...(nextContractNotes ? { contractNotes: nextContractNotes } : {}),
        ...(nextChangedFiles && nextChangedFiles.length > 0 ? { changedFiles: nextChangedFiles } : {}),
        ...(nextVerificationResult ? { verificationResult: nextVerificationResult } : {}),
        ...(nextLastSessionId ? { lastSessionId: nextLastSessionId } : {}),
        updatedAt: now
      };

      const nextNodes = [...existing.nodes];
      nextNodes[idx] = updatedNode;
      const candidate: TaskBoardDocument = {
        ...existing,
        updatedAt: now,
        nodes: nextNodes
      };

      const projected = validateAndProjectTaskBoard(candidate);
      const toPersist = stripViewToDocument(projected);
      writeAtomicSecure(filePath, `${JSON.stringify(toPersist, null, 2)}\n`);
      const finalBoard = validateAndProjectTaskBoard(toPersist);
      const finalNode = finalBoard.nodes.find((n) => n.id === cleanNodeId)!;
      const newlyReadyNodes = finalBoard.nodes.filter(
        (n) => n.ready && !wasReadyIds.has(n.id) && n.id !== cleanNodeId
      );

      return {
        board: finalBoard,
        node: finalNode,
        newlyReadyNodes
      };
    });
  }

  async deleteNode(
    workspaceRoot: string,
    boardId: string,
    nodeId: string,
    authorizedRoots?: readonly string[]
  ): Promise<TaskBoardView> {
    const { realWorkspace, tasksDir } = resolveConfinedTasksDir(workspaceRoot, authorizedRoots, false);
    return this.enqueueWorkspace(realWorkspace, () => {
      const filePath = assertSafeBoardFilePath(tasksDir, boardId);
      if (!existsSync(filePath)) {
        throw new Error(`任务板「${boardId}」不存在。`);
      }
      const existing = normalizeParsedBoard(JSON.parse(readFileSync(filePath, "utf8")) as unknown, boardId.trim());
      const cleanNodeId = nodeId.trim();
      if (!existing.nodes.some((n) => n.id === cleanNodeId)) {
        throw new Error(`任务板「${boardId}」中不存在节点「${cleanNodeId}」。`);
      }
      const now = Date.now();
      const remainingNodes = existing.nodes
        .filter((n) => n.id !== cleanNodeId)
        .map((n) => ({
          ...n,
          dependsOn: n.dependsOn.filter((dep) => dep !== cleanNodeId)
        }));
      const candidate: TaskBoardDocument = {
        ...existing,
        updatedAt: now,
        nodes: remainingNodes
      };
      const projected = validateAndProjectTaskBoard(candidate);
      const toPersist = stripViewToDocument(projected);
      writeAtomicSecure(filePath, `${JSON.stringify(toPersist, null, 2)}\n`);
      return validateAndProjectTaskBoard(toPersist);
    });
  }

  async deleteBoard(
    workspaceRoot: string,
    boardId: string,
    authorizedRoots?: readonly string[]
  ): Promise<void> {
    const { realWorkspace, tasksDir } = resolveConfinedTasksDir(workspaceRoot, authorizedRoots, false);
    return this.enqueueWorkspace(realWorkspace, () => {
      const filePath = assertSafeBoardFilePath(tasksDir, boardId);
      if (!existsSync(filePath)) {
        throw new Error(`任务板「${boardId}」不存在。`);
      }
      unlinkSync(filePath);
    });
  }

  async executeBridgeRequest(opts: {
    workspaceRoot: string;
    authorizedRoots?: readonly string[];
    readOnly?: boolean;
    sessionId?: string;
    payload: Record<string, unknown>;
    onMutated?: (boardId: string) => void;
  }): Promise<Record<string, unknown>> {
    const action = typeof opts.payload.action === "string" ? opts.payload.action.trim() : "";
    const isReadAction = action === "list" || action === "get";
    if (opts.readOnly && !isReadAction) {
      return {
        ok: false,
        action,
        error: `只读模式已激活，task_board 仅允许 list 与 get 查询（已阻断 ${action || "unknown"}）。`
      };
    }

    try {
      if (action === "list") {
        const boards = this.listBoards(opts.workspaceRoot, opts.authorizedRoots);
        return { ok: true, action, boards };
      }

      const boardId = typeof opts.payload.boardId === "string" ? opts.payload.boardId.trim() : "";
      if (action === "get") {
        if (!boardId) {
          return { ok: false, action, error: "task_board(get) 需要提供 boardId。" };
        }
        const board = this.getBoard(opts.workspaceRoot, boardId, opts.authorizedRoots);
        return { ok: true, action, board };
      }

      if (action === "create") {
        const title = typeof opts.payload.title === "string" ? opts.payload.title : "";
        const summary = typeof opts.payload.summary === "string" ? opts.payload.summary : undefined;
        const rawNodes = Array.isArray(opts.payload.nodes) ? opts.payload.nodes : [];
        const nodes: TaskNodeInput[] = rawNodes
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
          .map((item) => ({
            ...(typeof item.id === "string" ? { id: item.id } : {}),
            title: typeof item.title === "string" ? item.title : "",
            ...(typeof item.description === "string" ? { description: item.description } : {}),
            ...(typeof item.status === "string" ? { status: item.status as TaskNodeStatus } : {}),
            ...(Array.isArray(item.dependsOn) ? { dependsOn: item.dependsOn as string[] } : {}),
            ...(typeof item.required === "boolean" ? { required: item.required } : {}),
            ...(Array.isArray(item.ownedPaths) ? { ownedPaths: item.ownedPaths as string[] } : {}),
            ...(typeof item.verification === "string" ? { verification: item.verification } : {})
          }));
        const board = await this.createBoard(
          opts.workspaceRoot,
          {
            ...(boardId ? { boardId } : {}),
            title,
            ...(summary ? { summary } : {}),
            nodes
          },
          opts.authorizedRoots
        );
        opts.onMutated?.(board.id);
        return { ok: true, action, board };
      }

      if (!boardId) {
        return { ok: false, action, error: `task_board(${action}) 需要提供 boardId。` };
      }

      if (action === "add_node") {
        const res = await this.addNode(
          opts.workspaceRoot,
          boardId,
          {
            ...(typeof opts.payload.nodeId === "string" ? { id: opts.payload.nodeId } : {}),
            title: typeof opts.payload.title === "string" ? opts.payload.title : "",
            ...(typeof opts.payload.description === "string" ? { description: opts.payload.description } : {}),
            ...(typeof opts.payload.status === "string" ? { status: opts.payload.status as TaskNodeStatus } : {}),
            ...(Array.isArray(opts.payload.dependsOn) ? { dependsOn: opts.payload.dependsOn as string[] } : {}),
            ...(typeof opts.payload.required === "boolean" ? { required: opts.payload.required } : {}),
            ...(Array.isArray(opts.payload.ownedPaths) ? { ownedPaths: opts.payload.ownedPaths as string[] } : {}),
            ...(typeof opts.payload.verification === "string" ? { verification: opts.payload.verification } : {}),
            ...(opts.sessionId ? { lastSessionId: opts.sessionId } : {})
          },
          opts.authorizedRoots
        );
        opts.onMutated?.(res.board.id);
        return { ok: true, action, board: res.board, node: res.node };
      }

      const nodeId = typeof opts.payload.nodeId === "string" ? opts.payload.nodeId.trim() : "";
      if (!nodeId) {
        return { ok: false, action, error: `task_board(${action}) 需要提供 nodeId。` };
      }

      if (action === "claim_node") {
        const res = await this.updateNode(
          opts.workspaceRoot,
          boardId,
          nodeId,
          {
            status: "in_progress",
            ...(opts.sessionId ? { lastSessionId: opts.sessionId } : {})
          },
          opts.authorizedRoots
        );
        opts.onMutated?.(res.board.id);
        return { ok: true, action, board: res.board, node: res.node, newlyReadyNodes: res.newlyReadyNodes };
      }

      if (action === "complete_node") {
        const doneStatus: TaskNodeStatus = opts.payload.status === "skipped" ? "skipped" : "done";
        const res = await this.updateNode(
          opts.workspaceRoot,
          boardId,
          nodeId,
          {
            status: doneStatus,
            ...(typeof opts.payload.contractNotes === "string"
              ? { contractNotes: opts.payload.contractNotes }
              : {}),
            ...(Array.isArray(opts.payload.changedFiles)
              ? { changedFiles: opts.payload.changedFiles as string[] }
              : {}),
            ...(typeof opts.payload.verificationResult === "string"
              ? { verificationResult: opts.payload.verificationResult }
              : {}),
            ...(opts.sessionId ? { lastSessionId: opts.sessionId } : {})
          },
          opts.authorizedRoots
        );
        opts.onMutated?.(res.board.id);
        return { ok: true, action, board: res.board, node: res.node, newlyReadyNodes: res.newlyReadyNodes };
      }

      if (action === "update_node") {
        const res = await this.updateNode(
          opts.workspaceRoot,
          boardId,
          nodeId,
          {
            ...(typeof opts.payload.title === "string" ? { title: opts.payload.title } : {}),
            ...(typeof opts.payload.description === "string" ? { description: opts.payload.description } : {}),
            ...(typeof opts.payload.status === "string" ? { status: opts.payload.status as TaskNodeStatus } : {}),
            ...(Array.isArray(opts.payload.dependsOn) ? { dependsOn: opts.payload.dependsOn as string[] } : {}),
            ...(typeof opts.payload.required === "boolean" ? { required: opts.payload.required } : {}),
            ...(Array.isArray(opts.payload.ownedPaths) ? { ownedPaths: opts.payload.ownedPaths as string[] } : {}),
            ...(typeof opts.payload.verification === "string" ? { verification: opts.payload.verification } : {}),
            ...(typeof opts.payload.contractNotes === "string"
              ? { contractNotes: opts.payload.contractNotes }
              : {}),
            ...(Array.isArray(opts.payload.changedFiles)
              ? { changedFiles: opts.payload.changedFiles as string[] }
              : {}),
            ...(typeof opts.payload.verificationResult === "string"
              ? { verificationResult: opts.payload.verificationResult }
              : {}),
            ...(opts.sessionId ? { lastSessionId: opts.sessionId } : {})
          },
          opts.authorizedRoots
        );
        opts.onMutated?.(res.board.id);
        return { ok: true, action, board: res.board, node: res.node, newlyReadyNodes: res.newlyReadyNodes };
      }

      return { ok: false, action, error: `未知的 task_board 操作：${action}` };
    } catch (err) {
      return {
        ok: false,
        action,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
}
