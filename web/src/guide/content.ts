import type { Language } from "../lib/i18n";
import type { GuideScreenshot } from "./screenshots";

export const GUIDE_TOPICS = ["quick-start", "chats", "images", "workbench", "settings"] as const;

interface GuideEntry {
  title: string;
  text: string;
  example?: string;
  screenshot?: GuideScreenshot;
}

interface GuideTopic {
  title: string;
  entries: GuideEntry[];
}

export interface GuideGalleryCopy {
  enlarge: string;
  original: string;
  close: string;
  screenshots: Record<GuideScreenshot, { title: string; alt: string; caption: string }>;
}

interface GuideCopy {
  eyebrow: string;
  intro: string;
  startLink: string;
  launchTitle: string;
  launchHint: string;
  copyFailed: string;
  copyExample: string;
  themeToDark: string;
  themeToLight: string;
  index: string;
  backToIndex: string;
  shortcutsHint: string;
  gallery: GuideGalleryCopy;
  topics: Record<(typeof GUIDE_TOPICS)[number], GuideTopic>;
}

export const GUIDE_COPY: Record<Language, GuideCopy> = {
  "zh-CN": {
    eyebrow: "本地工作台文档",
    intro: "从终端打开项目，和 Pi 对话，在右侧工作台查看文件、改动和生成的图片。",
    startLink: "开始第一个会话",
    launchTitle: "在项目目录的终端中运行",
    launchHint: "Pi Studio 会在默认浏览器中打开。",
    copyFailed: "请选中命令，手动复制。",
    copyExample: "复制示例命令",
    themeToDark: "切换到深色阅读模式",
    themeToLight: "切换到浅色阅读模式",
    index: "查阅目录",
    backToIndex: "回到目录",
    shortcutsHint: "侧栏底部的键盘按钮也能打开快捷键速查。",
    gallery: {
      enlarge: "放大截图",
      original: "查看原图",
      close: "关闭截图",
      screenshots: {
        overview: {
          title: "工作台总览",
          alt: "Tide Notes 示例项目，左侧是会话列表，中间是对话，右侧打开了 README.md。",
          caption: "在对话里点击 README.md，文件会在右侧工作台打开。"
        },
        skill: {
          title: "输入框中的 Skill 标签",
          alt: "输入框里的普通文字后面有一个可移除的 review-notes 标签。",
          caption: "选定的 Skill 会显示在输入的位置。点标签右侧的叉可移除它。"
        },
        image: {
          title: "工作台中的图片预览",
          alt: "工作台预览了一张插图，顶部显示 .pi-studio-images 下的文件路径和「复制完整路径」按钮。",
          caption: "右侧预览栏显示相对路径。点「复制完整路径」可定位磁盘上的原文件。"
        }
      }
    },
    topics: {
      "quick-start": {
        title: "快速开始",
        entries: [
          {
            title: "打开项目目录",
            text: "在终端进入项目目录后运行上方命令。如果浏览器提示配对，用下面的命令获取一次性配对码，并在 60 秒内输入。",
            example: "piw --no-open"
          },
          {
            title: "写下一个具体任务",
            text: "点击侧栏的「新建会话」，在输入框说明目标。可以先试试「读一下 README，告诉我怎么启动这个项目、怎么运行测试。」"
          },
          {
            title: "查看结果",
            text: "展开回答上方的运行过程查看工具输出。点击回答中的项目文件链接，可在右侧工作台预览文件。"
          }
        ]
      },
      chats: {
        title: "项目、对话与 Skill",
        entries: [
          {
            title: "继续之前的会话",
            text: "侧栏可搜索项目和会话，包括 Pi CLI 历史。Pi CLI 写入新消息或重命名后，侧栏会自动更新。归档、恢复或在本地删除会话文件时，侧栏和归档视图也会同步。底色表示当前查看的会话，标题前的圆点区分已加载（实心）与未加载（空心），运行中或等待输入时右侧会显示状态标签。"
          },
          {
            title: "加载或卸载会话",
            text: "打开会话或在「···」里点「加载会话」，即可启动它的 Pi 进程。空闲时点「卸载会话」可释放进程并保留记录。运行中、等待确认或由 Pi TUI 接管的会话需先空闲。"
          },
          {
            title: "归档、永久删除与项目会话隔离",
            text: "不同项目即便关联了同一个默认主目录或附加目录，会话列表、归档与恢复/删除操作也会按所属项目严格隔离；新建项目或添加已有项目的重叠目录时不会自动带走原有会话。想暂时收起会话可点「归档会话」，再从侧栏项目右侧归档图标打开「已归档的会话」视图按关键词或目录筛选并一键恢复；确认永久删除则会移除本地会话记录。管理项目目录时支持访达多选添加，默认主目录自动置顶。"
          },
          {
            title: "运行中「排队追问 / 立即发送」与队列引导",
            text: "Pi 正在思考或输出时，可在输入框右下角切换「排队追问」（等本轮完成后按顺序自动发送）或「立即发送」（立刻中止当前生成并马上发送新消息，同时保留队列中其他追问），切换结果会记住并跨会话、跨刷新生效。点击排队条中的「引导」仍可按 Pi 原生 Steer 方式在当前一批工具调用结束后插入。发送失败的追问会保留在队列里，方便重试或撤回。"
          },
          {
            title: "把 Skill 加到正文",
            text: "在输入框输入斜杠查找命令，也可以在正文里输入已安装的 Skill。选中后会显示为可移除的行内标签。",
            example: "/skill:名称",
            screenshot: "skill"
          },
          {
            title: "Agent 结构化单选/多选提问与 /grill-me 深度访谈",
            text: "输入 /grill-me 可进入深度需求访谈模式：Agent 会先梳理设计树分支并优先读取代码验证已知细节，再每次只通过内置 ask_question 工具抛出 1 个带推荐选项的问题，直至达成共识。ask_question 会直接在输入框上方以非遮挡面板展示单选、多选、推荐标记及自定义「其他」补充说明，无需遮盖对话页面即可对照上下文作答（也可点击「收起」临时折叠），回答摘要会保留在过程记录中。",
            example: "/grill-me 优化文件预览与导出流程"
          },
          {
            title: "/goal 自主目标模式（达成验收才停）",
            text: "输入 /goal <目标描述>（可选 --max-rounds N，默认 20 轮、上限 100 轮）即可启动自主闭环推进：扩展会将目标状态写入会话分支并在输入框上方展示实时轮次与「停止目标」控制条。每一轮结束后若未调用 goal_complete（需附带真实命令验证结果）或 goal_blocked，系统会自动派发下一轮续跑；你随时可以插话补充要求、点击「停止目标」或发送 /goal stop 中止。",
            example: "/goal --max-rounds 15 修复所有报错并跑通全量测试"
          },
          {
            title: "/export 跨 Agent 会话交接与原始记录导出",
            text: "在对话输入 /export（或点击顶栏导出按钮）可让 Agent 以只读方式梳理当前会话为可直接粘贴给 Codex、Claude Code、Antigravity 等其他 Agent 的交接提示词（带接力前缀、修改文件清单与脱敏保护），支持在导出卡片上一键复制、下载 .md 或保存到工作区；使用 /export --raw 或侧栏会话菜单的「导出原始记录 (.md)」则可零 Token 直接下载脱敏原始 Markdown 对话记录。",
            example: "/export 聚焦认证模块交接"
          },
          {
            title: "多 Agent 角色预设与并行协同（/agent、/team）",
            text: "使用 /agent <角色名> <任务> 指定单个角色，或用 /team <任务> 并行协作。在「设置 → Agent 角色」，可以按名称、工具和职责查找角色，配置模型、思考档位和工具权限。编辑内置角色时，保存会在当前作用域生成覆写。项目角色须通过项目信任才能调度。对话中的进度卡支持取消单个任务，也可在工作台查看工具调用和输出。主会话停止后会取消正在运行的子 Agent。",
            example: "/team 分别从前后端与测试角度检查当前改动"
          },
          {
            title: "随时切换模型与查看消息时间戳",
            text: "无论空闲还是生成中，都可以直接打开输入框底部的模型选择器切换模型或调整思考强度（运行中切换会在下一次模型调用或下一轮追问生效）。用户气泡下方提供一键复制与轻量时钟图标（悬浮/聚焦查看发送精确时间）；Agent 回复下方收拢为纯图标「复制」与「回答详情」按钮，悬浮或点击详情图标即可集中查看本轮耗时、发送/完成时间及实际使用模型。"
          }
        ]
      },
      images: {
        title: "生成和查找图片",
        entries: [
          {
            title: "选择生图模型",
            text: "打开「设置 → 图片生成」，用自动选择，或指定一个已检测到的模型。Qoder 的 ImageGen 需要登录 Qoder CLI 后手动选择。"
          },
          {
            title: "描述画面",
            text: "在对话里直接描述要生成的图，或用生图按钮、斜杠命令添加「生成图片」标签。工具出错时可展开过程查看服务返回的原因。",
            example: "/generate-image 山间湖畔的秋日晨光"
          },
          {
            title: "放大预览、复制、下载或定位原文件",
            text: "发出的对话截图、输入框待发送缩略图、回答生成的图片以及工作台里的图片文件，点击后都会在全屏顶层灯箱中无裁切放大预览——支持滚轮与按钮缩放（25%–500%）、双击切换 1:1 原图、放大后拖拽平移、多图左右键切换，以及一键复制或下载原图。点击生图下方的文件路径，可直接在右侧工作台打开文件并复制完整路径；生成文件位于当前会话工作目录下的这个文件夹。",
            example: ".pi-studio-images/",
            screenshot: "image"
          }
        ]
      },
      workbench: {
        title: "工作台与终端",
        entries: [
          {
            title: "从搜索到审查",
            text: "侧栏会搜索会话正文，点击片段可跳到对应轮次。文件面板支持目录续页和跨目录搜索。在输入框键入 @文件名 可选取路径，也可附上 :12-18 行号。打开 Diff 后点击旧版或新版行号，写下批注并加入对话草稿。刷新后文字可在当前标签页恢复，图片附件只留在内存。"
          },
          {
            title: "折叠变更摘要、连续审查流与右上角悬浮概览卡",
            text: "仅当某轮回答实际创建、编辑（含 ~/.npmrc 等项目外文件的 write / edit）或通过 Git Shell 修改了工作区文件时，回答底部才会显示默认折叠的单行「文件变更」条（汇总文件名或改动文件数与净增删 +N -M）。展开后可按文件类型图标与路径目录浏览，点击任意文件或「审查」可在右侧工作台「变更」页签进入本轮/本会话连续 Diff 审阅（项目内支持上/下一个文件切换、切回 Git 工作区差异，并对 write / edit 修改按冲突校验安全撤销，多轮汇总模式下支持撤销最近一轮；纯 Shell Git 变更及标为「项目外」的文件仅作只读记录而不读取磁盘源码；工作台「变更」对项目外文件会显示清晰的安全边界说明并提供一键「管理项目目录」入口，将其加入授权目录后即可直接审阅 Diff）。当工作台关闭且已有对话轮次时，宽屏右上角还会显示可一键隐藏的悬浮「概览」卡片，实时汇总本会话累计增删行数并直达审查、文件与终端。"
          },
          {
            title: "文件树隐藏文件显示与右键操作：打开、编辑、复制路径与添加到聊天",
            text: "工作台「文件」默认展示以 . 开头的隐藏目录与文件（仍在工作区变更及对话结束时自动刷新已展开目录），过滤栏旁提供显隐切换按钮；右键点击任意目录或文件，或点击行末「···」，可直接选择系统文件管理器打开（macOS 显示「在访达中打开」）、编辑文件、复制路径（完整路径 / 相对路径）或「添加到聊天」（自动将 @相对路径 或完整路径追加到输入框）。"
          },
          {
            title: "文件源码编辑、自动换行、实时更新与 HTML 沙箱",
            text: "在「文件」浏览源码、Markdown 或 .html 页面时，预览状态会自动监听磁盘修改及时刷新（同时顶部提供手动刷新按钮）；查看和编辑 Markdown 源码支持软自动换行，长段落无需横向拖动滚动条。点击「编辑」直接修改源码并点「保存」即可写盘并自动退出编辑态恢复原先视图（按 ⌘S / Ctrl+S 保存则可留在编辑态继续修改）。打开 HTML 文件默认在隔离沙箱实时渲染，支持切回源码、保存后自动刷新或「在浏览器中打开」；点击右上角扩展按钮（或按 ⌥⌘M / ⇧⌘M）可最大化右侧工作台。"
          },
          {
            title: "在工作台阅读网页",
            text: "点击回答中的公开网页链接，可在工作台阅读正文。需要登录或操作原网页时，使用预览页的「在浏览器中打开」。"
          },
          {
            title: "项目外文件预览与凭据保护",
            text: "点击项目外文件链接，在工作台的「项目外」标签页查看源码、预览 Markdown 或 HTML 并编辑支持的文件。认证文件和私钥受保护。models.json、mcp.json 与 .env* 的文本预览会脱敏并保持只读，HTML 沙箱只加载允许的页面资源。"
          },
          {
            title: "使用 Shell 或 Pi TUI",
            text: "在工作台的「终端」可打开交互 Shell。空闲会话可以用「Pi TUI 接管」接着操作，再点「归还 Web」继续原会话。"
          }
        ]
      },
      settings: {
        title: "配置中心、生态与本地服务",
        entries: [
          {
            title: "全屏配置中心、URL 路由状态保留与作用域切换",
            text: "点击侧栏底部「设置」（或按 ⌘,）可进入全屏配置中心，保留对话输入草稿与滚动位置。窄屏可用顶部分类按钮搜索并切换设置。返回对话时，键盘焦点会回到原入口或项目导航按钮。右上角作用域栏随当前面板自动显示「当前浏览器」、「当前 Pi 配置」或「全局 ~/.pi / 当前项目」双层切换。活动项目、会话、配置子页、作用域、归档视图与右侧工作台页签都会同步至浏览器 URL，刷新页面后原样恢复，并支持浏览器前进 / 后退导航。"
          },
          {
            title: "外观、模型、认证与核心参数",
            text: "在「工作台 → 外观与排版」切换语言与配色；在「模型与认证」管理常用模型、Provider 登录与 models.json 自定义端点；在「Pi 核心与安全 → 核心参数」调整内置工具、Codemode、上下文压缩、重试与代理，并支持切换到 Schema 校验 JSON 源码视图。"
          },
          {
            title: "项目信任审计与上下文链路（含全局安全软链）",
            text: "在「项目信任」可视化查看 .pi/* 资源与风险标签，执行信任、拒绝信任或「恢复继承」（预览上级继承与 defaultProjectTrust 结果）。在「上下文与提示词」查看并编辑 AGENTS.md 祖先链、SYSTEM.md 与 APPEND_SYSTEM.md；全局 ~/.pi/agent/* 若通过符号链接指向主目录内非敏感 .md 文件（如 dotfiles），界面会标识「软链 → 真实路径」并允许安全读写真实目标且保留软链本身。"
          },
          {
            title: "包、MCP 一键导入、Skill 与模板",
            text: "在「包与扩展」安装/更新 Pi 包、开关 builtin:*、配置第三方 Agent 并搜索 npm 社区；在「MCP 服务」管理全局/项目 mcp.json、从其他 AI 工具一键迁移（默认停用并支持单服测试连接）或开启网页工具预设；在双栏「Skill 技能」与「提示词模板」中搜索筛选、预览 Markdown、直接选用内置骨架/模板并实时调试斜杠参数展开，也可配置 CLI 快捷键与自定义 themes/*.json 主题。"
          },
          {
            title: "独立设置路由、磁盘配置热刷新与草稿保护",
            text: "可以通过 /settings/models、/settings/agents 等独立地址直接打开设置，支持浏览器前进和后退。修改磁盘上的模型、MCP、Agent 角色或嵌套 Skill 后，设置列表会自动同步，空闲会话会重新加载。正在编辑的设置会提示有更新。核心参数表单和 JSON 草稿按项目与作用域保留。窄屏可从顶部分类按钮搜索并切换设置。"
          },
          {
            title: "检查服务状态",
            text: "打开「工作台 → 本地服务」查看运行状态、构建指纹与通知授权。终端也可用下面的命令检查服务，更新后可在任务空闲时运行 piw restart。",
            example: "piw status"
          }
        ]
      }
    }
  },
  en: {
    eyebrow: "Local Workbench Guide",
    intro: "Open a project from your terminal, chat with Pi, and inspect files, changes, and generated images in the workbench.",
    startLink: "Start your first chat",
    launchTitle: "Run in your project directory",
    launchHint: "Pi Studio opens in your default browser.",
    copyFailed: "Select the command and copy it manually.",
    copyExample: "Copy example command",
    themeToDark: "Switch to dark reading mode",
    themeToLight: "Switch to light reading mode",
    index: "On this page",
    backToIndex: "Back to contents",
    shortcutsHint: "Use the keyboard button at the bottom of the sidebar to open the shortcut reference anytime.",
    gallery: {
      enlarge: "Enlarge screenshot",
      original: "View original",
      close: "Close screenshot",
      screenshots: {
        overview: {
          title: "Workbench overview",
          alt: "The Tide Notes example shows its chat list on the left, a conversation in the center, and README.md on the right.",
          caption: "Select README.md in a reply to open the file in the workbench on the right."
        },
        skill: {
          title: "An inline skill tag",
          alt: "A removable review-notes tag follows the text in the composer.",
          caption: "The selected skill appears where you entered it. Use the cross on the tag to remove it."
        },
        image: {
          title: "An image preview in the workbench",
          alt: "The workbench shows an illustration, its path under .pi-studio-images, and the Copy full path button.",
          caption: "The preview shows the relative path. Select Copy full path to locate the original on disk."
        }
      }
    },
    topics: {
      "quick-start": {
        title: "Quick start",
        entries: [
          {
            title: "Open your project directory",
            text: "Run the command above in your project directory. If your browser asks you to pair, use the command below to get a fresh one-time code and enter it within 60 seconds.",
            example: "piw --no-open"
          },
          {
            title: "Give Pi a specific task",
            text: "Choose New chat in the sidebar and describe what you want to do. Try “Read the README and tell me how to start this project and run its tests.”"
          },
          {
            title: "Inspect the result",
            text: "Expand the activity above the reply to see tool output. Select a project file link in the reply to preview it in the workbench."
          }
        ]
      },
      chats: {
        title: "Projects, chats, and skills",
        entries: [
          {
            title: "Continue an earlier chat",
            text: "Search projects and chats in the sidebar, including your Pi CLI history. The sidebar updates when Pi CLI saves new messages or renames a chat. Archiving, restoring, or deleting a local session file also updates the sidebar and Archived chats view. The highlight marks the current chat. A solid dot marks a loaded chat, and a badge appears while it runs or awaits input."
          },
          {
            title: "Load or unload a chat",
            text: "Open a chat or choose Load chat from its row menu to start its Pi process. Unload chat closes an idle process and keeps its history. Wait for running work, pending interactions, and Pi TUI takeovers to finish first."
          },
          {
            title: "Archive, permanently delete, and project isolation",
            text: "Each project’s chats, archives, and restore/delete actions remain strictly isolated even when two projects share the same primary or secondary folder—creating a new project or adding an overlapping directory never inherits existing chats. Choose Archive chat to tuck a conversation away, open the dedicated Archived chats view beside any project to search or filter by folder and restore with one click, or confirm Delete chat to remove its local record. Multi-select folder pickers and pinned primary folders keep directories organized."
          },
          {
            title: "Queue follow-ups, Send now & Steer",
            text: "While Pi is working, switch the bottom-right composer toggle between Follow up (queues your message until the current turn finishes) and Send now (aborts the active generation and submits immediately while keeping any other queued follow-ups). Your preference is remembered across chat switches and reloads. You can still select Steer beside a queued item to deliver it via Pi’s native steering hook after the current batch of tool calls; failed items stay in the queue to retry or return to the composer."
          },
          {
            title: "Add a skill to your message",
            text: "Type a slash to browse commands, or mention an installed skill anywhere in your message. Once selected, it appears as a removable inline tag.",
            example: "/skill:name",
            screenshot: "skill"
          },
          {
            title: "Inline structured choices (ask_question) & /grill-me interviews",
            text: "Type /grill-me to launch a guided design interview: the agent checks the codebase first for answerable facts, walks down each decision branch one question at a time with recommended options, and uses ask_question until you align on a plan. ask_question renders a compact non-modal dock panel directly above the composer—without dimming or covering the conversation feed—supporting single-choice radios, multi-select checkboxes, recommended badges, a custom Other field, quick Collapse, and preserved Q&A summaries in the activity panel.",
            example: "/grill-me Refine the export and preview flow"
          },
          {
            title: "/goal Autonomous Goal Mode",
            text: "Run /goal <objective> (optionally with --max-rounds N, default 20, max 100) for autonomous end-to-end execution: a live Goal Mode banner displays the active objective, round counter, elapsed time, and a one-click Stop Goal button. Between turns, if neither goal_complete (requiring verification evidence) nor goal_blocked has been called, Pi Studio automatically triggers the next continuation round until verified complete or stopped.",
            example: "/goal --max-rounds 15 Fix type errors and verify all tests pass"
          },
          {
            title: "/export Cross-Agent Handoff & Raw Transcript",
            text: "Run /export (or use the HeaderBar Export button) for a read-only, secret-redacted Cross-Agent Handoff Markdown brief ready to paste into Codex, Claude Code, Antigravity, or Cursor, with one-click Copy, Download .md, and Save to Workspace actions. Use /export --raw or the sidebar session menu to download a redacted raw Markdown transcript with zero LLM tokens.",
            example: "/export Focus on auth & routing changes"
          },
          {
            title: "Multi-Agent Roles & Parallel Subagents (/agent, /team)",
            text: "Use /agent <role> <task> to select a role, or /team <task> to work in parallel. In Settings → Agent Roles, find roles by name, tool or responsibility and configure their model, thinking level and tool permissions. Saving a built-in role creates an override in the active scope. Project roles require project trust before they can run. Cancel individual tasks from their progress cards or open their tool calls and output in Workbench. Stopping the parent session cancels its running subagents.",
            example: "/team Review frontend, backend, and test edge cases in parallel"
          },
          {
            title: "Switch models anytime & message timestamps",
            text: "You can open the composer model picker even while a reply is streaming to change models or thinking levels (taking effect on the next LLM call or follow-up). User bubbles include quick copy and clock icons (hover or focus to view the sent timestamp), while settled agent replies keep clean icon-only Copy and Reply Details buttons that open the popover with duration, sent/completed timestamps, and model parameters."
          }
        ]
      },
      images: {
        title: "Generate and find images",
        entries: [
          {
            title: "Choose an image model",
            text: "Open Settings → Image generation and choose automatic selection or a detected model. For Qoder ImageGen, sign in to the Qoder CLI and select it manually."
          },
          {
            title: "Describe your image",
            text: "Ask for an image in chat, or add the Generate image tag with the image button or slash command. If generation fails, expand the activity to see the error returned by the provider.",
            example: "/generate-image Morning light on a mountain lake in autumn"
          },
          {
            title: "Zoom, copy, download, or locate the file",
            text: "Click any sent image, draft attachment thumbnail, generated image, or image open in the workbench to inspect it uncropped in a fullscreen lightbox with wheel/button zoom (25%–500%), double-click 1:1 toggle, drag-to-pan, left/right gallery stepping, and one-click copy or download. Select a generated image’s path link below the card to jump directly into the workbench where you can copy its full path; generated files live in this folder inside the chat’s working directory.",
            example: ".pi-studio-images/",
            screenshot: "image"
          }
        ]
      },
      workbench: {
        title: "Workbench and terminal",
        entries: [
          {
            title: "Search and review",
            text: "Search the sidebar for a message and select its excerpt to jump to that turn. The file tree supports paging and searches across unopened folders. Type @filename in the composer, optionally with :12-18, to insert a file reference. Click a line number on either side of a diff to leave a review comment and add it to your chat draft. Text drafts survive reloading the tab. Image attachments stay in memory."
          },
          {
            title: "Collapsible change cards, continuous Review & floating Overview",
            text: "When a turn creates, edits (including out-of-project write/edit files such as ~/.npmrc), or (in Git repos) mutates files via shell, a compact collapsed bar summarizes the changed files and net +N -M counts. Expand it to inspect file type tags, basenames, paths, and quick revert actions, or click Review to open Workbench’s continuous session/turn diff viewer with previous/next stepping, Git working-tree switching, and conflict-checked atomic revert for in-project write/edit changes (reverting the latest turn in multi-turn session view; shell-only Git diffs and External files stay review/summary-only without reading disk content outside authorized folders, while Workbench → Changes explains the security boundary and offers a one-click Manage folders action if you want to authorize that directory for full diff review). When Workbench is closed on wide screens, a hideable top-right floating Overview card tracks cumulative session line totals and links straight to Review, Files, and Terminal."
          },
          {
            title: "File tree hidden files & context menu: Reveal, Edit, Copy Path & Add to Chat",
            text: "Workbench → Files displays dot-prefixed hidden directories and files by default (with a toolbar show/hide toggle and automatic refresh of expanded folders on workspace changes). Right-click any folder or file (or click its row menu) to reveal it in Finder/Explorer/File Manager, open it directly for editing, copy its full or relative path, or Add to chat (appending @relative-path or full path to the composer)."
          },
          {
            title: "Inline editing, Markdown soft wrap, auto-refresh & HTML sandbox",
            text: "Open text, Markdown, or .html files in Workbench → Files: previews automatically refresh shortly after disk changes (and include a manual Refresh button anytime). Markdown source viewing and editing wrap long lines automatically without horizontal scrollbars. Click Edit to modify source inline, and click Save to write to disk and automatically exit edit mode back to your previous view (or press ⌘S / Ctrl+S to save while staying in the editor). HTML files render live inside a strict sandboxed iframe with View Source and Open in Browser, and ⌥⌘M / ⇧⌘M toggles Workbench maximize."
          },
          {
            title: "Read a web page in the workbench",
            text: "Select a public web link in a reply to read the page in the workbench. To sign in or interact with the original page, select Open in browser."
          },
          {
            title: "External file previews and credential protection",
            text: "Open an external file link in Workbench to read source, preview Markdown or HTML, and edit supported files. Authentication files and private keys are protected. Text previews of models.json, mcp.json, and .env* are redacted and read-only. The HTML sandbox loads allowed page assets."
          },
          {
            title: "Use a shell or Pi TUI",
            text: "Open an interactive shell from the Terminal tab. Hand an idle chat to Pi TUI, then return it to the web UI and continue the same chat."
          }
        ]
      },
      settings: {
        title: "Configuration Center, Ecosystem & Local Service",
        entries: [
          {
            title: "Full-width Configuration Center, URL Hash Routing & Scope",
            text: "Open Settings (or press ⌘,) to enter the full-width Configuration Center while keeping your draft and scroll position. On narrow screens, use the category button at the top to search for and switch panels. Back to chat returns keyboard focus to the original control or the project navigation button. The scope control adapts to the active panel. The URL tracks the active project, chat, settings panel, scope, archive view, and Workbench tab so you can reload or use browser Back and Forward."
          },
          {
            title: "Appearance, Models, Auth & Core Settings",
            text: "Customize theme and typography under Appearance; manage default models, OAuth/API keys, and models.json custom endpoints under Models & Auth; and tune built-in tools, Codemode, compaction, retries, and proxy under Core Settings (with a Schema-validated JSON toggle)."
          },
          {
            title: "Project Trust Audit & Context Chain (Safe Global Symlinks)",
            text: "Inspect protected .pi/* and .agents/skills files in Project Trust before choosing Trust Project, Deny Trust, or Restore Inheritance (previewing ancestor or defaultProjectTrust fallback). View and edit the AGENTS.md chain plus SYSTEM.md files in Context & Prompts—global ~/.pi/agent/* symlinks pointing to non-sensitive .md files inside your home directory are displayed with their target path and safely edited without breaking the symlink."
          },
          {
            title: "Packages, MCP Import, Skills, Prompts & TUI",
            text: "Install or update Pi packages, toggle builtin:* capabilities, configure third-party agents, and search npm in Packages & Add-ons. Manage global/project mcp.json, import from 6 external AI clients (disabled by default until probed), or enable Web Tools in MCP Servers, and use the dual-pane Skills & Prompt Templates workbenches (with search, Markdown reader mode, starter templates, variable chips, and live argument preview) alongside Keybindings and Themes."
          },
          {
            title: "Standalone Settings Routes & Live Config Hot-Refresh",
            text: "Open settings directly at addresses such as /settings/models or /settings/agents and use your browser’s Back and Forward buttons. Settings lists update after on-disk edits to models, MCP, agent roles, or nested Skills, and idle sessions reload their configuration. Panels with unsaved drafts keep your edits and show a reload prompt. Core settings keep separate form and JSON drafts for each scope. On a narrow screen, use the category chooser to search settings."
          },
          {
            title: "Check the service",
            text: "See daemon status, build fingerprint, and notification options in Studio → Local service. Use the command below from your terminal and run piw restart when tasks are idle.",
            example: "piw status"
          }
        ]
      }
    }
  }
};
