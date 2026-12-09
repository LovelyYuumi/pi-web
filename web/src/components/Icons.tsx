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
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M6 2.5v11" />
    </svg>
  );
}

export function PanelRightIcon({ size = 16, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2" y="2.5" width="12" height="11" rx="2" />
      <path d="M10 2.5v11" />
    </svg>
  );
}

export function SessionSummaryIcon({ size = 16, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.25" />
      <path d="M5.1 5.8h5.8M5.1 8h5.8m-5.8 2.2h3.6" />
    </svg>
  );
}

export function QueueIcon({ size = 16, class: cls }: IconProps) {
  return (
    <svg {...svgBase(size, cls)}>
      <path d="M2.5 3.6h10.7M2.5 7h7.2m-7.2 3.4h3.4m2.4 1.6h5.2m-2-2 2 2-2 2" />
    </svg>
  );
}

export function PlusIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </svg>
  );
}

export function FolderIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M2 4.5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.3 1.5H12.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
    </svg>
  );
}

export function FolderPlusIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M2 4.5a1.5 1.5 0 0 1 1.5-1.5h2.6l1.3 1.5H12.5A1.5 1.5 0 0 1 14 6v5.5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z" />
      <path d="M8 7v3.4M6.3 8.7h3.4" />
    </svg>
  );
}

export function ProjectDisclosureIcon({ size = 14, class: cls, collapse = false }: IconProps & { collapse?: boolean }) {
  return <svg class={cls} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d={collapse ? "m4.5 3 3.5 3.5L11.5 3m-7 10L8 9.5l3.5 3.5" : "M4.5 6 8 2.5 11.5 6m-7 4L8 13.5l3.5-3.5"} />
  </svg>;
}

export function ChevronDownIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M4.2 6.2 8 10l3.8-3.8" />
    </svg>
  );
}

export function ChevronLeftIcon({ size = 14, class: cls }: IconProps) {
  return <svg aria-hidden="true" {...svgBase(size, cls)}><path d="m10 4-4 4 4 4" /></svg>;
}

export function ArchiveIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2" y="2" width="12" height="3.4" rx="1" />
      <path d="M3.2 5.4v7.2c0 .7.5 1.2 1.2 1.2h7.2c.7 0 1.2-.5 1.2-1.2V5.4M6.3 8.5h3.4" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M6.2 4.2 10 8l-3.8 3.8" />
    </svg>
  );
}

export function ProjectFolderIcon({ open = false, size = 16, class: cls }: IconProps & { open?: boolean }) {
  if (open) {
    return (
      <svg aria-hidden="true" width={size} height={size} viewBox="0 0 18 18" fill="none" class={cls}>
        <path
          d="M2.3 12.9V5.25A1.75 1.75 0 0 1 4.05 3.5h2.6c.46 0 .9.2 1.2.55l.82.95h4.58a1.5 1.5 0 0 1 1.5 1.5v1"
          fill="currentColor"
          fill-opacity="0.06"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="M2.3 13.15 3.42 8.55A1.35 1.35 0 0 1 4.73 7.5h10.32a1.15 1.15 0 0 1 1.12 1.43l-1.1 4.45a1.5 1.5 0 0 1-1.45 1.12H3.6a1.3 1.3 0 0 1-1.3-1.35Z"
          fill="currentColor"
          fill-opacity="0.18"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linejoin="round"
        />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 18 18" fill="none" class={cls}>
      <path
        d="M2.25 5.25A1.75 1.75 0 0 1 4 3.5h2.75c.46 0 .9.2 1.2.55l.85.95H14a1.75 1.75 0 0 1 1.75 1.75v6A1.75 1.75 0 0 1 14 14.5H4a1.75 1.75 0 0 1-1.75-1.75v-7.5Z"
        fill="currentColor"
        fill-opacity="0.11"
        stroke="currentColor"
        stroke-width="1.35"
        stroke-linejoin="round"
      />
      <path
        d="M2.4 7.1h13.2"
        stroke="currentColor"
        stroke-width="1.15"
        stroke-opacity="0.28"
      />
    </svg>
  );
}

export function CheckIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
    </svg>
  );
}

export function SearchIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="m10.5 10.5 3 3" />
    </svg>
  );
}

export function SparklesIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 2 9.2 5.8 13 7 9.2 8.2 8 12 6.8 8.2 3 7 6.8 5.8z" />
      <path d="M12.5 11.2v2M11.5 12.2h2" />
    </svg>
  );
}

