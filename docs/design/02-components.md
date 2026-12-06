# 02 · 组件规范（Components）

> 每个组件给出：**结构、尺寸、变体、状态、行为、无障碍要求、替代的旧实现**。参考实现见 [`mockups/ui.css`](mockups/ui.css)，可视化总览见 [`mockups/components.html`](mockups/components.html)。
> 实现位置建议：`web/src/components/ui/*.tsx` + `web/src/styles/primitives/*.css`（见 [05-implementation.md](05-implementation.md)）。

![组件总览（上）](images/components-1.png)

---

## 1. Button

**结构**：`[图标?] 文字 [尾部图标 / 计数?]`，图标和文字间距 6。

| 尺寸 | 高度 | 横向内边距 | 字号 | 图标 |
| --- | --- | --- | --- | --- |
| `xs` | 24 | 8 | 12 / 500 | 14 |
| `sm` | 28 | 10 | 13 / 500 | 16 |
| `md`（默认） | 32 | 12 | 13 / 500 | 16 |
| `lg` | 36 | 16 | 13 / 500 | 16 |

| 变体 | 默认 | 悬停 | 用途 |
| --- | --- | --- | --- |
| `primary` | `accent` 底、`accent-ink` 字 | `accent-hover` | 区域内唯一的主操作 |
| `secondary` | `elevated` 底、`line-strong` 描边、`ink` 字 | `surface` 底 | 重要但不是主操作的按钮（例如「配置网页工具」） |
| `ghost` | 透明、`ink-2` 字 | `surface` 底、`ink` 字 | 工具栏、取消、次要操作 |
| `danger` | `danger` 底、白字 | 加深 6% | 不可撤销的确认按钮（只出现在确认弹窗里） |
| `danger-ghost` | 透明、`danger` 字 | `danger-soft` 底 | 列表里的「放弃改动」「删除」 |

**状态**

- **聚焦**：`--focus-ring`（2px canvas 间隙 + 2px accent-line），只在键盘操作时显示。
- **按下**：`transform: scale(.98)`，时长 80ms。
- **禁用**：`surface` 底、`ink-3` 字、无描边，`cursor: not-allowed`；悬停时 tooltip 说明为什么不可用（例如「暂存区为空」）。
- **加载中**：文字保持不变，左侧图标替换成 14px 的旋转图标，按钮宽度不变，设置 `aria-busy="true"`。

**规则**：文字用动宾结构（「创建 Pull Request」，不写「确定」）。同一按钮组里，主按钮放在最右侧。计数放在文字后面（「提交 3」），不另做徽标。

**替代**：`btn-primary(-sm)`、`btn-secondary`、`btn-ghost(-sm)`、`btn-xs`、`btn-danger-sm`、`control-btn`、`footer-pill-btn`、`picker-apply-btn`、`picker-footer-btn`、`queue-action-btn`、`queue-promote-btn`、`cfg-back-btn`、`sidebar-new-btn`、`tf-review-btn`、`wb-hunk-action-btn` 等约 30 个类。

## 2. IconButton

- 方形，边长 = 尺寸档（xs 24 / sm 28 / md 32），图标 14 或 16。默认使用 ghost 样式（`ink-2` → 悬停 `surface` 底 + `ink`）。
- **开关态**（例如「工作台已打开」）：`accent` 图标 + `accent-soft` 底，设置 `aria-pressed="true"`。
- **必须**同时提供 `aria-label` 和 tooltip（延迟 400ms 出现，内容 = 动作 + 快捷键）。
- **替代**：`control-icon-only`、`footer-pill-icon-btn`、`turn-action-icon-btn`、`tree-action-btn`、`wb-git-icon-btn`、`md-code-btn`、`ilb-icon-btn`、`btn-icon-xs` 等。

## 3. Badge（徽标）

- 高 20（`sm` 为 18），横向内边距 6，圆角 4，字号 12 / 500（`sm` 为 11）。
- 色调：`neutral`（`surface` / `ink-2`）、`accent`、`success`、`warn`、`danger`，都使用浅底（`-soft`）加深色字。
- **规则**：
  1. **一行最多一个带颜色的徽标**，其余元信息用 `ink-3` 文字表达（例如 `stdio · 全局`）。
  2. 徽标只表达分类或属性（「内置」「默认」）。状态（生效、运行、失败）改用 StatusDot。
  3. 不使用胶囊形圆角。
