import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  BookOpenIcon,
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
import { uiText, useLanguage, type Language } from "../lib/i18n";
import { isMacPlatform, SHORTCUT_ITEMS } from "../lib/shortcuts";
import { GUIDE_COPY, GUIDE_TOPICS } from "./content";
import { GuideFigure } from "./GuideFigure";

const launchCommand = "piw";
const topicIcons = {
  "quick-start": TerminalIcon,
  chats: FolderIcon,
  images: ImageIcon,
  workbench: PanelRightIcon,
  settings: SlidersIcon
};

function useCurrentChapter(language: Language) {
  const [chapter, setChapter] = useState<string>(GUIDE_TOPICS[0]);

  useEffect(() => {
    const headings = Array.from(document.querySelectorAll<HTMLHeadingElement>(".guide-chapter h2")).reverse();
    let frame = 0;

    const syncChapter = () => {
      frame = 0;
      const atEnd = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
      const target = atEnd && headings.find(item => location.hash === `#${item.id}`);
      const targetTop = target ? target.getBoundingClientRect().top : -1;
      const heading = atEnd
        ? target && targetTop >= 0 && targetTop < innerHeight ? target : headings[0]
        : headings.find(item => item.getBoundingClientRect().top <= 150);
      setChapter(heading?.id ?? GUIDE_TOPICS[0]);
    };

    const scheduleSync = () => {
      if (!frame) frame = requestAnimationFrame(syncChapter);
    };

    syncChapter();
    window.addEventListener("scroll", scheduleSync, { passive: true });
    window.addEventListener("resize", scheduleSync);
    window.addEventListener("hashchange", scheduleSync);
    return () => {
      window.removeEventListener("scroll", scheduleSync);
      window.removeEventListener("resize", scheduleSync);
      window.removeEventListener("hashchange", scheduleSync);
      cancelAnimationFrame(frame);
    };
  }, [language]);

  return chapter;
}

function GuideExample({ value, copyLabel }: { value: string; copyLabel: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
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
    </div>
  );
}

export function GuidePage() {
  const language = useLanguage();
  const copy = GUIDE_COPY[language];
  const title = uiText("使用指南");
  const shortcutsTitle = uiText("键盘快捷键");
  const [copyResult, setCopyResult] = useState<"copied" | "failed">();
  const copyTimerRef = useRef<number | undefined>(undefined);
  const [appearance, setAppearance] = useState(() => readStoredAppearance());
  const [osDark, setOsDark] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)").matches : false
  );
  const currentChapter = useCurrentChapter(language);
  const isMac = isMacPlatform();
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
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);

  function toggleTheme() {
    const nextTheme = resolvedTheme === "dark" ? "light" : "dark";
    const next = { ...appearance, theme: nextTheme } as const;
    setAppearance(next);
    writeStoredAppearance(next);
    applyAppearanceToDocument(next);
  }

  async function copyLaunchCommand() {
    try {
      await navigator.clipboard.writeText(launchCommand);
      setCopyResult("copied");
      if (copyTimerRef.current) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopyResult(undefined), 2000);
    } catch {
      setCopyResult("failed");
    }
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
        <div class="guide-progress" aria-hidden="true" />
      </header>

      <main class="guide-container">
        <div class="guide-hero">
          <div class="guide-hero-head">
            <div class="guide-intro">
              <p class="guide-eyebrow">{copy.eyebrow}</p>
              <h1>{title}</h1>
              <p>{copy.intro}</p>
              <a class="guide-start" href="#quick-start">{copy.startLink}<ChevronRightIcon size={14} /></a>
            </div>

            <div class="guide-console">
              <div class="guide-console-header"><TerminalIcon size={14} />{copy.launchTitle}</div>
              <div class="guide-command">
                <span class="guide-command-prompt" aria-hidden="true">❯</span>
                <code>{launchCommand}</code>
                <button
                  type="button"
                  class={copyResult === "copied" ? "is-copied" : undefined}
                  onClick={() => void copyLaunchCommand()}
                >
                  {copyResult === "copied" ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  <span>{copyResult === "copied" ? uiText("已复制") : uiText("复制")}</span>
                </button>
              </div>
              <p role="status">
                {copyResult === "copied" ? uiText("已复制") : copyResult === "failed" ? copy.copyFailed : copy.launchHint}
              </p>
            </div>
          </div>
          <GuideFigure screenshot="overview" language={language} copy={copy.gallery} />
        </div>

        <div class="guide-body">
          <nav class="guide-index" aria-labelledby="guide-contents">
            <h2 id="guide-contents" tabIndex={-1}><BookOpenIcon size={15} />{copy.index}</h2>
            <ul>
              {GUIDE_TOPICS.map((id) => {
                const Icon = topicIcons[id];
                return (
                  <li key={id}>
                    <a href={`#${id}`} aria-current={currentChapter === id ? "location" : undefined}>
                      <Icon size={14} />{copy.topics[id].title}
                    </a>
                  </li>
                );
              })}
              <li>
                <a href="#shortcuts" aria-current={currentChapter === "shortcuts" ? "location" : undefined}>
                  <KeyboardIcon size={14} />{shortcutsTitle}
                </a>
              </li>
            </ul>
          </nav>

          <div class="guide-chapters">
            {GUIDE_TOPICS.map((id, idx) => {
              const topic = copy.topics[id];
              const isSteps = id === "quick-start";
              const Entries = isSteps ? "ol" : "ul";
              return (
                <section class="guide-chapter" key={id}>
                  <div class="guide-chapter-head">
                    <span class="guide-chapter-num" aria-hidden="true">{String(idx + 1).padStart(2, "0")}</span>
                    <h2 id={id} tabIndex={-1}>{topic.title}</h2>
                  </div>
                  <Entries class={isSteps ? "guide-steps" : "guide-entry-grid"} role={isSteps ? undefined : "list"}>
                    {topic.entries.map((entry) => (
                      <li key={entry.title} class={isSteps ? "guide-step" : `guide-entry ${entry.screenshot ? "is-featured" : ""}`}>
                        <h3>{entry.title}</h3>
                        <p>{entry.text}</p>
                        {entry.example ? <GuideExample value={entry.example} copyLabel={copy.copyExample} /> : null}
                        {entry.screenshot ? <GuideFigure screenshot={entry.screenshot} language={language} copy={copy.gallery} /> : null}
                      </li>
                    ))}
                  </Entries>
                </section>
              );
            })}

            <section class="guide-chapter">
              <div class="guide-chapter-head">
                <span class="guide-chapter-num" aria-hidden="true">{String(GUIDE_TOPICS.length + 1).padStart(2, "0")}</span>
                <h2 id="shortcuts" tabIndex={-1}>{shortcutsTitle}</h2>
              </div>
              <dl class="guide-shortcuts">
                {SHORTCUT_ITEMS.map((item) => {
                  const keys = isMac ? item.macKeys : item.otherKeys;
                  return (
                    <div key={`${item.action}-${keys.join("+")}`}>
                      <dt>{uiText(item.label)}</dt>
                      <dd>{keys.map((key) => <kbd key={key}>{key}</kbd>)}</dd>
                    </div>
                  );
                })}
              </dl>
              <p class="guide-shortcuts-hint">{copy.shortcutsHint}</p>
            </section>
          </div>
        </div>

        <footer class="guide-footer">
          <a href="#guide-contents">{copy.backToIndex}</a>
          <a class="guide-footer-workbench" href="/">{uiText("打开工作台")}<ChevronRightIcon size={14} /></a>
        </footer>
      </main>
    </>
  );
}
