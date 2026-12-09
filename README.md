<h1 align="center">Pi Studio</h1>

<p align="center">
  <strong>给 Pi CLI 加上本地浏览器工作台</strong><br>
  对话、项目与会话管理、文件和 Git 差异、交互终端<br>
  从终端运行 <code>piw</code>
</p>

<p align="center">
  <a href="README.md"><strong>简体中文</strong></a> ·
  <a href="README.en.md">English</a> ·
  <a href="https://github.com/LovelyYuumi/pi-web/releases">Releases</a> ·
  <a href="https://github.com/LovelyYuumi/pi-web/actions/workflows/ci.yml">CI</a> ·
  <a href="LICENSE">MIT</a>
</p>

![Pi Studio 插图。Pi CLI 终端旁是带项目列表、对话和文件预览的本地工作台。](docs/images/pi-studio-workbench.jpg)

## Pi Studio 做了什么

Pi 继续负责 Agent 循环、模型调用、工具运行、上下文管理和原生 JSONL 会话。Pi Studio 通过官方 `pi --mode rpc` 驱动 Pi，把对话、会话历史和项目文件放进本机浏览器。你已配置的模型、账号、技能、扩展与会话可以继续使用。想直接使用 Pi 时，照常运行 `pi`。 [Pi RPC 文档](https://github.com/earendil-works/pi/blob/v1.8.0/packages/coding-agent/docs/rpc.md)

工作台带来的常驻开销是一个本地 Node.js 守护进程和浏览器界面。会话按需启动 Pi RPC 子进程，空闲进程默认 15 分钟后回收。正常 Web 会话还会加载随包提供的生图和 Antigravity 策略扩展。界面采用「安静的仪器」v3 设计系统（4 套建筑调色板 × 浅/深双色与 3 档密度、空会话居中英雄态与平滑停靠、彩色微条形图与垂直时间线「工作轨迹」、5 槽位精简顶栏与窄屏覆盖式工作台抽屉）；全屏**配置中心**（`⌘,`）统一管理 Pi 的全局与项目配置、项目信任审计、`AGENTS.md` 上下文链、Pi 包与 `builtin:*` 能力开关、通用 MCP 控制中心（含多工具一键导入与单服测试）、Skill、提示词模板、快捷键与主题；`⌘K` 提供覆盖会话、项目、文件（基于增量索引）、命令与操作的全局命令面板（`⇧⌘F` 聚焦侧栏筛选），工作台还内置一等 Git Worktree 隔离会话、Hunk 块级暂存与 AI 提交/Push/PR 交付、两阶段原子联合 Checkpoint 回退以及支持独立任务和项目任务的本地调度。浏览器连接与当前平台的桌面驱动随安装包就绪。

- **定时任务**。从侧栏安排日报、提醒或项目例行工作，可为每项任务选择模型和思考强度，设置一次、每小时整点、每天、工作日、每周或自定义 Cron，并在独立的运行记录页查看结果。本机服务保持运行时，关闭浏览器也可以继续执行。
- **无项目会话**。新建会话时，在输入框上方选择「不绑定项目」。这些会话在侧栏单独显示，终端与文件预览使用 Pi Studio 管理的工作目录。
- **项目与文件**。项目栏可一键展开或收起。外部文件在工作台预览中可复制完整路径或在访达等系统文件管理器中显示。Qoder 直接修改的项目文件会记录到会话变更摘要。

| 使用方式 | 会加载或安装什么 |
| --- | --- |
| 打开工作台 | 本地服务、浏览器界面和按需启动的 Pi 进程 |
| 打开交互 Shell 或接管为 Pi TUI | 可选依赖 `@lydell/node-pty`（macOS 和 Linux 缺失时回退 `python3` PTY 桥）以及 Shell 或 Pi TUI |
| 浏览器与 Computer Use | 默认启用现有 Chrome 的扩展连接和当前平台的 Cua Driver；公开搜索与抓取可单独安装 |
| 接入第三方 Agent | Qoder 或 Antigravity 对应的 CLI、Pi 扩展和厂商授权 |
| 发起生图 | 已选生图 Provider。选择 Codex 或 Qoder 时临时启动对应的本机 CLI |

**[Pi CLI 扩展与改造清单](PI-INTEGRATION.md)** 逐项记录原生能力、Pi Studio 新增行为、启用条件、依赖、配置写入和数据位置。本文说明当前仓库里的使用方式，安装某个 Release 时请查对应版本的功能。 [更新日志](CHANGELOG.md)

## 快速开始

需要 **Node.js 20.11+** 和 npm。集成以 **Pi CLI 1.8.0** 为参考，并会紧跟 Pi 的新正式版。Pi Studio 优先复用可用的 Pi 1.x，缺失时下载并校验官方 Pi 1.8.0 发布包，安装到自己的状态目录。支持 macOS、Linux 和 Windows：实机验证环境为 macOS，Linux 和 Windows 由 CI 三系统矩阵覆盖。交互终端和交互式认证使用可选依赖 `@lydell/node-pty`（含 Windows ConPTY，无需 Python）；macOS 和 Linux 上它不可用时回退到 `python3`，都不可用时终端入口会说明原因，对话和工作台不受影响。

### 安装

**用安装脚本**。macOS 和 Linux 需要 `curl`、`tar`、Node.js 和 npm。脚本优先安装提供 `piw` 的 GitHub Release 安装包，否则从源码构建。安装后会检查 Pi。

```sh
curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.sh | bash
```

**Windows**。需要 Node.js 和 npm，在 PowerShell 中运行：

```powershell
irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.ps1 | iex
```

**从 Release 手动安装**。下载提供 `piw` 的 `pi-web-*.tgz`，用实际文件名替换下方的 `pi-web-X.Y.Z.tgz`。 [GitHub Releases](https://github.com/LovelyYuumi/pi-web/releases)

```sh
npm install -g ./pi-web-X.Y.Z.tgz
piw setup
```

**从源码安装**。需要 Git。

```sh
git clone https://github.com/LovelyYuumi/pi-web.git
cd pi-web
npm ci
npm run build
npm link
```

Pi Studio 的终端命令是 `piw`，仓库和 npm 包名是 `pi-web`。新版也提供 `pi-web` 兼容入口。早期发行包使用 `pi-web`，用 `npm link` 安装过源码的用户可在重新构建后再次执行 `npm link`，生成 `piw`。

### 打开项目

```sh
cd /path/to/your-project
piw
```

`piw` 会启动或复用本地服务，默认优先使用 `http://127.0.0.1:4721`，然后用系统浏览器打开工作台。也可以传入指定目录。正常启动会自动连接。若要换个浏览器打开，运行 `piw --no-open`，在 60 秒内打开终端中的一次性链接。

```sh
piw /path/to/another-project
piw --no-open
piw status
```

若已从 Pi Studio 移除当前项目，直接运行 `piw` 会打开工作台并尊重移除记录。需要加回时，可用左侧「添加项目」或在该目录运行 `piw .`。移除项目登记和管理会话文件是两项独立操作。

## 日常使用

从侧栏底部打开「使用指南」，即可查看快速开始、对话与 Skill、图片生成、工作台和快捷键。指南配有可放大的实际界面截图，随 Pi Studio 一起安装并可离线阅读。右上角可切换简体中文或 English，语言偏好与工作台同步。

- **项目、隔离 Worktree 与会话管理**。一个项目可关联多个本地目录并指定默认目录；原生目录选择器支持多选添加，设为默认主目录后自动置顶。通过内置 [`project-session-scope.mjs`](extensions/project-session-scope.mjs) 实现严格的项目级会话归属隔离，共享目录的新建或已有项目之间不会互相继承或串号历史会话。完整 Git 仓库项目支持一键创建**一等 Git Worktree 隔离并行会话**（独立分支、严格隔离工作目录/授权根/工作台文件树/Git/终端/子 Agent、`.pi/worktree-setup.sh` SHA-256 单次授权、单一路径保守回流、安全清理与启动孤儿巡检）。侧栏支持「全部 / 进行中 / 未读 / 已置顶」筛选、会话置顶与多标签页同步未读提示；会话行「···」可加载、卸载、复制、归档或删除，并配有独立「已归档的会话」工作区视图。
- **对话、规划、审查、权限与分支树**。输入框支持 `↑`/`↓` 历史 Prompt 连续回溯、附图、工作台文件拖拽引用 `@相对路径`、带脱敏预览弹窗的外部纯文本附件（自动拦截 `.env`/私钥/凭据配置），以及宿主待投递队列行内编辑/上下重排/删除与一键 `steer`。内置 [`/plan`](extensions/plan-mode.mjs) 只读规划模式（`plan_ready` 审批或一键转入 `/goal`）、[`/review`](extensions/code-review.mjs) 只读代码审查、[`/permission`](extensions/permission-guard.mjs) 三档工具权限胶囊（`只读 / 高危确认 / 标准`，高危确认带 60s 倒计时默认拒绝与精确范围记住）、[`/tree`](extensions/session-tree.mjs) 原生分支树抽屉、隔离 `/fork` 与用户轮次原位编辑重发，以及 `/grill-me`、[`/goal`](extensions/goal-mode.mjs) 自主目标模式与 [`/export`](extensions/session-export.mjs) 脱敏交接导出。全量 URL Hash 路由实时保留当前项目、会话、主视图与工作台页签。
- **文件、分层 Split Diff、安全 Git 控制面与外部编辑器**。右侧工作台默认收起以突出对话空间，支持右上角一键最大化分栏（`⌥⌘M` / `⇧⌘M`）。「变更 → Git 工作区」提供**已暂存 / 未暂存 / 新增文件**分层 Split 语法高亮 Diff（含行内批注与一键「AI 审查」），并支持本地分支切换/新建、单文件与全部暂存/取消暂存、带 `mtimeMs`/`size` 冲突校验的放弃更改以及绑定暂存区指纹的显式提交模态框。文件预览与变更头部支持白名单外部编辑器（Antigravity / Cursor / VS Code / Zed）一键打开；源码编辑带未保存保护、磁盘冲突检测与凭据拦截脱敏，本地 HTML 文件支持源码/沙箱实时预览。
- **环境诊断与服务运维**。新增本地优先 `piw doctor`（支持 `--json` 与按需 `--network` 探测），一键检查 Node.js、Pi CLI 基线、PTY、守护进程构建指纹一致性、配置 Schema 与编辑器环境。
- **回答详情**。点开输出速度旁的信息按钮，可查看本轮模型、供应商、思考强度、发送/完成时间及已采集的模型配置，历史回答亦可查看 Pi 保存的模型元数据与时间戳。
- **网页阅读**。公开网页链接可在工作台打开正文。阅读器保留标题、段落、列表和代码块等结构。需要登录或操作动态页面时，从页签点「在浏览器中打开」。给 Agent 使用的浏览器操作能力在「浏览器与 Computer Use」中管理。
- **终端**。工作台提供与对话同步的控制台，也可打开真实 PTY Shell。空闲会话可以交给工作台里的 Pi TUI，再归还 Web 并继续原会话。自行打开的外部 Pi TUI 会话，退出终端后再从 Web 恢复。
- **设置与通知**。「模型管理」「Provider 认证」和「自定义端点」管理 Pi 的模型和凭据，顶部额度面板汇总可用订阅额度和用量。「外观与排版」提供简体中文和 English、独立的浅色与深色配置、实时预览及可导入导出的外观方案。「本地服务」支持开启后台通知，并在本机 Pi CLI 低于基线版本时提示切换或一键安装托管官方 `1.8.0` 发布包（`piw setup --managed`）。

macOS 上用 `⌘K` 搜索项目与会话，`⌥⌘B` 打开工作台，`⌥⌘M` 最大化工作台，`⌘J` 打开终端，`⌘/` 查看完整快捷键。其他平台的对应按键也在速查面板中。

## 按需启用工具

### 浏览器与 Computer Use

打开「设置 → 工作台 → 浏览器与 Computer Use」或直接进入 `/settings/computer-use`。首装默认开启两项能力，每个开关独立保存在当前 Pi 配置中。

- **浏览器操控**在标准安装中随附 OpenCLI 2.0.3（Node.js 20.18.1+）。在常用 Chrome 资料中启用 [Browser Bridge](https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk)，任务便可在新标签页复用网站登录态。也可在设置里选择 Playwright · Chrome 或 Edge，使用 [Playwright 官方扩展](https://playwright.dev/mcp/configuration/browser-extension) 授权已有标签页。
- **Computer Use**在交互会话里查看窗口、截图、点击、拖动和输入。系统权限和目标窗口由用户授权；macOS 需要辅助功能及屏幕录制。Windows 需要登录并解锁桌面；Linux 需要图形会话，Wayland 的能力随桌面环境而异。截图可能交给模型并进入 Pi 会话历史。
- 公开搜索和正文抓取位于「MCP 服务 → 公开网页搜索与抓取」，独立按需安装，要求 Node.js 22.19+。


### 第三方 Agent

打开「设置 → Provider 认证 → ACP 账号登录」选择「连接账号」或「安装并连接」。按各自的登录流程完成授权后，从对话模型菜单选择对应 Provider。已登录的 Qoder CLI 可以复用。若模型没有出现在常用列表，选择「显示全部」或到「模型管理」加入。

- **Qoder 国际版**通过官方 CLI 的 ACP 模式运行并使用 Qoder Credits，对话和工具权限提示接回 Pi Studio。 [Qoder 接入明细](PI-INTEGRATION.md#qoder-国际版-acp)
- **Antigravity ACP** 使用社区维护的 Pi 扩展。Pi Studio 新装时指定 `pi-antigravity-acp-provider@0.1.23`，也会复用已有扩展。Pi Studio 的模型目录仅展示该提供方的 Gemini 选项。该版本的默认路径通过 Google 发布的 ACP 运行时登录、发送提示并处理工具调用。额度面板通过扩展在独立 ACP 会话中运行 `/usage`。Google 凭据由运行时按 Pi 配置保存，扩展会读取本地凭据文件检查登录状态，Pi 认证库保存登录标记。 [Pi Studio 接入明细](PI-INTEGRATION.md#antigravity-acp) · [扩展 0.1.23 源码](https://github.com/zacbemis/pi-antigravity-acp-provider/tree/v0.1.23)

**个人账号使用范围（2026-12-07 核对）。** Google 允许第三方界面通过受支持的 ACP 接口调用未修改的 Antigravity 运行时。第 6 条禁止在官方运行时外直接使用个人订阅凭据或权益、把运行时当作外部 Agent 的原始模型代理，以及多人共享、汇集或转售个人额度。就核对的默认路径而言，模型与工具调用仍由 Antigravity 的 ACP 会话驱动；这项判断取决于所用扩展和运行时版本。违规可能暂停 Antigravity 访问，可申诉；Google 表明该项处罚不影响更广泛的 Google 账号。希望直接调用 Gemini API 时，可在「Provider 认证 → Google Gemini」配置自己的 Gemini API Key。经组织管理的服务适用管理员接受的条款。 [Google 附加条款 §6](https://antigravity.google/terms/) · [Google 官方 FAQ](https://antigravity.google/docs/faq/) · [官方 ACP 文档](https://antigravity.google/docs/cli/acp/)

### 图片生成

打开「设置 → 图片生成」选择自动、指定模型或停用。自动模式优先使用已配置的 Pi 生图模型，其次使用已登录且支持生图的本机 Codex CLI。已登录的 Qoder CLI 1.1.74 或更新版本可手动选择「Qoder · ImageGen」，生图使用该账号的 Credits。

在普通对话里直接提出生图需求即可，也可以使用生图按钮或输入 `/generate-image 描述`。输入框显示可移除的「生成图片」标签。发送后，右侧气泡显示标签与描述，随后显示生成结果。生图与 Skill 一起选用时，Agent 先加载 Skill，再根据描述调用生图工具。

生成文件保存在当前会话工作目录的 `.pi-studio-images/`。右侧工作台的文件树会显示这个目录。点击回答中的路径或图片卡片可以预览，并从预览栏复制完整路径。图片卡片同时提供下载。Codex 返回内容审核拦截时，工具会显示服务返回的结果。 [图片生成明细](PI-INTEGRATION.md#图片生成)

## CLI 速查

| 命令或参数 | 用途 |
| --- | --- |
| `piw [目录]` | 打开指定目录，省略目录时使用当前目录。曾移除的目录需显式添加。 |
| `piw setup` | 检测 Pi，缺失时安装并校验官方发布包。 |
| `piw status [--json]` | 查看服务与活跃会话，脚本可读取 JSON 摘要。 |
| `piw help <命令>` | 查看该命令的用法和可用选项。 |
| `piw doctor [--json] [--network]` | 检查本机环境；按需输出 JSON 或检查网络。 |
| `piw restart [--force]` | 重启本地服务，默认保护运行中或等待确认的任务。 |
| `piw stop [--force]` | 停止本地服务，默认保护运行中或等待确认的任务。 |
| `piw update [--check] [--yes]` | 查询或安装 GitHub Release。`--check` 仅检查，`--yes` 跳过更新确认。 |
| `--no-open` | 输出一次性连接链接与备用码，60 秒有效。 |
| `--port <端口>` | 显式指定端口，`0` 让系统分配。未指定时优先 `4721`，占用时尝试其他端口。 |
| `--pi-bin <路径>` | 显式指定 Pi。也可设置 `PI_WEB_PI_BIN`。 |
| `--agent-dir <目录>` / `--session-dir <目录>` | 指定 Pi 配置目录或会话存储目录。 |
| `--idle-timeout <分钟>` | 设置 Pi 子进程空闲回收时间，默认 15，设为 `0` 时停用回收。 |
| `--approve` / `--no-approve` | 显式向 Pi 传递本次启动的项目信任选项。 |
| `--offline` | 将离线参数传给 Pi，并停用 Pi Studio 的部分联网功能。详见清单中的网络边界。 |
| `--foreground` | 保持服务在当前终端前台运行，方便诊断。 |
| `--help` / `--version` | 查看帮助或版本。 |

本地状态默认保存在 `~/.pi-web`，Pi 配置默认位于 `~/.pi/agent`。如果希望网页工具和第三方扩展装进工作台专用的 Pi 配置，可以为工作台指定独立的状态和配置目录。新配置可以单独登录和管理模型，会话也从该配置的会话目录读取。

```sh
PI_WEB_STATE_DIR="$HOME/.pi-web-studio" piw --agent-dir "$HOME/.pi/agent-studio"
```

## 本地数据和权限

服务仅监听 `127.0.0.1`，校验请求来源。网页用一次性配对码建立本机会话，浏览器拿到已裁剪的模型和认证状态。Pi 继续管理项目资源的信任和原生会话。工作台按已注册的目录提供文件和 Git 差异读取，交互 Shell 和 Agent 工具按实际运行权限执行。联网的模型、授权、额度和网页功能会连接各自的服务。 [本机数据和权限明细](PI-INTEGRATION.md#本机数据权限与网络边界)

## 开发、测试与发布

**v0.15.0** 添加 OpenCLI、图文使用指南、一键连接链接与可验证的正式发行包。 [本版更新](CHANGELOG.md)

**v0.15.2** 修复 OpenAI Codex、Claude 和 Radius 的本机浏览器登录，并校准 Provider 认证页的账号登录与密钥入口。

**v0.18.4** 将新回答的生成速度（TPS）和当时的模型参数保存在会话中，重开后仍可比较；未记录的旧数据不补算。 [本版更新](CHANGELOG.md#0184---2026-12-09)

**v0.18.3** 可在对话输入框旁的盾牌菜单设置 Qoder 或 Antigravity 当前会话的 ACP 自动确认。全局和按 Provider 保存的策略仍在设置页管理。 [本版更新](CHANGELOG.md#0183---2026-12-09)

**v0.16.0** 新增独立定时任务页和侧栏版本更新入口，恢复对话刻度导航，改进 Qoder 文件变更记录，更新中英文使用指南。 [本版更新](CHANGELOG.md#0160---2026-12-08)

**v0.18.0** 支持新建无项目会话、网页全屏和在 macOS 上直接跟随系统外观。可配置 Computer Use 审批策略以减少重复确认。修复提问面板裁切，以及新增无关目录导致历史差异无法显示的问题。 [本版更新](CHANGELOG.md#0180---2026-12-08)

**v0.17.0** 新增外观方案、实时排版预览、独立的浅色与深色配色和字号设置。对话 Markdown 调整了字体、段落、列表、引用和宽内容区块的阅读体验。 [本版更新](CHANGELOG.md#0170---2026-12-08)

**v0.16.2** 缩短网页检查新版的间隔，切回页面或恢复联网时也会查询。发现新版后，网页会提示一次，并在侧栏版本号处保留更新标记。旧版可点击版本号并选择「检查更新」，或在终端运行 `piw update` 升级。 [本版更新](CHANGELOG.md#0162---2026-12-08)

**v0.14.1** 将 Google Antigravity 和 Qoder 国际版的 ACP 接入集中到「Provider 认证」，Google Gemini 行使用 API Key。

**v0.14.0** 新增「浏览器与 Computer Use」设置。浏览器可沿用已授权的 Chrome 或 Edge 标签页，桌面控制可按窗口截图、点击和输入。新用户可以从首屏连接模型，设置草稿可在页头或编辑器标题栏保存。项目行「＋」新建会话，「⋯」打开项目操作。此版本还改进了 Qoder 思考强度、模型选择及 OAuth 完成后的刷新。Pi 参考版本为 `1.8.0`。 [更新日志](CHANGELOG.md)

```sh
npm ci
npm run typecheck
npm run build
npm test
```

完整测试包含使用本机 Pi 1.8.0 对接环回模拟服务的端到端测试。如果开发环境没有 Pi，可以用下列命令运行 CI 和 Release 使用的测试集合。

```sh
npx vitest run --exclude test/integration/real-pi-e2e.test.ts
npm pack --dry-run
```

GitHub Release 使用 `vX.Y.Z` 标签和 `package.json` 的版本。本机迭代用 `buildId` 检测过期服务。新增或修改 Pi 扩展与工作台改造时，同步更新扩展与改造清单。 [扩展与改造清单](PI-INTEGRATION.md) · [架构说明](ARCHITECTURE.md) · [更新日志](CHANGELOG.md)

Pi Studio 由 **Yuumi（LovelyYuumi）** 发起，采用 [MIT 许可证](LICENSE)。官方渠道、品牌使用说明及发行包验证方式见[项目来源说明](docs/PROJECT-ORIGIN.md)。