- **替代**：约 90 个 `*-pill` / `*-badge` / `*-tag` / `*-chip` 类，包括 `cfg-origin-pill`、`tree-role-pill`、`git-badge`、`mini-tag`、`status-badge`、`toast-badge`、`primary-badge`、`file-badge` 等。

## 4. StatusDot + Status

- 圆点 8px。`active`（success）、`run`（accent，外圈有 3px 浅色光晕，可以慢速呼吸；减少动态效果时不动）、`wait`（warn）、`error`（danger）、`off`（空心圆，1.5px 的 `ink-3` 描边）。
- `Status` = 圆点 + 12px `ink-2` 文字，间距 6。也可以用 14px 图标代替圆点（例如 🔒 表示需要项目信任）。
- **不能只用颜色表达状态**，必须配文字，或者在 `aria-label` / tooltip 里给出文字。

## 5. Kbd（快捷键）

- 最小宽度 20，高 20，横向内边距 4，圆角 4，`line` 描边加 2px 底边，字号 11 / 500，`ink-3` 字。
- 在 macOS 上显示符号（⌘ ⇧ ⌥），在其他系统上显示 `Ctrl` / `Shift` / `Alt`。
- **使用场景**：菜单项右侧、Tooltip、命令面板底栏、空态提示。**侧栏里的快捷键只在悬停时显示。**

## 6. PathText（路径文本）

- 等宽字体、12px、`ink-3`，**中间省略**（保留首段和文件名，例如 `~/.pi/…/mcp-cli.js`），悬停时 tooltip 显示完整路径。可以带一个 xs 尺寸的复制按钮。
- **实现要求**：中间省略必须由 JS/TSX 工具函数计算（按路径段截断并用 `…` 连接），**禁止使用 CSS `direction: rtl`**（Unicode BiDi 算法会把开头的 `~`、`.`、`/` 重排到尾部，导致 `~/.pi/agent/` 错乱成 `/pi/agent/.~`）。
- **绝不使用输入框外观**（不加底色和边框）。
- **替代**：配置中心的路径框、`header-folder-pill`、工作台面包屑里的长路径。

## 7. Input / Select / Textarea / Search

| 属性 | 值 |
| --- | --- |
| 高度 | `--control-md`（32） |
| 内边距 | 0 12（Textarea 为 8 12） |
| 底色 / 描边 | `elevated` / `line-strong` |
| 聚焦 | 描边变为 `accent`，外加 3px `accent-soft` 光晕 |
| 占位符 | `ink-3` |
| 出错 | 描边变为 `danger`，下方显示 12px `danger` 文字说明错误原因和修复办法 |

- **Field** = 标签（13 / 500）+ 控件 + 帮助文字（12 / `ink-2`），间距 6。
- **Search** = `surface` 底、无描边、左侧 14px 搜索图标、右侧可放 Kbd，用于侧栏和配置导航的搜索。
- **Select** 统一使用现有的 `Select.tsx`（Popover 实现）；原生 `<select>` 只用于极少数系统级选择。

## 8. Switch

- 轨道 28 × 16，圆点 12，圆点位移 12px，动画 200ms `ease-out`。开启时轨道为 `accent`，关闭时为 `line-strong`。
- 必须设置 `role="switch"` 和 `aria-checked`，并且有可见标签（写在 SettingRow 的左侧）。

## 9. Segmented（分段控件，≤ 4 项）

- 轨道：`surface` 底、2px 内边距、圆角 6；项：高 24、横向内边距 10、字号 12 / 500、圆角 4。
- 选中项：`elevated` 底 + 1px `line` 描边 + 极浅阴影，文字为 `ink`；未选中项为 `ink-2`。
- 用于：作用域（全局 / 项目）、视图（列表 / JSON、单栏 / 双栏、编辑 / 预览）、思考强度、侧栏筛选、密度。
- **替代**：`cfg-scope-seg-btn`、`picker-seg-btn`、`cfg-mode-btn`、`wb-scope-btn`、`font-size-btn`、`sidebar-filter-pill`、`mode-option`。

## 10. Tabs（下划线标签页）

- 高 36（在工作台头部为 44），标签 13 / 500，标签之间间距 16；选中项文字为 `ink`，底部有 2px `accent` 下划线；未选中为 `ink-2`。
- 计数紧跟在标签文字后面，使用 `count` 样式（11px `ink-3`），不使用徽标。
- 用于：工作台主标签、配置中心子页、弹窗内分页（例如「定时任务 / 巡检报告」）。

