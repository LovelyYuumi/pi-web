// Local browser regression test for Markdown tables & sidebar project batch management.
// Run after `npm run build` via: node test/browser/table-and-batch-sessions.mjs
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { startPiWebServer } from "../../dist/daemon.js";

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const piBin = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
const root = await realpath(await mkdtemp(join(tmpdir(), "pi-studio-table-batch-")));

const projectDir = join(root, "demo-project");
const agentDir = join(root, "agent");
const sessionsDir = join(root, "sessions");
await mkdir(projectDir, { recursive: true });
await mkdir(agentDir, { recursive: true });
await mkdir(sessionsDir, { recursive: true });

function makeSessionJsonl(id, title, assistantMarkdown, timestampOffsetMs = 0) {
  const ts = new Date(Date.now() - timestampOffsetMs).toISOString();
  const lines = [
    JSON.stringify({ type: "session", version: 3, id, cwd: projectDir, timestamp: ts }),
    JSON.stringify({ type: "session_info", name: title, timestamp: ts }),
    JSON.stringify({
      type: "message",
      id: `${id}-u1`,
      timestamp: ts,
      message: { role: "user", content: [{ type: "text", text: `检查 ${title}` }] }
    }),
    JSON.stringify({
      type: "message",
      id: `${id}-a1`,
      timestamp: ts,
      message: { role: "assistant", content: [{ type: "text", text: assistantMarkdown }] }
    })
  ];
  return `${lines.join("\n")}\n`;
}

const richTableMarkdown = [
  "### 一、慢 SQL 风险排查",
  "",
  "| 表 | SQL / 位置 | 风险点 | 建议 |",
  "| :--- | :--- | :--- | :--- |",
  "| 1 | `SELECT id,bpms_id FROM bpms_draft WHERE biz_name=? AND biz_mode=? AND change_status IN ('DRAFT','REVIEW') ORDER BY gmt_modified DESC` | 数据量增长后 `change_status` 选择性极低，容易回退为全表扫描并触发临时排序，导致高峰期慢查询堆积 | 建立 `(biz_name, biz_mode, gmt_modified)` 联合索引并配合游标分页 |",
  "| 2 | `UPDATE custom_api_event_action_version SET status=2 WHERE custom_api_id=:apiId AND deleted=0 AND action<>'NONE'` | 不等号条件打断索引下推，并发更新时行锁范围明显扩大，存在潜在死锁风险 | 确认 `custom_api_id` 索引区分度，先查主键再按批次更新 |",
  "| 3 | `bpms_id` | 缺少唯一约束，并发回调可能写入重复草稿记录 | 增加唯一索引并在写入层做幂等兜底 |",
  "",
  "### 二、多维方案对比（7 列宽表）",
  "",
  "| 能力维度 | 方案 A（推荐） | 方案 B | 方案 C | 渲染开销 | 主题兼容 | 备注说明 |",
  "| :--- | :--- | :--- | :--- | :---: | :---: | :--- |",
  "| 折行策略 | 短标识符紧凑、长 SQL 与路径自动折行 | 全部强制单行不换行 | 全部按字符硬截断 | < 1ms | 6 套主题 | 兼顾字段可读性与说明列宽度 |",
  "| 宽屏查看 | 页内突破正文栏 + 全屏弹窗双模式 | 仅弹窗查看 | 仅横向滚动条 | 极低 | 明暗双模 | 自动避让左侧对话导航轨 |",
  "| 导出能力 | 复制 Markdown 与表格 TSV | 仅复制纯文本 | 无复制功能 | 0ms | 全部支持 | TSV 可直接粘贴到 Excel / 飞书 |"
].join("\n");

await writeFile(join(sessionsDir, "table-demo.jsonl"), makeSessionJsonl("sess-table", "SQL 风险排查表格", richTableMarkdown, 1000));
await writeFile(join(sessionsDir, "pinned-chat.jsonl"), makeSessionJsonl("sess-pinned", "置顶重要架构记录", "保留这条置顶会话", 2000));
await writeFile(join(sessionsDir, "temp-1.jsonl"), makeSessionJsonl("sess-temp-1", "临时对话一", "临时内容 1", 3000));
await writeFile(join(sessionsDir, "temp-2.jsonl"), makeSessionJsonl("sess-temp-2", "临时对话二", "临时内容 2", 4000));
await writeFile(join(sessionsDir, "temp-3.jsonl"), makeSessionJsonl("sess-temp-3", "临时对话三", "临时内容 3", 5000));

const service = await startPiWebServer({
  stateDir: join(root, "state"),
  preferredPort: 0,
  strictPort: true,
  offline: true,
  writeStateFiles: false,
  agentDirOverride: agentDir,
  sessionDirOverride: sessionsDir,
  piBin,
  onRequestRestart: async () => { throw new Error("not used"); }
});

let browser;
const pageErrors = [];

