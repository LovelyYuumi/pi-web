import { uiText } from "../../lib/i18n";
import { CONFIG_PANELS, type ConfigPanelId } from "./types";

export type AppearanceTab = "theme" | "type" | "input" | "profiles";

export interface SettingLink {
  panel: ConfigPanelId;
  label: string;
  tab?: AppearanceTab;
  terms?: string;
}

export const PANEL_HELP: Record<ConfigPanelId, string> = {
  "general": "默认权限适用于当前 Pi 配置下的所有项目。界面偏好只保存在当前浏览器。",
  "appearance": "只想把回答放大？在「字体与阅读」调整内容字号。主题和输入习惯都保存在当前浏览器。",
  "providers": "有订阅可以先选择账号登录。有 API Key 才需要填写密钥。连接后去默认模型页选择新会话使用的模型。",
  "models": "默认模型用于新会话。常用清单决定菜单优先展示什么。当前对话临时换模型，直接使用输入框下方的菜单。",
  "usage": "本机记录用于比较模型用量。订阅剩余额度和实际账单以服务商为准。",
  "custom": "只有服务商给了专用地址，或你在本机运行模型时才需要添加端点。请先核对地址和支持的协议。",
  "core": "选择全局会影响多个项目。只想调整当前项目时，先切到项目。表单会自动保存，编辑 JSON 时需要手动保存。",
  "hooks": "Hooks 在工具执行前后、目标验收前或创建 Worktree 时确定性运行。项目内的 .pi/hooks.json 与 .claude/settings.json 必须先在「项目信任」中批准后才会生效。",
  "sandbox": "OS 沙箱在内核层将 bash 与后台进程写入锁死在授权工作区和临时目录，禁读常见凭据目录，并通过本地域名白名单代理控制出网。",
  "memory": "记忆存放在本机。启用自动整理会调用模型，可能消耗额度。可以先查看已有笔记再决定。",
  "context": "优先把构建命令和编码约定写在项目的 AGENTS.md。只有需要替换或补充系统提示时，才编辑其他文件。",
  "trust": "下载别人的仓库后，先检查项目扩展和配置来源。未确认安全前，可以保持未信任状态。",
  "agents": "先使用内置角色。需要固定模型、限制工具或指定审查职责时，再创建专用角色。",
  "skills": "技能包含完成一类任务的步骤。先检查内容和来源，再在对话里用 $ 选择技能。",
  "prompts": "把反复输入的要求保存为模板，在对话中输入 / 调用。需要分步流程时可以改用技能。",
  "packages": "包可以加载并运行代码。安装前核对来源和适用范围。只给当前仓库使用的扩展可放在项目范围。",
  "mcp": "MCP 让 AI 调用外部工具。先核对服务地址或本地命令，连接成功后再检查允许使用的工具。",
  "computer-use": "只需要网页操作时先连接浏览器。控制其他应用才需要桌面权限。请只开放任务需要的访问范围。",
  "images": "先选能生成图片的服务，再选图像模型。图像用量可能单独计费。",
  "service": "遇到连接问题先检查服务状态。重启前确认任务已结束。新手引导可以随时重新打开。",
  "tui": "这里的快捷键和主题用于 Pi 终端。网页快捷键可在对话侧栏底部查看。"
};

