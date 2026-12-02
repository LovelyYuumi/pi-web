import type { JSX } from "preact";

type IconProps = { size?: number; class?: string };

function svgBase(size: number, cls?: string): JSX.SVGAttributes<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.5",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    class: cls,
    "aria-hidden": true
  };
}

export function SidebarIcon({ size = 16, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M6 2.5v11" />
    </svg>
  );
}

export function PlusIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  );
}

export function FolderIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M2 4.5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.3 1.5H12.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
    </svg>
  );
}

export function ChevronDownIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M4.2 6.2 8 10l3.8-3.8" />
    </svg>
  );
}

export function CheckIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </svg>
  );
}

export function SearchIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </svg>
  );
}

export function SparklesIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M8 2 9.2 5.8 13 7 9.2 8.2 8 12 6.8 8.2 3 7 6.8 5.8z" />
      <path d="M12.5 11.2v2M11.5 12.2h2" />
    </svg>
  );
}

export function GaugeIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M3 11.5a5.5 5.5 0 1 1 10 0" />
      <path d="M8 8.5 10.6 5.9" />
    </svg>
  );
}

export function SunIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
    </svg>
  );
}

export function MoonIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M12.8 9.8A5.2 5.2 0 0 1 6.2 3.2a5.4 5.4 0 1 0 6.6 6.6z" />
    </svg>
  );
}

export function MonitorIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <rect x="2" y="2.8" width="12" height="8.2" rx="1.4" />
      <path d="M5.5 13.5h5M8 11v2.5" />
    </svg>
  );
}

export function ServerIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <rect x="2.2" y="2.5" width="11.6" height="4.4" rx="1.2" />
      <rect x="2.2" y="9.1" width="11.6" height="4.4" rx="1.2" />
      <path d="M4.6 4.7h.2M4.6 11.3h.2" />
    </svg>
  );
}

export function ImageIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <rect x="2" y="3" width="12" height="10" rx="1.8" />
      <circle cx="5.5" cy="6.2" r="1" />
      <path d="m3.2 11.5 3.3-3.2 2.4 2.2 1.8-1.6 2.1 2.6" />
    </svg>
  );
}

export function SendIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M8 12.8V3.2M4.2 6.8 8 3l3.8 3.8" />
    </svg>
  );
}

export function StopIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function RefreshIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M13 4.5A5.5 5.5 0 0 0 3.4 6M3 11.5A5.5 5.5 0 0 0 12.6 10" />
      <path d="M10.5 4.8H13V2.3M5.5 11.2H3v2.5" />
    </svg>
  );
}

export function AlertIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 5.2v3.3M8 10.9h.01" />
    </svg>
  );
}

export function CloseIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="m4 4 8 8M12 4l-8 8" />
    </svg>
  );
}

export function SlashIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="m10 3-4 10" />
    </svg>
  );
}

export function PencilIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="m10.8 2.8 2.4 2.4-7.6 7.6H3.2v-2.4z" />
    </svg>
  );
}

export function ContextRingIcon({ percent = 0, size = 15 }: { percent?: number | null; size?: number }) {
  const clamped = Math.max(0, Math.min(100, Number(percent || 0)));
  const r = 5.5;
  const c = 2 * Math.PI * r;
  const dash = (clamped / 100) * c;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" stroke-opacity="0.2" stroke-width="2" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-dasharray={`${dash.toFixed(2)} ${c.toFixed(2)}`}
        stroke-linecap="round"
        transform="rotate(-90 8 8)"
      />
    </svg>
  );
}
