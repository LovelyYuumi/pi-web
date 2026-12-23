import { readFileSync } from "node:fs";
import { bindWorkflowSkills } from "./multi-skill.mjs";

export const SUBAGENT_PROTOCOL_PREFIX = "__PI_STUDIO_SUBAGENT_V1__:";
export const SUBAGENT_MESSAGE_PROTOCOL_PREFIX = "__PI_STUDIO_SUBAGENT_MSG_V1__:";
export const AGENT_COMMAND = "/agent";
export const TEAM_COMMAND = "/team";
export const MAX_SUBAGENT_TASKS = 8;

const VALID_THINKING = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

export function parseSubagentMessageProtocol(placeholder) {
  if (typeof placeholder !== "string" || !placeholder.startsWith(SUBAGENT_MESSAGE_PROTOCOL_PREFIX)) {
    return null;
  }
  const raw = placeholder.slice(SUBAGENT_MESSAGE_PROTOCOL_PREFIX.length);
  try {
    const parsed = JSON.parse(raw);
    const runId = typeof parsed?.runId === "string" ? parsed.runId.trim() : "";
    const message = typeof parsed?.message === "string" ? parsed.message.trim() : "";
    if (!runId || !message) return null;
    const timeoutMinutes =
      typeof parsed?.timeoutMinutes === "number" && Number.isFinite(parsed.timeoutMinutes)
        ? Math.max(2, Math.min(60, Math.round(parsed.timeoutMinutes)))
        : undefined;
    return { runId, message, ...(timeoutMinutes !== undefined ? { timeoutMinutes } : {}) };
  } catch {
    return null;
  }
}

export function parseSubagentProtocol(placeholder) {
  if (typeof placeholder !== "string" || !placeholder.startsWith(SUBAGENT_PROTOCOL_PREFIX)) {
    return null;
  }
  const raw = placeholder.slice(SUBAGENT_PROTOCOL_PREFIX.length);
  try {
    const parsed = JSON.parse(raw);
    const tasks = normalizeSubagentTasks(parsed?.tasks);
    if (tasks.length === 0) return null;
    return { tasks };
  } catch {
    return null;
  }
}

// One-based predecessors keep the graph acyclic and the numbering stable across RPC.
export function validPredecessors(list, index) {
  return Array.isArray(list) && list.length <= index && new Set(list).size === list.length &&
    list.every(n => Number.isSafeInteger(n) && n > 0 && n <= index);
}

export function normalizeSubagentTasks(rawTasks) {
  if (!Array.isArray(rawTasks)) return [];
  const linked = rawTasks.some(item => item?.dependsOn !== undefined);
  if (linked && rawTasks.length > MAX_SUBAGENT_TASKS) return [];
  const tasks = [];
  for (const item of rawTasks) {
    if (!item || typeof item !== "object") {
      if (linked) return [];
      continue;
    }
    if (item.dependsOn !== undefined && !validPredecessors(item.dependsOn, tasks.length)) return [];
    const role = typeof item.role === "string" ? item.role.trim().toLowerCase() : "";
    const task = typeof item.task === "string" ? item.task.trim() : "";
    if (!role || !task) {
      if (linked) return [];
      continue;
    }
    const model = typeof item.model === "string" && item.model.trim() ? item.model.trim() : undefined;
    const thinkingRaw = typeof item.thinking === "string" ? item.thinking.trim().toLowerCase() : "";
    const thinking = VALID_THINKING.has(thinkingRaw) ? thinkingRaw : undefined;
    const rawTimeout = typeof item.timeoutMinutes === "number" && Number.isFinite(item.timeoutMinutes)
      ? Math.max(2, Math.min(60, Math.round(item.timeoutMinutes)))
      : undefined;
    const workspaceRaw = typeof item.workspace === "string" ? item.workspace.trim().toLowerCase() : "";
    const workspace = workspaceRaw === "worktree" ? "worktree" : workspaceRaw === "inherit" ? "inherit" : undefined;
    const keepSession = typeof item.keepSession === "boolean" ? item.keepSession : undefined;
    tasks.push({
      role,
      task,
      ...(item.dependsOn?.length ? {dependsOn:[...item.dependsOn]} : {}),
      ...(model ? { model } : {}),
      ...(thinking ? { thinking } : {}),
      ...(rawTimeout !== undefined ? { timeoutMinutes: rawTimeout } : {}),
      ...(workspace ? { workspace } : {}),
      ...(keepSession !== undefined ? { keepSession } : {})
    });
    if (tasks.length >= MAX_SUBAGENT_TASKS) break;
  }
  return tasks;
}

