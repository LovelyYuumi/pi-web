# pi-web 架构说明

## 总体拓扑

```text
  [Terminal A: pi-web /proj-a] ──┐
                                 ├─▶ (/internal/* + 0600 control.token)
  [Terminal B: pi-web /proj-b] ──┘              │
                                                ▼
                                  [Single Per-User Daemon]
                                  (127.0.0.1:4721 + dist/web)
                                    ├── AuthManager (60s handoff -> HttpOnly Cookie + CSRF)
                                    ├── RuntimeManager (Project Registry + Idle Sweeper)
                                    │     ├── SessionRuntime (proj-a, active) ──▶ [pi --mode rpc]
                                    │     └── SessionRuntime (proj-b, active) ──▶ [pi --mode rpc]
                                    └── PiWebHttpServer + PiWebWsServer
                                          ▲
                                          │ (HttpOnly Cookie + Origin + Host + CSRF)
                                  [Desktop Browser Tabs]
```

## 核心模块与职责边界

1. **CLI 与单用户守护进程管理（`src/cli.ts`, `src/cli/format.ts`, `src/cli/update.ts`, `src/daemon.ts`, `src/server/state-files.ts`）**
   - 使用原子 `O_EXCL` 锁文件（`daemon.lock`）防止两个终端并发启动竞态。
   - 通过携带高熵 `control.token` 的 `GET /internal/health` 校验 `instanceId` 判断守护进程真实存活；**绝不**仅凭 `daemon.json` 中的 PID 杀进程。
   - 提供TTY 自适应卡片渲染（`src/cli/format.ts`，非 TTY 下保持干净可解析输出）与 GitHub Release 检查/更新（`src/cli/update.ts`）。
   - 状态目录权限 `0700`，控制文件权限 `0600`。

2. **Pi RPC 协议适配器与认证/配置桥接（`src/pi/jsonl.ts`, `src/pi/rpc-process.ts`, `src/pi/discovery.ts`, `src/pi/session-store.ts`, `src/pi/settings-store.ts`, `src/pi/provider-auth.ts`, `src/shared/model-scope.ts`）**
   - 严格按照 Pi 1.7.0 `docs/rpc.md` 实现**纯 LF（`\n`）JSONL** 分帧（使用 `StringDecoder("utf8")` 扫描 `\n`，禁止使用会拆分 `U+2028`/`U+2029` 的 `node:readline`）。
   - 子进程以参数数组（`shell: false`）启动，持续消费 stdout 并尊重 stdin 背压，stderr 独立写入 32 KB 环形诊断缓冲。
   - 历史会话直接只读扫描 Pi 原生 JSONL 会话目录，仅在用户激活某条会话时启动对应 `pi --mode rpc --session <path>`，不为历史列表批量拉起进程。
   - `settings-store.ts` 与 `provider-auth.ts` 负责与 `~/.pi/agent/settings.json` / `models.json` 双向同步，并通过官方 `pi auth check` / `logout` 与 PTY 驱动 `pi auth login`（`cwd: agentDir`）完成无凭证透传的供应商认证管理。

3. **单写入者会话运行时、多目录项目与工作台（`src/server/session-runtime.ts`, `src/server/turn-aggregator.ts`, `src/server/projects-store.ts`, `src/server/fs-browse.ts`, `src/server/workspace-inspector.ts`）**
   - 每个活跃会话对应唯一的 `SessionRuntime`（single-writer），多个浏览器标签页通过 WebSocket 观察同一个 `seq` 状态流，刷新或断线通过权威 `SessionSnapshot` 恢复，不重发用户问题。
   - 认证或 `models.json` 变更后仅重载空闲会话进程，运行中或等待确认的会话延迟到 `agent_settled` 后安全热重载。
   - `projects-store.ts` 支持跨工作区多文件夹项目与默认主目录；`workspace-inspector.ts` 与 `fs-browse.ts` 提供严格路径越界与符号链接逃逸校验的只读文件树、代码/图片预览与 Git Diff。
   - `TurnAggregator` 将流式事件与恢复后的 `AgentMessage[]` 归组为按用户提问划分的 `Turn`，工具输出在服务端内存按 `256 KB` 封顶、首屏预览 `4 KB`，支持按偏移分段加载。
   - 空闲进程回收定时器仅在 `!isBusy && !waitingInput` 时优雅关闭闲置 Pi 子进程，下次交互自动无缝拉起并 `--session` 续接。

4. **前端静谧编辑室界面（`web/src/*`）**
   - 零外部 CDN、单服务静态托管，严格遵循 `script-src 'self'` CSP。
   - 内置轻量内联 SVG 图标集（`web/src/components/Icons.tsx`）与自定义键盘可达弹出选择器（`web/src/components/Dropdown.tsx`：`ModelPicker` / `ThinkingPicker` / `FolderPicker`），结合统一 `SettingsModal` 覆盖外观排版、模型管理、Provider 认证、自定义端点与本地服务管理。
   - `web/src/lib/appearance.ts` + `web/public/theme-init.js` + `web/src/styles/tokens.css` 实现无闪烁明暗主题（`color-scheme` + `light-dark()` + `:has(> head > meta[name="color-scheme"])` + 两态快捷反转与三态设置）及 6 类界面字体、6 类等宽代码字体与 `rem` 阅读字号密度。
   - 通过 `marked.lexer` 将不可信 Markdown 解析为纯 Preact 虚拟 DOM，彻底避免 `innerHTML`。
   - 利用原生 `<details>` 承担每轮独立可展开“过程”面板，原生 `<dialog>` 承担项目/设置弹窗；右侧 `WorkbenchPane` 提供只读代码语法高亮与 Diff 审阅。
   - WebSocket 服务端监测 `ws.bufferedAmount > 1 MB` 时自动丢弃中间增量并标记 `needsResync`，防止慢浏览器拖停 Pi 子进程。
