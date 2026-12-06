import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { renderSyntaxLine } from "../../lib/syntax";

export const MAX_SYNTAX_DIFF_LINES = 3000;
export const MAX_SYNTAX_DIFF_BYTES = 256 * 1024;

let loadedHighlighter: typeof import("../../lib/markdown-highlight") | undefined;

const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  css: "css",
  scss: "scss",
  less: "less",
  html: "xml",
  htm: "xml",
  xml: "xml",
  svg: "xml",
  json: "json",
  yml: "yaml",
  yaml: "yaml",
  toml: "ini",
  md: "markdown",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  ps1: "powershell",
  sql: "sql",
  dockerfile: "dockerfile"
};

export function languageFromFilePath(filePath: string): string {
  const clean = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (clean === "dockerfile") return "dockerfile";
  const dot = clean.lastIndexOf(".");
  if (dot < 0) return "text";
  const ext = clean.slice(dot + 1);
  return EXT_TO_LANG[ext] ?? "text";
}

export function canSyntaxHighlightDiff(lineCount: number, byteLen: number, truncated?: boolean): boolean {
  if (truncated) return false;
  return lineCount <= MAX_SYNTAX_DIFF_LINES && byteLen <= MAX_SYNTAX_DIFF_BYTES;
}

export function useDiffHighlighter(language: string, enabled: boolean): boolean {
  const needed = enabled && language !== "text";
  const [ready, setReady] = useState(Boolean(loadedHighlighter));

  useEffect(() => {
    if (!needed || loadedHighlighter) {
      if (loadedHighlighter && !ready) setReady(true);
      return;
    }
    let mounted = true;
    void import("../../lib/markdown-highlight")
      .then((mod) => {
        loadedHighlighter = mod;
        if (mounted) setReady(true);
      })
      .catch(() => {
        // Fallback lightweight tokenizer remains active cleanly.
      });
    return () => {
      mounted = false;
    };
  }, [needed, ready]);

  return ready;
}

export function renderHighlightedDiffCode(
  code: string,
  language: string,
  enabled: boolean,
  lowlightReady: boolean
): ComponentChildren {
  if (!code) return "\u00A0";
  if (!enabled || language === "text") return code;
  if (lowlightReady && loadedHighlighter) {
    return loadedHighlighter.highlightCode(code, language);
  }
  return renderSyntaxLine(code, language);
}
