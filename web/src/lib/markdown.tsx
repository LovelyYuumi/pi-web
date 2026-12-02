import { common, createLowlight } from "lowlight";
import { marked, type Token, type Tokens } from "marked";
import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";

const IS_BROWSER = typeof window !== "undefined" && typeof document !== "undefined";
const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const lowlight = createLowlight(common);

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

const CALLOUT_LABELS: Record<string, { kind: string; title: string }> = {
  NOTE: { kind: "note", title: "说明" },
  TIP: { kind: "tip", title: "技巧" },
  IMPORTANT: { kind: "important", title: "重要" },
  WARNING: { kind: "warning", title: "注意" },
  CAUTION: { kind: "caution", title: "警告" }
};

interface HastText {
  type: "text";
  value: string;
}

interface HastElement {
  type: "element";
  tagName: string;
  properties?: { className?: string[] };
  children?: HastNode[];
}

type HastNode = HastText | HastElement | { type: string; value?: string; children?: HastNode[] };

function hastToVNode(nodes: HastNode[] | undefined, keyPrefix: string): ComponentChildren {
  if (!nodes || nodes.length === 0) return null;
  return nodes.map((node, i) => {
    const key = `${keyPrefix}-${i}`;
    if (node.type === "text") {
      return (node as HastText).value;
    }
    if (node.type === "element") {
      const el = node as HastElement;
      const classes = Array.isArray(el.properties?.className)
        ? el.properties!.className.filter((c) => typeof c === "string" && /^hljs-[a-z0-9_-]+$/i.test(c)).join(" ")
        : "";
      return (
        <span key={key} class={classes || undefined}>
          {hastToVNode(el.children, key)}
        </span>
      );
    }
    return "children" in node && Array.isArray(node.children) ? hastToVNode(node.children, key) : null;
  });
}

function highlightCodeToVNode(code: string, rawLang?: string): {
  displayLang: string;
  canonicalLang: string;
  content: ComponentChildren;
} {
  const cleaned = (rawLang || "")
    .trim()
    .split(/\s+/)[0]
    ?.toLowerCase()
    .replace(/[^a-z0-9_+#-]/g, "") || "";
  const canonicalLang = LANG_ALIASES[cleaned] || cleaned;
  const displayLang = cleaned || "text";

  if (canonicalLang && code.length <= 16_000 && lowlight.registered(canonicalLang)) {
    try {
      const root = lowlight.highlight(canonicalLang, code);
      return {
        displayLang,
        canonicalLang,
        content: hastToVNode(root.children as HastNode[], "hl")
      };
    } catch {
      // Fallback to plain code text
    }
  }
  return {
    displayLang,
    canonicalLang,
    content: code
  };
}

function MdCodeBlockInteractive({ lang, code }: { lang?: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const [softWrap, setSoftWrap] = useState(false);
  const [previewMd, setPreviewMd] = useState(false);

  const { displayLang, canonicalLang, content } = highlightCodeToVNode(code, lang);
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
              title={previewMd ? "切回 Markdown 源码" : "渲染为富文本排版预览"}
            >
              {previewMd ? "源码" : "预览排版"}
            </button>
          ) : null}
          {!previewMd ? (
            <button
              type="button"
              class={`md-code-btn ${softWrap ? "is-active" : ""}`}
              onClick={() => setSoftWrap((v) => !v)}
              title={softWrap ? "切回横向滚动" : "自动换行"}
            >
              {softWrap ? "横向" : "换行"}
            </button>
          ) : null}
          <button
            type="button"
            class="md-code-btn"
            onClick={() => void copyCode()}
            title="复制代码"
          >
            {copied ? "已复制" : "复制"}
          </button>
        </div>
      </div>

      {previewMd ? (
        <div class="md-code-md-preview">
          <SafeMarkdown text={code} nested />
        </div>
      ) : (
        <pre class={softWrap ? "is-wrap" : undefined}>
          <code class={canonicalLang ? `hljs language-${canonicalLang}` : undefined}>
            {content}
          </code>
        </pre>
      )}
    </div>
  );
}

