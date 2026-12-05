# Pi Studio 对 Pi CLI 的扩展与改造

本清单以 Pi CLI `1.8.0` 为参考，说明当前仓库里的实现。包含开发中的改动，已发布版本的功能以对应版本的更新日志为准。文中的 `<agent-dir>` 默认为 `~/.pi/agent`，`<state-dir>` 默认为 `~/.pi-web`。通过 npm 安装包阅读时，可在 GitHub 仓库中查看对应版本的源码。 [更新日志](CHANGELOG.md) · [源码仓库](https://github.com/LovelyYuumi/pi-web)

## 会话搜索、文件检索与审查

侧栏按需搜索已登记项目所拥有的原生会话。后台从当前分支的用户消息和回答文字构建有界内存缓存，按文件身份、大小与修改时间校验，返回命中摘录。归档面板单独搜索其归档。文件面板按 500 项续页，可在所选项目各根目录内按名或路径检索。工作台和输入框引用共用目录边界。行级批注包含所选文件、差异侧、行号和原文。加入草稿前会重新核对所选差异，用户确认后发送。消息中的新版行号可打开当前源文件，旧版行号可定位当前 Git 差异。

支持增量思考的浏览器在会话 WebSocket 建连时声明能力。新块、替换和结束仍走权威快照或整轮更新，现有块的追加按序号与块索引传输。旧客户端继续接收整轮消息。历史子 Agent 的详细日志不可用时以原生会话保存的任务和输出摘要呈现。文件预览在工作台可见时检查磁盘版本，核心设置的未保存编辑按项目、作用域和表单／JSON 视图分别保留。JSON 编辑器保存时核对读取时的文件版本，遇到并发更新会保留草稿并提示重新读取后合并。

## Pi 原生能力与工作台职责

Pi 负责 Agent 循环、模型调用、上下文与压缩、资源发现、项目级信任以及原生会话存储。`read`、`bash`、`edit`、`write` 是 Pi 默认启用的核心工具，扩展、技能、提示模板、MCP 和终端 TUI 也由 Pi 提供。Pi Studio 启动官方 `pi --mode rpc` 进程，复用已配置的模型、凭据、扩展和原生 JSONL 会话。工作台增加的功能通过 CLI 参数、Pi 扩展接口、本地守护进程和浏览器实现。 [Pi CLI](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/cli.md) · [Pi RPC](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/rpc.md) · [Pi 会话格式](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/session-format.md)

![Pi 集成插图。轻量的 Pi 内核通过本地服务连接浏览器工作台，其他组件由工作台按需接入。](docs/images/pi-studio-integration.jpg)

```mermaid
flowchart LR
    CLI[piw 命令] --> Daemon[本机 Node.js 守护进程]
    Browser[浏览器工作台] <-->|HTTP 和 WebSocket| Daemon
    Daemon <-->|标准输入输出上的 JSONL RPC| Pi[官方 Pi CLI]
    Pi --> History[Pi 原生 JSONL 会话]
    Pi --> Model[配置的模型或 Agent]
    Pi --> Optional[按配置连接的 MCP 工具]
```

## 默认开销与启用条件

| 能力 | 何时使用 | 额外依赖或开销 |
| --- | --- | --- |
| 本地工作台 | `piw` 启动或复用守护进程，打开会话时启动 Pi | 一个 Node.js 守护进程、浏览器静态资源、活跃会话的 Pi RPC 子进程。模型目录和某些设置检查也会短暂启动独立子进程。 |
| 内置 Pi 适配 | 正常 Web 会话加载生图与 Antigravity 策略扩展；所有 Web 会话（含 `--offline`）显式加载 `ask-question.mjs`、`goal-mode.mjs`、`grill-me.mjs`、`session-export.mjs`、`multi-agent.mjs`、`project-session-scope.mjs` 与 `turn-file-tracker.mjs` | 随包提供的脚本在 Pi 内运行：`project-session-scope.mjs` 仅写入轻量的原生 JSONL `custom` 归属条目（`pi-studio:project`），`goal-mode.mjs` 按需在用户调用 `/goal` 时写入目标状态条目，`multi-agent.mjs` 按需派发 `--no-session` 并行子 Agent（最多 4 并发、禁止递归嵌套），`turn-file-tracker.mjs` 仅写入会话私有临时目录，均不影响 CLI `pi` TUI。 |
| Provider 额度 | 工作台读取额度时按凭据、可用接口和缓存状态查询 | 本地 JSONL 用量统计，部分 Provider 的网络查询或专用 CLI 子进程。 |
| 交互 Shell 和 Pi TUI | 打开交互 Shell 或请求 TUI 接管时 | 统一 PTY 层 `src/platform/pty.ts`：优先使用可选依赖 `@lydell/node-pty`（Windows ConPTY、macOS、Linux 均有预编译包，无需 Python），macOS 和 Linux 上缺失时回退到 `python3` PTY 桥；两者都不可用时终端入口显示原因，不影响对话和工作台。可用 `PI_WEB_PTY_BACKEND=node-pty\|python3\|none` 强制指定。项目 Shell 或 Pi TUI 子进程按需启动，前端终端模块按需加载。 |
| 网页阅读器 | 在工作台打开公开网页链接时 | 后端抓取正文并解析，使用随包分发的 `@mozilla/readability` 和 `linkedom`。 |
| 联网搜索和浏览器操作 | 在「设置 → 网页工具」启用后 | 安装 `pi-web-access` 和 Playwright MCP，连接时启动对应 MCP。Chrome 模式需要官方扩展，隔离模式会额外下载 Chromium。 |
| Qoder 和 Antigravity | 在「设置 → 第三方 Agent」接入，或使用同一 Pi 配置中已有的接入 | Pi 配置目录里的扩展、相应的 CLI 和账号。已由 Pi Studio 管理的 Qoder 扩展会随新版守护进程同步。 |
| 生图和图片下载 | Agent 调用生图工具，或用户使用生图按钮、`/generate-image` 时 | 调用配置好的生图 Provider。选中 Codex 或 Qoder 时临时启动对应的本机 CLI。每次成功生成会在项目内保存图片。 |
| 后台完成通知 | 在「设置 → 本地服务」开启并授予浏览器通知权限后 | 复用已连接页面的 WebSocket 和浏览器通知。 |

默认安装需要 Node.js 和官方 Pi。网页工具包和第三方 Agent 的首次安装均从各自的设置入口触发。若希望只保留对话、文件查看和 Git 审阅，可以将网页工具保持停用，并把「图片生成」设为停用。设置会阻止提交生图请求，正常 Web 会话仍加载内置扩展来提供命令与状态反馈。 [Pi 启动参数](src/server/session-runtime.ts) · [网页工具配置](src/pi/web-tools.ts) · [生图扩展](extensions/image-generation.js)

## 安装、启动与服务管理

- **探测与托管 Pi**。Windows 上通过 `where` 查找 `pi`，并解析 npm 生成的 `pi.cmd`，直接用 Node 启动其 JS 入口，避免经过 `cmd.exe` 造成参数转义和信号丢失；遇到无法解析的批处理文件才回退到 `cmd.exe /d /s /c`。下载发布包优先用 `curl`，缺失或失败时改用 Node 自带的 HTTPS（支持代理和重定向），解压优先用 `tar`，Windows 上失败时回退到 PowerShell `Expand-Archive`。`piw setup` 和首次启动检查 Pi 版本，优先使用 `--pi-bin`、`PI_WEB_PI_BIN` 或 `PATH` 指定的 Pi。缺失时使用已托管的适配版本，或下载固定版本 `1.8.0` 的官方发布包。按平台和架构校验 SHA-256，在临时目录验证可执行文件后安装到 `<state-dir>/tools/pi/`。已有兼容 Pi 可直接复用。`install.sh`（macOS 和 Linux）与 `install.ps1`（Windows PowerShell）安装 Pi Studio 后也会执行检查。 [Pi 安装器](src/pi/install.ts) · [版本探测](src/pi/discovery.ts) · [平台启动解析](src/platform/pi-spawn.ts) · [安装脚本](install.sh) · [Windows 安装脚本](install.ps1)
- **工作台发行和更新**。npm 包 `pi-web` 提供主命令 `piw` 和兼容入口 `pi-web`。默认安装优先使用包含 `piw` 的 GitHub Release 安装包，缺少匹配产物时从源码构建。`piw update --check` 检查 Release，`piw update` 依据 Git 源码或全局 npm 安装方式更新。发布版本以 `package.json` 和 Git 标签为准，本地 `buildId` 用于识别磁盘构建、随包扩展与运行中守护进程的版本差异。 [更新命令](src/cli/update.ts) · [构建指纹](src/server/build-fingerprint.ts) · [发布规则](AGENTS.md)
- **跨项目复用服务**。默认每个本地状态目录复用一个守护进程。启动锁串行化并发启动，通过环回健康接口核对服务实例。默认优先使用 `4721`，可显式指定端口、运行前台服务或通过 `--no-open` 手动配对。CLI 按平台打开系统默认浏览器。 [CLI](src/cli.ts) · [守护进程](src/daemon.ts) · [状态文件](src/server/state-files.ts)
- **停止、重启和诊断**。CLI 与设置页提供服务状态、活跃会话和停止或重启入口。发现过期构建时，自动换版只在服务空闲且可安全停机时进行。手动停止或重启时，对运行中或等待确认的任务有确认流程。关掉网页会断开浏览器连接，正在运行的会话由守护进程继续执行。空闲 Pi 子进程默认 15 分钟后回收。 [CLI](src/cli.ts) · [服务接口](src/server/http-server.ts) · [会话和进程回收](src/server/runtime-manager.ts)

- **跨平台能力与进程清理**。`GET /api/platform/capabilities`（需配对登录）和服务状态里的 `platform` 字段返回服务端系统、架构、PTY 后端及不可用原因、文件管理器类型、原生目录选择框是否可用，以及按连接的 Pi 版本推导的功能开关（`>= 1.8.0` 时开启 MCP 无状态协议、`mcp.json` Schema、`powershell` 工具、OpenRouter 图片 API 拆分和 `appendUsage`），不含密钥和用户路径。关闭或取消 Pi、安装器和登录子进程时，Windows 用 `taskkill /T /F` 清理整棵进程树，避免 stdio MCP 子进程残留；macOS 和 Linux 沿用进程组信号。状态文件的原子写入遇到 Windows 杀毒或索引器短暂占用（`EPERM`、`EBUSY`）时会有限次退避重试，并跳过 Windows 上无意义的 `chmod`。 [平台抽象](src/platform/index.ts) · [进程清理](src/platform/process.ts) · [状态文件](src/server/state-files.ts)

## 项目与会话管理

| 改造 | 行为和数据影响 |
| --- | --- |
| 项目登记 | 支持项目命名、关联多个目录、指定默认目录并自动置顶展示、添加和移除目录、移除项目。记录写入 `<state-dir>/projects.json`。用系统原生目录选择框（macOS 访达与 Linux zenity 支持一次多选、Windows 文件夹对话框、Linux kdialog，可用时）或网页目录选择器添加目录；Windows 的网页目录选择器会列出各盘符。 |
| 工作目录与上下文 | 启动 Pi 时选择当前工作目录。新版 Web 会话为同一项目中的其他目录通过 `--append-system-prompt` 提供路径上下文。工作台在已登记目录之间切换。 |
| 重新启动与移除 | 移除项目会在工作台持久化移除记录。目录若也登记在其他项目中，直接运行 `piw` 仍可打开那个项目。可通过「添加项目」或 `piw .` 显式加回该目录。 |
| 历史、命名、搜索与恢复 | 扫描 Pi 原生 JSONL，用会话名或首条消息生成列表。点击顶栏会话标题可重命名，名称通过 Pi RPC 保存。侧栏可搜索项目名、目录、会话标题和首条消息。守护进程按文件身份和版本复用有容量上限的内存摘要，同时监听已登记的会话目录并通知浏览器刷新受影响的列表。原生 JSONL 仍是会话记录的唯一来源。Web 会话通过 [`project-session-scope.mjs`](extensions/project-session-scope.mjs) 写入原生 `custom` 归属条目（`pi-studio:project`），在多个项目包含同一目录时实现严格的项目级会话隔离（新建项目或新增重叠目录自动为现有未标记历史锁定原属项目，不继承其他项目的会话；已存在的未标记旧会话按默认主目录优先单归属一个项目）。 |
| 新会话和草稿 | 新会话可以选工作目录，空会话页展示当前工作区名称（悬停可查看完整目录路径），直接在底部输入框开始对话。未发送文字与命令标签按会话暂存于当前标签页 sessionStorage，刷新可恢复。图片附件保存在内存，离开时按浏览器规则提示确认。Pi 在有会话内容时写入原生文件。 |
| 归档、恢复和删除 | 点击项目旁归档图标打开独立工作区级「已归档的会话」视图，支持搜索、按目录筛选、查看摘要与元信息，一键恢复或唤起确认弹窗永久删除。「归档会话」将原始 `.jsonl` 移至会话目录下的 `.pi-studio-archive/`，恢复时移回原目录。「删除会话」经确认后直接删除对应的 `.jsonl`。旧版 `.pi-studio-trash/` 中的记录可从同一归档视图管理，文件在操作前保留原位。 |
| 复制会话 | 对会话调用 Pi 原生 RPC `clone` 建立副本，源文件继续保存原会话。复制使用临时离线 Pi 进程，关闭扩展和 MCP，然后在工作台打开新会话。 |
| 加载和卸载 | 侧栏由服务端进程状态显示「已加载」或「未加载」，运行和等待输入时显示对应状态。打开会话或点「加载会话」会启动 Pi。空闲时点「卸载会话」可释放 Pi RPC 进程，保留原生 JSONL。后台空闲回收使用同样的进程退出路径。 |

会话目录按 `--session-dir`、`PI_CODING_AGENT_SESSION_DIR`、项目设置、全局设置和 Pi 默认目录的顺序解析。会话行以所属目录、文件名和会话 ID 定位原生记录。Pi Studio 在服务内复用同一会话的运行时，对正在执行、等待确认或由工作台 Pi TUI 接管的会话限制归档、删除等操作。自行打开的外部 Pi TUI 由用户管理，退出 TUI 后再从 Web 恢复同一原生会话。 [会话目录解析](src/pi/discovery.ts) · [项目与会话运行时](src/server/runtime-manager.ts) · [会话存储](src/pi/session-store.ts) · [Web 会话与草稿](web/src/App.tsx)

## 对话、RPC 与网页交互

- **RPC 适配与断线恢复**。独立处理 stdout 的 LF JSONL 分帧和 stdin 背压，按请求 ID 关联响应，保留有限的 stderr 诊断。将 Pi 事件归并成快照与带 `seq` 的增量。慢客户端会跳过中间增量并重新拿快照。多个浏览器标签页观察同一个会话，区分连接中断、Pi 进程崩溃和模型返回错误。 [RPC 适配器](src/pi/rpc-process.ts) · [WebSocket](src/server/ws-server.ts) · [会话运行时](src/server/session-runtime.ts)
- **输入和运行控制**。支持提交文字与图片、通过 RPC 查询可用斜杠命令（包括内置 [`/grill-me`](extensions/grill-me.mjs)、[`/goal`](extensions/goal-mode.mjs)、[`/export`](extensions/session-export.mjs)、[`/agent`](extensions/multi-agent.mjs) 与 `/team`）、在空闲或流式生成中随时切换模型与思考强度（下一次模型调用自动生效）、展示上下文用量并压缩；设置页通过 History Path 独立路由（`/settings/<panel>?project=...&scope=project&mode=json`，兼容旧版 `#view=config` 重定向）管理，活动对话、归档页与工作台标签通过全量 [路由模块](web/src/lib/url-route.ts) 实时双向同步，支持浏览器刷新保留、前进/后退切换，并在无激活聊天会话的独立设置页自动以 `sessionKey=__global__` 连接 WebSocket 接收配置变更广播。用户气泡下方提供复制与悬浮时钟按钮展示发送时间，回复下方提供纯图标复制按钮与包含模型参数及发送/完成时间的「回答详情」图标按钮。运行中发送模式支持在「排队追问（`followUp`）」与「立即发送（`interrupt`）」之间切换并持久化到浏览器 `localStorage`（跨会话与刷新保留）；选择「立即发送」时服务端在保留排队追问的前提下先通过 RPC `abort` 中止当前生成并立刻启动新请求。停止时尝试清理待发送队列并取消活跃子 Agent 后把文字回填输入框。请求 ID 用来防止重试或双击造成重复提交。网页会为 `/login`、`/tree`、`/trust` 等 TUI 命令给出提示，兼容操作用设置页、工作台终端或对应的 Web 按钮完成。 [输入框](web/src/components/Composer.tsx) · [模式持久化](web/src/lib/streaming-send-mode.ts) · [斜杠命令](src/shared/prompt-invocations.ts) · [运行控制](src/server/session-runtime.ts)
- **多 Agent 角色预设与主从并行 Subagents（[`multi-agent.mjs`](extensions/multi-agent.mjs) / [`SubagentManager`](src/server/subagent-manager.ts)）**。支持双作用域 Markdown + YAML Frontmatter 角色发现与管理（全局 `<agent-dir>/agents/*.md`、项目 `.pi/agents/*.md`，同时只读兼容发现 `.agents/agents/*.md` 与 `.claude/agents/*.md`，内置 `researcher`、`coder`、`reviewer` 预设，支持工作台「配置中心 → Agent 角色」可视化配置工具权限、专属模型与思考档位）。主会话可用 `/agent <role> <task>`、`/team <task>` 或模型自主调用 `run_subagent` / `run_subagents` 派发并行子 Agent（每批最多 4 并发，独立 `--no-session` 临时进程，注入角色限定 `--tools`/`--model`/`--thinking` 与非递归约束，禁止在子 Agent 内嵌套 `run_subagent`/`ask_question`/`goal_mode`）。服务端先按 Pi 的项目信任策略和显式启动选项筛选项目角色，再决定同名覆盖；主进程提示词只接收启用角色的摘要，派发时重新核验。主进程停止或异常退出时取消队列和运行中的子 Agent，恢复前等待旧子进程退出。对话内嵌实时子 Agent 状态卡，支持单任务取消与在工作台独立页签查看流式思考与工具调用详情。 [角色存储](src/pi/agents-store.ts) · [子 Agent 管理器](src/server/subagent-manager.ts) · [配置面板](web/src/components/config/AgentsPanel.tsx)
- **Pi 扩展交互与结构化提问（`ask_question`）**。把 Pi 的 `select`、`confirm`、`input`、`editor` 映射到网页，并处理通知、状态、文本小组件、标题和输入框预填。内置扩展 [`ask-question.mjs`](extensions/ask-question.mjs) 为所有 Web 会话注册 `ask_question` 工具，通过专用前缀协议在输入框上方的非模态内联 `<dialog>` 停靠面板（[`AskQuestionDialog.tsx`](web/src/components/AskQuestionDialog.tsx)）中展示单选、多选、推荐标记与自由输入（不遮挡上方对话记录，且支持折叠收起），答案经校验回传给 Pi 并以问答摘要存于工具结果 `details.askQuestion`。不支持的交互请求会提示并取消，Pi 自定义 TUI 组件仍通过终端使用。 [Pi 扩展 UI 协议](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/rpc-extension-ui.md) · [网页请求处理](src/server/session-runtime.ts) · [交互界面](web/src/components/ExtensionDialogBanner.tsx)
- **从队列引导**。网页把可引导的追问和附件暂存在会话的服务进程里。Pi 发出 `agent_settled` 后依序逐条提交。点「引导」会用原生 `steer` 提交该条消息，Pi 在当前一批工具调用结束后收到。投递失败的消息可重试，也可连同队列中的其他文字和附件撤回到输入框。直接使用 RPC 追问的客户端仍由 Pi 管理其原生队列。Pi Studio 的追问队列随后台服务退出而清空。 [运行控制](src/server/session-runtime.ts) · [Pi RPC](https://docs.pi.dev/latest/rpc-commands#steer)
- **按发生顺序呈现过程**。在回答片段之间按实际时序放置可折叠的思考摘要和工具调用，当前步骤只有一处运行状态。长工具输出以 4 KiB 预览并可分页查看，服务端每次工具调用的缓冲上限为 256 KiB。回合结束后，在采集到足够数据时显示耗时、首字延迟和 Decode TPS。生成速率优先使用各次模型调用的解码时间，极短的解码片段可退回该次调用耗时，工具间隔独立于计算。 [回合聚合](src/server/turn-aggregator.ts) · [分段](web/src/lib/turn-sequence.ts) · [回合界面](web/src/components/TurnItem.tsx)
- **本轮模型参数**。回复末尾的输出速度详情归纳当前轮次 Pi 助手消息中的模型 ID、供应商和思考强度。同一轮使用多组参数时逐组展示。实时调用采集到匹配的模型配置时，还会显示上下文窗口和模型输出上限。重新打开历史会话时，在「回答详情」中显示 Pi 原生记录保存的字段。 [回合聚合](src/server/turn-aggregator.ts) · [回合界面](web/src/components/TurnItem.tsx)
- **Skill 调用显示**。从命令菜单选择，或在正文中键入当前会话能加载的 `/skill:名称`，可移除的技能标签会出现在输入位置，并随文字换行。草稿保留标签和正文的顺序。发送时把选定 Skill 写成开头的 `/skill:名称`，再将正文作为参数交给 Pi。实时对话与历史记录显示技能名和用户参数。技能内容仍由 Pi 加载并保存在原生会话。 [输入框](web/src/components/Composer.tsx) · [会话发送](src/server/session-runtime.ts) · [会话显示](src/shared/prompt-invocations.ts)
- **阅读、导航与外观**。Markdown 经 `marked.lexer` 和 `lowlight` 渲染为 Preact 节点。支持代码高亮、复制、换行、Markdown 源码与预览切换、表格、提示块与任务列表。对话刻度导航支持摘要和定位。桌面并排、平板抽屉和手机全屏工作台使用同一会话状态。支持简体中文和 English、青瓷等四套配色、浅色与深色及跟随系统、本机字体与字号。布局（首次访问右侧工作台默认收起，手动展开/收起状态记忆于浏览器）、外观和语言偏好存于浏览器。终端、代码高亮和英文词库按需加载。 [Markdown](web/src/lib/markdown.tsx) · [对话导航](web/src/components/ConversationRail.tsx) · [布局](web/src/lib/workspace-layout.ts) · [外观](web/src/lib/appearance.ts) · [语言](web/src/lib/i18n.ts)
- **快捷键与后台通知**。提供切换侧栏、工作台和终端、搜索、新建会话、设置、主题和快捷键速查。配对后可在「本地服务」授权后台通知。网页处于后台且仍有连接时，可接收任务完成、中断或出错提醒，并点击返回对应会话。 [快捷键](web/src/lib/shortcuts.ts) · [通知](web/src/lib/task-notification.ts)
- **使用指南**。侧栏入口在新标签页打开本地指南。中英文步骤配有可放大的示例项目截图，目录随阅读位置更新。指南共用工作台的外观和语言偏好，快捷键读取工作台的定义。页面与图片随包构建，由现有本地服务提供。 [侧栏](web/src/components/Sidebar.tsx) · [指南内容](web/src/guide/content.ts)

## 右侧工作台

- **概览、文件树、源码在线编辑、实时刷新、HTML 沙箱预览和最大化分栏**。概览展示项目目录和 Git 状态。目录树默认展示以 `.` 开头的隐藏目录与文件（仍过滤 `.git`、`node_modules`、`.DS_Store`、`.next`、`.turbo`、`.vite` 并永久拦截凭据文件），文件过滤栏旁提供一键显隐切换按钮（偏好持久化至 `pi-web-wb-show-hidden`），并在工作区变更与流式轮次结束时自动刷新已加载/展开的目录节点。按目录浏览并查看/编辑文本、Markdown 与 HTML 源码（`PUT /api/projects/:projectId/file`，强制固定根目录、路径越界、完整链路符号链接与同目录 `O_EXCL` 原子写校验，`auth.json`/`mcp-auth.json` 在读/轮询/写全链路永久 `403` 拦截，`models.json`/`mcp.json` 自动脱敏且在工作台保持只读以引导至「配置中心」编辑，带二进制拒写、512 KiB 上限与基于 `mtimeMs`/`size` 的 `409` 乐观并发保护）；查看与编辑 Markdown 源码自动启用软换行以消除横向滚动条，工具栏「保存」写盘后自动退出编辑态并恢复原预览/源码视图（`⌘S` / `Ctrl+S` 保存后继续编辑）。所有打开的文件页签均提供手动「刷新文件内容」按钮，并在页面可见时通过 2 秒轻量 `sinceMtimeMs`/`sinceSize` 轮询、窗口聚焦及流式轮次结束实时同步磁盘更新（保留未保存草稿）。打开项目 `.html` / `.htm` 文件时默认通过临时只读 Token（`POST /api/projects/:projectId/preview-session` + `/preview/:token/`）以不带 `allow-same-origin` 的隔离沙箱 `<iframe>` 实时渲染（可随时切换源码/编辑或「在浏览器中打开」）。工作台右上角支持一键最大化 / 还原分栏（`⌥⌘M` / `⇧⌘M`）。 [工作台](web/src/components/WorkbenchPane.tsx) · [文件定位](web/src/lib/answer-links.ts) · [工作区读写](src/server/workspace-inspector.ts)
- **文件树右键与操作菜单（显示、编辑、复制路径、添加到聊天）**。文件树中的目录与文件行在 macOS、Windows、Linux 上均支持右键菜单、行内 `···` 按钮及键盘导航：包含按系统显示的「在访达中打开 / 在资源管理器中显示」、编辑文件、复制完整路径、复制相对路径，以及「添加到聊天」（将 `@相对路径` 或跨目录绝对路径追加到对话输入框）。 [菜单入口](web/src/components/WorkbenchFileRow.tsx) · [本地操作](src/platform/fs-ui.ts) · [能力接口](src/server/http-server.ts)
- **对话与会话文件变更快照、连续审查视图、项目外预览/编辑与安全撤销**。内置 Pi 扩展 [`turn-file-tracker.mjs`](extensions/turn-file-tracker.mjs) 在 `tool_call` 写盘前（`edit` / `write`）与首次 Shell 调用（`bash` / `powershell`）时将改前快照（`openSync(O_NOFOLLOW)` 单描述符读取、捕获 POSIX 权限位，跳过符号链接及非常规文件）与预存脏文件哈希及 `headCommit` 基线写入会话私有临时目录（`PI_STUDIO_TURN_SNAPSHOT_DIR`，绝不污染 `~/.pi/agent/sessions/*.jsonl`），严格校验动态同步的 `authorized-roots.json` 固定根目录真实路径、`PI_STUDIO_RUN_EPOCH` 进程代次与符号链接逃逸，单文件上限 2 MiB、单会话缓存上限 16 MiB（空闲回收 `reclaimed` 期间保留于内存）。对于位于授权项目目录之外的文本、Markdown、HTML 或图片文件（例如对话链接或 `~/.agents/*`），工作台取消原先无条件拦截，通过 `GET/PUT /api/external-file` 与 `POST /api/external-preview-session` 支持直接在新标签页及「变更」面板中预览、软换行源码查看、在线编辑（带 `mtimeMs`/`size` 乐观并发保护）和隔离 HTML 沙箱预览，同时严格保留最小安全红线：永久 `403` 拦截 `auth.json`、`mcp-auth.json`、`.ssh/`、`.gnupg/`、`.aws/credentials|config`、`.kube/config`、`id_rsa*`/`id_ed25519*` 及 `*.pem`/`*.key`（含符号链接指向上述路径），并对 `models.json`、`mcp.json` 与 `.env*` 自动脱敏且保持只读。项目内外的 HTML 沙箱资源也会在服务端检查请求路径和解析后的路径，拒绝读取这些受保护的文件。项目内经 `write` / `edit` 修改仍走 `/diff` 与安全原子回滚。前端多目录判定按项目全部授权目录（`project.folders`）统一核算，新增或移除项目目录后实时刷新当前会话快照与工作台视图。服务端由纯 TypeScript Unified Diff 引擎 [`turn-diff.ts`](src/server/turn-diff.ts) 计算同轮及跨轮聚合后的净差异 `+N -M`（`sessionFileChanges` 并补齐经 `recordedAt` / `ctimeMs` 核验的历史 `write` 行数统计），**Git（含轮内 `git commit`、`git rm --cached`）与非 Git 目录**均可在工作台查看真实行号高亮 Diff。每轮底部采用默认折叠的单行变更摘要卡配一键「审查」按钮，右侧工作台「变更」页签支持「本会话 / Git 工作区」切换、文件类型徽标清单及上/下一个连续 Diff 审阅（对应 `GET /api/sessions/:key/session-diff` 与 `GET /api/sessions/:key/turns/:turnId/diff`），工作台关闭时宽屏右上角提供可隐藏的悬浮「概览」迷你卡（记住显隐偏好）；回滚接口 `POST /api/sessions/:key/turns/:turnId/revert` 对 `write`/`edit` 修改支持严格选择器校验、会话级写互斥保护、两阶段预检与保留 POSIX 权限位的同目录原子写回（含 `afterHash` 冲突检测，`409` 拒绝外部后续修改；纯 `bash`/`powershell` Git 推断改动与多轮压缩歧义场景仅作只读审查 `revertible: false`，压缩后按 `toolCallIds` 严格 `1:1` 重建轮次映射）。 [本轮修改卡片](web/src/components/TurnFiles.tsx) · [悬浮概览卡片](web/src/components/SessionOverviewCard.tsx) · [快照存储](src/server/turn-file-store.ts) · [Git 工作区读取](src/server/workspace-inspector.ts)
- **Pi CLI 版本检测与托管版一键切换**。当系统 `PATH` 中的 Pi 低于参考基线 `1.8.0` 时，`piw setup`、`piw status` 与「配置中心 → 本地服务」均显示升级提示（含绕过内网 npm 镜像的 `--registry=https://registry.npmjs.org` 指引），支持通过 `piw setup --managed && piw restart` 或页面内 `POST /api/service/install-managed-pi` 下载并切换到 SHA-256 校验通过的官方独立 `1.8.0` 发布包。 [安装包下载](src/pi/install.ts) · [本地服务面板](web/src/components/config/StudioPanels.tsx)
- **全屏图片灯箱预览（`ImageLightbox`）**。对话中已发送的用户图片、输入框待发送缩略图、AI 生成图片与工作台图片预览统一在原生 Top-Layer `<dialog>` 中打开，支持 `25%–500%` 滚轮/按钮缩放、`1:1` 原图与适应窗口切换、平移拖拽、同组左右切换、Safari 同步剪贴板复制、原图下载与跳回工作台定位。 [图片灯箱](web/src/components/ImageLightbox.tsx) · [辅助工具](web/src/lib/image-lightbox.ts)
- **公开网页阅读器**。链接可在工作台标签页打开，支持历史前进后退、刷新、页内链接和在浏览器打开。后端获取公开 `http` 或 `https` 页面并抽取正文，呈现标题、段落、列表、表格、链接和代码块等结构。页面数据以文本和结构化节点返回。登录、表单和依赖网页脚本的交互通过原浏览器完成。阅读器独立于「网页工具」开关，适用的地址和请求限制在下文说明。 [网页预览服务](src/server/web-page-preview.ts) · [网页阅读器](web/src/components/WorkbenchPagePreview.tsx)
- **会话同步控制台**。终端页可显示同一会话的消息、斜杠命令和工具日志，输入仍进入当前 Pi RPC 会话。控制台保留各会话尚未发送的输入。 [终端界面](web/src/components/TerminalPanel.tsx)
- **交互 Shell 和 Pi TUI**。通过统一 PTY 层（`@lydell/node-pty`，macOS 和 Linux 可回退到 `python3`）和 `@xterm/xterm` 承载项目 Shell，Windows 上依次选用 `pwsh`、`powershell`、Git Bash、`cmd`，支持调整尺寸和 64 KiB 输出回放。空闲会话可以从 Web 移交给 Pi TUI，退出或归还后，工作台重建 RPC 进程并读取同一原生会话。PTY 与会话按项目及工作目录复用或切换。工作台内停靠、拖出、最小化和悬浮缩放均可保留当前连接。 [PTY 管理](src/server/terminal-manager.ts) · [会话交接](src/server/session-runtime.ts) · [终端界面](web/src/components/TerminalPanel.tsx)

## 模型、Provider 认证与额度

- **模型管理和会话选择**。在「配置中心 → 模型目录」按 Provider 浏览、搜索和筛选，管理常用模型及默认 Provider、默认模型和默认思考强度。常用列表与 Pi `settings.json` 的 `enabledModels` 同步。会话底部选择器显示模型、思考档位和上下文窗口，可以切换当前会话模型与思考档位。自定义上下文大小以模型覆写写入 `models.json`，可恢复默认值；`getAvailableModelsSnapshot()` 会比对 `models.json`/`auth.json`/`settings.json` 的磁盘指纹，确保外部改完配置后无需重启即可拿到最新模型目录。 [模型范围](src/shared/model-scope.ts) · [设置写入](src/pi/settings-store.ts) · [模型界面](web/src/components/config/ModelAuthPanels.tsx)
- **Provider 登录、自定义端点与磁盘配置实时热更新**。配置中心通过官方 `pi auth` 检测凭据、登录及退出。凭据由 Pi 保存，接口对认证状态和模型信息裁剪敏感字段。自定义端点写入原生 `models.json`（表单与 Schema 校验 JSON 双视图切换）。后端 [`ConfigWatcher`](src/server/config-watcher.ts) 跨平台监听全局 `<agent-dir>`、`~/.agents/*`、`~/.claude/agents` 及已登记项目 `.pi/`、`.agents/`、`.claude/` 中的配置资源。Skill 目录递归监听，支持 Linux 下已有嵌套定义的修改、原子保存与新建 Skill。 Windows 通过定期读取项目配置的文件元数据检测变更，避免配置监听阻碍项目目录移动。外部 AI 助手或终端修改配置文件后，服务端自动失效 Auth/Quota/生图缓存、重载空闲会话（并将忙碌会话标记待闲置重载），并通过 WebSocket `config_updated` 广播实时刷新配置中心各面板与模型列表；当用户存在未保存草稿时通过冲突横幅保护草稿不丢。 [认证桥](src/pi/provider-auth.ts) · [文件监听器](src/server/config-watcher.ts) · [自动刷新 Hook](web/src/components/config/useConfigAutoRefresh.tsx) · [配置刷新](src/server/runtime-manager.ts)

## 全量配置控制面与生态管理 (Pi `1.8.0` 基线)

- **全屏配置中心与上下文作用域栏**。工作台用全屏保留状态视图 [`ConfigWorkspace`](web/src/components/config/ConfigWorkspace.tsx) 替代设置弹窗（对话草稿与滚动位置保持挂载不丢失），右侧顶栏提供固定位置的三态作用域槽（浏览器偏好 / 全局 Pi 配置 / `[全局 ~/.pi | 当前项目]` 双作用域切换）。 [配置路由](src/server/config-routes.ts) · [前端配置 API](web/src/lib/config-api.ts)
- **Schema 校验与敏感字段脱敏**。随包内置 Pi `1.8.0` 的 5 套 JSON Schema（`schemas/pi-1.8.0/*.schema.json`），优先加载已连接 Pi 安装目录下的原生 Schema。结构化表单采用局部校验并保留磁盘未知新字段；源码 JSON 模式在 Pi 版本高于内置基线时将未知字段降级为可确认警告。所有凭据字段（`auth.json`、`mcp-auth.json`）永久 `403` 禁止浏览器读写，且 `models.json` 与 `mcp.json`（含格式错误时的原始文本预览）均自动脱敏为 `__PI_STUDIO_REDACTED__`，保存时按占位符原位回填磁盘密文。 [Schema 校验器](src/pi/schema-validator.ts) · [脱敏与回填](src/pi/config-redaction.ts) · [双作用域存储](src/pi/config-store.ts)
- **双作用域核心参数与上下文文件链**。管理全局与项目 `.pi/settings.json` 的深层合并字段（`defaultTools`、`codemode`、`compaction`、`branchSummary`、`retry`、`transport`、`httpProxy`、超时及消息队列），标注来源并支持一键恢复继承全局。枚举并编辑 `~/.pi/agent` → Git 祖先目录链 → 当前目录的 `AGENTS.override.md`/`AGENTS.md`/`CLAUDE.md` 与 `SYSTEM.md`/`APPEND_SYSTEM.md`（对全局 `~/.pi/agent/*` 允许在 `$HOME` 内安全白名单 `.md` 符号链接并原子写入目标文件且保留软链本身，项目/祖先目录严格禁止软链逃逸）。 [上下文管理](src/pi/context-files.ts) · [路径守卫](src/pi/path-guard.ts) · [核心参数面板](web/src/components/config/CoreSettingsPanel.tsx)
- **项目信任可视化审计**。读取与锁保护写入 `<agent-dir>/trust.json`，展示 `.pi/*`（含符号链接风险）、`.agents/skills` 以及 `.agents/agents`、`.claude/agents` 的脱敏内容和风险标签（`executable_extension`、`project_mcp`、`local_command`、`shell_prefix`、`skill_instructions`、`agent_instructions`、`symlink_target`）；支持明确信任、拒绝信任、「恢复继承」（点击前预览父目录继承或 `defaultProjectTrust` 回退结果），并可修改全局 `defaultProjectTrust`（`ask` / `always` / `never`）。 [信任审计](src/pi/trust-store.ts) · [信任面板](web/src/components/config/TrustPanel.tsx)
- **包管理与资源筛选矩阵**。通过互斥锁串行化的官方 CLI 桥运行 `pi install` / `remove` / `update`（支持全局与项目 `-l`），开关 `builtin:mcp`、`builtin:codemode`、`builtin:tool-search`、`builtin:llama.cpp`，配置包内 `extensions` / `skills` / `prompts` / `themes` 过滤矩阵，并可检索 npm `keywords:pi-package` 市场（`--offline` 自动门控）及展开第三方 Agent 接入预设。 [CLI 桥](src/pi/cli-bridge.ts) · [包管理](src/pi/package-manager.ts) · [包市场](src/pi/package-registry.ts)
- **通用 MCP 控制中心与六端一键迁移**。统一管理全局/项目 `mcp.json`、`autoEnableCodemode` 与暴露模式（`codemode`/`deferred`/`direct`/`codemode-deferred`/`hidden`）。支持单服务隔离探测（将选中条目连同真实凭据写入独立 `0o700` 临时 `--agent-dir` 调用 `pi mcp list --json`，不拉起其他本地 MCP）、`pi mcp login`/`logout` 交互式 OAuth、`mcp.log` 查看与「网页工具」预设折叠入口。迁移扫描器覆盖 Claude Desktop、Claude Code（含 `projects`）、Cursor、VS Code、Codex `config.toml` 与 OpenCode，兼容 Pi `1.8.0` 的 `command`/`args` 拆分与 `${ENV_VAR}` 密钥占位转换（含 `Bearer ` 前缀保留），并强制默认写入 `enabled: false`。 [MCP 管理](src/pi/mcp-manager.ts) · [MCP 导入器](src/pi/mcp-importer.ts)
- **Skills、Agent 角色、提示词模板与 TUI 高级配置**。采用视口定高双栏工作台（左右独立滚动，全面统一品牌化 `Select` 下拉组件）：多来源发现、搜索与过滤 `agents/*.md` 角色预设、`SKILL.md`（支持只读 Skill 默认 Markdown 渲染阅读视图、Frontmatter 规范校验、[`frontmatter.ts`](src/pi/frontmatter.ts) 多行 YAML 块标量 `|`/`>` 解析与同名遮蔽标记）、`prompts/*.md` 斜杠模板（含空白态起步卡片、变量胶囊与 `$1`/`$@`/`${1:-default}` 实时沙箱预览），以及 `shellPath`/`tuiMode`/`terminal`/`markdown`、`keybindings.json` Schema 编辑器和全局/项目双栏 `themes/*.json` 编辑器。 [角色存储](src/pi/agents-store.ts) · [Frontmatter 解析](src/pi/frontmatter.ts) · [Skills 存储](src/pi/skills-store.ts) · [提示模板存储](src/pi/prompts-store.ts) · [TUI 配置](src/pi/tui-config-store.ts)
- **Provider 额度和用量看板**。顶栏、弹窗和认证页汇总可用额度、剩余比例、重置时间、余额或本机今日及 7 天 Token 用量。现有在线适配包含 OpenAI/Codex、Antigravity、Qoder、Kimi Coding、MiniMax 海内外、Z.ai/智谱 Coding、OpenRouter 和 DeepSeek。查询结果按 Provider 权限及缓存状态展示。服务端根据代理环境、macOS 系统代理或 Windows 系统代理（注册表 Internet Settings）解析额度请求，并限制各供应商请求目标。 [额度适配](src/pi/provider-quota.ts) · [本机用量](src/pi/local-usage.ts) · [代理解析](src/pi/net-proxy.ts) · [额度界面](web/src/components/QuotaPopover.tsx)
- **不同额度来源**。OpenAI OAuth 额度可复用本机 Codex 订阅，包含周期、余额和可用重置卡，并去重重复卡片。在线不可用时可回退到本机 Codex 会话的最近额度记录。Antigravity 的展示来自扩展额度命令，优先展示 Gemini 周额度和 5 小时窗口。Qoder 通过官方 CLI 已登录账号的查询协议读取 Credits、适用的资源包和用量明细入口。其他 Provider 根据可用接口或本地用量展示。 [额度适配](src/pi/provider-quota.ts) · [Qoder Credits](src/pi/qoder-quota.ts)

- **配置界面交互**。设置页共享标题与正文的宽度及边距。角色页在窄屏将列表和表单纵向排列。统一的 [Select 组件](web/src/components/Select.tsx) 只在浏览器中呈现选项和触发回调。角色保存继续由配置 API 按全局或项目作用域处理，内置角色保存为同名覆写。

## 随包提供的 Pi 扩展和按需接入

| 扩展或适配 | 加载位置与用途 |
| --- | --- |
| [`agent-setup.js`](extensions/agent-setup.js) | 仅在 Web 发起第三方账号连接或检查时，显式载入临时 `--no-session` Pi RPC 子进程。调用该扩展注册的认证流程并读取模型目录，专用结果管道仅回传状态与模型信息。 |
| [`antigravity-policy.mjs`](extensions/antigravity-policy.mjs) | 正常 Web 会话显式载入，过滤 Antigravity 模型，并在已加载对应 Provider 时设置会话级普通审批。后端也在发请求前检查策略。 |
| [`ask-question.mjs`](extensions/ask-question.mjs) | 所有 Web 会话（含 `--offline`）显式载入，注册 `ask_question` 工具，在 Web 端以输入框上方非模态单选/多选/自由输入面板收集用户决策并返回结构化结果（终端 TUI 模式自动退回连续选择提示）。 |
| [`goal-mode.mjs`](extensions/goal-mode.mjs) | 所有 Web 会话（含 `--offline`）显式载入，注册 `/goal` 命令及 `goal_complete`/`goal_blocked` 工具；通过 `pi.appendEntry` 持久化目标状态，在 `agent_end` 自动触发下一轮续跑（默认上限 20 轮，随时可点 UI「停止目标」或中断中止）。 |
| [`grill-me.mjs`](extensions/grill-me.mjs) | 所有 Web 会话（含 `--offline`）显式载入，注册 `/grill-me` 扩展命令并在 `before_agent_start` 注入深度需求访谈指令，引导 Agent 逐分支每次一题、先调研代码再优先用 `ask_question` 向用户确认方案。 |
| [`session-export.mjs`](extensions/session-export.mjs) | 所有 Web 会话（含 `--offline`）显式载入，注册 `/export` 命令：支持只读 AI 梳理跨 Agent 交接摘要（带接力前缀与严格密钥脱敏），也支持 `--raw` 零 Token 直接导出脱敏原始 Markdown 对话记录（配合 [export 模块](src/pi/session-export.ts)）。 |
| [`multi-agent.mjs`](extensions/multi-agent.mjs) | 所有 Web 会话（含 `--offline`）显式载入，注册 `/agent`、`/team` 命令与 `run_subagent`/`run_subagents` 工具，并在 `before_agent_start` 注入可用角色摘要；通过专用 UI 协议交由宿主 [`SubagentManager`](src/server/subagent-manager.ts) 并行运行最多 4 个独立 `--no-session` 子 Agent。 |
| [`project-session-scope.mjs`](extensions/project-session-scope.mjs) | 所有 Web 会话（含 `--offline`）显式载入，读取 `PI_STUDIO_PROJECT_ID` 并在 `session_start` 写入 Pi 原生 `custom` 条目（`pi-studio:project`），用于多项目共享目录场景下的会话归属隔离（不影响模型上下文与 CLI `pi` TUI）。 |
| [`turn-file-tracker.mjs`](extensions/turn-file-tracker.mjs) | 所有 Web 会话（含 `--offline`）显式载入，读取动态同步的 `authorized-roots.json` 固定根目录真实路径，在 `tool_call` 写盘前通过 `openSync(O_NOFOLLOW)` 单描述符读取 `write`/`edit` 改前快照与 POSIX 权限位（跳过符号链接/非常规文件），并在首次 `bash`/`powershell` 时记录 Git 工作区脏文件基线与 `headCommit`（加盖 `PI_STUDIO_RUN_EPOCH` 进程代次，仅写本机私有临时目录，不写入会话 JSONL）。 |
| [`qoder/index.js`](extensions/qoder/index.js) 与辅助模块 | 用户接入后同步到 `<agent-dir>/extensions/pi-studio-qoder/`，同一配置下的命令行和 Web 都可加载 `qoder-acp` Provider。`cli.mjs` 负责 CLI 查找与登录，`acp.mjs` 负责协议、模型与权限选项，`web-tools.mjs` 和 `filtered-web-mcp.mjs` 负责受限的网页工具转接。 |
| [`image-generation.js`](extensions/image-generation.js) | 正常 Web 会话显式载入，注册 `generate_image`、`/generate-image` 及内部取消命令 `/cancel-image`，回传进度与结果。打开生图设置时，临时 Pi 运行同一脚本的模型目录探测模式。 |
| [`codex-image.mjs`](extensions/codex-image.mjs) 与 [`image-mcp.mjs`](extensions/image-mcp.mjs) | 生图扩展的两个辅助模块。前者对接本机 Codex App Server，后者为支持 HTTP MCP 的 Qoder ACP 会话提供受限的本机生图入口。 |
| [`pi-web-access` 和 Playwright MCP](extensions/qoder/web-tools.mjs) | 用户启用网页工具后安装和配置。由 Pi 原生 MCP 接入，同一 Pi 配置下的 CLI 可使用，Qoder 通过独立的 ACP 转接使用同一套受管工具。 |

### Antigravity ACP

「设置 → 第三方 Agent」可复用已检测到的 `pi-antigravity-acp-provider`，缺失时由 Pi 安装固定的 npm 版本 `0.1.23`。授权使用扩展的登录流程，选型以返回的可用模型为准。Pi Studio 的 Web 模型列表和发送前校验仅接受 Gemini 及其 Gemini 思考变体。扩展以当前 Pi 进程的普通审批模式运行，策略未就绪时会拒绝发送该 Provider 的聊天请求。Web 拦截直接执行 ACP 安装、资格设置和权限升级相关子命令。网页 MCP 工具通过该 Provider 对 Pi 原生 MCP 的支持接入。 [接入流程](src/pi/third-party-agents.ts) · [模型与审批策略](extensions/antigravity-policy.mjs) · [会话检查](src/server/session-runtime.ts) · [上游 Pi 扩展](https://github.com/zacbemis/pi-antigravity-acp-provider)

### Qoder 国际版 ACP

Pi Studio 查找并复用本机官方 Qoder CLI。缺失时安装 `@qoder-ai/qodercli@1.1.102` 到 `<agent-dir>/pi-studio/qoder-cli/`，同时把 Pi Provider 适配复制到 Pi 扩展目录。Qoder 自己管理授权和 Credits。Pi 保存供该适配识别的登录标记。 [接入流程](src/pi/third-party-agents.ts) · [CLI 查找和登录](extensions/qoder/cli.mjs) · [Qoder ACP 文档](https://docs.qoder.com/zh/cli/acp)

对话每轮在项目目录启动 Qoder ACP 会话，转交本轮请求及最多约 64,000 字符的近期用户与助手文字。图片附件取决于 ACP 握手声明。Qoder 运行自己的 Agent 和工具循环，Pi Studio 把流式文字、思考和工具审批接回界面。模型列表与选型由 Qoder 返回，历史在 Pi 延续。若要查看 Qoder 在工作区完成的写入，可用「工作台 → 变更」。 [Qoder Provider](extensions/qoder/index.js) · [ACP 客户端](extensions/qoder/acp.mjs)

### 网页工具与浏览器模式

- **安装与共享**。启用前检查 Node.js `22.19+` 和 Pi 原生 MCP。首次启用安装 `pi-web-access@0.48.0` 与 `@playwright/mcp@0.0.86` 至 `<agent-dir>/pi-studio/web-tools/`。通过临时 Pi 配置验证工具后，更新共享的 `<agent-dir>/mcp.json` 中 `pi-studio-web` 和 `pi-studio-browser` 两项。只管理匹配的受管条目，遇到同名自定义配置会提示冲突。停用时禁用这两项，已下载组件可以再次使用。仍在工作的 Web 会话在空闲后刷新。 [安装和配置](src/pi/web-tools.ts) · [Pi MCP](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/mcp.md)
- **公开搜索与正文抓取**。为 Agent 提供 `web_search` 和 `fetch_content`。搜索优先走 Exa，在指定失败情况下回退到 DuckDuckGo，抓取走 HTTP。默认把用途限定在检索，关闭浏览器 Cookie 读取等额外能力。 [受管搜索配置](src/pi/web-tools.ts) · [MCP 工具配置](extensions/qoder/web-tools.mjs)
- **现有 Chrome 与隔离 Chromium**。新启用默认选择现有 Google Chrome，安装 Playwright 官方扩展后授权指定标签页，可沿用这些已授权标签页的登录状态。选择独立 Chromium 时另行下载浏览器，按隔离、无头模式启动。公开导航、页面快照、点击、填写、键盘、标签页和截图等通过受管工具集提供。 [MCP 工具配置](extensions/qoder/web-tools.mjs) · [Playwright 浏览器扩展](https://playwright.dev/mcp/configuration/browser-extension#connect-via-browser-extension)
- **Qoder MCP 转接**。Qoder 开启新的 ACP 会话时，读取 Pi 配置中的两项受管网页工具。转接器只转发配置定义的工具与请求，受管条目停用后续会话就不再使用它。 [受管工具转接](extensions/qoder/web-tools.mjs) · [MCP 过滤器](extensions/qoder/filtered-web-mcp.mjs)

### 图片生成

文字模型可在普通对话中调用 `generate_image`。点生图按钮、在命令菜单中选择生图，或在开头键入 `/generate-image`，都会在输入位置插入可移除的「生成图片」标签。可在同一行继续输入描述。直接发送时，由扩展生成图片，右侧气泡显示标签与描述，当前轮次接收状态与结果。与 Skill 同时选用时，Pi 先展开 Skill，收到生图指令的 Agent 使用 `generate_image`。默认「自动」优先使用 Pi 已可用的生图模型，并优先选择可用的 `openrouter/google/gemini-2.5-flash-image`。没有可用的 Pi 生图模型时使用已登录、报告支持生图的本机 Codex。用户可选择特定来源或停用。 [模型探测和设置](src/pi/image-generation.ts) · [生图工具与命令](extensions/image-generation.js)

选中 Codex 时，在临时目录为单次生成启动已安装的 `codex app-server`，用其现有认证与内置生图能力，完成后关闭进程。初始化阶段发生断线或超时，可在提交生图前重连一次。提交后若断线，会提示连接中断，避免重复计费。会读取直接回传的图片，或从 Codex 的 `generated_images` 目录取得返回的文件。生图额度、登录状态和已确认的内容审核拦截有独立提示。服务确认拦截但缺少具体触发原因时，工具如实报告，该次调用到此结束。请求由实际 Provider 计量、执行和审核。 [Codex 适配](extensions/codex-image.mjs) · [Codex App Server](https://learn.chatgpt.com/docs/app-server)

「Qoder · ImageGen」在检测到已登录的 Qoder CLI 1.1.74 或更新版本时可手动选择。检测使用官方 ACP 初始化，读取版本和登录状态。请求生图时才在临时目录启动官方 CLI 的非交互模式，将工具集限定为 `ImageGen`，沿用本机 Qoder 登录和 Credits。完成后读取结构化工具结果指定的临时文件并清理进程和临时目录。选择记录与其他生图来源共用 `<agent-dir>/pi-studio/image-generation.json`。 [Qoder 生图适配](extensions/qoder/image.mjs) · [Qoder CLI 脚本模式](https://docs.qoder.com/cli/run-in-scripts)

成功后将 PNG、JPEG 或 WebP 写入当前会话工作目录的 `.pi-studio-images/`。文件树会显示项目根目录下的生图目录。会话记录保留相对路径，图片卡片提供预览和下载，回答中使用行内代码标记的生成文件地址也可以点击。工作台预览栏可复制完整路径。Qoder 在声明支持 HTTP MCP，且 Pi 会话启用了该工具时，可以通过仅在本机开放的临时 MCP 调用同一个生成器。 [生图保存和回传](extensions/image-generation.js) · [图片 MCP](extensions/image-mcp.mjs) · [会话中的图片](web/src/components/TurnItem.tsx)

## 本机数据、权限与网络边界

| 位置 | 内容 |
| --- | --- |
| `<state-dir>` | 守护进程状态、启动锁、控制令牌、日志、`projects.json`（项目登记、已移除目录记录及 `sessionOwners` 会话归属索引）和托管 Pi。通过 `PI_WEB_STATE_DIR` 指定。 |
| `os.tmpdir()/pi-studio-snap-*` | 每个活跃 Web 会话的私有写前文件快照临时目录，随会话关闭自动清理，绝不写入 Pi 原生 `.jsonl`。 |
| `<agent-dir>` 与会话目录 | Pi 的认证、模型与设置、MCP、用户扩展及原生会话。Pi Studio 在对应操作触发后同步配置、安装扩展或移动原生会话文件。通过 `--agent-dir` 或 `PI_CODING_AGENT_DIR` 选择 Pi 配置目录。 |
| `<agent-dir>/pi-studio/` | 本机托管的 Qoder CLI、网页工具版本目录及 `image-generation.json` 生图选择。 |
| 工作目录 | 由所选 Agent 和实际工具写入项目。生图文件放在 `.pi-studio-images/`。 |
| 浏览器和厂商配置 | 浏览器保存外观、布局、通知等偏好，对话文字草稿与待发送的 Diff 批注使用当前标签页 sessionStorage，图片附件留在内存。Chrome、Qoder 和 Codex 沿用各自已有的认证和存储。 |

默认与终端中的 Pi 共享配置。若希望让工作台使用另一套模型、会话和扩展，可用 `--agent-dir` 选择独立的 Pi 配置目录。给该工作台指定不同的 `PI_WEB_STATE_DIR` 也会单独保存项目登记，并启动使用该配置的服务。

- **本地服务认证**。HTTP 与 WebSocket 仅绑定 `127.0.0.1`，检查 `Host` 和 `Origin`。CLI 通过本机 `control.token` 与守护进程交接。浏览器用 60 秒单次配对码换取 `HttpOnly; SameSite=Strict` Cookie，写入接口校验 `x-pi-web-csrf`。前端依赖随静态产物分发，`script-src 'self'` 限制脚本来源，Markdown 链接限制协议。 [本地认证](src/server/auth.ts) · [HTTP 接口](src/server/http-server.ts) · [安全约定](AGENTS.md)
- **Pi 项目信任**。工作台会读取 Pi 的信任状态并提示受影响的项目资源，由 Pi 执行信任判断。只有在调用者显式设置时才转发 `--approve` 或 `--no-approve`。连接本地 Shell 或模型工具后，仍按本机用户、Pi 与 Provider 自身的权限工作。 [Pi 项目信任](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/security.md) · [信任检查](src/pi/discovery.ts)
- **网络活动和离线选项**。选择的模型、授权、安装、更新、额度查询和公开网页功能会向各自服务发请求。公开网页阅读器只接收支持的文本或 HTML，检查公共地址、重定向、体积和超时。`--offline` 会转交给 Pi，并关闭 Pi Studio 的在线额度查询、第三方接入、网页工具启用、网页阅读器和生图入口。已有工具及交互 Shell 的网络权限取决于运行环境。 [网页请求限制](src/server/web-page-preview.ts) · [Pi CLI 离线选项](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/cli.md) · [Web 服务](src/server/http-server.ts)

用户操作入口见 [README](README.md)，模块职责与协议细节见 [架构说明](ARCHITECTURE.md)。
