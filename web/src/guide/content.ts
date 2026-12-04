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
            text: "侧栏可搜索项目和会话，包括 Pi CLI 历史。底色表示当前查看的会话；标题前的圆点区分已加载（实心）与未加载（空心），运行中或等待输入时右侧会显示状态标签。"
          },
          {
            title: "加载或卸载会话",
            text: "打开会话或在「···」里点「加载会话」，即可启动它的 Pi 进程。空闲时点「卸载会话」可释放进程并保留记录。运行中、等待确认或由 Pi TUI 接管的会话需先空闲。"
          },
          {
            title: "归档或永久删除",
            text: "想暂时收起会话，可点「归档会话」，以后从项目旁的归档入口恢复。选「删除会话」并确认永久删除，会移除本地会话记录。"
          },
          {
            title: "把排队追问插入当前任务",
            text: "Pi 工作时可以继续发送追问。想提前处理某条时，点击它旁边的「引导」。Pi 会在当前一批工具调用结束后读取消息及附件。发送失败的追问会保留在队列里，方便重试或撤回。"
          },
          {
            title: "把 Skill 加到正文",
            text: "在输入框输入斜杠查找命令，也可以在正文里输入已安装的 Skill。选中后会显示为可移除的行内标签。",
            example: "/skill:名称",
            screenshot: "skill"
          },
          {
            title: "调整模型并查看本轮用量",
            text: "用输入框底部的模型选择器切换模型和思考强度。运行中可以排队追问或停止。回答下方的详情会显示本轮实际使用的模型和已采集的参数。"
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
            title: "折叠变更摘要、连续审查流与右上角悬浮概览卡",
            text: "仅当某轮回答实际创建、编辑或通过 Git Shell 修改了工作区文件时，回答底部才会显示默认折叠的单行「文件变更」条（汇总文件名或改动文件数与净增删 +N -M）。展开后可按文件类型图标与路径目录浏览，点击任意文件或「审查」可在右侧工作台「变更」页签进入本轮/本会话连续 Diff 审阅（支持上/下一个文件切换、切回 Git 工作区差异，并对 write / edit 修改按冲突校验安全撤销，多轮汇总模式下支持撤销最近一轮；纯 Shell Git 变更仅用于只读审查）。当工作台关闭且已有对话轮次时，宽屏右上角还会显示可一键隐藏的悬浮「概览」卡片，实时汇总本会话累计增删行数并直达审查、文件与终端。"
          },
          {
            title: "在文件管理器中打开项目文件",
            text: "在工作台的「文件」中右键点击一项，或点该行的「···」，选择打开命令。macOS 显示「在访达中打开」，Windows 显示「在资源管理器中显示」，Linux 显示「在文件管理器中打开」。文件会被选中，文件夹会直接打开。"
          },
          {
            title: "在工作台阅读网页",
            text: "点击回答中的公开网页链接，可在工作台阅读正文。需要登录或操作原网页时，使用预览页的「在浏览器中打开」。"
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
            title: "全屏配置中心与作用域切换",
            text: "点击侧栏底部「设置」（或按 ⌘,）可进入全屏配置中心，保留对话输入草稿与滚动位置。右上角作用域栏随当前面板自动显示「当前浏览器」、「当前 Pi 配置」或「全局 ~/.pi / 当前项目」双层切换。"
          },
          {
            title: "外观、模型、认证与核心参数",
            text: "在「工作台 → 外观与排版」切换语言与配色；在「模型与认证」管理常用模型、Provider 登录与 models.json 自定义端点；在「Pi 核心与安全 → 核心参数」调整内置工具、Codemode、上下文压缩、重试与代理，并支持切换到 Schema 校验 JSON 源码视图。"
          },
          {
            title: "项目信任审计与上下文链路",
            text: "在「项目信任」可视化查看 .pi/* 资源与风险标签，执行信任、拒绝信任或「恢复继承」（预览上级继承与 defaultProjectTrust 结果）。在「上下文与提示词」查看并编辑 AGENTS.md 祖先链、SYSTEM.md 与 APPEND_SYSTEM.md。"
          },
          {
            title: "包、MCP 一键导入、Skill 与模板",
            text: "在「包与扩展」安装/更新 Pi 包、开关 builtin:*、配置第三方 Agent 并搜索 npm 社区；在「MCP 服务」管理全局/项目 mcp.json、从其他 AI 工具一键迁移（默认停用并支持单服测试连接）或开启网页工具预设；也可管理多来源 SKILL.md、prompts/*.md 与 CLI 快捷键/主题。"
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
            text: "Search projects and chats in the sidebar, including your Pi CLI history. The highlight shows which chat you’re viewing. A dot before the title shows whether a chat is loaded (solid) or unloaded (hollow), and a right-side badge appears while running or awaiting input."
          },
          {
            title: "Load or unload a chat",
            text: "Open a chat or choose Load chat from its row menu to start its Pi process. Unload chat closes an idle process and keeps its history. Wait for running work, pending interactions, and Pi TUI takeovers to finish first."
          },
          {
            title: "Archive or permanently delete a chat",
            text: "Choose Archive chat to tuck a conversation away. You can restore it from the archive next to the project. Choose Delete chat and confirm permanent deletion to remove its local record."
          },
          {
            title: "Steer with a queued follow-up",
            text: "Keep sending follow-ups while Pi is working. Select Steer beside a queued message to send it and its attachments after the current batch of tool calls. If delivery fails, you can retry or return the message to the composer."
          },
          {
            title: "Add a skill to your message",
            text: "Type a slash to browse commands, or mention an installed skill anywhere in your message. Once selected, it appears as a removable inline tag.",
            example: "/skill:name",
            screenshot: "skill"
          },
          {
            title: "Change models and inspect the reply",
            text: "Use the model picker below the composer to change the model or thinking level. Queue a follow-up or stop while Pi is running. Open the reply details to see the model and settings recorded for that turn."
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
            title: "Collapsible change cards, continuous Review & floating Overview",
            text: "When a turn creates, edits, or (in Git repos) mutates files via shell, a compact collapsed bar summarizes the changed files and net +N -M counts. Expand it to inspect file type tags, basenames, paths, and quick revert actions, or click Review to open Workbench’s continuous session/turn diff viewer with previous/next stepping, Git working-tree switching, and conflict-checked atomic revert for write/edit changes (reverting the latest turn in multi-turn session view; shell-only Git diffs remain review-only). When Workbench is closed on wide screens, a hideable top-right floating Overview card tracks cumulative session line totals and links straight to Review, Files, and Terminal."
          },
          {
            title: "Open a project item in your file manager",
            text: "Right-click an item in Workbench → Files, or open its row menu, then choose the open command. It reads Open in Finder on macOS, Show in File Explorer on Windows, and Open in File Manager on Linux. Files are selected and folders are opened."
          },
          {
            title: "Read a web page in the workbench",
            text: "Select a public web link in a reply to read the page in the workbench. To sign in or interact with the original page, select Open in browser."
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
            title: "Full-width Configuration Center & Contextual Scope",
            text: "Open Settings (or press ⌘,) to enter the full-width Configuration Center without losing composer drafts or chat state. The header scope slot adapts to the active panel: This browser, Current Pi config, or the Global / Current project switcher."
          },
          {
            title: "Appearance, Models, Auth & Core Settings",
            text: "Customize theme and typography under Appearance; manage default models, OAuth/API keys, and models.json custom endpoints under Models & Auth; and tune built-in tools, Codemode, compaction, retries, and proxy under Core Settings (with a Schema-validated JSON toggle)."
          },
          {
            title: "Project Trust Audit & Context Chain",
            text: "Inspect protected .pi/* and .agents/skills files in Project Trust before choosing Trust Project, Deny Trust, or Restore Inheritance (previewing ancestor or defaultProjectTrust fallback). View and edit the AGENTS.md chain plus SYSTEM.md files in Context & Prompts."
          },
          {
            title: "Packages, MCP Import, Skills, Prompts & TUI",
            text: "Install or update Pi packages, toggle builtin:* capabilities, configure third-party agents, and search npm in Packages & Add-ons. Manage global/project mcp.json, import from 6 external AI clients (disabled by default until probed), or enable Web Tools in MCP Servers, and edit Skills, Prompt Templates, Keybindings, and Themes."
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
