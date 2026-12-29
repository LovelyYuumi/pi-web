import { relativeMarkdownImagePath, workspaceChatImagePath } from "../../../src/shared/markdown-image.js";
import { resolveGeneratedImageRef } from "../../../src/shared/generated-images.js";
import { isPublicPreviewUrlCandidate } from "../../../src/shared/public-url.js";
import { uiText, useLanguage, type Language } from "./i18n";
import { inlineFileAnswerLink, workspaceAnswerLink, type AnswerLink } from "./answer-links";
import { decodeHTMLStrict } from "entities/lib/decode.js";
import type { Token, Tokens } from "marked";
import { lexMarkdown } from "./markdown-lexer";
import type { ComponentChildren } from "preact";
import { memo } from "preact/compat";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { lexStreamingMarkdown, splitPendingMarkdownLink, type MarkdownStream } from "./markdown-stream";
import {
  analyzeTableColumns,
  serializeTableToMarkdown,
  serializeTableToTsv,
  shouldWrapTableInlineCode,
  type TableLayoutMetrics
} from "./markdown-table";
import { AlertIcon, FileTextIcon, InfoIcon, PinIcon, SparklesIcon, WarningIcon } from "../components/Icons";
import { Dialog } from "../components/ui/Dialog";

const IS_BROWSER = typeof window !== "undefined" && typeof document !== "undefined";
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const MARKDOWN_HEADINGS = ["h1", "h2", "h3", "h4", "h5", "h6"] as const;
// The Node renderer is synchronous once imported. Browsers enhance eligible fences on demand.
let highlighter = import.meta.env.SSR ? await import("./markdown-highlight") : undefined;

const LANG_ALIASES: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  sh: "bash",
  zsh: "bash",
  shell: "bash",
  yml: "yaml",
  py: "python",
  rs: "rust",
  md: "markdown",
  html: "xml",
  svg: "xml"
};

const CALLOUT_LABELS: Record<string, { kind: string; title: string; icon: typeof InfoIcon }> = {
  NOTE: { kind: "note", title: "说明", icon: InfoIcon },
  TIP: { kind: "tip", title: "技巧", icon: SparklesIcon },
  IMPORTANT: { kind: "important", title: "重要", icon: PinIcon },
  WARNING: { kind: "warning", title: "注意", icon: WarningIcon },
  CAUTION: { kind: "caution", title: "警告", icon: AlertIcon }
};

function codeLanguage(rawLang?: string) {
  const name = (rawLang || "").trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z0-9_+#-]/g, "") || "";
  return { displayLang: name || "text", canonicalLang: LANG_ALIASES[name] || name };
}

function canHighlight(code: string, language: string) {
  return Boolean(code && language && language !== "text" && language !== "plaintext" && code.length <= 16_000);
}

function MarkdownScroller({ table = false, children }: { table?: boolean; children: ComponentChildren }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState({ start: false, end: false });

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const update = () => {
      const offset = Math.abs(node.scrollLeft);
      const start = offset > 1;
      const end = node.scrollWidth - node.clientWidth - offset > 1;
      setHidden(previous => previous.start === start && previous.end === end ? previous : { start, end });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
    node.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", update);
    };
  }, []);

  const focusable = table || hidden.start || hidden.end;
  return <div class={table ? "md-scroll-frame md-table-frame" : "md-scroll-frame"}
    data-overflow-start={hidden.start || undefined} data-overflow-end={hidden.end || undefined}>
    <div ref={viewport} class={table ? "md-table-wrap" : "md-code-scroll"}
      tabIndex={focusable ? 0 : undefined} role={focusable ? "region" : undefined}
      aria-label={focusable ? uiText(table ? "数据表格" : "代码块") : undefined}>
      {children}
    </div>
  </div>;
}

const MAX_INLINE_TABLE_BREAKOUT_PX = 1440;
const MIN_BREAKOUT_GAIN_PX = 96;