function readAvailableRolesSummary() {
  try {
    const roles = JSON.parse(readFileSync(process.env.PI_STUDIO_SUBAGENT_ROLES_FILE, "utf8"));
    return Array.isArray(roles) ? roles : [];
  } catch {
    return [];
  }
}

const SINGLE_SUBAGENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    role: { type: "string", description: "Agent 角色名（如 researcher、coder、reviewer 或自定义角色）。" },
    task: { type: "string", description: "分配给该子 Agent 的明确、完整、自包含的子任务描述。" },
    model: { type: "string", description: "可选：覆盖模型（provider/modelId），省略则使用角色默认或主会话模型。" },
    thinking: {
      type: "string",
      enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      description: "可选：思考强度覆盖。"
    },
    timeoutMinutes: {
      type: "integer",
      minimum: 2,
      maximum: 60,
      description: "可选：总时长上限（分钟，默认 25 分钟；另内置 5 分钟无活动卡死检测与临近上限自动收尾）。"
    },
    workspace: {
      type: "string",
      enum: ["inherit", "worktree"],
      description: "可选：工作区模式。默认 inherit 共享当前目录；设为 worktree 为该子 Agent 分配独立 Git Worktree 分支（并发 coder 互不冲突）。"
    },
    keepSession: {
      type: "boolean",
      description: "可选：保留轻量会话句柄以便后续通过 message_subagent 续跑纠偏（默认 true）。"
    }
  },
  required: ["role", "task"]
};

const MESSAGE_SUBAGENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    runId: { type: "string", description: "先前派发的子 Agent runId（可在其返回结果或子 Agent 卡片查看）。" },
    message: { type: "string", description: "发送给该子 Agent 的续跑、追问或纠偏指令。" },
    timeoutMinutes: { type: "integer", minimum: 2, maximum: 60, description: "可选：本次续跑时长上限（分钟）。" }
  },
  required: ["runId", "message"]
};

const MULTI_SUBAGENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    tasks: {
      type: "array",
      minItems: 1,
      maxItems: MAX_SUBAGENT_TASKS,
      items: {
        ...SINGLE_SUBAGENT_SCHEMA,
        properties: {
          ...SINGLE_SUBAGENT_SCHEMA.properties,
          dependsOn: {
            type:"array", items:{type:"integer",minimum:1,maximum:MAX_SUBAGENT_TASKS-1},
            description:"Optional earlier task numbers (1-based). Wait for all to succeed. Use for workspace prerequisites. Outputs are not forwarded."
          }
        }
      },
      description: "要并行派发的子 Agent 任务列表（最多 4 并发）。"
    }
  },
  required: ["tasks"]
};

function formatBatchMarkdown(runs) {
  return runs
    .map((entry, idx) => {
      const s = entry.summary || {};
      const secs =
        s.endedAt && s.startedAt ? `${Math.max(0.1, (s.endedAt - s.startedAt) / 1000).toFixed(1)}s` : "";
      const head = `### Subagent ${idx + 1}: \`${s.role || "unknown"}\` (${s.status || "unknown"}${secs ? `, ${secs}` : ""}${s.toolCount ? `, ${s.toolCount} tools` : ""}${s.model ? `, ${s.model}` : ""}${s.worktreeBranch ? `, worktree=${s.worktreeBranch}` : ""}${s.runId ? `, runId=${s.runId}` : ""})`;
      const output = entry.outputText?.trim() || "";
      if (s.status === "error" || s.status === "cancelled") {
        const metaLines = [`> **Status**: ${s.errorMessage || s.status}`];
        if (s.lastTool) {
          metaLines.push(`> **Last step**: \`${s.lastTool}\`${s.lastToolTarget ? ` (${s.lastToolTarget})` : ""}`);
        }
        const partial = output
          ? `\n\n**Partial output before stop:**\n\n${output}`
          : "\n\n(No partial text output before stop — verify workspace changes before retrying.)";
        return `${head}\n\n${metaLines.join("\n")}${partial}`;
      }
      const body = output || s.errorMessage || "(无输出)";
      return `${head}\n\n${body}`;
    })
    .join("\n\n---\n\n");
}

