import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  BookOpenIcon, CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, FolderIcon,
  GitBranchIcon, GlobeIcon, ImageIcon, KeyboardIcon, KeyIcon, PanelRightIcon,
  SlidersIcon, SparklesIcon, TerminalIcon
} from "../components/Icons";
import {
  APPEARANCE_STORAGE_KEYS, applyAppearanceToDocument, readStoredAppearance, resolveColorScheme, writeStoredAppearance
} from "../lib/appearance";
import { useMacAppearance } from "../lib/use-mac-appearance";
import { uiText, useLanguage } from "../lib/i18n";
import { isMacPlatform, SHORTCUT_ITEMS } from "../lib/shortcuts";
import { GUIDE_COPY, GUIDE_TOPICS } from "./content";
import { GuideFigure } from "./GuideFigure";
import { GuideChapterArt } from "./GuideChapterArt";
import { GuideShortcuts, shortcutGuideId } from "./GuideShortcuts";
import { GuideTopbar, type GuideSearchResult } from "./GuideTopbar";
import heroArt from "./images/guide-workbench-poster.jpg";

const chapters = [...GUIDE_TOPICS, "shortcuts"] as const;
type Chapter = typeof chapters[number];

function readRoute() {
  const [slug, entry] = location.hash.slice(1).split("/");
  return { chapter: chapters.find(id => id === slug), entry };
}

function guideEntryTitle(entry?: string) {
  return entry ? document.getElementById(`entry-${entry}`)?.querySelector<HTMLElement>(".guide-destination") : null;
}

const topicIcons = {
  "quick-start": TerminalIcon, accounts: KeyIcon, browser: GlobeIcon, chats: FolderIcon,
  images: ImageIcon, workbench: PanelRightIcon, settings: SlidersIcon, shortcuts: KeyboardIcon
};

function GuideExample({ value, copyLabel, showLabel = false, prompt = false }: {
  value: string;
  copyLabel: string;
  showLabel?: boolean;
  prompt?: boolean;
}) {
  const [feedback, setFeedback] = useState<"copied" | "failed">();
  const timer = useRef<number>();
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function handleCopy() {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("copied");
      timer.current = window.setTimeout(() => setFeedback(undefined), 1800);
    } catch {
      setFeedback("failed");
    }
  }

  return <div class="guide-example-bar">
    <code class="guide-example" data-shell={!prompt && !value.startsWith("/") ? "true" : undefined}>{value}</code>
    <button type="button" class="guide-example-copy" aria-label={`${copyLabel} ${value}`} onClick={() => void handleCopy()}>
      {feedback === "copied" ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
      {showLabel && uiText("复制")}
    </button>
    <span role="status">{feedback === "failed" ? uiText("请手动复制") : feedback === "copied" ? uiText("已复制") : ""}</span>
  </div>;
}

/* One MediaQueryList for the whole page: the pointer path must not allocate on
 * every move. */
const reduceMotionQuery = typeof window === "undefined" ? undefined : window.matchMedia("(prefers-reduced-motion: reduce)");
const prefersReducedMotion = () => reduceMotionQuery?.matches ?? false;

/* Bounds are captured on enter, never measured during the move: the card shifts
 * under the pointer from these very variables, so re-measuring would feed back. */
const pointerBounds = new WeakMap<EventTarget, DOMRect>();

function trackPointer(event: PointerEvent, depth = 10) {
  if (event.pointerType === "touch" || prefersReducedMotion()) return;
  const el = event.currentTarget as HTMLElement;
  const bounds = pointerBounds.get(el) ?? el.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const x = (event.clientX - bounds.left) / bounds.width;
  const y = (event.clientY - bounds.top) / bounds.height;
  el.style.setProperty("--mx", `${(x * 100).toFixed(2)}%`);
  el.style.setProperty("--my", `${(y * 100).toFixed(2)}%`);
  el.style.setProperty("--px", `${((x - .5) * depth).toFixed(2)}px`);
  el.style.setProperty("--py", `${((y - .5) * depth).toFixed(2)}px`);
}

function enterPointer(event: PointerEvent) {
  pointerBounds.set(event.currentTarget as HTMLElement, (event.currentTarget as HTMLElement).getBoundingClientRect());
}

function resetPointer(event: PointerEvent) {
  const el = event.currentTarget as HTMLElement;
  pointerBounds.delete(el);
  el.style.setProperty("--px", "0px");
  el.style.setProperty("--py", "0px");
}