try {
  const project = service.runtimes.registerProject(projectDir);
  const { handoffCode } = service.auth.mintHandoff(project.projectId);
  browser = await chromium.launch({ channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome" });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", serviceWorkers: "block" });
  const page = await context.newPage();
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.setDefaultTimeout(12_000);
  await page.route("**/api/magpie/status*", (route) => route.fulfill({ json: { running: false, models: [] } }));

  await page.goto(`${service.url}/#code=${handoffCode}`);
  await page.locator(".tree-session-title", { hasText: "SQL 风险排查表格" }).waitFor();

  // 1. Open the rich table session and verify 4-col SQL table balance + 7-col expansion
  await page.locator(".tree-session-item", { hasText: "SQL 风险排查表格" }).click();
  const tableBlocks = page.locator(".md-table-block");
  await tableBlocks.nth(1).waitFor();

  const firstStats = await tableBlocks.nth(0).locator(".md-table-stats").textContent();
  assert.equal(firstStats?.trim(), "4 列 · 3 行");
  const firstMetrics = await tableBlocks.nth(0).evaluate((block) => {
    const wrap = block.querySelector(".md-table-wrap");
    const ths = Array.from(block.querySelectorAll("thead th")).map((el) => el.getBoundingClientRect().width);
    const wrappableCount = block.querySelectorAll("code.md-inline-code.is-wrappable").length;
    const compactCode = Array.from(block.querySelectorAll("code.md-inline-code:not(.is-wrappable)")).map((el) => el.textContent);
    const rowHeights = Array.from(block.querySelectorAll("tbody tr")).map((el) => el.getBoundingClientRect().height);
    return {
      overflows: wrap.scrollWidth > wrap.clientWidth + 2,
      ths,
      wrappableCount,
      compactCode,
      rowHeights
    };
  });
  assert.equal(firstMetrics.overflows, false, `4-col SQL table should fit standard prose width without horizontal overflow: ${JSON.stringify(firstMetrics)}`);
  assert.ok(firstMetrics.wrappableCount >= 2, "Long SQL inline codes should be marked wrappable");
  assert.ok(firstMetrics.compactCode.includes("bpms_id"), "Short identifier bpms_id should stay compact nowrap");
  assert.ok(firstMetrics.ths[1] < 360, `SQL column should not explode (got ${firstMetrics.ths[1]}px)`);
  assert.ok(firstMetrics.ths[2] >= 160, `Risk column should stay readable (got ${firstMetrics.ths[2]}px)`);
  assert.ok(firstMetrics.ths[3] >= 145, `Advice column should stay readable (got ${firstMetrics.ths[3]}px)`);
  assert.ok(Math.max(...firstMetrics.rowHeights) < 220, `Row heights should stay compact without giant blank voids: ${JSON.stringify(firstMetrics.rowHeights)}`);

  // 2. Verify 7-column wide table inline breakout & fullscreen modal
  const wideTable = tableBlocks.nth(1);
  await wideTable.scrollIntoViewIfNeeded();
  assert.equal((await wideTable.locator(".md-table-stats").textContent())?.trim(), "7 列 · 3 行");
  const beforeRect = await wideTable.boundingBox();
  assert.ok(beforeRect && beforeRect.width <= 810, `Expected default table inside prose column, got ${beforeRect?.width}`);

  await wideTable.getByRole("button", { name: "宽屏" }).click();
  await page.locator(".md-table-block.is-wide").waitFor();
  const wideCheck = await wideTable.evaluate((block) => {
    const feed = block.closest(".feed-scroll");
    const bRect = block.getBoundingClientRect();
    const fRect = feed.getBoundingClientRect();
    return {
      width: bRect.width,
      left: bRect.left,
      right: bRect.right,
      feedLeft: fRect.left,
      feedRight: fRect.right,
      feedHorizontalOverflow: feed.scrollWidth - feed.clientWidth
    };
  });
  assert.ok(wideCheck.width > beforeRect.width + 200, `Expected inline wide table to expand substantially: before=${beforeRect.width}, after=${wideCheck.width}`);
  assert.ok(wideCheck.left >= wideCheck.feedLeft - 1, `Wide table clipped on left: ${JSON.stringify(wideCheck)}`);
  assert.ok(wideCheck.right <= wideCheck.feedRight + 1, `Wide table clipped on right: ${JSON.stringify(wideCheck)}`);
  assert.ok(wideCheck.feedHorizontalOverflow <= 1, `Wide table caused .feed-scroll horizontal overflow: ${wideCheck.feedHorizontalOverflow}`);

  await wideTable.getByRole("button", { name: "收起" }).click();
  const restoredRect = await wideTable.boundingBox();
  assert.ok(Math.abs(restoredRect.width - beforeRect.width) <= 2, "Restored table should return to prose width");

  await wideTable.getByRole("button", { name: "全屏" }).click();
  const tableDialog = page.locator("dialog.md-table-dialog[open]");
  await tableDialog.waitFor();
  const dialogBox = await tableDialog.boundingBox();
  assert.ok(dialogBox && dialogBox.width > 1050, `Fullscreen table modal should be spacious (got ${dialogBox?.width}px)`);
  await tableDialog.getByRole("button", { name: "复制为表格 (TSV)" }).waitFor();
  await tableDialog.getByRole("button", { name: "复制 Markdown" }).waitFor();
  await page.keyboard.press("Escape");
  await tableDialog.waitFor({ state: "hidden" });
  const turnCardFocusOutline = await page.locator(".turn-card").first().evaluate((card) => {
    card.focus();
    return {
      outlineStyle: getComputedStyle(card).outlineStyle,
      outlineWidth: getComputedStyle(card).outlineWidth
    };
  });
  assert.equal(turnCardFocusOutline.outlineStyle, "none", `Turn card must never render a full-card focus outline: ${JSON.stringify(turnCardFocusOutline)}`);

  // 3. Pin one session, then test sidebar project inline batch selection (Select All skips pinned, manual check includes pinned, batch archive & delete)
  const pinnedRow = page.locator(".tree-session-row", { hasText: "置顶重要架构记录" });
  await pinnedRow.hover();
  await pinnedRow.locator(".tree-session-menu").click();
  await page.getByRole("menuitem", { name: "置顶会话" }).click();
  await pinnedRow.locator(".tree-session-pin-badge").waitFor();

  const projectRow = page.locator(".tree-project-row", { hasText: "demo-project" });
  await projectRow.hover();
  await projectRow.locator(".tree-project-actions [aria-haspopup='menu']").click();
  await page.getByRole("menuitem", { name: "批量管理会话" }).click();

  const batchBar = page.locator(".tree-batch-bar");
  await batchBar.waitFor();

  // Select All skips the 1 pinned session and selects the 4 regular sessions
  await batchBar.locator(".tree-batch-select-all").click();
  assert.equal((await batchBar.locator(".tree-batch-count").textContent())?.trim(), "已选 4 项");
  assert.equal(
    await page.locator(".tree-session-item", { hasText: "置顶重要架构记录" }).getAttribute("aria-checked"),
    "false"
  );

  // Clear all, then select temp-1 and temp-2 and batch-archive them
  await batchBar.locator(".tree-batch-select-all").click();
  assert.equal((await batchBar.locator(".tree-batch-count").textContent())?.trim(), "全选");
  await page.locator(".tree-session-item", { hasText: "临时对话一" }).click();
  await page.locator(".tree-session-item", { hasText: "临时对话二" }).click();
  assert.equal((await batchBar.locator(".tree-batch-count").textContent())?.trim(), "已选 2 项");
  await batchBar.getByRole("button", { name: "归档" }).click();
  await batchBar.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".tree-session-title", { hasText: "临时对话一" }).count(), 0);
  assert.equal(await page.locator(".tree-session-title", { hasText: "临时对话二" }).count(), 0);

  // Re-enter batch mode, select temp-3 + manually check the pinned session, and batch delete with pinned warning
  await projectRow.hover();
  await projectRow.locator(".tree-project-actions [aria-haspopup='menu']").click();
  await page.getByRole("menuitem", { name: "批量管理会话" }).click();
  await batchBar.waitFor();
  await page.locator(".tree-session-item", { hasText: "临时对话三" }).click();
  await page.locator(".tree-session-item", { hasText: "置顶重要架构记录" }).click();
  assert.equal((await batchBar.locator(".tree-batch-count").textContent())?.trim(), "已选 2 项");
  await batchBar.getByRole("button", { name: "删除" }).click();

  const deleteDialog = page.locator("dialog.session-batch-delete-dialog[open]");
  await deleteDialog.waitFor();
  const warnText = await deleteDialog.locator(".session-batch-pinned-warning").textContent();
  assert.ok(warnText?.includes("1 条已置顶会话"), `Expected pinned warning in batch delete dialog, got: ${warnText}`);
  assert.equal(await deleteDialog.locator(".session-batch-preview-item").count(), 2);
  await deleteDialog.getByRole("button", { name: "永久删除 (2)" }).click();
  await deleteDialog.waitFor({ state: "hidden" });
  await batchBar.waitFor({ state: "hidden" });

  assert.equal(await page.locator(".tree-session-title", { hasText: "临时对话三" }).count(), 0);
  assert.equal(await page.locator(".tree-session-title", { hasText: "置顶重要架构记录" }).count(), 0);
  assert.equal(await page.locator(".tree-session-title", { hasText: "SQL 风险排查表格" }).count(), 1);
  assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);

  console.log("PASS: table-and-batch-sessions browser regression verified.");
} finally {
  if (browser) await browser.close();
  await service.stop();
  await rm(root, { recursive: true, force: true });
}
