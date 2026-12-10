import { useId, useMemo, useRef, useState } from "preact/hooks";
import { uiText, useLanguage } from "../../lib/i18n";
import {
  BarChartIcon,
  BookOpenIcon,
  ChevronLeftIcon,
  ChevronDownIcon,
  CloseIcon,
  FileTextIcon,
  ImageIcon,
  KeyboardIcon,
  MonitorIcon,
  KeyIcon,
  PackageIcon,
  PaletteIcon,
  PlugIcon,
  SearchIcon,
  ServerIcon,
  ShieldIcon,
  SlashIcon,
  SlidersIcon,
  SparklesIcon,
  TerminalIcon,
  UsersIcon,
  WandIcon
} from "../Icons";
import { CONFIG_GROUPS, CONFIG_PANELS, type ConfigPanelId } from "./types";

interface ConfigNavProps {
  activePanel: ConfigPanelId;
  onSelectPanel: (id: ConfigPanelId) => void;
  onBackToChat: () => void;
  projectUntrusted?: boolean;
  mcpCount?: number;
}

function panelIcon(id: ConfigPanelId) {
  switch (id) {
    case "appearance":
      return <PaletteIcon size={14} />;
    case "memory":
      return <BookOpenIcon size={14} />;
    case "computer-use":
      return <MonitorIcon size={14} />;
    case "service":
      return <ServerIcon size={14} />;
    case "images":
      return <ImageIcon size={14} />;
    case "models":
      return <SparklesIcon size={14} />;
    case "providers":
      return <KeyIcon size={14} />;
    case "custom":
      return <SlidersIcon size={14} />;
    case "usage":
      return <BarChartIcon size={14} />;
    case "core":
      return <TerminalIcon size={14} />;
    case "trust":
      return <ShieldIcon size={14} />;
    case "context":
      return <FileTextIcon size={14} />;
    case "packages":
      return <PackageIcon size={14} />;
    case "mcp":
      return <PlugIcon size={14} />;
    case "agents":
      return <UsersIcon size={14} />;
    case "skills":
      return <WandIcon size={14} />;
    case "prompts":
      return <SlashIcon size={14} />;
    case "tui":
      return <KeyboardIcon size={14} />;
  }
}

export function ConfigNav({
  activePanel,
  onSelectPanel,
  onBackToChat,
  projectUntrusted = false,
  mcpCount = 0
}: ConfigNavProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [choosing, setChoosing] = useState(false);
  const chooser = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const current = CONFIG_PANELS.find(p => p.id === activePanel);
  const language = useLanguage();
  const q = searchQuery.trim().toLowerCase();

  const grouped = useMemo(() => {
    return CONFIG_GROUPS.map((group) => {
      const items = CONFIG_PANELS.filter((panel) => {
        if (panel.group !== group.id) return false;
        if (!q) return true;
        return (
          panel.label.toLowerCase().includes(q) ||
          uiText(panel.label).toLowerCase().includes(q) ||
          uiText(panel.subtitle).toLowerCase().includes(q) ||
          panel.keywords.toLowerCase().includes(q)
        );
      });
      return { ...group, items };
    }).filter((g) => g.items.length > 0);
  }, [q, language]);

  return (
    <aside class={choosing ? "cfg-nav-rail is-choosing" : "cfg-nav-rail"} aria-label={uiText("配置导航")}
      onKeyDown={e => {
        if (choosing && e.key === "Escape") { e.preventDefault(); setChoosing(false); chooser.current?.focus(); }
      }}>
      <div class="cfg-nav-top">
        <button type="button" class="cfg-back-btn" onClick={onBackToChat}>
          <ChevronLeftIcon size={14} />
          <span>{uiText("返回对话")}</span>
        </button>
        <button ref={chooser} type="button" class="cfg-category-chooser" aria-controls={menuId}
          aria-expanded={choosing} aria-label={uiText("选择设置分类，当前为 {0}", uiText(current?.label ?? ""))}
          onClick={() => setChoosing(value => !value)}>{uiText(current?.label ?? "")}<ChevronDownIcon size={14} /></button>
      </div>

      <label class="cfg-nav-search" aria-label={uiText("搜索配置项")}>
        <SearchIcon size={13} />
        <input
          type="text"
          value={searchQuery}
          placeholder={uiText("搜索配置、MCP、Skill…")}
          onInput={(e) => setSearchQuery(e.currentTarget.value)}
        />
        {searchQuery ? (
          <button
            type="button"
            class="cfg-search-clear"
            aria-label={uiText("清空搜索")}
            onClick={() => setSearchQuery("")}
          >
            <CloseIcon size={12} />
          </button>
        ) : null}
      </label>

      <nav class="cfg-nav-groups" id={menuId}>
        {!grouped.length && <p class="wb-empty-note" role="status">{uiText("没有匹配的设置。试试搜索功能名称。")}</p>}
        {grouped.map((group) => (
          <div key={group.id}>
            <div class="cfg-nav-group-label">{uiText(group.label)}</div>
            <div class="cfg-nav-items">
              {group.items.map((panel) => {
                const isCurrent = panel.id === activePanel;
                return (
                  <button
                    key={panel.id}
                    type="button"
                    class="cfg-nav-btn"
                    aria-current={isCurrent ? "page" : undefined}
                    onClick={() => {
                      onSelectPanel(panel.id);
                      if (choosing) { setChoosing(false); chooser.current?.focus(); }
                    }}
                  >
                    <span class="cfg-nav-btn-left">
                      {panelIcon(panel.id)}
                      <span>{uiText(panel.label)}</span>
                    </span>
                    {panel.id === "trust" && projectUntrusted ? (
                      <span class="cfg-nav-badge is-warn">{uiText("待审")}</span>
                    ) : panel.id === "mcp" && mcpCount > 0 ? (
                      <span class="cfg-nav-badge">{mcpCount}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
    </aside>
  );
}
