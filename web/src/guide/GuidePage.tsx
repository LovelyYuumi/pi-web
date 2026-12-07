import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  BookOpenIcon,
  GlobeIcon,
  KeyIcon,
  SearchIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderIcon,
  ImageIcon,
  KeyboardIcon,
  MoonIcon,
  PanelRightIcon,
  SlidersIcon,
  SunIcon,
  TerminalIcon
} from "../components/Icons";
import { LanguageSelect } from "../components/LanguageSelect";
import {
  APPEARANCE_STORAGE_KEYS,
  applyAppearanceToDocument,
  readStoredAppearance,
  resolveColorScheme,
  writeStoredAppearance
} from "../lib/appearance";
import { uiText, useLanguage } from "../lib/i18n";
import { isMacPlatform, SHORTCUT_ITEMS } from "../lib/shortcuts";
import { GUIDE_COPY, GUIDE_TOPICS } from "./content";
import { GuideFigure } from "./GuideFigure";
import startArt from "./images/guide-start.jpg";
import accountsArt from "./images/guide-accounts.jpg";
import browserArt from "./images/guide-browser.jpg";

const chapters = [...GUIDE_TOPICS, "shortcuts"] as const;
type Chapter = typeof chapters[number];

function readRoute() {
  const [slug, entry] = location.hash.slice(1).split("/");
  return { chapter: chapters.find(id => id === slug) ?? "quick-start", entry };
}

const topicIcons = {
  "quick-start": TerminalIcon, accounts: KeyIcon, browser: GlobeIcon, chats: FolderIcon,
  images: ImageIcon, workbench: PanelRightIcon, settings: SlidersIcon, shortcuts: KeyboardIcon
};

function GuideExample({ value, copyLabel }: { value: string; copyLabel: string }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    setFailed(false);
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setFailed(true);
      setCopied(false);
    }
  }

  return (
    <div class="guide-example-bar">
      <code class="guide-example">{value}</code>
      <button
        type="button"
        class={`guide-example-copy ${copied ? "is-copied" : ""}`}
        aria-label={`${copyLabel}: ${value}`}
        onClick={() => void handleCopy()}
      >
        {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
      </button>
      <span role="status">{failed ? uiText("请手动复制") : copied ? uiText("已复制") : ""}</span>
    </div>
  );
}

