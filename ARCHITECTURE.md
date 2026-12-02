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

2. **Pi RPC 协议适配器（`src/pi/jsonl.ts`, `src/pi/rpc-process.ts`, `src/pi/discovery.ts`, `src/pi/session-store.ts`）**
   - 严格按照 Pi 1.7.0 `docs/rpc.md` 实现**纯 LF（`\n`）JSONL** 分帧（使用 `StringDecoder("utf8")` 扫描 `\n`，禁止使用会拆分 `U+2028`/`U+2029` 的 `node:readline`）。
   - 子进程以参数数组（`shell: false`）启动，持续消费 stdout 并尊重 stdin 背压，stderr 独立写入 32 KB 环形诊断缓冲。
   - 历史会话直接只读扫描 Pi 原生 JSONL 会话目录，仅在用户激活某条会话时启动对应 `pi --mode rpc --session <path>`，不为历史列表批量拉起进程。

3. **单写入者会话运行时与轮次聚合（`src/server/session-runtime.ts`, `src/server/turn-aggregator.ts`）**
   - 每个活跃会话对应唯一的 `SessionRuntime`（single-writer），多个浏览器标签页通过 WebSocket 观察同一个 `seq` 状态流，刷新或断线通过权威 `SessionSnapshot` 恢复，不重发用户问题。
   - 支持 `clientRequestId` 并发去重（含 `inFlightRequests` 队列），防止网络重试或双击导致重复模型调用。
   - `TurnAggregator` 将流式事件与恢复后的 `AgentMessage[]` 归组为按用户提问划分的 `Turn`，工具输出在服务端内存按 `256 KB` 封顶、首屏预览 `4 KB`，支持按偏移分段加载。
   - 空闲进程回收定时器仅在 `!isBusy && !waitingInput` 时优雅关闭闲置 Pi 子进程，下次交互自动无缝拉起并 `--session` 续接。

4. **前端静谧编辑室界面（`web/src/*`）**
   - 零外部 CDN、单服务静态托管。
   - 内置轻量内联 SVG 图标集（`web/src/components/Icons.tsx`）与自定义键盘可达弹出选择器（`web/src/components/Dropdown.tsx`：`ModelPicker` / `ThinkingPicker` / `ProjectPicker`），替代原生 `<select>`。
   - 通过 `marked.lexer` 将不可信 Markdown 解析为纯 Preact 虚拟 DOM，彻底避免 `innerHTML`。
   - 利用原生 `<details>` 承担每轮独立可展开“过程”面板，原生 `<dialog>` 承担服务状态与停止确认弹窗，`<meta name="color-scheme">` + `light-dark()` + `theme-init.js` 实现无闪烁跟随系统明暗主题与手动覆盖。
   - WebSocket 服务端监测 `ws.bufferedAmount > 1 MB` 时自动丢弃中间增量并标记 `needsResync`，防止慢浏览器拖停 Pi 子进程。