export function GaugeIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M3 11.5a5.5 5.5 0 1 1 10 0" />
      <path d="M8 8.5 10.6 5.9" />
    </svg>
  );
}

export function SunIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M12.4 3.6l-1 1M4.6 11.4l-1 1" />
    </svg>
  );
}

export function MoonIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M12.8 9.8A5.2 5.2 0 0 1 6.2 3.2a5.4 5.4 0 1 0 6.6 6.6z" />
    </svg>
  );
}

export function MonitorIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2" y="2.8" width="12" height="8.2" rx="1.4" />
      <path d="M5.5 13.5h5M8 11v2.5" />
    </svg>
  );
}

export function ServerIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2.2" y="2.5" width="11.6" height="4.4" rx="1.2" />
      <rect x="2.2" y="9.1" width="11.6" height="4.4" rx="1.2" />
      <path d="M4.6 4.7h.2M4.6 11.3h.2" />
    </svg>
  );
}

export function ImageIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2" y="3" width="12" height="10" rx="1.8" />
      <circle cx="5.5" cy="6.2" r="1" />
      <path d="m3.2 11.5 3.3-3.2 2.4 2.2 1.8-1.6 2.1 2.6" />
    </svg>
  );
}

export function SendIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 12.8V3.2M4.2 6.8 8 3l3.8 3.8" />
    </svg>
  );
}

export function StopIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function RefreshIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M13 4.5A5.5 5.5 0 0 0 3.4 6M3 11.5A5.5 5.5 0 0 0 12.6 10" />
      <path d="M10.5 4.8H13V2.3M5.5 11.2H3v2.5" />
    </svg>
  );
}

export function AlertIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="5.8" />
      <path d="M8 5.2v3.3M8 10.9h.01" />
    </svg>
  );
}

export function CloseIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="m4 4 8 8M12 4l-8 8" />
    </svg>
  );
}

export function SlashIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="m10 3-4 10" />
    </svg>
  );
}

export function PencilIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="m10.8 2.8 2.4 2.4-7.6 7.6H3.2v-2.4z" />
    </svg>
  );
}

export function FolderTreeIcon({ size = 16, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M2 5V3.5a1 1 0 0 1 1-1h3L7.6 4H13a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5Z" />
      <path d="M5.5 6.5v4h4m-4-2.5H11" />
    </svg>
  );
}

export function StarIcon({ size = 13, filled = false, class: cls }: IconProps & { filled?: boolean }) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)} fill={filled ? "currentColor" : "none"}>
      <path d="m8 2.2 1.8 3.6 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4-2.9-2.8 4-.6z" />
    </svg>
  );
}

export function TrashIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M3 4.2h10M6 4.2V2.8h4v1.4M4.4 4.2l.6 8.8h6l.6-8.8" />
    </svg>
  );
}

export function GitBranchIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="5" cy="4" r="1.5" />
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="11.5" cy="6" r="1.5" />
      <path d="M5 5.5v5M5 9.2c0-2 6.5-1 6.5-1.7" />
    </svg>
  );
}

export function FileCodeIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3.2a1 1 0 0 1 1-1z" />
      <path d="M9 2.2V5.8h3.5" />
    </svg>
  );
}

export function BookOpenIcon({ size = 16, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 4.2C6.4 3 4.3 2.8 1.8 3.3v8.8C4.3 11.6 6.4 11.8 8 13c1.6-1.2 3.7-1.4 6.2-.9V3.3C11.7 2.8 9.6 3 8 4.2V13" />
    </svg>
  );
}

export function OverviewIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2.3" y="2.3" width="4.8" height="4.8" rx="1" />
      <rect x="8.9" y="2.3" width="4.8" height="4.8" rx="1" />
      <rect x="2.3" y="8.9" width="4.8" height="4.8" rx="1" />
      <rect x="8.9" y="8.9" width="4.8" height="4.8" rx="1" />
    </svg>
  );
}

export function CompressIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M3.5 3.5h9M3.5 12.5h9M8 4.8v2.5M6.2 5.8 8 7.6l1.8-1.8M8 11.2V8.7M6.2 10.2 8 8.4l1.8 1.8" />
    </svg>
  );
}

export function CopyIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1.4" />
      <path d="M10.5 5.5V4a1.2 1.2 0 0 0-1.2-1.2H4A1.2 1.2 0 0 0 2.8 4v5.3A1.2 1.2 0 0 0 4 10.5h1.5" />
    </svg>
  );
}

