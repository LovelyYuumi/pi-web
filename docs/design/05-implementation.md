# 05 · 工程落地与迁移指南（Implementation & Migration）

> 本文是将设计系统 v3 安全、分阶段落入 `web/src/` 的工程施工图。全程**不新增运行时依赖**（`@fontsource-variable/inter`、`@fontsource-variable/jetbrains-mono` 已内置），严格遵守 `AGENTS.md` 中的安全、CSP、零 CDN 与双语约定。

---

## 1. CSS 架构重组与 `@layer` 分层

当前 `web/src/styles/` 共 **20 个文件、17,131 行 CSS**，其中 `app.css` 独占 9,870 行、`config.css` 2,846 行，存在大量跨文件优先级覆盖与重复定义。迁移目标是将总 CSS 体积压缩至 **≤ 5,500 行**，且单文件不超过 **800 行**。

### 1.1 `@layer` 优先级顺序

在 `web/src/main.tsx` 入口统一声明层顺序（写在最顶部，确保所有导入样式服从确定优先级，彻底消灭 `!important` 军备竞赛）：

```css
@layer reset, tokens, base, primitives, layout, features, utilities;
```

| 层 | 对应目录 / 文件 | 职责 |
| --- | --- | --- |
| `reset` | `web/src/styles/reset.css` | `box-sizing`、原生表单字体继承、`:focus-visible`、`::selection` |
| `tokens` | `web/src/styles/tokens.css`（1:1 移植自 `docs/design/mockups/tokens.css`） | 颜色、4 套调色板 × 浅/深、字阶、间距、圆角、尺寸、层级、动效、3 档密度 |
| `base` | `web/src/styles/fonts.css` | `@fontsource-variable/inter`、`@fontsource-variable/jetbrains-mono` 与 6+6 字体预设覆盖 |
| `primitives` | `web/src/styles/ui.css` | 22 个通用基础原语样式（对应 `02-components.md`） |
| `layout` | `web/src/styles/shell.css` | 三栏 App Shell、顶栏、侧栏、响应式断点与覆盖式抽屉 |
| `features` | `web/src/styles/features/*.css` | 按功能域拆分的页面样式（每文件 ≤ 600 行）：`conversation.css`、`work-trace.css`、`composer.css`、`workbench.css`、`diff.css`、`config.css`、`command-palette.css`、`dialogs.css`、`terminal.css` |
| `utilities` | `web/src/styles/utilities.css` | `.num`、`.mono`、`.muted`、`.faint`、`.sr-only` |

### 1.2 旧令牌兼容桥接（平稳过渡期）

在 P0 落地 `tokens.css` 时，于文件末尾保留一层临时映射桥（带 `/* @deprecated remove in P5 */` 注释），保证尚未迁移的页面在 P1–P4 期间不破版；待 P5 清完所有旧类名后整段删除：

```css
/* 临时桥接：仅在 P0–P4 迁移期存在，P5 全部清除 */
:root {
  --bg: var(--canvas);
  --bg-subtle: var(--rail);
  --bg-panel: var(--surface);
  --bg-elevated: var(--elevated);
  --border: var(--line);
  --border-strong: var(--line-strong);
  --text: var(--ink);
  --text-muted: var(--ink-2);
  --text-subtle: var(--ink-3);
  --brand: var(--accent);
  --brand-hover: var(--accent-hover);
  --brand-soft: var(--accent-soft);
}
```

> 完整旧→新令牌映射表见 [01-foundations.md §9](01-foundations.md)。

---

## 2. 基础组件库目录与旧组件收口

新建 `web/src/components/ui/` 作为全站唯一原语层，每个组件只消费语义令牌，对外暴露明确 props（不再让业务组件拼裸 class）：

