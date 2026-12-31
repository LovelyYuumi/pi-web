import type { Language } from "../lib/i18n";

export type GuideSectionId = "quickstart" | "connect" | "workflows" | "controls" | "insights" | "shortcuts";
export type HeroStageMode = "magpie" | "plan" | "controls" | "usage";
export type ConnectTabId = "magpie" | "acp" | "oauth" | "apikey";

export interface GuideNavItem {
  id: GuideSectionId;
  label: string;
}

export interface GuideCliPreset {
  id: "install" | "start" | "reset";
  label: string;
  command: string;
  note: string;
}

export interface GuideWizardStepCopy {
  step: number;
  title: string;
  summary: string;
  detail: string;
  highlight: string;
}

export interface GuideConnectMethodCopy {
  id: ConnectTabId;
  name: string;
  badge: string;
  headline: string;
  summary: string;
  points: string[];
  actionHint: string;
}

export interface GuideSlashCommandCopy {
  cmd: string;
  title: string;
  summary: string;
  example: string;
  outcome: string;
}

export interface GuideImagePipelineStage {
  label: string;
  detail: string;
}

export interface GuideContent {
  pageTitle: string;
  brandSub: string;
  nav: GuideNavItem[];
  topbar: {
    searchPlaceholder: string;
    searchButton: string;
    openWorkbench: string;
    themeLight: string;
    themeDark: string;
    langSwitch: string;
  };
  hero: {
    headline: string;
    subline: string;
    primaryCta: string;
    secondaryCta: string;
    copied: string;
    copy: string;
    cliPresets: GuideCliPreset[];
    stageModes: Record<HeroStageMode, { label: string; title: string; caption: string }>;
  };
  quickstart: {
    title: string;
    subline: string;
    replayNote: string;
    steps: GuideWizardStepCopy[];
  };
  connect: {
    title: string;
    subline: string;
    methods: GuideConnectMethodCopy[];
    flowLabels: {
      studio: string;
      gateway: string;
      vendor: string;
      gatewayMeta: string;
      benefits: string[];
    };
  };
  workflows: {
    title: string;
    subline: string;
    copyCmd: string;
    copiedCmd: string;
    exampleLabel: string;
    outcomeLabel: string;
    commands: GuideSlashCommandCopy[];
    galleryTitle: string;
    galleryCaption: string;
    zoomHint: string;
  };
  controls: {
    title: string;
    subline: string;
    browser: {
      title: string;
      summary: string;
      channels: string[];
      steps: string[];
    };
    desktop: {
      title: string;
      summary: string;
      approvalNote: string;
      platforms: Array<{ name: string; note: string }>;
    };
    images: {
      title: string;
      summary: string;
      pipelineLabel: string;
      pipeline: GuideImagePipelineStage[];
      qoderNote: string;
    };
  };
  insights: {
    title: string;
    subline: string;
    contextCard: {
      title: string;
      summary: string;
      interactiveLabel: string;
      modelDefaultLabel: string;
      compactionLabel: string;
      overrideNote: string;
    };
    usageCard: {
      title: string;
      summary: string;
      previewBadge: string;
      metrics: Array<{ label: string; desc: string }>;
      privacyNote: string;
    };
    storageCard: {
      title: string;
      summary: string;
      paths: Array<{ path: string; desc: string }>;
    };
  };
  shortcuts: {
    title: string;
    subline: string;
    searchPlaceholder: string;
    allGroups: string;
    emptyResult: string;
    macLabel: string;
    otherLabel: string;
    groupLabels: Record<"布局导航" | "会话与编辑" | "终端与界面", string>;
  };
  spotlight: {
    placeholder: string;
    empty: string;
    escHint: string;
    enterHint: string;
    sectionBadge: string;
    commandBadge: string;
    shortcutBadge: string;
  };
  footer: {
    tagline: string;
    openStudio: string;
    openSettings: string;
    backToTop: string;
  };
}