export function KeyIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="5.4" cy="8" r="2.7" />
      <path d="M8.1 8h5.7M11.6 8v2.2M13.6 8v1.6" />
    </svg>
  );
}

export function GlobeIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M2.4 8h11.2M8 2.4c1.6 1.5 2.4 3.4 2.4 5.6s-.8 4.1-2.4 5.6c-1.6-1.5-2.4-3.4-2.4-5.6s.8-4.1 2.4-5.6z" />
    </svg>
  );
}

export function ArrowUpIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 12.5V3.5M4.5 7 8 3.5 11.5 7" />
    </svg>
  );
}

export function ArrowUpToLineIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M3.5 3h9M8 13V5.4M4.8 8.6 8 5.4l3.2 3.2" />
    </svg>
  );
}

export function ArrowDownIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 3.5v9M4.5 9 8 12.5 11.5 9" />
    </svg>
  );
}

export function FilterIcon({ size = 14, class: cls }: IconProps) {
  return <svg aria-hidden="true" {...svgBase(size, cls)}>
    <path d="M2 3h12L9.2 8.5v3.8l-2.4 1V8.5L2 3Z" />
  </svg>;
}

export function SlidersIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M2.5 4.5h11M2.5 11.5h11" />
      <circle cx="5.5" cy="4.5" r="1.6" fill="var(--bg-surface, #fff)" />
      <circle cx="10.5" cy="11.5" r="1.6" fill="var(--bg-surface, #fff)" />
    </svg>
  );
}

export function PaletteIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 2.2a5.8 5.8 0 1 0 0 11.6h1.1a1.5 1.5 0 0 0 1.4-2.1 1.4 1.4 0 0 1 1.3-1.9h.7A1.5 1.5 0 0 0 14 8.3 5.9 5.9 0 0 0 8 2.2z" />
      <circle cx="5.2" cy="6.6" r="0.7" fill="currentColor" stroke="none" />
      <circle cx="7.9" cy="4.9" r="0.7" fill="currentColor" stroke="none" />
      <circle cx="10.8" cy="6.5" r="0.7" fill="currentColor" stroke="none" />
      <circle cx="5.6" cy="9.9" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function BoltIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M9.2 1.8 4 8.8h4l-1.2 5.4L12 7.2H8z" />
    </svg>
  );
}

export function InfoIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 7.3v3.5M8 5.2h.01" />
    </svg>
  );
}

export function ActivityIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M1.8 8.5h2.7l1.7-4.5 3.2 8 1.9-3.5h2.9" />
    </svg>
  );
}

export function TerminalIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2" y="2.6" width="12" height="10.8" rx="2" />
      <path d="M4.6 6.2 7 8.2 4.6 10.2M8.2 10.2h3" />
    </svg>
  );
}

export function PinIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M5.2 2.8h5.6l-.8 3.6 1.8 1.8v1.2H8.5v3.8l-.5.6-.5-.6V9.4H4.2V8.2L6 6.4z" />
    </svg>
  );
}

export function GripVerticalIcon({ size = 12, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="5.75" cy="3.75" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="10.25" cy="3.75" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="5.75" cy="8" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="10.25" cy="8" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="5.75" cy="12.25" r="0.95" fill="currentColor" stroke="none" />
      <circle cx="10.25" cy="12.25" r="0.95" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function UnpinIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="2.4" y="3.2" width="11.2" height="9.6" rx="1.6" />
      <path d="M6.8 6.4h4v4M10.6 6.6 6.4 10.8" />
    </svg>
  );
}

export function KeyboardIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="1.8" y="3.6" width="12.4" height="8.8" rx="1.8" />
      <path d="M4.3 6.5h1M7 6.5h1M9.7 6.5h1M4.3 9h7.4" />
    </svg>
  );
}

export function MinusIcon({ size = 13, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M3.5 8h9" />
    </svg>
  );
}

export function ShieldIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 1.9 13 4v4.1c0 3-2.1 5.1-5 6-2.9-.9-5-3-5-6V4z" />
      <path d="m5.8 8.1 1.5 1.5 3-3.1" />
    </svg>
  );
}

export function PlugIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.4a3.5 3.5 0 0 1-7 0zM8 11.4v2.6" />
    </svg>
  );
}

