import type { ConfigScope, SessionPermissionMode } from "@shared/types";

export type SaveDefaultPermission = (mode: SessionPermissionMode) => Promise<boolean>;

export type ConfigPanelId =
  | "general"
  | "computer-use"
  | "appearance"
  | "memory"
  | "service"
  | "images"
  | "models"
  | "providers"
  | "custom"
  | "usage"
  | "core"
  | "hooks"
  | "sandbox"
  | "trust"
  | "context"
  | "packages"
  | "mcp"
  | "agents"
  | "skills"
  | "prompts"
  | "tui";

/** Maps every legacy SettingsTab ID onto the new ConfigWorkspace panel tree. */
export type LegacySettingsTab =
  | "appearance"
  | "models"
  | "agents"
  | "web-tools"
  | "images"
  | "providers"
  | "custom"
  | "service";

export function mapLegacyTabToPanel(tab: string | undefined): ConfigPanelId {
  switch (tab) {
    case "web-tools":
      return "computer-use";
    case "computer-use":
      return tab;
    case "general":
    case "appearance":
    case "memory":
    case "models":
    case "images":
    case "providers":
    case "custom":
    case "usage":
    case "service":
    case "core":
    case "hooks":
    case "sandbox":
    case "trust":
    case "context":
    case "packages":
    case "mcp":
    case "agents":
    case "skills":
    case "prompts":
    case "tui":
      return tab;
    default:
      return "appearance";
  }
}

export type PanelScopeMode = "mixed" | "browser" | "pi-global" | "dual-scope";

export type ConfigGroupId = "everyday" | "models" | "work" | "tools" | "advanced";

export interface ConfigPanelMeta {
  id: ConfigPanelId;
  group: ConfigGroupId;
  label: string;
  subtitle: string;
  keywords: string;
  scopeMode: PanelScopeMode;
}

export const CONFIG_GROUPS: ReadonlyArray<{ id: ConfigGroupId; label: string }> = [
  { id: "everyday", label: "常用" },
  { id: "models", label: "模型与账号" },
  { id: "work", label: "工作方式" },
  { id: "tools", label: "工具与连接" },
  { id: "advanced", label: "高级与安全" }
];

