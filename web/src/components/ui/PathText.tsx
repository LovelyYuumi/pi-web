import { useEffect, useState } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { CheckIcon, CopyIcon } from "../Icons";

/**
 * Pure segment-based middle truncation for file paths.
 * NEVER use CSS `direction: rtl` for path truncation (Unicode BiDi mangles leading `~`, `.`, `/`).
 */
export function middleTruncatePath(raw: string, maxChars = 48): string {
  if (!raw || raw.length <= maxChars) return raw;
  const sep = raw.includes("\\") && !raw.includes("/") ? "\\" : "/";
  const parts = raw.split(sep).filter(Boolean);
  if (parts.length <= 2) {
    const half = Math.max(4, Math.floor((maxChars - 1) / 2));
    return `${raw.slice(0, half)}…${raw.slice(-half)}`;
  }
  const prefix = raw.startsWith(sep) ? sep : "";
  const head = `${prefix}${parts[0]}${sep}${parts[1]}`;
  const tail2 = `${parts[parts.length - 2]}${sep}${parts[parts.length - 1]}`;
  if (head.length + tail2.length + 3 <= maxChars) {
    return `${head}${sep}…${sep}${tail2}`;
  }
  const head1 = `${prefix}${parts[0]}`;
  const tail1 = parts[parts.length - 1];
  if (head1.length + tail1.length + 3 <= maxChars) {
    return `${head1}${sep}…${sep}${tail1}`;
  }
  const keepTail = Math.max(8, maxChars - head1.length - 4);
  return `${head1}${sep}…${tail1.slice(-keepTail)}`;
}

interface PathTextProps {
  path: string;
  maxChars?: number;
  copyable?: boolean;
  copyLabel?: string;
  copiedLabel?: string;
  className?: string;
}

export function PathText({
  path,
  maxChars = 54,
  copyable = false,
  copyLabel,
  copiedLabel,
  className = ""
}: PathTextProps) {
  const effectiveCopyLabel = copyLabel ?? uiText("复制路径");
  const effectiveCopiedLabel = copiedLabel ?? uiText("已复制");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(path).then(() => setCopied(true)).catch(() => {});
  };

  return (
    <span class={`ui-path ${className}`.trim()} title={path}>
      <span class="ui-path-text">{middleTruncatePath(path, maxChars)}</span>
      {copyable ? (
        <button
          type="button"
          class="ui-icon-btn ui-icon-btn-xs"
          aria-label={copied ? effectiveCopiedLabel : effectiveCopyLabel}
          data-tooltip={copied ? effectiveCopiedLabel : effectiveCopyLabel}
          onClick={handleCopy}
        >
          {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
        </button>
      ) : null}
    </span>
  );
}