## 11. ListRow（列表行）

**结构**：`[前导：图标 / StatusDot / 文件类型] [主体：标题 + 副标题] [尾部：元信息 + 操作区]`

| 属性 | 值 |
| --- | --- |
| 最小高度 | 单行 32–36，双行 52 |
| 内边距 | `--row-pad-y` × 12 |
| 圆角 | 6（放在 `list-divided` 容器里时为 0，用分隔线隔开） |
| 悬停 | `surface` 底 |
| 选中 | `accent-soft` 底 + 左侧 2px `accent` 指示条 |
| 操作区 | 固定在**右侧一列**，悬停或 `:focus-within` 时显示，触屏设备上常驻；按钮使用 xs 尺寸的 IconButton |

**规则**：

- 标题 13 / 500，副标题 12 / `ink-2`，都单行省略。
- 尾部元信息最多两项（`ink-3`）。
- 多于两个操作时，第三个及以后收进「⋯」菜单。
- **操作区永远不换行到第二行**。

**替代**：MCP 服务行、模型目录行、上下文链行、Agent / Skill / 提示词列表行、Git 文件行、会话项、命令面板行（命令面板行高 44）。

## 12. Section 与 SettingRow

- **Section**：标题（16 / 600）+ 说明（13 / `ink-2`，最大宽度 640）+ 右侧操作（最多一个主按钮加一个「⋯」）。标题和内容间距 12，Section 之间间距 32。
- **SettingRow**：两列网格（`minmax(220px, 2fr) 3fr`），列间距 24，纵向内边距 16，行与行之间用 1px `line` 分隔。左列是标签（13 / 500）和说明（12 / `ink-2`），右列是控件（右对齐）。
- **Panel**：`line` 描边、圆角 10、`canvas` 底、无阴影，用于承载一组 ListRow。**Panel 里不能再嵌套 Panel。**

## 13. Callout（提示框）

- 圆角 10，内边距 12 16，左侧 16px 图标，文字 13 / `ink-2`。
- 色调：`neutral`（`surface`）、`info`、`warn`（`warn-soft` 底 + `ink` 字 + `warn` 图标）、`danger`。
- 提示框里最多一个链接或 xs 按钮。**同一个页面最多一个提示框。**

## 14. EmptyState（空态）

- 40px 圆角方块图标（`surface` 底、`ink-3` 图标）+ 标题（14 / 600）+ 一句说明（13 / `ink-2`）+ 最多一个主操作。居中显示，上下内边距 40。
- 文案告诉用户**下一步可以做什么**，例如「还没有定时巡检 / 按计划自动运行只读检查…… / [新建巡检]」。
- **替代**：约 55 个 `*-empty` / `*-hint` / `*-note` 类。

## 15. Skeleton（骨架屏）

- 预计加载超过 300ms 时显示；最短显示 400ms，避免一闪而过。
- 使用 `surface → surface-hover` 渐变的流光动画（1.4s）；骨架的形状和最终内容的布局一致。

## 16. Menu / Popover

- 最小宽度 208，内边距 4，圆角 10，`elevated` 底 + `line` 描边 + `--elev-1`。
- 菜单项：高 32，横向内边距 10，圆角 6，图标 16（`ink-2`），快捷键靠右；悬停或键盘高亮时为 `surface` 底。
- 分组标题：11 / 500 / `ink-3`；分隔线：1px `line`，贯穿整个菜单宽度。
- 危险项放在最后一组，文字和图标都用 `danger`。
- **定位**：使用 Popover API（`popover="auto"`）+ CSS Anchor Positioning，空间不足时自动翻转；在 Safari 不支持 Anchor Positioning 时，回退到现有的 JS 定位。
- **键盘**：方向键移动高亮、Enter 执行、Esc 关闭并把焦点还给触发按钮、Home / End 跳到首尾、输入字母跳到对应项。
- **替代**：导出菜单、会话操作菜单、权限菜单、分支选择、`Dropdown.tsx` 和 `Select.tsx` 的样式。

## 17. Tooltip

- 字号 12，内边距 4 8，圆角 6，`ink` 底、`canvas` 字（反色），最大宽度 280。
- 延迟 400ms 出现、立即消失；连续悬停相邻元素时 0 延迟。
- 只放补充说明，不放关键信息（触屏设备看不到 Tooltip）。
- 保留现有的 `TooltipLayer.tsx` 机制，只替换样式。

