# 更新日志

这里按版本记录 Pi Studio 的用户可见变化。开发中的条目放在「未发布」，发布时归入带日期的版本，并按需分为新增、改进、修复。

## 未发布

## [0.9.0] - 2026-12-05

### 新增

- 支持多 Agent 角色预设与主从并行 Subagents（[`multi-agent.mjs`](extensions/multi-agent.mjs) / [`SubagentManager`](src/server/subagent-manager.ts) / [`AgentsPanel`](web/src/components/config/AgentsPanel.tsx)）：
  - 新增双作用域 Markdown + YAML Frontmatter 角色管理（`.pi/agents/*.md` 与 `~/.pi/agent/agents/*.md`，兼容发现 `.agents/agents/*.md` 与 `.claude/agents/*.md`），内置 `researcher`、`coder`、`reviewer`，在「设置 → 扩展与生态 → Agent 角色」支持可视化配置 `--tools`、专属模型、思考档位与系统提示词。
  - 新增 `run_subagent` / `run_subagents` 并行子 Agent 工具（最多 4 并发、独立 `--no-session` 临时进程、禁止递归嵌套）以及 `/agent <角色> <任务>`、`/team <协作任务>` 斜杠命令与输入胶囊标签。
  - 对话内嵌实时子 Agent 状态卡片（[`SubagentRuns`](web/src/components/SubagentRuns.tsx)），支持单项取消、计时与点击卡片在右侧工作台动态标签页查看完整流式输出、思考过程与工具调用轨迹。
- 设置页独立 History Path 路由（[`url-route.ts`](web/src/lib/url-route.ts)）：使用 `/settings/<panel>?project=...&scope=project&mode=json` 独立路径管理全部配置页（支持 `/settings/custom-endpoints` 等语义别名、旧版 `#view=config` 自动规范化跳转、浏览器前进/后退与「返回对话」记忆），并在无激活聊天会话时通过 `sessionKey=__global__` 连接 WebSocket 实时接收配置广播。
- 支持工作台预览与在线编辑项目外文件：取消原先对项目外路径的无条件拦截，新增 `GET/PUT /api/external-file` 与 `POST /api/external-preview-session`，支持在右侧工作台「项目外」标签页及「变更」面板中直接查看源码、Markdown 软换行渲染、隔离 HTML 沙箱预览及在线编辑（含 `mtimeMs` 并发校验）；继续永久 `403` 拦截 `auth.json`、`mcp-auth.json`、`.ssh/*`、`.gnupg/*`、`.aws/credentials`、`*.pem`/`*.key` 等高危凭据，并对 `models.json`、`mcp.json`、`.env*` 自动脱敏且保持只读。

### 改进

- 全链路配置热更新与缓存失效优化（[`ConfigWatcher`](src/server/config-watcher.ts) / [`useConfigAutoRefresh`](web/src/components/config/useConfigAutoRefresh.tsx)）：
  - 后端跨平台监听全局 `<agent-dir>`、`~/.agents/*`、`~/.claude/agents` 及已登记项目 `.pi/` 目录，外部工具或 AI 改完 `models.json`、`settings.json`、`auth.json`、`mcp.json`、Skill/Prompt/Agent/Theme 文件后即时失效 Auth/Quota/生图缓存、重载空闲运行时并在 `getAvailableModelsSnapshot` 比对磁盘配置签名，及时更新 Web 端模型目录与自定义端点列表。
  - 所有配置面板与 JSON Schema 编辑器统一接入面板激活、窗口聚焦及 WebSocket `config_updated` 自动刷新；当用户表单存在未保存草稿时通过顶部非破坏性横幅保护草稿并提供一键重载。
- 历史会话列表复用未变化的 JSONL 文件摘要。Pi CLI 追加消息、重命名或在本地移动、删除会话文件时，已打开的项目会话列表和归档视图会按变动刷新。配置变更按受影响的资源刷新，隐藏面板在再次打开时同步。

### 修复

- 修复窄屏设置正文和操作按钮被裁切的问题。返回对话时恢复键盘焦点，窄屏导航抽屉关闭后将焦点落在导航入口。
- 项目 Agent 角色通过项目信任判断后才参与同名覆盖和任务派发。项目信任面板可审查 `.pi`、`.agents` 和 `.claude` 中的项目角色文件。
- 停止主会话或主会话异常退出时取消待执行和运行中的子 Agent。恢复会话前等待旧子进程退出。
- Linux 上外部编辑、替换或新增嵌套的 `SKILL.md` 后，Skill 列表与空闲会话会自动更新。
- 项目内外的 HTML 沙箱预览限制对认证文件、私钥及 `models.json`、`mcp.json`、`.env*` 等受保护配置的访问。普通页面资源仍可通过相对路径加载。

