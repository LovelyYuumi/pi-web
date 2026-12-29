# Pi Studio

**Pi CLI 的本地桌面应用与浏览器工作台。** 可直接打开独立单窗口桌面 App（macOS / Windows），也可随时在浏览器里继续 Pi 对话，整理项目与会话，边读回答边查看文件、Git 差异和终端。

[English](README.en.md) · [安装与启动](#安装与启动) · [GitHub Releases](https://github.com/LovelyYuumi/pi-web/releases) · [更新日志](CHANGELOG.md)

![概念插图：Pi 终端与带项目列表、对话和文件预览的浏览器工作台。](docs/images/pi-studio-workbench.jpg)

Pi Studio 不替换 Pi，也不提供自己的模型服务。它在本机运行一个 Node.js 服务，通过官方 [`pi --mode rpc`](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/rpc.md) 启动 Pi。**Pi 负责模型调用、工具执行、上下文管理和原生 JSONL 会话；Pi Studio 负责浏览器界面、项目组织和工作台。** 使用同一份 Pi 配置时，可以继续使用已有的模型、认证、Skill、扩展与会话；想回到终端，仍可直接运行 `pi`。

**v0.30.0** 推出第三代 AI Agent Harness 升级：**持久化跨会话任务图（`.pi/tasks/` Task DAG）与契约笔记接力**（支持 `/plan` 一键生成任务板、`/goal --board` 未完成节点硬门禁与单节点一键「开新干净会话接力」，彻底消除长对话上下文腐烂），以及 **工作台独立隔离实时网页预览 + DOM 元素拾取与零插件源码定位**（独立回环端口跨源隔离与 `pi_web_*` Cookie 物理剥离、60fps WebSocket HMR 热更新、实时运行时报错采集、悬停点选任意组件零插件反查工作区 `file:line` 并一键让 Agent 修改）。[版本说明](CHANGELOG.md)

## 安装与启动

支持 **macOS 和 Windows**，提供 **独立桌面应用（免预装 Node.js）** 与 **浏览器 + CLI (`piw`)** 两种方式，二者共享同一个本地服务（`~/.pi/studio`），随时并行切换。当前托管和测试基线是 **Pi CLI 1.12.0**（向下兼容已安装的 Pi `1.x`）。

### 桌面端 App（推荐，开箱即用）

单实例单窗口桌面应用（Tauri 2），内置独立 Node.js 运行时与完整本地服务，支持系统托盘后台保活、应用内自动更新，以及随时从托盘菜单「在浏览器中打开」：

**macOS（一键安装并自动完成 Gatekeeper 授权，避免「已损坏/无法验证开发者」弹窗）：**

```sh
curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.sh | bash
```

**Windows（PowerShell，一键下载校验并启动图形安装器）：**

```powershell
irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install-desktop.ps1 | iex
```

也可直接从 [GitHub Releases](https://github.com/LovelyYuumi/pi-web/releases) 下载 `Pi-Studio-X.Y.Z-arm64.dmg` / `Pi-Studio-X.Y.Z-x64.dmg`（macOS）或 `Pi-Studio-X.Y.Z-x64-setup.exe`（Windows）。

### 浏览器与终端 CLI（`piw`）

需要 **Node.js 20.11+** 和 npm。未找到 Pi 时，自动安装经过 SHA-256 校验的官方 Pi 发布包，并在不覆盖已有全局 `pi` 的前提下配置终端 `pi` 命令，装好 `piw` 后终端里也能直接运行 `pi`。较旧的 Pi 1.x 不一定支持所有工作台功能。

#### macOS

需要 `curl` 和 `tar`。脚本优先从 GitHub Release 安装，没有可用发行包时从源码构建。

```sh
curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.sh | bash
```

如果 npm 全局目录不可写，安装脚本会改用当前用户的 `~/.local`。按终端提示将 `$HOME/.local/bin` 放到 PATH 前面，或直接运行 `"$HOME/.local/bin/piw"`。脚本不会修改 shell 配置。

#### Windows（PowerShell）

```powershell
irm https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.ps1 | iex
```

安装脚本优先调用 npm 的原生启动器。全局目录不可写时，默认改用 `%LOCALAPPDATA%\Pi Studio\npm`。按终端提示运行 `piw.cmd`，或把该目录放在用户 PATH 前面。

Git 引用检查、编辑器探测和打开浏览器等后台操作不再闪出独立的控制台窗口；在终端中主动运行命令或打开交互工具不受影响。

<details>
<summary>手动安装或从源码构建</summary>

从 [GitHub Releases](https://github.com/LovelyYuumi/pi-web/releases) 下载 `pi-web-X.Y.Z.tgz`，用实际文件名安装。发行页另提供校验和；[项目来源说明](docs/PROJECT-ORIGIN.md)列出了验证方法。

```sh
npm install -g ./pi-web-X.Y.Z.tgz
piw setup
```

从源码安装（需要 Git）：

```sh
git clone https://github.com/LovelyYuumi/pi-web.git
cd pi-web
npm ci
npm run build
npm link
piw setup
```

</details>

### 打开第一个项目

```sh
cd /path/to/your-project
piw
```

`piw` 会启动或复用本地服务，然后打开默认浏览器，默认优先使用 `http://127.0.0.1:4721`。如果还没有可用模型，可在工作台里连接 Provider；打开界面本身不需要 Chrome 扩展或第三方 Agent 账号。要改用另一个本机浏览器，运行 `piw --no-open`，在 60 秒内打开终端给出的一次性连接链接。

日常使用 `piw`；`pi-web` 是仓库和发行包名，也保留为兼容命令。若旧安装找不到 `piw`，请更新发行包，或重新构建后执行 `npm link`。

## 工作台里能做什么

![实际工作台截图：左侧是示例项目和会话，中间是 Pi 对话，右侧预览项目 README。](web/src/guide/images/overview-zh.jpg)

*示例项目 Tide Notes：在对话旁打开 Pi 提到的文件。*

| 工作流 | 能做什么 |
| --- | --- |
| **延续或拆分对话** | 搜索、置顶、归档和复制会话，首次回合完成后自动提炼简洁会话标题；从原生分支树回看，或从历史消息分叉后修改重发。一个项目可以关联多个本地目录，也可以新建不绑定项目的会话。 |
| **接手进行中的工作** | 侧栏「等你回复」汇总等待输入的会话。打开项目会话右上角「会话摘要」查看本轮测试、子任务与文档图片，切换本轮或全部变更。时间线可按提问、文件名或 `#轮次` 定位历史。 |
| **查看代码改了什么** | 在右侧统一单行工作台边看预览/源码编辑边用右侧可折叠目录树切文件（支持拖拽调宽、行内筛选、Git 状态标记、「全部 / 仅变更」切换及标签页右键批量关闭），点 `+` 打开新标签启动页；在「变更」提供 IDEA 级 **本会话 / 工作区 / 分支对比 / 提交日志** 四视图与一键 **全屏双栏审查**（支持紧凑目录树、已阅勾选进度、SVG 提交轨道图、Shift 多提交范围对比、Fetch/Pull/Merge/Rebase、冲突 AI 协助与 IntelliJ IDEA 直达），按文件或块暂存、AI 起草提交说明并推送/创建 GitHub PR（需登录 `gh`）。 |
| **并行处理不同改动** | 在已有提交的 Git 仓库根目录创建 Worktree 会话，让任务使用独立检出目录与分支。需要撤回时，Checkpoint 可先预检，再尝试回退受跟踪的文件变更和会话分支。Worktree 不提供系统沙箱。 |
| **计划、审查、Hooks 与四档权限** | 用 `/plan` 做只读规划、用 `/goal` 自主闭环推进（支持中途与暂停态随时编辑目标及轮次上限）、用 `/review` 审查改动、用 `/btw` 零污染旁白快问、用 `/recap` 速览进展、用 `/init` 起草 `AGENTS.md`，并内置 LSP 代码智能与编辑后增量报错回灌、`bg_process` 受管后台服务与 `browser_verify` 隔离网页验收（交付证据卡直连门禁）。底部四档本地权限护栏（`只读` / `敏感确认` / `智能自动` / `完全放行`）结合 Shell AST 解析与「Hooks 与门禁」（兼容 `.claude/settings.json`）统一管控代码工具、命令与 Computer Use；第三方 ACP 审批按 Provider 独立管理。 |
| **额度监控与本地用量** | 回复底部点击速度查看性能，点击缓存进入「Token 与费用」，也可从 ⓘ 打开「本轮详情」查看模型参数。按 Esc 关闭。测试及验收记录在对话中独立展示，复测或修复只追加草稿。右上角「Provider 额度与用量」弹窗支持各订阅卡片一键展开 **按模型用量拆解** 并直达「设置 → 用量与额度」，双视图呈现纯本地 Token 趋势/缓存命中率/平均 TPS 与订阅 7/30 天剩余额度曲线及每日消耗估算（百分点）。所有统计均在本地计算，不上报。 |
| **上下文透视、交接与本地记忆** | 欢迎页提供模型连接和可选主题预览，可随时重新打开完整引导；支持全局与单模型上下文窗口覆写、底栏上下文圆环分段构成透视（系统提示 / MCP 工具 / 对话 / 工具输出 / 思维链）与 `/handoff` 无缝交接新会话；内置纯本地跨会话记忆（「设置 → 记忆」），空闲自动提炼并支持透明阅读、编辑与一键清空。 |
| **多 Agent 编排、任务图与实时预览** | 默认支持 Pi 1.11 Codemode 脚本编排（折叠嵌套工具树、保留 Diff 与一键撤销）；子 Agent 支持 `workspace: "worktree"` 隔离检出与可续跑句柄；工作台「任务」页提供仓库内 `.pi/tasks/` 持久化 DAG 任务图与单节点一键开新干净会话接力，「预览」页提供独立隔离端口实时网页预览、多视口切换、运行时报错修复与 DOM 元素点选零插件定位源码；侧栏「任务指挥台」一屏聚合待确认队列、活跃会话、跨项目任务板、子 Agent、后台进程、Worktree 与记忆规则草案收件箱。 |
| **安排本地任务** | 为独立任务或项目任务选择模型、思考强度和触发时间，查看运行记录。关闭浏览器不影响运行，但本机服务必须保持运行；任务不能依赖浏览器里的交互确认，也不支持所有 Provider。 |
| **主题视觉与无感重连** | 左下角统一主题切换器支持 2 套双模标准色板（青瓷 / 蓝晒）与 4 套旗舰光学特效主题（黑曜棱镜 · 深色、熔金锻炉 · 深色、极光冰川 · 深色、樱雾琉璃 · 浅色，支持智能明暗记忆配对、六档主题联动推理滑块、离屏轻量背景动效、发光 HUD 与空态 30 天热力卡）及动态 Favicon；支持侧边栏拖拽调宽、多技能组合、对话内联工作区截图预览与后台更新后免重配对自动恢复。 |

侧栏底部的「使用指南」随应用安装，可离线查看。`⌘K`（macOS）或 `Ctrl+K` 可打开命令面板，搜索项目、会话、文件或操作；其他快捷键以应用内速查为准。

## 按需连接外部能力

![集成概念插图：浏览器工作台连接 Pi，Pi 再按需使用网页、图片和第三方工具。](docs/images/pi-studio-integration.jpg)

- **模型与账号**：沿用现有 Pi 配置，或在工作台里设置 Provider 和自定义端点。额度面板只展示当前账号及 Provider 能提供的数据；部分来源展示的是本机用量，而不是订阅剩余额度。
- **订阅账号与 Qoder 直连**：支持在首次引导或「设置 → 连接账号」通过官方 Pi 原生 OAuth 一键登录 **Google AI Ultra**（Pi 1.9.0+ 原生支持，免第三方扩展）、**OpenAI Codex**、Claude、GitHub Copilot 等订阅；Qoder 推荐通过「Magpie 本地网关」按需一键安装官方 Magpie（静默托盘运行）直连 API，获得真实 TPS 与完整上下文，也可在「ACP 账号登录」按需接入官方 Qoder CLI。输入框旁的盾牌可针对当前会话调整 Pi Studio 识别的 ACP 工具确认，不会修改已保存的 Provider 策略。[接入明细](PI-INTEGRATION.md#随包提供的-pi-扩展和按需接入)
- **公开网页与浏览器操作**：满足 Node.js 22.19+ 且非离线模式下，后台服务首次启动会自动启用内置公开网页搜索与正文抓取（`pi-studio-web`，可随时在设置里关闭）。让 Agent 操作已登录的网站则是另一项能力，需要授权浏览器连接：OpenCLI 需要 Node.js 20.18.1+、Chrome 和 Browser Bridge；也可选择 Playwright · Chrome 或 Edge，按提示授权扩展。
- **桌面 Computer Use**：依赖当前平台可用的桌面驱动、交互桌面和系统权限，审批模式统一跟随对话底部三档本地权限护栏（`完全放行` 自动执行、`敏感确认` 按范围询问、`只读` 拦截）。macOS 需要辅助功能与屏幕录制授权，Windows 需要已解锁的桌面。截图可能交给所选模型并写进会话。
- **图片生成**：自动模式优先使用可用的 Pi 生图模型，其次使用已登录且支持生图的本机 Codex CLI，以及本机 Magpie 网关暴露的生图模型；也可在安装 Qoder CLI（1.1.74+）后手动选择 Qoder · ImageGen。用输入框生图按钮或 `/generate-image` 指定生图，文件保存到会话工作目录的 `.pi-studio-images/`，支持正文内联画廊直出、悬浮放大/下载/工作台定位及回复底部已创建图片文件条。

交互 Shell、内置 Pi TUI 和 Pi 的交互式认证需要 PTY。Pi Studio 优先使用随包声明的可选依赖，macOS 可回退到 `python3`；普通对话不依赖这个终端后端。

## 本地数据与权限

- **连接**：服务只监听 `127.0.0.1`，校验请求来源并通过一次性链接配对。它不是供公网访问的服务器，也不是多用户托管平台。
- **数据**：Pi 继续管理原生会话与配置。默认 Pi 配置在 `~/.pi/agent`，Pi Studio 的本地服务状态在 `~/.pi/studio`。实际位置取决于你选用的配置和目录参数。
- **执行**：没有已保存的权限选择时，Studio 默认「敏感确认」。通过输入框旁的盾牌切换权限后，档位显示与成功提示同步更新，无需刷新，也不会发送草稿。全局默认只影响新会话和还未开始、也未单独选过权限的草稿。ACP 要求当前会话设为「完全放行」，并继续按自己的配置审批。文件工作台按项目目录管理访问，Agent、扩展和 Shell 按实际进程权限运行；Worktree 和工具审批不是系统沙箱。
- **记住授权**：「敏感确认」下选择「本会话记住」并不等于全面放行。例如，Shell 授权只匹配同一工具、完全相同的命令文本和工作目录；项目范围外的普通写入则按工具和目标目录授权。重开已保存的会话时，包含该授权记录的分支仍可用；授权不会带入新会话，包括分叉创建的会话。使用 `/permission clear-rules` 可撤销该会话所有分支中记住的工具授权。
- **网络**：本地运行不等于离线推理。模型、账号登录、配额、安装和网页工具可能连接各自的服务。`--offline` 会传给 Pi 并关闭 Pi Studio 的部分联网功能，不是网络防火墙。

[数据位置、网络请求和授权边界](PI-INTEGRATION.md#本机数据权限与网络边界)

## 常用命令

| 命令 | 用途 |
| --- | --- |
| `piw [目录]` | 在浏览器打开工作台；显式传入目录可加回已移除的项目。 |
| `piw --app [目录]` | 唤起并聚焦单实例桌面端 App 并切换至当前目录（未安装时自动回退浏览器）。 |
| `piw setup` / `piw setup --managed` | 检查 Pi；或显式选用托管版本。 |
| `piw status [--json]` | 查看服务和活跃会话。 |
| `piw doctor [--network]` | 诊断本机环境；可按需检查网络。 |
| `piw restart` / `piw stop` | 重启或停止服务，默认保护运行中的任务。 |
| `piw update [--check]` | 安装或只检查 GitHub Release 更新。 |
| `piw --help` / `piw help <命令>` | 查看全局选项或某条命令的详细用法。 |

刷新浏览器只会重新连接正在运行的服务，不会重启服务或加载新版后端。更新或重新构建后，如果旧服务仍在运行，请等任务结束再执行 `piw restart`（或在页面上选择「重启并应用」，如果该选项可用）。只要地址和端口不变、配对仍有效，已打开的标签页就会在新服务就绪后自动重连并刷新。

## 开发与项目资料

```sh
npm ci
npm run typecheck
npm run build
npm test
```

完整测试需要在 `PATH` 中提供 Pi CLI；没有 Pi 时，运行 `npx vitest run --exclude test/integration/real-pi-e2e.test.ts`。构建后可用 `node scripts/test-real-pi.mjs` 校验并试跑官方基线 Pi（本地模拟 Provider），用 `node test/browser/workspace-smoke.mjs` 验证真实 Chromium/Chrome 的工作台流程。macOS 发版门禁还会运行工作台权限与 TPS 的专项浏览器回归，并隔离试装、验证同一个 `.tgz`，通过后才发布。CI 的 macOS、Windows 与 Node 20/22 矩阵并不等于所有供应商、浏览器或桌面环境的实机验收。

[架构说明](ARCHITECTURE.md) · [Pi 集成与扩展清单](PI-INTEGRATION.md) · [更新日志](CHANGELOG.md) · [项目来源与发行包校验](docs/PROJECT-ORIGIN.md)

Pi Studio 由 [Yuumi（LovelyYuumi）](https://github.com/LovelyYuumi) 发起，采用 [MIT 许可证](LICENSE)。
