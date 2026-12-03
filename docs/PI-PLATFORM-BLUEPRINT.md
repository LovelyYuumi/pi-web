# Pi Studio 全平台兼容性与 Pi 全面配置化架构蓝图

> **状态**：架构对齐与分阶段实施设计（v0.4.1 → v1.0.0 演进蓝图）  
> **基准版本**：Pi Studio `v0.4.1` · Pi CLI `1.8.0`（唯一权威开发与托管基线；遵循 [AGENTS.md](../AGENTS.md) §2，紧跟最新正式版）  
> **前置约定**：本文档经 `/grill-me` 深度架构对齐确定核心技术选型，作为后续 M1 → M4 工程落地的单一权威规范。本文档遵循 [AGENTS.md](../AGENTS.md) 中的安全、环回隔离、版本发布与文档同步准则。

---

## §1 定位演进与核心设计原则

### 1.1 产品定位升级

Pi CLI 的核心哲学是**“极简、可组合的 Agent 内核”**——仅内置最基础的工具与调度循环，把扩展（Extensions）、MCP 工具、技能（Skills）、提示模板（Prompt Templates）、模型路由、端点覆写、主题与键位全部下沉为透明、可组合的文本配置文件。

截至 `v0.4.1`，Pi Studio 已经完成了**安静桌面工作台**第一阶段（三栏对话流、AST Markdown、只读文件工作台、交互终端、Provider 额度看板、生图与受管网页/第三方 Agent 预设）。但随着能力边界扩展，现有架构出现两个核心瓶颈：

1. **平台兼容停留在 macOS 优先**：PTY 依赖内置 `python3` POSIX 脚本，Windows 上 `.cmd` shim 启动、进程树清理、文件管理器定位、系统代理探测、本地原生目录选择及磁盘根目录导航均存在硬阻塞；CI 仅覆盖 `ubuntu-latest`。
2. **配置能力仍是模态弹窗内的局部入口**：`SettingsModal.tsx`（约 860×640 模态窗口）仅覆盖默认模型/思考强度、Provider 登录、自定义端点、生图与网页/第三方 Agent 预设，无法统一管理项目级 `.pi/` 覆盖、`trust.json` 信任审查、Pi Package 安装与 `pi config` 过滤矩阵、通用 `mcp.json`、`SKILL.md` / `prompts/*.md`、`AGENTS.md` / `SYSTEM.md` 链、核心运行时参数（`defaultTools` / `codemode` / `compaction` / `retry` / `httpProxy`）以及 TUI 高级配置。

因此，Pi Studio 的下一阶段产品定位升级为：

> **Pi CLI 的全平台视觉控制平面与桌面工作台（Cross-Platform Visual Control Plane & Workbench for Pi CLI）**：  
> 让用户在 Windows、macOS、Linux 上，通过网页端即可安全、直观、无损地掌控 Pi 的全部内核配置与扩展生态，在不魔改 Pi 内核的前提下，将裸 Pi 快速装配为媲美 Codex / Antigravity 的高阶智能体工作环境。

### 1.2 五项核心架构不变量

| # | 不变量 | 工程含义 |
| --- | --- | --- |
| 1 | **零分叉 & 原生单一事实源** | 不分叉 Pi 源码，不建立私有配置数据库。所有配置均直接读写 `<agent-dir>`（默认 `~/.pi/agent`）与 `<project>/.pi/` 原生文件；会话记录继续保存在原生 `.jsonl`，保证 CLI、TUI 与 Web 100% 互通。 |
| 2 | **混合变更引擎（Hybrid Mutation）** | 有状态生命周期动作（Package 安装/更新/卸载、OAuth 设备码或回调登录、`pi mcp` 连通探针与登录）**委托官方 `pi` CLI 执行**；声明式配置写入（`settings.json`、`mcp.json`、`models.json`、`trust.json`、`keybindings.json`、`themes/*.json`、`SKILL.md`、`prompts/*.md`）由服务端执行 **Schema 校验 + 保留未知字段的原子写入**。 |
| 3 | **环回隔离 & 零凭据泄漏** | 严格保持 `127.0.0.1` 绑定、`Host`/`Origin` 校验、`HttpOnly; SameSite=Strict` Cookie、`x-pi-web-csrf` 与严苛 `script-src 'self'` CSP。任何 REST/WS 接口**绝不把 `auth.json`、`mcp-auth.json`、`apiKey`、`oauth.clientSecret` 或含密钥的 `headers` 明文下发给浏览器**。 |
| 4 | **不中断运行中会话的热重载** | 禁止因保存配置而强杀正在执行中的 Pi RPC 进程。配置写入后仅立即重载空闲会话（idle），运行中或等待扩展交互的会话记录 `pendingConfigReload`，待本轮结束后安全重建/刷新。 |
| 5 | **三平台一等公民** | Windows（ConPTY / PowerShell / `.cmd` shim / 注册表代理）、macOS（Finder / `scutil` / PTY）与 Linux（`xdg-open` / D-Bus / PTY）通过 `src/platform/` 统一抽象并进入 3-OS CI 矩阵验证。 |

### 1.3 版本与 Schema 参考基准

- **唯一权威基线 Pi CLI `1.8.0`**（官方发布于 `2026-12-03`）：Pi Studio 必须紧跟 Pi 的版本，所有新能力均以最新正式版为准，不再以 `1.7.0` 为开发基线。托管安装（`src/pi/install.ts`，当前仍固定为 `1.7.0`）在 **M1 第一项交付物**中立即升级至 `1.8.0`。同步规则见 [AGENTS.md](../AGENTS.md) §2。
- **规范对照资料**：本机 `~/qoder/creation/pi-main/packages/coding-agent/`（Pi `1.8.0` 源码）中的 45 份官方文档、5 份官方 JSON Schema（`settings.schema.json`、`mcp.schema.json`、`models.schema.json`、`keybindings.schema.json`、`theme.schema.json`）以及 `trust-manager.ts` 实现。
- **`v1.8.0` 官方 Release 资产校验和**（`earendil-works/pi` 标签 `v1.8.0`，发布于 `2026-12-03T12:41:14Z`，来自 GitHub Release 资产 digest），供 M1 升级 `src/pi/install.ts` 的 `SHA256` 表使用，写入前须再次与 `SHA256SUMS` 交叉核对：

  | 平台 | SHA-256 |
  | --- | --- |
  | `darwin-arm64` | `d5e34f47eea56ec0aad6ef1a3bebb7256dc33392cae5b642f51a35a8443604c4` |
  | `darwin-x64` | `54f3bfabcac202c0787aa80e5948798e4d35afeed8e492dab8e11e1cad21eccb` |
  | `linux-arm64` | `028f26cc2d025091b994193660d5dc08ad50a71b4ec14928661ae3c9ab6e2f9e` |
  | `linux-x64` | `acb943e33e71fe6f4db786f869724d3f43fa20dccac5d6b6b7e0d7461831a2f0` |
  | `windows-arm64` | `d7360bf2c005df7c263385b7de5673f3cdc0cf3ec82aa4f19715f3ab8631f44c` |
  | `windows-x64` | `0281e77aa0f6f0c7d7dbdc06dd1506595641fc33668bade8ab5e319d686ed879` |

- **Pi 1.8.0 重点适配清单**（源自 Pi `1.8.0` `CHANGELOG.md`）：
  1. **MCP `2026-07-28` 无状态协议**：`mcp.json` 支持 `"protocol": "auto" | "2026-07-28"`；官方发布 `https://pi.dev/schemas/mcp.schema.json`，写入 `mcp.json` 时自动补全 `$schema`。
  2. **Windows `cross-spawn` 7.1.2 安全加固**：MCP `stdio.command` 必须是单个可执行文件，不得内嵌参数（如 `"npx -y foo"` 会失败），参数只能放入 `args`；MCP 表单与一键导入迁移器须强制校验。
  3. **Windows Git Bash 命令传输**：`getShellConfig()` 对 Git Bash 返回 `commandTransport: "env"`（环境变量 `SHELL_COMMAND_ENV_VAR`），并改进终端断开（`EPIPE`、`Ctrl+Break`）时的退出处理，M1 的 Windows 进程清理需与之配合验证。
  4. **OpenRouter 图片 API 拆分**：`openrouter-chat-images`（chat completions）与 `openrouter-images`（`POST /images`）；`models.json` 编辑器与 Schema 校验需反映该重命名。
  5. **`SessionManager.open(path)` 语义变更**：未传 `sessionDir` 时新会话（`/new`、`/fork`、`/clone`）落入会话 cwd 的默认目录；审计 `src/pi/discovery.ts` 会话目录解析与 `src/pi/session-store.ts` 的一致性。
  6. **其他**：`/model` 列出未加载的 llama.cpp 模型；扩展可用 `pi.appendUsage()` 记录用量。
