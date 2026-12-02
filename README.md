<h1 align="center">Pi Studio (pi-web)</h1>

<p align="center">
  <strong>本地 Pi CLI 的 AI Coding Agent 桌面工作台（Web Workbench）</strong><br>
  <sub>官方 RPC 驱动 · 对话 / 文件 / Git Diff / 交互终端一体化 · 多 Provider 实时订阅额度 · 仅环回本地零遥测</sub>
</p>

<p align="center">
  <a href="README.md"><strong>简体中文</strong></a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-macOS%20(Verified)%20%7C%20Linux%20%26%20Win%20(Best--Effort)-0f172a?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Pi%20CLI-1.7.0%20RPC-1a5e57?style=flat-square" alt="Pi 1.7.0 RPC" />
  <img src="https://img.shields.io/badge/Stack-Node.js%20%C2%B7%20TypeScript%20%C2%B7%20Preact-0284c7?style=flat-square" alt="Stack" />
  <a href="https://github.com/LovelyYuumi/pi-web/releases"><img src="https://img.shields.io/github/v/release/LovelyYuumi/pi-web?style=flat-square&label=Release&color=0d9488" alt="Release" /></a>
  <a href="https://github.com/LovelyYuumi/pi-web/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/LovelyYuumi/pi-web/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="License: MIT" /></a>
</p>

---

## 为什么做 Pi Studio（pi-web）？

Terminal 里的 Pi 非常高效，但真实研发常常同时涉及：**长篇架构方案与富文本代码评审、跨多目录文件与 Git Diff 审查、随时运行构建命令的真实终端，以及多个 Agent/订阅的额度监控**。**Pi Studio（`pi-web`）** 无需 Electron 或外部容器，直接以官方 **Pi `1.7.0` `--mode rpc`** 为核心引擎，将本地 Pi 打造成一站式桌面 Web 工作台：

- **对话清晰、过程可控、富文本原生排版**：每轮将提问与 AST 语法高亮回答摆在前景，思考摘要与工具调用默认折叠按需展开；支持实时 `Decode TPS`、左侧对话导览条精确定位、以及表格/代码块/Callout 与 fenced Markdown 一键预览。
- **文件树、Git Diff 与可拖出双模式终端同屏协同**：右侧工作台不仅提供多目录只读文件预览与 Git 变更对比，还内建「会话同步控制台 + `@xterm/xterm` 真实 PTY Shell + 一键 Pi TUI 接管」，并且支持**随时停靠右侧（Pinned）或拖出为独立可缩放悬浮窗（Unpinned）且连接不断**。
- **多 Provider 订阅额度一目了然**：原生聚合 Antigravity（优先展示 `Gemini · 周额度`，折叠收纳第三方配额）与 OpenAI / 本机 Codex CLI 订阅额度及重置卡到期明细，顶栏胶囊实时汇总剩余比例。
- **零重配、跨项目单服务常驻**：直接复用你本机 Pi 已配好的模型、OAuth/API Key、扩展与原生 `.jsonl` 会话历史；多个仓库复用同一 `127.0.0.1` 本地守护进程，关闭浏览器标签页不中断运行中任务。

---

## 核心特性

