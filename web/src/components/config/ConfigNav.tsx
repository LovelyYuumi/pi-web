import { settingsSearch, type SettingLink } from "./settings-search";
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import { uiText, useLanguage } from "../../lib/i18n";
import {
  GaugeIcon,
  BarChartIcon,
  BoltIcon,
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
  onSelectPanel: (id: ConfigPanelId, link?: SettingLink) => void;
  onBackToChat: () => void;
  projectUntrusted?: boolean;
  mcpCount?: number;
}

function panelIcon(id: ConfigPanelId) {
  switch (id) {
    case "general":
      return <GaugeIcon size={15} />;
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
    case "hooks":
      return <BoltIcon size={14} />;
    case "sandbox":
      return <ShieldIcon size={14} />;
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
  const searching = !!searchQuery.trim();
  const input = useRef<HTMLInputElement>(null);
  const rail = useRef<HTMLElement>(null);
  const results = useMemo(() => settingsSearch(searchQuery), [searchQuery, language]);
  const [folded, setFolded] = useState<string[]>(() => ["advanced"].filter(group => group !== current?.group));
  useEffect(() => {
    setFolded(before => before.filter(group => group !== current?.group));
  }, [current?.group]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey ||
        (event.target as HTMLElement)?.closest?.("input,textarea,select,[contenteditable=true],[contenteditable=plaintext-only]") ||
        document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (chooser.current?.getClientRects().length) setChoosing(true);
      requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
  useEffect(() => {
    if (searching) {
      if (rail.current) rail.current.scrollTop = 0;
      return;
    }
    const node = rail.current?.querySelector<HTMLElement>('[aria-current="page"]');
    node?.scrollIntoView({ block:"nearest" });
  }, [searchQuery, searching, activePanel, choosing, folded]);

  const pick = (id: ConfigPanelId, link?: SettingLink) => {
    setSearchQuery("");
    setChoosing(false);
    onSelectPanel(id, link);
    if (choosing && !link) chooser.current?.focus();
  };
  const resultKey = (event: KeyboardEvent) => {
    if (!searching || event.isComposing || event.keyCode === 229) return;
    const rows = Array.from(rail.current?.querySelectorAll<HTMLButtonElement>(".cfg-result") ?? []);
    if (event.key === "Enter" && event.target === input.current) {
      event.preventDefault();
      rows[0]?.click();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = rows.indexOf(event.target as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : -1);
      if (next < 0) input.current?.focus();
      else rows[Math.min(rows.length - 1, next)]?.focus();
    }
  };
  return (
    <aside class={choosing ? "cfg-nav-rail is-choosing" : "cfg-nav-rail"} aria-label={uiText("配置导航")}
      onKeyDown={e => {
        resultKey(e);
        if (e.key === "Escape" && !e.isComposing && searchQuery) {
          e.preventDefault(); e.stopPropagation(); setSearchQuery(""); input.current?.focus(); return;
        }
        if (choosing && e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); setChoosing(false); chooser.current?.focus(); }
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

      <div class="cfg-nav-search" role="search" aria-label={uiText("搜索配置项")}>
        <SearchIcon size={13} />
        <input
          ref={input}
          aria-label={uiText("搜索配置项")}
          type="text"
          value={searchQuery}
          placeholder={uiText("搜索设置或功能…")}
          onInput={(e) => setSearchQuery(e.currentTarget.value)}
        />
        {!searchQuery && <kbd>/</kbd>}
        {searchQuery ? (
          <button
            type="button"
            class="cfg-search-clear"
            aria-label={uiText("清空搜索")}
            onClick={() => { setSearchQuery(""); input.current?.focus(); }}
          >
            <CloseIcon size={12} />
          </button>
        ) : null}
      </div>

      <nav class="cfg-nav-groups" ref={rail} id={menuId}>
        {searching ? <>
          <div class="cfg-nav-result-count" role="status">{uiText("{0} 个结果", results.length)}</div>
          {!results.length && <p class="wb-empty-note">{uiText("试试“登录”“字号”或“代理”。")}</p>}
          {results.map((entry) => {
            const panel = CONFIG_PANELS.find(p => p.id === entry.panel)!;
            const field = entry.label !== panel.label;
            return <button type="button" key={entry.panel + entry.label} class="cfg-result"
              onClick={() => pick(entry.panel, field ? entry : undefined)}>
              {panelIcon(entry.panel)}
              <span>{uiText(entry.label)}
                <small>{field ? uiText(panel.label) : uiText(panel.subtitle)}</small>
              </span>
            </button>;
          })}
        </> : CONFIG_GROUPS.map(group => {
          const closed = folded.includes(group.id);
          const groupId = menuId + "-" + group.id;
          return <div class="cfg-collection" key={group.id}>
            {group.id !== "everyday" && <button type="button" class="cfg-collapse" aria-expanded={!closed} aria-controls={groupId}
              onClick={() => setFolded(prev => closed ? prev.filter(g => g !== group.id) : [...prev,group.id])}>
              <span>{uiText(group.label)}</span><ChevronDownIcon size={13}/>
            </button>}
            <div class="cfg-nav-items" id={groupId} hidden={closed}>
              {CONFIG_PANELS.filter(p => p.group === group.id).map(panel =>
                <button key={panel.id} type="button" class="cfg-nav-btn"
                  aria-current={panel.id === activePanel ? "page" : undefined}
                  onClick={() => pick(panel.id)}>
                  <span class="cfg-nav-btn-left">{panelIcon(panel.id)}<span>{uiText(panel.label)}</span></span>
                  {panel.id === "trust" && projectUntrusted ? <span class="cfg-nav-badge is-warn">{uiText("待审")}</span>
                    : panel.id === "mcp" && mcpCount > 0 ? <span class="cfg-nav-badge">{mcpCount}</span> : null}
                </button>)}
            </div>
          </div>;
        })}
      </nav>
    </aside>
  );
}
