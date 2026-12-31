# 更新日志

这里按版本记录 Pi Studio 的用户可见变化。开发中的条目放在「未发布」，发布时归入带日期的版本，并按需分为新增、改进、修复。

## 未发布

## [0.32.0] - 2026-12-31

- **6 套全新特效主题与完整主题联动体系**。新增 3 套浅色特效主题「松烟宣纸」「青柠气泡」「蜜糖晨光」与 3 套深色特效主题「星穹夜幕」「绯夜月蚀」「渊海萤光」，全端补齐两层语义 Token、Canvas 背景动效（水墨晕染与洒金纸屑、水波焦散与上升气泡、晨光散景与蜜色浮尘、星座连线与流星微尘、绯红月蚀光环与流萤、深海焦散与浮游荧光）、空态用量热力卡、六档推理滑块配色、欢迎页卡片、使用指南主题样式及中英文文案；桌面端同步新增 6 套主题 PNG 图标。
- **主题选择器全面重构（适配 12 套色板）**。左下角快捷弹层、设置首页「界面主题」与外观画廊统一按「标准主题（2）/ 特效主题（10）」分组展示，特效主题提供双列紧凑瓦片与独立预览插图，并支持按「全部 / 浅色 / 深色」筛选且保留当前已选主题可见；同步修复筛选时隐藏当前激活主题的问题。
- **推理强度滑块对齐与视觉重做**。统一球体、填充条、刻度点与文字标签的几何定位（修复「高」档球体偏右 20+ 像素与点击换算偏差），重做球体双层描边与浅色主题高对比球心、消除高能档斜纹穿过球体并修复断环轨道偏移问题，使球与进度条在 12 套主题下视觉一致。
- **内联代码胶囊样式跨主题优化**。将对话正文内联代码由显眼实心色块改为基于正文与主题强调色派生的低干扰语义色，统一 4px 小圆角、行内紧凑留白与跨行克隆圆角，适配全部浅色/深色/高对比度主题。
- **性能优化与界面缺陷修复**。新主题与既有特效主题的背景画布改为缓存静态装饰层后单次贴图、预渲染鼠标追光光晕贴图、优化星穹星座距离预筛并移除粒子逐帧状态保存/恢复，新主题毛玻璃模糊收敛至 12px 并移除主题角标背景模糊；修复设置页模型目录折叠分组因 CSS 覆盖 `[hidden]` 而出现多余横向滚动条的问题；修复星穹夜幕缺少鼠标追光光晕、部分新主题徽章/HUD/仪表盘分段按钮/指南按钮 hover/欢迎页主题卡名称对比度不足（统一达到 WCAG AA ≥ 4.5:1）。
- **桌面端 App 图标随 12 套主题实时联动**。更新 `desktop/scripts/generate-icons.mjs` 与 Tauri `theme_icon_bytes()` 内嵌 12 套主题图标，补齐新主题的 Dock / 任务栏与托盘图标实时切换及 `desktop-palette` 持久化，并同步更新 `PI-INTEGRATION.md`、README 与站内指南文档。

## [0.31.2] - 2026-12-29

- **正式交付 v0.31 系列全平台发布包与桌面端内更新清单**。本补丁版完整包含 `v0.31.0`（macOS / Windows 单窗口原生桌面应用与签名自更新、「暗曜光核 π」主题联动图标、实时任务步骤 `update_steps`、Markdown 表格智能排版与宽屏/全屏展开、侧栏按项目批量管理会话）与 `v0.31.1`（后台会话 WebSocket 活跃视图感知、空闲 LRU 上限与空草稿 60 秒自动回收内存优化），首次统一发布 `pi-web-0.31.2.tgz`、macOS Apple Silicon / Intel `.dmg`、Windows x64 安装包与 `latest.json`。
- **交互与跨平台稳定性加固**。适当放宽对话底部 TPS 速率悬停弹窗的跨隙离开缓冲（`200ms` → `320ms`），避免鼠标从触发按钮滑向浮层时过早关闭；将 Windows 平台 `turn-file-tracker` Git 工作区快照超时从 `1.5s` 放宽至 `5s`（macOS `2.5s`），消除高负载大变更仓库下的误超时。
- **macOS / Windows CI 与 Release 流水线可靠性修复**。将 macOS 工作流从拥堵的 `macos-latest`（arm64）切换至独立的 `macos-15-intel` 并交叉构建 `x64` + `arm64` 双端桌面安装包；将 `attest` / `release` / `rehearse` 迁移至 `windows-latest` 并改用精确 `artifact-id` 下载产物（修复失败重试时 `run_attempt` 偏移导致的产物匹配失败），同时启用桌面端 `lto = "thin"` 加速双端发布构建。

## [0.31.1] - 2026-12-29

- **Pi Studio 后台会话内存占用优化（活跃视图感知 + 空闲 LRU 上限 + 空草稿快速回收）**。在 `PiWebWsServer` 与 `RuntimeManager` 之间建立按 `sessionKey` 的实时 WebSocket 观看者引用计数，为无页面查看的空闲会话引入 LRU 热备上限（默认最多保留 3 个后台热备会话，放弃的空草稿最多保留 1 个且 60 秒自动回收并清理内存空槽位；页面断连后防抖 5 秒触发裁剪，不影响刷新与正在查看/运行/等待确认/打开终端或运行后台进程的会话），彻底解决快速翻阅或新建多个会话时瞬间堆积几十个 `pi` 与 MCP 子进程（`magpie` / `opencli-mcp` / `pi-web-access`）吃光内存的问题；再次点开被回收的历史会话时仍从原生 JSONL 秒级无感恢复。

## [0.31.0] - 2026-12-29

- **原生单实例单窗口桌面应用（macOS & Windows）与签名内更新**。新增基于 Tauri 2 的独立桌面端工程（`desktop/`，不增加 `pi-web` npm 包体积），内嵌完整本地服务与单架构 Node.js 运行时，双击安装即可运行且免预装 Node.js 与 `piw`；与终端 `piw` 及浏览器标签无缝共享 `~/.pi/studio` 守护进程、原生会话与回环鉴权机制。macOS 提供 Overlay 融合标题栏、原生菜单栏与模板托盘图标，Windows 提供原生窗口装饰与托盘图标；关闭窗口后台保活、`⌘Q` 按服务归属与活跃任务/浏览器连接智能决策停服；终端新增 `piw --app` 聚焦单实例桌面端并切换当前项目；新增 `install-desktop.sh` / `install-desktop.ps1` 一键安装脚本与内置 Tauri 2 minisign 签名自更新（自动发布 `latest.json`、`pi-web-*.tgz`、macOS Apple Silicon / Intel `.dmg` 与 Windows x64 `-setup.exe`）。
- **全新「暗曜光核 π」品牌图标体系与桌面端实时主题变色**。全端统一换装「暗曜光核 π（Obsidian Studio Node）」图标（含侧栏徽标、动态浏览器标签页 Favicon、冷启动 `theme-init.js`、桌面端启动屏、macOS `.icns`、Windows `.ico` 及菜单栏单色模板图标），全面适配青瓷、蓝晒、黑曜棱镜、熔金锻炉、极光冰川与樱雾琉璃 6 套主题；桌面端新增受控 IPC `desktop_set_theme_icon`，切换主题时实时联动更新 macOS Dock 图标与 Windows 任务栏/托盘图标并持久化记忆，下次冷启动即保持与当前主题一致。
- **实时多步骤任务拆解与会话内 Todo List（`update_steps`）**。新增内置零污染扩展 `extensions/todo-steps.mjs`，在普通对话与 `/plan` 审批执行中自动提供免确认的 `update_steps` 工具（不向工作区写入 `.pi/tasks/` 文件、零动态系统提示词污染、会话分支 JSONL 原生持久化与自动恢复）；输入框正上方新增可折叠「任务步骤」实时进度条（带环形进度、当前进行中步骤脉动指示、展开有序清单与全部完成后自动收起及一键关闭），并在工作轨迹中将 `update_steps` 调用呈现为精简进度徽标。
- **对话与预览 Markdown 表格智能排版及两级渐进宽度展开**。新增基于 AST 的表格列宽与代码折行分析器（`web/src/lib/markdown-table.ts`）：短行内代码保持紧凑不碎折，长 SQL / 路径 / 多词命令自动折行；按 CJK 与 ASCII 视觉宽度动态分配 `<colgroup>` 比例与可读最小列宽，彻底解决多列技术表单列撑爆、说明列被挤成竖条与大片空白行高的问题。为表格新增与代码块统一的极薄顶栏（行列计数、可滑动提示、一键复制）、表头吸顶、极轻隔行底色与细微列分隔线，全面适配 6 套主题；新增两级宽度展开——对话区宽于正文栏时支持原地点击「宽屏」居中突破 `48rem` 铺展，任意窗口下均可点击「全屏」在宽大弹窗中浏览并一键复制 Markdown 或 TSV（直接粘贴至 Excel / 表格软件）；同时修复关闭全屏弹窗后 macOS WebKit 向 `.turn-card` 还原焦点导致整条对话出现主题色边框的问题。
- **侧栏按项目内联批量管理会话（批量归档与批量永久删除）**。每个项目（含「无项目会话」）的「⋯」菜单新增「批量管理会话」，可在侧栏原地进入该项目勾选态（自动展开并暂停拖拽，支持整行勾选、`Shift+点击` 区间连选与 `Esc` 退出）；自动禁用运行中、等待确认与已脱离目录的会话，「全选」默认跳过已置顶会话但允许手动勾选；顶部粘性批量条提供「归档」与「删除」双动作，批量删除弹出统一二次确认框（含待删预览列表与所含置顶条数警示），服务端新增 `POST /api/projects/:id/session-library/batch` 合并执行、逐条安全拦截与单次列表刷新广播。
- **「项目说明与规则」双栏布局与滚动隔离优化**。桌面端自动铺满设置页剩余视口高度并锁定外层页面滚动；左侧文件链与右侧编辑/预览区强化视觉分割并各自独立内部滚动，编辑区顶栏与状态栏始终固定不随内容滚动；窄屏自动切换上下独立滚动布局；存在未保存修改时切换文件前弹窗确认防止误丢草稿。
- **桌面端交互与全链路性能优化**。修复 macOS 融合标题栏首次按下即启动拖拽吞掉双击事件的问题（移动超过 4px 才触发拖动，双击顶栏空白处顺滑切换最大化/还原）；优化 `SessionViewStore` 流式按轮次定向订阅（消除 60Hz 流式帧下历史轮次与工作区订阅者的冗余唤醒）、稳定 `App` 顶层传给 `Sidebar`/`TurnList` 的回调与空态插槽、rAF 节流 `TurnList` 滚动几何计算；后端 `SessionRuntime` 对高频 `tool_execution_update` 工具流式输出实施 90ms 首包零延迟合并推送；macOS WKWebView 光学主题适度收敛常驻大面板毛玻璃模糊、防抖窗口缩放时的 Retina Canvas 重建，并在窗口隐藏至托盘时自动休眠动画与轮询；桌面冷启动 PATH 探测改用带 1.5s 超时的非交互登录 Shell，避免重型 `.zshrc` 拖慢启动。
- **修复手动压缩上下文 60 秒 RPC 超时及后续状态脑裂卡死问题**。手动压缩与自动预检压缩统一共用 10 分钟（`COMPACTION_TIMEOUT_MS`）超时上限并同步延长 `/api/sessions/:key/compact` HTTP 响应超时；新增并发防重入守卫；若手动压缩真实超时，服务端主动向 Pi 发送 `abort` 干净中止挂起摘要并通过 `get_state` 核对权威 `isCompacting` 状态，彻底消除超时后仍被后台压缩阻塞发消息的脑裂问题；输入区压缩期间同步提供「取消压缩」停止按钮，支持随时主动中止并立即继续对话。
- **修复输入框点击区域偏移、弹层定位与移除目录刷新竞态**。重构 `FloatingPopover` 非模态锚定与被动悬浮提示穿透，重构 `Composer` 输入区盒模型使内边距归属原生文本命中区并精准落位光标；当 URL 仍指向已移除目录的分离会话（`detached: true`）时，冷加载与刷新自动回到项目默认目录展示「重新关联」入口。
- **全面聚焦 macOS 与 Windows 平台支持**。移除不再维护的 Linux 兼容代码（Bubblewrap 沙箱、`xdg-open`、Linux 托管 Pi 校验条目及 Linux 可选依赖），并将全部 CI、Real Pi 与 Release GitHub Actions 流水线迁移至 `macos-latest` 与 `windows-latest`（不再保留任何 Linux Runner）。

## [0.30.2] - 2026-12-29

