import type { Language } from "../lib/i18n";
import type { GuideScreenshot } from "./screenshots";

export const GUIDE_TOPICS = ["quick-start", "accounts", "browser", "chats", "workbench", "images", "settings"] as const;

interface GuideEntry {
  id: string;
  title: string;
  text: string;
  example?: string;
  screenshot?: GuideScreenshot;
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
  copyExample: string;
  themeToDark: string;
  themeToLight: string;
  index: string;
  shortcutsHint: string;
  gallery: GuideGalleryCopy;
  topics: Record<(typeof GUIDE_TOPICS)[number], GuideTopic>;
}

export const GUIDE_COPY: Record<Language, GuideCopy> = {
  "zh-CN": {
    copyExample: "复制示例命令",
    themeToDark: "切换到深色阅读模式",
    themeToLight: "切换到浅色阅读模式",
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
        "intro": "从项目目录开始，连接模型并完成第一次对话。",
        "entries": [
          {
            "id": "open",
            "title": "在项目目录启动",
            "text": "在终端进入项目目录后运行 piw，默认浏览器会自动连接。使用其他浏览器时，运行 piw --no-open，直接打开终端里有效期为 60 秒的连接链接。",
            "example": "piw"
          },
          {
            "id": "model",
            "title": "连接第一个模型",
            "text": "如果首屏提示连接模型，选择已有账号、API Key 或自定义端点。已有可用模型时，可以直接开始对话。"
          },
          {
            "id": "ask",
            "title": "发送第一个任务",
            "text": "在输入框写下目标。例如「读一下 README，告诉我怎样启动项目、怎样运行测试。」可以继续追问，也可以从侧栏新建会话。"
          },
          {
            "id": "inspect",
            "title": "打开回答里提到的文件",
            "text": "点击回答中的文件名，会在右侧工作台打开预览。展开本轮工作轨迹可查看工具执行过程。",
            "screenshot": "overview"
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
            "text": "打开「设置 → Provider 认证」，在 OpenAI 行点「账号登录」。使用 OpenAI Codex 模型时，在 OpenAI Codex 行登录。本机登录会打开浏览器授权页，完成后回到工作台。"
          },
          {
            "id": "provider-sign-in",
            "title": "用 Claude、Radius 或 Copilot 账号登录",
            "text": "在 Provider 认证页选择对应账号。Claude 和 Radius 在浏览器完成授权。GitHub Copilot 需要设备代码，按工作台提示复制代码并在 GitHub 的授权页输入。"
          },
          {
            "id": "acp",
            "title": "用 Antigravity 或 Qoder 账号登录",
            "text": "打开「设置 → Provider 认证 → ACP 账号登录」。首次点「安装并连接」，已有组件时点「连接账号」。Qoder 可复用已登录的官方 CLI。"
          },
          {
            "id": "gemini",
            "title": "使用 Gemini API Key",
            "text": "在 Provider 认证页找到 Google Gemini，点「API Key」保存密钥。使用 Google 账号授权 Gemini 模型时，选择同页的 Google Antigravity。"
          },
          {
            "id": "model-list",
            "title": "选择模型与思考强度",
            "text": "在输入框底部切换当前会话的模型和思考强度。在「设置 → 模型目录」可更改默认模型、管理常用清单。展开供应商后可在长列表内滚动，也可以直接搜索模型。找不到已接入的模型时，先检查常用筛选，再刷新模型目录。"
          },
          {
            "id": "endpoints",
            "title": "添加自定义端点或检查额度",
            "text": "在「自定义端点」填写服务地址、模型 ID 和相应凭据。顶栏额度入口可查看当前提供方报告的余额、重置时间或本机用量。"
          }
        ]
      },
      "browser": {
        "title": "浏览器与桌面",
        "intro": "使用常用浏览器的网站登录态，或操作已授权的桌面窗口。",
        "entries": [
          {
            "id": "opencli",
            "title": "用 OpenCLI 打开已登录的网站",
            "text": "在「设置 → 浏览器与 Computer Use」启用浏览器操控，选择 OpenCLI。在常用 Chrome 资料中启用 Browser Bridge 扩展。Pi Studio 会在任务自己的标签页工作，复用同一资料的网站登录态。"
          },
          {
            "id": "playwright",
            "title": "用 Playwright 操作已打开的标签页",
            "text": "选择 Playwright · Chrome 或 Edge，在对应资料安装官方扩展。连接时勾选要操作的页面再点「允许」。直接点「允许」会打开一个新标签页。"
          },
          {
            "id": "permissions",
            "title": "为桌面窗口授权",
            "text": "打开 Computer Use 后点「检查系统权限」。macOS 需要辅助功能和屏幕录制权限，Windows 需要已解锁的交互桌面，Linux 需要图形会话，Wayland 支持随环境变化。首次操作时确认目标窗口。"
          },
          {
            "id": "sharing",
            "title": "管理截图与开关",
            "text": "窗口截图可能发送给当前模型并保存在会话记录中。浏览器操控和 Computer Use 可以独立关闭。"
          }
        ]
      },
      "chats": {
        "title": "项目与对话",
        "intro": "查找历史会话、并行工作，或把常用流程交给命令和 Skill。",
        "entries": [
          {
            "id": "history",
            "title": "查找、置顶或归档会话",
            "text": "侧栏的放大镜可搜索项目和 Pi CLI 历史，筛选菜单可只看进行中、未读或已置顶会话。用会话菜单置顶或归档。项目行「⋯」中可查看并恢复归档会话。"
          },
          {
            "id": "worktree",
            "title": "在独立工作目录开始",
            "text": "点项目行的「＋」在该项目新建普通会话。对 Git 项目，点「⋯」可以新建隔离 Worktree 会话或管理项目目录。"
          },
          {
            "id": "follow-ups",
            "title": "排队、编辑与分叉",
            "text": "任务运行时可以排队追问、编辑队列，或选择立即发送。输入框方向键可翻阅历史输入；/fork 创建会话分支，/tree 选择历史分支。"
          },
          {
            "id": "skills",
            "title": "在消息里使用 Skill",
            "text": "在输入框输入 /skill，选择要应用的技能。选中后会出现可移除的标签。",
            "screenshot": "skill"
          },
          {
            "id": "review",
            "title": "规划、审查与权限",
            "text": "/plan 先生成只读方案，批准后再执行。/review 审查代码差异。用 /permission 调整当前会话权限，核对弹窗中的操作对象后再确认。",
            "example": "/review"
          },
          {
            "id": "delegate",
            "title": "目标、访谈与多 Agent",
            "text": "用 /goal 设定验收目标，/grill-me 梳理需求。/agent 选择角色，/team 分派并行任务。/export 生成交接说明，/export --raw 导出原始会话。",
            "example": "/export --raw"
          }
        ]
      },
      "workbench": {
        "title": "文件、Git 与终端",
        "intro": "从回答中的文件链接跳到工作台，查看源码、差异和终端输出。",
        "entries": [
          {
            "id": "files",
            "title": "查找并预览文件",
            "text": "从回答中的路径、@ 文件选择器或右侧文件树打开文件。用文件菜单复制路径、添加到对话或在系统文件管理器中显示。"
          },
          {
            "id": "edit",
            "title": "编辑源码与预览",
            "text": "在预览页切换到编辑，保存时会检查磁盘上的新改动。Markdown 和 HTML 可切换源码与预览。公开网页链接也可在工作台阅读。"
          },
          {
            "id": "git",
            "title": "审阅、暂存与提交",
            "text": "在「变更」按文件或差异块审阅修改、添加批注、暂存并提交。需要推送或开 PR 时，核对分支和提交内容。"
          },
          {
            "id": "terminal",
            "title": "打开终端与 Pi TUI",
            "text": "从工作台的终端标签打开 Shell。空闲会话可以交给 Pi TUI，返回网页后继续同一段对话。"
          },
          {
            "id": "checkpoint",
            "title": "恢复检查点或安排定时任务",
            "text": "在会话的检查点操作中先预览文件改动再确认回退。在自动化入口配置定时任务，并查看运行结果。"
          }
        ]
      },
      "images": {
        "title": "图片生成",
        "intro": "选择生图模型，生成图片并找到原文件。",
        "entries": [
          {
            "id": "model",
            "title": "配置生图模型",
            "text": "在「设置 → 图片生成」选择自动或指定模型。使用 Qoder ImageGen 时，先登录 Qoder CLI，再手动选中它。"
          },
          {
            "id": "generate",
            "title": "描述画面",
            "text": "在会话中说明主体、画幅和风格。也可以直接使用命令。",
            "example": "/generate-image A small cabin beside a lake"
          },
          {
            "id": "file",
            "title": "找到图片原件",
            "text": "点击结果图片可预览或下载，在右侧工作台可查看并复制文件路径。",
            "screenshot": "image"
          }
        ]
      },
      "settings": {
        "title": "设置与诊断",
        "intro": "调整项目配置与界面偏好，检查本地服务状态。",
        "entries": [
          {
            "id": "scope",
            "title": "选择配置作用域并保存",
            "text": "打开侧栏「设置」。支持项目配置的页面可切换全局或当前项目。修改后在页头或编辑器标题栏保存；如果磁盘内容发生变化，先核对新旧版本。"
          },
          {
            "id": "trust",
            "title": "检查项目指令与信任",
            "text": "在「上下文与提示词」查看 AGENTS.md、SYSTEM.md 与加载顺序。用「项目信任」检查项目级 .pi 配置，再决定是否授权。"
          },
          {
            "id": "extensions",
            "title": "配置 MCP、包与权限",
            "text": "在「MCP 服务」配置或测试工具服务器。在「包与扩展」管理 Pi 包、内置开关与 ACP 工具权限。Skill、提示词模板、终端快捷键和主题各有独立设置页。"
          },
          {
            "id": "service",
            "title": "检查本地服务或重新配对",
            "text": "用 piw status 查看服务状态，piw status --json 可供脚本读取。piw doctor 可检查环境与配置，piw help doctor 可查看诊断选项。",
            "example": "piw doctor"
          }
        ]
      }
    }
  },
  en: {
    copyExample: "Copy example command",
    themeToDark: "Switch to dark reading mode",
    themeToLight: "Switch to light reading mode",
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
        "intro": "Open a project, connect a model, and run your first chat.",
        "entries": [
          {
            "id": "open",
            "title": "Launch in your project",
            "text": "Run piw in the project directory to connect in your default browser. To use another browser, run piw --no-open and open the one-time link within 60 seconds.",
            "example": "piw"
          },
          {
            "id": "model",
            "title": "Connect a model",
            "text": "If the welcome screen asks for a model, choose an account, API key, or custom endpoint. If a model is already available, you can start chatting."
          },
          {
            "id": "ask",
            "title": "Send a first task",
            "text": "Try “Read the README and tell me how to start this project and run its tests.” Send a follow-up in the same chat or start another from the sidebar."
          },
          {
            "id": "inspect",
            "title": "Open a file from a reply",
            "text": "Click a filename in the reply to preview it in the workbench. Expand the activity for that turn to inspect tool calls.",
            "screenshot": "overview"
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
            "text": "In Settings → Provider sign-in, choose Sign in on the OpenAI row. For OpenAI Codex models, use the OpenAI Codex row. Complete authorization in your browser and return to the workbench."
          },
          {
            "id": "provider-sign-in",
            "title": "Sign in with Claude, Radius, or Copilot",
            "text": "Choose the provider on the Provider sign-in page. Finish Claude or Radius sign-in in your browser. For GitHub Copilot, copy the device code shown in the workbench and enter it on GitHub’s authorization page."
          },
          {
            "id": "acp",
            "title": "Sign in with Antigravity or Qoder",
            "text": "Open Settings → Provider sign-in → ACP accounts. Choose Install and connect, or Connect account if the components are installed. Qoder can reuse a signed-in official CLI."
          },
          {
            "id": "gemini",
            "title": "Use a Gemini API key",
            "text": "In Provider sign-in, find Google Gemini and choose API Key. To use a Google account for Gemini models, choose Google Antigravity on the same page."
          },
          {
            "id": "model-list",
            "title": "Choose a model and thinking level",
            "text": "Use the model picker under the composer for the current chat. In Settings → Model catalog, set defaults and manage favorites. Expand a provider to scroll within a long list, or search for a model directly. If a connected model is missing, check the favorites filter and refresh the catalog."
          },
          {
            "id": "endpoints",
            "title": "Add an endpoint or inspect usage",
            "text": "In Custom endpoints, enter the service URL, model ID, and credentials. Open the quota indicator in the header to see reported balances, resets, or local usage."
          }
        ]
      },
      "browser": {
        "title": "Browser & desktop",
        "intro": "Use signed-in websites or work with a desktop window you authorize.",
        "entries": [
          {
            "id": "opencli",
            "title": "Browse with OpenCLI",
            "text": "In Settings → Browser & Computer Use, enable browser control and select OpenCLI. Enable Browser Bridge in your usual Chrome profile. Each task gets its own tab and inherits the profile’s site sign-ins."
          },
          {
            "id": "playwright",
            "title": "Work with an existing tab in Playwright",
            "text": "Choose Playwright · Chrome or Edge and install its extension in that profile. Select the existing page and click Allow. Clicking Allow without selecting a page opens a new tab."
          },
          {
            "id": "permissions",
            "title": "Authorize a desktop window",
            "text": "Enable Computer Use and check system permissions. macOS requires Accessibility and Screen Recording. Windows requires an unlocked desktop. Linux requires a graphical session, and Wayland support varies. Confirm the target window when prompted."
          },
          {
            "id": "sharing",
            "title": "Manage screenshots and controls",
            "text": "Window captures may be sent to the current model and saved in the chat history. You can turn browser and desktop control off independently."
          }
        ]
      },
      "chats": {
        "title": "Projects & chats",
        "intro": "Find previous chats, work in parallel, and reuse commands and skills.",
        "entries": [
          {
            "id": "history",
            "title": "Find, pin, or archive a chat",
            "text": "Use sidebar search to find projects and Pi CLI history. Filter by running, unread, or pinned. Pin or archive a chat from its menu. The project menu lets you view and restore archived chats."
          },
          {
            "id": "worktree",
            "title": "Start in an isolated worktree",
            "text": "Use + on the project row to start a regular chat. For a Git project, open the project menu to start an isolated worktree chat or manage its directories."
          },
          {
            "id": "follow-ups",
            "title": "Queue, edit, or branch a message",
            "text": "Queue a follow-up while a task runs, edit the queue, or send it immediately. Use the composer arrows for prompt history, /fork to branch, and /tree to revisit a branch."
          },
          {
            "id": "skills",
            "title": "Add a skill to a message",
            "text": "Type /skill in the composer, then choose a skill. Remove its inline tag to take it out of the message.",
            "screenshot": "skill"
          },
          {
            "id": "review",
            "title": "Plan, review, and set permissions",
            "text": "Use /plan to draft a read-only plan and approve it when ready. Use /review to inspect a diff. Use /permission to adjust permissions and review the target of each approval.",
            "example": "/review"
          },
          {
            "id": "delegate",
            "title": "Goals, interviews, and agents",
            "text": "Use /goal to set a completion target or /grill-me to clarify requirements. Choose a role with /agent or split tasks with /team. Use /export for a handoff or /export --raw for a transcript.",
            "example": "/export --raw"
          }
        ]
      },
      "workbench": {
        "title": "Files, Git & terminal",
        "intro": "Follow a file link from a reply to inspect source, review changes, or open a shell.",
        "entries": [
          {
            "id": "files",
            "title": "Find and preview files",
            "text": "Open a file from a reply, the @ file picker, or the workbench tree. Use its menu to copy the path, attach it to a chat, or show it in the system file manager."
          },
          {
            "id": "edit",
            "title": "Edit source and preview changes",
            "text": "Switch to Edit in a file preview. Saving checks for conflicting changes on disk. Markdown and HTML support source and preview views. Public web links can also be read in the workbench."
          },
          {
            "id": "git",
            "title": "Review, stage, and commit",
            "text": "Open Changes to inspect file or hunk diffs, add comments, stage, and commit. Check the branch and staged changes before pushing or opening a PR."
          },
          {
            "id": "terminal",
            "title": "Open a terminal or Pi TUI",
            "text": "Open a shell from the Terminal tab. Hand an idle chat to Pi TUI and return to the same conversation in the web UI."
          },
          {
            "id": "checkpoint",
            "title": "Restore checkpoints or schedule tasks",
            "text": "Preview file changes before restoring a chat checkpoint. Open Automations to schedule tasks and inspect their results."
          }
        ]
      },
      "images": {
        "title": "Image generation",
        "intro": "Choose an image model, generate an image, and find the original file.",
        "entries": [
          {
            "id": "model",
            "title": "Choose an image model",
            "text": "Open Settings → Image generation to select a model or use automatic selection. Sign in to Qoder CLI before selecting Qoder ImageGen manually."
          },
          {
            "id": "generate",
            "title": "Describe an image",
            "text": "Describe the subject, framing, and style in chat, or start with a command.",
            "example": "/generate-image A small cabin beside a lake"
          },
          {
            "id": "file",
            "title": "Find the original image",
            "text": "Click the result to preview or download the image. The workbench shows the file path and lets you copy it.",
            "screenshot": "image"
          }
        ]
      },
      "settings": {
        "title": "Settings & diagnostics",
        "intro": "Manage project configuration, interface preferences, and local service health.",
        "entries": [
          {
            "id": "scope",
            "title": "Choose a scope and save changes",
            "text": "Open Settings from the sidebar. On pages with project settings, choose global or project scope. Save from the page or editor header. If the file changes externally, review the difference first."
          },
          {
            "id": "trust",
            "title": "Review project instructions and trust",
            "text": "In Context & prompts, inspect AGENTS.md, SYSTEM.md, and their load order. Review project .pi configuration under Project trust before granting trust."
          },
          {
            "id": "extensions",
            "title": "Manage MCP, packages, and permissions",
            "text": "Use MCP servers to configure and test tool connections. Manage Pi packages, built-in options, and ACP tool permissions in Packages & add-ons. Skills, prompt templates, terminal shortcuts, and themes have dedicated settings."
          },
          {
            "id": "service",
            "title": "Diagnose the service or pair again",
            "text": "Use piw status to inspect the service, or piw status --json in scripts. Run piw doctor to check your environment and configuration. See piw help doctor for diagnostic options.",
            "example": "piw doctor"
          }
        ]
      }
    }
  }
};