export const CONFIG_PANELS: ReadonlyArray<ConfigPanelMeta> = [
  {
    id: "general",
    group: "everyday",
    label: "常用设置",
    subtitle: "连接模型，设置新会话权限和界面偏好。",
    keywords: "general start setup first 快速 入门 常用 首次",
    scopeMode: "mixed"
  },
  {
    id: "appearance",
    group: "everyday",
    label: "外观与排版",
    subtitle: "选择主题、字体和阅读习惯。更改会即时预览。",
    keywords: "appearance theme palette font language contrast motion density profile width 主题 字体 语言 外观 对比 动效 密度 方案 宽度",
    scopeMode: "browser"
  },
  {
    id: "providers",
    group: "models",
    label: "连接账号",
    subtitle: "用订阅账号登录，或使用服务商提供的 API Key。",
    keywords: "auth oauth acp google-ai-ultra qoder google gemini api key login logout quota 认证 登录 额度 provider 绑定 连接 接入 api 密钥 订阅 magpie claude openai",
    scopeMode: "pi-global"
  },
  {
    id: "models",
    group: "models",
    label: "默认与常用模型",
    subtitle: "决定新会话用哪个模型，以及输入框里优先显示哪些模型。",
    keywords: "models default thinking enabledModels 模型 目录 思考强度 模型目录 常用 选择 切换",
    scopeMode: "pi-global"
  },
  {
    id: "usage",
    group: "models",
    label: "用量与额度",
    subtitle: "查看哪些模型用得最多，了解订阅额度的变化。",
    keywords: "usage analytics token stats tps ttft cache chart cost model 用量 统计 图表 趋势 速度 缓存 费用 成本 省钱 用量统计 余额 剩余 花费 账单 订阅 quota budget",
    scopeMode: "pi-global"
  },
  {
    id: "custom",
    group: "models",
    label: "自定义端点",
    subtitle: "接入本地模型或兼容接口。使用内置服务时可以跳过。",
    keywords: "custom models.json ollama openai anthropic endpoint 自定义 代理 端点 本地模型 baseurl",
    scopeMode: "pi-global"
  },
  {
    id: "memory",
    group: "work",
    label: "记忆",
    subtitle: "决定跨会话保留哪些偏好，并管理已保存在本机的笔记。",
    keywords: "memory memories personalization preference notes summary 记忆 偏好 笔记 摘要 个性化",
    scopeMode: "pi-global"
  },
  {
    id: "context",
    group: "work",
    label: "项目说明与规则",
    subtitle: "告诉 AI 怎样在项目里工作，查看它会读到哪些规则文件。",
    keywords: "AGENTS.md CLAUDE.md SYSTEM.md APPEND_SYSTEM.md 上下文 系统提示词 上下文 提示词 规则 instructions rules",
    scopeMode: "dual-scope"
  },
  {
    id: "agents",
    group: "work",
    label: "Agent 角色",
    subtitle: "为调研、编码或审查分配不同的模型、工具和职责。",
    keywords: "agent agents subagent team researcher coder reviewer 角色 多agent",
    scopeMode: "dual-scope"
  },
  {
    id: "skills",
    group: "work",
    label: "技能",
    subtitle: "给 AI 增加可复用的工作流程，检查同名技能中哪一个生效。",
    keywords: "skills SKILL.md frontmatter shadowing 技能",
    scopeMode: "dual-scope"
  },
  {
    id: "prompts",
    group: "work",
    label: "提示词模板",
    subtitle: "把常用要求保存为斜杠命令，在输入框里反复使用。",
    keywords: "prompts slash template arguments 提示词 模板 斜杠命令",
    scopeMode: "dual-scope"
  },
  {
    id: "computer-use",
    group: "tools",
    label: "浏览器与桌面",
    subtitle: "连接浏览器或允许桌面操作，按需要开放权限。",
    keywords: "浏览器 网页工具 桌面控制 电脑操控 键盘 鼠标 屏幕 登录态 桌面操作审批 ACP 工具审批 browser computer use chrome playwright desktop keyboard mouse approvals permissions",
    scopeMode: "pi-global"
  },
  {
    id: "images",
    group: "tools",
    label: "图片生成",
    subtitle: "选择画图服务和默认图像模型，独立于对话模型。",
    keywords: "image generation gemini openai 画图 图片生成",
    scopeMode: "pi-global"
  },
  {
    id: "mcp",
    group: "tools",
    label: "MCP 工具",
    subtitle: "让 AI 使用外部服务的工具。可以先测试连接，再开始使用。",
    keywords: "mcp stdio http import claude cursor codex oauth log 网页工具 MCP 服务 外部工具",
    scopeMode: "dual-scope"
  },
  {
    id: "packages",
    group: "tools",
    label: "扩展与第三方 Agent",
    subtitle: "安装或停用扩展，连接其他编码助手。",
    keywords: "packages npm git builtin codemode tool-search third-party agents Qoder ACP 第三方 Agent 扩展 包 包与扩展",
    scopeMode: "dual-scope"
  },
  {
    id: "core",
    group: "advanced",
    label: "运行与网络",
    subtitle: "调整工具、长对话压缩、重试和代理。不确定时保留默认值。",
    keywords: "settings.json compaction reserveTokens keepRecentTokens branchSummary maxRetries defaultTools httpProxy streamingBehavior retry codemode proxy tools timeout 核心 参数 代理 重试 核心参数 缓存预热 cacheWarming sessionDir 会话目录",
    scopeMode: "dual-scope"
  },
  {
    id: "hooks",
    group: "advanced",
    label: "Hooks 与门禁",
    subtitle: "配置确定性生命周期钩子（格式化、拦截、验收门禁），兼容发现 Claude Code hooks。",
    keywords: "hooks lifecycle pre-tool post-tool pre-goal worktree claude settings 门禁 钩子 自动格式化 拦截 校验",
    scopeMode: "dual-scope"
  },
  {
    id: "sandbox",
    group: "advanced",
    label: "沙箱与隔离",
    subtitle: "配置 OS 内核级文件写入隔离、敏感目录禁读与出网域名白名单代理。",
    keywords: "sandbox seatbelt bwrap bubblewrap docker network allowlist egress proxy 沙箱 隔离 内核 白名单 出网 代理",
    scopeMode: "pi-global"
  },
  {
    id: "trust",
    group: "advanced",
    label: "项目信任",
    subtitle: "检查项目附带的配置与扩展，只允许你信任的内容运行。",
    keywords: "trust.json security audit inheritance 信任 审计 安全 策略 权限",
    scopeMode: "pi-global"
  },
  {
    id: "tui",
    group: "advanced",
    label: "终端与快捷键",
    subtitle: "设置 Pi 终端的 Shell、按键和配色。网页外观单独管理。",
    keywords: "tui shellPath keybindings theme terminal markdown 快捷键 主题 终端",
    scopeMode: "dual-scope"
  },
  {
    id: "service",
    group: "advanced",
    label: "本地服务与通知",
    subtitle: "检查服务状态，设置任务通知，或重新打开新手引导。",
    keywords: "daemon service restart stop port build onboarding guide welcome 守护进程 服务 重启 通知 新手引导 重置引导 本地服务",
    scopeMode: "pi-global"
  }
];

export type NoticeLevel = "info" | "warning" | "error";
export type NotifyFn = (message: string, kind?: NoticeLevel | "saved") => void;

export interface ActiveProjectSummary {
  projectId: string;
  name: string;
  cwd: string;
}

export interface ScopeProps {
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
}