- **能力降级原则**：服务端根据 `resolvePiBinary()` 探测到的 `major.minor.patch` 生成运行时能力位；对仍使用旧版 Pi `1.x` 的用户保留未知字段，显示非阻塞的升级提示，并在 UI 标注所需最低 Pi 版本。

---

## §2 Pi CLI 完整配置面与现状差距矩阵

Pi 的配置由**全局目录 `<agent-dir>`**（默认为 `~/.pi/agent`，可由 `--agent-dir` 或 `PI_CODING_AGENT_DIR` 覆盖）、**全局 `~/.agents/skills`** 与**项目目录 `<project>/.pi/`**（含祖先目录上下文与 `.agents/skills`）共同构成。

| 配置 / 资源 | 路径与作用域 | 受 `trust.json` 门禁 | 官方 Schema / 格式 | v0.4.1 现状 | 目标里程碑 |
| --- | --- | --- | --- | --- | --- |
| **核心与模型路由 (`settings.json`)** | 全局 `<agent-dir>/settings.json`<br>项目 `<project>/.pi/settings.json` | 项目级受门禁 | `settings.schema.json` | 仅读写全局 `enabledModels`、`defaultProvider/Model/ThinkingLevel` | **M2**（全量分组表单 + 双作用域 + 原始 JSON） |
| **MCP 服务定义 (`mcp.json`)** | 全局 `<agent-dir>/mcp.json`<br>项目 `<project>/.pi/mcp.json` | 项目级受门禁 | `mcp.schema.json` | 仅由「网页工具」受管写入全局 `pi-studio-web` / `pi-studio-browser` | **M3**（通用 MCP 控制中心 + 暴露策略 + 探针 + 一键导入） |
| **自定义模型与端点 (`models.json`)** | 仅全局 `<agent-dir>/models.json` | 否 | `models.schema.json` | 支持基础增删改与 `contextWindow` 覆写 | **M2**（补全 `compat`、`cost`、`promptCache`、`samplingParams`、`modelOverrides` 与 Schema 源码视图） |
| **Provider 与 MCP 凭据 (`auth.json` / `mcp-auth.json`)** | 仅全局 `<agent-dir>/auth.json` & `mcp-auth.json` | 否 | JSON 凭据存储（严禁原文透传） | 支持 `pi auth` 登录/退出与 API Key 保存 | **M3–M4**（补齐 `pi mcp login/logout`、`!command` 解析检测、环境变量生效指示与脱敏状态页） |
| **项目信任账本 (`trust.json`)** | 仅全局 `<agent-dir>/trust.json` | 自身即信任源 | `{ "<canonicalPath>": true \| false }`（`null` 表示删除该键） | 仅只读探测状态；RPC 下未信任 `.pi/` 会被静默跳过 | **M2**（`.pi/*` 资源逐项审查、内容预览与信任/拒绝/恢复继承闭环） |
| **包与资源过滤 (`packages` + `extensions/`)** | 全局/项目 `settings.json#packages`；`extensions/`；`pi config` 过滤语法 | 项目级受门禁 | `settings.schema.json` + CLI `pi install/remove/update/list` | 仅「第三方 Agent」写入 Antigravity/Qoder 扩展 | **M3–M4**（包管理、`builtin:*` 开关、`pi config` 资源过滤矩阵、npm `pi-package` 发现） |
| **技能 (`skills/` & `SKILL.md`)** | `<agent-dir>/skills`、`~/.agents/skills`、`.pi/skills`、祖先 `.agents/skills`、包内技能 | 非全局 `.agents/skills` 与 `.pi/skills` 受门禁 | Markdown + YAML Frontmatter (`name`, `description`, `disable-model-invocation`) | 仅聊天框 `/skill:` 发现与调用显示 | **M4**（多源盘点、冲突/覆盖检测、`SKILL.md` 内置编辑器与 Frontmatter 校验） |
| **提示模板 (`prompts/*.md`)** | `<agent-dir>/prompts/*.md`、`.pi/prompts/*.md`、包内提示 | 项目级受门禁 | Markdown + Frontmatter + `$1`/`$@`/`${@:N}` | 仅斜杠命令列表展示 | **M4**（模板管理器、内置编辑器与参数展开实时预览） |
| **上下文与系统提示 (`AGENTS.md` / `SYSTEM.md`)** | `AGENTS.override.md`/`AGENTS.md`/`CLAUDE.md`（祖先链）；`SYSTEM.md` & `APPEND_SYSTEM.md`（全局/项目） | `AGENTS.md`/`CLAUDE.md` **不受门禁**；`.pi/SYSTEM*.md` **受门禁** | 纯 Markdown | 完全缺失管理界面 | **M2**（有效加载链可视排查 + 全局/项目 `SYSTEM.md` 编辑器） |
| **键位与主题 (`keybindings.json` / `themes/*.json`)** | 全局 `keybindings.json`；全局/项目 `themes/*.json` | 项目主题受门禁 | `keybindings.schema.json` & `theme.schema.json` | 完全缺失管理界面 | **M4**（「终端与 TUI (高级)」列表/Schema 校验编辑器） |
| **诊断日志 (`mcp.log`)** | `<agent-dir>/mcp.log` | 否 | 纯文本日志 | 无查看入口 | **M3**（MCP 控制中心诊断抽屉尾部追踪） |

### 2.1 `settings.json` 已核实关键配置分组清单

依据 `settings.schema.json` 与 `settings.md`，全量纳管的设置按职责归为五组（未列出字段通过透传保留机制完整保持）：

- **模型、思考与展示**：`defaultProvider`、`defaultModel`、`defaultThinkingLevel`、`modelThinkingLevels`、`enabledModels`、`thinkingBudgets`、`hideThinkingBlock`、`theme`。
- **工具与运行时内核**：`defaultTools`（如 `read`、`bash`、`powershell`、`edit`、`write`、`grep`、`find`、`ls`、`codemode`、`tool_search`）、`codemode.{mode, inlineBudget}`、`steeringMode`、`followUpMode`、`queueMode`、`sessionDir`、`sessionShareDestination`、`images.{autoResize, blockImages}`、`markdown.{codeBlockIndent, mermaid}`。
- **压缩、摘要、重试与网络**：`compaction.{enabled, reserveTokens, keepRecentTokens, modelOverrides}`、`branchSummary.{reserveTokens, skipPrompt}`、`retry.{enabled, maxRetries, baseDelayMs, maxDelayMs, maxAgentDelayMs, provider}`、`transport`、`websockets`、`httpProxy`、`httpIdleTimeoutMs`、`websocketConnectTimeoutMs`、`cacheWarming`、`notices.{cacheMisses, cacheWarming, compactionCosts, reasoningDrops}`、`warnings.anthropicExtraUsage`。
- **包与资源发现**：`packages`（支持字符串或 `{ source, extensions, skills, prompts, themes }` 过滤对象）、`extensions`、`skills`、`prompts`、`themes`、`enableSkillCommands`、`defaultProjectTrust`、`npmCommand`、`selfUpdateCommand`。
- **终端与 TUI（高级）**：`shellPath`、`shellCommandPrefix`、`externalEditor`、`quietStartup`、`collapseChangelog`、`doubleEscapeAction`、`treeFilterMode`、`editorPaddingX`、`outputPad`、`autocompleteMaxVisible`、`showHardwareCursor`、`showCacheMissNotices`、`tuiMode`、`fullscreenExitOutput`、`fullscreenScrollbar`、`fullscreenCopyOnSelect`、`fullscreenWheelScrollLines`、`terminal.{showImages, imageWidthCells, clearOnShrink, showTerminalProgress, hyperlinks, images, trueColor}`。

---

## §3 全平台兼容架构（macOS / Windows / Linux）

### 3.1 平台抽象层结构

目前 OS 差异散落在 `src/server/terminal-manager.ts`、`src/pi/provider-auth.ts`、`src/pi/discovery.ts`、`src/pi/net-proxy.ts`、`src/pi/setup-process.ts`、`src/server/fs-browse.ts`、`src/server/state-files.ts`、`src/daemon.ts` 与 `src/cli.ts`。M1 将集中抽取 `src/platform/` 层，使上层业务彻底 OS 无关：