## [0.8.0] - 2026-12-05

### 新增

- 支持 [`/goal`](extensions/goal-mode.mjs) 自主目标模式（达成验收才停）：支持 `/goal [--max-rounds N] <目标描述>`、`/goal status`、`/goal stop` 与行内命令标签，注册结构化 `goal_complete`（需提供验证命令输出）/ `goal_blocked` 工具；在输入框上方展示实时轮次与耗时控制条及一键「停止目标」按钮，并在会话 JSONL 分支持久化状态以便重开恢复。
- 支持 [`/export`](extensions/session-export.mjs) 跨 Agent 会话交接与原始记录导出：`/export [侧重点]` 引导 Agent 以只读方式生成带接力前缀、关键文件清单与自动脱敏的跨 Agent Handoff 文档，卡片提供「一键复制交接提示词」「下载 .md」「保存到工作区（并在工作台打开）」；同时支持 `/export --raw` 零 Token 导出原始 Markdown、顶栏导出下拉菜单及侧栏历史会话菜单一键导出（[`session-export.ts`](src/pi/session-export.ts)）。
- 新增全量 URL Hash 路由（[`url-route.ts`](web/src/lib/url-route.ts)）：将当前项目、会话 ID、主视图（对话 / 设置 / 归档）、设置面板/作用域/JSON 视图/TUI 子页以及工作台标签与预览文件双向同步至地址栏 Hash，全面支持浏览器刷新保留与前进/后退导航（同时兼容 `#code=...` 登录握手）。

### 修复

- 修复工作台「文件」页签默认隐藏以 `.` 开头的目录与文件导致 Agent 在隐藏目录中创建的文件刷新后仍不可见的问题：目录树现默认展示 dot 目录与文件（仍过滤 `.git`、`node_modules`、`.DS_Store` 及凭据文件）并在文件过滤栏旁提供一键切换「显示/隐藏以 `.` 开头的文件和目录」开关，同时在会话变更与结束时自动刷新已展开目录树；另将 `/goal` 目标模式控制横幅移入 `.composer-inner`，与输入边框宽度严格对齐。
- 修复「设置 → 上下文与提示词」中全局 `~/.pi/agent/AGENTS.md`（及全局 `CLAUDE.md`/`SYSTEM.md`）为 dotfiles/跨工具符号链接时被无条件拦截报错“拒绝通过符号链接读取或写入受限配置路径”的问题：[`path-guard.ts`](src/pi/path-guard.ts) 与 [`context-files.ts`](src/pi/context-files.ts) 现对用户 `$HOME` 内非敏感 `.md` 目标放行读取与原子编辑（保存时直接写入真实目标文件并保留软链本身，界面展示「软链 → 真实路径」提示），项目与祖先目录 `.pi/*` 仍保持严格软链隔离。

## [0.7.1] - 2026-12-04

### 改进

- 全面重构「设置中心」（[`ConfigWorkspace`](web/src/components/config/ConfigWorkspace.tsx) / [config.css](web/src/styles/config.css)）14 个面板的交互与视觉细节：
  - 将「Skill 技能」「提示词模板」「上下文与提示词」「CLI 主题文件」升级为视口定高双栏工作台（`.cfg-split-pane` + 左右独立滚动），滚动列表到底部时右侧详情与编辑器始终贴合可见。
  - **Skill 技能**新增关键词搜索、来源过滤胶囊（全部 / 可编辑 / 只读）、两行描述截断、路径一键复制、只读来源默认 Markdown 渲染阅读视图及骨架模板。
  - **提示词模板**用带 `/review`、`/test`、`/explain` 起步卡片与参数语法提示的引导舞台取代双空框，编辑区新增可点击插入的变量胶囊与斜杠命令实时沙箱。
  - 统一优化 **MCP 服务**（空状态引导、去嵌套表单与日志框）、**包与扩展**（搜索栏排版对齐）、**CLI 快捷键**（匹配/覆写计数与单行重置）、**项目信任**与**自定义端点**预设排布。
