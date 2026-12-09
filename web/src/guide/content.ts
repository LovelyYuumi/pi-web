import type { Language } from "../lib/i18n";
import type { GuideScreenshot } from "./screenshots";

export const GUIDE_TOPICS = ["quick-start", "accounts", "browser", "chats", "workbench", "images", "settings"] as const;

interface GuideEntry {
  id: string;
  title: string;
  text: string;
  example?: string;
  screenshot?: GuideScreenshot;
  path?: string[];
  steps?: string[];
  note?: string;
  action?: { label: string; href: string };
  exampleKind?: "prompt";
}

interface GuideTopic {
  intro: string;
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
  home: {
    title: [string, string];
    intro: string;
    start: string;
    browse: string;
    stepsLabel: string;
    steps: [string, string, string];
    review: string;
    lookUp: string;
  };
  shortcuts: { platform: string; filter: string; common: string; empty: string };
  searchEmpty: string;
  searchClear: string;
  previous: string;
  onThisPage: string;
  appearance: string;
  palette: string;
  scheme: string;
  schemes: { system: string; macos: string; light: string; dark: string };
  copyExample: string;
  copyPrompt: string;
  index: string;
  shortcutsHint: string;
  gallery: GuideGalleryCopy;
  topics: Record<(typeof GUIDE_TOPICS)[number], GuideTopic>;
}