```mermaid
flowchart TB
    App["上层业务模块: src/pi · src/server · src/cli"] --> Platform["src/platform/ 统一平台抽象层"]

    Platform --> Pty["pty.ts: node-pty (ConPTY/macOS/Linux) / python3 回退 / 降级态"]
    Platform --> Spawn["pi-spawn.ts: Windows .cmd shim 直连 Node / POSIX 直启"]
    Platform --> Proc["process.ts: Win taskkill /T /F 与 POSIX 进程组清理"]
    Platform --> Shell["shell.ts: Win pwsh/powershell/git-bash/cmd 与 POSIX Shell"]
    Platform --> FsUi["fs-ui.ts: Finder/Explorer/xdg-open · 原生目录选择 · Win 盘符根"]
    Platform --> FsSafe["fs-safe.ts & proxy.ts: Win 原子重试与 WinINET/scutil/env 代理"]
```

### 3.2 逐项平台缺口与工程解决方案

| 模块与现存问题 | 现有代码位置 | 全平台改造方案 |
| --- | --- | --- |
| **1. 统一 PTY 抽象（Windows 硬阻塞）** | `src/server/terminal-manager.ts:10-140`<br>`src/pi/provider-auth.ts:167,507,574` | 消除两处重复内嵌的 `python3` POSIX `pty.openpty()` 脚本，统一迁移至 `src/platform/pty.ts`：<br>• **Tier 1（主方案）**：在 `package.json` 的 `optionalDependencies` 引入 `node-pty`（Windows 走 ConPTY，macOS/Linux 走预编译 N-API，免 Python 环境）。<br>• **Tier 2（POSIX 回退）**：macOS/Linux 若 `node-pty` 缺失或加载失败（如 musl 容器），无缝回退至现有 `python3` PTY 桥。<br>• **Tier 3（优雅降级）**：两者皆不可用时返回结构化 `ptyStatus: { available: false, backend: "none", reason }`，前端禁用终端/交互 PTY 登录并展示可操作的修复引导，绝不崩溃守护进程。 |
| **2. 默认交互 Shell 解析** | `src/server/terminal-manager.ts`（硬编码 `zsh/bash/sh`） | 新增 `src/platform/shell.ts`：<br>• **Windows** 按顺序探测：`settings.shellPath` → `pwsh.exe` → `powershell.exe` → Git Bash (`bash.exe`) → `process.env.COMSPEC` (`cmd.exe`)。<br>• **macOS / Linux** 按顺序探测：`settings.shellPath` → `process.env.SHELL` → `/bin/zsh` → `/bin/bash` → `/bin/sh`。<br>• 在「工具与运行时」面板联动提示 Windows 下 Pi 1.8 `powershell` 工具替代/配合 `bash` 的实践建议（对应 Pi `windows.md`）。 |
| **3. Windows `pi` 命令与 `.cmd` Shim 解析** | `src/pi/discovery.ts:63-118`<br>`src/pi/rpc-process.ts` | 修复 Windows 下通过 `npm install -g` 安装后 `pi` 实为 `pi.cmd`、`spawnSync("pi", ..., { shell: false })` 报 `ENOENT` 的问题，并避免直接包裹 `cmd.exe` 导致引号转义与 `SIGTERM` 失效：<br>1. 通过 `src/platform/pi-spawn.ts` 按平台解析可执行入口：`--pi-bin` / `PI_WEB_PI_BIN` → `where pi`（Windows 优先选 `.exe`）。<br>2. 若命中 npm 生成的 `.cmd` wrapper，**静态解析其目标 `entry.js`**，直接以 `process.execPath`（或探测到的 `node.exe`）+ `[entryJs, ...args]` 伴随 `shell: false` 启动，消除中间壳进程。<br>3. 仅对非标准批处理包装器兜底使用安全参数引用的 `cmd.exe /d /s /c`。<br>4. 错误提示文案按平台切换 `where pi` / `which pi`。 |
| **4. 进程树清理与退出信号** | `src/daemon.ts:312-314`<br>`src/pi/setup-process.ts:35`<br>`src/pi/rpc-process.ts:321-331`<br>`src/server/terminal-manager.ts:451-474` | 抽象 `src/platform/process.ts`：<br>• `daemon.ts` 对 `SIGHUP` 注册改为仅在非 `win32` 注册（`win32` 监听 `SIGINT`/`SIGTERM` 与 `SIGBREAK`）。<br>• `terminateProcessTree(child, graceMs)`：Windows 先尝试优雅关闭 `stdin` / 等待退出，超时后调用 `taskkill /PID <pid> /T /F` 清理整棵进程树（确保 `pi.exe` 派生出的 `stdio` MCP 子进程不变成孤儿进程）；POSIX 维持 `-pid` 进程组 `SIGTERM` → `SIGKILL`。 |
| **5. 文件管理器定位、原生目录选择器与磁盘根** | `src/server/fs-browse.ts:10-15,45-149`<br>`src/server/http-server.ts:32,1045`<br>`web/src/components/WorkbenchFileRow.tsx` | • 将 `openInFinder` 重命名为跨平台 `revealInFileManager(target)`：<br>&nbsp;&nbsp;- **macOS**：`/usr/bin/open -R` / `-b com.apple.finder`<br>&nbsp;&nbsp;- **Windows**：`explorer.exe /select,<path>`（文件）或 `explorer.exe <dir>`（目录）<br>&nbsp;&nbsp;- **Linux**：优先尝试 `gdbus` / D-Bus `org.freedesktop.FileManager1.ShowItems`，无桌面总线服务时回退 `xdg-open <parentDir\|dir>`<br>&nbsp;&nbsp;- 前端 `WorkbenchFileRow.tsx` 根据服务端下发的平台能力动态显示「在访达中打开」/「在资源管理器中显示」/「在文件管理器中打开」。<br>• 扩展 `pickNativeDirectory()`：macOS 保持 `osascript`；Windows 使用隐藏窗口的无闪烁 PowerShell STA `FolderBrowserDialog`（或 `IFileOpenDialog`）；Linux 依次探测 `zenity --file-selection --directory` / `kdialog --getexistingdirectory`；不可用时均平滑回退内置 Web 目录选择器。<br>• 扩展 `browseLocalDirectories()`：Windows 下通过 `fs.statSync` 探测挂载盘符（`C:\`、`D:\` …）填入 `quickRoots`，解决跨盘选项目难题；同时在 `src/cli.ts:375` 使用无特殊字符转义风险的启动方式打开默认浏览器。 |
| **6. 系统代理探测** | `src/pi/net-proxy.ts:80-119` | 在环境变量（`HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY`）与 macOS `scutil --proxy` 之外，新增 Windows WinINET 注册表读取（`reg query "HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"`）：解析 `ProxyEnable`、`ProxyServer`（兼容全局 `host:port` 与分协议 `http=...;https=...`）及 `ProxyOverride`（映射为例外列表，包含 `<local>` → `localhost,127.0.0.1`），并保留 60s 内存缓存。 |
| **7. 文件权限、原子写与路径规范化** | `src/server/state-files.ts:25,61,65`<br>`src/shared/workspace-path.ts`<br>`src/server/workspace-inspector.ts` | • `win32` 下对 `chmodSync(0o700/0o600)` 显式跳过或安全兜底。<br>• `writeAtomicSecure()` 增加受 Windows 杀软/索引短时占用场景（`EPERM`/`EBUSY`）保护的有限次退避重试（例如 5 次、总计 <150ms）。<br>• 审计 `workspace-path.ts` 与 `workspace-inspector.ts` 的路径前缀判断，确保 Windows 盘符大小写（`c:\` vs `C:\`）、分隔符统一与 `realpathSync.native` 边界校验一致。 |
| **8. 跨平台安装器与托管 Pi 下载** | `install.sh` · `install.ps1`（新增）<br>`src/pi/install.ts:60-76` | • 新增 Windows 原生安装脚本 `install.ps1`（`irm ... \| iex`），完成 Node.js `>=20.11` 检查、Release 包或 npm 全局安装与 `piw setup`。<br>• 改造 `src/pi/install.ts`：下载优先使用代理感知的 Node 原生 `fetch` / `https` 流（不再硬依赖系统 `curl.exe`）；解压保留 `tar.exe` 并在缺少时于 Windows 回退 PowerShell `Expand-Archive`；保留全部 6 个 `platform-arch` SHA-256 校验；在 M1 立即将托管基线升级至 Pi `1.8.0` 并写入 §1.3 已核验的 6 平台 SHA-256，后续按 `AGENTS.md` §2 紧跟最新正式版。 |

### 3.3 三平台 CI 矩阵（`.github/workflows/ci.yml`）

将当前仅跑 `ubuntu-latest` 的 `.github/workflows/ci.yml` 升级为三操作系统 × 双 Node 版本验证矩阵：

```yaml
strategy:
  fail-fast: false
  matrix:
    os: [ubuntu-latest, macos-latest, windows-latest]
    node-version: [20, 22]