- 统一配置中心所有下拉选择器为定制 [`Select`](web/src/components/Select.tsx) 组件（「核心参数 → 缓存预热」「MCP 服务 → 暴露策略」「MCP 导入冲突策略」），全面消除残留的原生 `<select>` 样式。
- 优化右侧工作台 Markdown 编辑与阅读体验：点击工具栏「保存」/「覆盖保存」保存成功后自动退出编辑态并恢复原先的预览/源码视图（`⌘S` / `Ctrl+S` 保持连续编辑不退出，辅助按钮清晰标注「取消 / 退出编辑」）；查看及编辑 Markdown 源码时启用软自动换行且不再产生横向滚动条。
- 长回复流式追加时复用已解析的 Markdown 段落与节点，思考文本只刷新相应的对话轮次；编辑长文件时复用行号，配置搜索只更新导航，归档列表首次打开时只请求一次。

### 修复

- 修复对话页在向上翻阅历史记录后发送消息（或发送多行文本）时因 Chromium `scroll`/`ResizeObserver` 时序竞态导致不自动置底的问题：发送即触发平滑/同步置底，同时继续尊重用户主动向上滚动查阅历史的操作。
- 修复 YAML Frontmatter 多行块标量解析：新增 [`frontmatter.ts`](src/pi/frontmatter.ts) 支持 `|`、`|-`、`|+`、`>`、`>-`、`>+` 与转义引号，解决 `SKILL.md` / `prompts/*.md` 中多行 `description: |` 在列表中显示为字面量 `|` 的问题；同步修复 Skill 与提示词模板保存后草稿提示条未即时清零的问题。
- 修复 [`install.sh`](install.sh) 在 macOS 自带 GNU Bash 3.2 + `set -u` 下未设置 `GITHUB_TOKEN`/`GH_TOKEN` 时展开空数组 `CURL_API_HEADERS[@]: unbound variable` 报错中止的问题（改用无数组辅助函数，并在 `releases/latest` 重定向探测不支持 `HEAD` 时回退 `GET`），新增基于真实 `/bin/bash` 运行环境的自动化回归测试 [`install-script.test.ts`](test/unit/install-script.test.ts)。

## [0.7.0] - 2026-12-04

### 新增

- 实现项目级会话归属隔离：通过内置扩展 [`project-session-scope.mjs`](extensions/project-session-scope.mjs) 为 Web 会话（及 Pi TUI 接管会话）写入原生 `pi-studio:project` 元数据条目并持久化至 `projects.json` 的 `sessionOwners`（完全兼容终端 `pi` CLI）；不同项目即使共享同一主目录或附加目录，会话列表、归档、恢复与删除也会按项目严格隔离，新建项目、新增重叠目录、修改默认主目录或移除关联项目均不会继承或泄漏旧项目的会话。
- 新增右侧工作台文件源码在线编辑（`PUT /api/projects/:id/file`）：支持行号对齐编辑区、`⌘S` 保存、多路径未保存确认、`mtimeMs` + `size` 乐观并发冲突保护、同目录 `O_EXCL` 原子替换、全链路符号链接拦截、`auth.json`/`mcp-auth.json` 读写 `403` 永久隔离与 `models.json`/`mcp.json` 自动脱敏只读提示；所有打开的文件页签均提供手动刷新按钮，并在页面可见时通过 2 秒轻量 `sinceMtimeMs`/`sinceSize` 轮询、窗口聚焦及流式轮次结束实时同步磁盘更新。
- 升级工作台文件树右键与行操作菜单（参考 Codex / ChatGPT 桌面交互）：目录与文件均支持系统文件管理器打开、复制完整路径、复制相对路径、直接编辑文件与一键「添加到聊天」，兼容 macOS `Ctrl+Click` 与剪贴板回退。

### 改进

- 长对话与大文件预览前端性能优化：引入 [`SessionViewStore`](web/src/lib/session-view-store.ts) 按浏览器绘制帧（rAF）批量刷新流式回复、思考与工具输出；复用已渲染的 Markdown 与源码语法高亮节点；工作台拖拽直接更新 `--wb-width` 减少重排抖动；配置中心改为首次打开时按需加载以降低首屏脚本体积。
- 重构 `ask_question` 交互形态：从居中全屏遮罩弹窗调整为**输入框上方的非模态停靠面板**，在不遮挡对话历史的前提下支持多题切换、单选 / 多选、自定义输入与折叠收起，并保持应用全局快捷键、设置保存与 `Esc` 操作不受阻塞。

## [0.6.1] - 2026-12-04

### 修复