function hasHorizontalClipAncestor(host: HTMLElement, stopAt: HTMLElement): boolean {
  let cur = host.parentElement;
  while (cur && cur !== stopAt) {
    const ovx = getComputedStyle(cur).overflowX;
    if (ovx === "hidden" || ovx === "clip" || ovx === "scroll" || ovx === "auto") {
      return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function renderMarkdownTableElement(
  t: Tokens.Table,
  key: string,
  options: MarkdownRenderOptions,
  live: boolean,
  metrics: TableLayoutMetrics,
  inModal: boolean
): ComponentChildren {
  const aligns = Array.isArray(t.align) ? t.align : [];
  const minWidth = inModal ? metrics.modalMinTableWidthPx : metrics.minTableWidthPx;
  const balanced = metrics.columns.length > 1;
  return (
    <table
      class={balanced ? "md-table-balanced" : undefined}
      style={minWidth > 0 ? { minInlineSize: `${minWidth}px` } : undefined}
    >
      {balanced ? (
        <colgroup>
          {metrics.columns.map((col, ci) => (
            <col key={`${key}-col-${ci}`} style={{ width: `${col.widthPercent}%` }} />
          ))}
        </colgroup>
      ) : null}
      <thead>
        <tr>
          {t.header.map((cell, ci) => {
            const align = aligns[ci];
            const compactHeader = metrics.columns[ci]?.compactHeader;
            return (
              <th
                key={`${key}-th-${ci}`}
                scope="col"
                class={compactHeader ? "is-nowrap" : undefined}
                style={align ? { textAlign: align } : undefined}
              >
                {renderInline(cell.tokens, `${key}-th-${ci}`, options)}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {t.rows.map((row, ri) => (
          <tr key={`${key}-tr-${ri}`}>
            {row.map((cell, ci) => {
              const align = aligns[ci];
              return (
                <td
                  key={`${key}-td-${ri}-${ci}`}
                  style={align ? { textAlign: align } : undefined}
                >
                  {renderBlockInline(
                    cell.tokens,
                    `${key}-td-${ri}-${ci}`,
                    options,
                    live && ri === t.rows.length - 1 && ci === row.length - 1
                  )}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface TableBreakoutGeometry {
  canBreakout: boolean;
  widthPx: number;
  shiftPx: number;
}

const MdTableBlockInteractive = memo(function MdTableBlockInteractive({
  table,
  metrics,
  inlineTable,
  renderModalTable
}: {
  table: Tokens.Table;
  metrics: TableLayoutMetrics;
  inlineTable: ComponentChildren;
  renderModalTable: () => ComponentChildren;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number>();
  const [wide, setWide] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [copied, setCopied] = useState<"" | "md" | "tsv">("");
  const [hidden, setHidden] = useState({ start: false, end: false });
  const [breakout, setBreakout] = useState<TableBreakoutGeometry>({
    canBreakout: false,
    widthPx: 0,
    shiftPx: 0
  });

  useEffect(() => () => {
    if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
  }, []);

  useLayoutEffect(() => {
    const host = hostRef.current;
    const viewport = viewportRef.current;
    if (!host || !viewport) return;

    const scrollContainer = host.closest<HTMLElement>(".feed-scroll, .wb-md-preview");

    const updateOverflow = () => {
      const offset = Math.abs(viewport.scrollLeft);
      const start = offset > 1;
      const end = viewport.scrollWidth - viewport.clientWidth - offset > 1;
      setHidden((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };

    const updateBreakout = () => {
      if (!scrollContainer || hasHorizontalClipAncestor(host, scrollContainer)) {
        setBreakout((prev) => (prev.canBreakout ? { canBreakout: false, widthPx: 0, shiftPx: 0 } : prev));
        return;
      }
      const cRect = scrollContainer.getBoundingClientRect();
      const cs = getComputedStyle(scrollContainer);
      const padLeft = parseFloat(cs.paddingLeft) || 0;
      const padRight = parseFloat(cs.paddingRight) || 0;
      const contentLeft = cRect.left + padLeft;
      const contentWidth = Math.max(0, scrollContainer.clientWidth - padLeft - padRight);
      const hRect = host.getBoundingClientRect();
      const targetWidth = Math.floor(Math.min(contentWidth, MAX_INLINE_TABLE_BREAKOUT_PX));
      const gain = targetWidth - hRect.width;
      if (gain < MIN_BREAKOUT_GAIN_PX || targetWidth <= 0) {
        setBreakout((prev) => (prev.canBreakout ? { canBreakout: false, widthPx: 0, shiftPx: 0 } : prev));
        return;
      }
      const targetLeft = contentLeft + Math.max(0, (contentWidth - targetWidth) / 2);
      const shiftPx = Math.round(targetLeft - hRect.left);
      setBreakout((prev) => (
        prev.canBreakout && prev.widthPx === targetWidth && prev.shiftPx === shiftPx
          ? prev
          : { canBreakout: true, widthPx: targetWidth, shiftPx }
      ));
    };

    const updateAll = () => {
      updateBreakout();
      updateOverflow();
    };

    updateAll();
    const observer = new ResizeObserver(updateAll);
    observer.observe(host);
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    if (scrollContainer) observer.observe(scrollContainer);
    viewport.addEventListener("scroll", updateOverflow, { passive: true });
    window.addEventListener("resize", updateAll, { passive: true });
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", updateOverflow);
      window.removeEventListener("resize", updateAll);
    };
  }, [metrics.colCount, metrics.rowCount, metrics.minTableWidthPx]);

  useEffect(() => {
    if (wide && !breakout.canBreakout) {
      setWide(false);
    }
  }, [wide, breakout.canBreakout]);

  const copyPayload = async (kind: "md" | "tsv") => {
    try {
      const text = kind === "md" ? serializeTableToMarkdown(table) : serializeTableToTsv(table);
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(""), 1600);
    } catch {
      // Ignore clipboard failures in restricted environments.
    }
  };

  const activeWide = wide && breakout.canBreakout;
  const overflows = hidden.start || hidden.end;
  const blockStyle = activeWide
    ? ({
        "--md-table-wide-w": `${breakout.widthPx}px`,
        "--md-table-wide-shift": `${breakout.shiftPx}px`
      } as Record<string, string>)
    : undefined;

  return (
    <div ref={hostRef} class="md-table-host">
      <div
        class={`md-table-block${activeWide ? " is-wide" : ""}${overflows ? " is-overflowing" : ""}`}
        style={blockStyle}
      >
        <div class="md-table-header">
          <div class="md-table-meta">
            <span class="md-table-stats mono">
              {uiText("{0} 列 · {1} 行", metrics.colCount, metrics.rowCount)}
            </span>
            {overflows ? (
              <span class="md-table-scroll-hint">{uiText("可左右滑动")}</span>
            ) : null}
          </div>
          <div class="md-code-actions md-table-actions">
            {breakout.canBreakout || activeWide ? (
              <button
                type="button"
                class={`md-code-btn${activeWide ? " is-active" : ""}`}
                onClick={() => setWide((v) => !v)}
                aria-pressed={activeWide}
                data-tooltip={activeWide ? uiText("还原正文宽度") : uiText("页内宽屏展开表格")}
              >
                {activeWide ? uiText("收起") : uiText("宽屏")}
              </button>
            ) : null}
            <button
              type="button"
              class="md-code-btn"
              onClick={() => setModalOpen(true)}
              data-tooltip={uiText("全屏弹窗查看表格")}
            >
              {uiText("全屏")}
            </button>
            <button
              type="button"
              class="md-code-btn"
              onClick={() => void copyPayload("md")}
              data-tooltip={uiText("复制 Markdown 表格")}
            >
              {copied === "md" ? uiText("已复制") : uiText("复制")}
            </button>
          </div>
        </div>
        <div
          class="md-scroll-frame md-table-frame"
          data-overflow-start={hidden.start || undefined}
          data-overflow-end={hidden.end || undefined}
        >
          <div
            ref={viewportRef}
            class="md-table-wrap"
            tabIndex={0}
            role="region"
            aria-label={uiText("数据表格")}
          >
            {inlineTable}
          </div>
        </div>
      </div>

      {modalOpen ? (
        <Dialog
          open={modalOpen}
          onClose={() => setModalOpen(false)}
          size="xl"
          className="md-table-dialog"
          title={uiText("表格查看")}
          description={uiText("共 {0} 列 · {1} 行", metrics.colCount, metrics.rowCount)}
          footer={
            <>
              <span class="md-table-dialog-hint">{uiText("按 Esc 关闭")}</span>
              <span class="spacer" />
              <button
                type="button"
                class="ui-btn ui-btn-ghost ui-btn-sm"
                onClick={() => void copyPayload("tsv")}
              >
                {copied === "tsv" ? uiText("已复制表格") : uiText("复制为表格 (TSV)")}
              </button>
              <button
                type="button"
                class="ui-btn ui-btn-secondary ui-btn-sm"
                onClick={() => void copyPayload("md")}
              >
                {copied === "md" ? uiText("已复制 Markdown") : uiText("复制 Markdown")}
              </button>
            </>
          }
        >
          <div class="md-table-dialog-scroll turn-markdown" tabIndex={0} role="region" aria-label={uiText("全屏数据表格")}>
            {renderModalTable()}
          </div>
        </Dialog>
      ) : null}
    </div>
  );
});

const STREAM_HIGHLIGHT_INTERVAL_MS = 260;

const MdCodeBlockInteractive = memo(function MdCodeBlockInteractive({
  lang,
  code,
  streaming = false
}: {
  lang?: string;
  code: string;
  streaming?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [softWrap, setSoftWrap] = useState(false);
  const [previewMd, setPreviewMd] = useState(false);

  const { displayLang, canonicalLang } = codeLanguage(lang);
  const eligible = canHighlight(code, canonicalLang);
  const [ready, setReady] = useState(Boolean(highlighter));
  const [throttledCode, setThrottledCode] = useState(code);
  const lastHighlightAtRef = useRef(0);

  useEffect(() => {
    if (!eligible || ready) return;
    let mounted = true;
    void import("./markdown-highlight").then((module) => {
      highlighter = module;
      if (mounted) setReady(true);
    }).catch(() => { /* The plain source and code actions stay usable offline. */ });
    return () => { mounted = false; };
  }, [eligible, ready]);

  // Throttle syntax highlighting on actively growing code fences so 200-line streaming blocks
  // don't re-run full lowlight parsing on every single token delta (O(N^2) -> O(N)).
  useEffect(() => {
    if (!streaming || !eligible || code.length <= 200) {
      lastHighlightAtRef.current = Date.now();
      setThrottledCode(code);
      return;
    }
    const now = Date.now();
    const elapsed = now - lastHighlightAtRef.current;
    if (elapsed >= STREAM_HIGHLIGHT_INTERVAL_MS) {
      lastHighlightAtRef.current = now;
      setThrottledCode(code);
      return;
    }
    const timer = window.setTimeout(() => {
      lastHighlightAtRef.current = Date.now();
      setThrottledCode(code);
    }, STREAM_HIGHLIGHT_INTERVAL_MS - elapsed);
    return () => window.clearTimeout(timer);
  }, [code, streaming, eligible]);

  const content = useMemo(() => {
    if (!ready || !eligible || !highlighter) return code;
    if (!streaming || throttledCode === code) {
      return highlighter.highlightCode(code, canonicalLang);
    }
    // Render already-highlighted prefix + live unhighlighted tail so new tokens appear immediately
    // with zero frame lag while waiting for the next throttled highlight pass.
    if (code.startsWith(throttledCode) && throttledCode.length > 0) {
      return (
        <>
          {highlighter.highlightCode(throttledCode, canonicalLang)}
          {code.slice(throttledCode.length)}
        </>
      );
    }
    return code;
  }, [code, throttledCode, canonicalLang, eligible, ready, streaming]);
  const isMarkdownFence = canonicalLang === "markdown";

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div class="md-code-block">
      <div class="md-code-header">
        <span class="md-code-lang mono">{displayLang}</span>
        <div class="md-code-actions">
          {isMarkdownFence ? (
            <button
              type="button"
              class={`md-code-btn ${previewMd ? "is-active" : ""}`}
              onClick={() => setPreviewMd((v) => !v)}
              data-tooltip={previewMd ? uiText("切回 Markdown 源码") : uiText("渲染为富文本排版预览")}
            >
              {previewMd ? uiText("源码") : uiText("预览排版")}
            </button>
          ) : null}
          {!previewMd ? (
            <button
              type="button"
              class={`md-code-btn ${softWrap ? "is-active" : ""}`}
              onClick={() => setSoftWrap((v) => !v)}
              aria-label={uiText("自动换行")}
              aria-pressed={softWrap}
              data-tooltip={softWrap ? uiText("切回横向滚动") : uiText("自动换行")}
            >
              {softWrap ? uiText("横向") : uiText("换行")}
            </button>
          ) : null}
          <button
            type="button"
            class="md-code-btn"
            onClick={() => void copyCode()}
            data-tooltip={uiText("复制代码")}
          >
            {copied ? uiText("已复制") : uiText("复制")}
          </button>
        </div>
      </div>

      {previewMd ? (
        <div class="md-code-md-preview">
          <SafeMarkdown text={code} nested />
        </div>
      ) : (
        <MarkdownScroller>
          <pre class={softWrap ? "is-wrap" : undefined}>
            <code class={canonicalLang ? `hljs language-${canonicalLang}` : undefined}>
              {content}
            </code>
          </pre>
        </MarkdownScroller>
      )}
    </div>
  );
});

function MdCodeBlock({ lang, code, streaming = false }: { lang?: string; code: string; streaming?: boolean }) {
  if (!IS_BROWSER) {
    const { displayLang, canonicalLang } = codeLanguage(lang);
    const content = highlighter && canHighlight(code, canonicalLang) ? highlighter.highlightCode(code, canonicalLang) : code;
    return (
      <div class="md-code-block">
        <div class="md-code-header">
          <span class="md-code-lang mono">{displayLang}</span>
        </div>
        <pre>
          <code class={canonicalLang ? `hljs language-${canonicalLang}` : undefined}>
            {content}
          </code>
        </pre>
      </div>
    );
  }
  return <MdCodeBlockInteractive lang={lang} code={code} streaming={streaming} />;
}

export function isSafeHref(rawHref: string | undefined | null): string | null {
  if (!rawHref) return null;
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  // Disallow protocol-relative //evil.com and control chars
  if (trimmed.startsWith("//") || /[\u0000-\u001f]/.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith("#")) return trimmed;
  try {
    const parsed = new URL(trimmed, "http://127.0.0.1");
    if (!SAFE_PROTOCOLS.has(parsed.protocol)) {
      return null;
    }
    // Reject relative URLs unless explicitly http(s)/mailto
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

interface MarkdownImageSource {
  projectId: string;
  folderId: string;
  relPath: string;
}

export interface GeneratedImageRenderContext {
  allowedPaths: ReadonlySet<string>;
  renderImage: (path: string, alt: string, key: string, block: boolean) => ComponentChildren;
}

export interface WorkspaceImageRenderContext {
  resolvePath?: (href: string) => string | null;
  renderImage: (path: string, alt: string, key: string, block: boolean) => ComponentChildren;
}

function imageToken(token: Token): token is Tokens.Image | Tokens.Link {
  return token.type === "image" ||
    (token.type === "link" && !(token as Tokens.Link).tokens.some(child => child.type === "image"));
}

/**
 * Extracts deduplicated workspace-relative raster image references from Markdown using
 * `marked.lexer` so Lightbox galleries match `SafeMarkdown` exactly (including reference-style
 * images while skipping fenced/indented code blocks and inline code spans).
 */
export function extractMarkdownWorkspaceImages(
  markdown: string,
  excludedPaths?: ReadonlySet<string>,
  resolvePath = workspaceChatImagePath
): Array<{ path: string; alt: string }> {
  if (!markdown || !markdown.includes("[")) return [];
  const out: Array<{ path: string; alt: string }> = [];
  const seen = new Set<string>();

  const walk = (tokens: Token[] | undefined): void => {
    if (!tokens || out.length >= 32) return;
    for (const tok of tokens) {
      if (out.length >= 32) return;
      if (tok.type === "code" || tok.type === "codespan" || tok.type === "html") continue;
      if (imageToken(tok)) {
        const resolved = resolvePath(tok.href);
        if (resolved && !excludedPaths?.has(resolved) && !seen.has(resolved)) {
          seen.add(resolved);
          out.push({ path: resolved, alt: (tok.text || "").trim() });
        }
        continue;
      }
      if ("tokens" in tok && Array.isArray(tok.tokens)) {
        walk(tok.tokens);
      }
      if (tok.type === "list") {
        for (const item of (tok as Tokens.List).items) {
          walk(item.tokens);
        }
      } else if (tok.type === "table") {
        const table = tok as Tokens.Table;
        for (const cell of table.header) walk(cell.tokens);
        for (const row of table.rows) {
          for (const cell of row) walk(cell.tokens);
        }
      }
    }
  };

  walk(lexMarkdown(markdown));
  return out;
}

type MarkdownRenderOptions = Pick<
  MarkdownProps,
  "onOpenLink" | "imageSource" | "generatedImages" | "workspaceImages"
> & {
  inTable?: boolean;
};

function imageAlt(alt: string, key?: string) {
  return <span key={key} class="md-img-alt">{uiText("[图片: ")}{alt || uiText("图片预览")}]</span>;
}

function MarkdownPreviewImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return imageAlt(alt);
  return <img
    src={src}
    alt={alt}
    loading="lazy"
    decoding="async"
    referrerPolicy="no-referrer"
    style={{ maxInlineSize: "100%", blockSize: "auto" }}
    onError={() => setFailed(true)}
  />;
}

function isReaderPreviewableUrl(href: string): boolean {
  return isPublicPreviewUrlCandidate(href);
}

function renderInline(tokens: Token[] | undefined, keyPrefix: string, options: MarkdownRenderOptions): ComponentChildren {
  if (!tokens || tokens.length === 0) return null;
  const { onOpenLink, imageSource } = options;
  return tokens.map((tok, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (tok.type) {
      case "text": {
        const t = tok as Tokens.Text;
        return t.tokens ? renderInline(t.tokens, key, options) : decodeHTMLStrict(t.text);
      }
      case "escape":
        return (tok as Tokens.Escape).text;
      case "strong":
        return <strong key={key}>{renderInline((tok as Tokens.Strong).tokens, key, options)}</strong>;
      case "em":
        return <em key={key}>{renderInline((tok as Tokens.Em).tokens, key, options)}</em>;
      case "del":
        return <del key={key}>{renderInline((tok as Tokens.Del).tokens, key, options)}</del>;
      case "codespan": {
        const text = (tok as Tokens.Codespan).text;
        const file = onOpenLink && inlineFileAnswerLink(text);
        const wrappable = Boolean(options.inTable && shouldWrapTableInlineCode(text));
        const code = <code key={key} class={wrappable ? "md-inline-code is-wrappable" : "md-inline-code"}>{text}</code>;
        return file ? (
          <button
            key={key}
            type="button"
            class={wrappable ? "md-workbench-link is-wrappable" : "md-workbench-link"}
            onClick={() => onOpenLink?.(file)}
          >
            {code}
          </button>
        ) : code;
      }
      case "br":
        return <br key={key} />;
      case "link": {
        const link = tok as Tokens.Link;
        if (options.workspaceImages && imageToken(link)) {
          const path = (options.workspaceImages.resolvePath ?? workspaceChatImagePath)(link.href);
          if (path) return options.workspaceImages.renderImage(path, link.text, key, false);
        }
        const children = renderInline(link.tokens, key, { imageSource });
        const href = decodeHTMLStrict(link.href);
        const file = onOpenLink && workspaceAnswerLink(href);
        if (file) {
          return <button key={key} type="button" class="md-workbench-link" onClick={() => onOpenLink?.(file)}>
            {children}
          </button>;
        }
        const safe = isSafeHref(href);
        if (!safe) {
          return (
            <span key={key} data-tooltip={uiText("已屏蔽不安全链接")}>
              {children}
            </span>
          );
        }
        const readerPreviewable = Boolean(onOpenLink && isReaderPreviewableUrl(safe));
        if (!readerPreviewable) {
          return (
            <a key={key} href={safe} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          );
        }
        return (
          <span key={key} class="md-ext-link-group">
            <a href={safe} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
            <button
              type="button"
              class="md-link-reader-btn"
              title={uiText("在工作台阅读器中预览")}
              aria-label={uiText("在工作台阅读器中预览")}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onOpenLink?.({ type: "page", url: safe, label: decodeHTMLStrict(link.text) });
              }}
            >
              <FileTextIcon size={12} />
            </button>
          </span>
        );
      }
      case "image": {
        const img = tok as Tokens.Image;
        if (options.generatedImages) {
          const resolved = resolveGeneratedImageRef(img.href, options.generatedImages.allowedPaths);
          if (resolved) {
            return options.generatedImages.renderImage(resolved, img.text, key, false);
          }
        }
        if (options.workspaceImages) {
          const resolved = (options.workspaceImages.resolvePath ?? workspaceChatImagePath)(img.href);
          if (resolved) {
            return options.workspaceImages.renderImage(resolved, img.text, key, false);
          }
        }
        if (!imageSource || !relativeMarkdownImagePath(img.href)) return imageAlt(img.text, key);
        const { projectId, folderId, relPath } = imageSource;
        const query = new URLSearchParams({ folderId, relPath, href: img.href });
        const src = `/api/projects/${encodeURIComponent(projectId)}/markdown-image?${query}`;
        return <MarkdownPreviewImage key={`${key}:${src}`} src={src} alt={img.text} />;
      }
      case "html":
        // Render only a plain line break as a fixed VDOM node, never attributes or arbitrary HTML.
        if (/^<br[ \t]*\/?>$/i.test(tok.raw)) return <br key={key} />;
        return (tok as Tokens.HTML).raw;
      default:
        return "raw" in tok && typeof tok.raw === "string" ? tok.raw : null;
    }
  });
}

function tryExtractCallout(bq: Tokens.Blockquote): {
  kind: string;
  title: string;
  icon: typeof InfoIcon;
  restTokens: Token[];
} | null {
  if (!bq.tokens || bq.tokens.length === 0) return null;
  const first = bq.tokens[0];
  if (!first || first.type !== "paragraph") return null;
  const p = first as Tokens.Paragraph;
  // Keep the original inline tokens so references resolved elsewhere in
  // the document survive removing the alert marker.
  const marker = p.tokens[0];
  if (marker?.type !== "text") return null;
  const m = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?=\s|$)[ \t]*/i.exec(p.text);
  if (!m) return null;
  const meta = CALLOUT_LABELS[m[1]!.toUpperCase()];
  if (!meta) return null;
  const restTokens = bq.tokens.slice(1);
  const tokens = p.tokens.slice(1);
  const remaining = marker.raw.slice(m[0].length);
  if (remaining) tokens.unshift({ ...marker, raw: remaining, text: remaining });
  else if (tokens[0]?.type === "br") tokens.shift();
  if (tokens.length) restTokens.unshift({ ...p, tokens });
  return {
    ...meta,
    restTokens
  };
}

function renderBlockInline(tokens: Token[], key: string, options: MarkdownRenderOptions, streaming: boolean) {
  const pending = streaming ? splitPendingMarkdownLink(tokens) : undefined;
  return <>
    {renderInline(pending?.tokens ?? tokens, key, options)}
    {pending ? <span class="md-streaming-tail">{decodeHTMLStrict(pending.label)}</span> : null}
  </>;
}

function renderBlocks(tokens: Token[], keyPrefix: string, options: MarkdownRenderOptions, startIndex = 0, streaming = false): ComponentChildren[] {
  const lastBlockIndex = tokens.length - 1;
  return tokens.map((tok, i) => {
    const key = `${keyPrefix}-${startIndex + i}`;
    const live = streaming && i === lastBlockIndex;
    switch (tok.type) {
      case "space":
        return null;
      case "heading": {
        const h = tok as Tokens.Heading;
        const Heading = MARKDOWN_HEADINGS[h.depth - 1] ?? "h6";
        return <Heading key={key}>{renderBlockInline(h.tokens, key, options, live)}</Heading>;
      }
      case "paragraph": {
        const { tokens } = tok as Tokens.Paragraph;
        if ((options.generatedImages || options.workspaceImages) && tokens.length > 0) {
          const blockImages: Array<{ kind: "generated" | "workspace"; path: string; alt: string; idx: number }> = [];
          let onlyRenderableImages = true;
          for (let j = 0; j < tokens.length; j++) {
            const sub = tokens[j]!;
            if (sub.type === "br") continue;
            if (sub.type === "text" && !(sub as Tokens.Text).text.trim()) continue;
            if (imageToken(sub)) {
              const img = sub;
              const resolvedGen = options.generatedImages && sub.type === "image"
                ? resolveGeneratedImageRef(img.href, options.generatedImages.allowedPaths)
                : null;
              if (resolvedGen) {
                blockImages.push({ kind: "generated", path: resolvedGen, alt: img.text, idx: j });
                continue;
              }
              const resolvedWs = options.workspaceImages
                ? (options.workspaceImages.resolvePath ?? workspaceChatImagePath)(img.href) : null;
              if (resolvedWs) {
                blockImages.push({ kind: "workspace", path: resolvedWs, alt: img.text, idx: j });
                continue;
              }
            }
            onlyRenderableImages = false;
            break;
          }
          if (onlyRenderableImages && blockImages.length > 0) {
            return (
              <div
                key={key}
                class={`generated-images is-inline${blockImages.length === 1 ? " is-single" : ""}`}
              >
                {blockImages.map((item) =>
                  item.kind === "generated"
                    ? options.generatedImages!.renderImage(item.path, item.alt, `${key}-gi-${item.idx}`, true)
                    : options.workspaceImages!.renderImage(item.path, item.alt, `${key}-wi-${item.idx}`, true)
                )}
              </div>
            );
          }
        }
        const emphasisLine = tokens.length === 1 && tokens[0]?.type === "strong";
        return <p key={key} class={emphasisLine ? "md-emphasis-line" : undefined}>
          {renderBlockInline(tokens, key, options, live)}
        </p>;
      }
      case "code": {
        const c = tok as Tokens.Code;
        return <MdCodeBlock key={key} lang={c.lang} code={c.text} streaming={live} />;
      }
      case "blockquote": {
        const bq = tok as Tokens.Blockquote;
        const callout = tryExtractCallout(bq);
        if (callout) {
          const Icon = callout.icon;
          return (
            <aside key={key} class={`md-callout is-${callout.kind}`}>
              <div class="md-callout-title"><Icon size={14} />{uiText(callout.title)}</div>
              <div class="md-callout-body">{renderBlocks(callout.restTokens, key, options, 0, live)}</div>
            </aside>
          );
        }
        return <blockquote key={key}>{renderBlocks(bq.tokens, key, options, 0, live)}</blockquote>;
      }
      case "list": {
        const l = tok as Tokens.List;
        const hasTasks = l.items.some((it) => it.task);
        const items = l.items.map((item, j) => (
          <li key={`${key}-li-${j}`} class={item.task ? "md-task-item" : undefined}>
            {item.task ? <input type="checkbox" checked={Boolean(item.checked)} disabled /> : null}
            <div class="md-li-body">{renderBlocks(item.tokens, `${key}-li-${j}`, options, 0, live && j === l.items.length - 1)}</div>
          </li>
        ));
        return l.ordered ? (
          <ol key={key} start={typeof l.start === "number" ? l.start : 1}>
            {items}
          </ol>
        ) : (
          <ul key={key} class={hasTasks ? "md-task-list" : undefined}>
            {items}
          </ul>
        );
      }
      case "table": {
        const t = tok as Tokens.Table;
        const metrics = analyzeTableColumns(t);
        const tableOptions: MarkdownRenderOptions = options.inTable ? options : { ...options, inTable: true };
        const buildTable = (inModal: boolean) => renderMarkdownTableElement(t, key, tableOptions, live && !inModal, metrics, inModal);
        if (!IS_BROWSER) {
          return (
            <div key={key} class="md-table-wrap" tabIndex={0} role="region" aria-label={uiText("数据表格")}>
              {buildTable(false)}
            </div>
          );
        }
        return (
          <MdTableBlockInteractive
            key={key}
            table={t}
            metrics={metrics}
            inlineTable={buildTable(false)}
            renderModalTable={() => buildTable(true)}
          />
        );
      }
      case "hr":
        return <hr key={key} />;
      case "html":
        // Untrusted raw HTML rendered purely as literal text
        return <pre key={key} class="md-raw-html">{(tok as Tokens.HTML).raw}</pre>;
      case "text": {
        const tx = tok as Tokens.Text;
        return tx.tokens ? <span key={key}>{renderBlockInline(tx.tokens, key, options, live)}</span> : <span key={key}>{tx.text}</span>;
      }
      default:
        return "raw" in tok && typeof tok.raw === "string" ? <p key={key}>{tok.raw}</p> : null;
    }
  });
}

interface MarkdownProps {
  text: string;
  nested?: boolean;
  streaming?: boolean;
  onOpenLink?: (link: AnswerLink) => void;
  imageSource?: MarkdownImageSource;
  generatedImages?: GeneratedImageRenderContext;
  workspaceImages?: WorkspaceImageRenderContext;
}

/**
 * Render untrusted Markdown safely into Preact VDOM via `marked.lexer` + `lowlight` HAST.
 * Zero `innerHTML` / `dangerouslySetInnerHTML`. Only attribute-free inline breaks become fixed br nodes. All other HTML stays literal.
 */
function renderMarkdown({ text, nested = false, streaming = false, ...options }: MarkdownProps) {
  if (!text) return null;
  const tokens = lexMarkdown(text);
  return <div class={nested ? "turn-markdown is-nested" : "turn-markdown turn-answer"}>
    {renderBlocks(tokens, "md", options, 0, streaming)}
  </div>;
}

interface RenderedStream extends MarkdownRenderOptions {
  parsed: MarkdownStream;
  blocks: ComponentChildren[];
  language: Language;
}

const MIN_STREAM_CACHE_LENGTH = 512;

export const SafeMarkdown = IS_BROWSER ? memo(function SafeMarkdown(props: MarkdownProps) {
  const language = useLanguage();
  const cache = useRef<RenderedStream>();
  const previous = cache.current;
  const { text, streaming, nested, onOpenLink, imageSource, generatedImages, workspaceImages } = props;
  if ((!streaming && !previous) || text.length < MIN_STREAM_CACHE_LENGTH) {
    cache.current = undefined;
    return renderMarkdown(props);
  }

  const parsed = lexStreamingMarkdown(text, previous?.parsed);
  const reusable = previous?.language === language && previous.onOpenLink === onOpenLink &&
    previous.imageSource === imageSource && previous.generatedImages === generatedImages &&
    previous.workspaceImages === workspaceImages ? previous : undefined;
  const reusedCount = reusable ? (reusable.parsed === parsed
    ? (streaming ? parsed.tokens.length : parsed.stableCount)
    : parsed.reusedCount) : 0;
  const tail = renderBlocks(parsed.tokens.slice(reusedCount), "md", props, reusedCount, streaming);
  const blocks = reusable ? reusable.blocks.slice(0, reusedCount).concat(tail) : tail;
  cache.current = streaming ? { parsed, blocks, language, onOpenLink, imageSource, generatedImages, workspaceImages } : undefined;
  return <div class={nested ? "turn-markdown is-nested" : "turn-markdown turn-answer"}>{blocks}</div>;
}) : renderMarkdown;