export const FIELD_HINTS: Readonly<Record<string, string>> = {
  "defaultTools": "勾选后，AI 可以请求使用这些工具。实际执行仍受会话权限限制。",
  "codemode.mode": "控制 Codemode 激活时如何呈现工具：on 保留直接工具并与脚本共存；only 隐藏直接工具，全部由脚本调用。",
  "codemode.inlineBudget": "内联在 Codemode 说明中的工具签名估算 Token 上限（Pi 1.9+ 默认 0，由脚本按需调用 api() 查询）。",
  "compaction.enabled": "对话接近模型容量时，把较早的内容整理成摘要以便继续。",
  "compaction.reserveTokens": "为下一次回答预留空间。数值越大，越早开始压缩。",
  "compaction.keepRecentTokens": "最近的消息按原文保留。数值越大，留给摘要和新内容的空间越少。",
  "branchSummary.reserveTokens": "切换对话分支时，为生成交接摘要留出空间。",
  "images.autoResize": "发送前缩小大图。需要辨认截图中的小字时，请留意清晰度。",
  "hideThinkingBlock": "只改变思考过程的显示方式。要调整推理强度，请使用模型菜单。",
  "transport": "选择如何接收逐步生成的回答。连接稳定时使用默认方式即可。",
  "httpProxy": "仅在网络需要代理才能连接模型服务时填写。",
  "bashTimeout": "限制一条命令可以运行多久。大型构建或测试可能需要更长时间。",
  "requestTimeoutMs": "模型响应较慢且经常超时时再调大。1 秒等于 1000 毫秒。",
  "retry.enabled": "网络暂时中断时重新请求。重试可能增加等待时间和模型用量。",
  "retry.maxRetries": "限制单次请求失败后最多再试几次。",
  "retry.baseDelayMs": "第一次重试前的等待时间，后续等待会逐步增加。",
  "retry.maxDelayMs": "控制愿意等待的重试间隔上限，避免长时间停在同一请求上。",
  "streamingBehavior": "插队会尽快补充当前任务的要求，追问会等这一轮结束。",
  "steeringMode": "连续补充多条要求时，选择一次处理一条还是合并处理。",
  "followUpMode": "排队的后续问题可以逐条发送，也可以一次发送。",
  "cacheWarming": "预热可以缩短后续等待。想减少后台请求时，可选仅在生成回答时预热或关闭。",
  "sessionDir": "只在需要更改会话文件保存位置时填写。旧会话不会自动搬迁。",
  "defaultThinkingLevel": "简单问题可选较低档位。复杂调试可提高强度，可能用时更长。",
  "id": "为这个连接起一个唯一标识，后续配置会引用它。",
  "name": "在列表中显示的名称，方便区分多个服务。",
  "baseUrl": "填写服务商提供的接口根地址。只使用愿意接收项目内容的服务。",
  "api": "根据服务商文档选择兼容协议。选错会导致请求失败。",
  "apiKey": "用于向服务商验证身份。请勿将真实密钥写进共享项目文件。",
  "models": "填入服务支持的模型标识，保存后即可在模型菜单查找。",
  "command": "连接时在本机执行的程序。添加前先核对来源。",
  "cwd": "启动服务时使用的工作目录，影响相对路径解析。",
  "args": "传给启动程序的参数，按服务文档给出的顺序填写。",
  "env": "只传入服务需要的环境变量。共享配置时注意移除敏感值。",
  "type": "本机程序通常用标准输入输出，远程服务通常使用 HTTP。",
  "url": "连接远程服务时使用的完整地址。",
  "headers": "仅在服务需要额外请求头时填写。",
  "shellPath": "指定执行命令的程序。默认环境正常时无需修改。",
  "shellCommandPrefix": "每条命令执行前添加的内容，会影响所有后续命令。",
  "tuiMode": "控制 Pi 命令行界面的绘制方式，遇到显示异常再调整。",
  "theme": "只影响 Pi 命令行。网页配色可在外观与排版中修改。",
  "terminal.showImages": "在兼容的终端里直接显示图片。",
  "terminal.clearOnShrink": "终端内容缩短时清理多余行，减少残留文字。",
  "markdown.codeBlockIndent": "调整终端里代码块左侧的留白。"
};