- 修复 `piw update` 在共享出口 IP 下触发 GitHub API 匿名限流返回 `HTTP 403` 的问题：自动携带环境变量 `GITHUB_TOKEN` / `GH_TOKEN`（仅发送给 `api.github.com`）；遇到 `403` / `429` / `5xx` 或 API 网络不可达时，自动降级通过 `github.com/<repo>/releases/latest` 的 `302` 重定向提取最新版本号与 `.tgz` 下载链接（不消耗 API 配额），并在真正失败时输出限流原因、预计重置时间及 `GITHUB_TOKEN` 提示。
- 同步优化 [`install.sh`](install.sh) 与 [`install.ps1`](install.ps1)：支持 `GITHUB_TOKEN` / `GH_TOKEN` 认证与 `releases/latest` 重定向免限流降级，预构建包不可达时安全回退源码构建，不再因安装脚本严格模式直接中止。

## [0.6.0] - 2026-12-04

### 新增

- 新增内置 Pi 扩展命令 [`/grill-me`](extensions/grill-me.mjs)：输入 `/grill-me [主题]`（支持行内标签与附带图片）可引导 Agent 先调研代码细节，再按决策树逐分支、一次一题通过 `ask_question` 与用户对齐方案。
- 新增内置 Pi 扩展工具 `ask_question` 与 Top-Layer 原生 `<dialog>` 结构化提问弹窗：支持多题分步切换、单选 / 多选、推荐项徽标、自由补充「其他」输入、临时收起查阅对话上下文以及在轮次过程面板回看问答结果。
- 优化消息气泡与回复操作栏交互：为用户提问气泡下方新增一键复制图标，气泡下方的时钟图标悬浮/聚焦查看发送时间；将 Agent 回复下方收拢为纯图标「复制」与「回答详情」按钮（详情浮层内置发送与完成时间并适配无吞吐指标的历史轮次），去除冗余文字与重复时钟图标。
- 新增右侧工作台本地 HTML 文件沙箱实时预览（`/preview/:token/`，严格不授予 `allow-same-origin`）、自动刷新、源码/渲染切换与「在浏览器中打开」入口，以及右上角一键最大化 / 还原工作台分栏（`⌥⌘M` / `⇧⌘M`）。
- 支持在模型流式输出过程中直接打开底部模型选择器切换模型或思考强度，并提示将在下一次模型调用或下一轮追问生效（修复 `setModel` 期间覆盖流式状态的竞态）。
- 新增 Pi CLI 版本落后检测与托管切换通道：当本机 `PATH` 中的 Pi 低于参考基线 `1.8.0` 时，在 `piw setup`、`piw status` 与「配置中心 → 本地服务」显示升级警告及绕过内网 npm 镜像指北，并支持一键下载切换到 SHA-256 校验通过的官方独立 `1.8.0` 发布包（`piw setup --managed && piw restart` 或页面按钮）。
- 升级运行中发送模式为持久化「排队追问 / 立即发送」切换：切换偏好持久化到浏览器并在跨会话与刷新后保持；选择「立即发送」可在不等待 Pi 思考完成或破坏排队追问队列的前提下立即中止当前生成并发送新消息。

### 改进

- 首次打开网页时右侧工作台默认保持收起状态以突出对话空间；手动点击「工作台」打开或收起后，浏览器会记住选择并在下次访问时沿用。
- 重构「已归档的会话」为独立工作区视图（替换原居中简陋弹窗），支持关键词搜索、多目录筛选、展示首条消息摘要 / 目录 / 时间与消息数，并支持一键恢复或唤起独立确认弹窗永久删除。
- 调整侧栏项目行右侧动作按钮顺序为「新建会话（`+`）→ 管理目录 → 归档会话」，更符合高频使用习惯。
- 升级原生目录选择器支持 macOS 访达与 Linux zenity 一次多选目录添加，并将项目创建及管理界面中设为默认的主目录自动置顶展示（服务端持久化同步排序）。
- 优化工作台「变更」页签与多目录项目文件变更识别：多授权目录场景不再误判为「项目外」；遇到真正位于授权目录之外的文件或越界路径时，不再弹出红色 403 报错，改为展示清晰的安全边界说明与一键「管理项目目录」入口，新增/移除项目目录后实时刷新当前会话快照与工作台预览。

### 修复

- 修复通过 `write` / `edit` 修改授权项目目录外文件（如 `~/.npmrc`）时被 Diff 存储过滤后从「文件变更」摘要与 `sessionFileChanges` 消失的问题：现将以「项目外」摘要形式计入变更列表和行数统计，同时保持工作台 Diff / Revert / 文件读取接口对项目外路径严格 `403` 隔离。