export function GuidePage() {
  const language = useLanguage();
  const copy = GUIDE_COPY[language];
  const title = uiText("使用指南");
  const [route, setRoute] = useState(readRoute);
  const [appearance, setAppearance] = useState(readStoredAppearance);
  const [browserDark, setBrowserDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  const macAppearance = useMacAppearance(true, appearance.theme === "macos");
  const scheme = resolveColorScheme(appearance.theme, browserDark, macAppearance?.scheme);
  const [macKeys, setMacKeys] = useState(isMacPlatform);
  const [shortcutQuery, setShortcutQuery] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const initial = useRef(true);
  const active = route.chapter;
  const illustrated = active && active !== "shortcuts" && active !== "accounts" ? active : undefined;
  const topic = active && active !== "shortcuts" ? copy.topics[active] : undefined;
  const chapterTitle = (id: Chapter) => id === "shortcuts" ? uiText("键盘快捷键") : copy.topics[id].title;
  const chapterIndex = active ? chapters.indexOf(active) : -1;
  const previous = chapterIndex > 0 ? chapters[chapterIndex - 1] : undefined;
  const next = chapterIndex >= 0 ? chapters[chapterIndex + 1] : undefined;
  const chapterEntries = () => topic?.entries.map(entry => {
    const href = `#${active}/${entry.id}`;
    return <li key={entry.id}><a href={href} aria-current={route.entry === entry.id ? "location" : undefined}
      onClick={event => {
        if (location.hash === href) { event.preventDefault(); navigate(href); }
        event.currentTarget.closest("details")?.removeAttribute("open");
      }}>{entry.title}</a></li>;
  });

  function navigate(href: string) {
    if (location.hash === href) {
      setShortcutQuery("");
      setRoute(readRoute());
    } else location.hash = href;
  }

  function search(text: string): GuideSearchResult[] {
    const query = text.trim().toLowerCase();
    const terms = query.split(/\s+/);
    const matches = (...fields: Array<string | undefined>) => {
      const combined = fields.join(" ").toLowerCase();
      return terms.every(term => combined.includes(term));
    };
    const results = GUIDE_TOPICS.flatMap(id => copy.topics[id].entries
      .filter(entry => matches(chapterTitle(id), entry.title, entry.text, entry.example, entry.path?.join(" "),
        entry.steps?.join(" "), entry.note, entry.action?.label))
      .map(entry => {
        const excerpt = [entry.text, ...(entry.steps ?? []), entry.note].find(line => line && matches(line));
        return { href: `#${id}/${entry.id}`, title: entry.title, chapter: chapterTitle(id), text: excerpt ?? entry.text };
      }));
    for (const item of SHORTCUT_ITEMS) {
      const label = uiText(item.label);
      const keys = (macKeys ? item.macKeys : item.otherKeys).join(" + ");
      if (matches(chapterTitle("shortcuts"), label, item.macKeys.join("+"), item.otherKeys.join("+"))) {
        results.push({ href: `#shortcuts/${shortcutGuideId(item)}`, title: label, chapter: chapterTitle("shortcuts"), text: keys });
      }
    }
    const score = (label: string) => label.toLowerCase() === query ? 2 : Number(label.toLowerCase().includes(query));
    return results.sort((left, right) => score(right.title) - score(left.title));
  }

  useEffect(() => {
    document.title = `${active ? chapterTitle(active) : title} | Pi Studio`;
  }, [active, language]);

  useLayoutEffect(() => {
    applyAppearanceToDocument(appearance, scheme);
  }, [appearance, scheme]);

  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const canvas = document.createElement("canvas");
    const drawing = canvas.getContext("2d");
    if (!link || !drawing) return;
    canvas.width = canvas.height = 64;
    const colors = getComputedStyle(document.documentElement);
    drawing.clearRect(0, 0, 64, 64);
    drawing.fillStyle = colors.getPropertyValue("--accent").trim();
    drawing.beginPath();
    drawing.roundRect(0, 0, 64, 64, 13);
    drawing.fill();
    drawing.fillStyle = colors.getPropertyValue("--accent-ink").trim();
    drawing.font = "600 48px system-ui";
    drawing.textAlign = "center";
    drawing.textBaseline = "middle";
    drawing.fillText("π", 32, 31);
    link.type = "image/png";
    link.href = canvas.toDataURL("image/png");
  }, [appearance, scheme]);

  useEffect(() => {
    const synchronize = (event: StorageEvent) => {
      if (event.key === null || APPEARANCE_STORAGE_KEYS.some(key => key === event.key)) {
        setAppearance(readStoredAppearance());
      }
    };
    const changed = () => { setShortcutQuery(""); setRoute(readRoute()); };
    const system = matchMedia("(prefers-color-scheme: dark)");
    const onSchemeChange = (event: MediaQueryListEvent) => setBrowserDark(event.matches);
    system.addEventListener("change", onSchemeChange);
    window.addEventListener("hashchange", changed);
    window.addEventListener("storage", synchronize);
    return () => {
      system.removeEventListener("change", onSchemeChange);
      window.removeEventListener("hashchange", changed);
      window.removeEventListener("storage", synchronize);
    };
  }, []);

  useLayoutEffect(() => {
    const target = guideEntryTitle(route.entry);
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start", behavior: "instant" });
    } else if (!initial.current) {
      window.scrollTo({ top: 0, behavior: "instant" });
      heading.current?.focus({ preventScroll: true });
    }
    initial.current = false;
  }, [route]);

  return <>
    <GuideTopbar active={active ? `#${active}` : "#home"}
      chapters={[{ href: "#home", title }, ...chapters.map(id => ({ href: `#${id}`, title: chapterTitle(id) }))]}
      appearance={appearance} scheme={scheme} canFollowMac={macAppearance?.supported === true} search={search} onNavigate={navigate}
      onSkipToContent={() => {
        const target = guideEntryTitle(route.entry) ?? heading.current;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView({ block: "start", behavior: "instant" });
      }}
      onAppearance={nextAppearance => {
        setAppearance(nextAppearance);
        writeStoredAppearance(nextAppearance);
      }} />

    {!active ? <main id="guide-main" class="guide-home">
      <section class="guide-container guide-hero">
        <div class="guide-hero-copy">
          <h1 ref={heading} class="guide-destination" tabIndex={-1}><span>{copy.home.title[0]}</span> <span>{copy.home.title[1]}</span></h1>
          <p>{copy.home.intro}</p>
          <div class="guide-poster-actions">
            <a class="guide-main-cta" href="#quick-start">{copy.home.start}<ChevronRightIcon size={18} /></a>
            <GuideExample value="piw" copyLabel={copy.copyExample} showLabel />
          </div>
        </div>
        <div class="guide-hero-art" aria-hidden="true" onPointerEnter={enterPointer} onPointerMove={event => trackPointer(event, 14)} onPointerLeave={resetPointer}>
          <img src={heroArt} width="1440" height="960" alt="" fetchpriority="high" />
        </div>
      </section>
      <section class="guide-container guide-launch" aria-labelledby="guide-launch-title">
        <h2 id="guide-launch-title">{copy.home.stepsLabel}</h2>
        <ol>
          {(["#quick-start/open", "#accounts", "#quick-start/ask"] as const).map((href, index) =>
            <li key={href}><a href={href}><span class="guide-step-number" aria-hidden="true">{index + 1}</span>
              <strong>{copy.home.steps[index]}</strong><ChevronRightIcon size={16} /></a></li>
          )}
        </ol>
      </section>
      <section class="guide-container guide-home-topics" aria-labelledby="guide-browse">
        <h2 id="guide-browse">{copy.home.browse}</h2>
        <ul class="guide-topic-grid">
          {chapters.map((id, index) => {
            const Icon = topicIcons[id];
            const inner = <>
              <span class="guide-topic-icon" aria-hidden="true"><Icon size={21} /></span>
              <h3>{id === "shortcuts" ? copy.home.lookUp : chapterTitle(id)}</h3>
              <p>{id === "shortcuts" ? copy.shortcutsHint : copy.topics[id].intro}</p>
            </>;
            return <li key={id} class="guide-topic-card" style={`--i:${index}`}
              onPointerEnter={enterPointer} onPointerMove={event => trackPointer(event, 8)} onPointerLeave={resetPointer}>
              {id === "accounts"
                ? <a class="guide-topic-main" href="#accounts">{inner}</a>
                : <a class="guide-topic-main" href={`#${id}`}>{inner}</a>}
              <span class="guide-topic-foot">
                {id === "workbench" && <a class="guide-topic-chip" href="#workbench/git"><GitBranchIcon size={14} />{copy.home.review}</a>}
                <span class="guide-topic-go" aria-hidden="true"><ChevronRightIcon size={16} /></span>
              </span>
            </li>;
          })}
        </ul>
      </section>
    </main> : <main id="guide-main" class="guide-container guide-chapter-page">
      <div class="guide-breadcrumb"><a href="#home">{title}</a><ChevronRightIcon size={13} /><span aria-current="page">{chapterTitle(active)}</span></div>
      <header class="guide-lead">
        <div class="guide-lead-copy">
          <h1 ref={heading} class="guide-destination" tabIndex={-1}>{chapterTitle(active)}</h1>
          <p>{topic?.intro ?? copy.shortcutsHint}</p>
          {active === "accounts" && <a class="guide-main-cta" href="/settings/providers">
            {uiText("前往 Provider 认证")}<ChevronRightIcon size={17} />
          </a>}
          {active === "browser" && <a class="guide-main-cta" href="/settings/computer-use">{uiText("浏览器与 Computer Use")}<ChevronRightIcon size={16} /></a>}
        </div>
        {active === "accounts" && <div class="guide-account-map">
          <div class="guide-account-hub" aria-hidden="true"><SparklesIcon size={29} /></div>
          <ul>
            {([
              { id: "chatgpt", label: language === "zh-CN" ? "已有账号" : "Existing account", icon: KeyIcon },
              { id: "gemini", label: "API Key", icon: TerminalIcon },
              { id: "endpoints", label: language === "zh-CN" ? "自定义端点" : "Custom endpoint", icon: SlidersIcon }
            ] as const).map(({ id, label, icon: Icon }) =>
              <li key={id}><a href={`#accounts/${id}`} onClick={() => {
                if (location.hash === `#accounts/${id}`) navigate(location.hash);
              }}><Icon size={18} /><span>{label}</span><ChevronRightIcon size={15} /></a></li>
            )}
          </ul>
        </div>}
        {illustrated && <GuideChapterArt chapter={illustrated} onRepeat={navigate} />}
        {active === "shortcuts" && <div class="guide-chapter-art">
          <div class="guide-chapter-plate" aria-hidden="true">
            <span class="guide-plate-num">08</span>
            <span class="guide-plate-icon"><KeyboardIcon size={28} /></span>
          </div>
        </div>}
      </header>
      {active === "shortcuts"
        ? <GuideShortcuts isMac={macKeys} onPlatform={setMacKeys} query={shortcutQuery} onQuery={setShortcutQuery} onJump={navigate} />
        : topic && <div class="guide-chapter-grid">
          <nav class="guide-page-index" aria-label={copy.onThisPage}>
            <div class="guide-wide-index">
              <h2><BookOpenIcon size={16} />{copy.onThisPage}</h2>
              <ul>{chapterEntries()}</ul>
            </div>
            <details class="guide-narrow-index">
              <summary><BookOpenIcon size={16} />{copy.onThisPage}<ChevronDownIcon size={15} /></summary>
              <ul>{chapterEntries()}</ul>
            </details>
          </nav>
          <div class="guide-entries">
            {topic.entries.map((entry, index) => <section key={entry.id} id={`entry-${entry.id}`} style={`--i:${index}`}
              onPointerEnter={enterPointer} onPointerMove={event => trackPointer(event, 6)} onPointerLeave={resetPointer}>
              <h2 class="guide-destination" tabIndex={-1}>{active === "quick-start" && <span class="guide-step-number" aria-hidden="true">{index + 1}</span>}{entry.title}</h2>
              {entry.path && <ol class="guide-ui-path" aria-label={language === "zh-CN" ? "操作路径" : "Navigation path"}>
                {entry.path.map((part, partIndex) => <li key={part}>{partIndex > 0 && <ChevronRightIcon size={13} />}<span>{part}</span></li>)}
              </ol>}
              <p class={entry.steps ? "guide-task-result" : undefined}>{entry.text}</p>
              {entry.steps && <ol class="guide-task-steps">{entry.steps.map(step => <li key={step}>{step}</li>)}</ol>}
              {entry.example && <GuideExample value={entry.example} prompt={entry.exampleKind === "prompt"}
                copyLabel={entry.exampleKind === "prompt" ? copy.copyPrompt : copy.copyExample} />}
              {entry.note && <p class="guide-task-note" role="note">{entry.note}</p>}
              {entry.action && <a class="guide-text-link" href={entry.action.href}>{entry.action.label}<ChevronRightIcon size={15} /></a>}
              {entry.screenshot && <GuideFigure screenshot={entry.screenshot} language={language} copy={copy.gallery} />}
            </section>)}
          </div>
        </div>}
      <nav class="guide-footer" aria-label={copy.index}>
        <a href={previous ? `#${previous}` : "#home"}><ChevronLeftIcon size={18} /><span><small>{copy.previous}</small>{previous ? chapterTitle(previous) : title}</span></a>
        <a href={next ? `#${next}` : "#home"}><span><small>{uiText("下一章")}</small>{next ? chapterTitle(next) : title}</span><ChevronRightIcon size={18} /></a>
      </nav>
    </main>}
  </>;
}
