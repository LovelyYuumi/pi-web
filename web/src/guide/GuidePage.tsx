import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import {
  BookOpenIcon,
  ChevronRightIcon,
  CopyIcon,
  FolderIcon,
  ImageIcon,
  KeyboardIcon,
  PanelRightIcon,
  SlidersIcon,
  TerminalIcon
} from "../components/Icons";
import { LanguageSelect } from "../components/LanguageSelect";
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
    const headings = Array.from(document.querySelectorAll<HTMLHeadingElement>(".guide-chapter > h2")).reverse();
    let frame = 0;

    const syncChapter = () => {
      frame = 0;
      const atEnd = scrollY > 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 2;
      const target = atEnd && headings.find(item => location.hash === `#${item.id}`);
      const targetTop = target ? target.getBoundingClientRect().top : -1;
      const heading = atEnd
        ? target && targetTop >= 0 && targetTop < innerHeight ? target : headings[0]
        : headings.find(item => item.getBoundingClientRect().top <= 120);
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

export function GuidePage() {
  const language = useLanguage();
  const copy = GUIDE_COPY[language];
  const title = uiText("使用指南");
  const shortcutsTitle = uiText("键盘快捷键");
  const [copyResult, setCopyResult] = useState<"copied" | "failed">();
  const currentChapter = useCurrentChapter(language);
  const isMac = isMacPlatform();

  useEffect(() => {
    document.title = `${title} | Pi Studio`;
  }, [title]);

  useLayoutEffect(() => {
    document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);

  async function copyLaunchCommand() {
    try {
      await navigator.clipboard.writeText(launchCommand);
      setCopyResult("copied");
    } catch {
      setCopyResult("failed");
    }
  }

  return (
    <>
      <header class="guide-header">
        <div class="guide-frame guide-header-row">
          <span class="guide-brand"><img src="/favicon.svg" width="30" height="30" alt="" />Pi Studio</span>
          <div class="guide-header-actions">
            <LanguageSelect />
            <a class="guide-workbench-link" href="/" aria-label={uiText("打开工作台")} title={uiText("打开工作台")}>
              <PanelRightIcon />
              <span>{uiText("打开工作台")}</span>
            </a>
          </div>
        </div>
      </header>

      <main class="guide-frame">
        <div class="guide-hero">
          <div class="guide-hero-head">
            <div class="guide-intro">
              <h1>{title}</h1>
              <p>{copy.intro}</p>
              <a class="guide-start" href="#quick-start">{copy.startLink}<ChevronRightIcon /></a>
            </div>

            <div class="guide-console">
              <div class="guide-console-header"><TerminalIcon />{copy.launchTitle}</div>
              <div class="guide-command">
                <span class="guide-command-prompt" aria-hidden="true">❯</span>
                <code>{launchCommand}</code>
                <button type="button" onClick={() => void copyLaunchCommand()}>
                  <CopyIcon />{uiText("复制")}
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
            <h2 id="guide-contents" tabIndex={-1}><BookOpenIcon />{copy.index}</h2>
            <ul>
              {GUIDE_TOPICS.map((id) => {
                const Icon = topicIcons[id];
                return (
                  <li key={id}>
                    <a href={`#${id}`} aria-current={currentChapter === id ? "location" : undefined}>
                      <Icon />{copy.topics[id].title}
                    </a>
                  </li>
                );
              })}
              <li>
                <a href="#shortcuts" aria-current={currentChapter === "shortcuts" ? "location" : undefined}>
                  <KeyboardIcon />{shortcutsTitle}
                </a>
              </li>
            </ul>
          </nav>

          <div class="guide-chapters">
            {GUIDE_TOPICS.map((id) => {
              const topic = copy.topics[id];
              const Entries = id === "quick-start" ? "ol" : "ul";
              return (
                <section class="guide-chapter" key={id}>
                  <h2 id={id} tabIndex={-1}>{topic.title}</h2>
                  <Entries class="guide-entries" role={Entries === "ul" ? "list" : undefined}>
                    {topic.entries.map((entry) => (
                      <li key={entry.title}>
                        <h3>{entry.title}</h3>
                        <p>{entry.text}</p>
                        {entry.example ? <code class="guide-example">{entry.example}</code> : null}
                        {entry.screenshot ? <GuideFigure screenshot={entry.screenshot} language={language} copy={copy.gallery} /> : null}
                      </li>
                    ))}
                  </Entries>
                </section>
              );
            })}

            <section class="guide-chapter">
              <h2 id="shortcuts" tabIndex={-1}>{shortcutsTitle}</h2>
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
              <p>{copy.shortcutsHint}</p>
            </section>
          </div>
        </div>

        <footer class="guide-footer">
          <a href="#guide-contents">{copy.backToIndex}</a>
        </footer>
      </main>
    </>
  );
}
