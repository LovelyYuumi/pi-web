import { useId } from "preact/hooks";

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Faceted Studio Prism brand emblem.
 * Consumes Layer-2 CSS variables (--brand-bg-from / --brand-bg-to / --brand-facet-* / --brand-spark / --brand-glint)
 * so switching palettes updates the emblem instantaneously with zero React re-renders.
 */
export function BrandMark({ size = 24, className = "" }: BrandMarkProps) {
  const uid = useId();
  const bgId = `bm-bg-${uid}`;
  const rimId = `bm-rim-${uid}`;

  return (
    <span
      class={`brand-mark brand-mark-themed ${className}`.trim()}
      style={{ width: `${size}px`, height: `${size}px` }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 32 32" width={size} height={size} fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={bgId} x1="3" y1="2" x2="29" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--brand-bg-from)" }} />
            <stop offset="100%" style={{ stopColor: "var(--brand-bg-to)" }} />
          </linearGradient>
          <linearGradient id={rimId} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--brand-rim)", stopOpacity: "var(--brand-rim-opacity, 0.32)" }} />
            <stop offset="100%" style={{ stopColor: "var(--brand-rim)", stopOpacity: 0.06 }} />
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="30" height="30" rx="8.5" fill={`url(#${bgId})`} />
        <rect x="1.5" y="1.5" width="29" height="29" rx="8" stroke={`url(#${rimId})`} stroke-width="1" />
        <polygon points="16,5 6.2,16 16,16" style={{ fill: "var(--brand-facet-light)" }} fill-opacity="0.96" />
        <polygon points="16,5 25.8,16 16,16" style={{ fill: "var(--brand-facet-mid)" }} fill-opacity="0.92" />
        <polygon points="6.2,16 16,27 16,16" style={{ fill: "var(--brand-facet-mid)" }} fill-opacity="0.72" />
        <polygon points="25.8,16 16,27 16,16" style={{ fill: "var(--brand-facet-dark)" }} fill-opacity="0.92" />
        <path d="M16 5V27M6.2 16H25.8" stroke="#FFFFFF" stroke-opacity="0.26" stroke-width="0.75" />
        <path
          d="M16 10.4C16.38 13.78 18.22 15.62 21.6 16C18.22 16.38 16.38 18.22 16 21.6C15.62 18.22 13.78 16.38 10.4 16C13.78 15.62 15.62 13.78 16 10.4Z"
          style={{ fill: "var(--brand-spark)" }}
        />
        <circle cx="24.2" cy="7.8" r="1.75" style={{ fill: "var(--brand-glint)" }} />
      </svg>
    </span>
  );
}