```text
web/src/components/ui/
├── index.ts          # 统一导出
├── Button.tsx        # Button + IconButton + ButtonGroup
├── Badge.tsx         # Badge + Count + FileKind
├── StatusDot.tsx     # StatusDot + StatusLabel + Meter + ContextRing
├── Kbd.tsx           # Kbd（自动按 navigator.platform 适配 ⌘ / Ctrl）
├── Field.tsx         # Field + Input + Textarea + SearchInput
├── Switch.tsx        # Switch (role="switch")
├── Segmented.tsx     # Segmented (≤ 4 项，带 Roving Tabindex)
├── Tabs.tsx          # Tabs (下划线标签页)
├── ListRow.tsx       # ListRow + Panel + ListDivided
├── Section.tsx       # Section + SettingRow
├── Callout.tsx       # Callout (neutral / info / warn / danger)
├── EmptyState.tsx    # EmptyState + Skeleton
├── PathText.tsx      # PathText（JS 分段中间省略 + 复制，禁用 direction: rtl）
├── CodeBlock.tsx     # CodeBlock（AST / lowlight 高亮 + 换行 + 复制）
├── Dialog.tsx        # 原生 <dialog> 封装（S/M/L/XL + 未保存退出守卫 + 焦点归还）
├── Menu.tsx          # Menu / Popover（优先 Popover API + Anchor Positioning，回退 JS 定位）
└── Toast.tsx         # ToastHost + toast() API（右上角 ≤3 条 + Undo 支持）
```

### 2.1 `PathText` 实现约束（避坑必看）

```ts
// web/src/components/ui/PathText.tsx — 纯字符段中间省略，严禁 CSS direction: rtl
export function middleTruncatePath(raw: string, maxChars = 48): string {
  if (raw.length <= maxChars) return raw;
  const parts = raw.split("/").filter(Boolean);
  if (parts.length <= 2) {
    const half = Math.max(4, Math.floor((maxChars - 1) / 2));
    return `${raw.slice(0, half)}…${raw.slice(-half)}`;
  }
  const prefix = raw.startsWith("/") ? "/" : "";
  const head = `${prefix}${parts[0]}/${parts[1]}`;
  const tail = parts.slice(-2).join("/");
  if (head.length + tail.length + 3 <= maxChars) return `${head}/…/${tail}`;
  return `${prefix}${parts[0]}/…/${parts[parts.length - 1]}`;
}
```

### 2.2 现有组件替换映射

| 现有文件 | 迁移动作 |
| --- | --- |
| `web/src/components/Dropdown.tsx`、`Select.tsx` | 样式收敛到 `ui/Menu.tsx` 与 `ui/Field.tsx`，保留既有键盘无障碍逻辑 |
| `web/src/components/TooltipLayer.tsx` | 保留全局单例机制，只替换样式为反色 `ink / canvas` + `radius-sm` |
| `web/src/components/HeaderBar.tsx` | 瘦身至 5 槽位；`QuotaPopover.tsx` 挂在状态胶囊下，收拢额度 + 服务状态 |
| `web/src/components/Sidebar.tsx` | 引入 `SearchInput` + `Segmented`（替换 `sidebar-filters.css`）+ 对齐 `StatusDot` 轨道 |
| `web/src/components/TurnProcessPanel.tsx` | 重构为标志性 **Work Trace（工作轨迹）**（微条形图 + 垂直时间线主干） |
| `web/src/components/TurnFiles.tsx` | 重构为 `.files-card`（集成 `FileKind` + 「查看 Diff」「撤销本轮」） |
| `web/src/components/ConversationRail.tsx` | 退役常驻 9 点悬浮条；轮次跳转交由 `⌥↑/⌥↓` 与 `⌘K` |
| `web/src/components/Composer.tsx`、`ContextMeter.tsx` | 合并模型+思考强度胶囊、智能展开方向（空会话向下 / 活跃向上）、`ContextRing`、空→活跃 FLIP 停靠 |
| `web/src/components/WorkbenchPane.tsx`、`diff/*`、`git/*` | 统一 44px `Tabs` 头部、去除 `.dir` RTL、粘性 Hunk 操作栏、终端色板绑定 `tokens.css` |
| `web/src/components/config/*`（15 个面板） | 统一使用 `Section` / `SettingRow` / `Panel` / `ListRow` / `Segmented` / `PathText`；重点重构 `ContextFilesPanel.tsx`、`McpPanel.tsx`、`StudioPanels.tsx` |
| 9 处手写遮罩弹窗 + 11 处 `<dialog>` | 全部迁入 `ui/Dialog.tsx`（含 `AutomationsModal`、`ProjectModal`、`ServiceDialog`、`ShortcutsModal`、`SessionLibraryDialog`、`TextAttachmentModal`、`AskQuestionDialog`、`McpImportModal`、`git/*` 弹窗） |

---

## 3. 分阶段实施路线图（P0 – P5）

建议按以下 6 个独立可验收的阶段推进，每个阶段结束即可运行全套类型检查、构建、单测与真实浏览器视觉走查，不堆积巨型不可回滚分支：