export const GUIDE_COPY: Record<Language, GuideCopy> = {
  "zh-CN": {
    home: {
      title: ["从终端", "到工作台"],
      intro: "从项目目录启动 Pi Studio。连接模型，交代第一个任务，再逐项审查改动。",
      start: "开始上手",
      browse: "按任务查阅",
      stepsLabel: "第一次使用",
      steps: ["在项目目录启动", "连接第一个模型", "发送第一个任务"],
      review: "审查文件差异",
      lookUp: "查看快捷键"
    },
    shortcuts: { platform: "键盘平台", filter: "查找命令或按键", common: "常用快捷键", empty: "没有匹配的快捷键。试试「终端」或「Ctrl」。" },
    searchEmpty: "没有找到匹配的内容。试试「模型」「浏览器」或「快捷键」。",
    searchClear: "清空搜索",
    previous: "上一章",
    onThisPage: "本章内容",
    appearance: "外观",
    palette: "配色",
    scheme: "显示模式",
    schemes: { system: "跟随浏览器", macos: "跟随本机 macOS", light: "浅色", dark: "深色" },
    copyExample: "复制示例命令",
    copyPrompt: "复制示例消息",
    index: "查阅目录",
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
        "title": "快速开始",
        "intro": "从现有项目目录打开工作台，跑通第一轮对话并看到结果。",
        "entries": [
          {
            "id": "open",
            "title": "在项目目录启动",
            "text": "从项目目录打开工作台。",
            "example": "piw",
            "steps": [
              "在终端进入你要操作的项目目录。",
              "运行 piw，默认浏览器会打开工作台并自动连接。"
            ],
            "note": "想用另一个浏览器时，运行 piw --no-open，再打开终端中 60 秒有效的一次性连接链接。"
          },
          {
            "id": "model",
            "title": "连接第一个模型",
            "text": "连接一个可用模型后就能发送任务。",
            "steps": [
              "若首屏出现「连接模型」，选已有账号、API Key 或自定义端点。",
              "完成授权或保存配置，回到输入框确认已选中模型。已有可用模型时直接继续。"
            ],
            "action": {
              "label": "查看模型与账号",
              "href": "#accounts"
            }
          },
          {
            "id": "ask",
            "title": "发送第一个任务",
            "text": "先发一个能从现有文件得到答案的小任务。",
            "steps": [
              "在输入框描述要查看的文件和希望得到的结果。",
              "发送后可以在同一会话追问，或从左侧栏新建会话。"
            ],
            "example": "读一下 README，告诉我怎样启动项目、怎样运行测试。",
            "exampleKind": "prompt"
          },
          {
            "id": "inspect",
            "title": "打开回答里提到的文件",
            "text": "打开模型引用的文件，核对回答与项目内容。",
            "screenshot": "overview",
            "steps": [
              "点击回复里的 README.md，文件会在右侧工作台打开。",
              "展开本轮「工作轨迹」可核对执行过程。有文件改动时，点回复下方卡片里的「审查」查看差异。"
            ],
            "action": {
              "label": "查看文件与变更操作",
              "href": "#workbench/git"
            }
          }
        ]
      },
      "accounts": {
        "title": "模型与账号",
        "intro": "连接已有账号、填写密钥，或设置会话默认使用的模型。",
        "entries": [
          {
            "id": "chatgpt",
            "title": "用 ChatGPT 账号登录",
            "path": [
              "设置",
              "Provider 认证",
              "OpenAI Codex",
              "账号登录"
            ],
            "text": "使用 ChatGPT 账号接入 Codex 时，点 OpenAI Codex 的「账号登录」。在打开的浏览器授权页完成登录，再回到工作台选择模型。"
          },
          {
            "id": "provider-sign-in",
            "title": "用 Claude、Radius 或 Copilot 账号登录",
            "path": [
              "设置",
              "Provider 认证",
              "账号登录"
            ],
            "text": "Claude 和 Radius 在浏览器完成授权。GitHub Copilot 需要设备代码，按工作台提示复制代码并在 GitHub 的授权页输入。"
          },
          {
            "id": "acp",
            "title": "用 Antigravity 或 Qoder 账号登录",
            "path": [
              "设置",
              "Provider 认证",
              "ACP 账号登录"
            ],
            "text": "首次点「安装并连接」，已有组件时点「连接账号」。Qoder 可复用已登录的官方 CLI。遇到 Qoder 会话拦截（406）时，请新建会话后继续。"
          },
          {
            "id": "gemini",
            "title": "使用 Gemini API Key",
            "path": [
              "设置",
              "Provider 认证",
              "Google Gemini",
              "API Key"
            ],
            "text": "将 Gemini API Key 保存在 Google Gemini 行。使用 Google 账号授权 Gemini 模型时，选择同页的 Google Antigravity。"
          },
          {
            "id": "model-list",
            "title": "选择模型与思考强度",
            "path": [
              "设置",
              "模型目录"
            ],
            "text": "点输入框底部的模型名称，可为当前会话切换模型、选择思考强度或调整上下文窗口。切入或切出 ACP Provider 时，请等待当前回合结束。在模型目录设置新会话默认模型和常用清单。回答详情会随新回答保存生成速度（TPS）和当时的模型参数。重开会话后仍可按当时的模型配置比较速度；没有记录的历史数据不补算。"
          },
          {
            "id": "endpoints",
            "title": "添加自定义端点或检查额度",
            "path": [
              "设置",
              "自定义端点"
            ],
            "text": "填写服务地址、模型 ID 和相应凭据。顶栏的额度入口可查看当前提供方报告的余额、重置时间或本机用量。"
          }
        ]
      },
      "browser": {
        "title": "浏览器与桌面",
        "intro": "先选浏览器标签页或桌面窗口，再授权需要操作的目标。",
        "entries": [
          {
            "id": "opencli",
            "title": "用 OpenCLI 打开已登录的网站",
            "text": "复用常用 Chrome 资料中的网站登录态。OpenCLI 随 Pi Studio 标准安装提供。",
            "path": [
              "设置",
              "浏览器与 Computer Use",
              "浏览器操控"
            ],
            "steps": [
              "在设置中启用「浏览器操控」，选择「OpenCLI · Browser Bridge」。",
              "在常用 Chrome 资料中启用 Browser Bridge 扩展，再点「测试浏览器连接」。",
              "通过后返回会话，描述要访问的网站和任务。Pi Studio 会为任务打开独立标签页。"
            ],
            "action": {
              "label": "打开浏览器设置",
              "href": "/settings/computer-use"
            }
          },
          {
            "id": "playwright",
            "title": "用 Playwright 操作已打开的标签页",
            "text": "选中正在使用的标签页，或让任务打开一个新标签页。",
            "path": [
              "浏览器操控",
              "Playwright · Chrome / Edge"
            ],
            "steps": [
              "选择「Playwright · Chrome」或「Playwright · Edge」，在对应浏览器资料里安装官方扩展。",
              "发起连接后，先勾选已有页面，再点「允许」。直接点「允许」会新开任务标签页。"
            ],
            "action": {
              "label": "打开浏览器设置",
              "href": "/settings/computer-use"
            }
          },
          {
            "id": "permissions",
            "title": "设置桌面与 Agent 审批",
            "text": "选择 Computer Use 如何确认桌面操作，并单独管理 ACP 工具审批。",
            "path": [
              "设置",
              "浏览器与 Computer Use",
              "桌面操作审批"
            ],
            "steps": [
              "开启 Computer Use，点「检查系统权限」。macOS 检查辅助功能和屏幕录制，Windows 保持图形桌面已解锁，Linux 使用图形会话。",
              "默认按范围确认，同一桌面连接会记住获准的窗口、整屏截图和前台键鼠操作。选「标准模式自动允许」可跳过 Pi Studio 的桌面确认。",
              "使用 Qoder 或 Antigravity 时，点输入框旁的盾牌可为本会话自动确认 Pi Studio 能识别的 ACP 工具审批。选「跟随 ACP 设置」可撤销本会话的自动确认。要修改长期策略，点设置页的「打开 ACP 权限设置」。"
            ],
            "note": "Linux 上的 Wayland 支持随桌面环境而异。"
          },
          {
            "id": "sharing",
            "title": "管理截图与开关",
            "text": "在发送截图前确认内容和接收对象。",
            "steps": [
              "授权时核对截图范围。窗口截图可能送给当前模型并保存在会话记录中。",
              "结束后可到设置分别关闭「浏览器操控」或 Computer Use。"
            ]
          }
        ]
      },
      "chats": {
        "title": "项目与对话",
        "intro": "从项目找到会话，在同一对话追问，或把新任务放进独立工作目录。",
        "entries": [
          {
            "id": "history",
            "title": "查找、置顶或归档会话",
            "text": "按项目查看缩进排列的会话，包括 Pi CLI 的历史。当前会话带有强调色标记。",
            "path": [
              "项目侧栏",
              "搜索 / 筛选"
            ],
            "steps": [
              "用侧栏放大镜搜索项目与会话，或用筛选菜单查看进行中、未读和置顶。",
              "用「项目」标题右侧的两个按钮展开或收起全部项目。退出搜索后会恢复之前的展开状态。",
              "从会话菜单置顶或归档。从项目行「⋯」查看并恢复归档会话。"
            ]
          },
          {
            "id": "fullscreen",
            "title": "隐藏浏览器工具栏",
            "text": "全屏查看 Pi Studio，可以隐藏浏览器的标签栏和地址栏。",
            "path": ["侧栏底部", "版本号右侧的全屏按钮"],
            "steps": [
              "点击全屏按钮切换，也可按 macOS 的 ⌥⌘↵ 或 Windows／Linux 的 Ctrl+Alt+Enter。按 Esc 可退出全屏。",
              "如果浏览器限制网页全屏，可使用浏览器菜单中的全屏功能。"
            ]
          },
          {
            "id": "no-project",
            "title": "开始无项目会话",
            "text": "提问或起草内容时可以直接对话，无需先添加项目。",
            "path": ["新建会话", "选择项目", "不绑定项目"],
            "steps": [
              "点「新建会话」，在输入框上方选「不绑定项目」。发送第一条消息前可切换项目，草稿和已确认的附件会一起迁移。目标已有草稿时，请先打开目标处理。",
              "已发送的会话可在侧栏「无项目会话」中打开、搜索、置顶或归档。终端和文件预览使用 Pi Studio 管理的会话工作目录。"
            ]
          },
          {
            "id": "worktree",
            "title": "在独立工作目录开始",
            "text": "把 Git 任务放进隔离目录，方便并行处理。",
            "path": [
              "项目菜单",
              "新建隔离 Worktree 会话"
            ],
            "steps": [
              "打开 Git 项目行「⋯」，选择「新建隔离 Worktree 会话」。",
              "在新会话确认工作目录后发送任务。普通会话可直接点项目行的「＋」。"
            ]
          },
          {
            "id": "follow-ups",
            "title": "排队、编辑与分叉",
            "text": "在一轮执行期间补充信息，或从较早的消息另开分支。",
            "path": [
              "输入框",
              "运行中的追问"
            ],
            "steps": [
              "按 Enter 或点发送箭头，将追问插入当前任务。Pi 会在当前工具调用结束后接收。",
              "按 ⌘+Enter（Windows/Linux 为 Ctrl+Enter）或点「排队」，等本轮结束后发送。点「插入」可把排队消息加入当前任务。",
              "在排队消息的更多菜单点「编辑排队消息」，文字和图片会撤回到下方输入框，并追加到已有草稿。修改完可重新发送或排队。也可用更多菜单调整顺序。",
              "「思考摘要」和「工作轨迹」以简洁的文字行穿插在回复中。工作轨迹的彩色短条概览工具调用；点标题或箭头可展开时间线。滚动长轨迹时，可点固定在上方的标题或步骤收起详情。",
              "把鼠标移到对话左侧刻度查看轮次摘要，点刻度即可跳转。窄屏可以点「对话快速导航」打开轮次列表。",
              "点回答下方的信息图标查看发送和完成时间。刷新后用时从会话记录恢复，缺少完成时间的历史记录会省略该字段。",
              "在「设置 → 外观与排版」中可以单独调整对话行宽、内容字号和行高，也可在不改变正文大小的情况下调整侧栏和控件密度。",
              "对话正文默认使用 15px 字号和 1.8 倍行高。设置页顶部可预览段落、列表和引用随外观变化的效果。",
              "回答还在生成时，未写完的行内链接先显示为文字，完整后即可打开。",
              "回答中的链接用主题强调色和略粗的字重标识。悬浮或键盘聚焦时显示同色下划线。",
              "表格或代码的边缘有阴影时，可以在块内横向滑动，也可聚焦后用左右方向键查看。代码块顶部可以切换自动换行。",
              "把鼠标移到输入框旁的上下文用量环，可查看 Token 用量。点击可固定详情，在触屏上点击即可打开。",
              "用输入框的方向键翻阅历史输入。用 /fork 创建会话分支，或用 /tree 切回已有分支。"
            ]
          },
          {
            "id": "skills",
            "title": "在消息里使用 Skill",
            "text": "把一个 Skill 应用到当前消息。",
            "screenshot": "skill",
            "steps": [
              "在输入框输入 /skill，选择需要的 Skill。",
              "确认输入框出现可移除的标签，再发送任务。"
            ]
          },
          {
            "id": "review",
            "title": "规划、审查与权限",
            "text": "先核对计划，再按需要执行和审查改动。",
            "example": "/review",
            "steps": [
              "用 /plan 生成只读方案，确认后再执行。",
              "用 /review 查看代码差异。需要调整本轮权限时用 /permission 并核对授权对象。"
            ]
          },
          {
            "id": "delegate",
            "title": "目标、访谈与多 Agent",
            "text": "为长任务明确目标，并保留可交接的上下文。",
            "example": "/export --raw",
            "steps": [
              "用 /goal 设定验收目标，或用 /grill-me 梳理未定需求。",
              "Agent 发出多个问题时，可在输入框上方切换题目。选项较多时可滚动查看，再点「提交选择」。",
              "用 /agent 选择角色，或用 /team 分派可独立处理的任务。",
              "用 /export 汇总交接说明，或用 /export --raw 导出原始会话。"
            ]
          }
        ]
      },
      "workbench": {
        "title": "文件、Git 与终端",
        "intro": "核对源码、变更和终端输出，确认改动后再暂存或提交。",
        "entries": [
          {
            "id": "files",
            "title": "查找并预览文件",
            "text": "从回答或文件树打开同一个项目文件。",
            "path": [
              "工作台",
              "文件"
            ],
            "steps": [
              "点击回答中的文件名。也可从右侧「文件」页签浏览目录，或用输入框的 @ 文件选择器查找。",
              "在项目文件菜单中按需复制路径、添加到对话或在系统文件管理器中显示。",
              "点击回复里的完整本机文件路径可打开预览。项目外的文件可从预览右上角「文件操作」复制完整路径，或在访达等系统文件管理器中显示。"
            ]
          },
          {
            "id": "edit",
            "title": "编辑源码与预览",
            "text": "在工作台修改并保存源码。",
            "path": [
              "文件预览",
              "编辑"
            ],
            "steps": [
              "在文件预览中切换到「编辑」。Markdown 和 HTML 可以在源码与预览之间切换。最大化工作台可拓宽 Markdown 预览。",
              "在外观设置中可为 Markdown 预览选择「随工作台」或「舒适行宽」，并独立设置代码和终端字号。",
              "保存时若提示磁盘内容已变化，先核对差异再重试。公开网页链接也可在工作台阅读。"
            ]
          },
          {
            "id": "git",
            "title": "审阅、暂存与提交",
            "text": "按审查范围选择本轮改动或整个仓库。",
            "path": [
              "工作台",
              "变更"
            ],
            "steps": [
              "从回复下方的文件变更卡片点「审查」，查看本轮文件和增删。只有一个文件时，点文件名可直接打开源码。",
              "点击顶栏的「会话摘要」图标查看轮数和文件变更。工作台关闭时，摘要固定在正文右侧或窄窗口的正文上方，再点图标即可收起。打开工作台会暂时隐藏固定摘要。分栏时可以点图标临时查看，点击外部或移出焦点就会收起。关闭工作台后，摘要恢复打开前的固定状态。",
              "点击工作台右上角的「最大化工作台」展开审查区。桌面上的项目侧栏仍可使用，再次点击可还原分栏。",
              "在工作台「变更」选择「本会话」查看会话累计改动，或选择「Git 工作区」查看当前仓库的改动。",
              "会话和本轮审查默认把空间留给差异。点文件名或文件列表图标来筛选和切换，宽工作台的列表停靠在右侧，窄栏选中文件后会收起。「⋯」可查看全会话、打开 Git 差异或撤销（取决于当前文件）。差异可按块跳转、批注或暂存（Git 工作区）。如需核对补丁文本，打开差异摘要右侧的「⋯ → 查看原始补丁」；仅有补丁元数据时，入口会直接显示在正文。"
            ],
            "note": "服务重启后，Pi Studio 会从原生会话记录恢复路径仍可核实的写入和编辑差异。路径无法核实或记录里只有摘要时，变更面板会说明原因。Qoder 已核实的文件重启后仍可查看摘要。完整差异和撤销依赖当轮快照。"
          },
          {
            "id": "terminal",
            "title": "打开终端与 Pi TUI",
            "text": "在当前项目里打开 Shell，或临时转到 Pi TUI。",
            "path": [
              "工作台",
              "终端"
            ],
            "steps": [
              "打开工作台「终端」页签运行项目命令。",
              "会话空闲时可转到 Pi TUI，操作完回到网页继续同一会话。"
            ]
          },
          {
            "id": "checkpoint",
            "title": "恢复检查点",
            "text": "回退前先确认受影响的文件。",
            "steps": [
              "打开会话中的检查点操作，选择目标轮次。",
              "核对预览里的文件和差异，确认后再恢复。"
            ]
          },
          {
            "id": "scheduled-tasks",
            "title": "安排定时任务",
            "text": "用提示词安排一次性提醒、日报、每周计划或项目例行工作。",
            "path": ["侧栏", "定时任务"],
            "steps": [
              "点击「新建任务」或选择模板，写清任务内容，再设定执行时间和频率。「每小时整点」会在所选时区的每个整点执行。",
              "选择执行模型和思考强度，再选择关联项目或独立运行。需要修改项目文件时，在执行环境中选择隔离工作树。",
              "保存后可以编辑、暂停或立即运行，并在「运行记录」查看结果。"
            ],
            "note": "关闭浏览器后，本机 Pi Studio 服务仍须运行。定时任务页和运行记录有独立地址。点击「执行模型」旁的说明图标，可查看 Qoder ACP 暂不支持定时任务的原因。"
          }
        ]
      },
      "images": {
        "title": "图片生成",
        "intro": "选定生图模型，给出画面要求，再把原文件带回项目。",
        "entries": [
          {
            "id": "model",
            "title": "配置生图模型",
            "text": "从设置确认当前可用的生图模型。",
            "path": [
              "设置",
              "图片生成"
            ],
            "steps": [
              "在「图片生成」里选择自动或指定模型。",
              "使用 Qoder ImageGen 时，先登录 Qoder CLI，再手动选中它。"
            ],
            "action": {
              "label": "打开图片生成设置",
              "href": "/settings/images"
            }
          },
          {
            "id": "generate",
            "title": "描述画面",
            "text": "把主体、画幅和风格写进同一条请求。",
            "example": "/generate-image A small cabin beside a lake",
            "steps": [
              "在对话中描述要画什么、画幅和风格。",
              "也可以用 /generate-image 开头，后面接描述，发送后在会话里看结果。"
            ]
          },
          {
            "id": "file",
            "title": "找到图片原件",
            "text": "预览结果，再下载或定位项目中的原件。",
            "screenshot": "image",
            "path": [
              "工作台",
              "复制完整路径"
            ],
            "steps": [
              "点回复里的图片可放大预览或下载。",
              "在右侧工作台打开图片，点「复制完整路径」。生成文件保存在会话工作目录的 .pi-studio-images 下。"
            ]
          }
        ]
      },
      "settings": {
        "title": "设置与诊断",
        "intro": "先确认配置影响范围，再保存修改或检查本机服务。",
        "entries": [
          {
            "id": "appearance",
            "title": "配置外观方案",
            "text": "按阅读、审查代码和终端使用场景调整当前浏览器的外观。",
            "path": ["设置", "外观与排版"],
            "steps": [
              "在实时预览下方的「语言与区域」切换界面语言。",
              "「跟随浏览器」会显示浏览器当前报告的模式。Pi Studio 在 Mac 上运行时，选择「跟随本机 macOS」可直接使用这台 Mac 的系统外观。也可以固定使用浅色或深色。",
              "打开分别设置后，可单独编辑两种模式的主题、颜色与字体。",
              "默认英文字体是本地打包的 Sora，中文使用系统字体。可在字体与排版中切换回 Inter，也可单独设置内容字体。",
              "从长文阅读、代码审查或高对比开始，展开「精调字号与行高」继续调整。页面顶部可以预览对话、文档、代码审查和终端的外观，也可模拟窄屏。",
              "带勾的方案与当前设置一致。可以连续应用多个方案，共同调整的设置以后一次应用为准。手动调整后，勾选状态会随当前设置更新。",
              "悬停、按 Tab 聚焦或点按设置旁的问号，可以查看用途、作用范围和生效条件。按 Esc 或点按提示外部关闭说明。",
              "修改即时生效。在「我的方案与导入导出」保存、复制或导出配置，带到另一浏览器时导入 JSON。也可在全局搜索中按名字应用方案，再回到外观页面撤销。",
              "减少动态效果之后，处理状态和交互提示仍会显示。拼写检查和中文智能标点仅作用于消息输入框。拼写检查设为「浏览器默认」时，由浏览器决定是否检查。"
            ],
            "action": { "label": "打开外观与排版", "href": "/settings/appearance" }
          },
          {
            "id": "scope",
            "title": "选择配置作用域并保存",
            "text": "让修改只作用于你选中的配置范围。",
            "path": [
              "设置",
              "全局 / 项目"
            ],
            "steps": [
              "从侧栏打开设置。支持项目配置的页面可切换「全局」或当前项目。",
              "在页头或编辑器标题栏保存。如果提示磁盘文件已变，先核对差异。"
            ],
            "action": {
              "label": "打开核心参数",
              "href": "/settings/core"
            }
          },
          {
            "id": "trust",
            "title": "检查项目指令与信任",
            "text": "核对项目会加载哪些规则和资源。",
            "path": [
              "设置",
              "项目信任"
            ],
            "steps": [
              "打开「上下文与提示词」，查看 AGENTS.md、SYSTEM.md 和加载顺序。",
              "打开「项目信任」，核对项目级 .pi 配置后再决定是否授权。"
            ],
            "action": {
              "label": "打开项目信任",
              "href": "/settings/trust"
            }
          },
          {
            "id": "extensions",
            "title": "配置 MCP、包与权限",
            "text": "先验证工具服务连通，再在项目中使用。",
            "path": [
              "设置",
              "MCP 服务"
            ],
            "steps": [
              "在「MCP 服务」选择全局或项目配置，填写服务后点「测试连接」。",
              "在「包与扩展」管理 Pi 包、内置开关与 ACP 工具权限。Skill 和提示词模板也可在各自的设置页管理。"
            ],
            "action": {
              "label": "打开 MCP 服务",
              "href": "/settings/mcp"
            }
          },
          {
            "id": "service",
            "title": "检查本地服务或重新配对",
            "text": "从服务状态和诊断结果定位连接问题。",
            "example": "piw doctor",
            "steps": [
              "运行 piw status 查看服务状态。脚本中可以用 piw status --json。",
              "运行 piw doctor 检查环境与配置，用 piw help doctor 查看可用选项。需要换浏览器时，重新运行 piw --no-open 并打开新链接。"
            ],
            "action": {
              "label": "打开本地服务",
              "href": "/settings/service"
            }
          },
          {
            "id": "studio-update",
            "title": "查看版本与更新 Pi Studio",
            "text": "工作台会在页面可见时定期检查官方正式版，切回页面或恢复联网时也会检查。发现新版后会提示一次，并在侧栏版本号上显示更新标记。点版本号可查看更新详情。",
            "steps": [
              "通过 npm 全局安装的 Pi Studio 可在任务空闲时点「安装并重启」。保持当前标签页打开，后台恢复后会自动回到原会话。安装期间如果有其他任务开始，等它们结束后可在同一页点「重启并应用」。",
              "源码等其他安装方式按提示在终端运行 piw update。"
            ]
          }
        ]
      }
    }
  },
  en: {
    home: {
      title: ["From terminal", "to workbench"],
      intro: "Launch Pi Studio in your project. Connect a model, give it a task, and review the changes file by file.",
      start: "Get started",
      browse: "Find a task",
      stepsLabel: "Your first session",
      steps: ["Launch in your project", "Connect a model", "Send a first task"],
      review: "Review file changes",
      lookUp: "Look up a shortcut"
    },
    shortcuts: { platform: "Keyboard platform", filter: "Find a command or key", common: "Frequently used shortcuts", empty: "No matching shortcuts. Try “terminal” or “Ctrl”." },
    searchEmpty: "No matching topics. Try “models,” “browser,” or “shortcuts.”",
    searchClear: "Clear search",
    previous: "Previous chapter",
    onThisPage: "On this page",
    appearance: "Appearance",
    palette: "Color palette",
    scheme: "Color mode",
    schemes: { system: "Follow browser", macos: "Follow local macOS", light: "Light", dark: "Dark" },
    copyExample: "Copy example command",
    copyPrompt: "Copy example message",
    index: "Contents",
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
        "title": "Quick start",
        "intro": "Open the workbench in an existing project, send a first task, and inspect the result.",
        "entries": [
          {
            "id": "open",
            "title": "Launch in your project",
            "text": "Open the workbench in your project's directory.",
            "example": "piw",
            "steps": [
              "Open a terminal and change to the project directory.",
              "Run piw. The workbench opens and connects in your default browser."
            ],
            "note": "To use another browser, run piw --no-open and open the one-time link from the terminal within 60 seconds."
          },
          {
            "id": "model",
            "title": "Connect a model",
            "text": "Connect an available model so you can send a task.",
            "steps": [
              "If the welcome screen asks you to connect a model, choose an account, API key, or custom endpoint.",
              "Finish authorization or save the configuration, then check the selected model in the composer. Skip this step if a model is already available."
            ],
            "action": {
              "label": "See models and accounts",
              "href": "#accounts"
            }
          },
          {
            "id": "ask",
            "title": "Send a first task",
            "text": "Start with a task that can be answered from the files you already have.",
            "steps": [
              "Tell Pi Studio which file to read and what you want to learn.",
              "Send the message. You can follow up in the same chat or start another in the sidebar."
            ],
            "example": "Read the README and tell me how to start the project and run its tests.",
            "exampleKind": "prompt"
          },
          {
            "id": "inspect",
            "title": "Open a file from a reply",
            "text": "Open a referenced file to check the answer against your project.",
            "screenshot": "overview",
            "steps": [
              "Select README.md in the reply to open it in the workbench.",
              "Expand the activity for that turn to inspect tool calls. When files changed, choose Review on the file changes card to see the diff."
            ],
            "action": {
              "label": "See file review steps",
              "href": "#workbench/git"
            }
          }
        ]
      },
      "accounts": {
        "title": "Models & accounts",
        "intro": "Connect an account, add a key, or choose the default model for new chats.",
        "entries": [
          {
            "id": "chatgpt",
            "title": "Sign in with ChatGPT",
            "path": [
              "Settings",
              "Provider sign-in",
              "OpenAI Codex",
              "Sign in"
            ],
            "text": "To use Codex with a ChatGPT account, choose Sign in on the OpenAI Codex row. Finish authorization in your browser, then return to the workbench and select a model."
          },
          {
            "id": "provider-sign-in",
            "title": "Sign in with Claude, Radius, or Copilot",
            "path": [
              "Settings",
              "Provider sign-in",
              "Sign in"
            ],
            "text": "Finish Claude or Radius sign-in in your browser. For GitHub Copilot, copy the device code shown in the workbench and enter it on GitHub’s authorization page."
          },
          {
            "id": "acp",
            "title": "Sign in with Antigravity or Qoder",
            "path": [
              "Settings",
              "Provider sign-in",
              "ACP accounts"
            ],
            "text": "Choose Install and connect, or Connect account if the components are installed. Qoder can reuse a signed-in official CLI. If Qoder blocks a turn (406), start a new chat to continue."
          },
          {
            "id": "gemini",
            "title": "Use a Gemini API key",
            "path": [
              "Settings",
              "Provider sign-in",
              "Google Gemini",
              "API Key"
            ],
            "text": "Save your Gemini API key on the Google Gemini row. To use a Google account for Gemini models, choose Google Antigravity on the same page."
          },
          {
            "id": "model-list",
            "title": "Choose a model and thinking level",
            "path": [
              "Settings",
              "Model catalog"
            ],
            "text": "Select the model name in the composer to change the current chat’s model, thinking level, or context window. Wait for the current turn to finish before switching to or from an ACP provider. Open the Model catalog to set defaults and manage favorites. Response details preserve generation speed (TPS) and the model settings used for new replies. Reopen the chat to compare speeds against the original settings. Missing historical measurements or settings are not estimated."
          },
          {
            "id": "endpoints",
            "title": "Add an endpoint or inspect usage",
            "path": [
              "Settings",
              "Custom endpoints"
            ],
            "text": "Enter the service URL, model ID, and credentials. Open the quota indicator in the header to see reported balances, resets, or local usage."
          }
        ]
      },
      "browser": {
        "title": "Browser & desktop",
        "intro": "Choose a browser tab or desktop window, then authorize the specific target for your task.",
        "entries": [
          {
            "id": "opencli",
            "title": "Browse with OpenCLI",
            "text": "Reuse site sign-ins from your regular Chrome profile. OpenCLI comes with a standard Pi Studio installation.",
            "path": [
              "Settings",
              "Browser & Computer Use",
              "Browser control"
            ],
            "steps": [
              "Enable Browser control in settings and choose OpenCLI · Browser Bridge.",
              "Enable the Browser Bridge extension in your usual Chrome profile, then choose Test browser connection.",
              "Return to chat and describe the website and task. Pi Studio opens a separate tab for the task."
            ],
            "action": {
              "label": "Open browser settings",
              "href": "/settings/computer-use"
            }
          },
          {
            "id": "playwright",
            "title": "Work with an existing tab in Playwright",
            "text": "Select a tab you already have open, or open a fresh tab for the task.",
            "path": [
              "Browser control",
              "Playwright · Chrome / Edge"
            ],
            "steps": [
              "Choose Playwright · Chrome or Playwright · Edge and install the official extension in that browser profile.",
              "When connecting, select the existing page before choosing Allow. Choosing Allow alone opens a new tab."
            ],
            "action": {
              "label": "Open browser settings",
              "href": "/settings/computer-use"
            }
          },
          {
            "id": "permissions",
            "title": "Set desktop and agent approvals",
            "text": "Choose how Computer Use approves desktop operations and manage ACP tool approvals separately.",
            "path": [
              "Settings",
              "Browser & Computer Use",
              "Desktop approvals"
            ],
            "steps": [
              "Enable Computer Use and check system permissions. Check Accessibility and Screen Recording on macOS, keep the desktop unlocked on Windows, or use a graphical session on Linux.",
              "Ask by scope remembers approved windows, full-screen capture, and foreground input for each desktop connection. Select Auto-approve in Standard mode to skip Pi Studio’s desktop confirmations.",
              "With Qoder or Antigravity, select the shield next to the composer to auto-approve recognized ACP tool requests for this session. Choose Follow ACP settings to remove the session override. To change the saved policy, use Open ACP permission settings in Settings."
            ],
            "note": "Wayland support depends on the Linux desktop environment."
          },
          {
            "id": "sharing",
            "title": "Manage screenshots and controls",
            "text": "Check what a screenshot contains and who will receive it.",
            "steps": [
              "Check the capture area before granting permission. Window captures may go to the current model and be saved in the chat history.",
              "Turn Browser control and Computer Use off independently in settings when you finish."
            ]
          }
        ]
      },
      "chats": {
        "title": "Projects & chats",
        "intro": "Find a chat from its project, continue the thread, or open a separate working directory for another task.",
        "entries": [
          {
            "id": "history",
            "title": "Find, pin, or archive a chat",
            "text": "Chats are indented under their project, including chats from Pi CLI. An accent marker indicates the current chat.",
            "path": [
              "Project sidebar",
              "Search / Filter"
            ],
            "steps": [
              "Search projects and chats from the sidebar or filter by running, unread, or pinned.",
              "Use the two buttons next to Projects to expand or collapse every project. Leaving search restores your previous expansion state.",
              "Pin or archive from the chat menu. Use the project menu to view and restore archived chats."
            ]
          },
          {
            "id": "fullscreen",
            "title": "Hide the browser toolbar",
            "text": "View Pi Studio in fullscreen to hide the browser’s tab strip and address bar.",
            "path": ["Sidebar footer", "Full screen button to the right of the version number"],
            "steps": [
              "Select the full screen button or press Option+Command+Enter on macOS or Ctrl+Alt+Enter on Windows and Linux. Press Esc to exit fullscreen.",
              "If your browser blocks page fullscreen, use its own fullscreen menu option."
            ]
          },
          {
            "id": "no-project",
            "title": "Start a chat without a project",
            "text": "Ask a question or draft something without adding a project.",
            "path": ["New chat", "Choose project", "No project"],
            "steps": [
              "Select New chat, then No project in the picker above the composer. Switching projects before the first message carries your draft and confirmed attachments. If the destination already has a draft, review it there first.",
              "Find, search, pin, or archive these chats under Chats without a project in the sidebar. The terminal and file preview use a working directory managed by Pi Studio."
            ]
          },
          {
            "id": "worktree",
            "title": "Start in an isolated worktree",
            "text": "Give a Git task its own directory for parallel work.",
            "path": [
              "Project menu",
              "Isolated Worktree chat"
            ],
            "steps": [
              "Open the Git project menu and choose the isolated Worktree chat action.",
              "Check the working directory before sending the first task. Use the plus on the project row for a regular chat."
            ]
          },
          {
            "id": "follow-ups",
            "title": "Queue, edit, or branch a message",
            "text": "Add a follow-up while a task runs or branch from an earlier message.",
            "path": [
              "Composer",
              "Follow-ups while working"
            ],
            "steps": [
              "Press Enter or use the send arrow to insert a follow-up. Pi receives it after the current tools finish.",
              "Press Command+Enter (Ctrl+Enter on Windows/Linux) or choose Queue to send after the turn. Use Insert to move a queued message into the current turn.",
              "Choose Edit queued message from its menu to return the text and images to the end of the current draft. You can then send it or queue it again. The same menu lets you reorder messages.",
              "Thinking summaries and work traces appear as compact rows between parts of a reply. Colored ticks summarize tool activity. Select the label or chevron to expand the details. While scrolling through a long trace, select the pinned trace or step to collapse it.",
              "Hover over a mark to the left of the chat for a turn summary, then click it to jump. On narrow screens, open Conversation navigation to choose a turn.",
              "Select the info icon under an answer for its sent and finished times. The chat history restores the duration after a reload. Older entries without a known finish time omit it.",
              "In Settings → Appearance & typography, set chat width, content size, and line height independently. You can adjust sidebar and control density without resizing the answers.",
              "Chat text defaults to 15 px with 1.8 line spacing. Preview paragraphs, lists, and quotes at the top of appearance settings.",
              "While an answer is streaming, an unfinished inline link appears as text and becomes clickable once complete.",
              "Links in answers use the theme accent color and a slightly heavier weight. Hover or use the keyboard to focus a link and show a matching underline.",
              "A shaded edge on a table or code block means there is more to the side. Scroll inside the block, or focus it and use the arrow keys. Toggle line wrapping at the top of a code block.",
              "Hover over the context meter by the composer to see token usage. Click to keep the details open or tap the meter on a touch screen.",
              "Use the composer arrows to browse prompt history, /fork to create a branch, or /tree to switch to an existing branch."
            ]
          },
          {
            "id": "skills",
            "title": "Add a skill to a message",
            "text": "Apply a skill when composing a message.",
            "screenshot": "skill",
            "steps": [
              "Type /skill in the composer and choose the skill.",
              "Check that the removable tag is present, then send the message."
            ]
          },
          {
            "id": "review",
            "title": "Plan, review, and set permissions",
            "text": "Approve the plan, then review the resulting changes.",
            "example": "/review",
            "steps": [
              "Use /plan to draft a read-only plan. Approve it when ready.",
              "Use /review to inspect changes. Use /permission to change the current chat's permissions and check each approval target."
            ]
          },
          {
            "id": "delegate",
            "title": "Goals, interviews, and agents",
            "text": "Define the finish line and preserve context for a handoff.",
            "example": "/export --raw",
            "steps": [
              "Use /goal to set a completion target or /grill-me to resolve open questions.",
              "When an agent asks several questions, switch between them above the composer. Scroll through long option lists, then submit your choices.",
              "Use /agent to select a role or /team to delegate tasks that can run separately.",
              "Use /export for a handoff or /export --raw for the original conversation."
            ]
          }
        ]
      },
      "workbench": {
        "title": "Files, Git & terminal",
        "intro": "Inspect source, diffs, and terminal output before staging or committing changes.",
        "entries": [
          {
            "id": "files",
            "title": "Find and preview files",
            "text": "Open the same project file from a reply or the file tree.",
            "path": [
              "Workbench",
              "Files"
            ],
            "steps": [
              "Click a filename in a reply. You can also browse the Files tab or use the @ file picker in the composer.",
              "Use a project file's menu to copy its path, attach it to a chat, or show it in your system file manager.",
              "Click a full local file path in a reply to open its preview. For files outside the project, use File actions to copy the full path or show the file in Finder or your system file manager."
            ]
          },
          {
            "id": "edit",
            "title": "Edit source and preview changes",
            "text": "Edit source and save it from the workbench.",
            "path": [
              "File preview",
              "Edit"
            ],
            "steps": [
              "Switch to Edit in the file preview. For Markdown and HTML, switch between source and preview when needed. Maximize the workbench for a wider Markdown preview.",
              "In appearance settings, choose Fit workbench or Reading width for Markdown files, and set code and terminal sizes independently.",
              "If saving reports that the file changed on disk, review the difference before trying again. Public web links can also be read in the workbench."
            ]
          },
          {
            "id": "git",
            "title": "Review, stage, and commit",
            "text": "Choose the scope you want to review.",
            "path": [
              "Workbench",
              "Changes"
            ],
            "steps": [
              "Select Review on the file changes card under a reply to see the files and line changes in that turn. When the card has one file, click its name to open the source directly.",
              "Select Session summary in the top bar to see the turn count and changed files. With the workbench closed, the summary stays pinned beside the conversation, or above it in a narrow window. Select the icon again to close it. Opening the workbench hides the pinned summary. In split view, select the icon for a temporary preview that closes when you click or move focus outside it. Closing the workbench restores the previous pinned state.",
              "Select Maximize workbench to expand the review area. The desktop project sidebar remains available. Select Restore workbench split to bring the conversation back beside the workbench.",
              "In the workbench's Changes tab, choose This session for cumulative chat changes or Git workspace for repository changes.",
              "Session and turn reviews start with the diff filling the pane. Select the filename or file-list icon to filter and switch files. The list docks on the right in a wide pane and closes after selection in a narrow one. The ⋯ menu offers session changes, Git diff, or undo where available. Jump between blocks, comment on lines, or stage Git changes. Use ⋯ → View raw patch next to the diff summary to inspect the patch text. If a patch has no line-by-line changes to show, the link appears in the diff body."
            ],
            "note": "After a restart, Pi Studio can recover recorded writes and edits when it can still verify the file path. Changes explains when a path cannot be verified or only a summary was saved. Summaries of verified Qoder changes are still available after a restart. Full diffs and undo require the turn's snapshots."
          },
          {
            "id": "terminal",
            "title": "Open a terminal or Pi TUI",
            "text": "Open a shell in your project, or take over an idle chat in Pi TUI.",
            "path": [
              "Workbench",
              "Terminal"
            ],
            "steps": [
              "Open the Terminal tab in the workbench to run a project command.",
              "An idle chat can be handed to Pi TUI. Return to the web UI to continue the same chat."
            ]
          },
          {
            "id": "checkpoint",
            "title": "Restore a checkpoint",
            "text": "Check which files will be affected before restoring a checkpoint.",
            "steps": [
              "Open the checkpoint action in the chat and choose a turn.",
              "Review the files and diffs in the preview before confirming the restore."
            ]
          },
          {
            "id": "scheduled-tasks",
            "title": "Schedule a task",
            "text": "Schedule one-off reminders, daily briefings, weekly plans, or repeatable project work with a prompt.",
            "path": ["Sidebar", "Scheduled tasks"],
            "steps": [
              "Select New task or choose a template, describe the work, then set a time and frequency. Hourly runs at the top of each hour in the selected time zone.",
              "Select a model and thinking level, then choose a project or run independently. Select an isolated worktree as the execution environment when the task needs to write project files.",
              "After saving, you can edit, pause, or run the task now. See the results in Run history."
            ],
            "note": "Keep the local Pi Studio service running even if you close the browser. Scheduled tasks and run history have their own URLs. Use the information icon next to Model to see why Qoder ACP is unavailable for scheduled tasks."
          }
        ]
      },
      "images": {
        "title": "Image generation",
        "intro": "Choose an image model, describe a result, and bring the original file back into your project.",
        "entries": [
          {
            "id": "model",
            "title": "Choose an image model",
            "text": "Check which image model you can use.",
            "path": [
              "Settings",
              "Image generation"
            ],
            "steps": [
              "Open Image generation settings and select a model or use automatic selection.",
              "To use Qoder ImageGen, sign in to Qoder CLI and select it manually."
            ],
            "action": {
              "label": "Open image generation settings",
              "href": "/settings/images"
            }
          },
          {
            "id": "generate",
            "title": "Describe an image",
            "text": "Describe the subject, framing, and style in one request.",
            "example": "/generate-image A small cabin beside a lake",
            "steps": [
              "In a chat, describe what to draw and specify the composition or style.",
              "You can start with /generate-image and follow it with your description. The result appears in the chat."
            ]
          },
          {
            "id": "file",
            "title": "Find the original image",
            "text": "Preview the result and find the file in your project.",
            "screenshot": "image",
            "path": [
              "Workbench",
              "Copy full path"
            ],
            "steps": [
              "Open the image in the reply to enlarge it or download it.",
              "Open the image in the workbench and select Copy full path. Generated images are stored in .pi-studio-images in the chat's working directory."
            ]
          }
        ]
      },
      "settings": {
        "title": "Settings & diagnostics",
        "intro": "Check which scope a change applies to before saving or diagnosing the local service.",
        "entries": [
          {
            "id": "appearance",
            "title": "Customize your appearance",
            "text": "Set up this browser for reading, code review, and terminal work.",
            "path": ["Settings", "Appearance & typography"],
            "steps": [
              "Change the interface language in Language & region, just below the live preview.",
              "Follow browser shows the color mode your browser reports. When Pi Studio runs on a Mac, Follow local macOS uses that Mac’s system appearance directly. Light and Dark keep a fixed mode.",
              "Enable separate appearance settings to edit the theme, colors, and fonts for each mode.",
              "Sora is bundled for Latin text, with system fonts for Chinese. Select Inter in Fonts & typography to switch back, or choose a separate content font.",
              "Start with Reading, Code review, or High contrast, then fine-tune type size and line height. At the top of the page, preview chat, documents, code review, or the terminal, including on a narrow screen.",
              "A check mark means your current settings match that profile. You can apply several profiles, and the latest one wins for shared settings. Check marks update when you adjust settings manually.",
              "Hover over, tab to, or tap a question mark to see what a setting changes and when it applies. Press Esc or tap outside to dismiss the explanation.",
              "Changes apply immediately. Save a profile, copy or export it in Saved profiles and import/export, and import the JSON in another browser. Apply profiles by name from global search and undo them in appearance settings.",
              "Reduced motion keeps status and interaction feedback visible. Spellcheck and Chinese smart punctuation apply to the chat composer. Choose Browser default to let the browser decide whether to check spelling."
            ],
            "action": { "label": "Open appearance settings", "href": "/settings/appearance" }
          },
          {
            "id": "scope",
            "title": "Choose a scope and save changes",
            "text": "Save configuration in the scope you intend to change.",
            "path": [
              "Settings",
              "Global / Project"
            ],
            "steps": [
              "Open Settings in the sidebar. On supported pages, choose global or the current project scope.",
              "Save from the page or editor header. If the file changed on disk, review the difference before saving."
            ],
            "action": {
              "label": "Open core settings",
              "href": "/settings/core"
            }
          },
          {
            "id": "trust",
            "title": "Review project instructions and trust",
            "text": "Inspect the rules and resources a project will load.",
            "path": [
              "Settings",
              "Project trust"
            ],
            "steps": [
              "Open Context & prompts to see AGENTS.md, SYSTEM.md, and their load order.",
              "Open Project trust to inspect project .pi configuration before granting trust."
            ],
            "action": {
              "label": "Open project trust",
              "href": "/settings/trust"
            }
          },
          {
            "id": "extensions",
            "title": "Manage MCP, packages, and permissions",
            "text": "Check the connection to a tool server before using it in a project.",
            "path": [
              "Settings",
              "MCP servers"
            ],
            "steps": [
              "Open MCP servers, select a scope, add a server, and choose Test connection.",
              "Use Packages & add-ons for Pi packages, built-in options, and ACP tool permissions. Skills and prompt templates have their own settings."
            ],
            "action": {
              "label": "Open MCP servers",
              "href": "/settings/mcp"
            }
          },
          {
            "id": "service",
            "title": "Diagnose the service or pair again",
            "text": "Use the service status and diagnostics to investigate connection issues.",
            "example": "piw doctor",
            "steps": [
              "Run piw status to inspect the service or piw status --json for scripting.",
              "Run piw doctor to check the environment and configuration, or piw help doctor for options. To switch browsers, run piw --no-open and open the fresh link."
            ],
            "action": {
              "label": "Open local service",
              "href": "/settings/service"
            }
          },
          {
            "id": "studio-update",
            "title": "Check your version and update Pi Studio",
            "text": "The workbench checks for official stable releases while the page is visible, when you return to it, and after reconnecting. A new release triggers a notification and marks the version in the sidebar. Select it to view the update and release notes.",
            "steps": [
              "For a global npm installation, select Install and restart when tasks are idle. Keep this tab open so Pi Studio can reconnect and return to the same chat. If another task starts during installation, wait for it to finish and select Restart and apply in the same tab.",
              "For source and other installations, run piw update in a terminal as directed."
            ]
          }
        ]
      }
    }
  }
};
