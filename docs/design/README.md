# Pi Studio 前端视觉与交互设计优化方案（v3）

> 本文档套件面向 Pi Studio 的前端视觉与交互全面升级，提供可直接落地的**设计令牌、22 个基础组件规范、全页面布局与交互规则、工程迁移路线图**，以及 **7 套可直接在浏览器里交互切换主题/调色板的静态高保真参考稿**。

---

## 1. 现状诊断：为什么当前页面显得「乱、不够精致」？

通过对 `v0.12.1` 代码库与 14 张实时页面截图的定量审计，根源不在功能多，而在**视觉语法失控与层级手段错配**：

| 维度 | 现状审计数据（`v0.12.1`） | 导致的观感问题 |
| --- | --- | --- |
| **样式规模与熵增** | 20 个 CSS 文件共 **17,131 行**（`app.css` 9,870 行、`config.css` 2,846 行）；109 处内联 `style={{}}` | 同类控件在不同页面长相各异，局部微调牵一发动全身 |
| **排版与圆角失控** | **40 种**不同 `font-size`、**30 种** `border-radius`、约 **250 种** `padding` 组合 | 页面缺少网格节奏，元素高矮胖瘦参差不齐 |
| **组件碎片化** | ~50 套按钮类、**90 套**胶囊/徽标类、124 套卡片/弹窗类、55 套空态类；弹窗分裂为 9 处 `div` 遮罩 + 11 处原生 `<dialog>` | 视觉噪音极高；以「上下文与提示词」页为例，单屏堆叠 15+ 枚高饱和度胶囊与三层嵌套边框卡片 |
| **顶栏与操作拥挤** | 顶栏塞入 9–10 个控件；列表行尾部按钮常驻并频繁折行；右侧常驻 9 点悬浮导航条 | 在 1280px 常见笔记本宽度下顶栏逼仄，内容阅读区被四周杂讯包围 |
| **强调色滥用** | 强调色同时用来画选中项、状态胶囊、标签、边框、装饰条 | 视线找不到唯一的主操作，重点等于没有重点 |

---

## 2. 核心设计方向：「安静的仪器（Quiet Instrument）」

本次升级不靠花哨渐变或大面积玻璃拟态堆砌「装饰感」，而是向顶级专业开发工具看齐——**让界面退后一步，把舞台还给代码、Diff 与对话**：

1. **保留 4 套完整调色板 × 浅/深色**：保留 `Jade`（默认建筑翡翠）、`Blueprint`（工程蓝图）、`Amber`（温润琥珀，警告色自动偏朱红避撞）、`Iris`（静谧鸢尾），每套重构为严格验算 WCAG AA 对比度的 15 令牌色阶，靠 `canvas → rail → surface → elevated` 明度台阶建立层级，**彻底废除卡片套卡片**。
2. **令牌强约束**：全站收敛为 **7 级字阶**、**4px 间距网格**、**5 级圆角**、**22 个标准原语组件**；强调色 `--accent` 只表达「主操作」与「当前位置」，所有状态改用 `StatusDot` + 素色文字。
3. **空会话英雄态 → 停靠过渡**：新建空会话时输入框**垂直居中**（配项目感知标题与 3 张真实仓库快捷起步卡）；发出首条消息后以 280ms `ease-out` FLIP 动效平滑停靠至对话流底部。模型选择器根据位置智能展开（居中时向下，底停时向上）。
4. **唯一视觉记忆点「工作轨迹（Work Trace）」**：用顶部彩色微条形图（读/写/命令色块分布）+ 左侧连续垂直时间线主干，取代旧版平淡灰字 `调用 28 次工具` 与右侧悬浮 9 点导航条。
5. **顶栏瘦身与响应式抽屉**：顶栏收敛为 5 个槽位（高 44px）；当窗口缩窄导致中栏不足 `560px`（如 900px 平板/半屏窗口）时，自动切为单栏主视图 + 右侧覆盖式工作台抽屉，永不挤扁正文。

---

## 3. 改造前后视觉对比预览