export const GUIDE_CONTENT: Record<Language, GuideContent> = {
  "zh-CN": {
    pageTitle: "使用指南 | Pi Studio",
    brandSub: "本地 AI 工程工作台",
    nav: [
      { id: "quickstart", label: "快速上手" },
      { id: "connect", label: "模型接入" },
      { id: "workflows", label: "核心工作流" },
      { id: "controls", label: "操控与生图" },
      { id: "insights", label: "窗口与用量" },
      { id: "shortcuts", label: "快捷键" }
    ],
    topbar: {
      searchPlaceholder: "搜索命令、功能或快捷键…",
      searchButton: "速搜",
      openWorkbench: "打开工作台",
      themeLight: "切到浅色",
      themeDark: "切到深色",
      langSwitch: "EN"
    },
    hero: {
      headline: "一个本地窗口，\n驾驭全链路 AI 工程",
      subline: "基于官方 Pi CLI 的本机桌面与浏览器工作台——提供开箱即用的单窗口桌面 App（macOS / Windows）并完整保留浏览器访问，直连订阅、只读规划、差异审查、浏览器与桌面操控，全部运行在你自己的电脑上。",
      primaryCta: "开始使用",
      secondaryCta: "浏览斜杠命令",
      copied: "已复制",
      copy: "复制",
      cliPresets: [
        {
          id: "start",
          label: "启动工作台",
          command: "piw",
          note: "在任意项目目录运行，自动启动本地服务并在浏览器打开工作台；传入 piw --app 可直接聚焦桌面端并切换项目。"
        },
        {
          id: "install",
          label: "安装桌面端 (macOS)",
          command: "curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.sh | bash",
          note: "免预装 Node.js，一键下载校验 DMG、自动放行 macOS 安全授权并打开单窗口桌面 App；CLI 模式仍可用 install.sh。"
        },
        {
          id: "reset",
          label: "桌面端切项目",
          command: "piw --app",
          note: "复用同一本地服务与单实例桌面窗口打开当前目录；如需无头安全链接仍可用 piw --no-open。"
        }
      ],
      stageModes: {
        magpie: {
          label: "Qoder 直连",
          title: "Magpie 本地网关直连 API",
          caption: "静默托盘运行，跳过中间封装，直接获得真实 TPS、上下文与原生工具链。"
        },
        plan: {
          label: "/plan 规划",
          title: "先只读探索，确认后再动手改代码",
          caption: "规划阶段自动锁定只读工具，审批方案后才允许写入与执行命令。"
        },
        controls: {
          label: "浏览器 & 桌面",
          title: "直接操控已登录网页与桌面应用",
          caption: "按范围授权审批，支持 OpenCLI Browser Bridge、Playwright 与 CuaDriver。"
        },
        usage: {
          label: "用量统计",
          title: "纯本地 Token、缓存命中率与 TPS 看板",
          caption: "直接读取 ~/.pi/agent/sessions 与本机子 Agent / 辅助调用无正文账本，增量缓存统计，零云端上报。"
        }
      }
    },
    quickstart: {
      title: "连接模型，开始第一次对话",
      subline: "在欢迎页选择接入方式，也可稍后设置。项目空会话的快捷任务只会添加到草稿。网络中断后可重新运行 piw setup --managed，支持分段时会复用已完成的部分。",
      replayNote: "完成后随时可在「设置 → 本地服务与通知」一键重置并重走引导。",
      steps: [
        {
          step: 1,
          title: "按需调整外观",
          summary: "展开「个性化外观」，点击主题即可预览。窄窗口会收起输入框旁的粒子开关，仍可在「外观与排版 → 语言与主题」关闭动效。",
          detail: "内置 2 套双模标准色板（青瓷 / 蓝晒）与 10 套特效主题（黑曜棱镜、熔金锻炉、极光冰川、星穹夜幕、绯夜月蚀、渊海萤光、樱雾琉璃、松烟宣纸、青柠气泡、蜜糖晨光），支持按浅色 / 深色筛选快速挑选，同屏切换浅色 / 深色 / 跟随系统，智能记忆明暗配对。",
          highlight: "对话和文档预览支持中文粗体、斜体、表格智能列宽均衡与长代码自动折行（表头吸顶，顶栏支持原地「宽屏」突破正文栏、「全屏」弹窗查看及复制 Markdown / TSV）。如果网址本身含中文逗号或句号，请使用 Markdown 链接或用尖括号包住网址。在「常用设置」调字号，按 / 搜索「行高」。进入「外观与排版 → 方案与备份」可同时开启多个内置方案。再点一次只取消该方案，也可连续点击「撤销外观变更」逐步回退。"
        },
        {
          step: 2,
          title: "选接入方式",
          summary: "从 3 条清晰入口里挑一个最顺手的来源。",
          detail: "支持 Google AI Ultra / OpenAI Codex / Claude / Copilot 原生账号一键登录、Qoder 订阅直连（Magpie），或直接粘贴 API Key。",
          highlight: "如果本机已经存在可用凭据，也可以直接跳过接入进入下一步。"
        },
        {
          step: 3,
          title: "就地完成连接",
          summary: "每一步只显示当前唯一动作，不跳出主页面。",
          detail: "选择 Qoder 直连时会自动下载官方 Magpie（校验 SHA-256）、静默托盘启动、后台预热 Qoder 插件并唤起浏览器授权。",
          highlight: "浏览器完成授权切回标签页后，状态立刻自动同步，无需手动刷新。"
        },
        {
          step: 4,
          title: "挑选常用模型",
          summary: "勾出最常用的几个模型，让底部模型选择器干净利落。",
          detail: "支持按名称、ID 或供应商即时检索，点击星标直接设为新会话默认模型，所有改动实时自动保存。",
          highlight: "不想筛选？留空即展示全部可用模型。"
        },
        {
          step: 5,
          title: "设置默认偏好",
          summary: "一键定好默认思考强度与全局上下文窗口。",
          detail: "选定默认模型后，引导页和模型设置会按模型能力显示思考档位。GPT-6.3 Astra 从「低」起步。还可设置 128K 到 1M 的全局上下文窗口。",
          highlight: "点选即写入配置，不再需要到处找保存按钮。"
        },
        {
          step: 6,
          title: "浏览器与桌面",
          summary: "按需开启已登录网页操控与 Computer Use 桌面能力（可选）。",
          detail: "默认收起零干扰；打开开关后就地完成扩展安装、连接测试与 macOS 系统权限检查，不需要时 1 秒点「暂不开启，继续」跳过。",
          highlight: "在「常用设置 → 权限与执行」设置所有项目的新会话默认权限。初始为「敏感确认」，设为「完全放行」前会请你确认。输入框下方可单独切换当前会话权限（本会话记住的授权按精确/目录范围持久化，可用 /permission clear-rules 随时清空）。ACP 要求此会话设为「完全放行」，审批仍由 ACP 单独管理；这不是系统沙箱。"
        },
        {
          step: 7,
          title: "发出第一条指令",
          summary: "点一条示例提问或打开右侧工作台，立刻开始协作。点击输入框或工具栏的空白处，可在草稿末尾继续输入。",
          detail: "右上角可随时展开文件树、工作区与分支对比 Diff、可视化 Git 提交日志（含 Fetch/Pull/Merge/Rebase 与全屏审查）、跨会话持久化任务图（.pi/tasks/ DAG 与一键开新会话接力）、独立隔离实时网页预览（含 DOM 元素拾取自动反查源码行）及交互终端，标签页支持右键批量关闭且按会话独立记忆展开状态与已打开的文件预览；左下角可一键切换 2 套双模标准色板与 10 套特效主题，按 ⌘K / Ctrl+K 打开全局命令面板。",
          highlight: "配对后可单独重试工作区。切回会话会恢复仍可核对的历史 Diff；行批注只加入草稿，不会发送。仅可审阅的变更不会自动撤销，联合回退必须先通过预检。"
        }
      ]
    },
    connect: {
      title: "四条接入路径，各取所长",
      subline: "按你的账号类型选择最稳、最顺手的连接方式，全部凭据仅保存在本机。",
      methods: [
        {
          id: "magpie",
          name: "Qoder 订阅直连（Magpie）",
          badge: "推荐",
          headline: "直连 API，解锁真实 TPS 与完整上下文",
          summary: "Pi Studio 内置官方 Magpie 下载安装、SHA-256 校验、静默托盘启动与 Qoder 一键授权；装完不弹遮挡窗口，支持按需勾选同步模型与一键卸载。",
          points: [
            "直走 OpenAI / Responses 协议，精准统计真实 TPS 与上下文占比",
            "自动后台预热 Qoder 插件，缩短首次浏览器授权等待时间",
            "右上角查看 Magpie 额度。国际版缺少企业额度时，可在「连接账号」用同一企业账号登录 Qoder CLI，刷新后查看单独标注的组织资源包。"
          ],
          actionHint: "路径：首次引导第 2 步，或「设置 → 连接账号 → Magpie 本地网关」"
        },
        {
          id: "acp",
          name: "Google AI Ultra（原生）",
          badge: "官方直连",
          headline: "Pi 原生一键登录 Google AI Ultra 订阅",
          summary: "基于 Pi 1.9.0+ 官方 Google OAuth + PKCE/DPoP 原生授权，直连 Gemini Helium / Gemini 4 Hydrogen / Neon / Carbon 与 Gemini 3.5 Flash-Lite 独立月度第三方应用配额池（不影响 Antigravity IDE 额度）。",
          points: [
            "一键浏览器授权并支持回调链接手动粘贴兜底（7 天到期提醒重登）",
            "顶栏额度弹窗独立展示本月累计 Token/轮次，触达月度上限时自动显示官方重置倒计时",
            "原生直连完整支持 Pi 工具链、权限守卫、真实 TPS 与上下文统计；用满后可随时切回 GEMINI_API_KEY"
          ],
          actionHint: "路径：首次引导「订阅账号一键登录」，或「设置 → 连接账号 → Google AI Ultra」"
        },
        {
          id: "oauth",
          name: "账号一键 OAuth",
          badge: "免配 Key",
          headline: "OpenAI Codex、Claude、Copilot 浏览器直登",
          summary: "选择服务商后在浏览器完成授权，切回 Pi Studio 瞬间完成凭据同步与模型刷新，并自动展示订阅周期额度。",
          points: [
            "支持浏览器自动回调与设备码一键复制",
            "授权完成后自动刷新模型目录与顶栏额度胶囊",
            "凭证安全写入 ~/.pi/agent/auth.json（仅本机 600 权限）"
          ],
          actionHint: "路径：首次引导第 2 步，或「设置 → 连接账号」"
        },
        {
          id: "apikey",
          name: "API Key & 自定义端点",
          badge: "全兼容",
          headline: "DeepSeek、OpenAI、Gemini、Kimi 与本地 Ollama",
          summary: "粘贴主流服务商 API Key 即可生效；也支持添加任意 OpenAI / Anthropic 兼容中转站或本地推理服务。",
          points: [
            "密钥只存本机，服务端严格剥离，绝不回传浏览器",
            "支持自定义端点模型清单、上下文窗口与推理开关",
            "多 Provider 并行共存，随时在对话框底部无缝切换"
          ],
          actionHint: "路径：「设置 → 连接账号」或「设置 → 自定义端点」"
        }
      ],
      flowLabels: {
        studio: "Pi Studio",
        gateway: "Magpie 本地网关",
        vendor: "Qoder / 上游 API",
        gatewayMeta: "127.0.0.1:3425 · 静默托盘运行",
        benefits: ["真实 TPS 计时", "精准上下文占比", "自选同步模型", "一键干净卸载"]
      }
    },
    workflows: {
      title: "输入 / 触发核心工程工作流",
      subline: "把高频研发动作沉淀为清晰可控的斜杠命令，点一下即可预览用法并复制。",
      copyCmd: "复制命令",
      copiedCmd: "已复制",
      exampleLabel: "示例指令",
      outcomeLabel: "工作台效果",
      commands: [
        {
          cmd: "/plan",
          title: "先只读规划，审批后再改动",
          summary: "自动进入只读探索模式：AI 可以读代码、搜符号，但不能修改文件或跑破坏性命令，直到你点批准。",
          example: "/plan 给登录接口加上限流与审计日志，先列出改动文件和风险点",
          outcome: "审批前对照原始需求、文件和验证清单。方案提供需求关联时，可按编号查看每项要求对应的检查。可选择「批准并执行」（同步初始化输入框上方实时步骤清单 `update_steps`）、「转入 /goal 执行」或「生成任务板并执行」（自动将方案步骤与验收项落盘为 .pi/tasks/<boardId>.json 任务图并绑定 /goal 门禁）。普通对话中遇到 3 步以上复杂任务时，Agent 也会自动调用 `update_steps` 在输入框上方展示可折叠的实时进度条与当前进行步骤，全部完成后自动收起并支持一键关闭。选择转入 /goal 后会检查命令记录、计划文件状态与绑定任务板的必选节点，文件变化需复验。系统会在本地复核已记录的直接编辑，发现问题后限制修复次数并要求复验。有记录的改动可点「查看变更」。项目外等未覆盖的改动请自行核对。单项可直接确认，多项请逐项核对，选「暂不通过」会暂停目标。部分复核时请自行检查遗漏的改动。展开「查看验收记录」可核对当时的结果。失败时点「继续修复」只会追加草稿。只列出测试或只编译需手动核对。启用调度时仍会核对费用授权。"
        },
        {
          cmd: "/grill-me",
          title: "先对齐需求，再动第一行代码",
          summary: "面对模糊需求时，让 AI 通过结构化选择题逐项追问关键边界，避免做偏返工。",
          example: "/grill-me 我想重构团队的权限系统，先和我对齐关键设计决策",
          outcome: "弹出清晰的交互式问答卡片，点选确认后直接产出精准实施方案。"
        },
        {
          cmd: "/review",
          title: "只读代码审查",
          summary: "针对当前分支改动、指定提交或未暂存 Diff 发起系统性审查，挑出逻辑漏洞、竞态与边界缺陷。",
          example: "/review --base main --focus 安全性与并发状态更新",
          outcome: "按严重级别输出可点击的文件行号定位报告，全程不污染工作区。"
        },
        {
          cmd: "/team",
          title: "多 Agent 并行协同与智能超时保护",
          summary: "把复杂任务分给研究、实现和审查角色。独立任务可并行，声明了前置任务的工作会等它们全部完成。并行名额有限时优先启动依赖链较长的前置任务。上游失败或取消时，跳过依赖它的任务。默认总时限 25 分钟，连续 5 分钟无活动会中止。",
          example: "/team 分别从前后端与测试三个角度审查并修复本次改动",
          outcome: "对话内按批次展示可折叠协同面板、明确拆分完成/失败状态与结论摘要，点开任意卡片即可在工作台实时查看完整输出流。"
        },
        {
          cmd: "/goal",
          title: "多轮自主推进与验收",
          summary: "适合需要反复编译、测试、修错直到全绿的长任务，支持设定最大轮次、中途编辑目标以及通过 --board <boardId> 绑定 .pi/tasks/ 任务板硬门禁。",
          example: "/goal --board auth-v2 --max-rounds 8 按依赖完成任务板全部节点并保证测试全绿",
          outcome: "Pi 会按现有配置重试。目标暂停后，展开输入框上方的提示查看可能原因、已有进度和下一步。操作结果不明时先检查文件和外部状态，避免重复执行。确认后点「继续目标」或输入 /goal resume，恢复后要重新验证。验证命令即使正常退出，报告中明确失败、未发现测试或输出被标记为截断时，也不会计入命令成功。轮次用尽时可明确授权下一组。点「搁置」或输入 /goal dismiss 保留历史并关闭提醒。"
        },
        {
          cmd: "/generate-image",
          title: "对话内直接生图",
          summary: "快速生成界面概念图、配图或图标，自动保存到项目 .pi-studio-images 目录并在回复正文内原地直出精美画廊预览。",
          example: "/generate-image 一盏极简翡翠绿玻璃台灯，柔和建筑日光摄影质感",
          outcome: "图文按段落一一对应、悬浮提供放大/下载/工作台定位，底部同步展示已创建图片文件条，自动按优先级回退可用生图源；工作区内的截图链接也会直接显示。临时截图可点「查看并保存」，核对文件路径后为当前会话保留本地副本。"
        },
        {
          cmd: "/handoff",
          title: "提炼上下文，无缝交接到新会话",
          summary: "长任务上下文接近上限时，将关键决策、涉及文件与下一步目标提炼为自包含简报，在全新上下文窗口无缝续跑。",
          example: "/handoff 继续实现前端交互并补齐单元测试",
          outcome: "弹出可编辑的交接简报，支持填入新会话输入框或一键新建并立即发送。"
        },
        {
          cmd: "/btw",
          title: "零污染旁白快问",
          summary: "主对话进行中随时顺手问个小问题，自动携带当前只读上下文，不打断主任务也不写入主会话历史。",
          example: "/btw 刚才那个鉴权 token 的有效期是多久？",
          outcome: "在右侧全高悬浮抽屉内直接回复并支持多轮追问，关闭即走，不消耗主窗口上下文。"
        },
        {
          cmd: "/recap",
          title: "只读进展速览",
          summary: "离开长会话后再回来，一键梳理当前目标、已完成进展、未完成项与下一步建议，不压缩也不改动原对话。",
          example: "/recap",
          outcome: "弹出清爽的进展速览卡片，可一键将建议的下一步填入输入框继续推进。"
        },
        {
          cmd: "/init",
          title: "一键初始化项目 AGENTS.md",
          summary: "只读扫描当前仓库结构与构建/测试脚本，自动起草一份高信号的项目协作指南 AGENTS.md。",
          example: "/init 强调测试命令与代码风格约束",
          outcome: "支持预览、手动编辑与原文件对比，确认后再安全写入项目根目录。"
        },
        {
          cmd: "/export",
          title: "一键导出会话交接文档",
          summary: "把当前对话的决策、改动摘要与待办整理成干净的 Markdown，方便归档或团队交接。",
          example: "/export --save docs/handover.md 重点整理数据库迁移与回滚步骤",
          outcome: "直接生成结构化交接文件，无需手动翻聊天记录拼凑。"
        }
      ],
      galleryTitle: "对话与代码，在同一个画面协同",
      galleryCaption: "点提问下方的铅笔可将本轮（含首轮与原图片附件）直接撤回到主输入框修改、切换模型或增删附件；最新一轮无文件改动时一步撤回，涉及文件改动或后续多轮时先预检确认仅撤回对话还是同时回退文件，旧回答均保留在 /tree 中。模型登录失效或请求出错时，错误卡片也提供直达「账号与登录」与一键「撤回到输入框」。要保留当前进度并新开对话，请点分叉按钮。多个项目可以共用主目录，会话各自独立。移除目录后，点击会话的「重新关联」恢复目录访问，不改变默认主目录。旧版移除的目录可在原项目的「管理项目目录」中加回。首次打开长会话时先显示最近六轮，再自动补齐历史。生成中的回复也能在加载时继续显示。侧栏可筛选等你回复、未读异常或完成未读。打开项目或会话旁的「⋯」可分别查看会话数和更新时间；在项目「⋯」菜单中点击「批量管理会话」可在侧栏原地多选（支持 Shift 连选，全选自动跳过置顶并拦截运行中会话），一键批量归档或确认后批量永久删除。点击空项目可查看提示。设置中的「本地服务与通知」可开启等待五分钟提醒，也可运行环境自检，分别检查 Pi、模型目录、主目录权限和可选插件。点击项目会话右上角的「会话摘要」查看最近一轮测试、变更、产物和子任务。长会话重连会核对已加载的历史，若只有末尾变化，通常只需补齐最近六轮。打开右上角「⋯」→「查找当前会话」，按轮搜索已加载的问题和回复。较早的消息加载完成后会自动更新结果。Enter 和 Shift+Enter 切换匹配轮次，Esc 退出。⌘F 或 Ctrl+F 使用浏览器页面查找。项目页列出当前目录的常见文件与候选命令，添加到草稿后可编辑，不自动执行。用量页可对照测试报告、耗时、估算费用和换模型前后的缓存命中率。文档与图片打开当前文件，点轮次跳回记录。指定可信的本地站点和宽度后，点「检查首屏并截图」查看隔离浏览器中的深浅首屏、横向溢出及疑似遮挡。受限资源可能影响显示。反馈和验收清单会追加到草稿末尾，可直接编辑后再发送。同一轮内多批子任务尝试写入同一文件时，展开子任务可查看合并提示，有变更记录时可打开本轮差异。交付前检查冲突和未提交文件。切到「时间线」后输入问题、文件名或 #3 定位轮次。侧栏和工作台支持拖拽调宽，双击分隔条恢复默认。切换窗口宽度时保留当前会话，小窗口会为对话留出空间。向上翻阅时，底部的消息会逐渐淡出。点击「回到最新」可完整查看最后一条回复。对话导航可用上下键、Home 和 End 选择，按 Enter 跳转。首次对话后自动生成简洁标题，左下角统一主题切换器提供 2 套标准色板（青瓷 / 蓝晒）与 10 套特效主题（黑曜棱镜、熔金锻炉、极光冰川、星穹夜幕、绯夜月蚀、渊海萤光、樱雾琉璃、松烟宣纸、青柠气泡、蜜糖晨光，可按浅色 / 深色筛选，智能明暗配对及动态 Favicon）；中间流式对话支持 `/` 命令、`@` 文件、多选 `$` 技能自由叠加与动态能量推理滑块，外部网址直接在新标签页打开并附带可选「工作台阅读器」图标；右侧统一单行工作台支持同屏分栏预览、可折叠目录树、IDEA 级分支对比、可视化 Git 提交日志与交互终端。点击下方任意主题胶囊可实时预览换肤效果。",
      zoomHint: "点击查看大图"
    },
    controls: {
      title: "超越对话：浏览器、桌面与生图",
      subline: "让 AI 真正动手帮你打开页面、核对界面、操作桌面软件，甚至生成视觉素材。",
      browser: {
        title: "联网搜索与浏览器操控",
        summary: "内置公开网页搜索（Web Search）随服务启动默认开启；需要操作已登录网站时，可按需开启浏览器操控复用本机 Chrome / Edge 标签页。",
        channels: ["内置 Web Search（默认开启）", "OpenCLI · Browser Bridge", "Playwright · Chrome / Edge"],
        steps: [
          "公开网页搜索与正文抓取开箱即用，可在「设置 → MCP 工具」随时停用",
          "如需操控已登录标签页，在「设置 → 浏览器与桌面」或引导第 5 步开启并安装官方扩展",
          "点击「测试连接」验证通过即可在对话中直接指挥浏览器"
        ]
      },
      desktop: {
        title: "Computer Use 桌面操控",
        summary: "查看应用窗口与屏幕画面，使用键鼠完成跨软件操作；权限统一收口至对话底部四档护栏，系统隐私权限始终由你掌控。",
        approvalNote: "完全放行下自动执行无弹窗；智能自动下常规操作本地 AST 秒级放行、灰区由分类器判险、硬红线与离线回退人工确认；敏感确认下按窗口与整屏范围询问；只读模式下禁止桌面操作。",
        platforms: [
          { name: "macOS", note: "为 CuaDriver.app 授予辅助功能与屏幕录制权限，支持一键检查与 Finder 定位。" },
          { name: "Windows", note: "在已登录的图形桌面会话中使用，管理员窗口仍由你亲自操作。" }
        ]
      },
      images: {
        title: "多源图片生成",
        summary: "统一整合 Pi 原生模型、Codex CLI、Magpie 网关与 Qoder CLI，自动挑选最优生图源。",
        pipelineLabel: "自动回退优先级",
        pipeline: [
          { label: "1. Pi 原生模型", detail: "OpenRouter / Gemini / OpenAI 直连生图" },
          { label: "2. Codex CLI", detail: "复用本机已登录 Codex 账号直接出图" },
          { label: "3. Magpie 网关", detail: "自动发现 GPT Image / Grok / Qwen 生图" },
          { label: "4. Qoder ImageGen", detail: "装好 Qoder CLI 后可手动选用出图" }
        ],
        qoderNote: "说明：Magpie 直连的 Qoder 插件仅提供对话模型；如需使用 Qoder ImageGen，请在「连接账号」连接 Qoder CLI。"
      }
    },
    insights: {
      title: "精细掌控上下文、用量与本地数据",
      subline: "从输入框的模型菜单打开「执行策略」，在本机管理授权池、运行方式和预算。搜索 Fast，选择带闪电的 Codex 订阅模型，再打开思考强度上方的开关。Fast 仅加速本会话的当前模型，会消耗更多订阅额度，切换模型后关闭。",
      contextCard: {
        title: "全局 + 单模型上下文窗口与构成透视",
        summary: "可设置全局或单模型上下文上限。悬停底栏圆环可查看系统提示、MCP 工具、对话与工具输出的 Token 占比，手动压缩或使用 /handoff 交接。切换到较小窗口后，Pi 可能在发送前自动压缩。手动或自动压缩期间仍可编辑草稿，无需重发，需要中断时点击输入区停止按钮即可取消。",
        interactiveLabel: "点选预设预览上下文策略效果",
        modelDefaultLabel: "跟随模型默认",
        compactionLabel: "自动压缩预警线",
        overrideNote: "单模型单独设置的窗口大小优先级高于全局默认，且非破坏性存储于 models.json。"
      },
      usageCard: {
        title: "纯本地模型用量与订阅每日消耗看板",
        summary: "顶栏可按模型查看用量和订阅曲线。额度刷新失败时保留上次结果，点开右上角「额度」可重试。切换统计周期会取消上个查询。点按趋势图或用方向键逐项查看，Home 和 End 跳到首尾。缓存对照不足五次时会提示样本较少。每日消耗仅累计同一周期内采样到的下降，用百分点表示。过期读数和无法归属的跨日变化不计入。回升不抵扣，短时波动可能影响估算。默认从首条消息本地提取标题。模型池留空时手动选模。勾选模型后可选智能均衡、省钱或极速，手动选择会锁定当前会话。无需填价，未知费用使用前按任务确认。预算按预估检查，并非硬上限。连续任务参考最近的缓存读取和写入单价，换模型按冷启动比较，预算不依赖缓存优惠。缓存命中率按输入量加权，缓存净价差计入写入成本。执行策略默认开启「启用 Codemode 脚本编排」（Pi 1.10+ 非只读模式下允许模型以单段 JS 脚本并行读文件、过滤日志与串联工具，过程面板可展开查看内部嵌套调用树，文件改写、权限拦截与一键撤销均完整生效；若你已在 settings.json 的 defaultTools 中排除 codemode 则保持尊重），并可在「设置 → 核心设置」配置 `codemode.mode`（`on` / `only`）与 `codemode.inlineBudget`。执行策略默认开启「精简重复工具日志」，模型看到重复行和次数，原始工具记录仍可查看。需要逐行核对时可以关闭。「复用相同文件内容」默认开启，每次都实际读取文件。交错查看同一文件的不同区段时，可引用当前上下文内最近四个互不重叠的完整区段。新读取范围横跨多个已有区段时，只有重叠部分逐行完全一致才会引用已有长文本，其余正文和续读提示保留。「本轮详情 → Token 与费用」按请求累计引用次数和少传的文本字节，并提示系统指令、工具或模型变化。在「用量与额度」展开连续调用的缓存命中率，比较 5 分钟内沿用模型和切换后的记录。子任务在同一会话共享并发上限，省钱调度为 2，其他情况为 4。目标模式遇到两种工具失败交替重复三次时暂停。极速参考近期模型响应时间。点击回复底部的速度查看首字延迟、模型、工具和等待耗时，各项可能重叠。点缓存直接查看用量，点 ⓘ 可切换到模型参数。方向键切换页签，Esc 关闭。在测试明细查看已记录的退出码和 Git 提交，有记录时可核对当前版本。复测和继续修复仅追加草稿。",
        previewBadge: "可视化示意",
        metrics: [
          { label: "总 Token 与构成", desc: "清晰拆解输出、新输入、缓存读取与缓存写入" },
          { label: "真实平均 TPS", desc: "基于 Pi 原生会话计时计算，悬浮或点击详情可完整查看并按 Esc 关闭" },
          { label: "24 小时节奏 & 排行", desc: "按用量、调用次数或生成速度一键排序模型" }
        ],
        privacyNote: "入口：「设置 → 用量与额度」。数据仅在你本机计算，不向任何外部服务器发送统计。"
      },
      storageCard: {
        title: "统一整洁的本机目录结构",
        summary: "Pi Studio 自身状态已整合至 ~/.pi/studio，与 Pi CLI 原生目录清晰分层，便于备份与迁移。在「设置 → 高级与安全 → Hooks 与门禁」可配置全局或项目级确定性生命周期钩子（格式化、秘钥/断点拦截、/goal 验收门禁与 Worktree 初始化），并自动兼容发现项目内的 Claude Code hooks（受项目信任门禁保护）。「设置 → 本地服务与通知」内置代码智能（LSP）总开关与探测器：TypeScript/JavaScript 开箱即用，自动探测 Python/Go/Rust/C++/Java 语言服务器，让 Agent 与只读 /plan 可直接语义跳转/查引用，并在 edit/write 后自动仅回灌本次新引入的 Error。此外，Agent 可通过 `bg_process` 托管本机开发服务（环形日志缓冲、会话结束自动清理）并用隔离无头浏览器 `browser_verify` 自主检验页面交互、Console/PageError 与布局溢出，验收结果直接接入 `/goal` 门禁并在会话摘要呈现「交付证据卡」；`/goal` 进行中或暂停时均可点击「编辑目标」或输入 `/goal edit` 随时调整目标描述与轮次上限而不重置进度。「设置 → 记忆 → 规则草案」可将跨会话避坑经验提炼为带 Diff 预览的 `AGENTS.md` / Skill 草案供一键采纳；子 Agent 支持 `workspace: \"worktree\"` 隔离分支与 `message_subagent` 续跑纠偏；侧栏「任务指挥台」可一屏掌控所有活跃任务与待确认队列；左下角版本号入口在网页更新时会实时显示下载/安装进度条、百分比与阶段状态；「设置 → 高级与安全 → 沙箱与隔离」支持 macOS Seatbelt 零容器内核级真沙箱与本机 127.0.0.1 出网白名单代理，默认在「敏感确认」与「智能自动」模式下自动隔离工作区外写入、敏感凭据读取与未授权外网访问，并在拦截时支持一键本会话加白域名或单次绕过重试。「设置 → 本地服务与通知」与会话摘要「项目」页同步提供纯本地零外链增量代码库结构索引（Repo Map）与按需骨架预览，通过 `repo_map`、`codebase_search` 与 `discover_tools` 三个只读工具帮助 Agent 与 `/plan` 在零 Prompt Cache 损耗下秒级定位大型仓库核心符号、MCP 服务与 Skills。工作台「变更」页新增「AI 预审 / 多视角预审」与基于本机 `gh` CLI 的 GitHub CI/PR 半自动闭环：结构化 `P0/P1/P2` 发现会直接以行内卡片锚定到单栏与双栏 Diff 对应行，支持一键「交给 Agent 修复」「批量修复 P0/P1」或拉取脱敏 CI 失败日志 / PR 评审评论转入本地 `/goal` 修复；Agent 仅在本地改代码、跑测试与草拟回复，推送与发送 PR 回复始终保留人工显式二次确认。",
        paths: [
          { path: "~/.pi/studio/", desc: "Pi Studio 本地守护进程、托管版 Pi CLI、订阅每日额度快照（quota-history.jsonl）与本地跨会话记忆（memories/）" },
          { path: "~/.pi/agent/", desc: "Pi 原生会话记录（sessions/）、认证凭据、models.json、统一默认权限（pi-studio/permissions.json）与 AGENTS.md" },
          { path: "127.0.0.1:4721", desc: "严格仅监听本机环回地址，带 CSRF 校验与 60 秒一次性登录链接" }
        ]
      }
    },
    shortcuts: {
      title: "快捷键速查",
      subline: "常用操作一手直达，记住 ⌘K / Ctrl+K 就能调出几乎全部功能。",
      searchPlaceholder: "按功能名或按键过滤快捷键…",
      allGroups: "全部",
      emptyResult: "没有匹配的快捷键，换个关键词试试。",
      macLabel: "macOS",
      otherLabel: "Windows",
      groupLabels: {
        "布局导航": "布局导航",
        "会话与编辑": "会话与编辑",
        "终端与界面": "终端与界面"
      }
    },
    spotlight: {
      placeholder: "搜索使用指南：功能、/命令、快捷键…",
      empty: "没有找到相关条目",
      escHint: "ESC 关闭",
      enterHint: "↵ 跳转",
      sectionBadge: "章节",
      commandBadge: "命令",
      shortcutBadge: "快捷键"
    },
    footer: {
      tagline: "Pi Studio · 本地优先的 Pi CLI 桌面与浏览器工作台",
      openStudio: "回到工作台",
      openSettings: "打开设置",
      backToTop: "回到顶部"
    }
  },
  en: {
    pageTitle: "User Guide | Pi Studio",
    brandSub: "Local AI Engineering Workbench",
    nav: [
      { id: "quickstart", label: "Quick start" },
      { id: "connect", label: "Connect" },
      { id: "workflows", label: "Workflows" },
      { id: "controls", label: "Controls & Art" },
      { id: "insights", label: "Context & Usage" },
      { id: "shortcuts", label: "Shortcuts" }
    ],
    topbar: {
      searchPlaceholder: "Search commands, features, or shortcuts…",
      searchButton: "Search",
      openWorkbench: "Open Workbench",
      themeLight: "Light mode",
      themeDark: "Dark mode",
      langSwitch: "中文"
    },
    hero: {
      headline: "One local studio for every AI coding workflow",
      subline: "Pi Studio wraps the official Pi CLI in a fast local Desktop App (macOS & Windows) and browser workbench: direct subscriptions, read-only planning, diff review, browser & desktop controls, and private usage analytics — all on your machine.",
      primaryCta: "Get started",
      secondaryCta: "Explore Commands",
      copied: "Copied",
      copy: "Copy",
      cliPresets: [
        {
          id: "start",
          label: "Launch Studio",
          command: "piw",
          note: "Run inside any project folder to start the local daemon and open in browser; pass piw --app to focus the Desktop App."
        },
        {
          id: "install",
          label: "Desktop App (macOS)",
          command: "curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.sh | bash",
          note: "Self-contained single-window Desktop App (no Node.js needed) with SHA-256 verification and automatic macOS Gatekeeper setup; Windows uses install-desktop.ps1."
        },
        {
          id: "reset",
          label: "Open in Desktop App",
          command: "piw --app",
          note: "Focuses the single-instance Desktop App and switches to the current directory (browser tabs share the same local daemon)."
        }
      ],
      stageModes: {
        magpie: {
          label: "Qoder Direct",
          title: "Direct API via Local Magpie Gateway",
          caption: "Runs silently in your tray for real TPS, accurate context windows, and native Pi tools."
        },
        plan: {
          label: "/plan Mode",
          title: "Explore Read-Only First, Edit After Approval",
          caption: "Locks tools to read-only while designing the plan; unlocks edits only when you approve."
        },
        controls: {
          label: "Browser & Desktop",
          title: "Automate Signed-In Tabs & Desktop Apps",
          caption: "Scoped approvals with OpenCLI Browser Bridge, Playwright, and CuaDriver."
        },
        usage: {
          label: "Usage Analytics",
          title: "Local Token, Cache Hit Rate & TPS Dashboard",
          caption: "Computed incrementally from ~/.pi/agent/sessions plus the local zero-text subagent & auxiliary usage ledger with zero external telemetry."
        }
      }
    },
    quickstart: {
      title: "Connect a model and start chatting",
      subline: "Connect on the welcome screen or defer setup. Project starters only append to drafts. Rerun piw setup --managed after interruptions to reuse completed chunks where supported.",
      replayNote: "Replay anytime from Settings → Local service & alerts → Reset & replay onboarding.",
      steps: [
        {
          step: 1,
          title: "Pick your look",
          summary: "Expand Appearance to preview a theme. When the particle shortcut is hidden in narrow windows, turn off effects in Appearance & typography → Language & theme.",
          detail: "Choose between 2 dual-mode standard palettes (Jade, Blueprint) and 10 FX themes (Obsidian Prism, Molten Forge, Glacial Aurora, Starlit Vault, Crimson Eclipse, Abyssal Glow, Sakura Glass, Sumi Paper, Citrus Fizz, Honey Morning), filterable by Light / Dark, with instant Light / Dark / System switching and smart scheme pairing.",
          highlight: "Chats and previews support Chinese emphasis, smart table column balancing, and clean wrapping for long inline SQL/paths (with sticky headers, inline Wide breakout, Fullscreen table viewer, and Markdown/TSV copy). For URLs containing Chinese commas or full stops, use a Markdown link or wrap the URL in angle brackets. Adjust text size in General or press / to search. Under Appearance & typography → Profiles & backup, combine built-in profiles. Click one again to turn it off, or use Undo repeatedly to step back."
        },
        {
          step: 2,
          title: "Pick a source",
          summary: "Choose from 3 clean entry paths based on your account.",
          detail: "Sign in natively with Google AI Ultra / OpenAI Codex / Claude / Copilot, connect Qoder directly via Magpie, or paste an API Key.",
          highlight: "Already have credentials on this machine? Skip straight ahead to picking models."
        },
        {
          step: 3,
          title: "Finish connecting in place",
          summary: "One focused action at a time — never leaves the main page.",
          detail: "Qoder direct downloads official Magpie with SHA-256 verification, starts it silently in the tray, pre-warms the Qoder plugin, and opens browser sign-in.",
          highlight: "Switching back from your browser tab refreshes status and models instantaneously."
        },
        {
          step: 4,
          title: "Pick favorite models",
          summary: "Check your go-to models so the bottom picker stays crisp.",
          detail: "Filter by name, ID, or provider, star any model as default, and enjoy conflict-safe instant auto-save.",
          highlight: "Leave unchecked to keep every available model visible."
        },
        {
          step: 5,
          title: "Set default preferences",
          summary: "Choose default thinking effort and global context window.",
          detail: "Once a default model is selected, setup and model settings show compatible thinking levels. GPT-6.3 Astra starts at Low. Global context presets range from 128K to 1M.",
          highlight: "Every click auto-saves cleanly — no Save button hunt."
        },
        {
          step: 6,
          title: "Browser & Desktop",
          summary: "Optionally enable signed-in browser automation and Computer Use.",
          detail: "Toggle either on to install extensions, test connectivity, or verify macOS permissions. In General → Permissions and execution, choose the default for new chats in all projects. Ask Sensitive is the initial setting. Full Access requires confirmation when set as the default. Use the composer to override it for one chat (remembered session grants persist by exact arguments or ordinary write directory and clear across branches via /permission clear-rules). ACP requires Full access for the session and follows its own approval policy; the chat guard is not an OS sandbox.",
          highlight: "Don't need it yet? One click skips straight to Finish."
        },
        {
          step: 7,
          title: "Send your first task",
          summary: "Click a starter prompt or peek at the right-hand Workbench. Click the padding or empty toolbar space in the composer to continue at the end of your draft.",
          detail: "Open the file tree, branch diff & visual Git log (with Fetch/Pull/Merge/Rebase and full-screen review), persistent Task DAG boards (.pi/tasks/ with 1-click clean-session relay), isolated Live Web Preview (with DOM Element Picker & zero-plugin source locator), hunk staging, and terminal top-right (right-click any tab to batch-close; each session remembers its own open workbench tabs and preview state independently); switch between 2 dual-mode standard palettes and 10 FX themes bottom-left, or press ⌘K / Ctrl+K for global search.",
          highlight: "Retry just the workspace if it fails after pairing. Returning to a session restores verifiable historical diffs. Line comments go into the draft without sending. Review-only changes cannot be reverted automatically; joint rewind requires preflight."
        }
      ]
    },
    connect: {
      title: "Four connection paths, built for every setup",
      subline: "Pick the cleanest route for your subscriptions or keys. Credentials stay strictly on your machine.",
      methods: [
        {
          id: "magpie",
          name: "Qoder Direct (Magpie)",
          badge: "Recommended",
          headline: "Direct API speed with real TPS & full context",
          summary: "One-click official Magpie install (SHA-256 verified), silent tray startup without blocking windows, background Qoder plugin pre-warming, selective model sync, and clean one-click uninstall.",
          points: [
            "Calls OpenAI / Responses APIs directly for accurate TPS and real context metering",
            "Pre-warms the Qoder plugin in the background to cut first-time sign-in wait",
            "Check Magpie quota at the top right. If Qoder International lacks enterprise credits, sign in to Qoder CLI with the same enterprise account under Connect account and refresh to see separately labeled organization credits."
          ],
          actionHint: "Where: Onboarding Step 2, or Settings → Connect account → Local Magpie Gateway"
        },
        {
          id: "acp",
          name: "Google AI Ultra (Native)",
          badge: "Official OAuth",
          headline: "Native Google AI Ultra sign-in via Pi 1.9.0",
          summary: "Uses Pi 1.9.0+'s official Google Desktop OAuth (PKCE + DPoP) to access Gemini Helium / Gemini 4 Hydrogen / Neon / Carbon and Gemini 3.5 Flash-Lite on Google's dedicated monthly third-party allowance (separate from Antigravity IDE limits).",
          points: [
            "One-click browser authorization with manual callback fallback (7-day renewal)",
            "Tracks local calendar-month tokens & turns in the Quota Popover and surfaces Google's reset countdown if a monthly 429 limit is hit",
            "Direct native API keeps Pi tool guards, real TPS, and context metrics intact; switch to a Gemini API key anytime"
          ],
          actionHint: "Where: Onboarding → Subscription Account Sign-In, or Settings → Connect account → Google AI Ultra"
        },
        {
          id: "oauth",
          name: "1-Click Account OAuth",
          badge: "No Keys",
          headline: "Browser sign-in for OpenAI Codex, Claude & Copilot",
          summary: "Authorize in your browser and return to Pi Studio for instant credential sync, refreshed models, and live quota tracking.",
          points: [
            "Supports automatic browser callbacks and 1-click device code copy",
            "Instantly detects completion the moment you return to the tab",
            "Saved locally in ~/.pi/agent/auth.json with 0600 permissions"
          ],
          actionHint: "Where: Onboarding Step 2, or Settings → Connect account"
        },
        {
          id: "apikey",
          name: "API Keys & Custom Endpoints",
          badge: "Universal",
          headline: "DeepSeek, OpenAI, Gemini, Kimi & local Ollama",
          summary: "Paste keys for major providers or register any OpenAI/Anthropic-compatible relay or local model server.",
          points: [
            "Secrets are stripped server-side and never sent back to the browser",
            "Configure custom model lists, reasoning flags, and context sizes",
            "Mix multiple providers freely and switch mid-conversation"
          ],
          actionHint: "Where: Settings → Connect account or Settings → Custom Endpoints"
        }
      ],
      flowLabels: {
        studio: "Pi Studio",
        gateway: "Local Magpie Gateway",
        vendor: "Qoder / Upstream API",
        gatewayMeta: "127.0.0.1:3425 · Silent tray mode",
        benefits: ["True TPS timing", "Accurate context meter", "Selective model sync", "Clean 1-click uninstall"]
      }
    },
    workflows: {
      title: "Type / to launch structured workflows",
      subline: "High-leverage engineering habits turned into crisp slash commands. Click any command to inspect and copy.",
      copyCmd: "Copy command",
      copiedCmd: "Copied",
      exampleLabel: "Example prompt",
      outcomeLabel: "What happens",
      commands: [
        {
          cmd: "/plan",
          title: "Read-only planning before edits",
          summary: "Switches tools to read-only so the AI maps files and trade-offs without touching disk until you approve.",
          example: "/plan Add rate limiting and audit logging to login; list touched files and risks first",
          outcome: "Compare the original request with the files and checks. Plans can link requirements to numbered checks. Approve directly (automatically seeding the live `update_steps` checklist bar above the composer), approve into /goal, or click Create Task Board & Run to materialize steps into .pi/tasks/<boardId>.json with /goal DAG gating. During regular multi-step tasks (3+ steps), agents can also call `update_steps` to display a collapsible real-time progress checklist above the composer without writing workspace files, auto-collapsing on completion with one-click dismiss. Approve into /goal validates command results, planned file metadata, and any bound task board's required nodes. Recheck after changes. Recorded edits are reviewed locally. Retries are limited and need fresh checks. Open the diff for recorded changes. Check external or untracked edits separately. Confirm one item directly, tick multiple items individually, or pause. Check uncovered edits when the review is partial. Select View checks for the historical record. Continue repair only adds a request to the draft. Listing or compiling tests alone requires manual review. Routing still checks spending permissions."
        },
        {
          cmd: "/grill-me",
          title: "Align requirements interactively",
          summary: "Turns vague ideas into a short multiple-choice interview so design decisions are settled before coding.",
          example: "/grill-me Help me redesign our RBAC permissions model before writing code",
          outcome: "Presents crisp decision cards and feeds your answers straight into implementation."
        },
        {
          cmd: "/review",
          title: "Read-only code review",
          summary: "Audits branch changes, commits, or working-tree diffs for bugs, races, and edge cases without mutating files.",
          example: "/review --base main --focus concurrency and auth boundaries",
          outcome: "Produces severity-ranked findings with clickable file and line jumps."
        },
        {
          cmd: "/team",
          title: "Parallel subagents with smart timeout guard",
          summary: "Independent tasks can run in parallel. Tasks with declared prerequisites wait for them all to finish successfully. When capacity is limited, longer chains get priority. A failed or cancelled prerequisite skips dependent work. The default limit is 25 minutes with a 5-minute inactivity timeout.",
          example: "/team Audit frontend, backend, and tests for the current branch in parallel",
          outcome: "Displays a collapsible, batch-grouped swarm panel with clear status counts, concluding summaries, and full live inspection in the Workbench."
        },
        {
          cmd: "/goal",
          title: "Autonomous multi-round delivery",
          summary: "Iterates through edit, build, and test cycles until acceptance criteria pass, bounded by max rounds, editable mid-run, and optionally gated by --board <boardId> (.pi/tasks/).",
          example: "/goal --board auth-v2 --max-rounds 8 Complete every DAG node and keep tests green",
          outcome: "Pi follows your retry settings. Expand the pause summary above the composer for the likely cause, saved progress and next step. Check uncertain actions before resuming to avoid duplicate work. Use Resume goal or /goal resume to continue with fresh checks. A successful exit does not count if the report indicates failure, no tests, or flagged truncation. At the limit, explicitly allow another bounded cycle. Dismiss or /goal dismiss keeps the history and closes the reminder."
        },
        {
          cmd: "/generate-image",
          title: "In-chat image generation",
          summary: "Creates illustrations, UI concepts, or assets directly into .pi-studio-images and renders clean inline gallery cards right inside the reply.",
          example: "/generate-image Minimalist jade glass desk lamp in crisp architectural daylight",
          outcome: "Inline cards with frosted hover actions (zoom, download, open in Workbench), a bottom created-image file strip, and automatic provider fallback; workspace image links also render inline. For temporary screenshots, select View and save and confirm the path to keep a local copy for this chat."
        },
        {
          cmd: "/handoff",
          title: "Distill context into a fresh session",
          summary: "When a long thread fills up, extract key decisions, touched files, and the next goal into a clean self-contained brief instead of lossy compaction.",
          example: "/handoff Finish the frontend interactions and add unit tests",
          outcome: "Opens an editable handoff brief that you can drop into a new draft or send right away."
        },
        {
          cmd: "/btw",
          title: "Zero-pollution side question",
          summary: "Ask a quick read-only question alongside an active session — even while the main turn is streaming — without touching chat history.",
          example: "/btw How long is the auth handoff token valid?",
          outcome: "Answers in a full-height right-side drawer with follow-ups and leaves your main context clean."
        },
        {
          cmd: "/recap",
          title: "Read-only progress recap",
          summary: "Catch up on a long thread in seconds with a structured card of goal, completed work, open items, and the next step.",
          example: "/recap",
          outcome: "Never compacts or alters the session; lets you drop the suggested next step straight into the composer."
        },
        {
          cmd: "/init",
          title: "Draft project AGENTS.md",
          summary: "Scans repository structure and build/test manifests to generate a tailored, high-signal AGENTS.md guide.",
          example: "/init Focus on test commands and formatting rules",
          outcome: "Preview, edit, and compare against any existing AGENTS.md before writing to disk."
        },
        {
          cmd: "/export",
          title: "Clean Markdown handover",
          summary: "Distills decisions, file changes, and next steps from the current thread into a shareable Markdown brief.",
          example: "/export --save docs/handover.md Focus on schema migration and rollback",
          outcome: "Saves a structured summary right in your repo without manual copy-paste."
        }
      ],
      galleryTitle: "Chat and code, unified in one workspace",
      galleryCaption: "Use the pencil to rewind a turn (including the first turn and its attached images) back to the main composer so you can edit text, switch models, or adjust attachments. Rewinding the latest turn with no file edits happens in one click; when files changed or later turns exist, preflight lets you choose conversation-only or joint file rollback, while keeping old replies in /tree. Error cards also offer quick links to Accounts & sign-in (for expired credentials) and one-click Rewind to composer. Use Fork to continue in a separate chat. Projects can share a default folder while keeping separate chats. Select Reconnect to restore folder access without changing the default. Add folders removed in older versions back under Manage project folders in the original project. Long chats open with the latest six turns while older history loads, even during streaming. Filter waiting chats, unread errors or unread completions. Open the project ⋯ menu for the chat count (or choose Batch manage sessions for inline multi-select with Shift+click range selection, pinned-safe Select All, and bulk archive/delete) or the chat ⋯ menu for the last update. Select an empty project to see its status. In Local service and notifications, enable optional five-minute reminders or check Pi, the model catalog, folder permissions and the optional plugin. Open Session summary to see recent checks, changes, outputs and subtasks. Long chats reuse verified history on reconnect. If only the tail changed, the browser can reload just the latest six turns. Choose ⋯ → Find in this conversation in the top right to search loaded prompts and replies. Results update when older messages finish loading. Enter and Shift+Enter move between matching turns. Esc closes search. Use ⌘F or Ctrl+F for browser find. Project lists common files and commands for the working directory and adds hints to a draft without running them. Usage compares historical tests, timing, cost estimates and cache hits after model changes. Open current files or use the turn number to return to their history. Specify a trusted local origin and widths to check light and dark viewports in an isolated browser. Inspect screenshots, overflow and possible obstructions. Blocked resources can affect rendering. Feedback and checklists go at the end of your draft. You can edit them before sending. Within a turn, repeated write attempts across batches share a warning. Review the turn diff when available. Check conflicts and uncommitted files before delivery. In Timeline, search for a prompt, filename or #3 to jump to a turn. Resizing the window keeps the active conversation. Resize the sidebar and workbench with their dividers. Double-click to reset. When reading earlier messages, select Back to latest to see the last reply in full. Use Up, Down, Home or End to navigate a conversation, then Enter to jump. Enjoy automatic first-turn titles and the bottom-left Theme Switcher (2 standard palettes + 10 FX themes: Obsidian Prism, Solar Forge, Aurora Frost, Starlit Vault, Crimson Eclipse, Abyssal Glow, light-mode Sakura Glass, Sumi Paper, Citrus Fizz and Honey Morning, filterable by Light / Dark, with smart light/dark pairing & reactive Favicon); streaming chat in the center with `/` commands, `@` files, multi-select `$` skills, kinetic reasoning slider, and direct browser links with an optional Workbench Reader trigger; unified workbench on the right with split preview, IDEA-grade Branch Diff & Git Log, and terminal. Click any theme pill below to preview live.",
      zoomHint: "Click to zoom"
    },
    controls: {
      title: "Beyond chat: browser, desktop & image studio",
      subline: "Let your agent verify live pages, drive desktop apps safely, and generate visual assets.",
      browser: {
        title: "Web Search & Browser Control",
        summary: "Built-in public Web Search auto-enables on startup; when you need access to signed-in sites, enable browser control to reuse your local Chrome or Edge tabs.",
        channels: ["Built-in Web Search (default on)", "OpenCLI · Browser Bridge", "Playwright · Chrome / Edge"],
        steps: [
          "Public web search and page fetching work out of the box (toggleable anytime under Settings → MCP tools)",
          "For signed-in tabs, enable Browser Control in Onboarding Step 5 or Settings → Browser & desktop",
          "Click Test Connection once to verify live tab access"
        ]
      },
      desktop: {
        title: "Computer Use",
        summary: "See application windows and drive mouse & keyboard — unified under the bottom-bar 4-tier permission guard while OS privacy permissions always remain yours.",
        approvalNote: "Full Access runs automatically with no prompts; Auto Mode approves routine actions via local AST (<1ms), checks grey-zone actions with a classifier, and falls back to confirmation for hard redlines or offline mode; Ask Sensitive confirms per window/screen; Read-only blocks desktop actions.",
        platforms: [
          { name: "macOS", note: "Grant Accessibility & Screen Recording to CuaDriver.app with built-in permission check and Finder reveal." },
          { name: "Windows", note: "Operates inside your signed-in desktop session; elevated admin windows stay under your control." }
        ]
      },
      images: {
        title: "Multi-Source Image Generation",
        summary: "Combines Pi native image models, local Codex CLI, local Magpie gateway drawers, and Qoder CLI automatically.",
        pipelineLabel: "Automatic fallback order",
        pipeline: [
          { label: "1. Pi Native", detail: "OpenRouter, Gemini, OpenAI, and other direct Pi image models" },
          { label: "2. Codex CLI", detail: "Draws directly through your signed-in local Codex CLI" },
          { label: "3. Magpie Gateway", detail: "Auto-discovers GPT Image, Grok Imagine, Qwen Image, etc. from local Magpie" },
          { label: "4. Qoder ImageGen", detail: "Available for manual selection when Qoder CLI is installed and signed in" }
        ],
        qoderNote: "Note: Qoder via Magpie exposes chat models only. Connect Qoder CLI under Connect account to use Qoder ImageGen."
      }
    },
    insights: {
      title: "Precision context, local analytics & clean storage",
      subline: "Open Execution strategy in the model picker to manage approved models, routing and budgets on this device. Search for Fast, select a Codex subscription model marked with a bolt and turn on Codex Fast above reasoning effort. It uses more subscription allowance and turns off when you switch models.",
      contextCard: {
        title: "Context Window & Live Breakdown",
        summary: "Set a global or per-model limit. Hover over the context ring to inspect token use by system prompts, MCP tools, chat and tool outputs, compact manually or use /handoff. After a switch to a smaller window, Pi may compact history before starting your request. During manual or automatic compaction you can keep editing your draft without resending, or click Stop in the composer to cancel.",
        interactiveLabel: "Click a preset to preview context behavior",
        modelDefaultLabel: "Model default",
        compactionLabel: "Auto-compaction zone",
        overrideNote: "Per-model overrides always take priority over the global default and are stored non-destructively in models.json."
      },
      usageCard: {
        title: "Private Local Usage & Quota Burn Analytics",
        summary: "Open Quota for model usage and subscription trends. If a refresh fails, the last result stays visible. Open Quota in the top right to retry. Changing the date range cancels the previous query. Tap the chart or use arrow keys to inspect samples. Home and End go to the first and last samples. Cache comparisons with fewer than five calls show a small-sample notice. Daily estimates sum observed drops within each cycle in percentage points. Expired readings and ambiguous overnight changes are excluded. Recoveries do not offset usage, so brief fluctuations can affect estimates. Titles use the first message locally by default. An empty pool keeps manual selection. Approve models for Balanced, Economy or Speed. Picking a model manually locks it for this chat. No price entry is required. Unknown costs need one confirmation per task. Budgets use estimates and cannot guarantee a hard cap. Routing considers recent cache reads and cache write prices and assumes a cold cache after a switch. Budget reservations exclude discounts. Cache hits are weighted by input tokens. Savings estimates include cache writes. Execution strategy enables Codemode script orchestration by default on Pi 1.10+ (outside read-only mode), letting the agent batch reads, filter noisy logs, and chain tools in one script while surfacing collapsible nested tool trees, full permission guards, file diffs, and one-click revert; explicit defaultTools exclusions in settings.json are respected, and Settings → Core lets you tune `codemode.mode` (`on` / `only`) and `codemode.inlineBudget`. Execution strategy folds long runs of repeated log lines by default. Original tool records remain available. Turn this off for exact line references. By default, long reads spanning multiple earlier ranges can reference matching lines only if the entire overlap matches. New text and continuation offsets remain visible. Every read still runs. Up to four disjoint complete ranges per file can be referenced within the current request. Turn details → Tokens & cost shows reference counts and text bytes removed across requests and changes to instructions, tools or models. Expand consecutive cache hits in Usage to compare calls within five minutes with and without switching models. Batches in a chat share four slots, or two under Economy routing. Goal mode pauses after three cycles of alternating identical tool failures. Speed uses recent model response times. Select speed to see latency, generation, tools and waits. Select cache to see usage, or ⓘ to view model settings. Use arrow keys to change tabs and Esc to close. Timings can overlap. View reported exit codes and compare recorded Git revisions with the current workspace when available. Retest and repair requests append to the draft.",
        previewBadge: "Visual preview",
        metrics: [
          { label: "Token breakdown", desc: "Output, new input, cache reads, and cache writes separated cleanly" },
          { label: "Measured TPS", desc: "Derived from native Pi session timing; hover or click the info button for details and press Esc to close" },
          { label: "24h rhythm & top models", desc: "Sort models by tokens, calls, or generation speed" }
        ],
        privacyNote: "Find it in Settings → Usage & limits. Computed strictly locally with zero cloud reporting."
      },
      storageCard: {
        title: "Consolidated local layout",
        summary: "All Pi Studio daemon and workbench files now live together under ~/.pi/studio, cleanly separated from Pi's native ~/.pi/agent. Configure deterministic lifecycle hooks (auto-format, secret/debugger guards, /goal acceptance gates, and Worktree setup) under Settings → Advanced → Hooks & Gates, including trust-gated read-only discovery of project Claude Code hooks. Settings → Local Service & Notifications also manages built-in LSP Code Intelligence: zero-install TypeScript/JavaScript plus auto-detected Python/Go/Rust/C++/Java language servers give the agent and read-only /plan semantic definition/reference/hover tools and automatically feed back only newly introduced errors after edit/write. Agents can also manage local dev servers via `bg_process` (ring-buffered logs, automatic process-tree cleanup) and verify loopback UI routes, interactions, console/page errors, and layout overflow via isolated Playwright `browser_verify`, gating `/goal` completion and publishing a Delivery Artifact card in Session Overview; active or paused `/goal` objectives and round limits can be edited mid-flight via Edit Goal or `/goal edit` without losing progress. Under Settings → Memory → Rule Drafts, recurring lessons can be distilled into reviewable diffs for `AGENTS.md` or project skills (explicit one-click adoption, never silent edits); subagents support `workspace: \"worktree\"` isolation and `message_subagent` follow-ups; and the sidebar Mission Control hub aggregates approvals, sessions, subagents, worktrees, and background processes in one view; and the bottom-left version control displays a live progress bar, percentage, and phase indicator while updating Pi Studio in the browser. Under Settings → Advanced → Sandbox & Isolation, zero-container OS-level sandboxing (macOS Seatbelt) and a loopback-only domain-allowlist egress proxy protect bash and managed background processes by default in Confirm Risky and Auto modes—blocking out-of-workspace writes, credential reads, and non-allowlisted domains with one-click per-session allowlisting or single-run bypass recovery. Settings → Local Service & Notifications and the Session Overview Project tab also expose a zero-external-dep incremental Repo Map index with live skeleton preview, giving agents and read-only /plan three read-only tools (`repo_map`, `codebase_search`, and `discover_tools`) to locate symbols, MCP servers, and skills in milliseconds without disrupting Prompt Cache. In the Workbench Changes tab, single-pass and multi-lens parallel AI Pre-Review anchor structured `P0/P1/P2` findings inline inside both unified and split diffs with one-click Agent fix and batch `/goal` repair; paired with local `gh` CLI GitHub Actions CI failure log inspection (redacted, 24 KiB cap) and a PR review comments inbox, agents diagnose, fix, test, and draft replies locally while leaving `git push` and PR replies strictly behind explicit human confirmation.",
        paths: [
          { path: "~/.pi/studio/", desc: "Pi Studio daemon state, managed Pi CLI binary, daily subscription burn snapshots (quota-history.jsonl), and cross-session memories (memories/)" },
          { path: "~/.pi/agent/", desc: "Native Pi sessions, auth credentials, models.json, default permission tier (pi-studio/permissions.json), and AGENTS.md" },
          { path: "127.0.0.1:4721", desc: "Strictly loopback-bound with CSRF protection and 60s single-use auth links" }
        ]
      }
    },
    shortcuts: {
      title: "Keyboard shortcuts",
      subline: "Navigate without lifting your hands. Start with ⌘K / Ctrl+K to reach almost everything.",
      searchPlaceholder: "Filter shortcuts by action or key…",
      allGroups: "All",
      emptyResult: "No matching shortcuts found.",
      macLabel: "macOS",
      otherLabel: "Windows",
      groupLabels: {
        "布局导航": "Navigation",
        "会话与编辑": "Sessions & Editing",
        "终端与界面": "Terminal & Interface"
      }
    },
    spotlight: {
      placeholder: "Search guide: features, /commands, shortcuts…",
      empty: "No matching entries",
      escHint: "ESC close",
      enterHint: "↵ jump",
      sectionBadge: "Section",
      commandBadge: "Command",
      shortcutBadge: "Shortcut"
    },
    footer: {
      tagline: "Pi Studio · Local-first Desktop & browser workbench for Pi CLI",
      openStudio: "Back to Workbench",
      openSettings: "Open Settings",
      backToTop: "Back to top"
    }
  }
};
