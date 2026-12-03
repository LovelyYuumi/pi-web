import { h, type ComponentChild } from "preact";
import { useEffect, useId, useRef, useState } from "preact/hooks";
import type { WebPagePreviewResult, WebPreviewNode } from "@shared/types";
import { fetchWebPagePreview } from "../lib/api";
import { useLanguage, uiText } from "../lib/i18n";
import { ChevronLeftIcon, ChevronRightIcon, GlobeIcon, RefreshIcon } from "./Icons";

const UNAVAILABLE = {
  blocked: "工作台只能预览公开网页。",
  unavailable: "无法读取正文。需要登录或动态加载的页面可在浏览器中查看。",
  offline: "离线模式下无法加载网页。"
};

export function WorkbenchPagePreview({ url, active }: { url: string; active: boolean }) {
  useLanguage();
  const scope = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const [history, setHistory] = useState({ pages: [url], index: 0 });
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ request: string; revision: number; page: WebPagePreviewResult }>();
  const current = history.pages[history.index]!;
  const preview = result?.request === current && result.revision === reload ? result.page : undefined;
  const location = new URL(preview?.status === "ready" ? preview.url : current);
  const displayUrl = `${location.host}${location.pathname === "/" ? "" : location.pathname}`;

  useEffect(() => {
    const controller = new AbortController();
    const settle = (page: WebPagePreviewResult) => {
      if (!controller.signal.aborted) setResult({ request: current, revision: reload, page });
    };
    void fetchWebPagePreview(current, controller.signal).then(settle).catch(() => settle({ status: "unavailable" }));
    return () => controller.abort();
  }, [current, reload]);

  function scrollToAnchor(fragment: string): boolean {
    if (!fragment) return false;
    try {
      const target = document.getElementById(`${scope}-${decodeURIComponent(fragment.slice(1))}`);
      target?.scrollIntoView({ block: "start" });
      return Boolean(target);
    } catch {
      return false;
    }
  }

  useEffect(() => {
    if (preview?.status !== "ready" || !active) return;
    if (!scrollToAnchor(new URL(current).hash)) viewport.current?.scrollTo(0, 0);
  }, [preview, current]);

  function follow(event: MouseEvent, href: string) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const target = new URL(href);
    if (target.origin === location.origin && target.pathname === location.pathname && target.search === location.search
      && scrollToAnchor(target.hash)) {
      event.preventDefault();
      return;
    }
    event.preventDefault();
    if (href === current) return;
    setHistory(({ pages, index }) => {
      const next = [...pages.slice(0, index + 1), href].slice(-20);
      return { pages: next, index: next.length - 1 };
    });
  }

  function render(node: WebPreviewNode, key: number): ComponentChild {
    if (typeof node === "string") return node;
    const children = node.children.map(render);
    const id = node.anchor ? `${scope}-${node.anchor}` : undefined;
    if (node.tag === "a") {
      return node.href
        ? h("a", { key, id, href: node.href, target: "_blank", rel: "noopener noreferrer", onClick: (event: MouseEvent) => follow(event, node.href!) }, children)
        : h("span", { key, id }, children);
    }
    const element = h(node.tag, { key, id }, children);
    return node.tag === "table" ? h("div", { key, class: "wb-reader-table" }, element) : element;
  }

  return (
    <section class="wb-preview-view wb-page-preview" hidden={!active} aria-label={uiText("网页预览")}>
      <div class="wb-preview-bar wb-reader-toolbar">
        <div class="wb-reader-nav" role="group" aria-label={uiText("网页预览导航")}>
          <button type="button" class="btn-ghost-sm" disabled={history.index === 0} aria-label={uiText("后退")}
            onClick={() => setHistory((state) => ({ ...state, index: state.index - 1 }))}><ChevronLeftIcon /></button>
          <button type="button" class="btn-ghost-sm" disabled={history.index === history.pages.length - 1} aria-label={uiText("前进")}
            onClick={() => setHistory((state) => ({ ...state, index: state.index + 1 }))}><ChevronRightIcon /></button>
          <button type="button" class="btn-ghost-sm" aria-label={uiText("刷新网页预览")} onClick={() => setReload((version) => version + 1)}><RefreshIcon /></button>
        </div>
        <span class="wb-preview-path" data-tooltip={displayUrl}>{displayUrl}</span>
        <a class="btn-ghost-sm wb-page-original" href={current} target="_blank" rel="noopener noreferrer">
          <GlobeIcon size={13} /> <span>{uiText("在浏览器中打开")}</span>
        </a>
      </div>
      <div class="wb-preview-scroll" ref={viewport}>
        <div role="status" class={preview?.status === "ready" ? "" : "wb-page-status"}>
          {!preview ? uiText("正在读取网页正文…") : preview.status !== "ready" ? uiText(UNAVAILABLE[preview.status]) : ""}
        </div>
        {preview?.status === "ready" ? (
          <article class="wb-readable-page">
            <header class="wb-reader-heading"><h2>{preview.title}</h2></header>
            {preview.content ? <div class="wb-reader-content">{preview.content.map(render)}</div>
              : <div class="wb-readable-copy">{preview.text}</div>}
            {preview.truncated ? <p class="wb-empty-note">{uiText("仅显示开头部分，请在浏览器中查看全文。")}</p> : null}
          </article>
        ) : null}
      </div>
    </section>
  );
}