export function GuidePage() {
  const language = useLanguage();
  const copy = GUIDE_COPY[language];
  const title = uiText("使用指南");
  const shortcutsTitle = uiText("键盘快捷键");
  const [route, setRoute] = useState(readRoute);
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase();
  const active = route.chapter;
  const topic = active === "shortcuts" ? undefined : copy.topics[active];
  const chapterTitle = (id: Chapter) => id === "shortcuts" ? shortcutsTitle : copy.topics[id].title;
  const next = chapters[chapters.indexOf(active) + 1];
  const illustration = active === "quick-start" ? startArt : active === "accounts" ? accountsArt : active === "browser" ? browserArt : undefined;
  const heading = useRef<HTMLHeadingElement>(null);
  const initial = useRef(true);
  const isMac = isMacPlatform();
  const results = search ? GUIDE_TOPICS.flatMap(id => copy.topics[id].entries.filter(entry =>
    [copy.topics[id].title, entry.title, entry.text, entry.example].some(field => field?.toLocaleLowerCase().includes(search))
  ).map(entry => ({ chapter: id as Chapter, entry }))) : [];
  if (search) {
    for (const item of SHORTCUT_ITEMS) {
      const keys = (isMac ? item.macKeys : item.otherKeys).join("+");
      const label = uiText(item.label);
      if ([shortcutsTitle, label, keys].some(field => field.toLocaleLowerCase().includes(search))) {
        results.push({ chapter: "shortcuts", entry: { id: item.action, title: label, text: keys } });
      }
    }
  }
  const [appearance, setAppearance] = useState(() => readStoredAppearance());
  const [osDark, setOsDark] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)").matches : false
  );
  const resolvedTheme = resolveColorScheme(appearance.theme, osDark);

  useEffect(() => {
    document.title = `${title} | Pi Studio`;
  }, [title]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onMedia = (e: MediaQueryListEvent) => setOsDark(e.matches);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || APPEARANCE_STORAGE_KEYS.some((key) => key === e.key)) {
        const next = readStoredAppearance();
        setAppearance(next);
        applyAppearanceToDocument(next);
      }
    };
    mq.addEventListener("change", onMedia);
    window.addEventListener("storage", onStorage);
    return () => {
      mq.removeEventListener("change", onMedia);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => {
    const changed = () => { setQuery(""); setRoute(readRoute()); };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);

  useLayoutEffect(() => {
    const target = route.entry && document.getElementById(`entry-${route.entry}`);
    if (target) {
      (target.querySelector("summary") ?? target).focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    } else if (!initial.current) {
      window.scrollTo({ top: 0, behavior: "instant" });
      heading.current?.focus({ preventScroll: true });
    }
    initial.current = false;
  }, [route]);

  function toggleTheme() {
    const nextTheme = resolvedTheme === "dark" ? "light" : "dark";
    const next = { ...appearance, theme: nextTheme } as const;
    setAppearance(next);
    writeStoredAppearance(next);
    applyAppearanceToDocument(next);
  }

  const themeLabel = resolvedTheme === "dark" ? copy.themeToLight : copy.themeToDark;

  return (
    <>
      <header class="guide-header">
        <div class="guide-container guide-header-row">
          <span class="guide-brand">
            <img src="/favicon.svg" width="24" height="24" alt="" />
            <span>Pi Studio</span>
            <span class="guide-brand-sep" aria-hidden="true">/</span>
            <span class="guide-brand-sub">{title}</span>
          </span>
          <div class="guide-header-actions">
            <LanguageSelect />
            <button
              type="button"
              class="guide-theme-btn"
              onClick={toggleTheme}
              aria-label={themeLabel}
              title={themeLabel}
            >
              {resolvedTheme === "dark" ? <SunIcon size={15} /> : <MoonIcon size={15} />}
            </button>
            <a class="guide-workbench-link" href="/" aria-label={uiText("打开工作台")} title={uiText("打开工作台")}>
              <PanelRightIcon size={15} />
              <span>{uiText("打开工作台")}</span>
            </a>
          </div>
        </div>
      </header>

      <main class="guide-container guide-body">
        <nav class="guide-index" aria-label={copy.index}>
          <h2><BookOpenIcon size={15} />{copy.index}</h2>
          <ul>{chapters.map(id => {
            const Icon = topicIcons[id];
            return <li key={id}><a href={`#${id}`} aria-current={!search && active === id ? "page" : undefined}
              onClick={() => setQuery("")}><Icon size={16} />{chapterTitle(id)}</a></li>;
          })}</ul>
          <select aria-label={copy.index} class="guide-mobile-index" value={active}
            onChange={event => { setQuery(""); location.hash = event.currentTarget.value; }}>
            {chapters.map(id => <option key={id} value={id}>{chapterTitle(id)}</option>)}
          </select>
        </nav>
        <div class="guide-chapters">
          <label class="guide-search"><SearchIcon size={16} />
            <input type="search" value={query} placeholder={uiText("搜索指南")}
              aria-label={uiText("搜索指南")} onInput={e => setQuery(e.currentTarget.value)} />
          </label>
          {search ? <section class="guide-chapter">
            <h1>{uiText("搜索结果")}</h1>
            <p class="guide-summary" role="status">{uiText("找到 {0} 个主题", results.length)}</p>
            <ul class="guide-results">{results.map(({ chapter, entry }) =>
              <li key={chapter + entry.id}><a href={`#${chapter}/${entry.id}`} onClick={() => {
                setQuery("");
                if (location.hash === `#${chapter}/${entry.id}`) setRoute(readRoute());
              }}><span>{entry.title}</span><small>{chapterTitle(chapter)}</small></a></li>
            )}</ul>
          </section> : <article class="guide-chapter" key={active}>
            <header class={illustration ? "guide-lead is-illustrated" : "guide-lead"}><div>
            <h1 ref={heading} tabIndex={-1}>{chapterTitle(active)}</h1>
            <p class="guide-summary">{topic?.intro ?? copy.shortcutsHint}
              {active === "accounts" && <a class="guide-settings-link" href="/settings/providers">{uiText("前往 Provider 认证")}<ChevronRightIcon size={14} /></a>}
              {active === "browser" && <a class="guide-settings-link" href="/settings/computer-use">{uiText("浏览器与 Computer Use")}<ChevronRightIcon size={14} /></a>}
            </p>
            </div>
            {illustration && <img class="guide-illustration" src={illustration} alt="" width="640" height="300" />}
            </header>
            {topic ? active === "quick-start" ? <ol class="guide-steps">
              {topic.entries.map(entry => <li class="guide-step" id={`entry-${entry.id}`} key={entry.id} tabIndex={-1}>
                <h2>{entry.title}</h2><p>{entry.text}</p>
                {entry.example && <GuideExample value={entry.example} copyLabel={copy.copyExample} />}
                {entry.screenshot && <details class="guide-inline-figure"><summary>{copy.gallery.screenshots[entry.screenshot].title}</summary>
                  <GuideFigure screenshot={entry.screenshot} language={language} copy={copy.gallery} />
                </details>}
              </li>)}
            </ol> : <div class="guide-topics">
              {topic.entries.map((entry, index) => <details id={`entry-${entry.id}`} key={entry.id}
                open={route.entry ? route.entry === entry.id : index === 0}>
                <summary>{entry.title}<ChevronRightIcon size={16} /></summary>
                <div class="guide-topic-body"><p>{entry.text}</p>
                  {entry.example && <GuideExample value={entry.example} copyLabel={copy.copyExample} />}
                  {entry.screenshot && <GuideFigure screenshot={entry.screenshot} language={language} copy={copy.gallery} />}
                </div>
              </details>)}
            </div> : <dl class="guide-shortcuts">{SHORTCUT_ITEMS.map(item => {
              const keys = isMac ? item.macKeys : item.otherKeys;
              return <div key={item.action} id={`entry-${item.action}`} tabIndex={-1}><dt>{uiText(item.label)}</dt><dd>{keys.map(key => <kbd key={key}>{key}</kbd>)}</dd></div>;
            })}</dl>}
            {next && <footer class="guide-footer"><a href={`#${next}`}>{uiText("下一章")} · {chapterTitle(next)}<ChevronRightIcon size={15} /></a></footer>}
          </article>}
        </div>
      </main>
    </>
  );
}
