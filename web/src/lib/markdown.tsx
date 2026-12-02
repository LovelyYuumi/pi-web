import { marked, type Token, type Tokens } from "marked";
import type { ComponentChildren } from "preact";

const SAFE_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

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
        return <code key={key}>{(tok as Tokens.Codespan).text}</code>;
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
        return <span key={key}>[图片: {img.text || "image"}]</span>;
      }
      case "html":
        // Treat raw HTML strictly as untrusted literal text
        return (tok as Tokens.HTML).raw;
      default:
        return "raw" in tok && typeof tok.raw === "string" ? tok.raw : null;
    }
  });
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
        return (
          <pre key={key}>
            <code class={c.lang ? `language-${c.lang.replace(/[^a-zA-Z0-9_-]/g, "")}` : undefined}>
              {c.text}
            </code>
          </pre>
        );
      }
      case "blockquote":
        return <blockquote key={key}>{renderBlocks((tok as Tokens.Blockquote).tokens, key)}</blockquote>;
      case "list": {
        const l = tok as Tokens.List;
        const items = l.items.map((item, j) => (
          <li key={`${key}-li-${j}`}>
            {item.task ? <input type="checkbox" checked={Boolean(item.checked)} disabled /> : null}
            {renderBlocks(item.tokens, `${key}-li-${j}`)}
          </li>
        ));
        return l.ordered ? <ol key={key} start={typeof l.start === "number" ? l.start : 1}>{items}</ol> : <ul key={key}>{items}</ul>;
      }
      case "table": {
        const t = tok as Tokens.Table;
        return (
          <table key={key}>
            <thead>
              <tr>
                {t.header.map((cell, ci) => (
                  <th key={`${key}-th-${ci}`}>{renderInline(cell.tokens, `${key}-th-${ci}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {t.rows.map((row, ri) => (
                <tr key={`${key}-tr-${ri}`}>
                  {row.map((cell, ci) => (
                    <td key={`${key}-td-${ri}-${ci}`}>{renderInline(cell.tokens, `${key}-td-${ri}-${ci}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      }
      case "hr":
        return <hr key={key} />;
      case "html":
        // Untrusted raw HTML rendered purely as literal text
        return <pre key={key}>{(tok as Tokens.HTML).raw}</pre>;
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
 * Render untrusted Markdown safely into Preact VDOM via `marked.lexer` AST.
 * Zero `innerHTML` / `dangerouslySetInnerHTML`. Raw HTML is rendered as literal text.
 */
export function SafeMarkdown({ text }: { text: string }) {
  if (!text) return null;
  const tokens = marked.lexer(text, { gfm: true, breaks: true });
  return <div class="turn-answer">{renderBlocks(tokens, "md")}</div>;
}
