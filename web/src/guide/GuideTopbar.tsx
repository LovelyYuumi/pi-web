import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { BookOpenIcon, ChevronRightIcon, CloseIcon, PaletteIcon, PanelRightIcon, SearchIcon } from "../components/Icons";
import { changeAppearanceStyle, PALETTES, resolveAppearanceStyle, type AppearancePrefs } from "../lib/appearance";
import { selectLanguage, uiText, useLanguage } from "../lib/i18n";
import { isMacPlatform } from "../lib/shortcuts";
import { GUIDE_COPY } from "./content";

type Panel = "search" | "contents" | "appearance";

export interface GuideLink {
  href: string;
  title: string;
}

export interface GuideSearchResult extends GuideLink {
  chapter: string;
  text: string;
}

export function GuideTopbar({ active, chapters, appearance, scheme, canFollowMac, onAppearance, onNavigate, onSkipToContent, search }: {
  active: string;
  chapters: GuideLink[];
  appearance: AppearancePrefs;
  scheme: "light" | "dark";
  canFollowMac: boolean;
  onAppearance: (next: AppearancePrefs) => void;
  onNavigate: (href: string) => void;
  onSkipToContent: () => void;
  search: (query: string) => GuideSearchResult[];
}) {
  const language = useLanguage();
  const palette = resolveAppearanceStyle(appearance, scheme).palette;
  const copy = GUIDE_COPY[language];
  const [panel, setPanel] = useState<Panel | null>(null);
  const [query, setQuery] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const navigating = useRef(false);
  const results = query.trim() ? search(query) : [];
  const title = panel === "appearance" ? copy.appearance : panel === "contents" ? copy.index : uiText("搜索指南");

  useLayoutEffect(() => {
    if (!panel || !dialog.current) return;
    if (!dialog.current.open) dialog.current.showModal();
    if (panel === "search") input.current?.focus();
  }, [panel]);

  useEffect(() => {
    const activateSearch = (event: KeyboardEvent) => {
      const command = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k";
      const slash = !event.metaKey && !event.ctrlKey && event.key === "/";
      if ((!command && !slash) || event.altKey || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector("dialog[open]")) return;
      if (slash && event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
      event.preventDefault();
      trigger.current = searchButton.current;
      setPanel("search");
    };
    window.addEventListener("keydown", activateSearch);
    return () => window.removeEventListener("keydown", activateSearch);
  }, []);

  function openPanel(next: Panel, button: HTMLButtonElement) {
    trigger.current = button;
    setPanel(next);
  }

  function selectResult(href: string) {
    navigating.current = true;
    dialog.current?.close();
    onNavigate(href);
  }

  return (
    <>
      <a class="guide-skip-link" href="#guide-main" onClick={event => {
        event.preventDefault();
        onSkipToContent();
      }}>{language === "zh-CN" ? "跳到正文" : "Skip to content"}</a>
      <header class="guide-header">
        <div class="guide-progress" aria-hidden="true" />
        <div class="guide-container guide-header-row">
          <a class="guide-brand" href="#home" aria-current={active === "#home" ? "page" : undefined}
            onClick={event => { if (location.hash === "#home") { event.preventDefault(); onNavigate("#home"); } }}>
            <span class="guide-brand-mark" aria-hidden="true">π</span>
            <span>Pi Studio</span>
            <span class="guide-brand-caption">{uiText("使用指南")}</span>
          </a>
          <nav class="guide-primary" aria-label={uiText("使用指南")}>
            {chapters.filter(item => ["#accounts", "#shortcuts"].includes(item.href)).map(item =>
              <a key={item.href} href={item.href} aria-current={item.href === active ? "page" : undefined}
                onClick={event => { if (location.hash === item.href) { event.preventDefault(); onNavigate(item.href); } }}>{item.title}</a>
            )}
          </nav>
          <div class="guide-header-actions">
            <button type="button" class="guide-header-search" ref={searchButton}
              aria-label={uiText("搜索指南")} aria-haspopup="dialog" title={uiText("搜索指南")}
              onClick={event => openPanel("search", event.currentTarget)}>
              <SearchIcon size={18} /><span>{uiText("搜索指南")}</span>
              <kbd aria-hidden="true">{isMacPlatform() ? "⌘ K" : "Ctrl K"}</kbd>
            </button>
            <button type="button" class="guide-header-icon" aria-label={copy.index} aria-haspopup="dialog"
              title={copy.index} onClick={event => openPanel("contents", event.currentTarget)}><BookOpenIcon size={19} /></button>
            <button type="button" class="guide-header-icon" aria-label={copy.appearance} aria-haspopup="dialog"
              title={copy.appearance} onClick={event => openPanel("appearance", event.currentTarget)}><PaletteIcon size={19} /></button>
            <a class="guide-workbench-link" href="/" aria-label={uiText("打开工作台")} title={uiText("打开工作台")}>
              <PanelRightIcon size={18} /><span>{uiText("打开工作台")}</span>
            </a>
          </div>
        </div>
      </header>

      <dialog ref={dialog} class="guide-dialog" aria-labelledby="guide-dialog-title"
        onClose={() => {
          setPanel(null);
          setQuery("");
          if (!navigating.current) trigger.current?.focus({ preventScroll: true });
          navigating.current = false;
        }}
        onClick={event => {
          if (event.target !== event.currentTarget) return;
          const bounds = event.currentTarget.getBoundingClientRect();
          if (event.clientX < bounds.left || event.clientX > bounds.right ||
              event.clientY < bounds.top || event.clientY > bounds.bottom) event.currentTarget.close();
        }}>
        <div class="guide-dialog-head">
          <h2 id="guide-dialog-title">{title}</h2>
          <button type="button" class="guide-header-icon" aria-label={uiText("关闭")} onClick={() => dialog.current?.close()}>
            <CloseIcon size={18} />
          </button>
        </div>
        {panel === "search" && <div class="guide-dialog-body">
          <form role="search" class="guide-search-form" onSubmit={event => {
            event.preventDefault();
            if (results[0]) selectResult(results[0].href);
          }}>
            <SearchIcon size={19} />
            <input type="search" ref={input} value={query} aria-label={uiText("搜索指南")}
              placeholder={uiText("搜索指南")} onInput={event => setQuery(event.currentTarget.value)}
              onKeyDown={event => {
                if (event.key !== "ArrowDown" || event.isComposing) return;
                const first = dialog.current?.querySelector<HTMLAnchorElement>("[data-guide-result]");
                if (first) { event.preventDefault(); first.focus(); }
              }} />
          </form>
          {query.trim() ? <p class="guide-search-count" role="status">
            {results.length ? uiText("找到 {0} 个主题", results.length) : copy.searchEmpty}
          </p> : null}
          <ul class="guide-dialog-links" onKeyDown={event => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            const links = [...event.currentTarget.querySelectorAll("a")];
            const index = links.indexOf(document.activeElement as HTMLAnchorElement);
            if (index < 0) return;
            event.preventDefault();
            const next = links[index + (event.key === "ArrowDown" ? 1 : -1)];
            if (next) next.focus();
            else if (event.key === "ArrowUp") input.current?.focus();
          }}>
            {(query.trim() ? results : chapters).map(item =>
              <li key={item.href}><a href={item.href} data-guide-result
                onClick={event => { event.preventDefault(); selectResult(item.href); }}>
                <span>{"chapter" in item && <small>{item.chapter as string}</small>}<strong>{item.title}</strong>{"text" in item && <span class="guide-result-excerpt">{item.text as string}</span>}</span>
                <ChevronRightIcon size={16} />
              </a></li>
            )}
          </ul>
        </div>}
        {panel === "contents" && <nav class="guide-dialog-body" aria-label={copy.index}>
          <ul class="guide-dialog-links">
            {chapters.map(item => <li key={item.href}><a href={item.href} aria-current={item.href === active ? "page" : undefined}
              onClick={event => { event.preventDefault(); selectResult(item.href); }}>
              <span>{item.title}</span><ChevronRightIcon size={16} />
            </a></li>)}
          </ul>
        </nav>}
        {panel === "appearance" && <div class="guide-dialog-body guide-appearance-options">
          <fieldset><legend>{copy.scheme}</legend>
            <div class="guide-option-row">
              {(["system", "macos", "light", "dark"] as const).filter(theme => theme !== "macos" || canFollowMac || appearance.theme === "macos").map(theme =>
                <button type="button" key={theme} aria-pressed={appearance.theme === theme}
                  onClick={() => onAppearance({ ...appearance, theme })}>{copy.schemes[theme]}</button>)}
            </div>
          </fieldset>
          <fieldset><legend>{copy.palette}</legend>
            <div class="guide-option-row guide-palette-options">
              {PALETTES.map(({ id, label }) =>
                <button type="button" key={id} aria-pressed={palette === id}
                  onClick={() => onAppearance(changeAppearanceStyle(appearance, scheme, { palette: id, colors: undefined }))}>
                  <span class="guide-swatch" data-swatch={id} aria-hidden="true" />{uiText(label)}
                </button>)}
            </div>
          </fieldset>
          <fieldset><legend>{language === "zh-CN" ? "界面语言" : "Interface language"}</legend>
            <div class="guide-option-row">
              <button type="button" lang="zh-CN" aria-pressed={language === "zh-CN"} onClick={() => void selectLanguage("zh-CN")}>简体中文</button>
              <button type="button" lang="en" aria-pressed={language === "en"} onClick={() => void selectLanguage("en")}>English</button>
            </div>
          </fieldset>
        </div>}
      </dialog>
    </>
  );
}
