# Pi Studio 架构说明

## 总体拓扑

```text
  [Terminal A: piw /proj-a] ─────┐
                                 ├─▶ (/internal/* + 0600 control.token)
  [Terminal B: piw /proj-b] ─────┘              │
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
   - npm 包 `pi-web` 将 `piw` 与兼容命令 `pi-web` 指向同一个 `dist/cli.js`。两条命令共用状态目录与守护进程。
   - 使用原子 `O_EXCL` 锁文件（`daemon.lock`）防止两个终端并发启动竞态。
   - 通过携带高熵 `control.token` 的 `GET /internal/health` 校验 `instanceId` 判断守护进程真实存活；**绝不**仅凭 `daemon.json` 中的 PID 杀进程。
   - 提供TTY 自适应卡片渲染（`src/cli/format.ts`，非 TTY 下保持干净可解析输出）与 GitHub Release 检查/更新（`src/cli/update.ts`）。
   - 状态目录权限 `0700`，控制文件权限 `0600`。

2. **Pi RPC 协议适配器与认证/配置桥接（`src/pi/jsonl.ts`, `src/pi/rpc-process.ts`, `src/pi/discovery.ts`, `src/pi/session-store.ts`, `src/pi/settings-store.ts`, `src/pi/provider-auth.ts`, `src/shared/model-scope.ts`）**
   - 严格按照 Pi 1.7.0 `docs/rpc.md` 实现**纯 LF（`\n`）JSONL** 分帧（使用 `StringDecoder("utf8")` 扫描 `\n`，禁止使用会拆分 `U+2028`/`U+2029` 的 `node:readline`）。
   - 子进程以参数数组（`shell: false`）启动，持续消费 stdout 并尊重 stdin 背压，stderr 独立写入 32 KB 环形诊断缓冲。
   - 历史会话直接只读扫描 Pi 原生 JSONL 会话目录，仅在用户激活某条会话时启动对应 `pi --mode rpc --session <path>`，不为历史列表批量拉起进程。
   - `settings-store.ts` 与 `provider-auth.ts` 负责与 `~/.pi/agent/settings.json` / `models.json` 双向同步，并通过官方 `pi auth check` / `logout` 与 PTY 驱动 `pi auth login`（`cwd: agentDir`）完成无凭证透传的供应商认证管理。

3. **单写入者会话运行时、多目录项目与工作台终端（`src/server/session-runtime.ts`, `src/server/turn-aggregator.ts`, `src/server/projects-store.ts`, `src/server/fs-browse.ts`, `src/server/workspace-inspector.ts`, `src/server/terminal-manager.ts`）**
   - 每个活跃会话对应唯一的 `SessionRuntime`（single-writer），多个浏览器标签页通过 WebSocket 观察同一个 `seq` 状态流，刷新或断线通过权威 `SessionSnapshot` 恢复，不重发用户问题。
   - 认证或 `models.json` 变更后仅重载空闲会话进程，运行中或等待确认的会话延迟到 `agent_settled` 后安全热重载。
   - `projects-store.ts` 支持跨工作区多文件夹项目、默认主目录与 `sessionOwners` 会话归属持久化；`workspace-inspector.ts` 与 `fs-browse.ts` 提供严格路径越界、完整链路符号链接与固定根目录校验的文件树、脱敏预览、同目录原子源码编辑（含 `mtimeMs`/`size` 并发保护）与 Git Diff。
   - `terminal-manager.ts` 与 `/ws/terminal` 提供受同一 `Host`/`Origin`/Cookie 鉴权保护的项目目录 PTY Shell（`python3` PTY + `64 KB` 回放环），并配合 `SessionRuntime.prepareTuiTakeover` / `resumeFromTui` 实现 Web RPC 与交互式 `pi` TUI 的安全互斥交接。
   - `TurnAggregator` 将流式事件与恢复后的 `AgentMessage[]` 归组为按用户提问划分的 `Turn`，工具输出在服务端内存按 `256 KB` 封顶、首屏预览 `4 KB`，支持按偏移分段加载。
   - 空闲进程回收定时器仅在 `!isBusy && !waitingInput` 时优雅关闭闲置 Pi 子进程，下次交互自动无缝拉起并 `--session` 续接。

4. **前端 Pi Studio 工作台界面（`web/src/*`）**
   - 零外部 CDN、单服务静态托管，严格遵循 `script-src 'self'` CSP。
   - 富文本 Markdown 基于 `marked.lexer` + `lowlight` HAST 转为纯 Preact 虚拟 DOM（零 `innerHTML`），支持语法高亮代码块、Markdown 源码/预览切换、可滚动无障碍 GFM 表格与 GitHub Alert 提示框。
   - 内置轻量内联 SVG 图标集（`web/src/components/Icons.tsx`）、全套 `e.code` 全局快捷键与原生 `<dialog>` 速查弹窗（`web/src/lib/shortcuts.ts`, `ShortcutsModal.tsx`）、对话侧边刻度导航条（`ConversationRail.tsx`）、Provider 额度看板（`QuotaPopover.tsx`）、以及支持 **Pinned（工作台页签）↔ Unpinned（悬浮可拖拽缩放窗）** 切换且不断连的双模式终端面板（`TerminalPanel.tsx` + `@xterm/xterm`）。
   - `web/src/lib/appearance.ts` + `web/public/theme-init.js` + `web/src/styles/tokens.css` 实现无闪烁明暗主题（`color-scheme` + `light-dark()`）及 7 种界面字体、6 种等宽代码字体、独立字号与阅读行宽。浏览器保存外观方案，浅色与深色可以分别配置。
   - WebSocket 服务端监测 `ws.bufferedAmount > 1 MB` 时自动丢弃中间增量并标记 `needsResync`，防止慢浏览器拖停 Pi 子进程。