```

CI 内新增跨平台单元测试套件，重点覆盖：Windows `.cmd` shim 入口解析、盘符根目录枚举、WinINET 注册表输出解析、原子写入 `EPERM` 重试、`realpathSync` 大小写路径等价、`trust.json` 跨平台规范化以及 PTY 三层降级探测。

---

## §4 双作用域配置引擎与项目信任闭环

### 4.1 配置读写、校验与运行期生效闭环

```mermaid
sequenceDiagram
    actor User as "浏览器用户"
    participant UI as "ConfigWorkspace (Preact)"
    participant API as "HTTP API + CSRF"
    participant Val as "Schema Validator + Redactor"
    participant Store as "混合变更引擎 (Store / Pi CLI)"
    participant RT as "RuntimeManager"

    User->>UI: 切换作用域(全局/项目) 并修改配置或触发操作
    UI->>API: PUT /api/config/* 或 POST /api/packages/*
    API->>Val: 1. 路径沙箱与 CSRF 校验 / 2. 官方 Schema 校验 / 3. 脱敏哨兵回填
    alt 声明式配置文件
        Val->>Store: 合并保留未知字段 + 带重试原子写
    else 有状态动作 (install/oauth/probe)
        Val->>Store: 并发互斥锁下调用原生 Pi CLI
    end
    Store-->>RT: 通知配置已变更
    RT->>RT: 空闲会话立即重载；运行中会话标记 pendingConfigReload
    API-->>UI: 返回最新 { global, project, effective, sourceMap }
    RT-->>UI: WS 推送 config.updated / runtime.reload_pending
```

### 4.2 双作用域（Global vs Project）合并与继承模型

Pi Studio 在配置工作区顶部固定位置提供**情境化作用域槽位（Contextual Scope Slot）**：槽位内容**跟随当前面板真实的存储边界**，而不是对所有面板一律显示「全局 / 项目」切换器（对主题、语言这类浏览器本地设置，或 Provider 登录这类全局凭据，显示项目切换会误导用户）。槽位分三档，位置与尺寸保持不变，切换面板时不跳动：

| 档位 | 适用面板 | 槽位显示 |
| --- | --- | --- |
| **浏览器本地** | 外观与交互 | 只读徽章「当前浏览器」，说明不写入 Pi 配置文件 |
| **仅全局 Pi 配置 / 本地服务** | 本地服务与环境、Provider 认证与额度、自定义端点（`models.json`）、图片生成、项目信任与安全 | 只读徽章「当前 Pi 配置（`<agent-dir>`）」 |
| **支持项目覆写** | 模型目录与路由、扩展与包管理、MCP 服务器中心、技能、提示模板、工具/压缩/网络、上下文与系统提示、终端与 TUI | 交互式切换器 **[ 全局 `~/.pi/agent` \| 当前项目 `<name>/.pi` ]**；跳转到只读徽章面板再回来时，沿用用户上次的选择，不强制重置为全局 |

仅在「支持项目覆写」档位，服务端才计算并下发 `{ global, project, effective, sourceMap }` 四元组：

1. **只存在于全局的配置**（切换到项目作用域时清晰标注「全局生效 · 在所有项目中共享」，并给出快捷跳转）：  
   `models.json`、`auth.json`、`mcp-auth.json`、`trust.json`、`keybindings.json`。
2. **支持项目级覆写的配置**（支持在 UI 中看到每个字段当前的来源徽章：`全局继承` / `项目覆写` / `内置默认`，且对已覆写项提供一键 **「重置为全局继承」**）：
   - `settings.json`：对象类配置（如 `compaction`、`retry`、`branchSummary`、`codemode`、`notices`）按字段深度合并；标量以项目值优先；数组/资源类配置（`packages`、`extensions`、`skills`、`prompts`、`themes`）遵循 Pi 资源合并规则并保留 `+`/`-`/`!` 过滤语法。
   - `mcp.json`：完整覆盖 `mcp.schema.json` 的三种项目形态——① 新增项目独占服务器（`stdio`/`http`）、② 使用项目局部覆写对象（仅含 `enabled`、`exposure`、`toolExposure`）微调全局同名服务器（含 `-` 与 `_` 等价识别）、③ 覆写 `autoEnableCodemode`。注意 `auth: { provider }` 仅允许全局 `mcp.json`，UI 在项目作用域中禁用此选项以符合 Schema 约束。
   - `SYSTEM.md` / `APPEND_SYSTEM.md` / `prompts/` / `skills/` / `themes/`：支持分别维护全局与项目实例，并在总览显示有效优先级或同名覆盖提醒。
   - `AGENTS.override.md` / `AGENTS.md` / `CLAUDE.md`：按 Pi 实际加载链（`<agent-dir>` → 仓库祖先目录 → 当前项目根目录）逐级展示读取顺序与生效状态（且不误提示信任限制）。

### 4.3 官方 JSON Schema 验证与 Raw JSON 无损编辑

- 新增 `src/pi/schema-validator.ts`：**Schema 来源按实际连接的 Pi 决定**——优先加载该 Pi 安装包自带的 `schemas/*.schema.json`（npm 安装包随附），独立二进制未暴露 Schema 文件时回退到 Pi Studio 内置的 `1.8.0` Schema；界面同时标明「校验基准版本」与「实际连接的 Pi 版本」。
- **结构化写回保留策略**：所有表单写回必须执行 `read → schema/structural merge → preserve unknown keys & $schema → atomic write`，绝不丢弃用户手写或新版本 Pi 引入的字段。
- **结构化表单只强校验本次改动**：保存表单时，仅对**本次改动的字段及其直接关联约束**做阻断式校验（例如 `stdio`/`http` 的必填与互斥字段、项目局部覆写的字段白名单、`auth.provider` 仅限全局、Windows 下 `command` 不得内嵌参数）。文件里本次没碰的既有未知字段（包括未来 Pi 新增的字段）原样透传，**不会因此阻断保存**，最多给出非阻塞提示。例如用户只改某个 MCP 服务的 `description`，其余字段一律保持原样。这一点很关键：`mcp.schema.json` 与 `theme.schema.json` 的根对象均为 `additionalProperties: false`，整文件严格校验会误拦新版 Pi 的合法配置。
- **Raw JSON 全文校验分层**：语法错误、类型/枚举错误和安全契约违规（如 `sse`、项目级 `auth.provider`）为硬错误，阻断保存；当实际连接的 Pi 版本高于内置 Schema 版本时，由 `additionalProperties: false` 引起的「未知键」降级为「可确认后保存的警告」。
- **Raw JSON 切换模式**：高阶面板（`settings.json`、`mcp.json`、`models.json`、`keybindings.json`、`themes/*.json`）统一支持在「表单视图」与「Schema 校验 JSON 源码」之间切换；服务端校验后将错误指针（`jsonPath` + 原因）精准高亮回前端。

### 4.4 项目信任闭环（`trust.json` Visual Review Loop）

在终端使用 Pi 时，进入含 `.pi/` 的陌生目录会弹出信任确认；但在 `pi --mode rpc`（非交互模式）下，**Pi 会静默跳过未信任项目的 `.pi/*` 与非全局 `.agents/skills`**。v0.4.1 仅做只读检测，导致用户通过 Web 给项目写了 `.pi/mcp.json` 或 `.pi/extensions` 后极易“配置了却不生效”。

M2 新增 `src/pi/trust-store.ts`，与 Pi 官方 `core/trust-manager.ts` 保持字节与语义完全一致：

1. **数据与并发兼容**：
   - 文件位置：`<agent-dir>/trust.json`。
   - 键规范化：`canonicalizePath(resolve(dir))`，查找遵循**最近祖先路径优先**，写回时清理 Windows 大小写重复键并按 key 字典序输出。写入语义与 Pi 的 `ProjectTrustStore.setMany()` 一致：决策为 `true` / `false` 时写入该目录键，决策为 `null` 时**删除该目录键**（即「恢复继承」）。
   - 并发锁：遵循 `${trustPath}.lock` 锁约定，兼容与终端 Pi TUI 并发访问。
2. **安全审查 UX 闭环**：
   - **禁止静默自动批准**：即便用户在工作区进入项目作用域，也**绝不自动写 `trust.json`**。
   - 当检测到未信任（`status === "untrusted"`）或已拒绝（`status === "denied"`）的项目存在受保护资源时，在**对话顶栏项目状态条**、**配置 Scope Bar** 及**「项目信任与安全」面板**显示显眼提示。
   - 点击「审查并配置信任」弹出审查视图：按文件列出全部受门禁资源（`.pi/settings.json`、`.pi/mcp.json`、`.pi/extensions/*`、`.pi/skills/*`、`.pi/prompts/*`、`.pi/themes/*`、`.pi/SYSTEM.md`、`.pi/APPEND_SYSTEM.md`、`.agents/skills/*`），提供**只读内容安全预览**，并重点高亮可执行风险点（`extensions` JS 脚本、`mcp.json` 中的 `command`/`!cmd`、`settings.json` 中的 `shellCommandPrefix`/`shellPath`）。
   - 提供三个明确用户动作（均受 CSRF 校验），三者互相独立、语义不同：
     1. **信任此目录**（写入 `true`）。
     2. **拒绝信任**（写入 `false`）：独立的拒绝操作，即使上级目录已被信任，也能单独封锁某个子仓库。
     3. **恢复继承**（删除本目录记录）：Pi 的继承规则是「最近祖先优先」，删除子目录的 `false` 记录后，若上级目录已信任，子目录会**重新变为已信任**（见 Pi 的 `trust-manager.test.ts`「stores decisions and inherits from parent directories」）。因此点击前必须**实时计算并显示操作后的实际结果**，例如「将继承上级目录 `<parent>` 的『已信任』」「将继承上级目录 `<parent>` 的『已拒绝』」或「无上级规则，将回退到全局 `defaultProjectTrust`」，避免用户把它误解为「拒绝」。
   - 写完后自动重载该项目空闲会话，使 `.pi/*` 立即生效。

---

## §5 全宽配置工作区 UI 架构与核心交互模块

### 5.1 信息架构：从 `860×640` 弹窗升级为全宽配置工作区

把当前受限的 `SettingsModal.tsx` 升级为 `App.tsx` 内一级切换视图（`workspaceView: "chat" | "config"`）：
- **零上下文丢失**：切入配置工作区时不断开正在进行的会话 WebSocket 订阅，侧栏仍保留状态呼吸指示，随时点击左上返回或快捷键 `Cmd/Ctrl + ,` 秒回对话流。
- **沿用 Hallmark 静谧编辑视觉系统**：拒绝层层嵌套的卡片堆叠（card-in-card），采用「1px hairline 分隔线 + 清爽分组标题 + 至少 12px 中文可读正文字号 + 与现有四套调色板/深浅主题完全一致的语义 Token」。

```text
+---------------------------------------------------------------------------------------------------+
|  [← 返回对话]   Pi Studio 配置工作区     [ 作用域槽位：随面板变化 ]    信任状态: [● 已信任]  [保存] |
|                  槽位示例: 「当前浏览器」 / 「当前 Pi 配置」 / [ 全局 ~/.pi/agent | 当前项目 pi-web/.pi ]  |
+-----------------------+---------------------------------------------------------------------------+
| [快速搜索配置或扩展...] |  [ 表单视图 ]  [ JSON 源码 ]                           [ 恢复全局继承 ]  |
|                       |---------------------------------------------------------------------------|
| 一 · 工作台与服务      |                                                                           |
|   外观与交互           |   当前面板正文画布（单栏最大可读宽度 ~880px，平铺分区 + 1px 分隔线）           |
|   本地服务与环境       |   - 每条设置显示来源徽章（全局 / 项目覆写 / 默认）                             |
|                       |   - 受门禁但未信任的项目顶部锁定危险提示 + 审查抽屉入口                       |
| 二 · 模型与认证        |   - 底部常驻变更生效状态条                                                 |
|   模型目录与路由       |                                                                           |
|   Provider 认证与额度  |                                                                           |
|   自定义端点           |                                                                           |
|   图片生成             |                                                                           |
|                       |                                                                           |
| 三 · 扩展与能力        |                                                                           |
|   扩展与包管理         |                                                                           |
|   MCP 服务器中心       |                                                                           |
|   技能 (Skills)        |                                                                           |
|   提示模板 (Prompts)   |                                                                           |
|                       |                                                                           |
| 四 · 内核与安全        |                                                                           |
|   工具、压缩与网络     |                                                                           |
|   上下文与系统提示     |                                                                           |
|   项目信任与安全       |                                                                           |
|   终端与 TUI (高级)    |                                                                           |
+-----------------------+---------------------------------------------------------------------------+
```

### 5.2 四大分组与 14 个高聚焦面板设计

| 分组 | 面板 | 纳管能力与关键设计 |
| --- | --- | --- |
| **一 · 工作台与服务** | 1. 外观与交互 | 沿用主题（浅色/深色/跟随系统）、四套配色、UI/等宽字体与字号、界面语言与快捷键入口（本地浏览器偏好）。 |
| | 2. 本地服务与环境 | 服务状态（PID / `buildId` / 端口 / `--offline`）、托管/外部 Pi CLI 路径与版本、PTY 后端检测（`node-pty` / `python3` / 不可用指引）、系统代理感知状态、后台通知开关与安全重启。 |
| **二 · 模型与认证** | 3. 模型目录与路由 | `enabledModels` 收藏排序与作用域搜索、全局/项目 `defaultProvider` / `defaultModel` / `defaultThinkingLevel`、`modelThinkingLevels` 按模型锁定默认思考档位、`thinkingBudgets` 预算条、`虚拟模型`（Virtual Models）展示。 |
| | 4. Provider 认证与额度 | 官方 `pi auth` OAuth/API Key 登录退出、`!command` 凭据命令与环境变量检测标识、实时订阅额度 & 重置卡面板。 |
| | 5. 自定义端点 (`models.json`) | 保留并增强 Ollama / OpenAI / Anthropic 兼容预设，补全 `authHeader`、`headers`、`compat`、`cost`、`promptCache`、`samplingParams`、`samplingParamsByThinkingLevel`、`modelOverrides` 与 Schema Raw JSON 切换。 |
| | 6. 图片生成 | 复用并融合现有 `ImageGenerationSettings.tsx`（自动 / Pi 模型 / Codex App Server / Qoder ImageGen / 停用）。 |
| **三 · 扩展与能力** | 7. 扩展与包管理 | • 已安装包清单（`pi list`，区分全局/项目与来源 `npm:`/`git:`/本地路径），支持一键安装/更新/卸载。<br>• **官方内置能力开关**：`builtin:mcp`、`builtin:codemode`、`builtin:tool-search`、`builtin:llama.cpp`。<br>• **`pi config` 资源过滤矩阵**：为每个包展开四类资源勾选开关，写入 `+path` / `-path` / `!glob`。<br>• **Pi Studio 推荐预设**：自然收编现有 `ThirdPartyAgents.tsx`（Antigravity ACP、Qoder ACP），不再孤立弹窗。<br>• **社区包发现广场**：检索 npm `keywords:pi-package`（`--offline` 下自动隐藏联网搜索并给出说明）。 |
| | 8. MCP 服务器中心 | • 同时管理全局 `~/.pi/agent/mcp.json` 与项目 `.pi/mcp.json`（含项目局部覆写与 `autoEnableCodemode`）。<br>• `stdio`（命令/参数/工作目录/环境 `${VAR}` & `!cmd`）与 `http`/`streamable-http` 表单 builder + Raw JSON。<br>• 工具上下文经济性控制：`exposure`（`codemode` / `deferred` / `direct` / `hidden`）及单个工具 `toolExposure` 通配符/精确规则。<br>• 一键连通探针与返回工具列表查看、`pi mcp login/logout` 授权（含 `oauth` 与全局独占 `auth.provider`）。<br>• **`mcp.log` 诊断抽屉**、**Pi Studio 受管预设**（收编现有 `WebToolsSettings.tsx` 的 `pi-studio-web` / `pi-studio-browser`），以及**一键导入迁移器**。 |
| | 9. 技能 (`Skills`) | • 汇总显示 `<agent-dir>/skills`、`~/.agents/skills`、`.pi/skills`、祖先 `.agents/skills` 与安装包内技能，标注同名覆盖（shadowing）关系与 `enableSkillCommands` 开关。<br>• 内置 `SKILL.md` Markdown + YAML Frontmatter 编辑器（实时校验 `name` / `description` / `disable-model-invocation`）。 |
| | 10. 提示模板 (`Prompts`) | • 展示全局/项目/包内 `prompts/*.md`，内置模板编辑器与实时的 `$1` / `$2` / `$@` / `${@:N:L}` 展开效果模拟器。 |
| **四 · 内核与安全** | 11. 工具、压缩与网络 | • `defaultTools` 勾选器（`read` / `bash` / `powershell` / `edit` / `write` / `grep` / `find` / `ls` / `codemode` / `tool_search`）与 `codemode.{mode, inlineBudget}`。<br>• `compaction`（开关、保留/最近 Token、按模型覆写）与 `branchSummary`。<br>• `retry`、排队策略（`steeringMode` / `followUpMode`）、传输与网络（`transport` / `httpProxy` / `httpIdleTimeoutMs` / `websocketConnectTimeoutMs` / `cacheWarming`）、`images`、`notices` 与 `sessionDir`。 |
| | 12. 上下文与系统提示 | • 可视化追溯 `AGENTS.override.md` / `AGENTS.md` / `CLAUDE.md` 实际祖先加载链（点击即可编辑或新建）。<br>• 全局与项目 `SYSTEM.md` / `APPEND_SYSTEM.md` 内置编辑器（带全局覆盖 vs 追加提示差异提示）。 |
| | 13. 项目信任与安全 | 完整 `trust.json` 目录列表（已信任/已拒绝/跨项目祖先规则）、`.pi/*` 受保护资源安全预览、信任 / 拒绝 / 恢复继承（带结果预览），以及全局 `defaultProjectTrust`（`ask` / `always` / `never`，选择 `always` 时给出风险提示）。 |
| | 14. 终端与 TUI（高级） | `shellPath`、`shellCommandPrefix`、`externalEditor`、`tuiMode`、`fullscreen*`、`terminal.*`、`markdown.*`、`doubleEscapeAction`、`treeFilterMode` 等结构化表单；以及面向 `keybindings.json`（90+ 快捷键动作）和 `themes/*.json` 的 Schema 校验编辑器。 |

### 5.3 一键 MCP 导入迁移器（`src/pi/mcp-importer.ts`）

仅在用户显式点击「从其他工具导入 MCP」时执行只读扫描，支持以下 6 类本机源（自动适配 macOS / Windows / Linux 默认路径）：

1. **Claude Desktop**：`~/Library/Application Support/Claude/claude_desktop_config.json` · `%APPDATA%\Claude\claude_desktop_config.json` · `~/.config/Claude/claude_desktop_config.json`
2. **Claude Code**：`~/.claude.json` · `<project>/.mcp.json`
3. **Cursor**：`~/.cursor/mcp.json` · `<project>/.cursor/mcp.json`
4. **VS Code**：User `mcp.json`（三平台标准用户配置目录）· `<project>/.vscode/mcp.json`
5. **Codex**：`~/.codex/config.toml`（零额外重型依赖，内置聚焦 `[mcp_servers.*]` 的轻量 TOML 解析器）
6. **OpenCode**：`~/.config/opencode/opencode.json` · `<project>/opencode.json`

**导入安全与转换规则**：
- 自动映射 `stdio` 与 `http`/`streamable-http` 字段为 Pi 的 `mcp.schema.json` 格式（默认建议 `exposure: "codemode"` 以保护上下文窗口）。
- **导入后默认停用**：写入 `mcp.json` 的所有新导入条目一律带 `"enabled": false`。原因：Pi 在会话启动和 `/reload` 时会自动连接所有已启用的服务，若导入即启用，用户还没逐条复核，来自其他工具的本机 `stdio` 命令就会被拉起。导入完成后，MCP 列表顶部高亮这些新条目，每行提供「测试连接」和「启用」开关，用户确认后再启用。
- **遵循 Pi 1.8.0 Windows `cross-spawn` 规则**：若导入的 `command` 内嵌参数（如 `"npx -y foo"`），预览时自动拆分为 `command` + `args` 并标注；无法可靠拆分的条目标记为需人工修正，不静默写入。
- 明确识别旧版 `sse` 传输条目并标记「Pi 不支持传统 SSE，已跳过或需改配 Streamable HTTP」。
- 检测同名服务器冲突（严格按 Pi 规范把 `-` 与 `_` 视为同名冲突）并提供「跳过 / 覆盖 / 重命名」选择。
- 在预览列表中掩码识别出的疑似字面量密钥，提示并支持一键保留或改为 `${ENV_VAR}` 占位符后写入目标作用域 `mcp.json`。

### 5.4 npm `pi-package` 社区发现（`src/pi/package-registry.ts`）

- 当非 `--offline` 时，通过服务端走代理查询 `https://registry.npmjs.org/-/v1/search?text=keywords:pi-package`（10 分钟内存缓存 + 分页与排序），展示包名、最新版本、简介、作者与 npm 链接，并提供一键安装至全局或当前项目（`-l`）。
- 在 `--offline` 模式下彻底拦截外部查询并提示使用本地/缓存包路径安装。

---

## §6 后端模块映射、API 契约与安全边界

### 6.1 服务端与前端目标模块拓扑

```text
src/
├── platform/                       # [M1] 全平台抽象基座
│   ├── index.ts                    # 平台能力汇总 (getPlatformCapabilities)
│   ├── pty.ts                      # node-pty (optionalDep) -> python3 -> 降级态
│   ├── process.ts                  # Windows taskkill /T /F 与 POSIX 进程组清理
│   ├── shell.ts                    # 3-OS 交互默认 Shell 探测
│   ├── pi-spawn.ts                 # Windows .cmd shim 解析与直接 node 启动
│   └── fs-ui.ts                    # Finder / Explorer / xdg-open + 原生目录选择 + Win 盘符
├── pi/
│   ├── schema-validator.ts         # [M2] 5 套 Pi 官方 JSON Schema 验证器 + 未知字段透传合并
│   ├── config-store.ts             # [M2] 双作用域 settings/models 读取、sourceMap 与原子写
│   ├── trust-store.ts              # [M2] trust.json 并发安全读写与 .pi/* 资源审计预览
│   ├── context-files.ts            # [M2] AGENTS.md 祖先链 & SYSTEM.md 读写
│   ├── cli-bridge.ts               # [M3] 封装 pi install/remove/update/list/mcp 队列与 WS 进度
│   ├── package-manager.ts          # [M3] 包与内置项管理 + pi config +/-/! 过滤矩阵
│   ├── package-registry.ts         # [M4] npm keywords:pi-package 社区检索 (受 --offline 门禁)
│   ├── mcp-manager.ts              # [M3] mcp.json 双作用域合并、状态探针、oauth & mcp.log
│   ├── mcp-importer.ts             # [M3] 6 大本地 Agent MCP 扫描与安全迁移转换
│   ├── skills-store.ts             # [M4] 多源 Skills 盘点、冲突检测与 SKILL.md 编辑器
│   ├── prompts-store.ts            # [M4] prompts/*.md 读写与参数展开预览
│   ├── tui-config-store.ts         # [M4] keybindings.json 与 themes/*.json 校验读写
│   └── (既有增量改造: discovery.ts, install.ts, net-proxy.ts, settings-store.ts, provider-auth.ts)
└── server/
    └── (既有增量改造: state-files.ts, fs-browse.ts, terminal-manager.ts, runtime-manager.ts, http-server.ts)

web/src/components/config/          # [M2–M4] 全宽配置工作区组件群
├── ConfigWorkspace.tsx             # 顶层容器 (Chat <-> Config 秒切不断流)
├── ConfigNav.tsx                   # 4 大分组导航与搜索过滤
├── ScopeBar.tsx                    # 情境化作用域槽位（浏览器 / Pi 配置 / 全局-项目切换器） + Trust 状态胶囊 + 视图切换
├── SchemaJsonEditor.tsx            # 带 Schema 行内报错与密钥保护的 JSON 源码编辑器
├── MarkdownResourceEditor.tsx      # SKILL.md / prompts/*.md / AGENTS.md / SYSTEM.md 共用编辑器
├── TrustPanel.tsx                  # 项目信任审查、内容安全预览与信任/拒绝/恢复继承
├── CoreSettingsPanel.tsx           # 工具、codemode、压缩、重试与网络配置
├── PackagesPanel.tsx               # 包管理、内置项开关、过滤矩阵、社区广场与预设折叠
├── McpPanel.tsx & McpImportModal.tsx
├── SkillsPanel.tsx & PromptsPanel.tsx
├── ContextFilesPanel.tsx
└── TuiAdvancedPanel.tsx            # 终端、TUI、keybindings.json 与 themes/*.json
```

### 6.2 HTTP REST 与 WebSocket API 契约

所有写入类 HTTP 接口沿用既有的 `Host`/`Origin` + Cookie + `x-pi-web-csrf` 校验链，并按需通过现有 WS 通道广播状态更新：

| 端点 / 事件 | 职责说明 | 安全与校验约束 |
| --- | --- | --- |
| `GET /api/platform/capabilities` | 返回 OS、架构、PTY 后端（`node-pty`/`python3`/`none`）、文件管理器文案标签、原生目录选择能力、Pi 版本与特性位（`>=1.8` 能力开关） | 仅只读环境特征，不返回用户敏感 env |
| `GET /api/config/settings?projectId=...`<br>`PUT /api/config/settings` | 读取 `{ global, project, effective, sourceMap }`；按 `scope` 增量/全量保存并支持 `resetKeys` 清除项目覆写 | `settings.schema.json` 校验；保留未知字段；原子写入+空载/延迟会话重载 |
| `GET /api/config/raw?file=...&scope=...&projectId=...`<br>`PUT /api/config/raw` | 读写 `settings`、`mcp`、`models`、`keybindings`、`theme` 原始 JSON | **严禁暴露 `auth`/`mcp-auth`**；`models`/`mcp` 中凭据字段以哨兵值脱敏，PUT 未更改哨兵时不覆盖真实密钥 |
| `GET /api/trust`<br>`GET /api/trust/audit?projectId=...`<br>`POST /api/trust` · `DELETE /api/trust` | 列出 `trust.json` 决策；预览项目 `.pi/*` 受保护文件摘要与风险标记；写入 `true`/`false` 或恢复继承（删除本目录记录；响应附带操作后的实际生效结果） | 禁止自动批准；必须由用户显式触发且校验 `projectId` / 规范路径 |
| `GET /api/packages`<br>`POST /api/packages/{install,remove,update,filters}`<br>`GET /api/packages/registry?q=...` | 包列表（含全局/项目与过滤器）、调用 `pi install/remove/update`、`pi config` 过滤规则写入、npm 广场查询 | 全局锁防并发；`--offline` 下拦截联网安装与 registry；WS 推送 `package.progress` |
| `GET /api/mcp/servers` · `PUT` · `DELETE`<br>`POST /api/mcp/servers/:name/{test,login,logout}`<br>`GET /api/mcp/log`<br>`GET /api/mcp/import/scan` · `POST /api/mcp/import/apply` | 通用 MCP 增删改、项目局部覆写、连通性与工具列表探针、MCP OAuth 授权、`mcp.log` 查看及 6 端一键导入 | `mcp.schema.json` 校验；脱敏返回 `headers`/`env`/`clientSecret`；`auth.provider` 仅限全局；导入写前强制预览确认，导入条目一律 `enabled: false`。**`test` 为单服务隔离探针**：`pi mcp list --json` 会连接所有已启用服务且无按名过滤参数，因此探针在 `0700` 临时 agent 目录（经 `--agent-dir` 或 `PI_CODING_AGENT_DIR` 指定，已实测 `pi mcp list` 遵循该目录）中只写入被测的那一个服务并临时设为 `enabled: true`，在空临时工作目录运行，需要 OAuth / `auth.provider` 时仅拷贝该服务所需的最小凭据，结束后立即删除。这样既不会连带拉起其他 MCP 进程，也能在正式启用刚导入的停用条目之前先验证连通性与工具清单 |
| `GET/POST/PUT/DELETE /api/skills`<br>`GET/POST/PUT/DELETE /api/prompts`<br>`GET/PUT /api/context-files` | 多源 Skills 盘点与编辑、Prompt 模板编辑、祖先 `AGENTS.md` 链与 `SYSTEM.md` 读写 | 严格路径沙箱（仅限 `<agent-dir>` 或已登记项目的允许子路径，`realpathSync` 防符号链接逃逸） |
| `GET/PUT /api/config/keybindings`<br>`GET/PUT/DELETE /api/config/themes` | 键位与主题列表、CRUD 及 Schema 校验 | `keybindings.schema.json` & `theme.schema.json` 校验 |
| **WS 事件推送** | `config.updated`、`trust.updated`、`package.progress`、`mcp.status`、`runtime.reload_pending` | 增量同步多标签页，不漏报延迟重载状态 |

### 6.3 脱敏与权限防线清单

1. **凭据哨兵替换（Sentinel Redaction）**：`GET /api/config/raw` 与结构化接口读取 `models.json`（`apiKey`、`headers`）和 `mcp.json`（`headers`、`env`、`oauth.clientSecret`）时，若存在非环境变量/非占位值，将其替换为固定不可逆占位符 `__PI_STUDIO_REDACTED__`（同时标示“已配置”）。`PUT` 提交时若某字段仍等于该占位符，服务端自动回填磁盘原密文；只有用户输入新字符串或清空时才更新/删除。
2. **文件沙箱隔离**：Skill / Prompt / Theme / Context 文件写入严格限定在 `<agent-dir>/{skills,prompts,themes,AGENTS*.md,SYSTEM*.md,APPEND_SYSTEM.md}` 或已登记且路径校验通过的项目合法目录内，拒绝任何 `..` 穿越与外部符号链接逃逸。
3. **本地执行边界清晰告知**：对会在本机启动子进程或命令的字段（`mcpServers` `stdio.command`、`!cmd` 密钥解析命令、`shellCommandPrefix`、`packages` 安装、`.pi/extensions` 信任），UI 统一以醒目徽章标明「将执行本地命令」，由用户自主决定。

---

## §7 分阶段实施路线图、验收标准与版本规划

严格遵循 [AGENTS.md](../AGENTS.md) 语义化版本与文档同步约定（每个阶段合并前均须同步更新 [PI-INTEGRATION.md](../PI-INTEGRATION.md)、双语 [使用指南](../web/src/guide/content.ts)、[CHANGELOG.md](../CHANGELOG.md) 与 README，并通过全套构建测试）。

### M1（目标版本 `v0.5.0`）：全平台基座与 3-OS CI

- **交付物**：
  - **首项：Pi `1.8.0` 基线对齐**：`src/pi/install.ts`（`VERSION` 与 6 平台 `SHA256`）、`src/pi/discovery.ts`（参考版本与提示文案）、`test/fixtures/fake-pi.mjs` 与 `test/integration/real-pi-e2e.test.ts`、`PI-INTEGRATION.md`、`README.md` / `README.en.md`，并按 §1.3 的 1.8.0 适配清单逐项核查。
  - 抽取 `src/platform/`（`pty.ts` 接入 `node-pty` optionalDependency + `python3` 回退 + 能力降级；`shell.ts`；`pi-spawn.ts` 支持 Windows `.cmd` shim 直连 Node；`process.ts` 支持 Windows `taskkill /T /F` 树清理与信号安全；`fs-ui.ts` 支持三平台文件管理器打开、Windows/Linux 原生目录选择与 Windows 盘符 `quickRoots`）。
  - `src/pi/net-proxy.ts` 增加 Windows WinINET 注册表代理探测；`src/server/state-files.ts` 增加原子写入 `EPERM`/`EBUSY` 重试与 Windows `chmod` 兼容。
  - 新增 `install.ps1`；升级 `src/pi/install.ts` 支持 Node `fetch` 下载与解压回退。
  - 更新 `.github/workflows/ci.yml` 开启 `ubuntu-latest` / `macos-latest` / `windows-latest` × Node `20`/`22` 矩阵。
- **验收标准**：
  0. 托管安装得到的 Pi 为 `1.8.0`（SHA-256 校验通过），使用 Pi `1.8.0` 的真实 Pi 离线 E2E（`test/integration/real-pi-e2e.test.ts`）通过。
  1. 三大操作系统 CI Matrix（含 `windows-latest`）下 `npm run typecheck`、`npm run build`、`npx vitest run --exclude test/integration/real-pi-e2e.test.ts` 全绿通过。
  2. 在无 `python3` 环境下依赖 `node-pty` 正常提供交互终端；强制禁用 `node-pty` 与 `python3` 时界面降级提示清晰且服务不崩溃。
  3. Windows 环境下以 `npm` 全局安装后的 `pi.cmd` 可正常通过 `resolvePiBinary()` 与 `PiRpcProcess` 发起对话及结束清理无残留进程。

### M2（目标版本 `v0.6.0`）：全宽配置工作区、双作用域、项目信任与核心内核配置

- **交付物**：
  - `ConfigWorkspace` 全宽配置工作区替代 `SettingsModal`（无缝兼容并迁移现有外观、服务、模型、Auth、自定义端点、生图、网页工具与第三方 Agent）。
  - `schema-validator.ts` 与 `config-store.ts`（双作用域合并、来源徽章、一键重置继承、Schema Raw JSON 切换与无损写回）。
  - `trust-store.ts` 与 `TrustPanel.tsx`（`.pi/*` 全文件审查、内容安全预览、批准/拒绝/恢复继承闭环、`defaultProjectTrust`）。
  - 新增「工具、压缩与网络」面板与「上下文与系统提示（`AGENTS.md` 链 + `SYSTEM.md`）」面板。
- **验收标准**：
  1. 从对话流切换至配置工作区再切回，运行中会话不中断且草稿/滚动态保留。
  2. 对未信任的测试项目添加 `.pi/settings.json` 后，前端提示待审查；执行视觉审查并点击信任后，`trust.json` 格式与 Pi CLI 100% 互通，Pi 会话立即生效该项目设置。
  3. 通过浏览器实测与 Vitest 断言 `PUT /api/config/raw` 对 `models.json` 返回脱敏哨兵且不泄漏真实 `apiKey`，同时拒绝访问 `auth.json`。
  4. 在 `简体中文` 与 `English` 两种界面语言下，分别在宽屏（≥1280px）和窄窗（约 768–960px）检查配置工作区：顶部作用域槽位、信任状态胶囊和保存按钮的位置保持稳定，不出现换行挤压、截断重叠，切换面板（浏览器本地 / 仅全局 / 支持项目覆写三档）时槽位不跳动。
  5. 作用域槽位与面板的存储边界一致：外观面板只显示「当前浏览器」，Provider 登录等面板只显示「当前 Pi 配置」，只有支持项目覆写的面板才显示全局/项目切换器。
  6. `TrustPanel` 在点击「恢复继承」之前，显示操作后的实际生效结果（继承上级目录的信任 / 继承上级目录的拒绝 / 回退到 `defaultProjectTrust`），并以 Vitest 复现 Pi 的「删除子目录记录后重新继承上级信任」行为。
  7. 表单保存只校验本次改动：构造含未知字段的 `mcp.json` / `settings.json`，仅修改一个字段（例如 MCP 的 `description`）后保存成功，其余字段（包括未知字段）逐字节保留。

### M3（目标版本 `v0.7.0`）：扩展生态与通用 MCP 控制中心

- **交付物**：
  - `PackagesPanel.tsx` + `package-manager.ts` + `cli-bridge.ts`：完整支持 `pi install/remove/update/list`、全局/项目安装、`builtin:*` 开关、`pi config` 资源过滤矩阵，并将既有 `ThirdPartyAgents`（Qoder/Antigravity）折叠收纳为「官方推荐预设」。
  - `McpPanel.tsx` + `mcp-manager.ts`：全局与项目 `.pi/mcp.json`（含局部覆写）、`stdio`/`http` 编辑、`exposure`/`toolExposure` 矩阵、连通性与工具探针、`pi mcp login/logout`、`mcp.log` 查看，并将既有 `WebToolsSettings` 收纳为「Pi Studio 受管预设」。
  - `McpImportModal.tsx` + `mcp-importer.ts`：一键扫描迁移 Claude Desktop / Claude Code / Cursor / VS Code / Codex / OpenCode MCP 配置。
- **验收标准**：
  1. 在 Web UI 中安装测试 Pi 包后可执行单个资源文件级别的 `+`/`-` 开关并反映到 `settings.json`。
  2. 在项目作用域中对全局 MCP 服务器生成仅含 `{ enabled, exposure, toolExposure }` 的项目局部覆写条目且通过 `mcp.schema.json` 校验。
  3. 在构造的 Codex TOML 与 Cursor/Claude JSON 测试夹具上可准确预览迁移差异、拦截旧版 `sse` 提示并无损导入 `mcp.json`。
  4. 一键导入写入的条目默认 `enabled: false`；导入完成后、用户手动启用之前，不会启动任何本机 MCP 进程（可用带标记的 stdio 夹具验证无子进程产生）。
  5. 行内「测试连接」只连接被选中的那一个服务（包括刚导入、仍处于停用状态的条目），其他已启用服务不会被连接，临时 agent 目录在探针结束后被删除。

### M4（目标版本 `v0.8.0` → `v1.0.0`）：技能/提示词编辑、社区市场、高级认证与 TUI 完备覆盖

- **交付物**：
  - `SkillsPanel.tsx` + `skills-store.ts`（多源盘点、覆盖提醒、`SKILL.md` Frontmatter 校验编辑器）与 `PromptsPanel.tsx` + `prompts-store.ts`（`prompts/*.md` 编辑器 + 参数展开预览）。
  - `package-registry.ts`（npm `keywords:pi-package` 搜索安装，`--offline` 安全门禁）。
  - 完善 Provider 认证面板中的 `!command` 凭据命令与环境变量指示、全局密钥/端点细节补全，以及「终端与 TUI（高级）」面板（`shellPath`、`tuiMode`、`fullscreen*`、`terminal.*`、`keybindings.json`、`themes/*.json`）。
  - 紧跟届时最新 Pi CLI 正式版，同步托管安装包校验和、Schema 与全套中英文文档，达到 **`v1.0.0`** GA 里程碑。
- **验收标准**：
  1. 新建/编辑的 `SKILL.md` 与 `prompts/*.md` 立即可在对话栏 `/skill:` 与 `/` 命令补全菜单中被 Pi 识别调用。
  2. 修改 `keybindings.json` 或新增 `themes/*.json` 在服务端受对应 Schema 严格校验，非法按键/色值被精准定位拦截。
  3. 在 Linux、macOS、Windows 实机或 CI 验证完整链路无阻塞项。

---

## §8 关键风险与缓解策略

| 风险点 | 触发场景 | 缓解与兜底方案 |
| --- | --- | --- |
| **1. `node-pty` 预编译二进制缺失或编译失败** | Alpine musl 容器、小众架构或缺少本机编译工具链的环境 | 将 `node-pty` 设为 `optionalDependencies` 而非硬依赖；macOS/Linux 自动回退 `python3` POSIX PTY，纯无 PTY 环境由 `getPlatformCapabilities()` 降级提示而不影响主聊天与工作台核心功能。 |
| **2. Windows `.cmd` shim 吞参数与信号孤儿** | 直接 `spawn("pi.cmd", ..., { shell: true })` 会引入中间 `cmd.exe`，破坏 JSON 含空格/引号参数及终止清理 | `pi-spawn.ts` 解析 npm `.cmd` 内部脚本入口直接用 `node.exe <entry.js>` + `shell: false` 启动；退出统一走 `taskkill /PID <pid> /T /F` 进程树级联清理。 |
| **3. Windows 杀毒软件锁文件导致原子重命名报错** | Windows Defender / 搜索索引短暂占用新生成的 `.tmp` 或目标 `.json` | `writeAtomicSecure()` 统一封装 `EPERM`/`EBUSY` 短退避重试，避免偶发性保存失败或留下 `.tmp` 垃圾文件。 |
| **4. 紧跟 Pi 1.8.0+ 迭代与旧版 Pi 1.x 向下兼容** | Pi 发布新版本导致字段或默认值变化；用户本机仍是旧版 Pi 1.x | 按 `AGENTS.md` §2 的同步清单在每次 Pi 新版本发布时更新安装器、校验和、Schema、测试与文档；由 `resolvePiBinary()` 派生能力位，对旧版 Pi 给出非阻塞升级提示；写回 JSON 永远保留未知字段。 |
| **5. Raw JSON 源码视图诱发凭据泄漏或误覆写** | 用户打开 `models.json` / `mcp.json` 源码编辑时可能误暴露或误清空后端脱敏字段 | 采用服务端哨兵值机制（`__PI_STUDIO_REDACTED__`），从协议根源禁止密钥下发至前端，且永久屏蔽 `auth.json` 与 `mcp-auth.json` 源码读写接口。 |
| **6. 项目配置写了却因未信任而静默不生效** | 用户编辑了 `<project>/.pi/mcp.json` 或安装了项目包，但该目录尚未加入 `trust.json` | 服务端检测写入目录若为未信任项目，立即在 API 响应返回 `trustRequired: true`，前端高亮触发 `TrustPanel` 一键审查与信任闭环。 |