## [0.5.1] - 2026-12-04

### 修复

- 修复 Windows 环境下经 npm 全局安装的 Qoder CLI（`.cmd` 包装脚本）未被 `findQoder` 识别的问题，直接解析入口 JS 脚本通过 Node 启动，无法解析时回退 `cmd.exe`。
- 修复 Windows NTFS 上 `lstatSync.ctimeMs`（高精度内核时间）与 `Date.now()`（15.6ms 系统时钟粒度）微小偏差及 8.3 短路径规范化导致的历史轮次文件 Diff 校验误判问题。

## [0.5.0] - 2026-12-04

### 新增

- 开始支持 macOS、Linux 和 Windows 三个系统：新增 `install.ps1`（PowerShell 一行命令安装），CI 在三个系统和 Node 20、22 上运行。
- 交互终端和登录流程改用可选依赖 `@lydell/node-pty`（含 Windows ConPTY，无需 Python）。macOS 和 Linux 上它不可用时回退到 `python3`，都不可用时终端入口会说明原因，对话和工作台不受影响。「设置 → 本地服务」显示当前运行环境和终端后端。
- 文件树的「在访达中打开」扩展到 Windows 和 Linux，菜单按系统显示为「在资源管理器中显示」或「在文件管理器中打开」。添加项目目录时，Windows 和 Linux 也可使用系统的目录选择框，Windows 的网页目录选择器会列出各盘符。
- 新增 **全屏图片灯箱预览（`ImageLightbox`）**：对话中已发送的截图与图片、输入框待发送缩略图、AI 生成图片及工作台图片预览统一支持点击打开原生 Top-Layer 全屏灯箱，提供滚轮与按钮缩放（`25%–500%`）、双击/按键切换 `1:1` 与适应窗口、放大后鼠标拖拽平移、同组多图 `← / →` 连续浏览、CSP 安全的剪贴板复制与原图下载，并可在灯箱内一键跳转工作台定位文件。
- 新增 **全屏配置控制中心**（按 `工作台 / 模型与认证 / Pi 核心与安全 / 扩展与生态` 四组 14 个面板组织，保留对话输入草稿与滚动位置）：
  - **上下文作用域栏与双作用域管理**：支持 `全局 ~/.pi` 与 `当前项目 (.pi/*)` 双向读取与局部覆写，标注配置来源并支持一键「恢复继承全局」。
  - **Pi `1.8.0` JSON Schema 校验与脱敏**：内置 Pi `1.8.0` 五套官方 Schema（`settings` / `mcp` / `models` / `keybindings` / `theme`），严格锁定 `auth.json`/`mcp-auth.json`（403），`models.json` 与 `mcp.json` 凭据脱敏为占位符并在保存时原位回填。
  - **项目信任可视化审计**：展示 `.pi/*` 与 `.agents/skills` 风险标签及脱敏内容预览，支持「信任 / 拒绝信任 / 恢复继承（含继承结果实时预览）」与 `defaultProjectTrust` 管理。
  - **上下文与系统提示词链**：查看与编辑 `AGENTS.override.md`、`AGENTS.md`、`CLAUDE.md` 祖先链路及全局/项目 `SYSTEM.md`、`APPEND_SYSTEM.md`。
  - **包管理、MCP 控制中心与六端迁移**：支持 `pi install/remove/update`、`builtin:*` 开关、`pi config` 资源筛选与 npm 社区搜索；支持全局/项目 `mcp.json`、单服隔离「测试连接」、OAuth PTY 登录、`mcp.log` 查看及从 Claude Desktop / Claude Code / Cursor / VS Code / Codex / OpenCode 一键迁移（默认 `enabled: false` 与 Pi `1.8.0` `command`/`args` 自动拆分）。
  - **Skills、提示词模板与 TUI 高级设置**：支持多来源 `SKILL.md` Frontmatter 校验与遮蔽提示、`prompts/*.md` 参数展开实时预览、`keybindings.json` 及 `themes/*.json` 编辑器。