### 3.1 配置中心 · 上下文与提示词（直接回应反馈痛点）
- **去胶囊化**：15+ 枚发光状态/作用域胶囊收敛为垂直加载顺序主干 + `StatusDot` + 14px 锁图标。
- **去嵌套边框**：三层边框卡片 + 带框只读路径输入，收敛为单一 `split` 分栏面板 + 无框等宽 `PathText`。

![配置中心 · 上下文与提示词（Iris 深色）](images/config-context-dark-iris.png)
![配置中心 · 上下文与提示词（Jade 浅色）](images/config-context-light.png)

### 3.2 空会话英雄态 & 进行中会话 + 工作轨迹 + 工作台

![空会话英雄态（Jade 浅色）](images/session-empty-light.png)
![进行中会话 + 工作轨迹 + 工作台（Jade 浅色）](images/session-active-light.png)
![进行中会话 + 工作轨迹 + 工作台（Jade 深色）](images/session-active-dark.png)

### 3.3 四套调色板与组件总览

![设计系统 v3 调色板与字阶总览](images/components-1.png)

---

## 4. 文档目录（按阅读与实施顺序）

| 文档 | 内容摘要 |
| --- | --- |
| [`01-foundations.md`](01-foundations.md) | 5 条设计原则、4 套调色板 × 浅/深色精确色值（WCAG AA）、7 级字阶、4px 间距网格、5 级圆角、层级与动效令牌、3 档密度、旧→新令牌映射表 |
| [`02-components.md`](02-components.md) | 22 个核心 UI 原语完整规范（结构、尺寸、状态、无障碍、`PathText` 禁用 RTL 约定、各自替代的旧 CSS 类清单）与组件总览截图 |
| [`03-pages.md`](03-pages.md) | 全站页面与弹层逐一设计：App Shell 与 5 槽位顶栏、侧栏、空会话英雄态、进行中对话与「工作轨迹」、输入框与智能方向浮层、右侧工作台 4 页、配置中心 15 页映射、`⌘K` 命令面板、统一原生 `<dialog>` 体系 |
| [`04-interactions.md`](04-interactions.md) | 12 条交互铁律、`:focus-visible` 与 `Esc` 关闭栈、全局快捷键矩阵、空→活跃 FLIP 停靠时序、动效语法、触屏对等、破坏性操作 3 级确认、反馈阶梯、截断与双语文案规范 |
| [`05-implementation.md`](05-implementation.md) | `@layer` CSS 重组架构、`web/src/components/ui/` 目录蓝图、现有 TSX 文件替换表、**P0–P5 六阶段落地路线图**、样式防退化静态护栏与发布前验收清单 |

---

## 5. 交互式静态参考稿预览（`mockups/`）

[`mockups/`](mockups/) 目录包含可直接移植的 `tokens.css`、`ui.css` 以及 7 个独立静态页面，支持通过 URL 参数自由组合查看 **4 套调色板 × 浅/深色 × 3 档密度**：

```sh
# 在仓库根目录启动临时静态预览
python3 -m http.server 4950 --bind 127.0.0.1
```

常用预览地址（参数：`theme=light|dark`、`palette=jade|blueprint|amber|iris`、`density=compact|default|comfortable`）：

- 组件与令牌总览：`http://127.0.0.1:4950/docs/design/mockups/components.html`
- 空会话英雄态：`http://127.0.0.1:4950/docs/design/mockups/session-empty.html?theme=dark&picker=1`
- 进行中会话 + 工作台：`http://127.0.0.1:4950/docs/design/mockups/session-active.html?theme=dark&palette=iris`（加 `&wb=0` 隐藏工作台）
- 配置中心 · 上下文与提示词：`http://127.0.0.1:4950/docs/design/mockups/config-context.html?theme=dark&palette=iris`
- 配置中心 · MCP 服务：`http://127.0.0.1:4950/docs/design/mockups/config-mcp.html?theme=dark`（加 `&menu=1` 预览溢出菜单）
- 全局命令面板：`http://127.0.0.1:4950/docs/design/mockups/palette.html?theme=dark`
- 推送与创建 PR 弹窗 + Toast：`http://127.0.0.1:4950/docs/design/mockups/dialog.html?theme=light&palette=blueprint`
