<h1 align="center">pi-web</h1>

<p align="center">
  <strong>本地 Pi CLI 的静谧编辑室桌面浏览器客户端</strong><br>
  <sub>官方 RPC 协议驱动 · 按轮折叠过程 · 跨项目单服务复用 · 仅环回本地零遥测</sub>
</p>

<p align="center">
  <a href="README.md"><strong>简体中文</strong></a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-macOS%20(Verified)%20%7C%20Linux%20%26%20Win%20(Best--Effort)-0f172a?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Pi%20CLI-1.7.0%20RPC-1a5e57?style=flat-square" alt="Pi 1.7.0 RPC" />
  <img src="https://img.shields.io/badge/Stack-Node.js%20%C2%B7%20TypeScript%20%C2%B7%20Preact-0284c7?style=flat-square" alt="Stack" />
  <a href="https://github.com/LovelyYuumi/pi-web/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/LovelyYuumi/pi-web/ci.yml?style=flat-square&label=CI" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981?style=flat-square" alt="License: MIT" /></a>
</p>

---

## 为什么做 pi-web？

Terminal 里的 Pi 非常高效，但在处理长回答、频繁查看文件/命令输出以及跨多个仓库来回切换时，终端卷轴很容易被工具日志淹没。`pi-web` 不是把终端搬进浏览器，而是把 **Pi 1.7.0** 包装成一块安静、克制的桌面工作台：

- **每次提问都能安静地看结果，需要时再展开这一轮的过程**：每轮对话将用户提问和助手回答摆在前景，把工具调用、命令输出与 Pi 实际提供的思考摘要收进该轮独立的折叠条（默认收起），长输出分段加载、绝不抢夺阅读滚动位置。
- **零重配、零额外依赖**：不修改 Pi 源码、不替换 `pi` 命令、不要求 Electron / Docker / 插件；直接复用你本机 Pi 已配好的模型、订阅、API Key、扩展和原生会话记录。
- **跨项目单服务常驻**：在项目 A 执行 `pi-web` 后再在项目 B 执行 `pi-web`，自动复用同一后台守护进程，项目目录与会话历史严格隔离；关闭浏览器标签页不会中断正在运行的任务，重新打开即可接回现场。

---

## 核心特性

### 1. 静谧工作台界面（Quiet Editorial Workbench）
- **三栏 AI Agent Harness 布局**：左侧为 Antigravity 风格的可折叠「Projects → 会话」树形导航（支持 Web 端直接新建项目、添加多个本地目录与指定默认主目录）；中间为现代 Agent 对话流（右对齐精简提问气泡、无冗余“提问/完成”标签、有过程时才渲染极简可展开时间线）；右侧为宽屏默认展开、可拖拽调宽的只读工作台（`概览` / `文件` / `变更` + 多标签源码与 Git Diff 预览）。
- **结果优先、按轮归组 & 输出速率（TPS）**：每轮仅在存在思考摘要或工具调用时展示简洁的原生 `<details>` 过程条（默认收起、带耗时与工具计数，纯文本直出回答不刷屏）；点击工具调用触及的文件路径可直接跳转右侧预览。每轮完成后在复制按钮旁实时展示准确的纯解码输出速度 `Decode TPS`（剔除首字 TTFT 与工具耗时），悬停或点击 `(i)` 可查看完整公式与明细。
- **ChatGPT 风格对话快捷导航条**：多轮对话且宽屏时，对话区左侧自动浮现极简刻度导航条；鼠标悬停任意刻度即展开对应轮次的「提问 + 回答摘要」预览卡片，点击平滑跳转并高亮定位，长对话回溯一触即达。
- **纯 Pi 原生 Provider 额度看板**：顶栏右上角提供紧凑额度胶囊，并在「设置中心 → Provider 认证」卡片内嵌额度进度条。完全基于官方 `pi auth` / 扩展机制与供应商官方接口独立查询（支持 Antigravity ACP、OpenAI Codex、Kimi Coding、MiniMax、z.ai / GLM、OpenRouter、DeepSeek 等），支持代理穿透与缓存退避；无公开额度接口的已登录 Provider（如 Qwen Token Plan、自定义端点）自动聚合本机 `~/.pi/agent/sessions/` 今日与近 7 天 Token 用量。
- **底部一体化选择器 & 设置中心**：将**模型选择、思考强度与上下文窗口预设**（支持 `默认 / 128K / 200K / 256K / 500K / 1M` 一键切换与自定义 `K` 值，直接写入 `~/.pi/agent/models.json`）整合进左下角单一弹出选择器；`ModelPicker` 默认按 `~/.pi/agent/settings.json` 的 `enabledModels` 过滤（支持一键切换「显示全部」），并在右下角配备语义化 `<progress>` 环形上下文占用指示器；侧栏底部「设置」中心支持外观排版、常用模型勾选/置顶排序、官方 `pi auth` Provider 认证及 `models.json` 自定义端点管理。
- **不抢滚动 + 长内容保护**：用户在底部时跟随新 token，向上回看旧历史时原地锁住视口并弹出 `↓ 回到最新`；服务端对单次工具输出封顶 `256 KB`（首屏 `4 KB` 预览 + 按需分页拉取）。
- **醒目扩展交互与命令发现**：自动从 Pi `get_commands` 发现 `/fast`、Skill 与 Prompt 模板；`confirm` / `select` / `input` / `editor` 请求直接置顶于输入框上方，绝不藏在折叠栏或自动同意；中文输入法选词回车防误触。
- **双主题切换与多字体排版**：顶栏与侧栏提供一键亮色/暗色即时切换；在「设置中心 → 外观与排版」支持「跟随系统 / 浅色 / 深色」三态选择、**6 种界面与正文字体**（系统默认、人文无衬线、圆体亲和、编辑室衬线、典雅书卷、极客等宽）、**6 种代码等宽字体**（系统等宽、JetBrains Mono、Fira Code、Menlo、PT Mono、Monaco）以及 **3 档阅读字号密度**（紧凑 / 标准 / 舒展），全部基于离线字体栈零外网依赖，并配合 `theme-init.js` 实现首屏无闪烁加载。

