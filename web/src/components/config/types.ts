import type { ConfigScope } from "@shared/types";

export type ConfigPanelId =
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
    case "appearance":
    case "memory":
    case "models":
    case "images":
    case "providers":
    case "custom":
    case "usage":
    case "service":
    case "core":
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

export type PanelScopeMode = "browser" | "pi-global" | "dual-scope";

export type ConfigGroupId = "studio" | "models" | "core" | "ecosystem";

export interface ConfigPanelMeta {
  id: ConfigPanelId;
  group: ConfigGroupId;
  label: string;
  subtitle: string;
  keywords: string;
  scopeMode: PanelScopeMode;
}

export const CONFIG_GROUPS: ReadonlyArray<{ id: ConfigGroupId; label: string }> = [
  { id: "studio", label: "工作台" },
  { id: "models", label: "模型与认证" },
  { id: "core", label: "Pi 核心与安全" },
  { id: "ecosystem", label: "扩展与生态" }
];

export const CONFIG_PANELS: ReadonlyArray<ConfigPanelMeta> = [
  {
    id: "appearance",
    group: "studio",
    label: "外观与排版",
    subtitle: "语言、配色主题、明暗模式与阅读字体",
    keywords: "appearance theme palette font language contrast motion density profile width 主题 字体 语言 外观 对比 动效 密度 方案 宽度",
    scopeMode: "browser"
  },
  {
    id: "memory",
    group: "studio",
    label: "记忆",
    subtitle: "跨会话记住你的偏好与项目背景，全部保存在本机",
    keywords: "memory memories personalization preference notes summary 记忆 偏好 笔记 摘要 个性化",
    scopeMode: "pi-global"
  },
  {
    id: "computer-use",
    group: "studio",
    label: "浏览器与 Computer Use",
    subtitle: "管理当前 Pi 配置的浏览器连接和桌面操作权限",
    keywords: "浏览器 网页工具 桌面控制 电脑操控 键盘 鼠标 屏幕 登录态 桌面操作审批 ACP 工具审批 browser computer use chrome playwright desktop keyboard mouse approvals permissions",
    scopeMode: "pi-global"
  },
  {
    id: "service",
    group: "studio",
    label: "本地服务",
    subtitle: "守护进程状态、构建指纹、通知权限、新手引导与安全重启",
    keywords: "daemon service restart stop port build onboarding guide welcome 守护进程 服务 重启 通知 新手引导 重置引导",
    scopeMode: "pi-global"
  },
  {
    id: "images",
    group: "studio",
    label: "图片生成",
    subtitle: "配置画图 Provider、默认模型与图像工具预设",
    keywords: "image generation gemini openai 画图 图片生成",
    scopeMode: "pi-global"
  },
  {
    id: "models",
    group: "models",
    label: "模型目录",
    subtitle: "管理默认模型、默认思考强度与 enabledModels 常用清单",
    keywords: "models default thinking enabledModels 模型 目录 思考强度",
    scopeMode: "pi-global"
  },
  {
    id: "providers",
    group: "models",
    label: "Provider 认证",
    subtitle: "管理 ACP 与 OAuth 账号、API Key 和实时额度",
    keywords: "auth oauth acp google-ai-ultra qoder google gemini api key login logout quota 认证 登录 额度",
    scopeMode: "pi-global"
  },
  {
    id: "custom",
    group: "models",
    label: "自定义端点",
    subtitle: "维护 models.json 中的 Ollama 与兼容代理端点",
    keywords: "custom models.json ollama openai anthropic endpoint 自定义 代理 端点",
    scopeMode: "pi-global"
  },
  {
    id: "usage",
    group: "models",
    label: "用量统计",
    subtitle: "查看本机模型 Token 消耗、缓存命中率与生成速度趋势",
    keywords: "usage analytics token stats tps ttft cache chart cost model 用量 统计 图表 趋势 速度 缓存 费用",
    scopeMode: "pi-global"
  },
  {
    id: "core",
    group: "core",
    label: "核心参数",
    subtitle: "工具集、Codemode、上下文压缩、重试与网络代理",
    keywords: "settings.json compaction reserveTokens keepRecentTokens branchSummary maxRetries defaultTools httpProxy streamingBehavior retry codemode proxy tools timeout 核心 参数 代理 重试",
    scopeMode: "dual-scope"
  },
  {
    id: "trust",
    group: "core",
    label: "项目信任",
    subtitle: "可视化审计 .pi/* 资源与管理 trust.json 信任策略",
    keywords: "trust.json security audit inheritance 信任 审计 安全 策略",
    scopeMode: "pi-global"
  },
  {
    id: "context",
    group: "core",
    label: "上下文与提示词",
    subtitle: "查看与编辑 AGENTS.md 祖先链、SYSTEM.md 与 APPEND_SYSTEM.md",
    keywords: "AGENTS.md CLAUDE.md SYSTEM.md APPEND_SYSTEM.md 上下文 系统提示词",
    scopeMode: "dual-scope"
  },
  {
    id: "packages",
    group: "ecosystem",
    label: "包与扩展",
    subtitle: "安装/更新 Pi 包、开关 builtin:*、筛选资源并配置第三方 Agent",
    keywords: "packages npm git builtin codemode tool-search third-party agents Qoder ACP 第三方 Agent 扩展 包",
    scopeMode: "dual-scope"
  },
  {
    id: "mcp",
    group: "ecosystem",
    label: "MCP 服务",
    subtitle: "全局与项目 mcp.json、外部客户端一键导入、单服测试与 OAuth",
    keywords: "mcp stdio http import claude cursor codex oauth log 网页工具",
    scopeMode: "dual-scope"
  },
  {
    id: "agents",
    group: "ecosystem",
    label: "Agent 角色",
    subtitle: "配置内置/全局/项目 Subagent 角色、工具权限、专属模型与系统提示词",
    keywords: "agent agents subagent team researcher coder reviewer 角色 多agent",
    scopeMode: "dual-scope"
  },
  {
    id: "skills",
    group: "ecosystem",
    label: "Skill 技能",
    subtitle: "浏览多来源 SKILL.md、同名遮蔽提示与 YAML Frontmatter 编辑",
    keywords: "skills SKILL.md frontmatter shadowing 技能",
    scopeMode: "dual-scope"
  },
  {
    id: "prompts",
    group: "ecosystem",
    label: "提示词模板",
    subtitle: "编辑 prompts/*.md 斜杠模板并实时预览参数展开",
    keywords: "prompts slash template arguments 提示词 模板 斜杠命令",
    scopeMode: "dual-scope"
  },
  {
    id: "tui",
    group: "ecosystem",
    label: "终端、快捷键与主题",
    subtitle: "Shell 路径、TUI 外观、keybindings.json 与自定义 themes/*.json",
    keywords: "tui shellPath keybindings theme terminal markdown 快捷键 主题 终端",
    scopeMode: "dual-scope"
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