export function PackageIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 2 13.4 5v6L8 14l-5.4-3V5z" />
      <path d="M2.6 5 8 8l5.4-3M8 8v6" />
    </svg>
  );
}

export function FileTextIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M4 2h5.5L13 5.5V14H4z" />
      <path d="M9.5 2v3.5H13M6 8.2h4M6 10.8h4" />
    </svg>
  );
}

export function WarningIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 2.4 14 13H2z" />
      <path d="M8 6.4v3.1M8 11.4h.01" />
    </svg>
  );
}

export function CodeIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="m5.5 4.8-3 3.2 3 3.2M10.5 4.8l3 3.2-3 3.2M9 3.6 7 12.4" />
    </svg>
  );
}

export function UndoIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M3.5 6.5H10a3.5 3.5 0 1 1 0 7H6.5" />
      <path d="M5.8 4 3.2 6.5 5.8 9" />
    </svg>
  );
}

export function DownloadIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M8 2.5v7.8M4.8 7.5 8 10.6l3.2-3.1M2.8 13.2h10.4" />
    </svg>
  );
}

export function WandIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M2.5 13.5 10.2 5.8" />
      <path d="M11 2.2v2M10 3.2h2M13.2 6.2v1.8M12.3 7.1h1.8M4.6 3.1v1.6M3.8 3.9h1.6" />
    </svg>
  );
}

export function ExpandIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />
    </svg>
  );
}

export function HelpCircleIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M6.25 6.35a1.85 1.85 0 0 1 3.55.65c0 1.25-1.8 1.55-1.8 2.65" />
      <circle cx="8" cy="11.75" r=".45" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function ClockIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.7v3.4l2.2 1.4" />
    </svg>
  );
}

export function MaximizePaneIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M9.75 2.5h3.75v3.75M13.5 2.5 9.25 6.75" />
      <path d="M6.25 13.5H2.5V9.75M2.5 13.5l4.25-4.25" />
    </svg>
  );
}

export function RestorePaneIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M10 2.5v3.5h3.5M10 6l3.5-3.5" />
      <path d="M6 13.5V10H2.5M6 10l-3.5 3.5" />
    </svg>
  );
}

export function ExternalLinkIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M9.5 2.5h4v4M13.5 2.5 7 9" />
      <path d="M12.5 9.5v3a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3" />
    </svg>
  );
}

export function TargetIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="8" cy="8" r="5.8" />
      <circle cx="8" cy="8" r="2.7" />
      <circle cx="8" cy="8" r="0.8" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function EyeIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M1.6 8s2.4-4.2 6.4-4.2S14.4 8 14.4 8s-2.4 4.2-6.4 4.2S1.6 8 1.6 8z" />
      <circle cx="8" cy="8" r="1.9" />
    </svg>
  );
}

export function EyeOffIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M2.2 2.2 13.8 13.8" />
      <path d="M6.4 4a6.4 6.4 0 0 1 1.6-.2c4 0 6.4 4.2 6.4 4.2a11.3 11.3 0 0 1-2.2 2.7M9.6 11.9a6 6 0 0 1-1.6.3C4 12.2 1.6 8 1.6 8a11.4 11.4 0 0 1 2.5-3" />
      <path d="M6.7 6.7a1.9 1.9 0 0 0 2.6 2.6" />
    </svg>
  );
}

export function UsersIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="6.2" cy="5.2" r="2.2" />
      <path d="M2.2 13.2a4 4 0 0 1 8 0" />
      <circle cx="11.3" cy="6.1" r="1.7" />
      <path d="M11 10.1a3 3 0 0 1 3 3.1" />
    </svg>
  );
}

export function MoreHorizontalIcon({ size = 15, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <circle cx="3.5" cy="8" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1.15" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function LockIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <rect x="3.2" y="7.2" width="9.6" height="6.3" rx="1.6" />
      <path d="M5.4 7.2V5.3a2.6 2.6 0 0 1 5.2 0v1.9" />
    </svg>
  );
}

export function BarChartIcon({ size = 14, class: cls }: IconProps) {
  return (
    <svg aria-hidden="true" {...svgBase(size, cls)}>
      <path d="M2.5 13.5h11" />
      <rect x="3.5" y="8.2" width="2.2" height="5.3" rx="0.6" />
      <rect x="6.9" y="4.8" width="2.2" height="8.7" rx="0.6" />
      <rect x="10.3" y="2.6" width="2.2" height="10.9" rx="0.6" />
    </svg>
  );
}