async function executeDispatch(tasks, ctx) {
  const normalized = normalizeSubagentTasks(tasks);
  if (normalized.length === 0) {
    return {
      isError: true,
      content: [{ type: "text", text: "请检查角色和任务。依赖项只能填写本批次中排在前面的任务编号，从 1 开始且不能重复。" }]
    };
  }

  const rawResp = await ctx.ui.input(
    "Pi Studio Subagents",
    `${SUBAGENT_PROTOCOL_PREFIX}${JSON.stringify({ tasks: normalized })}`
  );
  if (typeof rawResp !== "string" || !rawResp.trim()) {
    return {
      isError: true,
      content: [{ type: "text", text: "子 Agent 批处理已取消或未返回结果。" }]
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawResp);
  } catch {
    return {
      isError: true,
      content: [{ type: "text", text: `子 Agent 返回了无法解析的结果：${rawResp.slice(0, 200)}` }]
    };
  }

  const runs = Array.isArray(parsed?.runs) ? parsed.runs : [];
  const incomplete = runs.length !== normalized.length || runs.some(r => r?.summary?.status !== "completed");
  const markdown = formatBatchMarkdown(runs);
  const compactRuns = runs.map((r) => r.summary).filter(Boolean);
  return {
    ...(incomplete ? {isError:true} : {}),
    content: [{ type:"text", text: (incomplete ? "Batch incomplete. Check failures and skipped tasks before continuing.\n" : "") + markdown }],
    details: { runs: compactRuns }
  };
}