// Index only static labels and aliases, never user-entered paths or credentials.
export const SETTING_LINKS: SettingLink[] = [
  { panel: "general", label: "新会话默认权限", terms: "权限与执行 本地权限模式 全局默认 敏感确认 智能自动 完全放行 只读 审批 自动执行 auto mode permission permissions approval turbo full access read only ask sensitive" },
  { panel: "hooks", label: "Hooks 与门禁", terms: "hooks lifecycle PreToolUse PostToolUse PreGoalComplete WorktreeCreate claude hooks.json 钩子 门禁 自动格式化" },
  { panel: "sandbox", label: "OS 级真沙箱与域名白名单", terms: "sandbox seatbelt bwrap bubblewrap network allowlist 沙箱 隔离 出网 白名单 代理" },
  { panel: "appearance", label: "色彩主题", tab: "theme", terms: "theme palette 主题 换肤 颜色 深色 青瓷 蓝晒 黑曜棱镜 熔金锻炉 极光冰川 樱雾琉璃" },
  { panel: "appearance", label: "明暗模式", tab: "theme", terms: "dark light 深色 浅色 夜间 跟随系统" },
  { panel: "appearance", label: "界面语言", tab: "theme", terms: "language english 中文 英文 切换语言" },
  { panel: "appearance", label: "界面字体", tab: "type" },
  { panel: "appearance", label: "内容字体", tab: "type" },
  { panel: "appearance", label: "代码与终端等宽字体", tab: "type" },
  { panel: "appearance", label: "内容字号", tab: "type", terms: "font size 字体大小 放大 缩小 回答字号 正文字号 聊天 字太小" },
  { panel: "appearance", label: "界面字号", tab: "type", terms: "font size 字体大小 放大 缩小" },
  { panel: "appearance", label: "代码字号", tab: "type", terms: "font size 字体大小 放大 缩小" },
  { panel: "appearance", label: "终端字号", tab: "type", terms: "font size 字体大小 放大 缩小" },
  { panel: "appearance", label: "正文行高", tab: "type" },
  { panel: "appearance", label: "界面文字粗细", tab: "type" },
  { panel: "appearance", label: "界面密度", tab: "type" },
  { panel: "appearance", label: "对话阅读宽度", tab: "type" },
  { panel: "appearance", label: "工作台 Markdown 宽度", tab: "type" },
  { panel: "appearance", label: "高对比度", tab: "type" },
  { panel: "appearance", label: "半透明侧栏", tab: "type" },
  { panel: "appearance", label: "减少动态效果", tab: "type", terms: "动画 减少动效 卡顿 motion" },
  { panel: "appearance", label: "代码字体连字", tab: "type" },
  { panel: "appearance", label: "差异标记", tab: "input" },
  { panel: "appearance", label: "终端配色", tab: "input" },
  { panel: "appearance", label: "手形光标", tab: "input" },
  { panel: "appearance", label: "中文智能标点", tab: "input" },
  { panel: "appearance", label: "消息输入框拼写检查", tab: "input" },
  { panel: "appearance", label: "外观方案", tab: "profiles", terms: "导入 导出 重置 恢复默认 预设 profiles reset" },
  { panel: "core", label: "默认启用工具", terms: "defaultTools" },
  { panel: "core", label: "Codemode 工具模式", terms: "codemode.mode codemode.enabled codemode 脚本编排" },
  { panel: "core", label: "Codemode 内联声明预算", terms: "codemode.inlineBudget" },
  { panel: "core", label: "自动压缩上下文", terms: "compaction.enabled 自动压缩 上下文太长" },
  { panel: "core", label: "压缩保留 Token", terms: "compaction.reserveTokens" },
  { panel: "core", label: "保留最近消息 Token", terms: "compaction.keepRecentTokens" },
  { panel: "core", label: "分支摘要保留 Token", terms: "branchSummary.reserveTokens" },
  { panel: "core", label: "图像自动缩放", terms: "images.autoResize" },
  { panel: "core", label: "隐藏思考块", terms: "hideThinkingBlock" },
  { panel: "core", label: "传输协议", terms: "transport" },
  { panel: "core", label: "HTTP 代理", terms: "httpProxy 网络代理" },
  { panel: "core", label: "Bash 命令超时（秒）", terms: "bashTimeout" },
  { panel: "core", label: "请求超时（毫秒）", terms: "requestTimeoutMs" },
  { panel: "core", label: "失败自动重试", terms: "retry.enabled" },
  { panel: "core", label: "最大重试次数", terms: "retry.maxRetries" },
  { panel: "core", label: "重试基础间隔（ms）", terms: "retry.baseDelayMs" },
  { panel: "core", label: "重试上限间隔（ms）", terms: "retry.maxDelayMs" },
  { panel: "core", label: "运行中发送默认行为", terms: "streamingBehavior steer followUp 排队" },
  { panel: "core", label: "插队投递模式", terms: "steeringMode" },
  { panel: "core", label: "追问投递模式", terms: "followUpMode" },
  { panel: "models", label: "默认思考强度", terms: "defaultThinkingLevel 推理能力 reasoning" },
  { panel: "models", label: "全局默认上下文窗口", terms: "defaultContextWindow" },
  { panel: "models", label: "新会话默认模型", terms: "defaultModel 默认模型 选模型 切换模型" },
  { panel: "models", label: "常用模型筛选", terms: "enabledModels 模型列表 筛选 常用模型" },
  { panel: "tui", label: "Shell 可执行路径", terms: "shellPath" },
  { panel: "tui", label: "Shell 命令前缀", terms: "shellCommandPrefix" },
  { panel: "tui", label: "Pi CLI 渲染模式", terms: "tuiMode" },
  { panel: "tui", label: "CLI 默认主题名", terms: "terminal theme 终端主题" },
  { panel: "tui", label: "终端内显示图像", terms: "terminal.showImages" },
  { panel: "tui", label: "收缩时清屏", terms: "terminal.clearOnShrink" },
  { panel: "tui", label: "代码块缩进", terms: "markdown.codeBlockIndent" },
  { panel: "memory", label: "启用记忆", terms: "本地记忆 跨会话 memory" },
  { panel: "memory", label: "自动整理历史会话", terms: "提取记忆" },
  { panel: "memory", label: "整理模型", terms: "记忆模型" },
  { panel: "service", label: "环境自检", terms: "权限 诊断 安装 Magpie Qoder diagnostics permissions" },
  { panel: "service", label: "代码智能 (LSP)", terms: "lsp tsserver pyright gopls rust-analyzer clangd definition references diagnostics 代码导航 语义诊断" },
  { panel: "service", label: "编辑后自动回灌新增 Error", terms: "lsp post edit diagnostics 增量报错 类型检查 自动诊断" },
  { panel: "service", label: "代码库结构索引（Repo Map & 本地检索）", terms: "repo_map codebase_search discover_tools repo map bm25 仓库骨架 代码检索 索引 工具发现" },
  { panel: "service", label: "等待回复提醒", terms: "确认 通知 waiting reminder" },
  { panel: "service", label: "后台任务完成通知", terms: "提醒 通知 notifications" },
  { panel: "service", label: "首次使用引导", terms: "欢迎页 新手引导 教程 tutorial" }
];

function normalize(value: string) {
  return value.toLowerCase().normalize("NFKC").replace(/[\s_.,/\-]+/g, "");
}

export function settingsSearch(query: string): SettingLink[] {
  const terms = query.trim().split(/\s+/).map(normalize).filter(Boolean);
  if (!terms.length) return [];
  const sections = CONFIG_PANELS.map(panel => ({
    panel: panel.id, label: panel.label, terms: panel.keywords + " " + panel.subtitle + " " + uiText(panel.subtitle)
  }));
  return [...SETTING_LINKS, ...sections].map(entry => {
    const names = [normalize(entry.label), normalize(uiText(entry.label))];
    const words = normalize(entry.terms ?? "");
    const score = terms.reduce((score, term) => score + (names.includes(term) ? 0
      : names.some(name => name.includes(term)) ? 1 : words.includes(term) ? 2 : Infinity), 0);
    return { entry, score };
  }).filter(item => Number.isFinite(item.score)).sort((a,b) => a.score - b.score).map(item => item.entry);
}