- **Pi CLI `1.12.0` 基线对齐**。托管版与参考基线升级至 [Pi 1.12.0](https://github.com/earendil-works/pi/releases/tag/v1.12.0)，同步六平台官方安装包 SHA-256 校验和与内置 Schema 版本标记，自动获得上游 `semver` ReDoS 安全修复（`GHSA-rfgr-cjwv-66j6`）及 `bash` 工具超时耗时计算修正（#11613）；继续向后兼容用户已安装的 Pi `1.x`。
- **登录失效报错恢复识别补全**。适配 Pi `1.12.0` 将 Google AI Ultra 登录过期与权限范围不足错误文案调整为 `"Please sign in again."`（以及 Radius `"Sign in to Radius again"`），确保对话错误卡片正常呈现「账号与登录」直达恢复按钮，并让 `/goal` 目标恢复将其准确归类为认证错误。

## [0.30.1] - 2026-12-25

- **终端 `piw update` 与 `piw setup` 左脊柱时间线实时进度展示**。打通终端更新命令与 Web 更新模块底层能力：全局 npm 安装模式复用支持系统代理与归属 npm 前缀识别的流式 `.tgz` 下载器，在交互式 TTY 下采用无右边框偏移的左脊柱时间线（`╭ │ ├ ╰`）与同源粗细渐变进度轨（`━`/`─`），按「下载安装包（实时字节流量与网速）→ 解压并安装新版 → 同步本地运行环境（`piw setup`）→ 平滑重启后台服务」四阶段原位刷新进度与完成回执；Git 源码模式同样按「拉取源码 → 同步依赖 → 编译构建 → 同步环境与重启服务」四阶段实时展示并在失败时输出捕获诊断信息；非交互式管道与 CI 自动降级为无控制符逐行里程碑日志，同时为 `piw setup` 下载托管版 Pi CLI 补齐 TTY 内联进度条。

## [0.30.0] - 2026-12-25

- **持久化跨会话任务图（`.pi/tasks/` Task DAG）与干净会话契约笔记接力**。支持将复杂工程拆解为带无环依赖关系的 DAG 任务节点并直接落盘到项目 `.pi/tasks/<boardId>.json`（纯 JSON 数据，可纳入 Git 共享审查）：内置 `task_board` 扩展工具（只读 `/plan` 与 `read-only` 模式下可查询，写操作受权限守卫保护，零固定系统提示词污染以保持 Prompt Cache 稳定）；`/plan` 审批栏新增「生成任务板并执行」一键将方案步骤与验收项转为任务板并绑定 `/goal --board <boardId>` 硬门禁（必选节点未完成前自动阻断 `goal_complete`）；右侧工作台新增「任务」页签（按拓扑阶段分层展示就绪态、依赖状态、涉及文件跳转与交付契约笔记 `contractNotes`），任意节点支持一键「开新会话接力」创建零历史负担的干净会话并自动注入前置契约笔记，任务指挥台同步汇总跨项目活跃任务板进度。
- **工作台独立隔离实时网页预览与零插件 DOM 元素点选定位源码**。右侧工作台新增「预览」页签（受管后台进程状态条亦支持一键打开对应端口）：服务端在 `127.0.0.1` 独立随机端口启动跨源隔离预览代理（透传 HTTP 与 WebSocket HMR 60fps 热更新，物理剥离主服务 `pi_web_*` Cookie 并拦截非回环与自身端口以保障零凭据泄露）；支持桌面 / `768px` / `390px` 视口切换、页面运行时报错实时采集（`console.error`、未捕获异常与失败 `fetch`）及一键无头验收触发；开启「拾取元素」后悬停点击页面任意组件即可在无需安装任何 Vite/Babel 插件的情况下自动反查工作区 Top-3 候选 `file:line`（点击直达代码编辑器对应行），底部元素检查条支持输入修改要求后「填入主输入框」（支持多元素连续累加）或 `⌘/Ctrl+Enter`「立即让 Agent 修改」。
- **目标模式默认权限交互修复**。将内置 `goal_complete` 与 `goal_blocked` 纳入 `ask-risky`（敏感确认）与 `auto` 模式的安全内置元工具白名单，修复默认权限档位下 `/goal` 完成或报阻时误弹外部工具确认弹窗的问题。

## [0.29.3] - 2026-12-24

- **「修改并重新提问」升级为撤回到主输入框编辑并统一回退体验**。点击用户提问下方的铅笔图标（合并原重复的联合回退图标，并全面打通首轮对话）不再弹出局促的原位小框并强制立即重发，而是直接撤回本轮并将原提问文本与原附件图片放回主输入框（自动聚焦并保留已有未发送草稿），方便随时切换模型、调整推理深度或增删 `@` 文件与图片后再发：最新一轮且无文件改动时一步直达，涉及文件改动、文件冲突或后续多轮时先弹出预检弹窗自由选择「仅撤回对话到输入框」或「同时回退文件并放回输入框」，原回答始终保留在 `/tree` 分支树中。
- **报错恢复体验与前端细节全面打磨**。模型登录失效/凭据过期等错误卡片不再只展示 CLI `/login` 提示，直接提供「账号与登录」与一键「撤回到输入框」恢复按钮（普通错误与中断轮次同样提供一键撤回），并为错误卡片补齐长文本折行与光学主题毛玻璃背景；修复 `Composer` 外部草稿回填偶发不自动聚焦以及 `/tree` 切换节点覆盖未发送草稿的问题；修复 `TooltipLayer` 在点击按钮或按钮变为禁用态后偶发残留浮层遮挡新界面的问题；修复光学主题下 `.turn-user-bubble` 与弹窗毛玻璃样式。

## [0.29.2] - 2026-12-23

- **浏览器验收冷启动加固与 CI 验证稳定性提升**。将 `browser_verify` 隔离 Chromium 启动超时放宽至 20 秒并在真实 Pi 回归流水线中预装锁文件版本 Chromium（`PLAYWRIGHT_BROWSERS_PATH=0` 且在隔离运行脚本中透传），消除高负载或冷启动环境下的浏览器启动超时；修复 `execution-policy` 集成测试等待会话完全落定后再断言用量统计的时序竞态。

## [0.29.1] - 2026-12-23

- **OS 沙箱跨平台与窄屏适配加固**。收窄 Linux Bubblewrap（`bwrap`）临时目录绑定至当前 `TMPDIR`，避免在隔离临时环境（如 CI）中放宽 `/tmp` 下兄弟目录的写权限；`sanitizeExtraWritablePaths` 增加 Windows 盘符根目录拦截并统一 POSIX 沙箱路径生成；在 `<= 640px` 窄视口下隐藏输入框权限按钮上的紧凑「沙箱」文字徽标，确保 390px 移动端模型名称保持充足可读空间（点开盾牌菜单仍可完整控制沙箱）。

## [0.29.0] - 2026-12-23

- **多视角结构化 Diff 预审与 GitHub CI / PR 半自动自愈闭环**。工作台「变更」页新增「AI 预审」与「多视角预审」（并行运行 Bug/边界、安全/权限、测试缺口三路只读审查并自动去重合并与路径安全过滤，同步升级 `/review --structured`）；预审结果以 `P0`/`P1`/`P2` 行内卡片直接锚定到单栏与双栏 Diff 对应代码行下方，支持按严重度筛选、忽略、单条「交给 Agent 修复」与「批量修复 P0/P1」（`/goal`）。基于本机已登录 `gh` CLI 新增 GitHub Actions CI 检查与 PR 行内评审评论收件箱：支持一键拉取脱敏且截取尾部 24 KiB 的 CI 失败日志或勾选多条 PR 评论启动本地 `/goal` 诊断修复与回复草拟；严格遵守半自动边界，绝不自动 `git push` 或对外发评，需在审阅本地 Diff 与测试结果后手动推送，或通过二次确认弹窗显式「确认发送到 PR」。
- **零外链增量代码库结构索引（Repo Map）、本地混合代码检索与按需工具发现**。新增 Daemon 侧增量 `RepoMapIndexManager`（TS/JS AST + Python/Go/Rust/Java/C/C++/Markdown 结构扫描 + 导入依赖图 PageRank-lite + Git 热区排序 + `FSWatcher` 增量更新），并向主会话、只读 `/plan` 与子 Agent 提供三个严格只读、不破坏 Prompt Cache 的工具：`repo_map`（按 Token 预算裁剪的架构骨架，支持 `focus` 邻域放大）、`codebase_search`（纯本地 BM25 + 驼峰/下划线分词 + 符号与热区混合排序）与 `discover_tools`（按需检索已配置的 MCP Server 含 `codemode` 延迟工具与本地/全局 Skills）。会话摘要「项目」页与「设置 → 高级与安全 → 本地服务与通知」新增索引统计、一键重建与 Repo Map 骨架预览弹层；同时加固只读模式下 `permission-guard` 在回合结束时回收工具集，防止 MCP 后台激活 `codemode` 引起 Prompt Cache 漂移。
- **OS 级内核真沙箱与本机出网域名白名单代理**。macOS（`sandbox-exec` Seatbelt）与 Linux（`bubblewrap`）零容器开箱启用内核级隔离，Windows 与受限环境自动优雅降级至 Shell AST 守卫；在「敏感确认」与「智能自动」模式下默认激活，同时覆盖 Pi `bash` 工具与受管后台进程（`bg_process`）。内核层强制限定仅授权工作区与临时目录可写，阻断读取 `~/.ssh` / `~/.aws` / `~/.gnupg` / `~/.kube` 与 Pi `auth.json` 等凭据；内置仅监听 `127.0.0.1` 的零 TLS 解密出网白名单代理（硬阻断云元数据 SSRF），被拦截时支持交互弹窗一键本会话加白域名或单次绕过重试，并在「设置 → 高级与安全 → 沙箱与隔离」、输入框权限盾牌菜单、`piw doctor` 与工具执行轨迹中完整呈现状态与控制。

## [0.28.2] - 2026-12-23

- **Windows 跨平台兼容性修复**。修复 Windows 下 Lifecycle Hooks 与受管后台进程（`bg_process`）通过 `cmd.exe` 启动含引号命令时参数被错误转义的问题；修复 Shell AST 解析器保留 Windows 盘符路径（`C:\...`）反斜杠以正确拦截越界重定向；修复 Hooks 超时强杀、`LspManager` 与 `BgProcessManager` 停止子进程时等待进程树与目录句柄完全释放，避免清理触发 `EBUSY`。

## [0.28.1] - 2026-12-23

- **网页更新实时进度展示**。左下角版本更新入口与更新弹窗新增可视化进度条、实时百分比、下载字节数及四阶段步骤条（下载 → 安装 → 环境 → 重启）；服务端在下载 `.tgz` 安装包时按真实数据流实时回报进度，安装与重连阶段平滑推进，关闭弹窗后侧栏左下角版本号胶囊也会同步显示更新进度百分比与底边进度条。

## [0.28.0] - 2026-12-23

- **支持中途与暂停态编辑 `/goal` 目标**。目标模式横幅与暂停目标卡片新增「编辑目标」入口（并支持斜杠命令 `/goal edit [--max-rounds N] <新目标>`）：可在不中断进度、不重置轮次的前提下随时修改目标内容或调整最大轮次上限；运行中编辑会立即刷新目标状态与系统指令并向 Agent 推送 `steer` 纠偏消息，暂停或到达轮次上限时编辑会原地更新恢复检查点后再继续执行。
- **记忆规则草案自进化、Worktree 隔离与可续跑子 Agent、任务指挥台（Mission Control）**。记忆管理新增「规则草案」通道（[memory-lessons.ts](src/pi/memory-lessons.ts)）：从显式笔记、会话摘要与跨会话高频经验中提炼可审阅的 `AGENTS.md` / `.pi/skills/<name>/SKILL.md` 草案，支持 Diff 预览后一键采纳或忽略，绝不静默修改仓库文件。多 Agent 编排支持为 `run_subagent`/`run_subagents` 指定 `workspace: "worktree"`（自动创建隔离 Git Worktree 并触发 `WorktreeCreate` Hook，并行 `coder` 互不冲突），同时默认保留轻量会话句柄，支持主 Agent 通过 `message_subagent` 或用户在工作台子 Agent 详情页直接发送纠偏/续跑指令。侧栏新增「任务指挥台」聚合视图，一屏掌控待确认队列、活跃会话、子 Agent、后台进程、Worktree 分支与规则草案收件箱。
- **受管后台进程（`bg_process`）、自主浏览器验收（`browser_verify`）与交付证据卡（Delivery Artifact）**。Daemon 侧新增按会话隔离、256 KiB 环形日志缓冲与进程树自动清理的 `BgProcessManager`（`bg_process` 支持 `start`/`logs`/`stop`/`list` 及端口/URL/日志模式就绪等待，工作台与会话摘要实时展示后台进程状态条与日志/重启/停止控制，启动命令完整受 Shell AST 权限守卫与 Hooks 校验）。内置隔离 Playwright 验收工具 `browser_verify`（严格限定回环地址并排除 Pi Studio 自身端口，支持多路由、亮暗主题、多视口、交互步骤、Console/PageError/HTTP 4xx-5xx/横向溢出检测与私有证据截图），直连 `/plan`（可选 `browserChecks`）与 `/goal` 验收门禁（浏览器报错或溢出硬阻断 `goal_complete` 直到修复复验通过），并在会话摘要呈现聚合 CLI 校验、浏览器健康指标、证据截图缩略图与代码 Diff 入口的「交付证据卡」。
- **代码智能（LSP）语义工具与编辑后增量诊断回灌**。Daemon 侧新增按 `(workspaceRoot, languageId)` 隔离复用、空闲 10 分钟自动回收的 `LspManager` 连接池，TypeScript/JavaScript 零安装开箱即用（优先项目内 `tsserver`，回退内置 `tsserver`），并自动探测 Python/Go/Rust/C++/Java 语言服务器及自定义 `~/.pi/agent/pi-studio/lsp.json`。主会话、子 Agent 与只读 `/plan` 模式均可调用精简单工具 `lsp`（`definition` / `references` / `symbols` / `hover` / `diagnostics`，兼容 Codemode 结构化输出），在 `edit` / `write` 成功后自动对比错误指纹增量并仅回灌本次新引入的 Error（绝不注入旧错误或 Warning 噪音）。「设置 → 本地服务与通知」与 `piw doctor` 同步展示语言服务器探测与常驻进程状态。
- **确定性 Lifecycle Hooks、Shell AST 护栏与智能自动模式（Auto Mode）**。新增「设置 → 高级与安全 → Hooks 与门禁」，支持全局 `~/.pi/agent/pi-studio/hooks.json`、项目 `.pi/hooks.json` 及只读兼容发现 `.claude/settings.json` 的 8 个生命周期事件（含编辑后自动格式化、交付前强跑校验、阻断明文密钥/断点与 Worktree 初始化模板，项目级 Hooks 严格受项目信任门禁保护），对话流内联显示 Hook 执行轨迹。权限守卫升级为结构化 POSIX/PowerShell 命令 AST 解析，并新增「智能自动（`auto`）」档位：常规操作本地 `<1ms` 放行，硬红线始终交由人工确认，仅灰区在配置 Pi 分类器或快模型时自动判险，离线或低置信度安全回退人工弹窗。
- **Codemode 脚本编排与嵌套工具流水线**。执行策略默认开启「启用 Codemode 脚本编排」（Pi 1.10+ 非只读模式自动激活，尊重 `settings.json` 中显式 `defaultTools` 排除），允许 Agent 在单段 JS 脚本中并行读盘、过滤冗长命令输出与串联工具调用；工作流过程面板新增可折叠嵌套工具调用树，脚本内 `edit`/`write`/`bash` 完整接入权限守卫、文件 Diff、一键撤销与 `/goal` 恢复校验。同步修正核心设置页的 `codemode.mode`（`on` / `only`）与 `codemode.inlineBudget` 配置项。
- **Pi CLI 1.11.0 基线与兼容性加固**。托管版与内置 Schema 升级至 [Pi 1.11.0](https://github.com/earendil-works/pi/releases/tag/v1.11.0)，同步支持 `models.json` 中的 `classifier` / `image` 类型模型、`imageModelOverrides` / `classifierModelOverrides` 脱敏与防覆盖，以及 `markdown.showLinkUrls`。对齐 Pi 1.11.0 路径规则：保留 `@types/...` 作用域目录与含 Unicode 空格的文件名追踪、权限校验与撤销，输入框 `@` 文件补全与工作台引用改为插入纯路径。
- **修改并重新提问**。铅笔按钮在当前会话回到原提问之前，每次重发都要选择仅回退对话或同时回退文件。涉及文件时先预览并检查冲突。原回答可在 `/tree` 中查看，分叉按钮仍会另开新对话。

## [0.27.5] - 2026-12-15

- **聊天图片**。工作区内的 PNG、JPEG、GIF 和 WebP 可通过相对路径、绝对路径或本机 `file://` 链接显示。普通 Markdown 图片链接也支持预览。绝对路径按所属目录定位，避免多目录项目中打开同名的另一张图。
- **临时截图**。回复引用项目外的系统临时图片时，可点「查看并保存」，核对路径后为当前会话保存本地副本。之后即使临时文件被清理，重新打开会话也能查看。永久删除会话时清理对应副本。尚未保存且已清理的图片需要重新生成。
- **加载失败**。图片无法读取时显示提示和重试入口。外部网址不会自动下载，SVG 和越界路径仍受限制。

## [0.27.4] - 2026-12-15

- **项目会话**。更改项目名称或默认主目录后，移除原目录不再让已有会话从列表消失。侧栏和归档保留历史入口，点击「重新关联」并确认后恢复原目录访问，新主目录保持不变。不会移动或改写原会话文件。
- **共享目录**。多个项目可使用同一主目录。修复移除初始目录后从该目录启动 `piw` 可能覆盖原项目登记的问题。任务进行中、等待确认或 Pi 终端接管时会阻止移除所在目录。
- **旧版本恢复**。此前已移除目录且看不到历史时，在原项目的「管理项目目录」中重新添加原目录即可，无需将它设为默认。

## [0.27.3] - 2026-12-15

- **Qoder 企业额度**。通过 Magpie 使用国际版 Qoder 时，如果网关只返回企业套餐名、缺少组织额度或读取失败，Pi Studio 会尝试从本机已登录的官方 Qoder CLI 读取组织资源包。无需切换对话模型。
- **额度来源**。顶栏和额度详情标明 Qoder CLI 来源。两个渠道的账号可能不同，CLI 读数不会写入 Magpie 消耗历史。没有明确上限时只展示可用的 Credits 数值，查询失败时标明缓存或提示如何连接。

## [0.27.2] - 2026-12-15

- **上下文压缩**。切换到较小的上下文窗口后，Pi 可能在确认消息前自动压缩历史。修复压缩超过 30 秒时误报发送失败的问题。压缩期间显示提示，可继续编辑草稿，无需重复发送。
- **停止任务**。排队的追问在发送前触发压缩时，点击停止可直接中断压缩，无需等到投递结束。
- **会话输入框**。修复关闭菜单后立即点击文字区，焦点又跳回菜单按钮的问题。点击文字区时若缺少焦点或光标，会尝试恢复。点击输入框内边距或工具栏留白可在草稿末尾继续输入。

## [0.27.1] - 2026-12-15

- **会话查找**。⌘F 或 Ctrl+F 直接使用浏览器页面查找。打开右上角「⋯」→「查找当前会话」，可在任意有消息的会话中按轮查找已加载的问题和回复。
- **历史补载**。在长会话加载期间开始查找，较早的消息加载完成后会自动更新匹配结果，无需重新输入。
- **键盘操作**。从菜单打开查找后可立即按 Esc 关闭，焦点回到会话菜单。

## [0.27.0] - 2026-12-15

- **长会话查找**。当较早的轮次尚未展开时，按 ⌘F 或 Ctrl+F 搜索已加载的问题和回复。用 Enter 和 Shift+Enter 切换匹配轮次，Esc 退出。再次按查找快捷键可使用浏览器全文查找。
- **断线重连**。同一分支、轮数和早期内容都通过核对时，可只重传最近六轮。切换分支或较早的内容变化时仍会完整同步。
- **用量与费用**。修复手动刷新后切换统计周期时旧结果覆盖新数据的问题。请求超时或响应中断后可重试。趋势图支持点按和方向键，缓存对照会提示小样本。
- **子任务协作**。同一轮不同批次的子任务尝试写入同一文件时合并提示。有变更记录时可查看本轮差异。修复大量任务结束后详情记录超过保留上限的问题。
- **窄屏阅读**。多轮会话中的「回到最新」与快速导航并排显示，避免遮挡正文。
- **草稿编辑**。修复追加文件反馈或验收清单后立即全选替换时，原文偶尔仍被保留的问题。

## [0.26.4] - 2026-12-15

- **顶栏额度**。修复供应商请求超时、代理连接卡住或响应中断后额度一直转圈的问题。其他供应商的结果仍可显示。整次刷新失败时保留上次结果，点开「额度」即可重试。
- **订阅额度消耗**。切换 7 天和 30 天时，较早发起的刷新不会覆盖当前周期的图表。查询超过 30 秒会结束等待并允许重试。

## [0.26.3] - 2026-12-14

- **中文 Markdown**。修复中文标点、行内代码或链接紧挨正文时，粗体和斜体标记外露或范围错误的问题。表格支持不带属性的换行标记，正文可正确显示转义实体。代码示例保留原文。
- **链接与引用**。裸网址遇到中文句末标点时结束。提示块保留文档中定义的引用链接，流式回复会等待带括号的网址写完再显示链接。
- **本轮详情与验收**。回复底部合并速度、缓存与详情入口。点击速度查看耗时，点击缓存查看 Token 与费用，切换到模型参数核对当时的配置。只有测试或验收记录会单独展示，失败时可直接把修复请求加入草稿。
- **默认权限**。在「常用设置 → 权限与执行」为所有项目的新会话选择默认权限，支持搜索「审批」「完全放行」或 Turbo。对话菜单区分当前选择与新会话默认值。将「完全放行」设为默认前会请你确认。
- **模型适配**。引导和模型设置按默认模型支持的思考档位提供选项。Pi 调整了请求的思考强度时，对话显示实际生效的档位。

## [0.26.2] - 2026-12-12

本次发布包含未发布成功的 v0.26.1 中的侧栏和阅读改进。

- **订阅额度**。修复过期的 Codex 会话读数导致消耗虚高的问题。已有历史会自动重新计算，无需清空。按周期分段累计同一周期内的下降，单列无法归属的跨日变化，缺少采样的日期显示横线。每日消耗是本机采样估算值，短时波动和采样间隔会影响结果。
- **会话设置**。修复上一轮历史加载较慢时覆盖新思考强度的问题。切换思考强度后，后续调度不再沿用旧的缓存命中率。
- **侧栏与阅读**。项目和会话标题左对齐，选中会话保留主题底色。项目和会话的「⋯」菜单分别显示会话数、更新时间。空项目按需展开提示，修复悬停时文字和操作按钮重叠。对话中的 Markdown 代码块行高由 1.56 调至 1.65，保留原有字体、字号和主题色。
- **会话可见性**。修复空项目曾被收起时，首条会话可能隐藏的问题。批量收起跳过空项目，已手动收起的非空项目刷新后保持原状。运行、等待回复和未读状态在操作菜单出现时仍可见。
- **Pi CLI 兼容性**。托管版更新到 [Pi 1.10.0](https://github.com/earendil-works/pi/releases/tag/v1.10.0)，同步六个平台的安装包校验值和设置 Schema。仍可使用兼容的 Pi 1.x。

## [0.26.0] - 2026-12-12

- **首次使用**。欢迎页直接连接订阅、Qoder 或 API Key，外观按需展开。选择稍后设置即可进入工作台。项目空会话可一键将常用任务加入草稿，保留已输入内容，不自动发送。
- **网络不稳定时安装**。支持分段的下载源可保留已完成的 Pi CLI 分段，重试时继续下载。解压前仍校验完整发布包。macOS、Linux 和 Windows 安装脚本增加下载重试。

- **验收与恢复修复**。同轮项目外编辑也需核对。失败的命令或子任务可能留下改动，复核会标明覆盖范围。模型错误缺少说明时不再触发额外续跑。修复长路径定位与测试文件误判，后续释放的并发名额也会优先用于较长依赖链。

- **长会话与任务效率**。正在生成的长会话也会先显示最近六轮，后台补齐历史时合并连续的回复片段。跨多个区段读取时可引用逐行一致的内容。模型比较考虑缓存写入溢价，预算仍按冷启动预留。并行名额不足时优先启动依赖链较长的前置任务。

- **目标中断与恢复**。Pi 自动重试期间保持目标，重试结束后仍失败才提示暂停。对话内显示可能的原因和继续方式。重启后可找回当前分支已记录的直接编辑，缺少操作结果时提醒先核对。继续时重新检查授权和验收项。

- **目标交付复核**。从方案转入目标执行后，Pi Studio 在本地检查已记录的直接编辑。配置损坏、冲突和仅运行部分测试等问题会要求修复并复验。计划外改动等需要判断的项目集中核对，单项可以直接确认。修复受次数和已有费用授权限制，任务明细记录复核范围。

- **验收与权限修复**。按整次命令判断 Go 空测试和 Rust 空文档测试，测试收集与只编译选项留给人工核对。写入进行中不能确认完成。连续两次缺少相同验收项会暂停，即使失败原因发生变化。规划期间撤销项目信任后，重载不会恢复旧的项目工具列表。

- **方案验收**。方案可以把需求关联到编号检查。转入目标模式后，验收会核对命令结果和计划文件的状态，指出仍需复验的项目。文件变化会使已有记录失效。
- **交付前核对**。手动项集中展示，由用户逐项确认。暂不通过时暂停目标。完成或主动暂停后拦截本轮后续工具调用。任务明细保留当次命令、人工确认和关联需求的数量。

- **任务依赖**。同批子任务可以声明前置任务。只在全部前置任务成功结束后启动，失败、取消和输出超限会阻止依赖它的工作。会话卡片区分跳过与手动取消。
- **验收与复测**。测试命令即使正常退出，报告中可识别的失败、零测试或标记截断也不会计入目标的成功命令。子任务执行后会提示复测之前的结果。
- **长会话与上下文**。重连时复用当前标签页中版本相同的完整历史。文件分段交错阅读时，保留更多可核对的引用来源，不更改原始记录。

- **继续暂停目标**。历史记录中未结束的目标不再接管普通提问。展开输入框上方的提醒可查看原因，选择继续或搁置。继续前重新核对调度授权，恢复后重新收集方案命令的成功记录。
- **会话摘要**。项目页按需识别当前目录的常见入口与候选命令，可添加到草稿。用量页对照测试报告、耗时、可估费用及沿用和切换模型后的缓存命中率。

- **方案审批与目标验收**。批准后保留步骤细节、文件、验证清单和风险，点击对话摘要即可展开。修复转入目标模式未实际启动、进程重载后执行工具缺失的问题。启用调度时按实际方案核对预算与授权。
- **验证记录**。目标模式区分命令和手动项，显示已成功执行的命令数。修改后需要复测，缺少成功记录时不会直接确认完成。支持识别 Node 测试汇总，减少只读工具触发的磁盘读取。

- **长会话**。首次打开时先显示最近六轮，再自动补齐历史。只有最后一轮更新时减少重复发送。历史补载失败或遇到更新时自动重新同步。
- **上下文与调度**。读取同一文件的重叠行段时，可引用逐行一致的长文本。辅助进程已选中目标模型时省去一次重复状态查询，切换后仍校验模型和端点。

- **重复读文件**。执行策略默认开启「复用相同文件内容」。每次照常读盘，长文本与同路径同范围的上次读取一致时，在模型输入中引用原文，任务明细展示累计引用次数和减少的文本量。
- **用量与额度**。可展开查看沿用模型和切换模型后各自的输入缓存命中率、样本数、首字延迟和估算费用。
- **连续执行**。同一会话的多批子任务共享并发上限，排队中可取消。目标模式遇到两种完全相同的工具失败交替重复三次时暂停。

- **上下文复用**。执行策略新增默认开启的「精简重复工具日志」。对受支持的直接构建和测试命令，只在模型输入中折叠长段重复行，保留原始工具记录。任务明细显示减少的文本量及相邻请求的系统提示词、工具定义和模型变化。优先呈现需要处理的测试证据。
- **缓存稳定性**。规划修订沿用固定的系统指令，工具列表没有变化时免去重复设置。推理强度、只读范围或日志策略变化，以及切换至技能和特殊命令时，不再直接套用普通对话的缓存预估。
- **缓存与费用**。对话内显示主对话输入缓存命中率、明显下降提醒及可计价任务的缓存读写净价差。均衡、省钱与极速模式参考同一会话近期命中情况，切换模型按冷启动比较。预算仍按无缓存优惠预留。
- **测试与网页验收**。任务明细识别退出码、记录支持的测试执行前的 Git 基线，可按需核对当前版本。会话摘要可在独立浏览器中检查可信的本地站点首页，按宽度查看深浅截图、横向溢出与疑似遮挡，问题摘要可追加到草稿。
- **任务跟进与交付**。按未读异常、完成未读筛选，可选等待五分钟提醒。会话摘要可追溯产物轮次、追加反馈和本地网页验收草稿。任务明细可添加复测请求，标记需复测的历史失败。提示同批子任务重复写入及 Git 交付风险。
- **调整窗口**。跨过窄屏断点时保留当前工作区，避免重复加载项目和误报会话丢失。
- **响应与诊断**。长历史在空白首帧后也可按需展开。任务明细区分模型、工具、确认和重试等待。极速策略按每次模型响应采样。设置新增环境自检，独立报告项目权限和可选插件状态。
- **回到任务**。有会话需要输入时，侧栏提供「等你回复」入口。项目会话摘要新增时间线、最近一轮审查、测试详情跳转、文档与图片入口以及本轮子任务。减少长会话键盘跳转时的位置读取和折叠日志的渲染开销，保留输入框内的系统编辑快捷键。
- **外观方案与按钮**。内置方案支持再次点击取消，多个方案可按任意顺序关闭。外观设置支持连续撤销。统一设置页和常用弹窗同组操作按钮的高度、圆角和对齐，窄窗口的服务操作分行显示。
- **多行输入**。修复特效主题下输入框两侧的背景断层。翻阅历史时仅淡出消息内容，回到底部后完整显示最后一条消息。窄窗口按可用空间收起粒子开关和附加统计，避免挡住发送与模型选择。
- **设置页**。从「常用设置」连接模型、切换主题和调整阅读字号。按 `/` 搜索「字太小」或 `retry.maxRetries` 等关键词，按回车展开并定位。外观分四页，窄屏可按需展开预览。每页标题旁的问号提供使用建议。

- **小窗口与长会话**。修复大字号下工作台关闭按钮出屏、长输入挤占阅读区、窄屏模型名消失和设置页项目作用域被截断。优化首启向导、侧栏与工作台拖拽，支持方向键和 Home / End 快速定位历史对话，减少悬停预览重绘。
- **首次安装与使用**。浏览器禁用存储时保留内存中的会话界面。安装脚本在 npm 全局目录受限时改用个人目录，缓存受限时使用临时目录。Windows 优先选用原生 npm 启动器。修正 Magpie 相对缓存路径，补充插件写入失败提示。
- **Codex Fast**。从模型菜单搜索 Fast，选择带闪电标记的 Codex 订阅模型即可切换。保持思考强度不变，开启后会消耗更多额度。仅对当前会话和模型生效。
- **模型与费用**。新增智能均衡、省钱、极速三种策略。按授权池选择模型，支持手动锁定、付费授权、单任务与每日预估预算。未知费用在需要时按任务确认，无需手填单价。默认从首条消息生成本地标题。详见[范围与限制](PI-INTEGRATION.md#执行策略任务回执与预算)。
- **对话与审查**。在回复下展开用量、选模理由与测试证据，失败后可将修复请求加入草稿。优化首次连接、等待筛选、窄屏工作台与键盘操作。修正缓存命中率和部分定时任务成本统计。
- **连续开发**。记忆与交接按分支取材，目标执行连续遇到相同工具失败时暂停。减少重复传输、长对话渲染及大目录排序开销，编译版将用量扫描移至后台线程。

### English

- **First run.** Connect a subscription, Qoder or an API key directly, customize the theme on demand or defer setup. Project starters append to the current draft without sending.
- **Installation on unstable connections.** Reuse completed Pi CLI chunks on supported servers. Verify the entire archive before extraction. Retry transient installer downloads on macOS, Linux and Windows.

- **Review and recovery fixes.** Flag uncovered edits even alongside tracked changes. Failed commands and subtasks can leave partial changes. Empty model errors no longer trigger an extra goal request. Fix long diff targets and false test matches. Reconsider dependency priorities as slots open.

- **Long conversations and task efficiency.** Streaming chats load older turns separately and merge ordered deltas. File reads can reference multiple verified ranges. Routing accounts for cache write premiums without reducing budget reservations. When capacity is limited, longer dependency chains can start earlier.

- **Goal recovery.** Keep the goal through native Pi retries. If the request still fails, show the likely cause and next step above the composer. Recover recorded edits on the current branch, flag uncertain actions and recheck permissions and evidence when resuming.

- **Goal delivery review.** Plans approved into goal mode now check captured edits locally. New broken manifests, merge conflicts and focused tests can trigger bounded retries under existing permissions. Check unexpected changes in one place and confirm a single item directly. Task details show review coverage.

- **Verification and permissions.** Handle empty Go packages and Rust doc tests across the whole report. Listing or compiling tests calls for manual review. Pending writes prevent completion. Repeated missing checks pause the goal even if their failure messages change. Reloads no longer restore project tools from an earlier trust decision.

- **Plan verification.** Requirements can link to numbered checks. Approving into goal mode checks command evidence and planned file metadata. Changed files require fresh checks.
- **Manual review.** Confirm manual items together or pause the goal. Block further tool calls in the same run after completion or a pause. Task details preserve counts of linked requirements, successful commands and manual confirmations.

- **Task dependencies.** Declared prerequisites must finish successfully before dependent subtasks start. Skipped tasks and cancellations have separate labels.
- **Verification.** Recognized failure and empty-test summaries or flagged truncation override a successful command exit in goal mode. Subagent runs invalidate earlier test results.
- **History and context.** Reconnects reuse complete, unchanged long transcripts in the same tab. Interleaved file reads can reference multiple verified ranges without modifying stored results.

- **Paused goals.** Restored goals wait for explicit confirmation and leave unrelated messages alone. Review the reason, resume with fresh routing checks and verification, or dismiss.
- **Session summary.** Inspect project files and suggested commands locally. Compare recorded test outcomes, duration, pricing coverage and input cache hits for same-model and switched turns.

- **Plans and goals.** Approval carries the complete plan into an expandable message. Fixed goal activation and missing execution tools after a planning reload. Routing checks the handoff against spending permissions.
- **Verification.** Goal mode tracks direct checks separately from manual items and requires current execution evidence after edits. Added Node test summary recognition and reduced disk reads during exploration.
- **Long chats.** Show the latest six turns first, load earlier history automatically and recover from interrupted loads or racing updates. Send just the last turn when it alone changes at settlement.
- **Context and routing.** Reuse verified overlaps between file reads. Avoid one redundant state query when an auxiliary process already has the requested model. Verify the actual model and endpoint after switching.
- **Repeated reads.** Every file read still runs. By default, identical long text can reference a previous read of the same path and range in model context. Toggle this in Execution strategy and inspect counts and bytes in task details.
- **Usage.** Compare input cache hits, sample counts, time to first token and estimated costs for consecutive calls with and without a model switch.
- **Execution.** Concurrent batches share a per-chat limit. Queued tasks can be cancelled. Goal mode pauses after three cycles of two alternating identical tool failures.
- **Context reuse.** The new execution preference folds long runs of identical build and test log lines in model inputs by default. Original tool records remain intact. Task details prioritize test evidence and show the text reduction and changes to system instructions, tools and models.
- **Cache stability.** Plan revisions keep a stable system directive. Unchanged tool lists no longer trigger redundant updates. Changes to reasoning, read-only access or log preferences, skills and special commands suppress the previous plain chat's cache estimate.
- **Caching and cost.** See the main chat’s token-weighted cache hit rate, significant drops and estimated input cost differences including cache writes when priced. Balanced, Economy and Speed consider recent same-chat reads. Switching assumes a cold cache. Budget reservations exclude discounts.
- **Verification.** Inspect reported exit codes and compare available pre-test Git revisions. Use Session summary to capture light and dark viewports of a trusted local homepage in an isolated browser. Review possible obstructions and overflow, then draft feedback.
- **Follow-up and delivery.** Filter unread errors and completions and opt into five-minute reminders. Jump to the turn behind an output, draft feedback, local browser checks and retest requests. Highlight stale failures, shared write targets and delivery risks.
- **Window resizing.** Keep the current workspace across narrow and wide layouts without reopening the project or showing a false missing-chat warning.
- **Responsiveness and diagnostics.** Defer older turns even after an empty first frame. Separate model, tool, approval and retry timing. Speed uses per-response measurements. Check environment, project access and optional plugins from Settings.
- **Resume work.** Filter chats waiting for input and search a project chat’s timeline. Review the latest turn or session, inspect checks and subtasks, and preview changed documents and images. Reduce layout reads on keyboard navigation, defer hidden logs and preserve editor shortcuts.
- **Appearance profiles and buttons.** Click a built-in profile again to turn it off. Remove combined profiles in any order or undo multiple changes. Align button groups in Settings and common dialogs and stack service actions on narrow screens.
- **Multiline input.** Keep animated backgrounds continuous beside the composer. Fade only message content when reading history and show the latest reply in full at the bottom. Collapse particle controls and extra metrics when space is tight so the send button and model picker stay usable.
- **Settings.** Start in General to connect a model, choose a theme and change text size. Press `/` and search by task or key, then Enter to reveal the setting. Appearance has four sections with a collapsible preview on narrow screens. Open the question mark by each page title for guidance.
- **Small windows and long chats.** Keep reading space and controls visible with large text or long drafts. Improve onboarding, resizing and settings. Use arrow keys, Home and End in chat navigation with lighter previews.
- **First run.** Keep the interface usable with blocked browser storage. Fall back to a user installation or temporary npm cache when needed, use a native npm launcher on Windows, and handle Magpie cache and plugin permission issues.
- **Codex Fast.** Search for Fast in the model picker and select a supported Codex subscription model. The lightning switch applies to this session and model, uses more allowance and preserves reasoning effort.
- **Models and costs.** Choose Balanced, Economy or Speed with an approved model pool, session locks, paid opt-in and estimated task and daily budgets. Unknown prices prompt once per task when needed. Titles are local by default.
- **Chat and review.** Expand task usage, routing reasons and test evidence. Add a repair request to the draft after a failure. Improved onboarding, waiting filters, keyboard and narrow-screen review. Corrected cache ratios and scheduled cost reporting.
- **Long sessions.** Use branch-aware memory and handoffs, pause repeated identical tool failures, reduce redundant rendering and broadcasts, and move usage scans off the main thread in compiled builds.

## [0.25.6] - 2026-12-12

- **修复 Windows 路径大小写导致的「记住目录写入」重复弹窗**：在 [`extensions/permission-guard.mjs`](extensions/permission-guard.mjs) 计算版本化 SHA-256 范围指纹时，对 Windows 下的 `cwd`、授权根目录与 `write-directory` 路径统一做大小写规范化（保留弹窗文案中的原始大小写显示，且在 macOS/Linux 上保持区分大小写），避免盘符或未创建目录大小写差异引起多余的二次确认。
- **修复旧版守护进程兼容回退时的权限切换误报**：[`web/src/App.tsx`](web/src/App.tsx) 在权限模式已于服务端切换成功后，对老守护进程兜底的 `fetchSessionSnapshot` 单独容错，不再把兜底快照拉取失败误报为「切换会话权限模式失败」。
- **同步技术文档与中英文内置使用指南**：在 [`PI-INTEGRATION.md`](PI-INTEGRATION.md) 与 [`web/src/guide/content.ts`](web/src/guide/content.ts) 补全 `pi-studio-permission-rule` 分支持久化、`/permission clear-rules` 跨分支清除、Windows `windowsHide` 策略与 TPS 悬浮详情交互说明。

### English

- **Normalized Windows path casing for remembered write-directory approvals**: [`extensions/permission-guard.mjs`](extensions/permission-guard.mjs) now normalizes `cwd`, authorized roots, and `write-directory` paths case-insensitively on Windows when computing versioned SHA-256 approval digests (preserving original casing in confirmation prompts and keeping strict case sensitivity on POSIX), preventing redundant re-prompts when drive letters or directory casing differ.
- **Avoided false failure toasts during degraded daemon snapshot fallback**: [`web/src/App.tsx`](web/src/App.tsx) now catches transient `fetchSessionSnapshot` errors during the old-daemon fallback path after `POST /api/sessions/:key/permission` has already succeeded, matching the default-permission handler.
- **Synced integration docs and bilingual in-app guide**: Updated [`PI-INTEGRATION.md`](PI-INTEGRATION.md) and [`web/src/guide/content.ts`](web/src/guide/content.ts) to document `pi-studio-permission-rule` persistence, cross-branch `/permission clear-rules` revocation, Windows `windowsHide` behavior, and TPS details popover interactions.

## [0.25.5] - 2026-12-12

- **修复 Windows 后台控制台闪窗**：探测编辑器、打开浏览器及检查 Git 引用时不再弹出短暂的控制台窗口；用户主动打开的终端和交互窗口不受影响。
- **「敏感确认」可记住限定范围的授权**：Shell 授权匹配同一工具、完全相同的参数和工作目录。授权记录随已保存会话的对应分支恢复，不会带入新建或分叉会话；`/permission clear-rules` 可撤销当前会话各分支记住的工具授权。旧规则不迁移，需要时重新确认。只读启动的会话可恢复原有工具，使用独立工具通道的 ACP 在发送前会再次检查权限。
- **输入框权限显示与成功提示保持一致**：即使没有收到 WebSocket 权限更新，切换成功后盾牌也会显示服务端确认的档位。空白会话不必刷新，未发送的草稿会保留，也不会被提交。
- **修复 TPS 详情被后续消息盖住的问题**：悬停或点击打开的详情浮层与后续消息重叠时仍可查看和操作；按 `Esc` 关闭后，鼠标可再次操作原本被覆盖的消息。
- **明确刷新与重启的区别**：浏览器刷新不会替换后台服务；更新后若仍在运行旧服务，等任务结束再用 `piw restart`。地址和端口不变、配对仍有效时，已打开的标签页会自动重连并刷新。
- **加强发版验证**：Linux 发版门禁在试装发行包前增加工作台权限和 TPS 详情的 Chromium 回归检查。

### English

- **Fixed background console flashes on Windows**: Editor detection, browser launching, and Git ref checks no longer flash a console window. Terminals and other windows opened interactively are unaffected.
- **Remembered approvals are scoped in Ask Sensitive**: Shell approvals match the same tool, exact arguments, and working directory. Grants are restored on branches of the saved chat that include them, but do not carry into new or forked chats. `/permission clear-rules` revokes remembered tool approvals across the current chat’s branches. Older grants are not migrated. Chats that start read-only can restore their original tool set, and ACP permission is rechecked immediately before dispatch.
- **The composer shield agrees with its success notification**: After a successful change, the shield shows the server-confirmed mode even if the WebSocket permission update is missed. No reload is needed in a blank chat, and any unsent draft is preserved without being submitted.
- **Fixed TPS details being covered by later messages**: The panel opens on hover or click and stays visible and interactive above later messages. Pressing `Esc` closes it and returns pointer interaction to the message underneath.
- **Clarified reload vs. restart**: A browser reload does not replace the running service. If the old service is still running after an update, let tasks finish and run `piw restart`. Open tabs reconnect and reload automatically on the same address and port while their pairing is valid.
- **Release verification**: The Linux release gate now checks workspace permission and TPS details in Chromium before the packaged smoke test.

## [0.25.4] - 2026-12-11

- **修复 14 寸 MacBook 工作台下文件预览与目录树无法同时清晰并排打开的问题**：[WorkbenchPane.tsx](web/src/components/WorkbenchPane.tsx) 与 [app.css](web/src/styles/app.css) 将目录树悬浮抽屉阈值从 `540px` 降至超窄屏 `< 320px`，确保桌面端（含 14 寸屏 `416px` 默认工作台宽度）始终让**左侧文件预览与右侧目录树同屏清晰并排、互不遮挡、同时可交互**；默认目录树宽度调优为 `204px`（可拖拽范围 `156px–400px` 且自动为左侧预览保留至少 `160px`），并支持拖拽分隔线调宽、双击恢复默认宽度与键盘方向键微调。

### English

- **Fixed Workbench file preview and directory tree failing to stay open side-by-side on 14" MacBooks**: Lowered the overlay drawer threshold in `WorkbenchPane.tsx` and `app.css` from `540px` to ultra-narrow `< 320px` so desktop workbenches (including the `416px` default width) always display the file preview and directory tree side-by-side without blocking scrims; tuned default tree width to `204px` (`156px–400px` draggable with at least `160px` reserved for preview), plus double-click reset and keyboard arrow resizing.

## [0.25.3] - 2026-12-11

- **修复刷新或重启后频繁出现「在当前项目中找不到指定的会话」且页面黑屏卡死的问题**：
  - [App.tsx](web/src/App.tsx) 仅在会话已有实际对话轮次（`turns.length > 0`）时才将 `#session=...` 写入地址栏，避免新建未发言的空白草稿会话污染浏览器 URL 导致重启/刷新后找不到文件。
  - 当地址栏指向已删除、已归档或已失效的空白会话（404 且不在历史列表中）或已移除的项目时，自动优雅回退打开项目默认会话并清理地址栏过期参数，附带轻提示而非停在黑屏报错页；即使遇到真实加载失败，错误提示条也提供「打开默认会话」一键脱困按钮。
- **修复 Magpie 安装 Qoder 插件时因 `~/.cache` 无写权限报 `mkdir ~/.cache/magpie: permission denied` 的问题**：
  - [magpie.ts](src/pi/magpie.ts) 新增 `resolveMagpieSpawnEnv`，启动任意 Magpie 子进程（托盘网关、插件列表/安装、Qoder OAuth 登录、卸载）前自动校验默认缓存目录可写性；当 `~/.cache` 或 `~/.cache/magpie` 不可写（常见于 macOS 下被 `sudo` 创建的 `root` 属主目录）时，自动将 `XDG_CACHE_HOME` 重定向至用户可写缓存目录（macOS 优先 `~/Library/Caches`，其次 `~/.pi/studio/cache`），并在已运行的旧网关未能加载 Qoder 模型时自动用新缓存目录重启托盘网关自愈。
- **优化 MacBook 笔记本端界面比例与引导页对齐协调度**：
  - 修复 [App.tsx](web/src/App.tsx) 在显示首次新手引导时误将底部输入框标记为 `emptyCentered` 导致输入框异常偏大、与上方引导卡宽度不对齐的问题，并隐藏引导期间冗余的底部项目下拉条，使引导卡与输入框等宽对齐（`608px`）且紧凑省空间。
  - 优化默认侧边栏宽度（`248px → 228px`，最小 `208px`）、收紧输入框内外边距与最小高度（[composer.css](web/src/styles/composer.css)、[app.css](web/src/styles/app.css)），同时适度放宽正文阅读与对话栏宽度（`--prose-max: 50rem` / `800px`）并在 `<= 840px` 高度笔记本屏幕上紧凑排布引导卡片（[welcome-guide.css](web/src/styles/welcome-guide.css)）。

### English

- **Fixed recurring "Chat not found in this project" blank screens after refresh or daemon restart**:
  - `App.tsx` now writes `#session=...` to the URL only after a chat actually has persisted turns (`turns.length > 0`), preventing empty 0-turn drafts from polluting the address bar.
  - Stale URLs pointing to deleted, archived, or unpersisted sessions (404 not in session history) or removed projects now automatically fall back to the project's default session, scrub the stale hash parameter, and display a gentle info toast instead of trapping the user on a blank screen; real workspace load errors also expose an **Open default chat** escape button alongside **Retry**.
- **Fixed Magpie Qoder plugin install failing with `mkdir ~/.cache/magpie: permission denied`**:
  - Added `resolveMagpieSpawnEnv` in `src/pi/magpie.ts` to verify default cache writability before spawning any Magpie subprocess (`tray`/`serve`, `plugin list/add/login`, `uninstall`). When `~/.cache` or `~/.cache/magpie` is not writable (e.g., root-owned `~/.cache` on macOS), `XDG_CACHE_HOME` transparently falls back to a writable user cache directory (`~/Library/Caches` on macOS, then `~/.pi/studio/cache`), and an already-running gateway started with the old cache automatically restarts with the fallback cache if Qoder models fail to load.
- **Refined MacBook / laptop layout proportions & onboarding alignment**:
  - Fixed `emptyCentered` mistakenly staying enabled while `WelcomeGuideStage` was open, hid the redundant onboarding project dropdown, and aligned the onboarding card and compact composer edge-to-edge (`608px`).
  - Trimmed default sidebar width (`248px → 228px`, min `208px`), tightened composer padding/height, widened default reading measure (`--prose-max: 50rem` / `800px`), and added compact spacing for `<= 840px` laptop viewports.

## [0.25.2] - 2026-12-11

- **首次使用新手引导升级为 7 步原位轻向导，新增第 1 步「实时主题挑选」**：
  - [WelcomeGuideStage.tsx](web/src/components/WelcomeGuideStage.tsx) 与 [App.tsx](web/src/App.tsx) 在新手引导首步直接复用 `THEME_REGISTRY` 与 `resolveActiveTheme`，同屏提供「浅色 / 深色 / 跟随」三档切换（单色域特效主题自动显示提示徽标）、2 套双模标准色板（青瓷 / 蓝晒）与 4 套旗舰光学特效主题（黑曜棱镜 / 熔金锻炉 / 极光冰川 / 樱雾琉璃）实时预览与即时持久保存，并标注随时可在左下角主题按钮切换。
  - [welcome-guide.ts](web/src/lib/welcome-guide.ts) 保持 `localStorage` 存储键 `pi-studio:welcome-guide:v1` 不变（已完成老用户不会重复弹出），支持 1–7 步状态持久化与损坏/越界恢复；[welcome-guide.css](web/src/styles/welcome-guide.css) 新增光学主题磨砂玻璃卡片适配、7 段可访问进度条与轻量化步骤渐入过渡（遵循 `prefers-reduced-motion`）。
  - 同步更新中英文离线使用指南（[content.ts](web/src/guide/content.ts)、[guide.css](web/src/styles/guide.css) 7 列步骤条）、英文界面文案（[messages.en.ts](web/src/lib/messages.en.ts)）、[PI-INTEGRATION.md](PI-INTEGRATION.md) 及双语 README。

### English

- **Upgraded first-run onboarding to a cohesive 7-step in-place wizard with Step 1 live theme selection**:
  - `WelcomeGuideStage.tsx` now starts with a live appearance picker powered by `THEME_REGISTRY` and `resolveActiveTheme` — pairing Light / Dark / System switching (with single-scheme badges) alongside 2 standard dual-mode palettes (Jade, Blueprint) and 4 flagship optical FX themes (Obsidian Prism, Molten Forge, Glacial Aurora, Sakura Glass) for instant whole-workbench preview.
  - Preserved `pi-studio:welcome-guide:v1` storage compatibility so completed users are never re-prompted; added Layer-2 frosted glass card styling under optical FX themes, accessible 7-segment progress navigation, and subtle `prefers-reduced-motion`-aware step transitions.
  - Synchronized bilingual User Guide content & 7-column step rail (`guide/content.ts`, `guide.css`), English UI strings (`messages.en.ts`), `PI-INTEGRATION.md`, and READMEs.

## [0.25.1] - 2026-12-11

- **修复临时探测子进程偶发遗留 `models-store.json.lock` 导致后续会话启动 `get_state` 超时 30 秒的竞态**：[image-generation.ts](src/pi/image-generation.ts) 的生图目录探测与 [third-party-agents.ts](src/pi/third-party-agents.ts) 的代理连接探测启动临时 `pi --mode rpc` 时显式传入 `--offline`（并在 [agent-setup.js](extensions/agent-setup.js) 仅对目标 Provider 显式 `allowNetwork: true` 且完整 `await` 释放锁后再退出），避免 Pi 后台异步 `modelRuntime.refresh()` 与 `ctx.shutdown()` 并发退出遗留锁文件。
- **修复 Windows CRLF 环境下主题契约测试误报**：[theme-contract.test.ts](test/unit/theme-contract.test.ts) 的 `extractCssBlockBody` 统一规范化 `\r\n` 为 `\n`，修复 Windows 检出换行符导致多行选择器匹配失败的问题。

### English

- **Fixed orphaned `models-store.json.lock` race causing subsequent Pi RPC session startup (`get_state`) to stall for 30s**: Pass `--offline` (and `--no-mcp`) to throwaway `pi --mode rpc` probes in `image-generation.ts` and `third-party-agents.ts` (while `agent-setup.js` runs its own awaited single-provider refresh with `allowNetwork: true`) so Pi's fire-and-forget background `modelRuntime.refresh()` cannot race with `ctx.shutdown()` / `process.exit(0)`.
- **Fixed Windows CRLF line-ending failure in `theme-contract.test.ts`**: Normalize `\r\n` to `\n` in `extractCssBlockBody` so multi-line CSS selector contract assertions pass consistently on Windows checkouts.

## [0.25.0] - 2026-12-11

- **修复切换会话返回工作台文件标签时偶发一直卡在「正在读取文件内容…」的竞态**：[WorkbenchPane.tsx](web/src/components/WorkbenchPane.tsx) 中后台静默刷新 `refreshFileTab` 递增 `tabRefreshSeqRef` 覆盖 `openFileTab` 时不再遗留 `loadingTab[tabId]=true`（同步修复 `openDiffTab` 与跨项目切换时 `rehydratedTabsRef` 清理及已加载预览不再被加载占位遮挡）。
- **代码 Diff 审查体验升级（完整文件对比、新增/删除文件自动单栏、分支对比默认排除未 `git add` 文件）**：
  - **支持「分块 / 完整文件」一键切换**：[DiffViewer.tsx](web/src/components/diff/DiffViewer.tsx) 工具栏新增「分块 / 完整文件」切换按钮并记忆偏好，覆盖工作区 Diff、分支对比、提交日志、本会话与单轮变更全部 5 类视图；服务端（[workspace-inspector.ts](src/server/workspace-inspector.ts)、[git-workstation.ts](src/server/git-workstation.ts)、[turn-diff.ts](src/server/turn-diff.ts)）通过 `?full=1` 返回完整文件上下文（上限放宽至 1 MB，不再折叠中间未变更行）。
  - **新增 / 删除文件自动单栏展示**：[diff-parse.ts](web/src/components/diff/diff-parse.ts) 自动识别纯新增与纯删除文件，在保留用户「双栏对比」全局偏好的前提下自动切换单栏并隐去空白对比列，仅修改文件使用双栏对比。
  - **分支对比默认排除未 `git add`（未追踪）文件**：[git-workstation.ts](src/server/git-workstation.ts) 与 [GitBranchCompareView.tsx](web/src/components/git/GitBranchCompareView.tsx) 默认与原生 `git diff` / JetBrains IDEA 保持一致，不将未追踪本地临时文件混入分支差异；对比栏提供可选「含未追踪」开关按需包含，工作区暂存页仍保留未追踪文件以便 `git add`。
- **对话内联渲染工作区本地截图与灯箱翻页**：
  - 新增受限会话图片接口 `GET /api/sessions/:key/workspace-image`（[http-server.ts](src/server/http-server.ts)、[markdown-image-preview.ts](src/server/markdown-image-preview.ts)、[markdown-image.ts](src/shared/markdown-image.ts)），复用 `Sec-Fetch-Site`、`resolveConfinedPath` 路径边界、`assertPreviewAssetAllowed`、`O_NOFOLLOW` 及 PNG/JPEG/GIF/WebP 魔数校验（支持多目录项目的全部已授权目录，继续严格屏蔽外链、绝对路径、`..` 越界与 SVG）。
  - [markdown.tsx](web/src/lib/markdown.tsx) 与 [TurnItem.tsx](web/src/components/TurnItem.tsx) 在回复正文中自动内联渲染 Agent 引用的工作区相对路径截图（如 Playwright/浏览器自检保存的 `artifacts/verify/*.png`），不再退化为 `[图片: ...]` 文本占位；支持点击 Lightbox 连续翻页放大、下载与一键在右侧工作台打开，文件不存在时优雅回退为文字占位。
- **主题体系重塑为「2 套标准 + 4 套旗舰光学特效」与智能明暗记忆配对**：
  - 基础标准色板精简为 **青瓷（Jade）** 与 **蓝晒（Blueprint）** 2 套（保留双模浅/深色与自定义颜色，旧版琥珀/鸢尾存档与独立明暗槽位均平滑迁移回青瓷且首屏无闪白）。
  - 在原有 **黑曜棱镜（Prism · 深色）** 基础上，新增 3 套同级别光学特效主题：**熔金锻炉（Forge · 深色）**、**极光冰川（Aurora · 深色）**、**樱雾琉璃（Sakura · 浅色特效）**，全套配备主题联动动态 Favicon、WCAG AA ≥ 4.5:1 对比度契约护栏，以及粒子关闭/页面隐藏/减少动态效果下的零空转休眠优化。
  - 明暗切换升级为**智能记忆配对**：在深色特效与标准浅色（如 `熔金锻炉 → 蓝晒浅色 → 深色`）或浅色特效（樱雾琉璃）间切换时，独立记忆并还原各自的深色/浅色首选主题。
- **使用指南页全主题光学适配与实时换肤三栏演示**：
  - [guide.css](web/src/styles/guide.css) 完整适配全部 4 套特效主题与蓝晒色板，修复错误选择器（`data-theme-fx` → `data-visual-mode` / `data-palette`）与渐变按钮对比度。
  - 撤掉原黑白静态概念图，在 [GuideVisuals.tsx](web/src/guide/GuideVisuals.tsx) 替换为随主题实时换肤的高保真三栏工作台互动组件（完整支持 WAI-ARIA 标签页键盘导航；指南内点击切换主题仅本地预览不覆盖主应用偏好，提供显式「应用此主题」按钮按需保存）。
- **输入框支持同时选用多个技能并与流程命令自由组合**：
  - [commands.ts](web/src/lib/commands.ts) 与 [Composer.tsx](web/src/components/Composer.tsx) 解除单技能限制，支持通过 `$` 或 `/` 在同一条消息中同时添加多个不重复技能，并与 `/plan`、`/review`、`/goal`、`/grill-me`、`/team`、`/agent`、`/export`、`/generate-image` 同轮组合生效。
  - 新增随包内置扩展 [multi-skill.mjs](extensions/multi-skill.mjs)：普通对话与流式 `steer` / `followUp` 在 `input` 阶段展开全部前导 `<skill>` 块；后端仅解析前导及紧跟流程命令后的连续技能标签（绝不误扫参数与正文里的 `/skill:` 文档提及），工作流组合技能精确绑定至已接受的生成提示词队列（拒绝命令立即取消、排队流程互不覆盖），并通过 `pi-studio:workflow-skills` 记录在刷新/重载后完整恢复徽标。
- **全量补录 Subagents 及所有 `--no-session` 调用至本机额度与用量统计**：
  - 新增零正文、零原始诊断文案的按月分片本地用量账本 [ephemeral-usage.ts](src/pi/ephemeral-usage.ts)（写入 `<agent-dir>/pi-studio/ephemeral-usage/YYYY-MM.jsonl`，`0600` 权限、日期范围校验与异常隔离不干扰 RPC 事件流），在 [rpc-process.ts](src/pi/rpc-process.ts) 与 [subagent-manager.ts](src/server/subagent-manager.ts) 统一采集子 Agent、`/btw`、`/recap`、`/init`、自动标题、记忆整理、AI 提交说明与独立定时任务的 Token、费用与 `google-ai-ultra` 结构化触顶时间戳；[local-usage.ts](src/pi/local-usage.ts) 与 [usage-analytics.ts](src/pi/usage-analytics.ts) 自动合并统计。
- **子 Agent 双阈值智能超时、优雅收尾与协同面板升级**：
  - 将 10 分钟绝对硬超时重构为 **5 分钟无活动卡死检测 + 25 分钟总时长上限**（单任务可配 `timeoutMinutes` 2–60 分钟），临近上限前 75 秒通过 RPC `steer` 引导优雅收尾；上游 Provider 失败映射为安全摘要文本（不向父模型或历史记录透传原始响应体），实时与历史路径统一经共享敏感路径守卫校验 `lastToolTarget`，卡片摘要过滤未闭合代码块与波浪线围栏；[SubagentRuns.tsx](web/src/components/SubagentRuns.tsx) 升级为按批次分组、默认智能折叠的协同面板。
- **左侧边栏拖拽调宽、外部链接直达与安全加固**：
  - 桌面端左侧项目栏支持拖拽调宽（`220px–400px`）并与右侧停靠工作台联动防裁切；对话中外部 `http(s)` 链接默认直达真浏览器新标签页，公网链接旁提供按需「工作台阅读器预览」小图标；修复切换会话权限时重复 Toast 气泡；加固空白草稿默认权限同步在 `/permission status` 与并发收紧场景下的 fail-closed 拦截，并将 `pi/rpc-process` 纳入构建指纹。

### English

- **Fixed stuck "Reading file content…" state when switching sessions back to a Workbench file tab**: Resolved a `tabRefreshSeqRef` race in `WorkbenchPane.tsx` where a concurrent `refreshFileTab` superseded `openFileTab` without clearing `loadingTab[tabId]` (and guarded `openDiffTab`, `refreshInFlightRef`, and cross-project rehydration).
- **Upgraded Diff review experience (Full-file diff toggle, auto single-pane for added/deleted files, branch compare excludes untracked by default)**:
  - Added a persisted **Hunks / Full file** toggle (`?full=1`, up to 1 MB cap without re-collapsing unchanged context) across all 5 diff views (Working Tree, Branch Compare, Git Log, Session, and Turn diffs).
  - Purely added and deleted files automatically render in clean single-pane mode without an empty counterpart column while preserving Split Diff for modified files.
  - Branch Compare (`compareGitRefs` / `GitBranchCompareView`) now excludes untracked (not `git add`ed) files by default to match native `git diff` / IDEA, with an opt-in **Untracked** toggle when comparing against the working tree.
- **Inline workspace screenshot rendering & Lightbox paging in chat**:
  - Added hardened `GET /api/sessions/:key/workspace-image` reusing `Sec-Fetch-Site`, `resolveConfinedPath`, `assertPreviewAssetAllowed`, `O_NOFOLLOW`, and PNG/JPEG/GIF/WebP magic-byte verification across authorized project folders (continuing to block external URLs, absolute paths, `..` traversal, and SVG).
  - Workspace-relative raster screenshots referenced in assistant replies (e.g., `artifacts/verify/*.png`) now render inline with Lightbox paging, download, and Workbench open actions instead of degrading to `[图片: ...]` text placeholders.
- **2 Standard + 4 Flagship Optical FX Themes & smart light/dark pairing**:
  - Streamlined standard dual-mode palettes to **Jade** and **Blueprint** (gracefully migrating retired Amber/Iris preferences and separate-mode slots with zero startup flash), and added 3 new flagship optical FX themes alongside **Obsidian Prism**: **Molten Forge** (dark), **Glacial Aurora** (dark), and **Sakura Glass** (light-only), all with dynamic Favicons, WCAG AA >= 4.5:1 contrast guards, and zero-idle-CPU offscreen caching when particles or tabs are inactive.
  - Smart light/dark scheme memory remembers your preferred dark and light palettes independently across toggles.
- **User Guide full-theme optical styling & interactive 3-column showcase**:
  - Adapted `guide.css` to all 4 optical FX themes + Blueprint, replaced the static monochrome poster with a live theme-reactive 3-column interactive Workbench showcase with full WAI-ARIA tab keyboard navigation, and kept guide theme clicks as non-destructive local previews with an explicit **Apply** button.
- **Multi-skill selection & workflow composition**:
  - Composer now allows multiple distinct `/skill:` chips alongside `/plan`, `/review`, `/goal`, `/grill-me`, `/team`, `/agent`, `/export`, and `/generate-image`.
  - Bundled `extensions/multi-skill.mjs` expands 2+ leading skills in `input` hooks (covering prompt/steer/followUp), parses only leading/workflow-prefix skills (never prose mentions), binds workflow skills strictly per accepted prompt with rejection cleanup, and persists `pi-studio:workflow-skills` so badges survive reload.
- **Complete `--no-session` usage ledger (Subagents & ephemeral calls)**:
  - Added monthly append-only `ephemeral-usage/YYYY-MM.jsonl` ledger recording token usage, cost, and structured Google AI Ultra exhaustion timestamps (zero prompts or raw diagnostics) across subagents and all ephemeral Pi calls, automatically merged into local quota and Usage Analytics views.
- **Activity-aware Subagent timeouts, graceful wrap-up & upgraded panel**:
  - Replaced fixed 10m hard timeout with 5m idle-stall detection + 25m wall-clock cap (configurable `timeoutMinutes` 2–60) with 75s pre-cap RPC `steer` wrap-up, sanitized provider error summaries, unified live/historical `lastToolTarget` secret-guard parity, complete & unclosed fence stripping, and a collapsible batch-grouped `SubagentRuns` panel.
- **Resizable sidebar, direct external URLs & hardening**:
  - Added 220–400px resizable sidebar with 3-column viewport-fit clamping, direct browser opening for external links plus optional reader-preview buttons for public URLs, deduplicated permission toast notices, fail-closed draft default permission sync across `/permission status` and concurrent stricter updates, and `pi/rpc-process` build-fingerprint tracking.

## [0.24.3] - 2026-12-11

- **会话权限默认更稳妥**：没有有效全局偏好或已保存分支权限时，Pi Studio 会话默认「敏感确认」。修改全局默认只同步仍继承默认值的空白草稿；会话中手选的档位不受影响。使用 ACP 工具需将会话设为「完全放行」，ACP 仍按自身设置审批，不会自动开启确认放行。
- **审阅与回退更明确**：切换会话或刷新后保留仍可核对的历史轮次 Diff。撤销前确认文件范围，轮次已变化则拒绝复用确认；执行后分别报告成功、跳过和冲突。联合回退绑定原会话，失败时报告恢复结果；恢复的提问会追加，不会覆盖未发送草稿。
- **配对与工作区错误分开**：配对成功但项目加载失败时可只重试工作区。显式链接的历史会话加载失败时，不会悄悄打开另一个会话。
- **审查批注不会提前清空**：确认已加入目标会话草稿后才移除原批注，加入草稿不会发送消息。
- **定时任务补跑**：并发占满时不消耗「补跑一次」待调度时段；容量恢复后按原时间范围重新判断并去重。
- **Windows 关停清理**：关闭会话或服务时等待自动标题的 Pi 子进程退出，避免项目目录仍被后台进程占用。
- **发布验证**：增加双会话文件归属回归、真实 Chromium 工作台流程、校验摘要的官方 Pi 集成测试和同一发行包的隔离试装门禁。

### English

- **Safer default permissions**: Studio uses Ask on risk without a valid global preference or saved branch mode. Changing the global default updates only drafts that inherit it. ACP tools require Full access for the session and still follow their separate approval policy.
- **Clearer review and undo**: Restore verifiable historical turn diffs across session switches and reloads. Confirm the file scope before reverting; stale turn confirmations are rejected. Joint rewind stays with the originating session and appends the restored prompt without overwriting the unsent draft.
- **Separate pairing and workspace errors**: Retry workspace loading without pairing again. A failed deep link to a specific conversation will not silently open another one.
- **Preserve review notes until handoff**: Comments are cleared only when their text reaches the target composer draft, without sending a message.
- **Scheduled catch-up**: A full concurrency pool no longer consumes a pending Run once catch-up. When capacity returns, the scheduler rechecks the original time window and deduplicates the run.
- **Windows shutdown cleanup**: Wait for the Pi process that generates session titles to exit so it no longer holds the workspace directory open.
- **Release verification**: Added concurrent-session regressions, Chromium workbench smoke, checksum-pinned real Pi integration and a smoke test of the exact release tarball.

## [0.24.2] - 2026-12-11

- 此标签的发版检查未通过，没有发布安装包；用户可见变更并入 `v0.24.3`。
- This tag did not pass release verification. No package was published; its changes are included in `v0.24.3`.

## [0.24.1] - 2026-12-11

- **按会话隔离工作台状态（展开状态、标签页与预览视图独立记忆）**：
  - 新增 [`session-workbench-state.ts`](web/src/lib/session-workbench-state.ts)（内存 32 会话 LRU + 浏览器 `sessionStorage` 轻量元数据持久化），为每个会话独立保存右侧工作台的展开/收起、最大化状态、全部已打开标签页（文件、Diff、变更、终端、概览、网页、子 Agent）、当前激活标签、Markdown/HTML 预览与源码模式、变更子标签页及目录筛选范围；新草稿首次落盘生成 `sessionId` 时自动平滑迁移状态。
  - 在不同会话间来回切换或收起后重新展开工作台时，原会话的工作台展开状态与已打开的文件预览标签均完整还原并自动拉取最新磁盘内容，切换会话前若存在未保存的文件编辑仍受确认弹窗保护。
- **修复多会话并发修改共享/关联目录时的跨会话文件变更串扰与撤销安全护栏**：
  - 当项目包含其他项目的关联目录，或多个会话并发运行时，若当前会话仅执行了本目录的 `bash`/`powershell` 检查，不再把另一活跃会话在关联仓库或同仓库中修改的文件误算进当前会话的「本轮已更改文件」：采用双层隔离护栏（Layer 1：按离散写入时间戳与进程代次核对，排除同时段内被兄弟会话显式 `write`/`edit`/ACP 认领的文件；Layer 2：当关联副仓库正由另一活跃会话作为主目录操作且本轮完整 `bash`/`powershell` 命令未提及该目录时，跳过对该副仓库的被动 `git status` 归属），同时保留当前会话显式编辑或定向操作关联目录的正常追踪。
  - **并发同文件撤销防覆盖保护**：若两个活跃会话同时直接编辑同一个文件，结算时不再用磁盘上兄弟会话的内容覆写当前会话的 `after` 快照，并将冲突条目标记为只读（`revertible: false`），彻底消除撤销会话 A 意外覆盖会话 B 修改的风险。
- **前端渲染、静态资产传输与本机用量性能专项优化**：
  - **代码高亮与流式 Markdown 增量渲染**：[markdown-highlight.tsx](web/src/lib/markdown-highlight.tsx) 新增按条数（96 条）与字符预算（512 KiB）双重限界的纯 HAST LRU 缓存（绝不缓存含 `_dom` 引用的 Preact VNode，避免离屏 DOM 内存泄漏）；[markdown.tsx](web/src/lib/markdown.tsx) 将增量流式块缓存阈值由 `4096` 降至 `512` 字符，并对正在流式增长的代码块按 `260ms` 节流高亮（结束后立即完整高亮），缓解长代码块流式输出时的重复词法分析开销。
  - **黑曜棱镜画布与 GPU 合成减负**：[PrismBackdrop.tsx](web/src/components/prism/PrismBackdrop.tsx) 改为离屏 `baseCanvas` 单次预绘静态矩阵 + 空间网格窗口仅重绘鼠标聚光灯内约 45 个字符 + 局部光晕 + 预计算调色板零每帧字符串分配 + 1× 环境像素比 + 无飘雪静止态自动休眠（窗口缩放时同步居中聚光灯并按需唤醒动画），配合收敛常驻毛玻璃模糊半径（`18–22px → 10–12px`）与 `.turn-card` `contain: layout style`，显著降低集显/低配设备负载。
  - **核心组件记忆化与首屏分包（含失败可恢复 UI）**：为 `Sidebar`、`HeaderBar`、`TurnList`、`MdCodeBlockInteractive` 增加 `memo`；将 `WorkbenchPane`、`TerminalPanel`、`ScheduledTasks`、`CommandPalette` 拆分为按需异步 Chunk（空闲预加载），主入口 `index.js` 由 `632 KB` 降至 `405 KB`（`-36%`，消除 Vite >500 KB 告警），并为懒加载失败（例如后台刚更新清理旧 Chunk）提供明确的「重试 / 刷新页面 / 返回」恢复入口。
  - **静态资源内存 LRU + gzip 预压缩与本机用量缓存**：[http-server.ts](src/server/http-server.ts) 增加 64 条 / 16 MiB 静态资源 LRU 缓存与一次性 `gzip` 预压缩（仅对内容哈希 `/assets/*-[hash].*` 跳过磁盘 `stat`，按 RFC 解析 `Accept-Encoding` 质量值 `q=0` 并在可压缩资源的两种表示均返回 `Vary: Accept-Encoding`，`index.js + index.css` 传输体积由 `988 KB` 降至 `187 KB`，压缩率 **5.3x**）；[usage-analytics.ts](src/pi/usage-analytics.ts) 改为 `indexOf` 零数组拆行扫描并增加带 15 秒 TTL 的聚合结果缓存。
- **修复浮层遮挡触发按钮、终端叠加设置页与右键菜单残留问题**：
  - `FloatingPopover` 改用未抬高底线的真实上下可用空间选边，向上弹出按 `bottom` 锚定触发按钮上方 8px、向下弹出按 `top` 锚定下方 8px，去除入场 `scale(0.95)` 偏移并在窄视口同步钳制最小/最大宽高，解决模型选择器与上下文圆环弹窗遮挡触发按钮、无法再次点击关闭及短/窄视口裁切问题；悬停浮层不再抢占输入框焦点。
  - 修复打开工作台终端时跳转「用量统计 / 订阅消耗曲线」或进入设置/定时任务/归档页后终端浮层压在设置页上的问题（切回对话保留原 PTY）；修复工作台隐藏或收起后标签右键菜单残留在页面的问题；工作台展开或非对话页自动隐藏「隐藏飘雪」浮标，窄屏切非对话页同步隐藏工作台遮罩层。

### English

- **Per-session isolated Workbench state**:
  - Added [`session-workbench-state.ts`](web/src/lib/session-workbench-state.ts) (32-session bounded LRU + lightweight `sessionStorage` metadata persistence) to isolate each session's workbench open/maximized state, open tabs, active tab, Markdown/HTML preview vs. source modes, Changes sub-tab, and tree filter scope, with seamless draft-to-`sessionId` migration and automatic active-tab preview rehydration on switch-back.
- **Cross-session file attribution & concurrent same-file revert protection**:
  - Added 2-layer cross-session attribution guards in `RuntimeManager` + `TurnFileStore` so concurrent sessions editing linked secondary repos or sibling files in the same repo are no longer passively attributed to an unrelated settling session's `bash`/`powershell` snapshot.
  - When two concurrent sessions directly edit the same file, preserved each session's own `after` snapshot and marked conflicted entries read-only (`revertible: false`) so reverting Session A can never silently overwrite Session B's edits.
- **Performance optimizations & review hardening**:
  - Added a pure-HAST LRU cache (96 entries / 512 KiB budget, never retaining Preact VNodes/`_dom` refs) in `markdown-highlight.tsx` and lowered streaming block memoization threshold (`4096 → 512` chars) with `260ms` throttled live code-fence highlighting.
  - Rebuilt `PrismBackdrop` with an offscreen `baseCanvas`, spatial-window spotlight (~45 cells), 1× ambient DPR, idle sleep when stationary, and instant spotlight re-centering on resize.
  - Memoized `Sidebar`/`HeaderBar`/`TurnList`/`MdCodeBlockInteractive` and code-split `WorkbenchPane`/`TerminalPanel`/`ScheduledTasks`/`CommandPalette` (main `index.js`: `632 KB → 405 KB`, `-36%`) with recoverable retry/reload states on chunk load failure.
  - Added 64-entry / 16 MiB true-LRU static asset caching with pre-computed `gzip` (`Accept-Encoding` q-value parsing, `Vary: Accept-Encoding` on both representations, stat checks for non-hashed paths; `index.js + index.css` wire size `988 KB → 187 KB`) and zero-split JSONL scanning + 15s TTL memoization in `usage-analytics.ts`.
- **UI bug fixes**:
  - Anchored `FloatingPopover` cleanly away from its trigger using real unfloored viewport space so the Model Picker and Context Ring popovers never cover their triggers or clip on short/narrow viewports; hover popovers no longer steal composer focus.
  - Hid `TerminalPanel` and workbench scrims/tab context menus when switching to Settings, Usage Analytics, Scheduled Tasks, or Archive (preserving live PTY sessions on return), and kept open workbench tabs intact across collapse/reopen.

## [0.24.0] - 2026-12-10

- **旗舰特效主题「黑曜棱镜 · Obsidian Prism」、三层主题架构与全新品牌视觉**：
  - **一等深色专属特效主题与三层可扩展主题架构**：建立声明式主题注册表（`THEME_REGISTRY`）、一/二层语义 CSS Token 与自动化契约护栏单测；将「黑曜棱镜」提升至与 4 套基础双模色板（青瓷 / 蓝晒 / 琥珀 / 鸢尾）同级的一等特效主题（深色专属，切浅色自动还原已记忆的基础色板，独立明暗槽位互不覆盖，重复点击不清空自定义色），默认标准主题保持零额外渲染开销，高对比度模式在黑曜棱镜下同步提供高可读实色方案。
  - **六档动态「星云能量核心」推理强度滑块**：模型与思考弹层升级为 0–5 六档分级能量谱（休眠 → 微光星蓝 → 靛蓝流光 → 紫霞星尘 → 极光高能 → 超新星过载），随档位递增流速、粒子拖尾密度、核心双层反向旋转轨道环与切档径向能量冲击波，支持拖动预览防回拉丢档，并实时响应系统与设置页「减少动态效果」立即启停 Canvas 循环。
  - **鼠标追光字符矩阵、飘雪彩蛋、底栏发光 HUD 与空态 30 天热力卡**：单层轻量 `<canvas>` 追光字符矩阵与可选飘雪粒子（切后台自动暂停、缩放自动补画静态帧）；底栏实时悬浮呈现发光 `⚡ TPS`、`缓存命中率`、`订阅主额度` 详情卡；空态提供按区间严格隔离、带加载与重试反馈的可折叠本机 7 天 / 30 天 / 全部用量概览与 30 天热力矩阵。
  - **全新「切面棱镜星芒」主题联动品牌图标与动态 Favicon**：重绘四折面宝石棱镜 + 中心星芒图腾，同步应用于浏览器标签页 Favicon（含首屏 `theme-init.js` 零闪白同步）、侧栏左上角、登录门禁与使用指南，切换 5 套主题即时联动变色；使用指南挂载不再覆写工作台明暗跟随偏好。
  - **5 套主题编辑室文字层次配色**：为全部 5 套主题的浅色/深色独立调校正文（`--prose-body`）、标题（`--prose-heading`）、加粗重点（`--prose-strong`）、行内代码胶囊（`--prose-code-*`）、列表符号与引用块语义色阶，告别深色纯白/浅色纯黑的单调观感，同时守住高可读 WCAG 对比度。
  - **左下角统一主题切换器 + 设置页分层展示 + 全站 Top-Layer 浮层防遮挡**：将全部基础色板、特效主题、浅/深/跟随模式与特效子开关统一收口至侧栏左下角快捷弹窗，移除右上角 `⋯` 冗余主题项，设置页拆分为「基础色板（4 列）+ 特效主题（独立横卡）」；新增统一 `FloatingPopover`（Top-Layer Popover API + 模态抽屉 `<dialog>` 子树感知防 `inert` + 初始焦点接管与 `Esc` 消费 + 视口宽高钳制与内部滚动防抖），彻底修复权限弹窗、额度弹窗、`⋯` 菜单、模型选择器、上下文圆环、底栏 HUD 与 Git 分支/拉取弹窗在毛玻璃或窄屏下的遮挡与裁切问题。
- **后台更新重启免重新配对 + 自动无感重连刷新**：
  - 本机已认证的 `HttpOnly; SameSite=Strict` 浏览器会话以 **SHA-256 摘要**、`0600` 权限安全持久化于本机状态目录 `browser-sessions.json`（7 天空闲自动淘汰，文件预览/读写保护层永久封锁 `browser-sessions.json`、`control.token` 及其临时文件；运行 `piw stop --revoke` 可显式清空全部已保存会话）。
  - 自 `v0.24.0` 起，同一本机监听地址/端口下执行 `piw restart`、更新构建或在另一标签页重启服务后，所有已打开标签页均自动识别新旧实例切换、保持原工作区显示重连提示并在新实例就绪后自动刷新恢复，无需重新运行 `piw` 开新页（首次从更早版本升级、更换端口或凭据过期/吊销时仍需运行 `piw` 重新配对）；即使服务曾完全停止，停机页也支持轻探活与「立即重连」。
  - 加固停机准入状态机与单实例护栏：`/internal/shutdown` 与 `/api/service/stop` 同步封锁新写入/定时任务并共享同一停机 Promise，`piw --foreground` 阻止与后台实例共用同一状态目录。
- **首次对话自动生成简洁会话标题 + 点击重命名保留原标题**：
  - 点击顶栏左上角会话标题进行重命名时，输入框自动带入当前显示的会话标题（光标置于末尾，直接在原有标题上修改而非清空重写），按 `Esc` 取消还原，未改内容不触发多余写入。
  - 在全新未命名会话**首次回合完成后仅执行一次**后台轻量无工具请求（`--no-session --no-tools --no-mcp --thinking off`，输入严格裁剪以极低消耗完成），自动提炼简洁单行会话标题并实时同步至顶栏与侧栏；若用户期间已手动重命名则自动取消，绝不覆盖手动标题，后续轮次不再重复触发。
- **网页全屏防 `Esc` 误退出与英文界面布局精修**：
  - 进入网页全屏（`⌥⌘↵` / `Ctrl+Alt+Enter`）后自动启用 W3C Keyboard Lock（`navigator.keyboard.lock(["Escape"])`，支持 Chromium 浏览器），单按 `Esc` 仅用于关闭弹窗/菜单或取消编辑、不再误退出全屏；通过定制快捷键 **`⌥⌘↵`（Windows/Linux 为 `Ctrl+Alt+Enter`）** 或侧栏按钮正常退出，长按 `Esc` 保留为浏览器兜底退出。
  - 修复英文模式下模型选择器 `Thinking level` 换行右对齐、侧栏底栏版本号与图标重叠、右上角 `Quota …` 加载态、黑曜空态欢迎语与全仓 8 处缺失英文词条。

### English

- **Obsidian Prism Special Theme, 3-Layer Theme Architecture & Redesigned Brand Identity**:
  - **First-class dark-only FX theme & scalable 3-layer theme architecture**: Introduced a declarative `THEME_REGISTRY`, Layer-1/2 surface & typography semantic tokens, and automated contract guard tests. Elevated **Obsidian Prism** (`prism`) alongside the 4 dual-mode standard palettes (Jade, Blueprint, Amber, Iris) with zero overhead on standard themes, proper separate light/dark slot isolation, and high-contrast support.
  - **6-tier kinetic Nebula reasoning effort slider**: Scales spectral gradient, stream velocity, particle trails, dual counter-rotating orbital rings, and radial shockwave bursts from Dormant (0) to Supernova Overdrive (5), tracks drag previews cleanly so rapid drag-back never drops the final selection, and reacts live to OS/in-app reduced-motion toggles.
  - **Cursor-lit code matrix, optional snowfall, luminous HUD pills & empty-state 30-day heatmap**: Lightweight single-canvas backdrop, live composer HUD pills for measured TPS, cache hit %, and primary subscription quota, and a range-scoped collapsible 7d/30d/All local usage heatmap card.
  - **Faceted Studio Prism brand mark & theme-reactive browser Favicon**: Sculpted 4-facet prism + center spark emblem synchronized across browser tab favicons (with zero-flash startup in `theme-init.js`), sidebar, auth gate, and user guide (which now respects stored system/macOS preferences without clobbering them on mount).
  - **Editorial typography hierarchy across all 5 palettes**: Distinct per-theme light/dark semantic tokens for prose, headings, bold text, inline code pills, list markers, and blockquotes with WCAG contrast.
  - **Unified bottom-left Theme Switcher, grouped Settings showcase & Top-Layer FloatingPopover**: Consolidated theme/mode/FX controls into the bottom-left switcher, separated Settings into a 4-column **Standard Palettes** grid + **Special Themes** showcase, and migrated all popovers to Top-Layer `FloatingPopover` (dialog-aware, keyboard focus/Esc-safe, viewport-clamped, scroll-jitter-free).
- **Seamless auto-reconnect & hashed session persistence across daemon restarts**:
  - Persists SHA-256 digests of loopback `HttpOnly; SameSite=Strict` browser sessions in mode `0600` (`browser-sessions.json`, 7-day idle TTL; blocked across all file preview/read/write guards alongside `control.token`; explicitly revocable via `piw stop --revoke`).
  - Starting after upgrading to `v0.24.0`, running `piw restart`, rebuilding, or restarting from another tab on the same loopback port keeps all open tabs authenticated and auto-reloads onto the new build once the replacement instance is ready (first upgrade from older versions, port changes, or revoked/expired sessions still re-pair via `piw`). Hardened shutdown admission and `--foreground` single-instance checks.
- **First-turn automatic session titles & non-destructive inline rename**: Clicking the header title preserves the existing title for in-place editing; brand-new unnamed sessions run a single lightweight background title pass after the first completed turn without ever overwriting manual renames.
- **Esc-locked webpage fullscreen & English UI polish**: Engages W3C Keyboard Lock (`navigator.keyboard.lock(["Escape"])`) on Chromium browsers so single-pressing `Esc` dismisses popovers instead of exiting fullscreen; fixed English layout issues across the `Thinking level` picker, sidebar footer, header quota pill, Obsidian empty hero, and missing translations.

## [0.23.0] - 2026-12-10

- **对话生图内联呈现、画廊卡片视觉重塑与并行耗时修正**：
  - 聊天 Markdown 渲染器现自动识别并原地渲染本会话生成的 `.pi-studio-images/...` 图片，彻底消除 `[图片：xxx]` 占位文本，图文严格按模型段落顺序对应，并自动从底部画廊去重避免重复展示。
  - 多图并行调用 `generate_image` 时，底部画廊严格按工具发起顺序排列，不再因谁先画完而顺序颠倒；灯箱浏览顺序与画面完全一致。
  - 重塑生成图卡片视觉：移除两行折行的 UUID 路径与原生下划线链接，改为圆角大图 + 悬浮毛玻璃操作胶囊（放大查看 / 下载图片 / 在工作台查看），仅在存在有意义标题时展示简洁单行说明；单图按原比例自适应宽度，杜绝左右灰边。
  - 回复底部「已创建文件」变更条现同步展示本轮生成的图片文件（带 `PNG`/`JPG`/`WEBP` 类型徽标、`已创建` 标签与一键「查看」工作台预览，多图折叠为「已生成 N 张图片」，不干扰代码 Diff 审查与撤销）。
  - 修正顶部「工作轨迹」并行工具耗时计算：对并行工具执行时间区间做并集计算，不再把并行耗时直接相加导致大于整轮总用时。
- **统一三档本地权限体系（代码工具 + 命令 + Computer Use 收口）**：
  - 将代码读写工具、Shell 命令与 **Computer Use 桌面操控** 全部收口至对话底部单一三档权限护栏：**只读 / 敏感确认 / 完全放行**（兼容底层 `read-only` / `ask-risky` / `standard` 与 `/permission` 命令）。「完全放行」下所有已启用能力直接自动执行、不再弹出 Computer Use 二次确认框；「敏感确认」下高危命令、越界写入及桌面操作按范围询问；「只读」下拦截一切写入、命令与桌面操作。
  - 底部权限弹层新增 **「全局默认」** 标识与一键 **「设为全局默认」**（持久化至 `<agent-dir>/pi-studio/permissions.json`，自动应用到新建会话并同步未发送消息的空白草稿）。
  - 移除「设置 → 浏览器与 Computer Use」中冗余的独立「桌面操作审批」下拉框，避免多处配置冲突。
- **工作台标签页右键菜单**：右键点击右侧工作台任意标签页，支持一键执行 **关闭当前标签 / 关闭其他标签 / 关闭左侧标签 / 关闭右侧标签 / 关闭全部标签**（批量关闭自动保护含未保存编辑的标签页）。
- **修复修改默认模型后新建会话仍沿用旧模型的 Bug**：
  - 新会话启动时主动优先对齐 `settings.json` 中的显式 `defaultProvider` / `defaultModel` 与 `defaultThinkingLevel`（避免被 Pi CLI 的 `enabledModels[0]` 覆盖）。
  - 在「设置 → 模型目录」修改默认模型或思考强度后，立即同步当前未发送过消息的空白草稿会话；点击「+ 新建会话」复用空白草稿时亦同步至最新默认配置。
- **右上角额度弹窗直达用量统计 + 按模型用量拆解 + 订阅每日额度消耗视图**：
  - 在顶栏右上角「Provider 额度与用量」弹窗标题栏新增 **「用量统计 ↗」** 快捷入口，一键直达「设置 → 用量统计」。
  - 右上角「Provider 额度与用量」弹窗与「设置 → Provider 认证」的每个 Provider 卡片均支持点击 **「按模型 (N)」** 展开该 Provider 下各模型的本机 Token 消耗、调用次数与占比条（Google AI Ultra 等月度共享订阅按本月累计拆解，Magpie / Codex 等实时额度卡按今日与近 7 天拆解，默认折叠保持精简）。
  - 「设置 → 用量统计」升级为 **「模型与 Token」｜「订阅额度消耗」** 双视图，保持页面舒展清爽；新增本机增量快照记录器 `~/.pi/studio/quota-history.jsonl`（每 15 分钟后台采样 + 每轮对话后与手动刷新自动记录，自动去重并保留 35 天，零账号凭据落盘），为 OpenAI Codex、Magpie 网关（含 Antigravity / Qoder / Codex 等）、Qoder ACP、Kimi、MiniMax、z.ai 等带百分比额度的订阅呈现 7/30 天剩余额度阶梯曲线、每日消耗百分比水平条、窗口切换下拉框、7 天迷你柱图与窗口重置/重置卡 **「回满 ×N」** 标记（默认展开前 2 个活跃订阅，其余折叠）。

### English

- **Inline generated image rendering, gallery card redesign & parallel tool wall-clock timing**:
  - Chat Markdown now renders whitelisted turn-generated `.pi-studio-images/...` images directly inline instead of `[图片: ...]` fallback text, deduplicating embedded images from the bottom gallery so text and visuals stay aligned with zero duplicates.
  - Parallel `generate_image` tool calls now preserve initiation order (rather than completion order), with unified lightbox ordering across inline and gallery images.
  - Redesigned generated image cards with rounded aspect-preserving frames, a frosted-glass hover action pill (Zoom / Download / Open in Workbench), and clean optional captions instead of wrapped UUID paths and underlined links.
  - Included generated images in the bottom turn file-change strip (`PNG`/`JPG`/`WEBP` badges, **Created** status pill, and direct **View** in Workbench without entering code diff/revert flows).
  - Fixed Work Trace duration for parallel tool calls by merging overlapping wall-clock intervals instead of summing concurrent durations.
- **Unified 3-tier local permission system (code tools + shell + Computer Use)**:
  - Unified code tools, shell commands, and **Computer Use** desktop control under the single bottom-bar 3-tier permission shield (**Read-only / Ask Sensitive / Full Access**, preserving `read-only` / `ask-risky` / `standard` and `/permission` compatibility). **Full Access** runs all enabled tools and Computer Use automatically with zero confirmation popups; **Ask Sensitive** prompts for risky commands, out-of-root writes, and desktop scopes; **Read-only** blocks all edits, commands, and desktop control.
  - Added a **Default** badge and one-click **Set as default** action inside the bottom-bar permission popover (persisted to `<agent-dir>/pi-studio/permissions.json`, applied to new sessions and synced to unused drafts).
  - Removed the redundant separate desktop approval dropdown from **Settings → Browser & Computer Use**.
- **Workbench tab right-click context menu**: Right-click any Workbench tab for **Close Tab / Close Other Tabs / Close Tabs to the Left / Close Tabs to the Right / Close All Tabs**, preserving any tabs with unsaved edits.
- **Fixed default model not taking effect on new sessions**: New sessions now apply explicit `defaultProvider`/`defaultModel` and `defaultThinkingLevel` even when `enabledModels` is set, and updating defaults in Settings immediately syncs live unused draft sessions (and reused drafts on `+ New Session`).
- **Quick Usage link, per-model breakdown in Quota Popover & Subscription Daily Quota Burn view**:
  - Added a direct **Usage Analytics ↗** shortcut in the top-right **Provider Quota & Usage** popover header.
  - Added a collapsible **By model (N)** breakdown inside each Provider card in both the top-right **Provider Quota & Usage** popover and **Settings → Provider Auth**, showing per-model local token consumption, call counts, and share bars (monthly breakdown for shared monthly subscriptions like Google AI Ultra; today / 7-day breakdown for live quota cards like Magpie and Codex).
  - Split **Settings → Usage Analytics** into two clean views (**Models & Tokens** | **Subscription Quota Burn**) backed by a lightweight local incremental snapshot store (`~/.pi/studio/quota-history.jsonl`, 15-minute background sampling + post-turn & manual refreshes, 35-day retention, zero credentials). Renders 7/30-day remaining-% step curves, daily consumption bars, quota window switcher, 7-day sparklines, and **Reset ×N** badges for percentage-quota subscriptions (top 2 active subscriptions expanded by default).

## [0.22.0] - 2026-12-10

- **IDEA 级 Git 审查与操作工作台**：工作台「变更」标签升级为 **「本会话 / 工作区 / 分支对比 / 提交日志」** 四视图并支持一键 **「全屏审查」**：
  - **分支对比（Show Diff）**：支持任意本地/远端分支（默认智能选中 `origin/main` / `origin/master`）与当前工作区或另一分支互相对比；左侧采用单子节点自动折叠的紧凑目录树、增删统计与按文件持久化 **已审阅 ✓** 进度勾选；右侧默认 **双栏对比（Split）**、词级高亮、语法着色与行级 AI 批注（可直接回流对话让 AI 修复），按需单文件懒加载。
  - **可视化提交日志（Git Log）**：内建轻量纯 SVG 分支轨道图、分支/标签徽章、按分支筛选与防抖搜索、分页加载，支持单条提交审查及 **Shift+点击连续多提交累计范围 Diff**，并可一键切入全屏分支对比。
  - **增强型 Git 命令栏与冲突处理**：分支弹层支持本地 + 远端分支分组筛选、新建、切换/检出远端分支、对比差异、合并（Merge）、变基（Rebase）及未合并保护删除；顶栏新增 `Fetch`、`Pull`（Merge / Rebase / FF-only）与领先/落后提交计数（`↑/↓`）；命中冲突时展示醒目冲突横幅，提供 **「让 AI 协助解决冲突」「一键中止合并/变基」** 及本机已装 **IntelliJ IDEA 一键打开项目目录**。
  - **限宽可拖拽分栏与性能调优**：分支对比目录树与提交日志双侧栏均支持限宽拖拽调宽（双击恢复默认、窗口缩放自动回缩防越界、直接更新 CSS 变量实现 0 重渲染 60fps 拖拽），前端新增 24 条单文件 Diff LRU 缓存与 `memo` 隔离；后端采用单次 `git for-each-ref` 基准探测、并行引用校验、只读命令 `--no-optional-locks` 与有界 `Buffer` 换行计数，在 Windows 与中低配置电脑上同样流畅无卡顿。
- **全仓统一品牌化 `Select` 下拉与界面打磨**：增强 `Select` 组件支持分组标题与紧凑工具栏样式，全仓替换所有 7 处残留原生 `<select>`；修复工作台顶部统一标签栏垂直对齐与间距；Diff 查看器开箱默认双栏对比（窄视口自动回落单栏）。

### English

- **IntelliJ IDEA-grade Git Review & Operations Workstation**: Upgraded the Workbench **Changes** tab into four crisp views (**Session / Working Tree / Branch Diff / Git Log**) with one-click **Full Screen Review**:
  - **Branch Diff (`Show Diff`)**: Compare any local or remote ref (auto-defaulting to `origin/main` or `origin/master`) against the Current Working Tree or another ref, pairing a compacted hierarchical changed-file tree with per-file **Reviewed ✓** progress checkboxes (persisted in `sessionStorage`), prev/next file stepping, lazy single-file diff fetching, default side-by-side **Split** view + intra-line highlighting, and inline AI review comments.
  - **Visual Git Log**: Paginated commit history with a lightweight pure-SVG branch lane DAG graph, branch/tag pills, branch filter & search, single-commit inspection, and **Shift+click multi-commit range diff**.
  - **Enhanced Git Command Bar & Conflict Recovery**: Local + remote branch popover (Switch / Checkout remote / Show Diff / Merge / Rebase / protected Delete / New Branch), `Fetch --prune`, `Pull` (`Merge` / `Rebase` / `FF-only`), live ahead/behind (`↑/↓`) indicators, and a Conflict Alert Banner with **Ask AI to Resolve Conflicts**, **Abort**, and **Open in IntelliJ IDEA** when IDEA is detected locally.
  - **Bounded resizable splitters & low-spec performance**: Draggable bounded splitters (with double-click reset and zero-re-render rAF CSS-variable dragging), 24-entry client Diff LRU caches, component memoization, single-spawn `for-each-ref` base resolution, parallel ref checks, `--no-optional-locks` on read queries, and capped zero-allocation buffer line counting for snappy Windows and low-spec performance.
- **Branded `Select` unification & UI polish**: Extended `Select` with option groups and compact toolbar sizing, replaced all remaining native `<select>` elements across the web app, fixed vertical alignment and spacing in the unified Workbench tab bar, and defaulted `DiffViewer` to side-by-side Split mode (auto-falling back to Unified on narrow panes).

## [0.21.0] - 2026-12-10

- **工作台全新单行标签栏与「预览 + 可折叠目录树」分栏**：合并原有双行顶栏为清爽单行统一标签栏，新增 `+` 新标签启动页（实时搜文件、一键打开文件/变更/终端/概览与本会话触及文件）；看文件时采用通栏单行工具条 + 左侧预览/编辑 + 右侧可拖拽调宽的目录树分栏（右上角一键折叠/展开、窄屏自动收起为抽屉、内置行内筛选与 Git 变更标记及「全部 / 仅变更」切换）。
- **本地跨会话记忆系统**：新增「设置 → 记忆」面板与内置扩展 `extensions/memory.mjs`，支持后台两阶段异步提炼（单会话抽取 + SHA-256 增量全局蒸馏为 ≤ 10 KB 记忆摘要、无变更零 Token 跳过、密钥与敏感 URL 自动脱敏、按 `mtime/size` 跳过未变更会话与热缓存），提供 `memory_list`/`memory_search`/`memory_read`/`memory_add_note` 4 个记忆工具、默认防 MCP/网页间接提示词注入开关、独立整理模型选择、摘要 Markdown 阅读/编辑、手动笔记增删与一键清空（绝不动原生对话历史）。
- **内置联网搜索（Web Search）默认自动启用**：新安装或尚未配置网页搜索的环境下，后台服务启动时自动在后台安装并启用 `pi-studio-web`（公开网页搜索与正文抓取），用户显式停用或离线模式时保持尊重不重复开启。
- **上下文构成透视（增强 `ContextMeter`）与 `/handoff` 无缝会话交接**：底部上下文圆环弹窗新增 5 段彩色占比条与分项估算明细（系统提示与 `AGENTS.md`、工具与各 MCP Server 定义、对话消息、工具调用与输出 Top、思维链），优化悬浮交互防意外关闭；新增 `/handoff [目标]` 命令与「交接新会话」按钮，将关键决策、涉及文件与下一步目标提炼为可编辑简报并一键开启同项目新会话。
- **`/btw` 零污染旁白快问、`/recap` 进展速览与 `/init` 项目指南生成**：
  - `/btw [问题]`（支持 `/side` 与顶栏菜单入口）：在右侧通高悬浮抽屉发起只读旁白快问，自动携带当前会话快照，主任务运行中也可并行提问且绝不污染主会话历史。
  - `/recap`：只读提炼当前会话的「当前目标 / 已完成 / 未完成 / 建议下一步」速览卡片（不压缩、不修改原会话），支持一键将下一步填入输入框。
  - `/init [补充要求]`：隔离个人全局 `AGENTS.md` 干扰，只读扫描当前项目目录树与构建配置文件起草 `AGENTS.md`，提供预览 / 编辑 / 原文件对比，确认后原子写入项目根目录。
- **输入框 `/` 分类命令面板、`$` 技能快捷唤起与 `@` 文件引用升级**：取消 `/` 弹窗 12 条硬截断，新增顶部极简分类胶囊（`全部 / 命令 / Skills / 模板`，支持 `Shift+Tab` 切换）与高频命令置顶分组；支持敲 `$` 直接唤起 Skills 列表，以及单敲 `@` 立刻展示项目文件索引（支持 `@文件:行号`）。
- **界面细节与文案打磨**：优化「定时任务」标签栏与无记录空状态样式，并将用户消息气泡下的编辑、撤回与另开对话图标提示改为更直观的日常表达。

### English

- **Unified single-row Workbench tab bar & split File Explorer**: Merged the two-row header into one clean tab bar with a `+` New Tab launcher (live file search, quick cards for Files / Changes / Terminal / Overview, and session-touched files). Viewing files now pairs a full-width top toolbar with side-by-side preview/editor + a resizable, collapsible right file tree (top-right toggle button, narrow-pane drawer fallback, inline filter, Git status badges, and All / Changed switch).
- **Local cross-session memory system**: Added **Settings → Memory** and built-in `extensions/memory.mjs` with a zero-database two-phase background pipeline (per-session extraction + SHA-256 incremental distillation to a ≤ 10 KB summary, zero-token skip when unchanged, mtime/size scan bypass, hot-path caching, and secret redaction), 4 memory tools (`memory_list`/`memory_search`/`memory_read`/`memory_add_note`), default-off external-tool guard against indirect prompt injection, consolidation model picker, Markdown summary viewer/editor, explicit notes, and one-click reset (never touches native transcripts).
- **Default-on built-in Web Search**: Auto-enables `pi-studio-web` (public web search & fetch) in the background on startup when unconfigured on Node.js 22.19+, while respecting explicit opt-outs and `--offline`.
- **Live Context Breakdown & `/handoff` session handoff**: Enhanced `ContextMeter` with a 5-segment breakdown bar and collapsible details (system prompt, per-MCP tool schemas, chat, top tool outputs, thinking) plus smoother hover interaction; added `/handoff [goal]` to distill decisions, touched files, and next steps into a fresh session brief.
- **Stateless quick actions (`/btw`, `/recap`, `/init`)**: Full-height right-side `/btw` drawer for zero-pollution side questions (works even while streaming), read-only `/recap` progress cards with one-click next-step fill, and `/init` project scanner to preview, edit, and atomically write `AGENTS.md` (isolated from global persona files via `--no-context-files` and guarded against leaked tool markup).
- **Categorized `/` command palette, `$` skills picker, and bare `@` file mentions**: Removed the 12-item truncation on `/`, added category pills (`All / Commands / Skills / Prompts`, `Shift+Tab` to cycle) with frequency ordering, added `$` shortcut for Skills, and enabled instant project file index suggestions on bare `@`.
- **UI & copy polish**: Refined the Automations empty state and tabs, and replaced technical jargon on user-message action tooltips with plain-language labels.

## [0.20.2] - 2026-12-10

- **侧栏点击项目名直接展开/收起**：优化左侧项目目录交互，点击项目名称与点击文件夹图标一致，可直接展开或收起该项目会话列表，不再意外切走当前对话（保留拖拽排序防误触与搜索态直达项目）。
- **Qoder ACP 额度展示比例与进度条**：`qoder-acp` 的订阅额度、个人资源包与组织资源包在存在固定总额时自动计算剩余/已用比例，并在顶栏额度弹窗、状态胶囊与「设置 → Provider 认证」中同时展示进度条、剩余/已用比例及精确 Credits 明细（多资源包场景在顶栏胶囊优先展示仍有剩余的活跃池）。

### English

- **Click project name to expand/collapse in sidebar**: Clicking a project name in the left sidebar now directly toggles expanding/collapsing its session list—matching the folder icon without switching away from the active conversation (while preserving drag-to-reorder and search jump-to-project).
- **Qoder ACP quota progress bars and percentages**: Fixed-cap Qoder ACP buckets (plan, personal add-on, and organization resource packs) now compute remaining/used percentages and render visual progress bars alongside exact Credits details in the header Quota Popover, status pill, and Settings → Provider Auth (preferring an active non-zero pool for the header pill when multiple pools exist).

## [0.20.1] - 2026-12-10

- **更新 Pi Studio 时自动同步升级托管版 Pi CLI**：执行 `piw update` 或在工作台点击一键更新后，自动运行新版 `piw setup` 与守护进程重启，同步将托管版 Pi CLI 与终端 `pi` 链接升级至最新基线（始终保留用户自行安装的全局 `pi` 或显式 `--pi-bin`）。
- **老用户遗留 Antigravity ACP 一键卸载迁移**：若检测到升级前通过 Pi Studio 安装的旧版 `pi-antigravity-acp-provider` 扩展、凭据或残留模型配置，在「设置 → Provider 认证」与「包与扩展 → 第三方 Agent」自动展示退役清理卡片，支持一键卸载扩展与残留配置，并可一键切换至原生 Google AI Ultra 登录（新用户或清理后自动隐藏）。
- **模型目录支持分组与全局一键全选/清空**：在「设置 → 模型目录」顶栏新增「全选 / 全选当前」与「清空已选」，并在每个供应商分组标题栏右侧提供独立的「全选 / 清空」按钮（折叠态下也能直接操作并自动防抖保存）。
- **Google AI Ultra 月度本机用量卡片与 `429` 重置倒计时**：在顶栏额度弹窗与「设置 → Provider 认证」独立展示 Google AI Ultra 月度卡片，精确统计本机本月累计 Token/轮次及今日/近 7 天用量，并在会话触发 Google 月度限额（`429`）时自动解析并展示官方重置倒计时（后续恢复可用后自动清除）。

### English

- **Auto-upgrade managed Pi CLI during Pi Studio updates**: `piw update` and Web UI one-click updates now automatically invoke the newly installed `piw setup` and drop stale managed `--pi-bin` args on daemon restart, keeping both the managed Pi binary and terminal `pi` command up to date (while preserving user-installed global `pi` or explicit `--pi-bin`).
- **One-click legacy Antigravity ACP cleanup for upgrading users**: When leftover `pi-antigravity-acp-provider` packages, auth entries, or stale model refs exist from pre-1.9.0 installs, Settings → Provider Auth and Packages → Third-Party Agents surface a compact retired-adapter cleanup card with one-click uninstall and a shortcut to native Google AI Ultra sign-in (completely hidden for new users and after cleanup).
- **Model Catalog batch select-all & clear**: Added toolbar Select all / Select shown and Clear selected actions plus per-provider group Select all / Clear buttons (usable even while collapsed, with automatic debounced save).
- **Google AI Ultra monthly local usage card & `429` reset countdown**: Surfaces a dedicated Google AI Ultra card in the Quota Popover and Provider Auth showing accurate calendar-month local tokens/turns (plus today/7d), and automatically parses Google's `429` allowance reset countdown from Pi session logs when hit (clearing once calls succeed again).

## [0.20.0] - 2026-12-10

- **升级至 Pi CLI `1.9.0` 基线**：托管 Pi 安装包、全部 6 平台 SHA-256 校验和及内置 Schema 同步至官方 `v1.9.0`（保留对旧版 Pi `1.x` 的向后兼容）；安装托管 Pi 时自动在 `piw` 所在的 `PATH` 目录提供终端 `pi` 命令（macOS/Linux 软链，Windows `pi.cmd`/`pi.ps1`/`pi`；绝不覆盖用户自行安装的全局 `pi`，并在基线升级时自动更新）；将内嵌 Schema 目录重构为版本无关的 `schemas/baseline/`，并新增 `npm run sync:pi-baseline` 自动化同步脚本，降低后续跟进 Pi 新版本的维护成本。
- **原生接入 Google AI Ultra 订阅（`google-ai-ultra`）并移除旧版 Antigravity ACP 适配**：
  - 在首次引导「订阅账号一键登录」与「设置 → Provider 认证」置顶支持 Pi `1.9.0` 原生 `google-ai-ultra` 浏览器 OAuth 登录（免第三方扩展，与 `openai-codex` 并列），首次引导第 1 步精简为「订阅账号一键登录 / Qoder 订阅直连 / API Key」三条清晰路径。
  - 移除已过时的 `antigravity-acp` 托管适配、`extensions/antigravity-policy.mjs` 与 `/antigravity-acp quota` 轮询逻辑（保留历史会话用量统计名称、通用 `*-acp` 工具安全守卫及 Antigravity IDE 外部编辑器启动器；保留原有 Qoder CLI ACP 可选接入）。旧用户可直接改用原生 `google-ai-ultra` 登录，如需清理旧扩展可自行运行 `pi remove npm:pi-antigravity-acp-provider`。
- **支持 Pi `1.9.0` 模型 `label` 与 `rank` 元数据**：模型下拉菜单、模型目录与首次引导均支持展示和检索模型 `label`，并按 `rank` 升序排列同供应商模型（未设 `rank` 的模型排在后面，兼容 Pi `1.8.0`）。

### English

- **Upgraded Pi CLI baseline to `1.9.0`**: Updated the managed Pi installer, all 6 platform SHA-256 checksums, and bundled schemas to official `v1.9.0` (while keeping backward compatibility with older Pi `1.x`); automatically exposes the managed Pi binary as the terminal `pi` command alongside `piw` when no user-installed `pi` exists on `PATH` (POSIX symlink / Windows `.cmd` + `.ps1` + shell shims, never overwriting user installs and auto-updating across upgrades); moved bundled schemas to versionless `schemas/baseline/` and added `npm run sync:pi-baseline` to reduce future upstream version sync overhead.
- **Native Google AI Ultra sign-in (`google-ai-ultra`) and removal of legacy Antigravity ACP**:
  - Pinned Pi `1.9.0` native `google-ai-ultra` browser OAuth alongside `openai-codex` under Subscription Account Sign-In and Provider Auth, simplifying Onboarding Step 1 to 3 focused paths (Subscription Account Sign-In, Qoder Direct via Magpie, API Key).
  - Removed the obsolete `antigravity-acp` managed adapter, `extensions/antigravity-policy.mjs`, and `/antigravity-acp quota` probing (preserving historical usage display labels, generic `*-acp` safety guards, external Antigravity IDE editor launch, and optional Qoder CLI ACP). Existing users can switch to native `google-ai-ultra` and optionally run `pi remove npm:pi-antigravity-acp-provider` to uninstall the legacy extension.
- **Pi `1.9.0` model `label` and `rank` support**: Model pickers, Model Catalog, and Onboarding now display/search model `label` badges and sort models within each provider by ascending `rank` (unranked models last, backward-compatible with Pi `1.8.0`).

## [0.19.1] - 2026-12-10

- **全平台与 Windows 性能专项优化**：
  - **配置自动保存毫秒级响应**：解除 `PUT /api/config/settings`、`PUT /api/models/config` 等保存接口对 Pi 进程同步重启的阻塞，按设置影响分级处理（纯 UI/默认值零重载、支持 RPC 的队列/压缩/重试开关走 1ms 内存 RPC 实时生效、重配置标记为懒重载待下次对话合并生效），修复勾选常用模型因 `settings.json` 时间戳变化误触发 Pi 冷重启的问题。
  - **消除 Provider 检测子进程风暴**：`ProviderAuthManager.listProviders()` 改为基于 `auth.json` 键名元数据、环境变量、自定义端点与可用模型列表做内存预判，仅对存在凭据信号的少数 Provider 按需执行 `pi auth check`，并叠加并发合并与文件指纹缓存（避免一次拉起 40+ 个 `pi` 子进程）；`getAvailableModelsSnapshot()` 增加并发合并、缓存与 `--no-mcp` 轻量化探测参数。
  - **消除 Windows 主线程同步阻塞**：缓存 `resolvePiInvocation()`（`where pi`）与 `resolvePiSchema()` 结果；Windows 项目配置监听改为异步 `fs.promises` 扫描、降频至 2s 并聚焦当前活跃项目，回声抑制窗口扩至 3s；用量扫描增加短 TTL 节流。
  - **前端设置页与轮询瘦身**：设置页按需挂载/卸载（关闭设置即释放 DOM、切走面板不再常驻隐藏节点），精细化拆分 `config_updated` 事件分发避免改通用设置连带刷新全部额度，工作台文件轮询在窗口失焦时自动暂停，模型与 Provider 长列表启用 `content-visibility: auto`。
  - **可选慢操作诊断开关**：支持通过 `PI_WEB_PERF_LOG=1` 打印慢 HTTP 请求、子进程探测与会话重载耗时（默认关闭、零开销、绝不输出凭据）。

### English

- **Cross-platform & Windows performance optimization**:
  - **Instant config auto-save**: Removed synchronous Pi subprocess restarts from settings/model save endpoints via tiered impact handling (zero-reload for UI/default keys, 1ms live RPC for steering/follow-up/compaction/retry toggles, and lazy deferred reload for startup-only changes), fixing accidental cold restarts when toggling favorite models.
  - **Eliminated provider & model subprocess storms**: `ProviderAuthManager.listProviders()` now pre-filters providers in memory using `auth.json` top-level keys, environment variables, `models.json`, and active models — invoking `pi auth check` only for signaled providers with in-flight coalescing and mtime-keyed caching; `getAvailableModelsSnapshot()` adds in-flight coalescing, caching, and lightweight `--no-mcp` probing.
  - **Removed Windows main-thread stalls**: Cached `resolvePiInvocation()` (`where pi`) and `resolvePiSchema()`; migrated Windows project config polling to async `fs.promises` scoped to the active project (2s interval, 3s echo suppression); added short-TTL throttling to local usage scans.
  - **Frontend memory & render diet**: Config workspace now mounts only the active panel and unmounts cleanly on close; narrowed `config_updated` fan-out to avoid redundant quota/model refetches; paused workbench file polling when unfocused; enabled `content-visibility: auto` on long model/provider grids.
  - **Opt-in performance diagnostics**: Added `PI_WEB_PERF_LOG=1` slow-operation logging (disabled by default, never logs secrets).

## [0.19.0] - 2026-12-09

- **Magpie 本地网关按需集成（推荐用于 Qoder 直连）**：支持在引导页与「设置 → Provider 认证」一键下载官方 Magpie（校验 SHA-256）、静默托盘启动（不弹窗遮挡）、后台预热 Qoder 插件并一键拉起浏览器授权（支持国际版与国内版 CN）；支持按上游分组选择性同步模型、展示清晰模型名称、在顶栏聚合展示脱敏实时额度、一键打开 Magpie 管理窗口，以及一键断开并完整卸载 Magpie。
- **Magpie 生图网关桥接**：在「设置 → 图片生成」与 `/generate-image` 中新增本机 Magpie 生图模型自动发现与调用（`/v1/models?kind=image` + `/v1/images/generations`），并在仅使用 Magpie Qoder 时提供 Qoder CLI ImageGen 使用说明。
- **全新 6 步原位轻向导**：首次打开空白会话页直接呈现 6 步原位微向导（选接入方式 → 就地完成连接 → 挑选常用模型 → 设置默认偏好 → 浏览器与桌面操控（可选）→ 发出首条指令），不跳转设置页、每步只做一件事，并可在「设置 → 本地服务」随时一键重置重走。
- **纯本地模型用量统计看板**：新增「设置 → 用量统计」，直接扫描本机 `~/.pi/agent/sessions` 增量缓存统计总 Token、输入/输出/缓存读写构成、缓存命中率、真实平均 TPS、供应商占比、24 小时活跃节奏与模型排行。
- **全局 + 单模型上下文窗口策略**：新增全局默认上下文窗口（64K–1M 预设与自定义 K）及模型目录内的单模型独立覆写（非破坏性存储于 `models.json`），实时生效于自动压缩阈值与上下文仪表盘。
- **免保存按钮的冲突防御自动保存与双列布局**：结构化设置页全面改为单飞队列自动保存（带过期响应防护与后端写入串行锁）；「模型目录」与「Provider 认证」升级为响应式双列布局并支持 ACP 账号一键卸载及残留模型自动清理。
- **配置目录整合至 `~/.pi/studio`**：Pi Studio 守护进程与托管 Pi 状态统一收拢至 `~/.pi/studio`（启动时自动兼容迁移旧版 `~/.pi-web`）。
- **全新视觉动效使用指南页（`/guide.html`）**：全面推倒重构双语使用指南，新增 4 模态首屏交互演示舞台、6 步上手交互轨、Magpie 动态信号流图、斜杠命令操练场、上下文窗口交互沙盒、快捷键 3D 键帽墙与 `⌘K` 指南速搜，支持浅色/深色与中英文切换。
- **Markdown 相对路径本地图片预览**：工作台预览授权项目目录内的 Markdown 文件时，安全渲染同目录下的相对路径栅格图片（PNG/JPEG/GIF/WebP）。

### English

- **On-demand local Magpie gateway integration (recommended for Qoder direct API)**: One-click SHA-256-verified Magpie install, silent tray startup (no blocking window), background Qoder plugin pre-warming, browser OAuth sign-in (International & CN), grouped selective model sync with clean labels, sanitized live quota reporting, launch app shortcut, and clean one-click uninstall.
- **Magpie image generation bridge**: Automatically discovers and invokes image models exposed by a running local Magpie gateway (`/v1/models?kind=image` + `/v1/images/generations`) alongside Pi native models, Codex CLI, and Qoder CLI ImageGen.
- **6-step in-place onboarding micro-wizard**: Guides new users through source choice, in-place sign-in, favorite models, default preferences, optional Browser & Computer Use setup, and starter prompts right on the main canvas — with one-click reset & replay in Settings → Local service.
- **Local Model Usage Analytics dashboard**: New Settings → Usage Analytics tab reading local Pi session JSONL logs with incremental caching to show token trends, cache read/write hit rate, measured TPS, provider share, 24-hour activity rhythm, and top models.
- **Global & per-model context window policy**: Configure a global default context window (64K–1M presets or custom K) or override individual models non-destructively in `models.json`.
- **Conflict-safe auto-save & 2-column settings layouts**: Structured settings auto-save via a single-flight coalescing queue with backend write serialization; Model Catalog and Provider Auth use responsive 2-column grids, and ACP accounts support clean one-click uninstall that prunes stale models.
- **Consolidated `~/.pi/studio` state directory**: Daemon state and managed Pi CLI now live under `~/.pi/studio` with automatic migration from legacy `~/.pi-web`.
- **Rebuilt interactive User Guide (`/guide.html`)**: Ground-up redesign featuring a 4-mode kinetic hero stage, interactive 6-step walkthrough, animated Magpie architecture diagram, slash command playground, interactive context window sandbox, filterable 3D shortcut wall, and `⌘K` guide search in both Chinese and English.
- **Relative Markdown image previews**: Safely renders relative raster images (PNG/JPEG/GIF/WebP) inside authorized project folders during workbench Markdown preview.

## [0.18.5] - 2026-12-09

- 重写中英文 README，区分 Pi 与工作台的职责、基础安装与可选集成，并补充示例界面截图和权限边界。
- 工作台差异按变更块显示行号范围，可跳转；单栏默认换行。原始补丁移入差异摘要的「⋯」，只有补丁存在但没有可显示的逐行差异时才在正文提供入口。
- 会话和本轮差异使用单行工具栏，文件列表可筛选，宽栏打开时停靠右侧，窄栏选中文件后收起。次要操作收进「⋯」，让更多高度留给差异正文。
- 修正 Git 省略空白上下文行前缀时的批注行号。不再用当前工作区内容填补历史或已暂存差异的上下文。

### English

- Updated both READMEs with sample workbench screenshots and clearer installation and integration guidance.
- Diff blocks show line ranges and support jumping. Unified diffs wrap by default; the raw patch opens from ⋯, with a direct link only when there is no line-by-line diff to show.
- Session and turn reviews use a compact toolbar and a filterable file list that docks on the right when there is room.
- Fixed annotation line numbers when Git omits blank context prefixes. Historical and staged diffs no longer use live workspace contents to fill context gaps.

## [0.18.4] - 2026-12-09

- 新回答的生成速度（TPS）、首字延迟和模型参数快照随 Pi 会话保存。重开会话后，回答详情仍显示当时的模型名称、思考强度、上下文窗口和输出上限，不受后续配置修改影响。旧回答缺失的计时或参数不补算。
- 会话树不显示内部计时记录，从回答继续分支时会保留已有测速数据；Pi 丢弃的重试尝试不计入最终回答统计。

## [0.18.3] - 2026-12-09

- Qoder 和 Antigravity 可在对话输入框旁的权限按钮中开启或撤销当前会话的 ACP 自动确认，不影响其他会话或长期配置。
- 审批设置更新期间暂缓发送；涉及 ACP 的跨供应商模型切换需等到回合结束，避免正在执行的工具审批被归到另一个供应商。

## [0.18.2] - 2026-12-09

- 将「思考摘要」和「工作轨迹」改为轻量的可展开文字行，去掉整行气泡，保留工作轨迹的工具活动短条、分类时间线以及运行与出错提示。
- 侧栏项目名改用与下方会话名相同的常规字重，项目与会话标题不再一粗一细。
- 侧栏会话的运行中与等待输入状态改为图标：运行中显示持续转动的圆环，等待输入显示带暂停标记的圆环，不再占一行文字；状态仍保留给读屏和悬浮提示。

## [0.18.1] - 2026-12-09

- 重做使用指南的版式：首页改为紧凑标题区 + 三步上手行 + 按任务查阅的多行多列卡片，卡片随窗口宽度自动换行，不再把五个主题挤在一行。每一章顶部有编号标牌与直达操作，正文的每条任务改成独立卡片，操作路径渲染为面包屑，步骤带编号圆点。
- 新增使用指南的动效层：海报随指针轻微视差并有光晕跟随，卡片悬停时浮现聚光与描边，章节内容按顺序上浮，顶部有一条随滚动填充的进度发丝线，页头在滚动后浮起，搜索与目录面板弹性打开。所有动效只改变位移与透明度，并在系统的「减少动态效果」下全部关闭。
- 修复使用指南在章节切换后部分内容停在透明状态导致页面出现大片空白的问题。
- 修复使用指南「模型与账号」「键盘快捷键」章节标题区右侧整片留白、快捷键行跨度过宽、平台切换按钮被裁切的问题。
- 提高使用指南输入框边框对比度，并把焦点提示改为描边，符合非文本对比度要求。
- 修正使用指南外观面板的配色色点在深色模式下仍显示浅色取值的问题；在系统强制配色模式下，被选中的显示模式与配色按钮改为 Highlight 描边，避免看不出当前选择。
- 在 `npm test` 前清理由 Pi Studio 会话注入的全部 `PI_STUDIO_*` 环境变量，修正在 Pi Studio 内运行测试时权限守卫与代码审查用例因继承真实项目的授权根目录、快照目录与只读标记而失败的问题；新增回归测试，防止后续新增变量再次泄漏进测试环境。

## [0.18.0] - 2026-12-08

- 修复新增无关目录时已有文件的历史差异被误判为不可用的问题。历史差异仍执行路径安全校验，无法验证路径或没有保存差异时会说明具体原因。
- `docs/` 不再随仓库发布，只保留外部用户会读到的 [`PROJECT-ORIGIN.md`](docs/PROJECT-ORIGIN.md) 与 README、`PI-INTEGRATION.md` 的两张配图；设计规范、设计稿截图与内部计划留在本地，由 `.gitignore` 白名单控制放行范围。维护者与 Agent 规则文件 `AGENTS.md` 同样只在本地保留。
- 补齐随构建分发的四款 SIL OFL 1.1 字体的许可证声明：`licenses/` 新增 Inter 与 JetBrains Mono 的许可证全文，`NOTICE` 与 `package.json` 的 `files` 同步列出。
- 简化项目侧栏，去掉会话列表左侧的分组长线，保留会话缩进与当前会话的强调色标记。
- 简化设置页的「返回对话」按钮，打开设置时焦点定位到设置区域。用键盘导航到按钮时才显示焦点描边。
- 将默认的「跟随系统」改为「跟随浏览器」，显示浏览器报告的模式。Pi Studio 在 macOS 上运行时，可独立跟随本机系统外观。
- 新建会话可在发送前选择「不绑定项目」，切换时保留文字、图片和已确认的文本附件。目标已有草稿时会提示先处理，避免混入同一条消息。独立会话显示在侧栏「无项目会话」。
- Computer Use 在同一桌面连接中记住已确认的权限，也可选择「标准模式自动允许」。同页可直达 ACP 工具审批，Qoder 和 Antigravity 的自动放行仅作用于工具权限请求。
- 侧栏采用本地打包的 Bricolage Grotesque 字标，π 标识随当前配色调整。
- 侧栏底部版本号右侧新增网页全屏，可隐藏浏览器的标签栏和地址栏。可用同一按钮、全屏快捷键或 Esc 退出。
- 修复提问面板裁切步骤按钮与选项的问题，统一题号、单选和多选的主题颜色。

## [0.17.1] - 2026-12-08

- Markdown 链接默认用主题色和略粗的字重标识。鼠标悬浮或键盘聚焦时显示与文字同色的下划线。
- 将「语言与区域」移到「外观与排版」的实时预览下方。使用指南直达或跳转到小节时，将键盘焦点定位到标题，整段内容不再出现醒目描边。
- 外观方案按钮会即时标记与当前设置匹配的方案，可同时显示多个生效方案。手动修改、撤销和刷新后，状态会跟随实际设置更新，显式选择默认值也能正确匹配。
- 在「外观与排版」的设置名称旁加入问号说明，支持悬浮、键盘和触屏查看。说明会标明设置影响的区域，以及受窗口宽度、字体和浏览器限制的效果。
- 修复切换拼写检查等设置时页面意外滚动的问题。切回「浏览器默认」会立即恢复浏览器对消息输入框的拼写检查行为。

## [0.17.0] - 2026-12-08

- 外观设置支持浅色与深色分别配置、实时预览、背景与文字颜色编辑，以及跨标签页保存、导入和导出外观方案。应用方案后可以撤销。
- 可独立调整界面、正文、代码和终端字号，选择正文行宽、工作台预览宽度、界面密度和终端配色。
- 新增高对比度、减少动态效果、Diff 符号标记、半透明侧栏、手形光标，以及输入框拼写检查和可选的中文智能标点。
- 对话正文默认使用 15px 字号与 1.8 倍行高，减轻句内加粗，调整列表留白并让普通引用与正文左缘对齐。外观设置可预览对话、工作台文档、代码审查和终端，并模拟窄屏。
- 默认使用本地打包的 Sora 显示界面和正文里的拉丁字形，中文使用系统字体。外观设置可切回 Inter。
- 流式回答的段落、标题、列表和引用中，行内链接尚未闭合时先显示链接文字，完整后再显示可点击链接。
- Markdown 保留六级标题。宽表和长代码可在块内横向滚动，边缘阴影提示隐藏内容。收紧对话中的嵌套引用，减轻普通标注底色，并统一加粗和行内代码链接的颜色。

## [0.16.3] - 2026-12-08

- 修复网页安装已显示的官方更新时可能被拒绝的问题。更新重启期间保留当前标签页，服务恢复后自动返回原会话。
- 修复刷新或重启后回答用时变短的问题。历史会话会从 Pi 保存的消息记录恢复完成时间。
- 调整 Markdown 排版。减轻行内代码的视觉重量，增加中英文之间的留白，并改善标题层级、表格和提示块。
- 编辑排队消息时，将原文字和图片撤回到输入框，可修改附件后重新发送或排队。
- 修复 Markdown 文件预览在工作台最大化后仍停留在原来行宽的问题。

## [0.16.2] - 2026-12-08

- 缩短网页自动检查新版的间隔。切回网页或恢复联网时也会检查。发现新版后提示一次，并在侧栏保留更新标记。

从旧版升级时，可点侧栏底部的版本号并选择「检查更新」，或在终端运行 `piw update`。

## [0.16.1] - 2026-12-08

- 会话摘要固定展开时为正文留出空间。打开工作台会暂时隐藏固定摘要，分栏时可点顶栏图标临时查看，点击外部或移出焦点即可收起。关闭工作台后恢复原来的固定状态。
- 最大化工作台时保留已展开的项目侧栏，工作台占用侧栏右侧的空间，从平板项目抽屉直接最大化时也会保留抽屉。
- 修复矮窗口中固定摘要把发送栏挤出视口，以及用键盘在摘要、工作台和侧栏间切换时的焦点丢失。

## [0.16.0] - 2026-12-08

- 恢复对话左侧的逐轮刻度、摘要和跳转。窄屏可通过「对话快速导航」打开轮次列表。
- 恢复会话摘要里的轮次数、上下文环的悬停详情，以及定时任务的「每小时整点」选项。上下文悬停详情不会挡住消息队列中的操作。
- 定时任务的「执行模型」旁可查看 Qoder ACP 暂不支持无人值守执行的原因。禁止在无人值守任务中使用运行时才确定供应商的虚拟模型。关联项目已移除时，运行记录会说明失败原因。
- 侧栏新增「定时任务」页面。可安排一次性或重复任务，选择模型、思考强度和执行项目。页面和运行记录支持直接打开与刷新，表单复用通用下拉控件。
- 项目栏支持一键展开和收起。项目外的文件预览可复制完整路径或在系统文件管理器中显示。
- 单文件变更卡片只显示一次文件名，并可直达源码。Qoder 已核实的变更摘要在重开会话时仍可查看。
- 在工作台左下角显示 Pi Studio 版本和更新状态。网页自动检查正式版，全局 npm 安装可在任务空闲时确认安装并重启。升级期间出现的新任务可以继续完成。
- Qoder 拦截请求（406）时显示明确提示，保留本轮已生成的回复，并指导用户新建会话。
- 调轻主工作台顶栏、侧栏和额度文字，调整长回复的字号、标题和行内代码。Markdown 只加粗实际标记的文字。
- 单条思考摘要点一次即可展开正文。侧栏项目与会话缩进更紧凑，当前会话以主题色底和分支线标记突出。
- 长工作轨迹和展开的步骤可从固定在阅读区顶部的控件就地收起，并保留当前阅读位置。
- 运行时用 Enter 插入本轮，用 ⌘+Enter（其他平台 Ctrl+Enter）排队。手机端可用发送箭头或「排队」按钮，队列中的消息也能单独插入。
- 顶栏显示正在执行的阶段和额度所属供应商。侧栏突出进行中的状态。顶栏新增可开关的会话摘要小窗，显示本会话变更与文件，并可打开审查、项目文件或终端。
- 修复 Qoder 直接新建或编辑的文件未显示在本轮「已编辑」、会话审查和工作台概览中的问题。
- 修复 MCP 服务页的网页工具启用按钮缺少文字的问题。首次安装与已安装后的启用操作现在分别显示对应按钮文案。
- 重做使用指南首页、模型与账号、快捷键和共用顶栏。首屏插图、标志和控件随主题切换。账号页按登录方式导航，快捷键可按平台切换和筛选，手机上可从紧凑顶栏打开搜索、目录和外观。
- 重做其余六章，加入随主题着色的操作示意、分步说明和设置直达链接。指南搜索也能查到具体步骤中的内容。
- 会话的模型菜单根据窗口空间调整展开方向和高度，思考强度与上下文窗口设置可以完整访问。

## [0.15.2] - 2026-12-07

- 修复 OpenAI Codex、Claude 和 Radius 在本机登录时误走手动输码流程的问题。设置页和首次连接模型入口会打开浏览器完成授权。
- 修正 Provider 认证页可用的登录方式。OpenAI Codex 使用账号登录，Google Vertex AI 和 Hugging Face 使用各自的密钥或平台凭据。Kimi Coding、xAI 和 Meta 显示 Pi 支持的账号登录。
- GitHub Copilot 等需要设备代码的登录会显示授权链接和可复制的代码，输入框只在 Pi 需要用户填写信息时出现。
- 模型目录的供应商列表限制展开高度，长列表可在组内滚动查看。

## [0.15.1] - 2026-12-07

- 精简发行包中的维护文档，保留许可证、作者署名与官方构建来源验证说明。
- 中英文 README 补充 Antigravity 的模型调用、额度查询方式，以及 Google 对个人账号使用第三方工具的规定。

## [0.15.0] - 2026-12-07

- 浏览器操控支持 OpenCLI。标准安装随附 CLI，已有 Browser Bridge 时直接复用网站登录态。任务使用自己的标签页，Playwright Chrome 和 Edge 可在设置中切换。
- 使用指南改为按任务查阅。首页直接展示启动步骤，三个入门章节配有插图。搜索可定位到具体条目，操作截图可在对应步骤展开。补充账号接入、浏览器与桌面操作说明。
- 连接本机工作台时，正常运行 `piw` 自动完成配对。`piw --no-open` 或自动打开失败时可点击终端里 60 秒有效的一次性链接。网页将备用配对码收在「使用其他浏览器或配对码」。
- 新增 `piw help <命令>` 与 `piw status --json`。帮助补齐离线、配置目录、会话目录及网络诊断选项，错误组合与缺失参数值在执行前提示。
- 发布包包含作者署名和官方来源说明。GitHub Release 同时提供 SHA256SUMS 与可通过 GitHub CLI 验证的构建来源证明。

## [0.14.1] - 2026-12-07

- 在「设置 → Provider 认证 → ACP 账号登录」可直接安装并连接 Google Antigravity 或 Qoder 国际版。未安装组件或尚无模型时，两个入口也可见。连接后可检查模型、打开模型目录并查看可用额度。
- 修复 Google Gemini 误显示「账号登录」、点击后却要求输入 API Key 的问题。Google Gemini 行提供密钥接入，使用 Google 账号的用户可直接选择 Antigravity。
- 浏览器连接设置现已说明：可直接点「允许」，在沿用网站登录态的新标签页开始任务；也可以勾选已打开的页面。

## [0.14.0] - 2026-12-07

### 新增

- 新增「浏览器与 Computer Use」设置页。首次安装默认开启两个独立开关。浏览器可使用 Chrome 或 Edge 中经官方扩展授权的标签页及原有登录态，桌面控制使用随平台安装的 Cua Driver。首次使用时按提示授权。

- **新用户首次零模型首屏直连引导（[`ModelOnboardingStage`](web/src/components/ModelOnboardingStage.tsx)）**：当检测到本机尚无可用模型（同时过滤 Pi 1.8.0 空目录时的 `unknown` 占位模型）时，空白对话首屏自动呈现清爽非侵入式接入舞台，聚合 OpenAI (Codex)、Google Antigravity、Qoder 与 Claude / GitHub Copilot 一键原地登录（自动探测本机 Codex 订阅、Antigravity 扩展与 Qoder CLI 安装态，并在缺少 PTY 后端时自动切至自定义接口），以及可折叠的常用供应商 API Key 与自定义 OpenAI 兼容接口配置；任一渠道接通后自动刷新模型并切回对话聚焦输入框，点击「稍后配置」后仍可通过输入框的「连接模型」胶囊随时唤回。

### 改进

- 项目行保留「＋」新建会话。「⋯」菜单提供新建隔离 Worktree 会话、管理项目目录和查看已归档会话。侧栏顶部的放大镜与漏斗可展开搜索或按会话状态筛选。
- 设置页统一标题、列表、开关和窄屏布局。整页配置从页头保存，文件从编辑器标题栏保存，成功后就地反馈。

- **空对话首屏极简提纯、输入框精简重塑与项目名视觉强调**：移除空对话首屏多余的副标题、3 张模板起步卡与底部快捷键提示行（[`TurnList.tsx`](web/src/components/TurnList.tsx)、[`App.tsx`](web/src/App.tsx)），修复标题与输入框间距过大的问题使其紧凑居中（[`conversation.css`](web/src/styles/conversation.css)）；项目名采用主题强调色等宽胶囊（`.empty-hero-project`）与周围文字自然区隔；将输入框底部「图片 / 文本文件 / 斜杠命令 / 生成图片」4 个散落入口收拢为单个圆形 `+` 弹出菜单（[`Composer.tsx`](web/src/components/Composer.tsx)），ACP 模型下隐藏不可交互的灰态 `标准（ACP）` 按钮、空会话 `0%` 时自动隐藏上下文圆环，并升级输入框圆角比例、多层立体阴影、主题色聚焦光晕与圆形发送按钮质感（[`composer.css`](web/src/styles/composer.css)）。
- **侧栏无外框文件夹目录树、缩进层级与隐藏冗余拖动图标**：移除项目外层卡片边框、字母微标及桌面悬停占位的 6 点拖动握把图标（保留桌面整行指针丝滑直拖、触屏紧凑握把与键盘 `:focus-visible` 抓取排序无障碍支持）；新增定制双色开合文件夹图标（[`ProjectFolderIcon`](web/src/components/Icons.tsx)）替代展开/折叠箭头；重建项目与子会话的水平缩进层级（引导细线对齐文件夹图标中轴，子会话标题相对项目名加深 20px 缩进且选中/未选中零横向跳动），当前会话改为清爽浮雕白底胶囊。
- **侧栏悬浮提示（Tooltip）右侧外置与防误触延迟**：[`TooltipLayer`](web/src/components/TooltipLayer.tsx) 新增右侧定位模式（`data-tooltip-placement="right"`）、420ms 悬停意图延迟（连续浏览热切换 80ms、未弹出时不吞噬 `Escape`）以及拖拽期间自动静音；侧栏项目与会话悬浮提示统一浮于侧栏右缘外侧、绝不遮挡下方会话列表，未截断的普通空闲会话不再弹出冗余重复提示。
- **Qoder ACP 模型支持思考强度选择与更准确的复用登录状态提示**：[`extensions/qoder/acp.mjs`](extensions/qoder/acp.mjs) 与 [`extensions/qoder/index.js`](extensions/qoder/index.js) 按 Qoder ACP 模型元数据自动识别支持推理的模型（设置 `reasoning: true`），并在每轮请求前按当前模型实际声明的 `thought_level`（`reasoning_effort`）档位将 Pi 思考强度（`关 / 极低 / 低 / 中 / 高 / 极高`）精准下发至 Qoder；同时改进 [`agent-setup.js`](extensions/agent-setup.js) 与 [`third-party-agents.ts`](src/pi/third-party-agents.ts)，当 Qoder 直接复用本机已有官方 CLI 登录态时不再提前误显「请在弹出的浏览器窗口中完成登录…」，仅在真正唤起浏览器登录时才切换至该提示。
- **常用模型筛选清单支持可读模型名显示与一键「设为默认」**：在「配置中心 → 模型目录 → 常用模型筛选（`enabledModels`）」与「新会话默认模型（`defaultModel`）」中优先展示人类可读的模型名称与供应商标识（悬停提示保留完整配置模式/原始 UUID 代号，避免 Qoder 等 UUID/代号模型难以辨认），并在常用清单每条具体模型行直接提供 `☆ 设为默认 / ★ 默认` 切换按钮（[`ModelAuthPanels.tsx`](web/src/components/config/ModelAuthPanels.tsx)，兼容去除 `:thinking` 后缀），无需再去下方完整目录翻找设置默认模型。

### 修复

- 修复 Finder 未选中 CuaDriver.app 及 macOS 权限状态识别不完整的问题。Windows 会等待资源管理器目录就绪后选中驱动，Linux 支持定位驱动，三个平台均可复制驱动路径。浏览器连接检查和 Qoder 可识别当前图形会话。

- **修复 `⌘K` 命令面板分类栏高度被列表挤压变形的问题**：为 [`command-palette.css`](web/src/styles/command-palette.css) 的搜索栏（`.cmdp-search-row`）、分类栏（`.cmdp-tabs`）与底栏（`.cmdp-foot`）补齐 `flex-shrink: 0`，固定标签胶囊高度与居中对齐并隐藏横向滚动条，避免结果列表较长时把「全部 / 会话 / 项目 / 文件 / 命令 / 操作」压缩贴边。
- **修复 Provider 认证、额度归属与 OAuth 完成竞态问题**：修复 [`ModelAuthPanels.tsx`](web/src/components/config/ModelAuthPanels.tsx) 与 [`provider-quota.ts`](src/pi/provider-quota.ts) 将 Codex 订阅周额度错误挂载/合并到 `openai` API Key 或环境变量卡片上、以及双账号并存时重复累加 Codex 本地用量的问题；[`provider-auth.ts`](src/pi/provider-auth.ts) 准确区分 `auth.json`、`models.json` 与环境变量凭据（显示「环境变量」徽标并隐藏无效「登出」），OAuth 登录完成前先等待空闲 Pi 运行时重载就绪，彻底消除登录后首屏仍读到旧空模型目录的竞态；已就绪 OAuth 卡片改为「重新登录」，扩展接入卡片显示「扩展接入」徽标且不再误显「更新 Key」。
- **跨平台 Provider 检测与安装健壮性修复（macOS / Windows / Linux）**：扩展 [`cli.mjs`](extensions/qoder/cli.mjs) 探测路径，覆盖 Windows 全局 `%APPDATA%\npm`、pnpm、Volta、Scoop、Bun 及 macOS `/opt/homebrew/bin`、`dirname(process.execPath)`（nvm/fnm）并排除 Windows Qoder 桌面 IDE 可执行路径；修复 [`setup-process.ts`](src/pi/setup-process.ts) 在 Windows Volta/Scoop/fnm 环境下硬编码 `npm-cli.js` 导致自动安装失败的问题，规范化 Windows `Path`/`PATH` 大小写合并，并为安装子进程补充精简 `PATH` 兜底；修复托管独立版 Pi 1.8.0（Bun 可执行文件）加载 [`web-tools.mjs`](extensions/qoder/web-tools.mjs) 时因 `process.execPath` 差异无法向 Qoder 转发内置 Web/Browser MCP 工具的问题。

## [0.13.2] - 2026-12-07

### 改进

- **侧栏项目与会话目录视觉重设计**：展开的项目升级为微浮雕工作区卡片（激活项目配主题微光描边），搭配 6 色低饱和建筑矿物字母微标（[`sidebar-visuals.ts`](web/src/lib/sidebar-visuals.ts)）与柔和实心圆角展开三角（[`DisclosureTriangleIcon`](web/src/components/Icons.tsx)）；右侧操作按钮改为悬停渐变浮层，彻底解决静止态项目名被截断的问题；取消与树形引导线冲突的双竖线，当前选中会话改为立体主题淡 tint 胶囊；自动将 `/goal`、`/skill:` 等前导斜杠前缀提炼为清爽微标签。
- **清理内部进程态（`已加载 / 未加载`）界面噪音**：移除侧栏空闲会话的 `loaded` 绿点与提示词、会话行菜单的「加载会话 / 卸载会话」、顶栏 `已卸载` 芯片及 `⌘K` 命令面板的 `已加载` 徽标，仅保留「当前选中 / 运行中 / 等待输入 / 未读 / 已置顶」等用户真正需要关注的状态；后台 Pi 进程继续保持按需自动拉起与闲置 15 分钟自动回收。

## [0.13.1] - 2026-12-07

### 新增

- **通用 ACP 工具权限策略与弹窗快捷授权（兼容 Qoder、Antigravity 及未来所有 ACP Agent）**：新增统一策略存储 [`acp-permissions.mjs`](extensions/acp-permissions.mjs)（持久化至 `<agent-dir>/pi-studio/acp-permissions.json`）与 `PUT /api/agents/acp-permissions` 接口，在「配置中心 → 包与扩展 → 第三方 Agent」提供全局默认 + 按 Provider 覆写 4 档策略（`每次确认` / `自动放行文件编辑` / `智能自动放行` / `全部自动放行（免弹窗）`）；Qoder 与 Antigravity 自动同步原生权限模式，[`SessionRuntime`](src/server/session-runtime.ts) 宿主级通用权限弹窗分类器兼容任意未来新增 `*-acp` Agent 实现免弹窗自动放行，并在确认横幅上自动附加「本会话自动同意」与「始终自动放行」快捷按钮（严格排除登录/模型选择、`ask_question`、Pi 原生高危守卫及 `PI_STUDIO_FORCE_READ_ONLY=1` 只读环境）。
- **侧栏项目折叠态持久化与项目/会话丝滑拖拽排序**：新增 [`sidebar-preferences.ts`](web/src/lib/sidebar-preferences.ts) 与 [`use-smooth-reorder.ts`](web/src/lib/use-smooth-reorder.ts)，将项目展开/折叠状态（`pi-web-sidebar-expanded:v1`）与手动排序后的项目及会话顺序（`pi-web-sidebar-project-order:v1` / `pi-web-sidebar-session-order:v1`）同步持久化到浏览器 `localStorage` 并跨标签页同步；支持指针平滑直拖/握把拖拽、实时插槽指示线、容器边缘自动滚动、210ms FLIP 释放补间、Esc 平滑取消及完整键盘抓取排序。

### 改进与修复

- **工作台文件预览与 Diff 顶栏替换为系统文件管理器定位**：将文件预览（含 HTML 文件）与 Diff 顶栏的「在外部编辑器中打开」按钮替换为按系统显示的「在访达中打开 / 在资源管理器中显示 / 在文件管理器中打开」，修复本机 `PATH` 存在非 GUI 的 `agy` Agent CLI 时误显「在 Antigravity 中打开」且点击无响应的问题（[`WorkbenchPane.tsx`](web/src/components/WorkbenchPane.tsx)、[`editor-ui.ts`](src/platform/editor-ui.ts)）。

## [0.13.0] - 2026-12-07

### 新增

- **「安静的仪器」前端设计系统 v3**（本地设计规范 `docs/design/`，不随仓库分发）：重构全站视觉令牌（[`tokens.css`](web/src/styles/tokens.css)）与基础原语（[`web/src/components/ui/`](web/src/components/ui/index.ts)、[`ui.css`](web/src/styles/ui.css)），保留全部 4 套低饱和建筑调色板（青瓷 Jade / 蓝晒 Blueprint / 琥珀 Amber / 鸢尾 Iris）× 浅/深双色（Amber 警告色自动偏朱红避撞、全量 WCAG AA 对比度验算），统一 7 级字阶、4px 间距网格、5 级圆角、3 档密度联动及触屏/高对比度媒体适配；新增设计系统防退化单测 [`design-system-v3.test.ts`](test/unit/design-system-v3.test.ts)。
- **空会话居中英雄态与平滑停靠动效**：新建空会话时输入框垂直居中，配合项目感知标题、3 张快捷起步卡与跨平台快捷键提示；居中态模型与权限选择器自动向下展开不遮挡标题，发出首条消息后通过 280ms FLIP 动效平滑停靠到底部且不丢输入焦点。
- **视觉记忆点「工作轨迹（Work Trace）」**：重构 [`TurnProcessPanel`](web/src/components/TurnProcessPanel.tsx) 为顶部彩色行为微条形图（读/写/命令/出错色块）+ 左侧连续垂直时间线主干，流式运行中始终展示最新步骤并支持逐项展开/折叠；退役右侧常驻 9 点悬浮导航条，新增 `⌥↑ / ⌥↓` 对话轮次键盘跳转。

### 改进

- **顶栏瘦身、侧栏与响应式覆盖抽屉**：顶栏（[`HeaderBar`](web/src/components/HeaderBar.tsx)）收敛为 44px 5 槽位布局，新增无边框状态+额度进度条胶囊与统一「⋯」溢出菜单（带方向键导航与 `Esc` 焦点归还）；侧栏筛选统一为分段控件；平板/窄屏（≤ 1100px，以及侧栏展开时的 1101–1228px）下工作台自动转为右侧覆盖式抽屉并支持 `Esc` 关闭，不再挤压主阅读栏。
- **工作台与配置中心去噪音重构**：工作台头部统一 44px 下划线标签页与素色计数，收口分支/提交/Diff 分段控件与语义行内高亮；配置中心「上下文与提示词」（[`ContextFilesPanel`](web/src/components/config/ContextFilesPanel.tsx)）改为垂直加载顺序主干 + `StatusDot` + 锁图标 + 无框 JS 中间省略 `PathText`（禁用 CSS `direction: rtl`）+ 编辑器底栏与防并发 `⌘S/Ctrl+S` 保存；「MCP 服务」（[`McpPanel`](web/src/components/config/McpPanel.tsx)）收拢为单一 `+ 添加服务` + `⋯` 菜单与单行不折行双列服务器行；同步更新中英文界面文案与使用指南。

## [0.12.1] - 2026-12-06

### 修复

- **定时自治巡检终态原子提交**：修复 [`AutomationScheduler`](src/server/automation-scheduler.ts) 在巡检子进程退出前提前将运行记录切换为终态（如 `completed` / `failed`）导致的极短时间窗状态竞态；现改为待 `rpc.shutdown()` 彻底清理进程组后，再原子化一次性提交终态、报告与释放 `activeRuns` 占用，避免刚结束的巡检在毫秒级窗口内误触发「已有运行中实例」或与 `piw status` 计数不同步。

## [0.12.0] - 2026-12-06

### 新增

- **全局五域 `⌘K` 命令面板、独立 `⇧⌘F` 聚焦侧栏与项目级增量文件索引（§7.3）**：新增后端 [`WorkspaceFileIndex`](src/server/workspace-file-index.ts)（支持 macOS 单路径递归增量更新、Windows 无句柄占用与 Linux TTL 兜底、凭据/越界软链过滤、独立请求取消隔离及模糊排序）与 `GET /api/projects/:id/files/index`；`⌘K` 聚合「会话 / 项目 / 文件 / 命令与技能 / 操作与设置」五域（支持 `@`/`#`/`/`/`>`/`!` 前缀与 `⇧Enter` 插入文件 `@引用`），`⇧⌘F` 独立负责侧栏搜索聚焦。
- **Git 高级交付扩展（§7.4）**：为未脱敏、未截断差异层签发 `diffVersion + hunkIds`（保留 CRLF 与空上下文行），支持在 Unified / Split Diff 中逐 Hunk 暂存与取消暂存（窄工作台按钮吸顶右对齐，过时返回 `409`）；提交弹窗新增基于已暂存 Diff 脱敏起草提交说明的「AI 生成说明」（校验 `expectedFingerprint`、拦截 `.env`/凭据/受保护配置文件并显式标注实际推理 Provider/Model）；新增「推送 / PR」交付弹窗，支持绑定分支与 `HEAD` 指纹的非强制 `git push` 及带 fail-closed 重复 PR 拦截（`409`）的 `gh pr create`。
- **真原子化联合 Checkpoint 撤销（§7.2）**：用户轮次操作栏支持从当前活跃叶节点连续倒序原子回退尾部多轮文件修改与会话树叶节点；两阶段预检必须 100% 通过轮次间连续性、冷重启写工具快照校验、`expectedLeafId + planFingerprint` 与磁盘指纹校验才写盘（取消部分成功 HTTP `200`），写入 `<state-dir>/checkpoint-journal/` 恢复日志，在文件写入或分支树切换失败时自动补偿恢复全部磁盘文件，守护进程启动时自动恢复崩溃遗留日志。
- **定时 Automations 自治调度（§7.1）**：新增持久化于 `<state-dir>/automations.json` 的 Cron 定时巡检与手动「立即巡检」调度器，内置重启崩溃恢复、槽位去重、休眠错过策略（`skip` / 合并至多 1 次 `run-once`）、ACP 工具守卫门控、子 Agent 硬上限（`PI_STUDIO_MAX_SUBAGENTS`）、默认单次费用上限（`maxCostUsd`）、无人审批自动拒绝、POSIX 进程组 `SIGTERM → SIGKILL` 强制清理及 `piw status` 停机保护；永久禁止无人值守直接写入母项目目录与自动执行 `.pi/worktree-setup.sh`。

### 修复

- **Windows 8.3 短路径、Git Bash 与 CRLF 兼容性修复**：新增 [`canonicalRealpath`](src/platform/paths.ts)（基于 `fs.realpathSync.native`）与 [`resolvePosixShell`](src/platform/shell.ts)，修复 Windows 下临时目录或短路径（如 `C:\Users\RUNNER~1\...`）与 `git rev-parse --show-toplevel` 返回长路径不一致导致 Git 写入及 Worktree 创建被误判为仓库子目录的问题；Windows 执行 `.pi/worktree-setup.sh` 改为优先解析 Git Bash 而非 `System32\bash.exe`；Hunk 差异解析保留 CRLF 回车符与末尾空上下文行，确保 Windows CRLF 仓库逐块暂存/取消暂存正常工作。
- **窄屏排版与弹窗 Toast 精修**：`.sidebar-footer` 改为单行弹性布局避免 4 图标换行；弹窗打开时顶部 `.toast-stack` 自动避让弹窗标题栏；修复离群进程组关闭超时未发送 `SIGKILL` 的问题。

## [0.11.0] - 2026-12-06

### 新增

- **一等 Git Worktree 隔离并行会话（M3.1）**：支持在完整 Git 仓库项目一键新建独立隔离 Worktree 与任务分支（持久化于 `<state-dir>/worktrees.json`，冷重启自动恢复归属），将 Pi 工作目录、唯一授权根、工作台文件树、Git 面板、终端与子 Agent 严格隔离于副本目录内（绝不泄漏母项目目录）；对 `.pi/worktree-setup.sh` 实行内容预览与 SHA-256 哈希单次显式授权执行；提供单一路径保守回流（先校验 Worktree 与母工作区干净，冲突自动 `git merge --abort`）、带活跃会话/未提交/忽略文件/未合入提交预检的安全清理与启动孤儿 Worktree 扫描提醒。
- **宿主待投递队列行内编辑/重排与安全外部文本附件（M3.2）**：在排队追问条清晰区分「宿主待投递队列（尚未进入 Pi）」与 Pi 内部队列，支持单条行内编辑、上下重排、单独删除与一键 `steer`；支持从工作台文件树拖拽插入项目内 `@相对路径`，以及通过安全脱敏预览弹窗附加外部纯文本文件（前后端双重复用 [`secret-file-guard.ts`](src/shared/secret-file-guard.ts) 严格拦截 `.env`/`.env.*`/`auth.json`/`models.json`/`mcp.json`/私钥并脱敏疑似密钥，带 128 KiB 单文件与 5 文件 / 64,000 字配额）。
- **原生会话分支树 `/tree`、隔离 `/fork` 与原位编辑重发**：新增 `extensions/session-tree.mjs`（`/pi-studio-tree-nav`）、顶栏分支计数按钮与 `SessionTreeDrawer` 分支树抽屉（支持可选脱离分支摘要）；支持用户轮次一键「从此处分叉」与「编辑并重发」（保留文本或图片附件，在隔离离线 Pi 进程内通过原生 `fork` 新建独立分叉会话，原 `.jsonl` 保持不变）。
- **工作台安全 Git 控制面**：工作台「变更 → Git 工作区」支持本地分支切换与新建、已暂存/未暂存分层列表、单文件与全部暂存/取消暂存、带 `mtimeMs`/`size` 防碰撞校验与二次确认弹窗的放弃更改/删除未跟踪文件，以及绑定 `HEAD + 暂存区` 指纹与 `git commit -F -` stdin 传入说明的显式提交模态框；严格拒绝子目录越权写操作并经 WebSocket `git_status_updated` 同步多标签页。
- **三档会话权限胶囊（`只读 / 高危确认 / 标准`）与 `/permission`**：扩展 [`permission-guard.mjs`](extensions/permission-guard.mjs) 与输入框左下角权限胶囊，在既有硬性 `read-only` 之上新增 `ask-risky` 高危确认档（自动放行项目内常规修改，拦截并按 60 秒倒计时默认拒绝确认高危 Shell 命令、越界写入、符号链接逃逸、子 Agent 派发与敏感凭据路径，支持按精确命令/目标范围记住本会话放行规则与一键清空；明确提示基于 Pi 工具拦截与路径校验而非 OS 级沙箱），并与 `/plan`、`/review` 只读锁及外部 ACP 模型阻断逻辑完整联动。
- **只读权限守卫与多 Agent 能力门控**：新增共享只读守卫扩展 `permission-guard.mjs`（支持 `PI_STUDIO_FORCE_READ_ONLY`）与 Provider 能力检测；主从子 Agent 在只读模式下严格校验 `researcher` / 审查任务工具白名单，并阻止将只读子任务派发给不受 Pi 工具守卫保护的外部 ACP 通道。
- **输入框 `↑`/`↓` 历史输入导航**：支持在输入框首行按 `↑` 连续回溯本会话发送过与跨会话保留的历史 Prompt、按 `↓` 前进并还原原有草稿，兼容中文 IME 输入法、命令/文件补全菜单及 Undo 栈保护。
- **一等公民 `/plan` 只读规划模式**：新增 `plan-mode.mjs` 扩展与输入框上方 `PlanBanner`，在只读锁保护下调研并调用 `plan_ready`（绑定同分支 `session + leafId + planRevision` 幂等校验），支持一键「批准并执行」、原子化「转入 `/goal` 执行」或提交修改意见。
- **分层 Split/语法高亮 Diff 与只读 `/review`**：Git 工作区差异按「已暂存 / 未暂存 / 新增文件」三层返回与切换（含跨层上下文切片展开与双栏 `lowlight` 语法高亮/行内对比），支持绑定变更层与指纹的行内批注；新增只读审查扩展 `code-review.mjs`（支持真实 Diff 注入与 `--session` 净改动包）与工作台「AI 审查」快捷按钮。
- **侧栏会话置顶、单调未读与状态筛选**：支持「全部 / 进行中 / 未读 / 已置顶」筛选、会话置顶及基于 `<state-dir>/session-ui-state.json` 单调游标的多标签页同步未读提示（不修改原生会话 `.jsonl`，并结合窗口聚焦状态消除误标记）。
- **允许列表外部编辑器快捷打开**：在工作台文件预览与变更头部新增一键打开按钮（严格硬编码白名单 `Antigravity`、`Cursor`、`VS Code`、`Zed`，经 `shell: false` 与 Windows Electron 直连启动并拦截全链路符号链接与敏感凭据文件）。
- **本地优先环境诊断命令 `piw doctor`**：支持一键检查 Node.js、Pi CLI 与基线版本、PTY、守护进程带控制鉴权的构建指纹一致性、核心配置 JSON + Schema 校验、Git/编辑器与项目路径，支持 `--json` 机器可读输出与按需开启 `--network` 公网探测（含代理连通性提示，默认零外网请求且绝不输出密钥）。

### 加固与修复

- 权限守卫规范化 `@` 与 `file://` 路径输入前缀、检查多重定向全部目标路径，并在 `ask-risky` 下覆盖 `run_subagent` / `run_subagents`；`session_tree` 切换分支时清空本会话临时放行规则，对话框超时主动向 Pi RPC 回发 `{ cancelled: true }` 避免挂起。
- Git 暂存区指纹改为纯只读流式 `git --no-optional-locks ls-files --stage -z`（彻底消除 `.git/index.lock` 并发竞争与大仓 `maxBuffer` 截断）；全链路路径操作启用 `--literal-pathspecs`，切换分支先校验 `refs/heads/<branch>` 防止误覆盖同名改动文件，放弃改动强制要求 `mtimeMs`/`size`。
- 修复隔离 Worktree 内 `/fork`、`/edit-diff`、点击文件路径与 Shell PTY 绑定边界，确保隔离副本内分叉、Diff、终端与工作台 Git 提交 409 刷新均严格保持在 Worktree 目录内；保守回流同时串行持有 refs 与 index 锁，初始化脚本仅退出码为 0 时记录已批准哈希。
- 统一分支树、Git、Worktree、权限胶囊与队列样式表至架构级设计 Token（补齐 `.btn-primary-sm` / `.btn-danger-sm` / `.btn-xs` 与浅深色边框对比度），修复权限胶囊在宽屏开启工作台时的右侧裁切与外部文本附件动态 Markdown 围栏转义。

## [0.10.8] - 2026-12-06

### 修复

- 修复生图探测缓存竞争与事件循环阻塞：隔离失效代数避免飞行中旧探测污染新缓存、被替代请求自动衔接新探测或最新缓存，并修复前端并发刷新竞态覆盖；Windows 下改用异步 PowerShell 探测 Store 版 Codex 与短时负缓存，且限定仅从显式 `PATH` 绝对路径查找可执行文件，避免误触项目目录内同名程序。
- 修复 OAuth 自动开窗与进程清理隐患：整段剥离跨分片 ANSI 序列、抑制未完整接收时的分片截断开窗、支持跨行登录提示匹配、过滤控制字符并安全兜底，同时在取消流程后及时停止保留整段 PTY 缓冲。
- 加固工作区 Git 差异安全与根目录锁定：`getFolderGitDiff` 拒绝目录/越界前缀并按单文件补丁头校验，对 `models.json`、`mcp.json` 与 `.env*` 变更与未跟踪文件严格脱敏（损坏配置直接拒绝），并为目录树与文件搜索补充 pinned root 校验；同时修正原始主题保存广播资源名不一致问题。
- 修复前端批注、搜索与路由细节：修复 `DiffComments` 校验异常锁死、跨会话串写及核对期间删改草稿被误发问题；修复 `useSessionSearch` 修订版本变化仍命中过期缓存与 `searchJump` 回退误跳；修复全局核心设置跨项目重载丢失未保存草稿、无按钮历史轮次 Tab 失焦、源码分块预览切文件及 `Cmd/Ctrl+F` 行为与 Safari `beforetoggle` 兼容问题。

### 改进

- 补全外部更新提醒横幅、Subagent 卡片及报错横幅的 CSS Token 与危险变体，修复禁用主按钮与浅/深色下「登出」按钮对比度。
- 优化设置中心与工作台排版：修复 `/settings/agents` 标签折行导致的输入框错位、`/settings/custom` `API Key` 等表单输入框过窄截断占位符、`/settings/providers` 加载态闪烁“未找到”与原始英文枚举展示，以及 `768px` 窄屏下工作台目录行拥挤、顶栏项目名丢失、弹窗选项自动滚动定位和点击后悬浮提示停留问题。

## [0.10.7] - 2026-12-06

### 修复

- 修复「重新检测」按钮 10 秒内点击无反应：防抖误伤了手动探测，现手动探测立即执行，自动刷新仍走缓存。
- 修复 Codex 自动发现失败后被负缓存锁死的问题：仅缓存成功结果；后台仅向探测子进程注入已发现的绝对路径，不再以 bare `codex` 禁用扩展侧发现。
- 修复 OAuth 自动开窗可能误开帮助文档链接：改为逐行选择首个登录语义链接，并跳过 docs/help 行。

## [0.10.6] - 2026-12-06

### 修复

- 修复 Windows 新增项目选择本地目录时，原生文件夹对话框被浏览器挡在身后、需 Alt+Tab 才能看到的问题：对话框置顶显示并尝试前台激活。

## [0.10.5] - 2026-12-05

### 改进

- 生图设置页不再因窗口聚焦、页签切回或配置广播反复强制重探：自动刷新改走服务端缓存，仅「重新检测」按钮强制探测，且强制探测加 10 秒防抖。
- Codex 可执行文件的发现结果在后台进程内缓存并注入探测子进程，避免每次探测都额外启动 PowerShell 查询应用包。

## [0.10.4] - 2026-12-05

### 修复

- 修复 Windows 自动打开浏览器失败并弹“找不到 \ 文件”的问题：改用不经 cmd.exe 的 rundll32 协议handler 打开 URL，避免引号被转义后命令解析错乱。

## [0.10.3] - 2026-12-05

### 修复

- Windows 下自动发现 ChatGPT/Codex 桌面版内置的 `codex.exe`（商店版不放 PATH），无需再手动设置 `PI_STUDIO_CODEX_BIN` 即可使用 Codex 生图回退。
- 修复生图探测冷启动假阴性：Codex 握手超时从 8 秒放宽到 20 秒并在失败时重试一次，目录探测外层超时同步放宽，避免首次检测误报“无可用生图模型”。

### 改进

- 账号 OAuth 登录在本机访问时自动打开默认浏览器完成授权（含防注入的 URL 校验），界面提示“已自动打开浏览器”，仍保留手动链接兜底；远程访问不自动打开。

## [0.10.2] - 2026-12-05

### 修复

- 修复 Windows 下安装托管 Pi CLI 时因杀毒/索引服务短暂锁定刚解压的可执行文件而报 EPERM 失败的问题。搬移安装目录改为带重试，清理临时目录的失败不再掩盖真实错误，遗留的 `.install-*` 临时目录会在下次安装时自动清扫。
- 修复 Windows 下 PATH 探测优先取到无扩展名 npm shim 导致无法识别已全局安装的 Pi CLI、进而反复回落下载托管包的问题。现在优先 `.exe`，其次 `.cmd`/`.bat` shim。

## [0.10.1] - 2026-12-05

### 修复

- 修复 Windows 下工作台误判项目目录越界的问题。文件树、续页和文件搜索使用与项目路径校验一致的路径格式。

## [0.10.0] - 2026-12-05

### 新增

- 侧栏支持会话正文搜索并跳转至命中轮次，归档可按正文筛选。文件树支持续页、跨目录搜索及输入框 `@文件名:行号` 补全。
- Git、会话和单轮差异支持点击新旧行号批注，保留原行和意见后可一次加入当前对话草稿。

### 改进

- 统一设置页的正文宽度、留白和下拉控件，整理 Agent 角色的工具栏、表单与保存反馈。下拉菜单支持方向键、字首查找和 Esc 关闭。
- 当前标签页刷新可恢复未发送的文字。核心设置按作用域保留表单与 JSON 编辑，窄屏增加可搜索的分类选择器。通知主体让出点击区域。
- 思考摘要增量传输，长会话和大源码按阅读区域渲染。归档与恢复合并重复的列表读取，工作台隐藏时暂停文件预览轮询。

### 修复

- 服务重启后，历史子 Agent 卡片可打开原生会话保存的任务摘要与输出预览。
- 配置文件发生变化时，保存旧的 JSON 草稿会提示冲突并保留草稿，避免覆盖已经写入的设置。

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