### Phase 0 · 令牌地基与基础原语（预计改动集中、零业务破坏）
- **目标**：移植 `tokens.css`（含 4 套调色板 × 浅/深色 + 3 档密度 + 临时旧令牌桥接）、启用 `@layer` 声明、建成 `web/src/components/ui/` P0 组件与 `ui.css`。
- **关键文件**：`web/src/styles/tokens.css`、`web/src/styles/palettes.css`（合并进 `tokens.css` 并移除冗余）、`web/src/styles/ui.css`、`web/src/components/ui/*`、`web/src/lib/appearance.ts`（同步 `data-density` 与 4 套 `data-palette`）。
- **验收门禁**：`npm run typecheck && npm run build && npm test` 全绿；所有现有页面在 4 套调色板 × 浅/深色下无样式崩坏。

### Phase 1 · App Shell、顶栏瘦身与侧栏重构
- **目标**：完成三栏 Grid 与断点降级（Wide / Desktop / Tablet 900px 覆盖抽屉 / Phone）；`HeaderBar.tsx` 瘦身至 5 槽位；`Sidebar.tsx` 切换为统一 `SearchInput` + `Segmented` + 对齐 `StatusDot` 树。
- **关键文件**：`web/src/components/HeaderBar.tsx`、`QuotaPopover.tsx`、`Sidebar.tsx`、`web/src/styles/shell.css`（并逐步清理 `navigation.css`、`sidebar-filters.css`）。
- **验收门禁**：在 `1440×900`、`1280×800`、`900×1000`、`390×844` 四个视口实测无横滚、无顶栏折行、抽屉 `Esc` 与遮罩点击正常。

### Phase 2 · 空会话英雄态、输入框停靠与「工作轨迹」
- **目标**：实现空会话垂直居中英雄态（项目感知标题 + 3 张起步卡 + 快捷键提示）、首条消息 FLIP 停靠到底部动效、模型选择器智能方向（空态向下 / 活跃向上）、`TurnProcessPanel.tsx` 重构为 **Work Trace（工作轨迹）**、退役 `ConversationRail.tsx`。
- **关键文件**：`web/src/components/TurnList.tsx`、`TurnItem.tsx`、`TurnProcessPanel.tsx`、`TurnFiles.tsx`、`Composer.tsx`、`ContextMeter.tsx`、`web/src/styles/features/{conversation,work-trace,composer}.css`。
- **验收门禁**：新建空会话 → 打开模型选择器不遮挡标题 → 发送首条消息平滑停靠且不丢输入焦点 → 工作轨迹微条形图与时间线渲染清晰 → `prefers-reduced-motion` 下无位移闪烁。

### Phase 3 · 右侧工作台与 Diff / 终端视觉统一
- **目标**：统一 `WorkbenchPane.tsx` 44px `Tabs` 头部、改造 `Changes` 分组与粘性 Hunk 按钮、确保所有路径 LTR 与 `PathText` 中间省略、统一 `Files` 目录树与安全 Markdown 预览排版、将 `@xterm/xterm` 主题动态绑定到当前 `tokens.css` 计算色值。
- **关键文件**：`web/src/components/WorkbenchPane.tsx`、`WorkbenchFileRow.tsx`、`WorkbenchPagePreview.tsx`、`TerminalPanel.tsx`、`web/src/components/diff/*`、`web/src/components/git/*`、`web/src/components/tree/*`。
- **验收门禁**：单栏/双栏 Diff 切换、Hunk 级暂存、浅/深色切换时终端配色同步生效、安全 Markdown 零 `innerHTML`。

### Phase 4 · 配置中心 15 个面板与统一弹窗 / 命令面板
- **目标**：重写 `ConfigWorkspace.tsx` + `ConfigNav.tsx`（清除孤立浮窗），优先完成 `ContextFilesPanel.tsx`（对照用户原图）、`McpPanel.tsx`、`StudioPanels.tsx`（4×2 调色板可视化预览卡片），并将其余 12 个配置面板统一迁移到 `Section` / `SettingRow` / `Panel`；升级 `CommandPalette.tsx` 与全站 20 个弹窗至 `ui/Dialog.tsx` + `ui/Toast.tsx`。
- **关键文件**：`web/src/components/config/*`、`CommandPalette.tsx`、各 `*Modal.tsx` / `*Dialog.tsx`。
- **验收门禁**：15 个配置页无嵌套双边框卡片、无超过 2 枚同排彩色徽标、所有弹窗均由原生 `<dialog>` 驱动且 `Esc` 与焦点归还 100% 正常。