- 新增 **对话轮次文件变更追踪、跨轮连续审查与悬浮概览**：
  - 内置 Pi 扩展 `turn-file-tracker.mjs` 在 `tool_call` 写盘前异步/同步零竞态捕获 `write` / `edit` 改前快照与首次 `bash` / `powershell` 的 Git 工作区脏文件基线（仅写会话私有临时目录，不写入原生 JSONL）。
  - 服务端新增纯 TypeScript 行级 Unified Diff 引擎与会话 LRU 快照缓存（单文件 `<= 2 MiB`，会话 `<= 16 MiB`），支持同轮及跨轮聚合净差异 `+N -M`（含历史 `write` 行数统计），**Git 与非 Git 目录**均可在工作台查看双列真实行号高亮 Diff。
  - 新增 `GET /api/sessions/:key/session-diff`、`GET /api/sessions/:key/turns/:turnId/diff` 与 `POST /api/sessions/:key/turns/:turnId/revert`（含 CSRF、固定根目录真实路径与符号链接逃逸拦截、`auth.json`/`mcp-auth.json` 403 拦截与 `mcp.json`/`models.json`/`.env*` Diff 脱敏，以及 `write`/`edit` 保留 POSIX 权限位的两阶段原子回滚与 `afterHash` 冲突检测；纯 `bash`/`powershell` Git 推断改动为只读审查）；每轮底部重构为默认折叠单行极简摘要卡配一键「审查」流，工作台「变更」页签支持「本会话 / Git 工作区」连续上下文件 Diff 审阅，工作台关闭时宽屏右上角提供可隐藏的悬浮「概览」迷你卡实时汇总本会话净改动。
- 新增 `GET /api/platform/capabilities`，返回服务端系统、终端后端、文件管理器类型以及随 Pi 版本变化的功能开关。

### 改进

- Pi CLI 基线升级到 `1.8.0`：托管安装的 Pi 改为官方 `1.8.0` 发布包（6 个平台均已核对校验和），低于 `1.8` 的 Pi 会给出非阻塞升级提示。
- Windows 上能识别 npm 安装的 `pi.cmd`，直接用 Node 启动它的入口，不再经过 `cmd.exe`。关闭或取消 Pi、安装器和登录子进程时会清理整棵进程树，不再残留 MCP 子进程。
- 下载 Pi 发布包在没有 `curl` 或下载失败时改用 Node 自带的 HTTPS（支持代理和重定向）；Windows 上 `tar` 失败时回退到 PowerShell `Expand-Archive`。
- 额度查询和下载会读取 Windows 系统代理。状态文件写入遇到杀毒软件短暂占用时会有限次重试。项目信任检查和文件路径比较在 Windows 上不再区分盘符大小写。

- 优化使用指南页（`guide.html`）的视觉舒适度与长文阅读节奏：新增吸顶阅读顶栏、滚动进度指示条与深浅色一键切换按钮；重构 Hero 区 `piw` 命令卡片以适配浅色、深色与全部四套配色，取消截图上的悬浮遮挡按钮并改为底部雅致图框条。
- 改用编号时间线展示「快速开始」，并在「项目、对话与 Skill」等章节采用双栏透气网格排版与可一键复制的示例命令条；更新中英文指南中关于侧栏驻留状态圆点的说明，并为大图灯箱补全 Top-Layer 动效与 `prefers-reduced-motion` 适配。
- 对工作台界面进行整体视觉与交互重构：内置自托管 `Inter Variable` 与 `JetBrains Mono Variable`（Latin WOFF2，零外链 CDN），收敛全站字重至 `400 / 500 / 600`、消除半像素字号并区分深浅色抗锯齿与中英字距；同步精简顶栏（无边框轻量控件、空会话去分割线、隐藏被动空闲徽标与重复目录胶囊、防止窄栏截断标题）、模型选择器（修复嵌套聚焦绿环、隐藏冗长参数与折叠上下文窗口覆写）、生图按钮独立图标及侧栏顶部轻量化。
- 修复英文模式下顶栏「Workbench」按钮与状态徽章被固定宽度截断的问题；将空会话首屏精简为居中极简品牌徽标与单行项目问候（悬停项目名可查看完整路径），移除固定任务卡片以减少首屏视觉噪音。
- 简化输入区底部键盘提示视觉噪音，并将每轮「本轮修改」重构为按有无真实改动按需出现的紧凑卡片（彻底消除只读 Shell 轮次的免责横条噪音）；消除静态样式门禁全部阻断项并补齐高对比（Forced Colors）与减弱动态（Reduced Motion）支持。

### 修复