### 2. 单用户守护进程与原生会话连续性
- **Pi 原生 JSONL 唯一权威**：只为活跃会话按需启动 `pi --mode rpc`，不维护第二份聊天历史，草稿会话在首条消息前不落盘。
- **多标签同源与断线恢复**：多个浏览器标签页观察同一条写入进程；`clientRequestId` 并发去重防止双击或重试引发重复模型调用；运行中支持 `Follow-up` / `Steer` 排队及 `clear_queue + abort` 文本回填。
- **空闲自动回收与崩溃区分**：空闲且非运行/非等待输入的 Pi 子进程默认 15 分钟自动回收；清晰区分 WebSocket 断线与 Pi 子进程崩溃，崩溃后显式标为“已中断”并支持从已保存历史一键恢复。

### 3. 本机安全模型（不止于 localhost）
- **严格环回 + 源校验**：仅绑定 `127.0.0.1`；校验 `Host`、`Origin`、`HttpOnly; SameSite=Strict` 会话 Cookie 与 `x-pi-web-csrf`。
- **一次性授权交接**：CLI 与后台服务使用 `0600` 高熵 `control.token` 通信；自动打开浏览器时通过 URL `#fragment` 传递 60 秒单次有效 `handoffCode`，前端换取 Cookie 后立即擦除 URL。
- **零凭证透传 & XSS 防护**：绝不读取 `~/.pi/agent/auth*`，向浏览器下发的模型信息裁剪 `apiKey`/`baseUrl`/`headers`；Markdown 基于 `marked.lexer` 转为纯 Preact 虚拟 DOM（零 `innerHTML`），禁用 `javascript:` / `data:` 危险链接并启用 `script-src 'self'` CSP。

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
npm install -g ./pi-web-0.1.0.tgz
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
- **重要提示**：若该历史会话此刻仍在另一个终端 `pi` TUI 中打开，请先退出该终端会话再在浏览器中恢复，避免外部进程与浏览器进程同时写入同一会话文件。

---

## CLI 参数速查

| 命令 / 参数 | 说明 |
|---|---|
| `pi-web [目录]` | 打开指定项目目录（缺省为当前工作目录） |
| `pi-web status` | 查看本地后台服务、项目与活跃会话状态 |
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
  1. 无法接管仍在运行的外部终端 `pi` TUI 会话；仅支持恢复已退出的 CLI 会话。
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

## 演进路线（Roadmap）

- **v0.1.0（当前版本）**：单用户后台守护进程、Pi `1.7.0` 严格 LF-only RPC 适配、多目录项目与右侧只读工作台（概览 / 文件 / 变更）、模型与 `pi auth` / `models.json` 设置中心、亮/暗主题与多字体排版定制、按轮折叠过程与置顶扩展确认、本机 Cookie+CSRF 安全交接、`pi-web status/stop/update` 与中英双语文档。
- **后续计划**：Linux / Windows 实测与 CI 覆盖、会话分支树可视化查看（`get_tree`）、会话导出预览与更多键盘快捷键。

---

## 开源协议

本项目基于 **MIT License** 开源，详见 [LICENSE](LICENSE)。
