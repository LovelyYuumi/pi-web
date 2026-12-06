# Pi Studio × Codex 工程体验对齐产品与架构规划

> **状态**：产品与架构实施规划（修订版 v2，已整合独立架构复审结论 · `v0.10.8` → `v0.13.0` + `v0.14.0+` 独立演进池）  
> **基准版本**：Pi Studio `v0.10.8` · Pi CLI `1.8.0`（遵循 [AGENTS.md](../AGENTS.md) §1–§4）  
> **对照参考**：本机实测 `codex-cli 0.174.0` 与 Codex Desktop App 工作流模型、Pi `1.8.0` 官方 RPC 与扩展规范  
> **核心理念**：以 **用户体验第一（好用、美观、顺手、高性能）** 为最高准则，在 **坚持 Pi CLI 为内核、Native JSONL 单一事实源** 的基础上对齐并在关键维度超越 Codex——并且绝不向用户交付“假只读 / 假撤销 / 假隔离”。

---

## 文档元信息与演进总览

截至 **`v0.10.8`**，Pi Studio 已具备三平台兼容基座（macOS / Windows / Linux）、双作用域全量配置中心、多 Agent 角色预设与并行子 Agent（上限 4 并发）、`/goal` 自主目标循环、`/grill-me` 需求访谈、`/export` 交接导出、每轮文件改前快照与回滚、行级 `DiffComments` 以及项目内外源码在线编辑与 HTML 沙箱预览。

经结合 `v0.10.8` 真实源码与 Pi `1.8.0` 运行时的深度复审，本修订版（v2）在保留工作流对齐方向的前提下，重点修正了三项可能导致“状态失真”的隐性缺陷（`/plan` 覆写角色与 ACP 旁路、非原子化联合 Checkpoint、Worktree 仅切 `cwd` 导致的重启失联与目录越权），纳入输入框 `↑` / `↓` Prompt 历史回溯等高频刚需交互，并重排为更扎实的三阶段路线图：

1. **Milestone 1（目标版本 `v0.11.0`）— 共享只读守卫、可信审阅、`/plan` 与极致输入交互**：提前抽离共享只读权限守卫核心；上线输入框 `↑/↓` Prompt 历史回溯；修复并升级分层批注 Diff 阅读器（Unified/Split + `lowlight` VDOM 着色 + 词级高亮）与一键 `/review`；上线带 `session+leafId+planRevision` 校验的 `/plan` 模式；交付侧栏置顶 / 单调游标未读、极简白名单 IDE 打开与 `piw doctor` 本地诊断。
2. **Milestone 2（目标版本 `v0.12.0`）— 原生 `/fork` 与树导航、安全文件级 Git 交付与会话权限胶囊**：按独立临时 RPC 路径安全落地 `/fork`、任意轮次编辑重发与分支树切换（去除非原子联合回滚）；上线严格限定整库授权边界的文件级 Git Stage / Unstage / Discard / 显式 Commit 与分支管理；交付带超时拒绝与精细作用域的会话级权限与危险命令确认胶囊。
3. **Milestone 3（目标版本 `v0.13.0`）— 专精打透 Git Worktree 并行隔离 + 队列编辑与安全文本附件**：将 Worktree 升级为一等运行时元数据（隔离根、重启恢复、差异对比、保守单路径回流、脚本内容哈希单独授权与防丢清理）；补齐宿主待投递队列行内编辑重排与经双重拦截脱敏预览的外部文本附件。
4. **独立后续立项池（`v0.14.0+`）**：定时 Automations（先验证手动单次巡检）、真原子化多轮联合 Checkpoint、带后台文件索引的五域 `⌘K` 面板，以及 AI Commit / Push / `gh` PR / Hunk 暂存。

---

## §1 产品哲学、用户体验红线与差异化超越矩阵

### 1.1 第一准则：用户体验四维硬指标

每一个新特性合入前，都必须在以下四项体验维度上全部过线，而非仅仅“功能能跑通”：

| 体验维度 | 硬性工程标准 | 实操验收要求 |
| --- | --- | --- |
| **满足真实需求** | 只做每日高频刚需，不堆砌高维护低收益的“对照清单功能” | 优先解决 Diff 可读性、误操作防呆、输入历史 `↑/↓`、`/plan`、分支重来与多任务隔离；移除华而不实且暗含承诺风险的设计 |
| **页面美观精致** | 延续 Pi Studio 安静克制的桌面工作台美学与高信噪比布局 | 四套配色 × 深浅双主题（Light / Dark）语义 Token 全覆盖；非模态内联停靠面板不遮挡对话上下文；宽屏（`>=1280px`）/ 平板抽屉（`768–960px`）/ 手机端零挤压、零截断、零横向溢出 |
| **交互顺手自然** | 符合开发者直觉、全键盘可达、多标签强一致、不背刺用户 | 输入框空状态/首行 `↑/↓` 秒级翻阅历史 Prompt；IME 输入法与斜杠菜单零误抢；危险操作强制绑定最新状态指纹与二次确认；绝不因另一标签页或磁盘刷新静默覆盖草稿 |
| **高性能与低延迟** | 不拖慢首屏加载、大文件与长对话保持 60fps、零无谓进程拉起 | Split Diff、分支树抽屉等重模块按需分包；Diff 超 `3,000` 行或 `256 KiB` 自动退回纯文本；状态更新采用增量 PATCH 与单调游标，避免整页重排与滚动位置跳动；本地高频交互 `<100ms` |

### 1.2 以 Pi CLI 为内核：对齐 Codex vs 超越 Codex vs 坚决不做

| 策略分类 | 能力项与架构取舍说明 |
| --- | --- |
| **对齐 Codex 补齐短板** | • 规划—审批—执行闭环（`/plan` + `PlanBanner`）<br>• Split/Unified 语法高亮 Diff + 词级差异 + 一键 `/review`<br>• 原生会话 `/fork`、任意轮次编辑重发与分支树切换<br>• 安全可控的工作台文件级 Git Stage/Commit 与分支切换<br>• 会话级权限档位与危险命令确认拦截<br>• Git Worktree 隔离并行会话<br>• 输入框 `↑/↓` 切换历史 Prompt<br>• `piw doctor` 全链路环境与配置自检 |
| **发挥 Pi 内核优势、做得比 Codex 更好** | • **多模型与多 Provider 自由切换 + 实时额度看板**：不绑定单一厂商订阅，支持 OpenAI / Anthropic / Gemini / DeepSeek / 自定义兼容端点统一调度与单轮混合切换。<br>• **四段式可控工程流水线**：`/grill-me`（需求树访谈） → `/plan`（只读设计审批） → `/goal`（自主多轮自检交付） → `/review`（结构化分级审查），全链路沉淀在原生长对话树中。<br>• **双作用域可视化控制面**：全球少有的完整 Schema 校验配置中心、`trust.json` 逐文件信任审计、6 端一键 MCP 迁移与双语内建引导。<br>• **多目录工作区 + 项目内外文件与 HTML 沙箱预览**：直接预览/在线编辑源码并实时隔离渲染 HTML 产物。<br>• **多 Agent 角色预设与 4 并发 Subagents**：基于透明 Markdown + YAML Frontmatter 定义角色与工具权限。 |
| **坚决不照搬（Non-Goals）** | • **不做 Codex Cloud 托管容器与云账户体系**：坚持 100% 本地可控、数据不离机（除非用户自选在线模型）。<br>• **不分叉 Pi 内核，不建私有会话库**：全面依托 Pi `1.8.0` RPC/扩展协议与原生 `.jsonl`。<br>• **不把应用层拦截包装成 OS 内核沙箱**：不误导用户；高安全隔离明确依赖 Worktree 或后续可选容器。<br>• **不做违背隐私预期的伪离线/伪本地承诺**：不宣传 `--offline` 保证第三方推理留本机，也不承诺浏览器 `SpeechRecognition` 音频绝对不离机。 |