- 加固文件变更追踪与 Git 边界处理：在进入路径规范化前跳过符号链接与非常规文件（`lstatSync` + 单描述符 `openSync(O_NOFOLLOW)`）；合并 `git status --porcelain` 中的同路径 `D ` + `??` 条目，并在轮内出现 `git commit` 或 `git rm --cached` 时回溯 `headCommit` 与 `preDirty` 基线。
- 加固安全回滚与权限隔离：`write`/`edit` 回滚改为会话级写锁串行化 + 全目标两阶段预检 + 保留 POSIX 文件模式的同目录原子写回，禁止回滚纯 Shell Git 推断改动，严格拒绝畸形/自相矛盾路径选择器（`400`），并在会话压缩后按 `toolCallIds` 严格 `1:1` 重建轮次映射。
- 修复 Safari 下图片灯箱「复制图片」因异步 `await` 丢失手势上下文的问题，以及 `1:1` 原图缩放切换、文件预览在文件被删后未清空、审查页跨轮 Diff 状态错配与流式输出时重复重排历史轮次列表的性能问题。

## [0.4.1] - 2026-12-03

### 改进

- 会话行显示加载状态，菜单根据状态提供「加载会话」或「卸载会话」。
- 「删除会话」经确认后永久删除本地记录。归档会话仍可恢复，旧版回收站中的会话可在归档入口管理。

### 修复

- 操作同一会话的多个副本时，加载和删除会准确对应所选记录。其他标签页的变更也会在重新连接后更新到侧栏。

## [0.4.0] - 2026-12-03

### 新增

- 侧栏底部增加内置「使用指南」。指南可离线查阅操作步骤和可放大的实际截图，目录随阅读位置更新，页内可切换简体中文和 English。
- 从会话菜单卸载空闲的 Pi 进程，保留会话记录。重新打开或发送消息时可接着使用。
- 排队追问逐条显示。点击「引导」，可把指定的追问和附件插入当前任务，Pi 在这批工具调用结束后收到。
- 在 macOS 的「工作台 → 文件」里，右键或打开行菜单，可以在访达中打开目录或定位文件。

### 改进

- 侧栏用底色标出当前会话，右侧仅在运行或等待输入时显示状态。简体中文和 English 的侧栏底部按钮都保持同一行。
- 顶栏保留一个主题切换按钮，在桌面、平板和手机的会话视图中可用。

## [0.3.0] - 2026-12-03

### 新增

- 设置中心新增第三方 Agent 接入，支持 Google Antigravity 和 Qoder 国际版。可安装 Pi 扩展、打开官方浏览器登录、检查账号并查看可选模型。
- Qoder 使用官方 CLI 的 ACP 模式和账号 Credits，复用已有 CLI 登录。接入后可在 Pi 的 `/login`、`/model` 和 Pi Studio 模型选择器中使用。
- 右上角额度面板可读取 Qoder 国际版官方 Credits，包括订阅额度及个人或组织资源包，并可打开官方用量明细。
- 设置中心新增「网页工具」，可一键启用或停用联网搜索、网页抓取和独立 Chromium。启用后，本机 Pi CLI 和 Pi Studio 共用这套工具。
- 同一「网页工具」开关也适用于 Qoder 和 Antigravity 模型。Qoder 通过 ACP 会话加载工具，Antigravity 通过 Pi 的 MCP 桥接使用工具。
- 点击回答中的项目文件链接可在工作台打开文件并跳转指定行。公开网页链接可在工作台阅读正文，也可以用当前浏览器打开原网页。
- 安装和首次启动时可检测 Pi CLI。缺失时下载并校验官方发布包，安装到 Pi Studio 的本地目录。
- 网页工具可通过 Playwright 官方扩展连接你授权的 Google Chrome 标签页，沿用该标签页的登录态。
- 会话支持归档、移入回收站、恢复、永久删除和复制为新会话。
- 设置中心可选择 Pi 生图模型、已登录的 Codex CLI 或 Qoder · ImageGen。Qoder 使用已有 CLI 登录，手动选中后使用该账号的 Credits。生成的图片可以在对话与工作台查看或下载。
- 可开启后台任务完成通知，直接从桌面通知回到会话。

### 改进