### 1. 一体化 AI Agent 工作台（Pi Studio Workbench）
- **自适应工作台**：桌面可并排使用项目导航、对话和工作台。项目栏可按项目名、目录、会话标题或首条消息搜索。平板通过抽屉切换会话，同时对照对话与文件；手机打开后直接进入对话，工作台按需全屏显示。
- **富文本 Markdown & 代码块排版**：基于 `marked.lexer` + `lowlight` AST 实现无 `innerHTML` 语法高亮（支持复制、`换行/横向` 切换，以及 Markdown 代码块一键 `预览排版 / 源码` 切换）、带表头吸顶与对齐支持的响应式 GFM 表格（`.md-table-wrap`）、GitHub 风格 `[!NOTE]` / `[!WARNING]` 等提示框及任务列表。
- **结果优先、按轮归组 & 输出速率（TPS）**：每轮仅在存在思考摘要或工具调用时展示简洁的原生 `<details>` 过程条；点击工具调用触及的文件路径可直接跳转右侧预览；每轮展示 `Decode TPS`（剔除首字 TTFT 与工具耗时），悬停 `(i)` 查看公式。
- **ChatGPT 风格对话快捷导航条**：多轮对话且宽屏时，对话区左侧自动浮现极简刻度导航条；悬停刻度展示提问与回复摘要浮卡，点击精准平滑跳转并高亮目标轮次。
- **纯 Pi 原生 Provider 额度看板 + 本机 Codex CLI 订阅联动**：顶栏多 Provider 额度胶囊（如 `额度 70% · 90%`）、弹出面板与「设置 → Provider 认证」卡片统一展示。Antigravity 优先突出 `Gemini · 周额度` 与 `5小时` 主配额，并将 `Claude & GPT` 额度折叠收纳；当 Pi 使用 `openai` OAuth 或未单独登录 `openai-codex` 时，自动关联本机 Codex CLI（`~/.codex/auth.json`）同步 ChatGPT 订阅额度、套餐与「重置卡」可用明细（`/wham/rate-limit-reset-credits`），离线/异常时优雅兜底至 `~/.codex/sessions/` 最新 `rate_limits`，消除重复 `OpenAI` 卡片；其余无公开额度接口项自动汇总本机 Pi 今日/7天 Token 用量。
- **工作台双模式终端 & Dock Pinned / Unpinned**：右侧工作台第 4 个 `终端` 页签支持两种模式无缝切换——**「会话同步控制台」**与左侧对话流双向实时同步消息、`/命令` 与工具日志；**「交互 Shell (PTY)」**基于 `@xterm/xterm` 运行项目真实 Shell 并支持**一键「Pi TUI 接管 ↔ 归还 Web」**（挂起 RPC 移交至原生 `pi`，退出后自动恢复对话）。同时支持点击或拖拽标题栏**随时在「工作台停靠（Pinned）」↔「独立悬浮可缩放窗口 / 最小化（Unpinned）」之间无缝切换且连接不断**。
- **全局工作流快捷键**：提供全套 `e.code` 跨布局快捷键及原生 `<dialog>` 速查面板：`⌘B` 左侧栏、`⌥⌘B` / `⌘\` 右侧工作台、`⌘J` / ``Ctrl+` `` 终端、`⌘K` 过滤会话、`⌥⌘N` 新建会话、`⌘,` 设置中心、`⌥⌘T` 切明暗主题、`⌘/` 打开快捷键速查。
- **底部一体化选择器 & 设置中心**：左下角单一弹出选择器整合模型切换、思考强度与上下文窗口预设；在「设置 → 外观与排版」可选择青瓷、蓝晒、琥珀和鸢尾，每套配色都支持浅色、深色与跟随系统。这里还可选择6 类离线 UI/正文字体、6 类等宽代码字体及 3 档字号密度配置。

### 2. 单用户守护进程与原生会话连续性
- **Pi 原生 JSONL 唯一权威**：只为活跃会话按需启动 `pi --mode rpc`，不维护第二份聊天历史，草稿会话在首条消息前不落盘。
- **多标签同源与断线恢复**：多个浏览器标签页观察同一条写入进程；`clientRequestId` 并发去重防止双击或重试引发重复模型调用；运行中支持 `Follow-up` / `Steer` 排队及 `clear_queue + abort` 文本回填。
- **空闲自动回收与崩溃区分**：空闲且非运行/非等待输入的 Pi 子进程默认 15 分钟自动回收；清晰区分 WebSocket 断线与 Pi 子进程崩溃，崩溃后显式标为“已中断”并支持从已保存历史一键恢复。

### 3. 本机安全模型（不止于 localhost）
- **严格环回 + 源校验**：仅绑定 `127.0.0.1`；校验 `Host`、`Origin`、`HttpOnly; SameSite=Strict` 会话 Cookie 与 `x-pi-web-csrf`。
- **一次性授权交接**：CLI 与后台服务使用 `0600` 高熵 `control.token` 通信；自动打开浏览器时通过 URL `#fragment` 传递 60 秒单次有效 `handoffCode`，前端换取 Cookie 后立即擦除 URL。
- **零凭证透传 & XSS 防护**：仅在服务端本机查询各 Provider 订阅额度时按需只读本地认证/会话状态，向浏览器下发的数据严格裁剪所有 `apiKey`、`token`、`accountId` 与 `headers`；Markdown 基于 `marked.lexer` + `lowlight` 转为纯 Preact 虚拟 DOM（零 `innerHTML`），禁用 `javascript:` / `data:` 危险链接并启用严格 `script-src 'self'` CSP。

---

## 快速安装与使用

### 前置要求
- **Node.js**：`>= 20.11.0`（已在 macOS + Node `v24.14.1` 实测）
- **Pi CLI**：已安装并可在终端运行 `pi --version`（目标与实测版本：**Pi `1.7.0`**）

### 安装