## 18. Dialog（弹窗）

| 尺寸 | 宽度 | 用途 |
| --- | --- | --- |
| S | 420 | 确认、重命名、单一输入 |
| M | 560 | 表单（提交、推送 / PR、Checkpoint 回退、添加附件） |
| L | 760 | 多分区内容（定时巡检、Worktree 管理、导入 MCP） |
| XL | 960 | 预览类（会话库、快捷键速查） |

**结构**：

- 头部：标题 16 / 600 + 可选一句说明 + 右上角关闭按钮；内边距 20 24 12。
- 内容：内边距 8 24 20，内容超出时只在内容区滚动。
- 底栏：`rail` 底 + 顶部 1px `line`；左侧放状态或辅助信息，右侧按钮依次为 `ghost` 取消、`primary` 主操作。

**行为**：

- 统一使用原生 `<dialog>` 加 `showModal()`，遮罩用 `::backdrop`（`--scrim` + 4px 模糊）。
- 打开时把焦点放到第一个可输入控件，没有输入控件时放到主按钮；关闭后焦点回到触发按钮。
- Esc 或点击遮罩都可以关闭，**但有未保存的输入时**，先在弹窗内显示「放弃修改？」的提示，不直接关闭。
- 动画：遮罩淡入 200ms；弹窗透明度从 0 到 1、`scale` 从 .98 到 1，时长 200ms `ease-out`。

**替代**：9 处 `git-modal-backdrop` / `cmdp-backdrop` / `tree-drawer-backdrop` 式的 `div` 遮罩，以及 11 处原生 `<dialog>` 的不同样式。

## 19. Toast（通知）

- **位置**：桌面端在右上角，顶栏下方 12px、距右边 16px，宽 360，最多同时显示 3 条（新的在上面）；手机上改为底部全宽，适配安全区。
- **结构**：图标（成功、信息、警告、错误）+ 标题（13 / 500）+ 可选说明（12 / `ink-2`）+ 可选操作（「撤销」「查看」）+ 关闭按钮。
- **时长**：普通通知 4 秒，带操作的 6 秒；**错误通知不会自动消失**。鼠标悬停时暂停计时。
- 使用 `role="status"`（错误使用 `role="alert"`）。
- **规则**：只用于异步或后台操作的结果。就地完成的操作用行内反馈（例如「已暂存」直接体现在列表里），不弹 Toast。**同一事件只提示一次。**

## 20. Meter 与 ContextRing

- **Meter**（顶栏额度）：32 × 4 的进度条，圆角 2，`line-strong` 轨道 + `accent` 填充；超过 80% 变为 `warn`，超过 95% 变为 `danger`。
- **ContextRing**（输入框上下文用量）：16px 圆环，线宽 2.5，右侧显示百分比（11px 等宽数字）；颜色阈值同上；点击打开上下文详情和「压缩」操作。

## 21. CodeBlock（代码块）

- `surface` 底、圆角 10、**无边框**；头部高 32，左侧显示语言（12 / `ink-3`），右侧的「换行」和「复制」IconButton 在悬停或聚焦时出现。
- 代码字号 12、行高 1.6，内边距 0 16 12；横向滚动时右侧有渐隐遮罩提示还有内容。
- Markdown 代码块的「预览 / 源码」切换使用 Segmented（xs 尺寸）。
- 「复制」后图标变为 ✓ 并保持 1.5 秒，不弹 Toast。

## 22. FileKind（文件变更类型）

- 18 × 18 方块，圆角 4，10px 加粗等宽字母：`M`（warn）、`A`（success）、`D`（danger）、`R`（info）、`U`（未跟踪，`surface` / `ink-3`）。
- 用于 Git 列表、轮次文件卡片、Checkpoint 回退计划、命令面板。

---

## 组件落地清单（按优先级）

| 优先级 | 组件 |
| --- | --- |
| P0 | Button、IconButton、Badge、StatusDot、Kbd、Input / Field、Switch、Segmented、Tabs、Menu、Tooltip、Dialog |
| P1 | ListRow、Section / SettingRow / Panel、Callout、EmptyState、Skeleton、PathText、CodeBlock、Toast、Meter / ContextRing、FileKind |

![组件总览（中）](images/components-2.png)
![组件总览（下）](images/components-3.png)