- Pi Studio 的主命令改为 `piw`。新版安装包同时提供兼容入口 `pi-web`。帮助、安装提示和文档使用 `piw`。
- 会话的「···」在当前行旁展开复制、归档和移入回收站操作。归档后可从提示查看或撤销。移入回收站前可确认或取消。
- 直接用自然语言在对话中请求生图，Agent 可调用设置中的生图模型。Qoder 通过 ACP 会话的 MCP 工具调用同一能力。
- Pi Studio 通过 Antigravity ACP 仅提供 Gemini 选项，并为会话启用普通审批模式。
- 模型管理按 Provider 折叠列表。搜索和供应商筛选会展开匹配结果。
- 右侧网页阅读器保留标题、段落、链接、列表和代码块等结构，支持页内导航、前进、后退和刷新。
- 思考和工具调用按回复中的实际位置分组折叠。当前步骤只显示一处运行状态。
- `/generate-image` 和已安装的 `/skill:名称` 显示为正文里的可移除标签，保留插入位置并随文字换行。Skill 可以与生图标签一起使用。发送后，右侧气泡显示标签和正文。历史记录也适用。
- 输出速度详情显示本轮使用的模型、供应商、思考强度及已采集的模型配置。历史回复可查看 Pi 记录中的模型信息。

### 修复

- 从 Pi Studio 移除项目后，在原目录直接运行 `piw` 不会重新添加项目。可从界面添加项目，或用 `piw .` 主动重新添加。
- Codex 生图支持接收直接返回的图片。提交前连接异常可以重连一次，提示区分会话建立失败、生成中断、登录、额度和内容审核拦截。
- 工作台文件树显示 `.pi-studio-images`，对话中的生成文件地址可点击预览。预览栏支持复制完整路径。

## [0.2.0] - 2026-12-03

### 新增

- 回答末尾列出 Pi 在本轮成功编辑或写入的文件，支持展开、逐个标记已查看、打开文件、查看本轮编辑记录及当前 Git 差异。增删行数来自工具记录。整文件写入缺少对照时显示说明，执行过 Shell 的轮次可直接打开工作区变更。
- 配对页、首次打开项目和设置中心支持简体中文与 English。切换语言时保留草稿与对话原文，浏览器记住语言偏好。
- 可选择青瓷、蓝晒、琥珀、鸢尾四套配色，每套支持浅色、深色和跟随系统。工作台、提示和终端随主题更新。

### 改进

- 语言、默认思考强度和自定义端点的 API 协议使用统一的主题化选择菜单，支持键盘导航、输入字符定位和触屏操作。
- 项目和会话可按名称、目录或首条消息搜索。当前会话使用浅底与短竖线标记，目录管理使用文件夹树图标，操作提示支持鼠标悬停、键盘聚焦和 Esc 关闭。
- 新会话显示工作目录，提供了解项目、审查改动和运行测试三个可编辑的起始提问。
- 手机直接进入对话，工作台按需全屏显示。平板可对照对话与文件，桌面记住调整后的工作台宽度。长对话跳转尊重系统的减少动态效果偏好。
- 终端、代码高亮和英文词库按需加载。

### 修复

- 在同一标签页切换会话后会恢复各自的文字与图片草稿。同一项目和工作目录再次新建会话也能找回未发送的第一条消息。发送失败时，原消息和等待期间输入的内容都会保留。
- 快速切换会话或重新连接时，过期响应不会切回旧会话或重复追加文本。模型返回失败且省略错误说明时会正确显示失败状态。
- 切换项目或会话时，交互终端重新连接对应目录的 Shell 或该会话的 Pi TUI。同步控制台也保留各自未发送的输入。
- 当前 Git 差异正确区分干净、忽略和未跟踪文件。工具重复使用调用编号时，各轮次的文件差异和工具输出仍可独立查阅。
- 修正 Windows 路径匹配、特殊换行字符的增删行统计及部分英文反馈。打开历史编辑记录时校验目标路径。

## [0.1.0] - 2026-12-02

### 新增

- 首个正式版本。通过本机浏览器使用 Pi CLI，支持多目录项目、会话历史、流式回答、工具调用和扩展交互。
- 内置只读文件树、Markdown 预览、Git 差异、可停靠终端和 Pi TUI 接管，支持模型与认证设置、供应商额度、外观与快捷键。
- 提供安装脚本、GitHub Release 安装包，以及查看状态、重启、停止和更新本地后台服务的 CLI 命令。

[0.4.1]: https://github.com/LovelyYuumi/pi-web/releases/tag/v0.4.1
[0.4.0]: https://github.com/LovelyYuumi/pi-web/releases/tag/v0.4.0
[0.3.0]: https://github.com/LovelyYuumi/pi-web/releases/tag/v0.3.0
[0.2.0]: https://github.com/LovelyYuumi/pi-web/releases/tag/v0.2.0
[0.1.0]: https://github.com/LovelyYuumi/pi-web/releases/tag/v0.1.0
