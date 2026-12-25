/**
 * Pi Studio persistent cross-session Task DAG tool (`task_board`).
 * Persists acyclic task graphs and contract handoff notes inside `.pi/tasks/<boardId>.json`
 * via Pi's native RPC `ctx.ui.input` bridge (`__PI_STUDIO_TASK_BOARD_V1__`),
 * preserving 100% fixed system prompt prefix stability for Prompt Cache.
 */

import { readExtensionPermissionMode } from "./permission-guard.mjs";

export const TASK_BOARD_BRIDGE_TITLE = "__PI_STUDIO_TASK_BOARD_V1__";
export const TASK_BOARD_TOOL_NAME = "task_board";

const READ_ONLY_ACTIONS = new Set(["list", "get"]);

const TASK_NODE_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    id: {
      type: "string",
      description: "Optional stable node ID such as 'T1' or 'auth-api'."
    },
    title: {
      type: "string",
      description: "Concise imperative task title."
    },
    description: {
      type: "string",
      description: "Concrete implementation details and scope."
    },
    status: {
      type: "string",
      enum: ["todo", "in_progress", "blocked", "done", "skipped"]
    },
    dependsOn: {
      type: "array",
      items: { type: "string" },
      description: "Upstream node IDs that must complete before this node becomes ready (must form an acyclic DAG)."
    },
    required: {
      type: "boolean",
      description: "Whether this node is required before `/goal --board <boardId>` can call `goal_complete` (default true)."
    },
    ownedPaths: {
      type: "array",
      items: { type: "string" },
      description: "Suggested file or directory paths owned by this node."
    },
    verification: {
      type: "string",
      description: "Expected verification command or acceptance criteria."
    }
  },
  required: ["title"]
};

const TASK_BOARD_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: {
      type: "string",
      enum: ["list", "get", "create", "add_node", "update_node", "claim_node", "complete_node"],
      description:
        "Operation: 'list' (list all .pi/tasks boards), 'get' (inspect a board with ready/layer & upstream contractNotes), 'create' (create board with DAG nodes), 'add_node', 'update_node', 'claim_node' (mark in_progress), or 'complete_node' (mark done/skipped + persist contractNotes/changedFiles/verificationResult and return newly unblocked ready nodes)."
    },
    boardId: {
      type: "string",
      description: "Board identifier matching `.pi/tasks/<boardId>.json` (required except for 'list' and auto-slugged 'create')."
    },
    title: {
      type: "string",
      description: "Board title (for 'create') or node title (for 'add_node' / 'update_node')."
    },
    summary: {
      type: "string",
      description: "Overall board objective summary (for 'create')."
    },
    nodes: {
      type: "array",
      items: TASK_NODE_INPUT_SCHEMA,
      description: "Initial DAG nodes when action='create'."
    },
    nodeId: {
      type: "string",
      description: "Target node ID (required for 'update_node', 'claim_node', 'complete_node'; optional for 'add_node')."
    },
    description: {
      type: "string",
      description: "Node description (for 'add_node' / 'update_node')."
    },
    status: {
      type: "string",
      enum: ["todo", "in_progress", "blocked", "done", "skipped"],
      description: "Explicit node status override (for 'update_node', or 'skipped' on 'complete_node')."
    },
    dependsOn: {
      type: "array",
      items: { type: "string" },
      description: "Upstream node IDs for 'add_node' or 'update_node'."
    },
    required: {
      type: "boolean",
      description: "Whether the node is required for `/goal` completion."
    },
    ownedPaths: {
      type: "array",
      items: { type: "string" },
      description: "Suggested file/directory scope for 'add_node' or 'update_node'."
    },
    verification: {
      type: "string",
      description: "Expected verification command/criteria for 'add_node' or 'update_node'."
    },
    contractNotes: {
      type: "string",
      description:
        "Concise handoff / interface contract notes recorded when completing or updating a node so downstream sessions or subagents inherit exact decisions without re-reading history."
    },
    changedFiles: {
      type: "array",
      items: { type: "string" },
      description: "Workspace-relative file paths modified while completing this node."
    },
    verificationResult: {
      type: "string",
      description: "Actual verification commands run and pass summary when completing this node."
    }
  },
  required: ["action"]
};

const TASK_BOARD_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    action: { type: "string" },
    boards: { type: "array" },
    board: { type: "object" },
    node: { type: "object" },
    newlyReadyNodes: { type: "array" },
    error: { type: "string" }
  },
  required: ["ok"]
};