export default function (pi) {
  if (process.env.PI_STUDIO_SUBAGENT !== "1" || process.env.PI_STUDIO_IS_SUBAGENT === "1") return;
  let pendingCommandRoleDirective = null;

  pi.registerTool({
    name: "run_subagent",
    label: "Run Subagent",
    description: "Dispatch a focused task to an isolated subagent with role-specific tools and prompt.",
    promptSnippet: "Delegate a self-contained subtask to a specialized subagent (researcher/coder/reviewer/custom)",
    parameters: SINGLE_SUBAGENT_SCHEMA,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return executeDispatch([params], ctx);
    }
  });

  pi.registerTool({
    name: "run_subagents",
    label: "Run Subagents (Parallel)",
    description: "Run independent tasks in parallel. Use dependsOn for prerequisites. Verify results in the parent.",
    promptSnippet: "Fan out independent subtasks across multiple subagents in parallel",
    parameters: MULTI_SUBAGENT_SCHEMA,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      return executeDispatch(params?.tasks, ctx);
    }
  });

  pi.registerTool({
    name: "message_subagent",
    label: "Message Subagent",
    description: "Send a follow-up instruction or correction to an existing resumable subagent run (preserving its session context and worktree).",
    promptSnippet: "Continue or steer a previously completed/paused subagent by runId",
    parameters: MESSAGE_SUBAGENT_SCHEMA,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const runId = typeof params?.runId === "string" ? params.runId.trim() : "";
      const message = typeof params?.message === "string" ? params.message.trim() : "";
      if (!runId || !message) {
        return {
          isError: true,
          content: [{ type: "text", text: "message_subagent requires both `runId` and `message`." }]
        };
      }
      const rawResp = await ctx.ui.input(
        "Pi Studio Subagent Follow-up",
        `${SUBAGENT_MESSAGE_PROTOCOL_PREFIX}${JSON.stringify({
          runId,
          message,
          ...(typeof params?.timeoutMinutes === "number" ? { timeoutMinutes: params.timeoutMinutes } : {})
        })}`
      );
      if (typeof rawResp !== "string" || !rawResp.trim()) {
        return { isError: true, content: [{ type: "text", text: "子 Agent 续跑已取消或未返回结果。" }] };
      }
      let parsed;
      try {
        parsed = JSON.parse(rawResp);
      } catch {
        return { isError: true, content: [{ type: "text", text: `无法解析子 Agent 续跑结果：${rawResp.slice(0, 200)}` }] };
      }
      if (!parsed?.ok && parsed?.error) {
        return { isError: true, content: [{ type: "text", text: String(parsed.error) }] };
      }
      const run = parsed.run || parsed;
      const summary = run.summary || {};
      const markdown = formatBatchMarkdown([{ summary, outputText: run.outputText || "" }]);
      return {
        ...(summary.status !== "completed" ? { isError: true } : {}),
        content: [{ type: "text", text: markdown }],
        ...(summary.runId ? { details: { runs: [summary] } } : {})
      };
    }
  });

  pi.registerCommand("agent", {
    description: "指定角色子 Agent 执行任务：/agent <角色名> <任务描述>",
    async handler(args, ctx) {
      const trimmed = typeof args === "string" ? args.trim() : "";
      const roles = readAvailableRolesSummary();
      if (!trimmed) {
        const list = roles.map((r) => `• ${r.name} (${r.tools}): ${r.description}`).join("\n");
        ctx?.ui?.notify?.(`可用 Agent 角色：\n${list}\n用法：/agent <角色名> <任务描述>`, "info");
        return;
      }
      const sp = trimmed.search(/\s/);
      const role = sp === -1 ? trimmed : trimmed.slice(0, sp).trim();
      const task = sp === -1 ? "" : trimmed.slice(sp + 1).trim();
      if (!task) {
        ctx?.ui?.notify?.(`请补充任务描述，例如：/agent ${role} 分析并给出结论`, "warning");
        return;
      }
      pendingCommandRoleDirective = { mode: "agent", role, task };
      const userPrompt = `${AGENT_COMMAND} ${role} ${task}`;
      bindWorkflowSkills(pi, userPrompt);
      void pi.sendUserMessage(userPrompt, ctx?.isIdle && !ctx.isIdle() ? { deliverAs: "followUp" } : undefined);
    }
  });

  pi.registerCommand("team", {
    description: "多 Agent 并行协作：/team <复杂目标或协同任务>",
    async handler(args, ctx) {
      const task = typeof args === "string" ? args.trim() : "";
      if (!task) {
        ctx?.ui?.notify?.("请填写协作任务，例如：/team 分别从前后端与测试三个角度检查当前模块", "warning");
        return;
      }
      pendingCommandRoleDirective = { mode: "team", task };
      const userPrompt = `${TEAM_COMMAND} ${task}`;
      bindWorkflowSkills(pi, userPrompt);
      void pi.sendUserMessage(userPrompt, ctx?.isIdle && !ctx.isIdle() ? { deliverAs: "followUp" } : undefined);
    }
  });

  pi.on("before_agent_start", (event) => {
    const promptText = typeof event?.prompt === "string" ? event.prompt : "";
    const roles = readAvailableRolesSummary();
    const rolesLines = roles.map((r) => `- \`${r.name}\` [${r.tools}]: ${r.description}`).join("\n");

    const sections = [
      "[Pi Studio · Multi-Agent Orchestration]",
      "You can delegate independent research, review, or bounded implementation subtasks to specialized subagents using `run_subagent` or `run_subagents` (max 4 concurrent).",
      "Handle focused edits directly. Delegate only independent tasks when the expected time saved outweighs startup and repeated context; avoid duplicating reads or work already in progress.",
      "When dispatching multiple `coder` subagents in parallel, pass `workspace: \"worktree\"` to isolate each coder in its own Git worktree branch so they never conflict on files, OR assign strictly disjoint file scopes when sharing a workspace. You can also continue or steer a finished subagent via `message_subagent({ runId, message })`.",
      "Available roles:",
      rolesLines
    ];

    const cmd = pendingCommandRoleDirective;
    pendingCommandRoleDirective = null;
    const isAgentPrompt = /^\s*\/agent(?=\s|$)/i.test(promptText);
    const isTeamPrompt = /^\s*\/team(?=\s|$)/i.test(promptText);

    if (cmd?.mode === "agent" || isAgentPrompt) {
      const targetRole = cmd?.role || /^\s*\/agent\s+(\S+)/i.exec(promptText)?.[1] || "";
      sections.push(
        "",
        `[Explicit /agent Directive] The user explicitly requested role \`${targetRole}\`. You MUST invoke \`run_subagent\` with \`role: "${targetRole}"\` and summarize its verified result.`
      );
    } else if (cmd?.mode === "team" || isTeamPrompt) {
      sections.push(
        "",
        "[Explicit /team Directive] The user explicitly requested multi-agent team collaboration. Separate prerequisites from independent work. Declare dependencies with one-based dependsOn in `run_subagents`, then synthesize the verified findings."
      );
    }

    const block = sections.join("\n");
    const current = typeof event?.systemPrompt === "string" ? event.systemPrompt : "";
    return {
      systemPrompt: current ? `${current}\n\n${block}` : block
    };
  });
}