function MdCodeBlock({ lang, code }: { lang?: string; code: string }) {
  if (!IS_BROWSER) {
    const { displayLang, canonicalLang, content } = highlightCodeToVNode(code, lang);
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
  return <MdCodeBlockInteractive lang={lang} code={code} />;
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

function renderInline(tokens: Token[] | undefined, keyPrefix: string): ComponentChildren {
  if (!tokens || tokens.length === 0) return null;
  return tokens.map((tok, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (tok.type) {
      case "text": {
        const t = tok as Tokens.Text;
        return t.tokens ? renderInline(t.tokens, key) : t.text;
      }
      case "escape":
        return (tok as Tokens.Escape).text;
      case "strong":
        return <strong key={key}>{renderInline((tok as Tokens.Strong).tokens, key)}</strong>;
      case "em":
        return <em key={key}>{renderInline((tok as Tokens.Em).tokens, key)}</em>;
      case "del":
        return <del key={key}>{renderInline((tok as Tokens.Del).tokens, key)}</del>;
      case "codespan":
        return <code key={key} class="md-inline-code">{(tok as Tokens.Codespan).text}</code>;
      case "br":
        return <br key={key} />;
      case "link": {
        const link = tok as Tokens.Link;
        const safe = isSafeHref(link.href);
        if (!safe) {
          return (
            <span key={key} title="已屏蔽不安全链接">
              {renderInline(link.tokens, key)}
            </span>
          );
        }
        return (
          <a key={key} href={safe} target="_blank" rel="noopener noreferrer">
            {renderInline(link.tokens, key)}
          </a>
        );
      }
      case "image": {
        // Do not auto-fetch untrusted remote images from model markdown; render alt text safely.
        const img = tok as Tokens.Image;
        return <span key={key} class="md-img-alt">[图片: {img.text || "image"}]</span>;
      }
      case "html":
        // Treat raw HTML strictly as untrusted literal text
        return (tok as Tokens.HTML).raw;
      default:
        return "raw" in tok && typeof tok.raw === "string" ? tok.raw : null;
    }
  });
}

function tryExtractCallout(bq: Tokens.Blockquote): {
  kind: string;
  title: string;
  restTokens: Token[];
} | null {
  if (!bq.tokens || bq.tokens.length === 0) return null;
  const first = bq.tokens[0];
  if (!first || first.type !== "paragraph") return null;
  const p = first as Tokens.Paragraph;
  const m = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s*\n?|\s+)/i.exec(p.text || "");
  if (!m) return null;
  const meta = CALLOUT_LABELS[m[1]!.toUpperCase()];
  if (!meta) return null;

  const strippedText = (p.text || "").slice(m[0].length);
  const restTokens: Token[] = [];
  if (strippedText.trim()) {
    restTokens.push(...marked.lexer(strippedText, { gfm: true, breaks: true }));
  }
  restTokens.push(...bq.tokens.slice(1));
  return {
    kind: meta.kind,
    title: meta.title,
    restTokens
  };
}

function renderBlocks(tokens: Token[], keyPrefix: string): ComponentChildren {
  return tokens.map((tok, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (tok.type) {
      case "space":
        return null;
      case "heading": {
        const h = tok as Tokens.Heading;
        const children = renderInline(h.tokens, key);
        if (h.depth === 1) return <h2 key={key}>{children}</h2>;
        if (h.depth === 2) return <h3 key={key}>{children}</h3>;
        if (h.depth === 3) return <h4 key={key}>{children}</h4>;
        return <h5 key={key}>{children}</h5>;
      }
      case "paragraph":
        return <p key={key}>{renderInline((tok as Tokens.Paragraph).tokens, key)}</p>;
      case "code": {
        const c = tok as Tokens.Code;
        return <MdCodeBlock key={key} lang={c.lang} code={c.text} />;
      }
      case "blockquote": {
        const bq = tok as Tokens.Blockquote;
        const callout = tryExtractCallout(bq);
        if (callout) {
          return (
            <aside key={key} class={`md-callout is-${callout.kind}`}>
              <div class="md-callout-title">{callout.title}</div>
              <div class="md-callout-body">{renderBlocks(callout.restTokens, key)}</div>
            </aside>
          );
        }
        return <blockquote key={key}>{renderBlocks(bq.tokens, key)}</blockquote>;
      }
      case "list": {
        const l = tok as Tokens.List;
        const hasTasks = l.items.some((it) => it.task);
        const items = l.items.map((item, j) => (
          <li key={`${key}-li-${j}`} class={item.task ? "md-task-item" : undefined}>
            {item.task ? <input type="checkbox" checked={Boolean(item.checked)} disabled /> : null}
            <div class="md-li-body">{renderBlocks(item.tokens, `${key}-li-${j}`)}</div>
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
        const aligns = Array.isArray(t.align) ? t.align : [];
        return (
          <div key={key} class="md-table-wrap" tabIndex={0} role="region" aria-label="数据表格">
            <table>
              <thead>
                <tr>
                  {t.header.map((cell, ci) => {
                    const align = aligns[ci];
                    return (
                      <th
                        key={`${key}-th-${ci}`}
                        style={align ? { textAlign: align } : undefined}
                      >
                        {renderInline(cell.tokens, `${key}-th-${ci}`)}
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
                          {renderInline(cell.tokens, `${key}-td-${ri}-${ci}`)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "hr":
        return <hr key={key} />;
      case "html":
        // Untrusted raw HTML rendered purely as literal text
        return <pre key={key} class="md-raw-html">{(tok as Tokens.HTML).raw}</pre>;
      case "text": {
        const tx = tok as Tokens.Text;
        return tx.tokens ? <span key={key}>{renderInline(tx.tokens, key)}</span> : <span key={key}>{tx.text}</span>;
      }
      default:
        return "raw" in tok && typeof tok.raw === "string" ? <p key={key}>{tok.raw}</p> : null;
    }
  });
}

/**
 * Render untrusted Markdown safely into Preact VDOM via `marked.lexer` + `lowlight` HAST.
 * Zero `innerHTML` / `dangerouslySetInnerHTML`. Raw HTML is rendered as literal text.
 */
export function SafeMarkdown({ text, nested = false }: { text: string; nested?: boolean }) {
  if (!text) return null;
  const tokens = marked.lexer(text, { gfm: true, breaks: true });
  return <div class={nested ? "turn-markdown is-nested" : "turn-markdown turn-answer"}>{renderBlocks(tokens, "md")}</div>;
}