async function callTaskBoardBridge(ctx, request, { signal, timeout = 15_000 } = {}) {
  if (process.env.PI_STUDIO_TASK_BOARD !== "1" || typeof ctx?.ui?.input !== "function") {
    return null;
  }
  try {
    const raw = await ctx.ui.input(TASK_BOARD_BRIDGE_TITLE, JSON.stringify(request), {
      signal,
      timeout
    });
    if (typeof raw !== "string" || !raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function formatBoardSummaryText(board) {
  if (!board) return "(no board)";
  const s = board.stats ?? {};
  const lines = [
    `Task Board "${board.title}" (.pi/tasks/${board.id}.json) [${board.status}] — ${s.done ?? 0}/${s.total ?? 0} done, ${s.ready ?? 0} ready, ${s.inProgress ?? 0} in_progress`
  ];
  if (board.summary) {
    lines.push(`Objective: ${board.summary}`);
  }
  for (const n of Array.isArray(board.nodes) ? board.nodes : []) {
    const deps = Array.isArray(n.dependsOn) && n.dependsOn.length > 0 ? ` (dependsOn: ${n.dependsOn.join(", ")})` : "";
    const readyTag = n.ready ? " [READY]" : "";
    lines.push(`- [L${n.layer ?? 0}] ${n.id}: ${n.title} — ${n.status}${readyTag}${deps}`);
    if (n.contractNotes) {
      lines.push(`  Contract Notes: ${n.contractNotes}`);
    }
    if (Array.isArray(n.changedFiles) && n.changedFiles.length > 0) {
      lines.push(`  Changed Files: ${n.changedFiles.join(", ")}`);
    }
    if (n.verificationResult) {
      lines.push(`  Verified: ${n.verificationResult}`);
    } else if (n.verification) {
      lines.push(`  Target Check: ${n.verification}`);
    }
  }
  return lines.join("\n");
}

function formatBridgeResponseText(action, res) {
  if (!res?.ok) {
    return res?.error || `task_board (${action}) failed.`;
  }
  if (action === "list") {
    const boards = Array.isArray(res.boards) ? res.boards : [];
    if (boards.length === 0) {
      return "No task boards found in `.pi/tasks/`.";
    }
    const lines = [`Found ${boards.length} task board(s) in .pi/tasks/:`];
    for (const b of boards) {
      const s = b.stats ?? {};
      lines.push(
        `- ${b.id} [${b.status}]: "${b.title}" (${s.done ?? 0}/${s.total ?? 0} done, ${s.ready ?? 0} ready)`
      );
    }
    return lines.join("\n");
  }
  if (action === "complete_node") {
    const newlyReady = Array.isArray(res.newlyReadyNodes) ? res.newlyReadyNodes : [];
    const header = `Completed node ${res.node?.id ?? ""} ("${res.node?.title ?? ""}") on board "${res.board?.id ?? ""}".`;
    const readyLine =
      newlyReady.length > 0
        ? `Newly unblocked ready node(s): ${newlyReady.map((n) => `${n.id} (${n.title})`).join(", ")}.`
        : `Remaining required nodes on board: ${res.board?.stats?.requiredRemaining ?? 0}.`;
    return `${header}\n${readyLine}\n\n${formatBoardSummaryText(res.board)}`;
  }
  if (res.board) {
    return formatBoardSummaryText(res.board);
  }
  return "OK";
}

export default function taskBoardExtension(pi) {
  if (process.env.PI_STUDIO_TASK_BOARD !== "1") return;

  pi.registerTool({
    name: TASK_BOARD_TOOL_NAME,
    label: "Task Board (.pi/tasks DAG)",
    description:
      "Read and update persistent cross-session Task DAG boards stored in `.pi/tasks/<boardId>.json`. Use `list`/`get` to inspect task dependencies and upstream `contractNotes`, `claim_node` before working on a node, and `complete_node` to record `contractNotes`, `changedFiles`, and `verificationResult` for downstream sessions or subagents. `list` and `get` work in read-only / `/plan` mode.",
    promptSnippet: "Inspect or update persistent `.pi/tasks/` DAG task boards and handoff contract notes",
    parameters: TASK_BOARD_PARAMETERS,
    outputSchema: TASK_BOARD_OUTPUT_SCHEMA,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const action = typeof params?.action === "string" ? params.action.trim() : "";
      if (!READ_ONLY_ACTIONS.has(action) && readExtensionPermissionMode(pi) === "read-only") {
        const denied = {
          ok: false,
          action,
          error: `Read-only mode is active: task_board only allows 'list' and 'get' (blocked '${action}').`
        };
        return {
          isError: true,
          content: [{ type: "text", text: denied.error }],
          details: denied,
          structuredContent: denied
        };
      }

      const sessionId = ctx?.sessionManager?.getSessionId?.();
      const res = await callTaskBoardBridge(
        ctx,
        {
          ...(params && typeof params === "object" ? params : {}),
          action,
          ...(typeof sessionId === "string" && sessionId ? { sessionId } : {})
        },
        { signal }
      );
      if (!res) {
        const fallback = {
          ok: false,
          action,
          error: "Task board bridge unavailable in current runtime."
        };
        return {
          isError: true,
          content: [{ type: "text", text: fallback.error }],
          details: fallback,
          structuredContent: fallback
        };
      }

      return {
        content: [{ type: "text", text: formatBridgeResponseText(action, res) }],
        details: res,
        structuredContent: res,
        ...(res.ok ? {} : { isError: true })
      };
    }
  });
}
