import { ChevronRightIcon, KeyboardIcon, SearchIcon } from "../components/Icons";
import { uiText, useLanguage } from "../lib/i18n";
import { SHORTCUT_ITEMS, type ShortcutItem } from "../lib/shortcuts";
import { GUIDE_COPY } from "./content";

const groups: ShortcutItem["group"][] = ["布局导航", "会话与编辑", "终端与界面"];
const featured = ["command_palette", "new_session", "toggle_workbench"];

export function shortcutGuideId(item: ShortcutItem) {
  return item.guideId ?? item.action;
}

function Keys({ keys }: { keys: string[] }) {
  return <span class="guide-key-combo">{keys.map(key => <kbd key={key}>{key}</kbd>)}</span>;
}

export function GuideShortcuts({ isMac, onPlatform, query, onQuery, onJump }: {
  isMac: boolean;
  onPlatform: (isMac: boolean) => void;
  query: string;
  onQuery: (query: string) => void;
  onJump: (href: string) => void;
}) {
  const language = useLanguage();
  const copy = GUIDE_COPY[language];
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const keysFor = (item: ShortcutItem) => isMac ? item.macKeys : item.otherKeys;
  const featuredLabel = (item: ShortcutItem) => item.action === "command_palette"
    ? (language === "zh-CN" ? "打开命令面板" : "Open command palette")
    : uiText(item.label);
  const featuredItems = featured
    .map(action => SHORTCUT_ITEMS.find(candidate => candidate.action === action))
    .filter((item): item is ShortcutItem => item !== undefined);
  const visible = SHORTCUT_ITEMS.filter(item => {
    const keys = keysFor(item);
    const searchable = [uiText(item.label), uiText(item.group), item.action, keys.join("+"), keys.join(" ")].join(" ").toLowerCase();
    return terms.every(term => searchable.includes(term));
  });
  return <>
    <section class="guide-command-deck" aria-label={copy.shortcuts.common}>
      <div class="guide-command-art" aria-hidden="true"><KeyboardIcon size={34} /></div>
      {featuredItems.map(item => {
        const href = `#shortcuts/${shortcutGuideId(item)}`;
        return <a key={item.action} href={href} onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onJump(href);
        }}><span>{featuredLabel(item)}</span><Keys keys={keysFor(item)} /><ChevronRightIcon size={15} /></a>;
      })}
    </section>
    <div class="guide-key-tools">
      <fieldset>
        <legend class="guide-sr-only">{copy.shortcuts.platform}</legend>
        <div class="guide-key-platform">
          <label><input type="radio" name="guide-key-platform" checked={isMac} onChange={() => onPlatform(true)} /><span>macOS</span></label>
          <label><input type="radio" name="guide-key-platform" checked={!isMac} onChange={() => onPlatform(false)} /><span>Windows / Linux</span></label>
        </div>
      </fieldset>
      <label class="guide-key-search">
        <SearchIcon size={17} /><input type="search" value={query} aria-label={copy.shortcuts.filter}
          placeholder={copy.shortcuts.filter} onInput={event => onQuery(event.currentTarget.value)} />
      </label>
    </div>
    <div class="guide-key-groups">
      {visible.length === 0 ? <p class="guide-empty" role="status">{copy.shortcuts.empty}</p> : groups.map(group => {
        const entries = visible.filter(item => item.group === group);
        if (entries.length === 0) return null;
        return <section key={group}>
          <h2>{uiText(group)}</h2>
          <dl>{entries.map(item =>
            <div key={shortcutGuideId(item)} id={`entry-${shortcutGuideId(item)}`}>
              <dt class="guide-destination" tabIndex={-1}>{uiText(item.label)}</dt><dd><Keys keys={keysFor(item)} /></dd>
            </div>
          )}</dl>
        </section>;
      })}
    </div>
  </>;
}