#### 方式一：一键安装脚本（推荐，一行命令完成）

```sh
curl -fsSL https://raw.githubusercontent.com/LovelyYuumi/pi-web/main/install.sh | bash
```

脚本会自动检测 `Node.js >= 20.11.0`，优先拉取最新 GitHub Release 安装包；若当前尚无 Release，则自动下载 `main` 分支源码并在临时目录完成构建与全局安装，用完即清理临时文件。

#### 方式二：从 GitHub Releases 压缩包手动安装

前往 [Releases](https://github.com/LovelyYuumi/pi-web/releases) 下载最新 `pi-web-*.tgz` 后执行：

```sh
npm install -g ./pi-web-0.2.0.tgz
```

#### 方式三：从源码克隆构建

```sh
git clone https://github.com/LovelyYuumi/pi-web.git
cd pi-web
npm install
npm run build
npm link
```

### 日常使用

```sh
# 在当前项目目录启动或复用本地服务，并自动打开浏览器
pi-web

# 打开指定仓库（复用同一后台服务，与上一个项目会话隔离）
pi-web /path/to/another-repo

# 不自动打开浏览器，打印访问地址与 60 秒一次性配对码
pi-web --no-open

# 查看本地服务状态、已打开项目与运行中会话
pi-web status

# 重启本地后台服务（更新版本或配置后生效；存在运行中任务时会提示确认）
pi-web restart
pi-web restart --force

# 停止本地服务（存在运行中任务时会先提示确认）
pi-web stop
pi-web stop --force

# 检查并更新到最新 GitHub Release
pi-web update --check
pi-web update
```

### 恢复 CLI 历史会话
- 在左侧栏历史列表点击任意条即可恢复续聊，所有新内容继续写入 Pi 原生 JSONL。
- 在「设置 → 外观」切换简体中文和 English，即时生效。首次配对页面也有语言选项。语言偏好保存在当前浏览器，聊天原文、文件名和终端输出保持原样。
- 回答末尾的「本轮修改」汇总 Pi 本轮成功执行的 edit 和 write。点击文件名可打开预览，展开「本轮编辑差异」可查看当时记录的内容，「工作区差异」可查看此刻的 Git 状态。重复编辑按文件合并，增删行数按操作累加。实时编辑也可合并已确认指向同一目标的别名，恢复历史时按 Pi 记录的路径分组。整文件写入缺少原始内容时只列文件名。运行过 Shell 命令的轮次另有工作区入口，可查看命令或手工操作留下的改动。恢复历史时，原文件身份无法验证就只展示可确认的信息。
- 在同一标签页切换会话时，未发送的文字和图片会留在各自的输入框里。同一项目、同一工作目录再次点「新建会话」，也能接着写尚未发送的第一条消息。刷新或关闭页面会清空草稿。
- **重要提示**：若该历史会话此刻仍在另一个终端 `pi` TUI 中打开，请先退出该终端会话再在浏览器中恢复，避免外部进程与浏览器进程同时写入同一会话文件。

---

## CLI 参数速查

| 命令 / 参数 | 说明 |
|---|---|
| `pi-web [目录]` | 打开指定项目目录（缺省为当前工作目录） |
| `pi-web status` | 查看本地后台服务、项目与活跃会话状态 |
| `pi-web restart [--force]` | 平滑重启本地后台服务；存在活跃任务时先提示确认 |
| `pi-web stop [--force]` | 停止本地服务；存在运行/等待中任务时要求确认 |
| `pi-web update [--check] [--yes]` | 检查 GitHub 最新 Release 并按安装方式自动更新 |
| `--no-open` | 不自动打开浏览器，打印访问 URL 与 60s 一次性配对码 |
| `--port <端口号>` | 指定监听端口（`0~65535`）；默认优先 `4721` 并在占用时回退 |
| `--pi-bin <路径>` | 显式指定 `pi` 可执行文件路径（默认从 `PATH` 查找） |
| `--idle-timeout <分钟>` | 空闲 Pi 子进程回收时间，默认 `15` 分钟；`0` 表示禁用 |
| `--foreground` | 在当前终端前台运行，便于调试 |
| `--approve` / `--no-approve` | 显式向 Pi 传递项目信任覆盖开关 |

---

## 已验证版本、性能与边界

- **实测环境**：macOS · Node `v24.14.1` · npm `11.11.0` · Pi `1.7.0`。Linux 与 Windows 已按跨平台路径兼容编写（`xdg-open` / `cmd /c start`），但尚未实测。
- **本地开销实测**（使用可重复模拟流将客户端/服务端转发耗时与不可控模型耗时分开测量，300 次流式 `turn_delta` 广播）：`p50 = 0.039ms`、`p95 = 0.094ms`、`max = 0.529ms`。
- **已知边界**：
  1. 无法接管外部独立终端里正在运行的 `pi` TUI 会话，需先退出该外部终端会话再在浏览器恢复；但在 Pi Studio 内置工作台「终端」页签中，可通过一键「Pi TUI 接管 ↔ 归还 Web」安全切换同一会话。
  2. `/settings`、`/hotkeys`、`/tree`、`/trust`、`/login` 等仅在 TUI 存在的内置命令无法通过 RPC 执行，输入框输入时会主动提示。
  3. 遵循 Pi `docs/security.md` 项目信任机制，遇到未信任的 `.pi/` 本地资源时不自动 `--approve`，仅做只读提示。
  4. `ctx.ui.custom()` 在 Pi RPC 模式下返回 `undefined`；若遇到不支持的交互请求，`pi-web` 会自动取消并通知用户以防卡死。

---

## 本地开发、测试与打包

```sh
npm install
npm run typecheck    # 校验服务端与前端 TypeScript 类型
npm run build        # 编译 dist/ 服务端与静态前端产物
npm test             # 全量测试（单测 + 假 Pi 集成 + 安全 + 真实 Pi 1.7.0 离线 E2E + 延迟基准）
npm pack             # 生成独立可分发 npm tarball
```

更多架构细节与模块职责请参阅 [ARCHITECTURE.md](ARCHITECTURE.md)。

---

## 版本管理与发布规范

**v0.2.0** 增加逐轮文件审阅、简体中文与 English 切换、四套配色和统一选择菜单，并修复跨会话草稿与快速切换问题。[完整更新日志](CHANGELOG.md)

- **初始基线版本**：**`v0.1.0`**（以 [package.json](package.json) 与 Git Tag `v*` 为准）。
- **双层版本机制**：
  1. **语义化版本（SemVer）**：由 `package.json` 的 `version` 与 Git Tag `vX.Y.Z` 定义，供 `pi-web --version`、`pi-web status`、`pi-web update` 及一键安装脚本识别，并决定 GitHub Release 产物版本号（`pi-web-X.Y.Z.tgz`）。
  2. **本地构建指纹（`buildId`）**：由 [src/server/build-fingerprint.ts](src/server/build-fingerprint.ts) 计算 16 位 SHA-256 指纹，用于在本地研发迭代未升版本号时自动识别后台守护进程与当前磁盘构建产物的差异并提示热重启。
- **后续版本递进规则**（详见 [AGENTS.md](AGENTS.md)）：
  - **Patch（`0.1.x`）**：Bug 修复、UI/CSS 打磨、配额解析优化、文档与测试补齐。
  - **Minor（`0.x.0`）**：向后兼容的新功能（如新工作台能力、新快捷键、新 Provider 适配等）。
  - **Major（`x.0.0`）**：破坏性 CLI 参数、API/WS 协议或状态目录格式变更。
- **发布流程**：同步更新 `package.json` 与 `package-lock.json` 版本号并提交至 `main`，随后推送带注释标签 `git tag -a vX.Y.Z -m "Release vX.Y.Z" && git push origin vX.Y.Z`，由 [.github/workflows/release.yml](.github/workflows/release.yml) 自动校验、打包并发布 GitHub Release；严禁覆盖或重打已发布的 `v*` 标签。

---

## 演进路线（Roadmap）

- **v0.1.0（首个正式版本）**：单用户后台守护进程（`pi-web status/restart/stop/update` 与一键安装脚本）、Pi `1.7.0` 严格 LF-only RPC 适配、多目录项目与右侧去嵌套工作台（概览 / 文件 / Git 变更 / 双模式终端与 Dock Pinned-Unpinned 悬浮拖出 + Pi TUI 一键接管）、AST + `lowlight` 语法高亮 Markdown（零 `innerHTML`）、左侧对话导览条、`Google Antigravity (ACP)` 与 `OpenAI (Codex)` 实时订阅额度及重置卡明细、模型/认证/自定义端点设置中心、全局快捷键体系、亮/暗主题与多字体排版、本机 Cookie+CSRF 安全交接与中英双语文档。
- **后续计划**：Linux / Windows 实测与 CI 覆盖、会话分支树可视化查看（`get_tree`）、会话导出预览与更多键盘快捷键。

---

## 开源协议

本项目基于 **MIT License** 开源，详见 [LICENSE](LICENSE)。
