import { useId } from "preact/hooks";

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Obsidian Studio Node (π) brand emblem.
 * Consumes Layer-2 CSS variables (--brand-bg-from / --brand-bg-to / --brand-facet-* / --brand-spark / --brand-glint / --brand-rim)
 * so switching any of the 12 themes updates the emblem instantaneously with zero React re-renders.
 */
export function BrandMark({ size = 24, className = "" }: BrandMarkProps) {
  const uid = useId();
  const bgId = `bm-bg-${uid}`;
  const auraId = `bm-au-${uid}`;
  const rimId = `bm-rim-${uid}`;
  const barId = `bm-bar-${uid}`;
  const dotId = `bm-dot-${uid}`;

  return (
    <span
      class={`brand-mark brand-mark-themed ${className}`.trim()}
      style={{ width: `${size}px`, height: `${size}px` }}
      aria-hidden="true"
    >
      <svg viewBox="0 0 32 32" width={size} height={size} fill="none" aria-hidden="true">
        <defs>
          <linearGradient id={bgId} x1="4" y1="0" x2="28" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--brand-bg-from)" }} />
            <stop offset="100%" style={{ stopColor: "var(--brand-bg-to)" }} />
          </linearGradient>
          <radialGradient
            id={auraId}
            cx="0"
            cy="0"
            r="1"
            gradientUnits="userSpaceOnUse"
            gradientTransform="translate(23.5 9.5) rotate(135) scale(22)"
          >
            <stop offset="0%" style={{ stopColor: "var(--brand-glint)", stopOpacity: 0.34 }} />
            <stop offset="55%" style={{ stopColor: "var(--brand-facet-dark)", stopOpacity: 0.14 }} />
            <stop offset="100%" style={{ stopColor: "var(--brand-bg-to)", stopOpacity: 0 }} />
          </radialGradient>
          <linearGradient id={rimId} x1="2" y1="1" x2="30" y2="31" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--brand-rim)", stopOpacity: "var(--brand-rim-opacity, 0.46)" }} />
            <stop offset="48%" style={{ stopColor: "var(--brand-facet-mid)", stopOpacity: 0.12 }} />
            <stop offset="100%" style={{ stopColor: "var(--brand-glint)", stopOpacity: 0.28 }} />
          </linearGradient>
          <linearGradient id={barId} x1="6.5" y1="9" x2="22" y2="24" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--brand-spark)" }} />
            <stop offset="55%" style={{ stopColor: "var(--brand-facet-light)" }} />
            <stop offset="100%" style={{ stopColor: "var(--brand-facet-mid)" }} />
          </linearGradient>
          <linearGradient id={dotId} x1="21" y1="7" x2="26" y2="13" gradientUnits="userSpaceOnUse">
            <stop offset="0%" style={{ stopColor: "var(--brand-spark)" }} />
            <stop offset="45%" style={{ stopColor: "var(--brand-glint)" }} />
            <stop offset="100%" style={{ stopColor: "var(--brand-facet-mid)" }} />
          </linearGradient>
        </defs>
        <rect x="1" y="1" width="30" height="30" rx="8.2" fill={`url(#${bgId})`} />
        <rect x="1" y="1" width="30" height="30" rx="8.2" fill={`url(#${auraId})`} />
        <rect x="1.5" y="1.5" width="29" height="29" rx="7.7" stroke={`url(#${rimId})`} stroke-width="1" />
        <path
          d="M7.4 10.2C7.4 9.1 8.3 8.2 9.4 8.2H18.4C19.5 8.2 20.4 9.1 20.4 10.2C20.4 11.3 19.5 12.2 18.4 12.2H13.5V22.4C13.5 23.5 12.6 24.4 11.5 24.4C10.4 24.4 9.5 23.5 9.5 22.4V12.2H9.4C8.3 12.2 7.4 11.3 7.4 10.2Z"
          fill={`url(#${barId})`}
        />
        <path
          d="M16.9 14.5C16.9 13.4 17.8 12.5 18.9 12.5C20 12.5 20.9 13.4 20.9 14.5V19.6C20.9 20.26 21.44 20.8 22.1 20.8H22.8C23.9 20.8 24.8 21.7 24.8 22.8C24.8 23.9 23.9 24.8 22.8 24.8H21.4C18.91 24.8 16.9 22.79 16.9 20.3V14.5Z"
          style={{ fill: "var(--brand-facet-mid)" }}
        />
        <circle cx="23.4" cy="10.2" r="4.1" style={{ fill: "var(--brand-glint)" }} fill-opacity="0.22" />
        <circle cx="23.4" cy="10.2" r="2.35" fill={`url(#${dotId})`} />
      </svg>
    </span>
  );
}
