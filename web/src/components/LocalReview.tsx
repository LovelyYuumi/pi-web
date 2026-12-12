import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { localReviewOrigin, REVIEW_WIDTHS, type ReviewResult } from "@shared/local-review";
import { apiFetch, ApiError } from "../lib/api";
import { serverText, uiText } from "../lib/i18n";
import type { LightboxImageItem } from "../lib/image-lightbox";

function issueText(row: ReviewResult) {
  if (row.failed) return uiText("页面未加载，请检查服务和地址。");
  return [
    row.empty && uiText("可能空白"),
    row.overflow && uiText("横向溢出 {0} px",row.overflow),
    row.covered && uiText("{0} 处疑似遮挡",row.covered),
    row.errors && uiText("{0} 个加载或脚本错误",row.errors),
    row.blocked && uiText("已限制 {0} 个请求",row.blocked)
  ].filter(Boolean).join(" · ");
}

function label(row: ReviewResult) {
  return row.width + " × " + row.height + " · " + uiText(row.theme === "dark" ? "深色" : "浅色");
}

export function LocalReview({ append, preview }: {
  append: (request: string) => void;
  preview: (items: LightboxImageItem[], start: number) => void;
}) {
  const [address,setAddress] = useState("");
  const [sizes,setSizes] = useState<number[]>([390,1366]);
  const [rows,setRows] = useState<ReviewResult[]>([]);
  const [error,setError] = useState("");
  const [running,setRunning] = useState(false);
  const active = useRef<AbortController>();
  useLayoutEffect(() => () => active.current?.abort(),[]);
  const origin = localReviewOrigin(address);
  const valid = origin && new URL(origin).port !== window.location.port;
  const issues = rows.filter(row => issueText(row));
  const screenshots = rows.filter(row => row.screenshot);
  function reset() { setRows([]); setError(""); }
  async function run() {
    if (!valid || !sizes.length || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    reset();
    setRunning(true);
    try {
      const response = await apiFetch<{results:ReviewResult[]}>("/api/workbench/local-review",{
        method:"POST",body:JSON.stringify({address,widths:sizes}),signal:controller.signal
      });
      if (!controller.signal.aborted) setRows(response.results);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof ApiError ? serverText(err.message) : uiText("本地验收失败，请检查连接。"));
    } finally {
      active.current = undefined;
      setRunning(false);
    }
  }

  return <details class="overview-local" onToggle={event => {
    if (!event.currentTarget.open) active.current?.abort();
  }}>
    <summary>{uiText("本地网页验收")}</summary>
    <p class="overview-caption">{uiText("仅检查可信本地站点首页。使用独立浏览器拍摄深浅两种首屏，不登录、不提交表单、不调用模型。")}</p>
    <label class="overview-search">
      <input class="clean-input" aria-label={uiText("本地站点")} placeholder="http://localhost:5173"
        autoComplete="off" spellcheck={false} disabled={running} value={address}
        onInput={e => { reset(); setAddress(e.currentTarget.value); }} />
    </label>
    {address && !valid && <p class="overview-caption" role="status">{uiText("请指定其他本地站点，例如 http://localhost:5173")}</p>}
    <div class="overview-filters" role="group" aria-label={uiText("窗口宽度")}>
      <span class="overview-caption">px</span>
      {REVIEW_WIDTHS.map(width => <button type="button" key={width} class="num" disabled={running}
        aria-pressed={sizes.includes(width)} onClick={() => {
          reset();
          setSizes(previous => previous.includes(width) ? previous.filter(w => w !== width) : [...previous,width].sort((a,b) => a-b));
        }}>{width}</button>)}
    </div>
    <button type="button" class="ui-btn ui-btn-secondary local-start" disabled={!valid || !sizes.length}
      onClick={() => running ? active.current?.abort() : void run()}>
      {running ? uiText("取消验收") : rows.length ? uiText("重新检查") : uiText("检查首屏并截图")}
    </button>
    {error && <p role="alert" class="overview-caption">{error}</p>}
    {running && <p class="overview-caption" role="status">{uiText("正在逐个检查窗口…")}</p>}
    {!!rows.length && <>
      <p role="status" class="overview-caption">{uiText("{0} 个视图 · {1} 个需复核",rows.length,issues.length)}</p>
      {rows.map(row => <button key={label(row)} class="local-result" type="button" disabled={!row.screenshot}
        onClick={() => preview(screenshots.map(item => ({src:"data:image/jpeg;base64," + item.screenshot,
          alt:label(item),title:label(item),mimeType:"image/jpeg"})),screenshots.indexOf(row))}>
        {row.screenshot && <img alt="" src={"data:image/jpeg;base64," + row.screenshot}/>}
        <span><strong>{label(row)}</strong><small data-status={issueText(row) ? "waiting_input" : "completed"}>
          {issueText(row) || uiText("首屏未发现明显异常")}</small></span>
      </button>)}
      <p class="overview-caption">{uiText("仅抽查首屏。受限请求可能影响显示，点击截图可放大。")}</p>
    </>}
    <button type="button" class="header-summary-row header-summary-link" disabled={running || !valid || !sizes.length}
      onClick={() => {
        if (!valid || !sizes.length) return;
        const summary = issues.map(row => label(row) + " · " + issueText(row)).join("\n");
        append([summary,uiText("请仅在隔离的浏览器中验收 {0}，窗口宽度为 {1} px。不要访问其他站点、已有标签页或登录状态。无法隔离时请停止并说明。\n逐项检查深浅主题、大字号、多行输入、长页面滚动和浮层遮挡。按宽度记录实际操作、截图和失败复现步骤，未测项单列。",origin,sizes.join(", "))].filter(Boolean).join("\n"));
      }}>{uiText("添加验收清单到草稿")}</button>
  </details>;
}