### Phase 5 · 清理旧样式、防退化护栏与双语同步
- **目标**：删除旧令牌桥接、删除 `app.css` / `config.css` 等遗留大文件中的废弃规则（目标全站 CSS ≤ 5,500 行、inline `style={{}}` 从 109 处压到 ≤ 15 处动态几何值）；落地 CSS 令牌静态检查脚本；同步更新 `web/src/lib/messages.en.ts` 与 `web/src/guide/content.ts` 双语内容。
- **验收门禁**：完成下方 §4 与 §5 全部自动化与人工走查项。

---

## 4. 样式防退化护栏（Token Guardrails）

为了防止迭代半年后再次退化成 40 种字号、30 种圆角和近万行巨石 CSS，建议在 P0–P5 间引入轻量静态检查（可作为 `npm run lint:css` 或 Vitest 静态断言测试，**零额外构建复杂度**）：

1. **禁止硬编码原始值**：在 `web/src/styles/` 中（除 `tokens.css` 外）：
   - 禁止新增裸 `font-size: <N>px`（必须使用 `var(--text-*)`）。
   - 禁止新增裸 `border-radius: <N>px`（必须使用 `var(--radius-*)`）。
   - 禁止新增裸 hex / `rgb()` / `rgba()` 颜色值（必须使用语义颜色令牌）。
   - 禁止新增硬编码 `z-index: <数字>`（必须使用 `var(--z-*)`）。
2. **禁止危险 CSS 写法**：
   - 禁止 `direction: rtl` 用于路径截断。
   - 禁止 `!important`（`@layer` 已提供确定性优先级；仅 `@xterm/xterm` 第三方覆盖例外需注释说明）。
   - 禁止 `text-transform: uppercase` 滥用在常规中文/英文标签上。
3. **文件体积预算**：单 CSS 文件超过 800 行在测试/CI 中发出警告。

---

## 5. 发布前验收清单（AGENTS.md 与质量基线）

### 5.1 安全与架构硬约束（源自 `AGENTS.md`）
- [ ] **零外部 CDN**：所有字体均从 `@fontsource-variable/*` 由 Vite 本地打包，构建产物 `dist/web/` 不含任何外链字体/脚本 URL。
- [ ] **严格 CSP 兼容**：`script-src 'self'` 保持不变；不引入需要内联脚本的 UI 逻辑；不向组件注入不必要的 `style=""`。
- [ ] **安全 Markdown**：对话与工作台 Markdown 渲染继续 100% 走 `marked.lexer` + `lowlight` → Preact VDOM，**零 `innerHTML` / `dangerouslySetInnerHTML`**，拦截 `javascript:` / `data:` 链接。
- [ ] **零密钥泄露**：配置中心 Provider 认证与额度弹出面板只显示服务端脱敏后的状态与配额，绝不渲染或下发 `apiKey` / OAuth token / `accountId`。
- [ ] **双语同步**：`web/src/lib/messages.en.ts` 与 `web/src/guide/content.ts` 的中英文案与新交互（空会话居中、工作轨迹、顶栏瘦身、密度设置等）100% 同步。

### 5.2 视觉、无障碍与响应式验收矩阵
- [ ] **4 套调色板 × 浅/深色 = 8 种主题**：逐一核对主对话页、工作台 Diff、配置中心（上下文与提示词 / MCP 服务）、命令面板与弹窗，验证文字对比度 ≥ 4.5:1（尤其 Amber 下的 `--warn` 朱红区分度）。
- [ ] **3 档密度**：`紧凑 / 标准 / 宽松` 切换后控件高度与行距正确缩放，无文字裁切。
- [ ] **4 个视口**：`1440×900`、`1280×800`、`900×1000`（单栏 + 覆盖式工作台抽屉）、`390×844`（手机全屏抽屉 + 安全区输入框）。
- [ ] **纯键盘走查**：全程不碰鼠标完成「`⌥⌘N` 新建会话 → 选模型 → 发送 → `⌘\` 展开工作台 → `⌘K` 跳文件 → `⌘,` 进配置中心保存 `AGENTS.md` → `Esc` 逐层返回」，确认无焦点丢失、无非 `:focus-visible` 焦点框。

### 5.3 自动化命令门禁
每阶段与最终合入前必须全部通过：

```sh
npm run typecheck
npm run build
npm test
npx vitest run --exclude test/integration/real-pi-e2e.test.ts
```