### 1.3 六项强制架构与安全不变量（对齐 `AGENTS.md` §3）

1. **原生 JSONL 单一事实源**：会话记录始终保存在 `~/.pi/agent/sessions/*.jsonl`（或配置 `sessionDir`）；置顶/未读游标、Worktree 元数据等 Web 增强状态写入 `<state-dir>`（默认 `~/.pi-web`），保证 CLI `pi` TUI 与 Web 双向无损兼容。
2. **环回隔离与请求校验**：HTTP/WS 严格绑定 `127.0.0.1`，维持 `Host`/`Origin`、`HttpOnly; SameSite=Strict` Cookie、`x-pi-web-csrf` 与 60s 一次性 `#code=...` 配对机制。
3. **零凭据泄漏**：`auth.json`、`mcp-auth.json`、`.env*`、SSH/GPG/云密钥与 GitHub/Git Token 永不下发浏览器；外部文本拖放与 Diff/Git 预览全部保留脱敏与双重拦截防线。
4. **CSP 与零外部依赖**：保持 `script-src 'self'` 与零 CDN 资源；所有 Markdown 与代码 Diff 语法着色统一通过随包构建的 `marked.lexer` + `lowlight` 渲染为 Preact VDOM（[markdown.tsx](../web/src/lib/markdown.tsx)），严禁 `innerHTML` / `dangerouslySetInnerHTML`。
5. **非破坏性进程生命周期**：配置热更新、切树或预览操作绝不强杀运行中或等待交互确认的 Pi RPC 进程；高并发写操作按明确锁域串行。
6. **三平台一等公民与发包完整性**：通过 [src/platform/](../src/platform/index.ts) 兼容 macOS、Windows、Linux；所有新增随包扩展必须登记进 [package.json](../package.json#L31-L48) 的 `files` 与 [build-fingerprint.ts](../src/server/build-fingerprint.ts#L58-L63)。

---

## §2 现状基线、源码约束与模块化拆分规范

### 2.1 `v0.10.8` 能力缺口与修订后优先级矩阵

| 优先级 | 能力域 | `v0.10.8` 源码现状与关键约束 | 修订后目标方案 | 归属里程碑 |
| --- | --- | --- | --- | --- |
| **P0** | 共享只读与权限核心 | `agents-store.ts` 允许覆写内置 `researcher`；Qoder ACP 走独立审批通道；`codemode` 可绕过 `setActiveTools` | 按 Provider 能力 + 最终解析工具集判断；未知工具默认拒；共享给 `/plan`、`/review` 与权限胶囊 | **M1 (`v0.11.0`)** |
| **P0** | Diff 与 `/review` | `workspace-inspector.ts` 把 staged/unstaged 拼接输出导致批注可串行；`DiffPreview` 无语法高亮/Split | 拆分层+版本批注锚点；Unified/Split + `lowlight` VDOM + 词级差异；`/review` 传真实净差异 | **M1 (`v0.11.0`)** |
| **P0** | 规划审批流 (`/plan`) | `setStatus` 仅传字符串；缺少 `planRevision` 校验与 `/plan` 状态机 | `/plan` + `plan_ready` + `session+leafId+planRevision` 幂等审批 + `PlanBanner.tsx` | **M1 (`v0.11.0`)** |
| **P0** | 输入历史 `↑`/`↓` | `Composer.tsx` 为 `contenteditable` + `DraftPrompt`，上下键仅在斜杠菜单内有效 | 无冲突首尾行检测 + 草稿暂存恢复 + IME/补全菜单避让 + 跨会话有界历史 | **M1 (`v0.11.0`)** |
| **P0** | 原生 `/fork` 与树导航 | `fork`/`tree` 在 `TUI_ONLY_COMMANDS`；Pi `fork` 会就地替换 RPC 会话；`turn-N` 重建重编号 | 独立 RPC `fork` 防串页 + 轮次/`entryId` 映射 + 互斥 `navigateTree`（不绑非原子文件撤销） | **M2 (`v0.12.0`)** |
| **P0** | 安全文件级 Git 交付 | 子目录 `git status` 会返回整库改动，不可隐式放权整库写操作 | 校验仓库根授权；仅文件级 Stage/Unstage/Discard + 显式 Commit（绑定 `HEAD+index`）+ 分支管理 | **M2 (`v0.12.0`)** |
| **P0** | Git Worktree 并行 | `runtime-manager.ts` 重启仅扫 `project.folders`，无法发现与隔离 Worktree 会话 | 一等 `<state-dir>/worktrees.json` 元数据 + 唯一授权根 + 重启恢复 + 脚本哈希单次授权 + 保守回流 | **M3 (`v0.13.0`)** |
| **P1** | 侧栏掌控感 & IDE & 自检 | 侧栏缺置顶/未读；`fs-ui.ts` 仅文件管理器；缺 `piw doctor` | 单调游标增量未读 + 置顶筛选；服务端白名单 IDE ID 打开；纯本地优先 `piw doctor` | **M1 (`v0.11.0`)** |
| **P1** | 会话级权限确认胶囊 | 只有进程级 `--approve`（仅代表信任 `.pi/` 资源，并非权限） | 基于 M1 守卫扩展 `read-only` / `ask-risky`（带超时拒绝与精细授权域）/ `standard` | **M2 (`v0.12.0`)** |
| **P1** | 队列编辑 & 安全外部文本 | `SessionRuntime` 宿主队列仅能全撤或整条引导；`isBlockedExternalSecretFile` 未覆盖 `.env*` | 仅操作宿主未投递队列行内编辑/重排；外部文本先预览再发送 + 双重拦截 `.env*` | **M3 (`v0.13.0`)** |
| **P2** | 定时/真原子撤销/`⌘K`/PR | 需额外预算回收、全量预检补偿、文件索引与外部认证核对 | 移入 `v0.14.0+` 独立演进池逐项高标准立项，不牺牲前三个里程碑质量 | **`v0.14.0+`** |

### 2.2 代码健康度与强制 Feature-Slice 模块化规范

实测 `v0.10.8` 现有核心文件体积如下，已逼近单文件可维护上限：

- [app.css](../web/src/styles/app.css)：`9,793` 行
- [WorkbenchPane.tsx](../web/src/components/WorkbenchPane.tsx)：`3,197` 行
- [App.tsx](../web/src/App.tsx)：`2,763` 行
- [session-runtime.ts](../src/server/session-runtime.ts)：`2,398` 行
- [http-server.ts](../src/server/http-server.ts)：`2,391` 行

从 **Milestone 1** 起强制执行以下工程拆分红线（在 Code Review 阶段一票否决）：

1. **服务端按域建路由与业务引擎**（参照 [config-routes.ts](../src/server/config-routes.ts)）：[http-server.ts](../src/server/http-server.ts) 仅保留公共中间件、静态资源与顶层路由挂载；所有新能力抽入独立文件：
   - M1：`src/platform/editor-ui.ts`、`src/server/session-ui-state.ts`、`src/cli/doctor.ts`
   - M2：`src/server/git-ops.ts`、`src/server/git-routes.ts`
   - M3：`src/server/worktree-manager.ts`、`src/server/worktree-routes.ts`
2. **前端按组件目录与独立 CSS 拆分**：
   - 将 `WorkbenchPane.tsx` 中 `DiffPreview` 彻底迁出至 `web/src/components/diff/`；新能力分别归入 `web/src/components/PlanBanner.tsx`、`web/src/lib/prompt-history.ts`、`web/src/components/tree/`、`web/src/components/git/`、`web/src/components/worktree/`。
   - 新增样式写入 `web/src/styles/diff.css`、`plan.css`、`git.css`、`tree.css`，**禁止向 `app.css` 追加超过 100 行的新功能样式**。
3. **Pi 扩展与发布清单同步绑定**：新增扩展（`permission-guard.mjs`、`plan-mode.mjs`、`code-review.mjs`、`session-tree.mjs`）必须成对提供 `.d.mts`，并在创建同一提交内同步写入 [package.json](../package.json#L31-L48) 的 `files` 与 [build-fingerprint.ts](../src/server/build-fingerprint.ts#L58-L63)。

---

## §3 修订后路线图与依赖拓扑（`v0.11.0` → `v0.14.0+`）

```mermaid
flowchart LR
    subgraph M1["M1 (v0.11.0): 只读基座、审阅与输入"]
        M1_1["M1.1 共享只读与权限守卫核心"]
        M1_2["M1.2 输入框 Up/Down Prompt 历史"]
        M1_3["M1.3 强校验 /plan 规划审批"]
        M1_4["M1.4 分层可信 Diff 与 /review"]
        M1_5["M1.5 置顶未读、白名单 IDE、piw doctor"]
    end

    subgraph M2["M2 (v0.12.0): 分支、Git 提交与确认胶囊"]
        M2_1["M2.1 原生 /fork、编辑重发与树导航"]
        M2_2["M2.2 文件级安全 Git 暂存与显式 Commit"]
        M2_3["M2.3 会话权限胶囊与超时确认"]
    end

    subgraph M3["M3 (v0.13.0): Worktree 隔离与队列增强"]
        M3_1["M3.1 Worktree 一等会话隔离与保守回流"]
        M3_2["M3.2 宿主队列编辑重排与预览文本附件"]
    end

    subgraph M4["v0.14.0+ 独立后续立项池"]
        F1["定时 Automations (先手后自动)"]
        F2["真原子化联合 Checkpoint 撤销"]
        F3["带索引五域 Cmd+K 面板"]
        F4["AI Commit / Hunk / Push / gh PR"]
    end

    M1_1 --> M1_3
    M1_1 --> M1_4
    M1_1 --> M2_3
    M1_4 --> M2_1
    M1_4 --> M2_2
    M2_2 --> M3_1
    M2_3 --> M3_1
    M2_1 --> F2
    M1_5 --> F3
    M2_2 --> F4
    M3_1 --> F1
```

| 阶段 | 目标版本 | 聚焦交付边界 | 强制发布阻断门槛（Release Gate） |
| --- | --- | --- | --- |
| **M1** | `v0.11.0` | 共享只读守卫核心；输入框 `↑/↓` Prompt 历史；强绑定 `/plan`；分层锚点 Diff（Split/高亮/词级）+ `/review`；置顶与单调未读；白名单 IDE 打开；`piw doctor` | 1. 批注跨staged/unstaged不串行；<br>2. 旧标签页旧 `planRevision` 不可误批；<br>3. 覆写 `researcher` 或非法工具在只读模式必被拦截，未支持 Provider 清晰隐藏/降级；<br>4. 输入法/换行/斜杠菜单与 `↑/↓` 零冲突。 |
| **M2** | `v0.12.0` | 独立 RPC `/fork` + 编辑重发 + `navigateTree` 互斥分支树；文件级安全 Git Stage/Unstage/Discard/Commit/分支；会话权限胶囊（`read-only` / `ask-risky` / `standard`） | 1. `/fork` 不替换原标签页当前会话；<br>2. 子目录授权绝不扩大为整库切分支或提交；<br>3. 外部改动会使待 Commit/Discard 确认失效；<br>4. 危险命令超时自动拒绝，「记住」严格限定工具/目标/会话。 |
| **M3** | `v0.13.0` | 一等 Worktree 会话元数据（创建/重启恢复/差异对比/单路径保守回流/清理前检查/脚本哈希单次授权）；宿主队列编辑重排；预览式外部文本附件（双重防 `.env*`） | 1. Worktree 会话母目录零写入、无母目录提示泄露；<br>2. 守护进程重启后仍定位同一工作树与原生会话；<br>3. 清理前可靠拦截未提交/未合入改动；<br>4. 队列编辑不影响已送入 Pi 队列条目。 |

---

## §4 Milestone 1（`v0.11.0`）：共享只读守卫、可信审阅、`/plan` 与极致输入交互

### 4.1 M1.1 共享权限与只读守卫核心（`extensions/permission-guard.mjs`）

为了彻底杜绝“界面显示只读，底层却还能写盘”的状态失真，**先抽离权限守卫核心并作为 M1.3（`/plan`）、M1.4（`/review`）及 M2.3（权限胶囊）的唯一事实源**：

1. **按最终解析工具集与真实 Provider 能力门控（堵死两处实测旁路）**：
   - **子 Agent 工具集核验**：[agents-store.ts](../src/pi/agents-store.ts#L133-L164) 允许用户与信任项目覆写内置 `researcher` 角色定义。只读守卫不再判断 `role === "researcher"`，而是在派发子 Agent（[subagent-manager.ts](../src/server/subagent-manager.ts#L297) 链路）前检查**最终合并解析出的工具列表**：只读模式下，任何非只读工具清单的角色**直接禁止派发或强制裁剪为已验证只读工具集**，未知工具名默认拒绝。
   - **第三方 ACP Provider 能力位区分**：[extensions/qoder/index.js](../extensions/qoder/index.js#L112-L145) 等 ACP Provider 拥有独立工具与权限回调链路，并不走 Pi 原生 `tool_call`。能力声明矩阵显式标记 `supportsPiToolGuard`：对于**未经过工具门控验证的 ACP Provider**，前端明确隐藏或禁用伪装成“强制只读”的 `/plan` / `read-only` 开关并给出清晰原因，只向原生支持 Pi `tool_call` 守卫的会话开放。
   - **明确区分 `--approve` 语义**：`--approve` 仅控制项目 `.pi/` 配置资源信任，绝不参与或替代工具执行权限判断。
2. **双层执行拦截机制**：
   - **声明层**：进入只读态时调用 `pi.setActiveTools(...)`，仅保留已验证只读工具集合（`read`、`grep`、`find`、`ls`、`ask_question`、`plan_ready`、只读子 Agent）。
   - **运行时强阻断层**：利用 Pi `1.8.0` 会对**全部工具调用及 `codemode`/`deferred` 嵌套调用（带 `parentToolCallId`）**触发 `pi.on("tool_call")` 且出错时 fail-safe 阻断的特性，只读态下无条件拦截 `write`、`edit`、`bash`、`powershell`、`generate_image` 以及一切未在只读白名单内的工具与 MCP 写调用。

---

### 4.2 M1.2 输入框 Prompt 历史回溯（`↑` / `↓` 方向键）

为满足 Yuumi 大人对“空输入框按 `↑` 恢复上次输入、再按 `↑` 翻到倒数第二次、按 `↓` 回退”的终端级直觉要求，在 M1 新增独立纯逻辑模块 `web/src/lib/prompt-history.ts`，集成至 [Composer.tsx](../web/src/components/Composer.tsx) 与 [composer-drafts.ts](../web/src/lib/composer-drafts.ts)：

#### 交互状态机与零误触边界
1. **触发位置精确判定**：
   - 仅当没有修饰键（`!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey`）、不在输入法组合态（`!e.isComposing && !composition.current && e.keyCode !== 229`）、且斜杠命令 `/` 或 `@` 文件补全弹出框**未打开**时，才评估历史翻阅。
   - **按 `ArrowUp` 触发条件**：输入框完全为空（无文本且无命令胶囊），或者选区折叠且通过 DOM `Range.getClientRects()` 测量光标正处于**视觉第一行**。
     - 首次进入历史翻阅时，将当前尚未发送的草稿（`DraftPrompt` 完整语义，含文字与 `/skill:` 标签）存入 `stashedDraft`，游标停在最近一条历史，并将光标置于文本末尾。
     - 连续按 `ArrowUp` 依次向更早历史条目步进（最多回到历史最旧一条并静默停住，不循环跳回最新以免迷失位置）。
   - **按 `ArrowDown` 触发条件**：仅当当前处于**历史翻阅态**且光标折叠位于**视觉最后一行**时触发。
     - 依次向较新历史条目步进；当越过最新一条历史时，**无损恢复进入前的 `stashedDraft`** 并退出历史翻阅态，同时保留空输入态直觉。
2. **输入即退出游标与撤销兼容**：
   - 用户在回填的历史 Prompt 中键入字符、粘贴或删改胶囊标签时，自动清除游标锁定（保留当前内容作为正常草稿继续编辑），防止后续不小心按 `ArrowDown` 把刚修改了一半的内容覆盖掉；并与现有 `PromptEdit` 撤销栈（`⌘Z`）完整兼容。
3. **数据源合并与持久化规则**：
   - **合并源**：当前会话最近发送的用户消息 + 浏览器 `localStorage` 跨会话环形历史（键 `pi-web-prompt-history`，最多保留 `150` 条、单条上限 `16 KiB`），按时间倒序去重（连续重复的相同 Prompt 只留一条）。
   - **隐私与结构化**：记录结构化 Prompt（保留 `/skill:xxx`、`/plan` 等文本前缀与正文），**绝不写入图片 base64 二进制**，并在清缓存/隐私模式下有优雅内存降级。

---

### 4.3 M1.3 一等公民 `/plan` 规划与强校验审批执行

#### 架构与防并发误批机制 (`extensions/plan-mode.mjs` + `web/src/components/PlanBanner.tsx`)
1. **强绑定幂等审批（修复多标签与状态竞态）**：
   - 扩展在调用 `plan_ready({ title, summary, steps, files, verification, risks })` 时，自动生成单调递增的 `planRevision`（并关联当前 `sessionId` 与 `leafId`），随 `ctx.ui.setStatus("pi-studio-plan", ...)` 下发并持久化于 `pi.appendEntry("pi-studio-plan-state", ...)`。
   - 用户点击按钮审批时，前端发送结构化批准动作 `/plan approve --rev <planRevision> --leaf <leafId>`（或对应控制端点）。扩展严格校验 `sessionId + leafId + planRevision` 匹配且未重复批准，**旧标签页或过期卡片点击批准会被幂等拒绝并自动同步最新方案**，绝不会错把旧方案当成最新方案执行。
2. **明确的状态迁移与重算工具集**：
   - 明确定义 `planning` 与 `awaiting_approval` 期间收到排队追问（提示确认“退出规划执行”或转为修订要求）、用户点击 `/goal`、切分支、WS 断线重连以及 TUI 接管的确定性行为。
   - 退出规划或进入执行时，不盲目恢复进入前拍摄的旧工具快照，而是**结合当前最新会话权限重新计算有效工具集**，消除会话期间切过权限档位却被 `/plan` 结束时意外提权的漏洞。
3. **美观非模态停靠界面 (`PlanBanner.tsx` + `web/src/styles/plan.css`)**：
   - 停靠在 `Composer.tsx` 的规划横幅插槽内，采用温和克制卡片风格：顶部展示状态胶囊与标题，中部可折叠展示步骤清单、修改涉及文件（点击文件名直接在右侧工作台打开文件定位预览）与验证标准，底部提供 4 个清晰操作：
     - **批准并执行**（主按钮，解锁工具集并自动下发执行指令）
     - **转入 `/goal` 自主执行**（解锁工具集并转为多轮自检闭环）
     - **提出修改意见**（保持只读规划态，将修订模版聚焦回输入框）
     - **退出规划**（按当前权限重算工具集后回到正常对话）

```mermaid
sequenceDiagram
    participant U as "用户 (Browser)"
    participant P as "PlanBanner (Composer 停靠)"
    participant G as "permission-guard 共享只读核心"
    participant E as "plan-mode.mjs (Pi 1.8.0)"

    U->>P: "发送 /plan 重构鉴权模块"
    P->>E: "prompt: /plan 重构鉴权模块"
    E->>G: "验证 Provider 能力并开启只读守卫"
    G-->>E: "收窄 setActiveTools + 挂接 tool_call 阻断"
    E-->>P: "setStatus(planRevision=1, leafId=L1)"
    E->>E: "模型调研代码并调用 plan_ready(...)"
    E-->>P: "推送结构化方案卡 (rev=1)"
    U->>P: "点击「批准并执行」"
    P->>E: "发送 /plan approve (session+L1+rev=1)"
    E->>E: "核验 revision 与 leafId 一致且未重复"
    E->>G: "按当前会话权限重算并解锁工具"
    E-->>P: "开始按已批准方案执行与验证"
```

---

### 4.4 M1.4 可信 Diff 阅读器升级与一键 `/review`

#### 第一步：修复分层 Diff 坐标，消除批注串行
- 核实 [workspace-inspector.ts](../src/server/workspace-inspector.ts#L934-L936) 目前把 `git diff --cached`（staged）与 `git diff`（unstaged）直接拼接成单一文本返回，而 [DiffComments.tsx](../web/src/components/DiffComments.tsx) 仅核对 `path / side / line / code`——若同一文件同一行同时处于 staged 与 unstaged 改动中，现有批注就会串行错配。
- **M1 改造**：
  - Git 差异接口将 `stagedDiff` 与 `unstagedDiff` 拆分为**独立带层标识与版本指纹（`git-staged` / `git-unstaged` / `session` / `turn`）的结构化块**返回（前端仍可并排或分段渲染，但数据层完全隔离）。
  - 升级 `DiffComments` 批注数据结构与 `verifyComments()` 核验逻辑：锚点增加 `layer` 与 `diffFingerprint`，彻底消除跨层误匹配。

#### 第二步：升级 `web/src/components/diff/` 与 `web/src/styles/diff.css`
从 [WorkbenchPane.tsx](../web/src/components/WorkbenchPane.tsx#L566-L625) 彻底拆出：
- **`DiffViewer.tsx`**：支持 **Unified（单栏）** 与 **Split（并排双栏）** 切换（偏好存于 `localStorage`，宽度 `< 768px` 自动回退 Unified 保证移动/平板美观不挤压）；超长上下文折叠默认只折叠 `> 8` 行的连续相同段，点击「展开 20 行」时**从对应 Git Blob / 快照或工作区文件真实切片拉取**（而非假设现有 3 行裁剪缓存里有全部上下文）。
- **`diff-syntax.ts`**：零新增第三方体积依赖，直接复用 [markdown.tsx](../web/src/lib/markdown.tsx) 内已打包的 `lowlight` 进行纯 Preact VDOM 语法着色（零 `innerHTML`）；设置 60fps 性能保护阈值（单 Diff `> 3,000` 行、超 `256 KiB` 或截断文件自动降级为只读纯文本行背景高亮）。
- **`diff-intraline.ts`**：对同一修改 hunk 内配对的 `-`/`+` 行（控制在单 hunk 配对行数阈值内以保障性能）做词级/Token 级高亮，直观突出精细改动。

#### 第三步：一键只读 `/review`（`extensions/code-review.mjs`）
- 复用 M1.1 共享只读守卫核心（禁止审查期间顺手改文件，未支持工具守卫的第三方 ACP Provider 清楚提示）。
- 支持预设参数：
  - `/review` 或 `/review --uncommitted`：工作区未提交变动。
  - `/review --base <branch>`：服务端/扩展先执行 `git merge-base HEAD <branch>` **解析固定提交 SHA**，再比较 `<baseSha>...HEAD`（确保基准分支推进后评审基线不漂移）。
  - `/review --commit <sha>`：指定单提交评审。
  - `/review --session`（工作台「本会话」模式一键触发）：传入本会话的**真实净 Diff 文本与不可追踪说明**（如二进制/超限部分），而非仅仅传递文件路径列表，确保评审依据准确无误。
- 输出格式：按 `P0`（阻断缺陷）/ `P1`（高危隐患）/ `P2`（建议优化）分级呈现在对话流中，每条发现附带可点击跳转至工作台对应源码行或 Diff 层的链接。

---

### 4.5 M1.5 侧栏置顶 / 单调未读、极简白名单 IDE 打开与 `piw doctor`

1. **侧栏置顶与单调游标未读（`src/server/session-ui-state.ts` + [Sidebar.tsx](../web/src/components/Sidebar.tsx)）**：
   - 状态持久化至 `<state-dir>/session-ui-state.json`（不改原生 `.jsonl`）。
   - **防竞态设计**：复用 [session-runtime.ts](../src/server/session-runtime.ts#L1251) 的 `task_finished` 与等待输入事件，采用稳定会话身份标识 + **单调递增已读游标（`readSeq` / `readAt`）**，接口采用**按字段增量 PATCH** 替代整份覆盖 PUT；前端结合 `document.visibilityState === "visible"` + 当前活跃焦点才触发已读确认，解决多浏览器标签页同时开着时互相覆盖未读态的问题。
   - 侧栏增加紧凑状态过滤胶囊：`全部` / `运行与待办` / `未读` / `已置顶`，会话行菜单支持置顶/取消置顶。
2. **极简白名单外部编辑器打开（`src/platform/editor-ui.ts`）**：
   - **安全收敛**：服务端仅枚举**硬编码白名单编辑器 ID**（`vscode` / `cursor` / `zed` / `antigravity`）及探测到的真实可执行文件，**绝不读取或提权执行项目配置中的任意绝对路径**；仅允许打开经路径边界与 `isBlockedExternalSecretFile(p) || isRedactedConfigFile(p)` 校验通过的**普通文件**，`execFile`/`spawn(..., { shell: false })` 传参，Windows `.cmd` 走 `pi-spawn` 同等安全直启并在测试中单独验收。
3. **纯本地优先的 `piw doctor` 诊断命令（`src/cli/doctor.ts`）**：
   - 挂入 [src/cli.ts](../src/cli.ts) 子命令 `piw doctor [--json] [--network]`：
     - **默认零网络探测（秒级返回）**：检查 Node `>=20.11`、Pi 二进制解析与 `1.8.0` 基线对齐、PTY 后端（`node-pty` / `python3` / 降级原因）、守护进程及实际监听端口、`buildId` 一致性、`settings.json`/`mcp.json`/`models.json`/`trust.json` 可读与 Schema 状态、本机 `git` 与白名单 IDE 可用性、已登记项目路径有效性（所有凭据/密钥字段严格脱敏）。
     - 仅当用户显式传入 `--network` 时，才探测代理与各配置 Provider 连通性并给出可复制修复指令。

---

## §5 Milestone 2（`v0.12.0`）：原生 `/fork` 与树导航、安全文件级 Git 交付与权限胶囊

### 5.1 M2.1 原生 `/fork`、任意轮次编辑重发与分支树切换

基于对 Pi `1.8.0` 上游 `agent-session-runtime.js` 与 `agent-session.js` 的源码验证，M2.1 采取以下严谨架构：

1. **独立 RPC 路径执行原生 `/fork`（防多标签串页）**：
   - Pi `1.8.0` 的 `fork` RPC 会**就地替换当前 RPC 进程所承载的会话**；若直接在当前多标签正在观看的 `SessionRuntime` 上调用，会导致其他标签页与文件快照索引静默指向新会话。
   - **正确做法**：参照 [runtime-manager.ts](../src/server/runtime-manager.ts#L770) 中 `cloneSession` 的隔离设计，启动独立临时 `--offline` RPC 进程执行 `fork` 后通过 `get_state` 读回新建的 `sessionFile` 与 `sessionId`，再让触发标签页切换打开新会话（原标签页与原会话保持原封不动）；同时显式维护 Pi 原生消息 `entryId` 与 Web `turn-N` 的映射（解决 [turn-aggregator.ts](../src/server/turn-aggregator.ts#L769) 重建重编号问题），完整覆盖「首条消息分叉尚无 `.jsonl` 文件」「含图片消息编辑重发」及「用户取消分叉」边界。
2. **分支树导航（`extensions/session-tree.mjs` + `web/src/components/tree/SessionTreeDrawer.tsx`）**：
   - 在 [commands.ts](../web/src/lib/commands.ts) 将 `fork` 与 `tree` 移出 `TUI_ONLY_COMMANDS`。
   - 服务端在切树端点增加**全量会话互斥检查**（拒绝在流式 prompt、排队消息、压缩、子 Agent 运行或 TUI 接管期间执行），调用扩展桥接的 `ctx.navigateTree()` 并等待扩展完成回执后再重建快照。
   - **冷会话与内存叶节点对齐**：由于 Pi 仅在内存移动叶节点而尚未追加新条目时，磁盘重新打开会落回最后追加的节点，Web 层需显式区分并提示“磁盘末条记录”与“当前活跃叶节点”，防止重建后分支位置意外漂移。
3. **明确的回滚边界（移出非原子联合 Checkpoint）**：
   - 核实 [turn-file-store.ts](../src/server/turn-file-store.ts#L1715-L1775) 与 [http-server.ts](../src/server/http-server.ts#L1740-L1753) 后，现有单轮文件撤销允许部分成功（部分成功即可返回 HTTP `200`），并不具备跨文件+切树的真事务原子性。
   - 因此 M2 **只独立交付「仅回退对话分支（`navigateTree`）」与既有逐文件/单轮回滚**，并将可能造成“界面声称已全部回退、实际却部分残留”的联合 Checkpoint 移入 `v0.14.0+` 单独立项。

---

### 5.2 M2.2 文件级安全 Git 暂存、显式提交与分支管理

新增 `src/server/git-ops.ts`、`src/server/git-routes.ts`、`web/src/components/git/` 与 `web/src/styles/git.css`：

1. **严苛仓库授权边界（防子目录越权写整库）**：
   - `git status` 在仓库子目录下也会输出整个仓库根目录的改动。服务端每次写操作前必须解析 `git rev-parse --show-toplevel` 与项目登记 `project.folders` 比对：**若当前只登记了仓库子目录而未包含仓库根目录，拒绝切分支、整库暂存与提交**，并在工作台明确引导用户「将仓库根目录加入项目」或保持只读审查。
2. **首版收敛范围与状态指纹锁定**：
   - **分支操作**：查看本地/追踪分支及 `ahead`/`behind`，安全切换与创建新分支（遇冲突返回结构化错误提示，绝不强切或丢弃改动）。
   - **文件级暂存与放弃（Stage / Unstage / Discard）**：
     - 取消自动 `stageAllIfEmpty`，**禁止接收浏览器传来的任意原始 `patch`**。
     - `Discard` 强制前端勾选具体文件并二次确认，服务端核验目标文件最新 `mtimeMs`/`size` 与 `HEAD`/工作区状态一致才执行 `git checkout -- <path>`（或经校验的未跟踪文件删除），若外部刚改过文件立即返回 `409` 要求重审。
   - **显式 Commit**：UI 在提交面板顶部清楚列出当前所有已暂存（staged）文件，绑定最新 `HEAD + index` 树状态指纹；Commit Message 通过 `git commit -F -` 经 stdin 安全传入，清楚呈现 Git Hooks 失败日志或签名/凭据报错。
3. **锁粒度与安全基线**：
   - 同一仓库所有关联 Worktree **共享 `refs` 写锁**，各自持有独立的 **`index` 写锁**，避免切分支与暂存相互踩踏；全量命令使用 `execFile("git", ..., { shell: false })` + `--` 参数隔离。

---

### 5.3 M2.3 会话级权限与高危命令确认胶囊

在 M1.1 共享守卫核心基础上，于 [Composer.tsx](../web/src/components/Composer.tsx) 模型栏旁提供三档切换，并完善 [extensions/permission-guard.mjs]：

| 档位名称 | 目标受众与核心语义 | 安全防线与边界说明 |
| --- | --- | --- |
| **只读审阅 (`read-only`)** | 源码阅读、代码审查、架构排查 | 仅限已验证 Pi 工具守卫的 Provider；禁用一切写工具与修改性命令 |
| **高危确认 (`ask-risky`)** | 常规开发但需防误删/强推/越界写 | 命中 `rm -rf`、`git reset --hard`、`git push --force`、`sudo`、`curl\|sh` 或项目授权根外路径写入（含符号链接目标）时，经 [ExtensionDialogBanner.tsx](../web/src/components/ExtensionDialogBanner.tsx) 弹窗确认：<br>• **默认超时（60s）或关闭弹窗自动拒绝**<br>• 「记住允许」严格绑定「工具 + 目标路径/命令模版 + 当前会话」三维作用域，不扩散为永久全开 |
| **标准模式 (`standard`，默认)** | 沿用现有 Pi 默认工具行为与 `trust.json` | 命名如实反映事实（不使用误导性的 `workspace-write`），UI 明确告知此处为 Pi 工具调用审计守卫而非 OS 内核沙箱 |

---

## §6 Milestone 3（`v0.13.0`）：专精打透 Git Worktree 并行隔离 + 队列增强

### 6.1 M3.1 Git Worktree 隔离并行会话（一等运行时元数据架构）

彻底修正原先“只靠换 `cwd`”会引发的三大硬伤（重启丢失归属、母项目提示/授权根污染隔离区、未信任脚本随母项目放行），将 Worktree 提升为 Pi Studio 一等实体：

```mermaid
flowchart TD
    New["在完整 Git 仓库项目点「新建隔离会话」"] --> Lock["WorktreeManager 加 refs 锁并校验源仓库与基线"]
    Lock --> AddWt["执行 git worktree add -b pi/任务-id worktrees/projectId/wtId"]
    AddWt --> Persist["写入 worktrees.json 一等元数据 (唯一授权根 = worktreePath)"]
    Persist --> SetupCheck{"检查 .pi/worktree-setup.sh"}
    SetupCheck -->|"存在脚本"| HashGate["展示脚本内容与 SHA-256 哈希，仅允许用户对当前 worktree 单次显式授权执行"]
    SetupCheck -->|"无脚本"| StartPi["以 worktreePath 为 cwd 和唯一授权根启动 Pi RPC"]
    HashGate --> StartPi
    StartPi --> Runtime["文件树 / Git / 快照 / 终端 / 子 Agent / 重启恢复全部绑定此 Worktree"]
    Runtime --> BringBack["工作台对比 Worktree 与母工作区 Diff，单路径保守回流 (先检母工作区干净)"]
    Runtime --> Cleanup["清理前检查：活跃 Pi 进程、未提交改动、保留忽略文件、未合入提交"]
```

- **一等持久化元数据 (`<state-dir>/worktrees.json`)**：
  - 记录 `{ worktreeId, projectId, sourceFolderId, sourceRepoRoot, worktreePath, branchName, baseBranch, baseCommit, authorizedRoot, nativeSessionFile, status, createdAt }`。
  - **严格隔离承诺**：[runtime-manager.ts](../src/server/runtime-manager.ts) 恢复该会话时不再读取母项目的其他文件夹，不向系统提示注入母项目目录，[turn-file-store.ts](../src/server/turn-file-store.ts) 仅写入并锁定 `authorizedRoot = worktreePath`；文件树、Git 状态、终端与子 Agent 全部一致绑定 `worktreePath`。
  - **保守回流与安全清理**：对比 Worktree 与源仓库主分支差异，提供**一条清晰、安全的单一回流路径**（先核验母工作区干净，再触发安全合入或提示手动处理冲突）；启动守护进程时仅**扫描并提示**孤儿 Worktree，所有清理动作均由用户确认并在核对活跃进程、未跟踪/忽略文件及未合入提交后执行。

---

### 6.2 M3.2 宿主队列行内编辑/重排与安全外部文本附件

1. **宿主待投递队列管理（[session-runtime.ts](../src/server/session-runtime.ts#L1041)）**：
   - 在 UI 上清晰标明：**仅管理尚未发送给 Pi 进程的宿主暂存排队条目**（因 Pi 原生内部队列不对外暴露稳定逐项 ID，避免状态错觉）。
   - 支持单条追问行内编辑文字、上下调整顺序、单独删除或点击一键转为即时 `steer`。
2. **安全文本预览附件（[Composer.tsx](../web/src/components/Composer.tsx#L773)）**：
   - **项目内文件引用**：统一通过工作台选择器或工作台内部组件拖入引用标签（`@relative/path`），**绝不对普通浏览器拖放 `File.name` 猜路径**。
   - **外部文本附件**：用户选取文本文件后，**必须先显示脱敏后文本预览与总字符/体积配额**再确认随 Prompt 发送；服务端与前端双重复用 `isBlockedExternalSecretFile(path) || isRedactedConfigFile(path)`（补全原黑名单对 `.env` / `.env.*` 的遗漏），彻底杜绝无意把密钥或环境文件贴给外部模型。

---

## §7 单独立项演进池（`v0.14.0+`，按需独立排期）

以下能力均具有独立复杂度与跨领域风险，不塞入 M1–M3 凑版本，而在前置条件成熟后逐项单独立项：

| 演进项 | 前置验证门槛 | 必须补齐的硬性工程条件 |
| --- | --- | --- |
| **1. 定时 Automations 自治调度** | M1/M2 先上线并验证「手动单次只读巡检 → 关页面 → 回来查看报告」闭环 | 持久化执行身份、进程崩溃后去重、系统休眠与跨时区补偿规则、无人审批请求自动拒绝终态、子 Agent 数量与费用硬上限、POSIX 强制 `killPidTree(..., { killGroup: true })`（[process.ts](../src/platform/process.ts#L8)）与接入 `piw status` 停机检查；**永久禁止**无人值守主目录写盘与自动执行 setup |
| **2. 真原子化联合 Checkpoint 撤销** | M2 分支树切换与单轮回滚稳定运行 | 仅允许从当前活跃叶节点连续倒序回退；全文件两阶段预检必须 100% 通过才写盘（取消部分成功 HTTP `200` 行为）；冻结目标文件与预期叶节点，并实现失败补偿与断点恢复日志 |
| **3. 全局五域 `⌘K` 命令面板** | 补齐项目级轻量增量文件索引（替代按请求遍历搜索） | 同时注册独立的 `⇧⌘F` 聚焦侧栏快捷键（目前 [shortcuts.ts](../web/src/lib/shortcuts.ts#L148) 尚未绑定），避免与 `⌘K` 抢占冲突 |
| **4. Git 高级交付扩展** | M2 文件级 Git 闭环稳定运行 | 服务端签发 `diffVersion + hunkId` 的 Hunk 暂存；AI Commit 仅总结用户已确认 staged 内容并显式标注推理 Provider（不用 `--offline` 误导为本地推理）；Push 与 `gh pr create` 重复校验 |

---

## §8 HTTP REST、WebSocket、Pi RPC 与状态存储总契约

### 8.1 HTTP REST 新增与升级契约

所有接口遵循既有 `requireAuth` + `Host`/`Origin` +（写接口）`x-pi-web-csrf` 与规范路径校验：

| 里程碑 | 方法与路由 | 职责与核心约束 |
| --- | --- | --- |
| M1 | `GET /api/platform/capabilities` | 扩展返回：`availableEditors`（白名单硬编码探测结果）与 Provider `supportsPiToolGuard` 能力位 |
| M1 | `POST /api/open-in-editor` | 按白名单 `editorId` 以 `shell: false` 打开经路径边界及双重敏感黑名单校验的普通文件 |
| M1 | `GET/PATCH /api/sessions/ui-state` | 读取/增量更新置顶集合与单调已读游标（禁止整份覆盖写，避免多标签竞态） |
| M1 | `GET /api/projects/:id/git/diff` | 升级返回拆分的 `stagedDiff` 与 `unstagedDiff` 分层标识与指纹，支持上下文按需行切片读取 |
| M2 | `POST /api/sessions/:key/fork` | 走独立临时 RPC 路径调用原生 `fork`，读回 `get_state` 并建立轮次/`entryId` 映射返回新会话 |
| M2 | `GET /api/sessions/:key/tree` & `POST .../tree/navigate` | 读树与空闲互斥 `navigateTree`（含活跃叶节点对齐，不与文件回滚耦合） |
| M2 | `GET/POST /api/projects/:id/git/{branches,branch,stage,unstage,discard,commit}` | 校验整仓库根授权；仅文件级 Stage/Unstage/Discard；显式 Commit 绑定 `HEAD+index` 指纹；仓库 `refs` 锁与 Worktree `index` 锁分离 |
| M3 | `GET/POST/DELETE /api/projects/:id/worktrees*` | 管理一等 Worktree 会话、差异对比、单路径保守回流、脚本哈希授权执行与清理前保护 |
| M3 | `PUT/POST/DELETE /api/sessions/:key/queue*` | 仅对宿主未投递队列执行单条编辑、重排、移除与即时 `steer` |

### 8.2 WebSocket 广播、Pi RPC 与状态分层

- **WS 事件**：`session_ui_state_updated`（置顶与未读游标同步）、`git_status_updated`、`worktree_updated`；扩展状态键 `pi-studio-plan`（携带 `{ active, status, planRevision, leafId, plan }`）与 `pi-studio-permission`（携带 `{ mode, sessionRules }`）。
- **Pi `1.8.0` RPC 扩展对接**：`get_fork_messages`、`fork`（隔离进程调用）、`get_tree`、`get_entries`。
- **持久化文件清单（全部留在 `<state-dir>`，零污染 `.jsonl`）**：
  - `<state-dir>/session-ui-state.json`
  - `<state-dir>/worktrees.json` + `<state-dir>/worktrees/<projectId>/<worktreeId>/`

---

## §9 质量门禁、打包发布与测试验证矩阵

### 9.1 打包清单与真实 RPC 发版防漏补强

1. **防遗漏双白名单检查**：每次新建扩展（如 `permission-guard.mjs`、`plan-mode.mjs`、`code-review.mjs`、`session-tree.mjs`），必须在同一提交同步加入：
   - [package.json](../package.json#L31-L48) 的 `files` 数组（确保 `npm pack` 与 Release 包带出）
   - [src/server/build-fingerprint.ts](../src/server/build-fingerprint.ts#L58-L63) 的指纹清单（确保 CLI 精准识别运行中的旧版守护进程）
2. **补齐 CI / Release 真实集成冒烟**：目前 [ci.yml](../.github/workflows/ci.yml#L39) 与 [release.yml](../.github/workflows/release.yml#L37) 均跳过 `real-pi-e2e.test.ts`。规划从 M1 起新增固定 Pi 版本 + 本地 Mock Provider 的真实 RPC 冒烟用例，并增加从 `npm pack` 产出包解包验证内置扩展实际加载的检查步骤。

### 9.2 强制验证场景与门禁命令

- **必测高危边界**：旧版 Pi `1.x` 能力降级；WS 断线与多标签并发重试；外部 CLI/IDE 与 Web 并发改同一文件；守护进程重启后 Worktree 与未读状态恢复；`60fps` 大 Diff 降级阈值；Light/Dark 双主题 + 桌面（`1280×800`）/ 平板（`768×900`）/ 手机三视口布局；中英双语 i18n 0 缺失 0 重复。
- **每次提交与发版前必跑命令（遵循 [AGENTS.md](../AGENTS.md) §4）**：

```sh
npm run typecheck
npm run build
npm test
npx vitest run --exclude test/integration/real-pi-e2e.test.ts
bash -n install.sh   # 若修改了 install.sh
```

- **同步文档清单**：每个里程碑发布前必须同步更新 [PI-INTEGRATION.md](../PI-INTEGRATION.md)、双语 [使用指南](../web/src/guide/content.ts)、[CHANGELOG.md](../CHANGELOG.md) 与中英文 README。

---

## §10 关键工程风险与缓解矩阵

| # | 风险点与真实源码依据 | 严重程度 | 工程缓解与硬性防线 |
| --- | --- | --- | --- |
| 1 | **自定义/覆写 `researcher` 与 Qoder ACP 旁路破坏只读**（[agents-store.ts](../src/pi/agents-store.ts#L133)、[qoder/index.js](../extensions/qoder/index.js#L112)） | 极高 | 不凭角色名授权，按最终解析工具集与 Provider 能力位拦截；未知工具一律拒；未支持守卫的 Provider 隐藏/禁用只读开关 |
| 2 | **多标签过期 `/plan approve` 误批准**（`setStatus` 为纯字符串同步） | 高 | 方案自带递增 `planRevision` + `sessionId + leafId` 三重核对与幂等拒绝；退出规划重算当前会话权限而非还原旧快照 |
| 3 | **Git staged/unstaged 拼接导致 Diff 批注串行**（[workspace-inspector.ts](../src/server/workspace-inspector.ts#L934)） | 高 | 服务端拆分 `stagedDiff`/`unstagedDiff` 并下发层标识与版本指纹，批注锚点强绑定比较层 |
| 4 | **`fork` 就地换会话导致多标签页错乱 & 冷叶节点错位**（`TurnAggregator` 重编号） | 高 | 参照 `cloneSession` 走隔离临时 RPC 执行 `fork` 后读 `get_state`；冷加载显式区分子树活跃叶节点与磁盘末条目 |
| 5 | **部分成功文件回滚 + `navigateTree` 造成半撤销假象**（[turn-file-store.ts](../src/server/turn-file-store.ts#L1715)） | 极高 | 移出 M2 联合回滚；各自独立交付直至实现全量事务预检与补偿机制 |
| 6 | **子目录授权隐式扩大为整库 Git 写入**（子目录 `git status` 扫全库） | 高 | 未登记仓库根时禁止整库切分支/提交；`HEAD + index` 指纹绑定防并发篡改；删掉隐式 `stageAllIfEmpty` |
| 7 | **Worktree 恢复失联、母目录漏进提示词、未审执行 setup**（[runtime-manager.ts](../src/server/runtime-manager.ts#L940)） | 高 | 建立 `<state-dir>/worktrees.json` 一等元数据；唯一授权根隔离；`.pi/worktree-setup.sh` 按脚本哈希单次授权 |
| 8 | **外部文本附件漏拦 `.env*` 或拖放猜错目录**（[workspace-inspector.ts](../src/server/workspace-inspector.ts#L312)） | 中高 | 双重校验 `isBlockedExternalSecretFile || isRedactedConfigFile`；先预览再发送；普通文件拖放不猜绝对路径 |
| 9 | **`Composer` `contenteditable` `↑/↓` 抢占输入法或斜杠补全** | 中 | 严格拦截 `isComposing`/`keyCode===229`/修饰键/补全弹窗态，精确 DOM 行测判定首尾行并在编辑后解除游标 |
| 10 | **新扩展漏入发版白名单或指纹校验**（[package.json](../package.json#L31)、[build-fingerprint.ts](../src/server/build-fingerprint.ts#L58)） | 中 | 作为 M1–M3 所有 PR 必审项，并以 `npm pack` 产包验证覆盖 |
