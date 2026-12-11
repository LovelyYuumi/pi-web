import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import { selectLanguage, uiText, useLanguage, type Language } from "../lib/i18n";
import {
  applyAppearanceToDocument,
  readStoredAppearance,
  resolveActiveTheme,
  resolveColorScheme,
  selectColorSchemePrefs,
  selectPalettePrefs,
  writeStoredAppearance,
  type PaletteId
} from "../lib/appearance";
import { SHORTCUT_ITEMS, type ShortcutItem } from "../lib/shortcuts";
import {
  GUIDE_CONTENT,
  type ConnectTabId,
  type GuideSectionId
} from "./content";
import { BrandMark } from "../components/BrandMark";
import {
  ContextWindowSandbox,
  HeroKineticStage,
  MagpieFlowDiagram,
  UsageBarsShowcase,
  WorkbenchShowcaseDiagram
} from "./GuideVisuals";
import {
  ArrowUpIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  GlobeIcon,
  ImageIcon,
  KeyboardIcon,
  MonitorIcon,
  MoonIcon,
  SearchIcon,
  SparklesIcon,
  SunIcon
} from "../components/Icons";
import overviewZh from "./images/overview-zh.jpg";
import overviewEn from "./images/overview-en.jpg";
import imageZh from "./images/image-zh.jpg";
import imageEn from "./images/image-en.jpg";

interface SpotlightItem {
  id: string;
  kind: "section" | "command" | "shortcut";
  title: string;
  subtitle: string;
  sectionId: GuideSectionId;
  commandText?: string;
}

function readBrowserDark(): boolean {
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);
}

function readGuideAppearance() {
  const prefs = readStoredAppearance();
  const browserDark = readBrowserDark();
  const resolved = resolveColorScheme(prefs.theme, browserDark);
  const active = resolveActiveTheme(prefs, resolved);
  return { prefs, browserDark, resolved, active };
}

function detectMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true;
  return /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || "");
}

export function GuidePage() {
  const lang = useLanguage();
  const [appearance, setAppearance] = useState(() => readGuideAppearance().prefs);
  const [previewPalette, setPreviewPalette] = useState<PaletteId | null>(null);
  const browserDark = readBrowserDark();
  const storedResolvedScheme = resolveColorScheme(appearance.theme, browserDark);
  const storedActiveTheme = resolveActiveTheme(appearance, storedResolvedScheme);
  const effectiveAppearance = useMemo(() => {
    if (!previewPalette) return appearance;
    return selectPalettePrefs(appearance, storedResolvedScheme, previewPalette);
  }, [appearance, previewPalette, storedResolvedScheme]);
  const resolvedScheme = resolveColorScheme(effectiveAppearance.theme, browserDark);
  const activeTheme = resolveActiveTheme(effectiveAppearance, resolvedScheme);
  const scheme = activeTheme.effectiveScheme;
  const isPreviewingTheme = Boolean(previewPalette && previewPalette !== storedActiveTheme.palette);
  const [activeSection, setActiveSection] = useState<GuideSectionId>("quickstart");
  const [scrollProgress, setScrollProgress] = useState(0);
  const [scrolled, setScrolled] = useState(false);

  // Interactive controls state
  const [cliTab, setCliTab] = useState<"start" | "install" | "reset">("start");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [activeWizardStep, setActiveWizardStep] = useState(1);
  const [connectTab, setConnectTab] = useState<ConnectTabId>("magpie");
  const [activeCmdIdx, setActiveCmdIdx] = useState(0);

  // Shortcuts section state
  const [isMac, setIsMac] = useState(() => detectMacPlatform());
  const [shortcutGroup, setShortcutGroup] = useState<"all" | ShortcutItem["group"]>("all");
  const [shortcutQuery, setShortcutQuery] = useState("");

  // Spotlight search & image lightbox state
  const [spotlightOpen, setSpotlightOpen] = useState(false);
  const [spotlightQuery, setSpotlightQuery] = useState("");
  const [spotlightIdx, setSpotlightIdx] = useState(0);
  const spotlightInputRef = useRef<HTMLInputElement>(null);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);

  const copy = GUIDE_CONTENT[lang];

  // Sync document lang & title
  useEffect(() => {
    document.title = copy.pageTitle;
    document.documentElement.lang = lang;
  }, [copy.pageTitle, lang]);

  // Apply theme (or local preview) to document without clobbering stored system/macOS or custom palette preferences.
  useEffect(() => {
    const resolved = resolveColorScheme(effectiveAppearance.theme, readBrowserDark());
    applyAppearanceToDocument(effectiveAppearance, resolved);
  }, [effectiveAppearance]);

  // Sync live when the user switches palette/optical theme in another Pi Studio tab.
  useEffect(() => {
    const onStorage = () => {
      setAppearance(readStoredAppearance());
      setPreviewPalette(null);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const handleToggleScheme = useCallback(() => {
    setPreviewPalette(null);
    setAppearance((prev) => {
      const dark = readBrowserDark();
      const currentEffective = resolveActiveTheme(prev, resolveColorScheme(prev.theme, dark)).effectiveScheme;
      const nextScheme = currentEffective === "dark" ? "light" : "dark";
      const next = { ...prev, ...selectColorSchemePrefs(prev, nextScheme, dark) };
      writeStoredAppearance(next);
      return next;
    });
  }, []);

  const handlePreviewPalette = useCallback((nextPalette: PaletteId) => {
    setPreviewPalette(nextPalette);
  }, []);

  const handleApplyPreviewPalette = useCallback(() => {
    if (!previewPalette) return;
    setAppearance((prev) => {
      const dark = readBrowserDark();
      const currentScheme = resolveColorScheme(prev.theme, dark);
      const next = selectPalettePrefs(prev, currentScheme, previewPalette);
      writeStoredAppearance(next);
      return next;
    });
    setPreviewPalette(null);
  }, [previewPalette]);

  // Scroll progress bar & sticky chrome depth
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const top = window.scrollY;
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      setScrollProgress(Math.max(0, Math.min(1, top / max)));
      setScrolled(top > 24);
    };
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // Active section spy + scroll reveal choreography
  useEffect(() => {
    const sections = Array.from(document.querySelectorAll<HTMLElement>("[data-guide-section]"));
    if (sections.length === 0) return;

    const sectionObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        const top = visible[0]?.target.getAttribute("data-guide-section") as GuideSectionId | null;
        if (top) setActiveSection(top);
      },
      { rootMargin: "-22% 0px -56% 0px", threshold: [0.1, 0.35, 0.6] }
    );
    for (const sec of sections) sectionObserver.observe(sec);

    const reveals = Array.from(document.querySelectorAll<HTMLElement>("[data-reveal]"));
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      for (const el of reveals) el.classList.add("is-revealed");
      return () => sectionObserver.disconnect();
    }

    document.documentElement.classList.add("gd-motion-ready");
    const revealObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-revealed");
            revealObserver.unobserve(entry.target);
          }
        }
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.08 }
    );
    for (const el of reveals) revealObserver.observe(el);

    return () => {
      sectionObserver.disconnect();
      revealObserver.disconnect();
    };
  }, []);

  // Global keyboard shortcuts (Cmd/Ctrl+K for spotlight, Escape to close overlays)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSpotlightOpen((open) => !open);
        return;
      }
      if (e.key === "Escape") {
        if (lightbox) setLightbox(null);
        else if (spotlightOpen) setSpotlightOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightbox, spotlightOpen]);

  useEffect(() => {
    if (spotlightOpen) {
      setSpotlightQuery("");
      setSpotlightIdx(0);
      window.setTimeout(() => spotlightInputRef.current?.focus(), 20);
    }
  }, [spotlightOpen]);

  const handleToggleLang = useCallback(async () => {
    const next: Language = lang === "zh-CN" ? "en" : "zh-CN";
    await selectLanguage(next);
  }, [lang]);

  const handleCopy = useCallback((id: string, text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((prev) => (prev === id ? null : prev));
    }, 1700);
  }, []);

  const jumpToSection = useCallback((sectionId: GuideSectionId) => {
    const el = document.getElementById(sectionId);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    setActiveSection(sectionId);
  }, []);

  // Build spotlight search index
  const spotlightItems = useMemo<SpotlightItem[]>(() => {
    const list: SpotlightItem[] = [
      ...copy.nav.map((item) => ({
        id: `sec-${item.id}`,
        kind: "section" as const,
        title: item.label,
        subtitle:
          item.id === "quickstart"
            ? copy.quickstart.title
            : item.id === "connect"
              ? copy.connect.title
              : item.id === "workflows"
                ? copy.workflows.title
                : item.id === "controls"
                  ? copy.controls.title
                  : item.id === "insights"
                    ? copy.insights.title
                    : copy.shortcuts.title,
        sectionId: item.id
      })),
      ...copy.workflows.commands.map((cmd, idx) => ({
        id: `cmd-${idx}`,
        kind: "command" as const,
        title: `${cmd.cmd}  ${cmd.title}`,
        subtitle: cmd.summary,
        sectionId: "workflows" as const,
        commandText: cmd.cmd
      })),
      ...SHORTCUT_ITEMS.map((item, idx) => ({
        id: `key-${idx}`,
        kind: "shortcut" as const,
        title: uiText(item.label),
        subtitle: (isMac ? item.macKeys : item.otherKeys).join(" + "),
        sectionId: "shortcuts" as const
      }))
    ];
    return list;
  }, [copy, isMac]);

  const filteredSpotlight = useMemo(() => {
    const q = spotlightQuery.trim().toLowerCase();
    if (!q) return spotlightItems.slice(0, 10);
    return spotlightItems
      .filter((item) => item.title.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q))
      .slice(0, 12);
  }, [spotlightItems, spotlightQuery]);

  const activateSpotlightItem = useCallback(
    (item: SpotlightItem) => {
      setSpotlightOpen(false);
      if (item.kind === "command" && item.commandText) {
        const idx = copy.workflows.commands.findIndex((c) => c.cmd === item.commandText);
        if (idx >= 0) setActiveCmdIdx(idx);
      }
      jumpToSection(item.sectionId);
    },
    [copy.workflows.commands, jumpToSection]
  );

  // Shortcuts filter
  const filteredShortcuts = useMemo(() => {
    const q = shortcutQuery.trim().toLowerCase();
    return SHORTCUT_ITEMS.filter((item) => {
      if (shortcutGroup !== "all" && item.group !== shortcutGroup) return false;
      if (!q) return true;
      const label = uiText(item.label).toLowerCase();
      const keys = (isMac ? item.macKeys : item.otherKeys).join(" ").toLowerCase();
      return label.includes(q) || keys.includes(q);
    });
  }, [shortcutGroup, shortcutQuery, isMac, lang]);

  const activeCli = copy.hero.cliPresets.find((p) => p.id === cliTab) ?? copy.hero.cliPresets[0]!;
  const activeStepCopy = copy.quickstart.steps[activeWizardStep - 1] ?? copy.quickstart.steps[0]!;
  const activeConnect = copy.connect.methods.find((m) => m.id === connectTab) ?? copy.connect.methods[0]!;
  const activeCommand = copy.workflows.commands[activeCmdIdx] ?? copy.workflows.commands[0]!;

  const overviewSrc = lang === "en" ? overviewEn : overviewZh;
  const imageSrc = lang === "en" ? imageEn : imageZh;

  return (
    <div class="gd-shell" id="top">
      {/* Live top reading progress beam */}
      <div class="gd-progress-rail" aria-hidden="true">
        <div
          class="gd-progress-beam"
          style={{ transform: `scaleX(${scrollProgress})` }}
        />
      </div>

      {/* Floating Glass Capsule Topbar */}
      <header class={`gd-topbar${scrolled ? " is-scrolled" : ""}`}>
        <div class="gd-topbar-inner">
          <a href="#top" class="gd-brand" onClick={(e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: "smooth" }); }}>
            <BrandMark size={26} />
            <span class="gd-brand-name">Pi Studio</span>
          </a>

          <nav class="gd-nav" aria-label={lang === "en" ? "Guide sections" : "指南目录"}>
            {copy.nav.map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                class={`gd-nav-link${scrolled && activeSection === item.id ? " is-active" : ""}`}
                onClick={(e) => {
                  e.preventDefault();
                  jumpToSection(item.id);
                }}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <div class="gd-topbar-actions">
            <button
              type="button"
              class="gd-search-trigger"
              onClick={() => setSpotlightOpen(true)}
              aria-label={copy.topbar.searchButton}
            >
              <SearchIcon size={14} />
              <span class="gd-search-trigger-text">{copy.topbar.searchButton}</span>
              <kbd class="gd-mini-kbd">{isMac ? "⌘K" : "Ctrl K"}</kbd>
            </button>

            <button
              type="button"
              class="gd-icon-btn"
              aria-label={scheme === "dark" ? copy.topbar.themeLight : copy.topbar.themeDark}
              title={scheme === "dark" ? copy.topbar.themeLight : copy.topbar.themeDark}
              onClick={handleToggleScheme}
            >
              {scheme === "dark" ? <SunIcon size={15} /> : <MoonIcon size={15} />}
            </button>

            <button
              type="button"
              class="gd-lang-btn"
              onClick={() => void handleToggleLang()}
            >
              {copy.topbar.langSwitch}
            </button>

            <a href="/" class="gd-btn-primary gd-topbar-cta">
              {copy.topbar.openWorkbench}
            </a>
          </div>
        </div>
      </header>

      <main class="gd-main">
        {/* HERO SECTION */}
        <section class="gd-hero">
          <div class="gd-hero-aura" aria-hidden="true" />
          <div class="gd-hero-grid-bg" aria-hidden="true" />

          <div class="gd-container gd-hero-inner">
            <div class="gd-hero-copy">
              <h1 class="gd-hero-title">{copy.hero.headline}</h1>
              <p class="gd-hero-sub">{copy.hero.subline}</p>

              <div class="gd-hero-actions">
                <a
                  href="#quickstart"
                  class="gd-btn-primary gd-btn-lg"
                  onClick={(e) => {
                    e.preventDefault();
                    jumpToSection("quickstart");
                  }}
                >
                  {copy.hero.primaryCta}
                </a>
                <a
                  href="#workflows"
                  class="gd-btn-secondary gd-btn-lg"
                  onClick={(e) => {
                    e.preventDefault();
                    jumpToSection("workflows");
                  }}
                >
                  {copy.hero.secondaryCta}
                </a>
              </div>

              {/* Interactive CLI Quick-Copy Strip */}
              <div class="gd-cli-box">
                <div class="gd-cli-tabs" role="tablist">
                  {copy.hero.cliPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      role="tab"
                      aria-selected={cliTab === preset.id}
                      class={`gd-cli-tab${cliTab === preset.id ? " is-active" : ""}`}
                      onClick={() => setCliTab(preset.id)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div class="gd-cli-line">
                  <span class="gd-cli-prompt" aria-hidden="true">$</span>
                  <code class="gd-cli-code">{activeCli.command}</code>
                  <button
                    type="button"
                    class={`gd-copy-btn${copiedId === `cli-${activeCli.id}` ? " is-copied" : ""}`}
                    onClick={() => handleCopy(`cli-${activeCli.id}`, activeCli.command)}
                  >
                    {copiedId === `cli-${activeCli.id}` ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    <span>{copiedId === `cli-${activeCli.id}` ? copy.hero.copied : copy.hero.copy}</span>
                  </button>
                </div>
                <p class="gd-cli-note">{activeCli.note}</p>
              </div>
            </div>

            <div class="gd-hero-visual">
              <HeroKineticStage copy={copy.hero} lang={lang} />
            </div>
          </div>
        </section>

        {/* SECTION 1: 6-STEP ONBOARDING JOURNEY */}
        <section id="quickstart" data-guide-section="quickstart" class="gd-section" data-reveal>
          <div class="gd-container">
            <div class="gd-section-head">
              <h2>{copy.quickstart.title}</h2>
              <p>{copy.quickstart.subline}</p>
            </div>

            <div class="gd-journey">
              <div class="gd-step-rail" role="tablist" aria-label={copy.quickstart.title}>
                {copy.quickstart.steps.map((s) => (
                  <button
                    key={s.step}
                    type="button"
                    role="tab"
                    aria-selected={activeWizardStep === s.step}
                    class={`gd-step-pill${activeWizardStep === s.step ? " is-active" : ""}${s.step < activeWizardStep ? " is-past" : ""}`}
                    onClick={() => setActiveWizardStep(s.step)}
                  >
                    <span class="gd-step-num">{s.step}</span>
                    <span class="gd-step-label">{s.title}</span>
                  </button>
                ))}
              </div>

              <div class="gd-step-stage" key={activeWizardStep}>
                <div class="gd-step-stage-left">
                  <span class="gd-step-big-num" aria-hidden="true">0{activeStepCopy.step}</span>
                  <div class="gd-step-title-row">
                    <h3>{activeStepCopy.title}</h3>
                    {activeStepCopy.step === 5 ? (
                      <span class="gd-step-opt-badge">{lang === "en" ? "Optional" : "可选"}</span>
                    ) : null}
                  </div>
                  <p class="gd-step-summary">{activeStepCopy.summary}</p>
                  <p class="gd-step-detail">{activeStepCopy.detail}</p>
                  <div class="gd-step-tip">
                    <SparklesIcon size={14} />
                    <span>{activeStepCopy.highlight}</span>
                  </div>
                </div>

                <div class="gd-step-stage-right">
                  <div class="gd-step-meter">
                    {copy.quickstart.steps.map((s) => (
                      <button
                        key={s.step}
                        type="button"
                        class={`gd-meter-row${activeWizardStep === s.step ? " is-active" : ""}`}
                        onClick={() => setActiveWizardStep(s.step)}
                      >
                        <span class="gd-meter-idx">{s.step}</span>
                        <span class="gd-meter-title">{s.title}</span>
                        <span class="gd-meter-state">
                          {s.step < activeWizardStep ? <CheckIcon size={13} /> : s.step === activeWizardStep ? "●" : ""}
                        </span>
                      </button>
                    ))}
                  </div>
                  <p class="gd-replay-note">{copy.quickstart.replayNote}</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 2: 4 CONNECTION METHODS + MAGPIE ARCHITECTURE */}
        <section id="connect" data-guide-section="connect" class="gd-section gd-section-tinted" data-reveal>
          <div class="gd-container">
            <div class="gd-section-head">
              <h2>{copy.connect.title}</h2>
              <p>{copy.connect.subline}</p>
            </div>

            <div class="gd-connect-tabs" role="tablist">
              {copy.connect.methods.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={connectTab === m.id}
                  class={`gd-connect-tab${connectTab === m.id ? " is-active" : ""}`}
                  onClick={() => setConnectTab(m.id)}
                >
                  <span>{m.name}</span>
                  <span class="gd-tab-badge">{m.badge}</span>
                </button>
              ))}
            </div>

            <div class="gd-connect-panel" key={connectTab}>
              <div class="gd-connect-copy">
                <h3>{activeConnect.headline}</h3>
                <p class="gd-connect-summary">{activeConnect.summary}</p>
                <ul class="gd-point-list">
                  {activeConnect.points.map((pt) => (
                    <li key={pt}>
                      <span class="gd-point-ico"><CheckIcon size={13} /></span>
                      <span>{pt}</span>
                    </li>
                  ))}
                </ul>
                <div class="gd-action-hint">{activeConnect.actionHint}</div>
              </div>

              <div class="gd-connect-visual">
                {connectTab === "magpie" ? (
                  <MagpieFlowDiagram labels={copy.connect.flowLabels} />
                ) : (
                  <button
                    type="button"
                    class="gd-media-frame"
                    onClick={() => setLightbox({ src: overviewSrc, alt: activeConnect.headline })}
                  >
                    <img src={overviewSrc} alt={activeConnect.headline} loading="lazy" />
                    <span class="gd-media-zoom">{copy.workflows.zoomHint}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 3: INTERACTIVE SLASH COMMAND PLAYGROUND + WORKBENCH POSTER */}
        <section id="workflows" data-guide-section="workflows" class="gd-section" data-reveal>
          <div class="gd-container">
            <div class="gd-section-head">
              <h2>{copy.workflows.title}</h2>
              <p>{copy.workflows.subline}</p>
            </div>

            <div class="gd-cmd-layout">
              <div class="gd-cmd-list" role="tablist">
                {copy.workflows.commands.map((item, idx) => (
                  <button
                    key={item.cmd}
                    type="button"
                    role="tab"
                    aria-selected={activeCmdIdx === idx}
                    class={`gd-cmd-btn${activeCmdIdx === idx ? " is-active" : ""}`}
                    onClick={() => setActiveCmdIdx(idx)}
                  >
                    <code class="gd-cmd-token">{item.cmd}</code>
                    <span class="gd-cmd-name">{item.title}</span>
                  </button>
                ))}
              </div>

              <div class="gd-cmd-detail" key={activeCommand.cmd}>
                <div class="gd-cmd-detail-top">
                  <div>
                    <code class="gd-cmd-hero-token">{activeCommand.cmd}</code>
                    <h3>{activeCommand.title}</h3>
                  </div>
                  <button
                    type="button"
                    class={`gd-copy-btn${copiedId === `cmd-${activeCommand.cmd}` ? " is-copied" : ""}`}
                    onClick={() => handleCopy(`cmd-${activeCommand.cmd}`, activeCommand.example)}
                  >
                    {copiedId === `cmd-${activeCommand.cmd}` ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                    <span>{copiedId === `cmd-${activeCommand.cmd}` ? copy.workflows.copiedCmd : copy.workflows.copyCmd}</span>
                  </button>
                </div>

                <p class="gd-cmd-summary">{activeCommand.summary}</p>

                <div class="gd-cmd-block">
                  <span class="gd-cmd-block-label">{copy.workflows.exampleLabel}</span>
                  <code class="gd-cmd-example">{activeCommand.example}</code>
                </div>

                <div class="gd-cmd-outcome">
                  <span class="gd-cmd-block-label">{copy.workflows.outcomeLabel}</span>
                  <p>{activeCommand.outcome}</p>
                </div>
              </div>
            </div>

            {/* Live Theme-Reactive 3-Column Workbench Visual Showcase */}
            <div class="gd-workbench-showcase" data-reveal>
              <div class="gd-workbench-showcase-head">
                <h3>{copy.workflows.galleryTitle}</h3>
                <p>{copy.workflows.galleryCaption}</p>
              </div>
              <WorkbenchShowcaseDiagram
                lang={lang}
                activePalette={activeTheme.palette}
                onSelectPalette={handlePreviewPalette}
                isPreviewing={isPreviewingTheme}
                onApplyPalette={handleApplyPreviewPalette}
              />
            </div>
          </div>
        </section>

        {/* SECTION 4: BROWSER CONTROL, COMPUTER USE & MULTI-SOURCE IMAGE STUDIO (ASYMMETRIC BENTO) */}
        <section id="controls" data-guide-section="controls" class="gd-section gd-section-tinted" data-reveal>
          <div class="gd-container">
            <div class="gd-section-head">
              <h2>{copy.controls.title}</h2>
              <p>{copy.controls.subline}</p>
            </div>

            <div class="gd-bento">
              {/* Browser Control */}
              <article class="gd-bento-tile is-browser">
                <div class="gd-tile-head">
                  <span class="gd-tile-icon"><GlobeIcon size={18} /></span>
                  <h3>{copy.controls.browser.title}</h3>
                </div>
                <p class="gd-tile-summary">{copy.controls.browser.summary}</p>
                <div class="gd-tag-row">
                  {copy.controls.browser.channels.map((ch) => (
                    <span key={ch} class="gd-tag">{ch}</span>
                  ))}
                </div>
                <ol class="gd-ordered-list">
                  {copy.controls.browser.steps.map((st, idx) => (
                    <li key={idx}>
                      <span class="gd-ord-num">{idx + 1}</span>
                      <span>{st}</span>
                    </li>
                  ))}
                </ol>
              </article>

              {/* Computer Use */}
              <article class="gd-bento-tile is-desktop">
                <div class="gd-tile-head">
                  <span class="gd-tile-icon"><MonitorIcon size={18} /></span>
                  <h3>{copy.controls.desktop.title}</h3>
                </div>
                <p class="gd-tile-summary">{copy.controls.desktop.summary}</p>
                <p class="gd-approval-callout">{copy.controls.desktop.approvalNote}</p>
                <div class="gd-platform-list">
                  {copy.controls.desktop.platforms.map((pl) => (
                    <div key={pl.name} class="gd-platform-row">
                      <strong>{pl.name}</strong>
                      <span>{pl.note}</span>
                    </div>
                  ))}
                </div>
              </article>

              {/* Multi-Source Image Generation (Full-width bottom tile) */}
              <article class="gd-bento-tile is-images">
                <div class="gd-images-left">
                  <div class="gd-tile-head">
                    <span class="gd-tile-icon"><ImageIcon size={18} /></span>
                    <h3>{copy.controls.images.title}</h3>
                  </div>
                  <p class="gd-tile-summary">{copy.controls.images.summary}</p>
                  <div class="gd-pipeline-label">{copy.controls.images.pipelineLabel}</div>
                  <div class="gd-pipeline-grid">
                    {copy.controls.images.pipeline.map((stage) => (
                      <div key={stage.label} class="gd-pipeline-step">
                        <strong>{stage.label}</strong>
                        <span>{stage.detail}</span>
                      </div>
                    ))}
                  </div>
                  <p class="gd-qoder-note">{copy.controls.images.qoderNote}</p>
                </div>

                <div class="gd-images-right">
                  <button
                    type="button"
                    class="gd-media-frame"
                    onClick={() => setLightbox({ src: imageSrc, alt: copy.controls.images.title })}
                  >
                    <img src={imageSrc} alt={copy.controls.images.title} loading="lazy" />
                    <span class="gd-media-zoom">{copy.workflows.zoomHint}</span>
                  </button>
                  <div class="gd-media-caption">
                    <code>/generate-image</code>
                    <span>{lang === "en" ? "Saves directly into .pi-studio-images/ with inline lightbox" : "自动保存至 .pi-studio-images/ 并在对话内直出灯箱预览"}</span>
                  </div>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* SECTION 5: CONTEXT WINDOW, LOCAL USAGE ANALYTICS & CLEAN STORAGE */}
        <section id="insights" data-guide-section="insights" class="gd-section" data-reveal>
          <div class="gd-container">
            <div class="gd-section-head">
              <h2>{copy.insights.title}</h2>
              <p>{copy.insights.subline}</p>
            </div>

            <div class="gd-insights-grid">
              {/* Interactive Context Window Sandbox */}
              <article class="gd-insight-card">
                <h3>{copy.insights.contextCard.title}</h3>
                <p class="gd-tile-summary">{copy.insights.contextCard.summary}</p>
                <ContextWindowSandbox copy={copy.insights.contextCard} lang={lang} />
              </article>

              {/* Local Usage Analytics */}
              <article class="gd-insight-card">
                <h3>{copy.insights.usageCard.title}</h3>
                <p class="gd-tile-summary">{copy.insights.usageCard.summary}</p>
                <UsageBarsShowcase previewBadge={copy.insights.usageCard.previewBadge} />
                <div class="gd-metric-rows">
                  {copy.insights.usageCard.metrics.map((m) => (
                    <div key={m.label} class="gd-metric-row">
                      <strong>{m.label}</strong>
                      <span>{m.desc}</span>
                    </div>
                  ))}
                </div>
                <p class="gd-privacy-note">{copy.insights.usageCard.privacyNote}</p>
              </article>
            </div>

            {/* Clean Storage Strip */}
            <div class="gd-storage-strip" data-reveal>
              <div class="gd-storage-head">
                <h3>{copy.insights.storageCard.title}</h3>
                <p>{copy.insights.storageCard.summary}</p>
              </div>
              <div class="gd-storage-paths">
                {copy.insights.storageCard.paths.map((item) => (
                  <div key={item.path} class="gd-storage-cell">
                    <code>{item.path}</code>
                    <span>{item.desc}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 6: INTERACTIVE KEYBOARD SHORTCUTS WALL */}
        <section id="shortcuts" data-guide-section="shortcuts" class="gd-section gd-section-tinted" data-reveal>
          <div class="gd-container">
            <div class="gd-section-head gd-section-head-row">
              <div>
                <h2>{copy.shortcuts.title}</h2>
                <p>{copy.shortcuts.subline}</p>
              </div>
              <div class="gd-os-toggle" role="radiogroup" aria-label="Platform">
                <button
                  type="button"
                  role="radio"
                  aria-checked={isMac}
                  class={`gd-os-btn${isMac ? " is-active" : ""}`}
                  onClick={() => setIsMac(true)}
                >
                  {copy.shortcuts.macLabel}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!isMac}
                  class={`gd-os-btn${!isMac ? " is-active" : ""}`}
                  onClick={() => setIsMac(false)}
                >
                  {copy.shortcuts.otherLabel}
                </button>
              </div>
            </div>

            <div class="gd-shortcuts-toolbar">
              <div class="gd-shortcut-search">
                <SearchIcon size={14} />
                <input
                  type="text"
                  placeholder={copy.shortcuts.searchPlaceholder}
                  value={shortcutQuery}
                  onInput={(e) => setShortcutQuery(e.currentTarget.value)}
                />
                {shortcutQuery ? (
                  <button
                    type="button"
                    class="gd-clear-btn"
                    aria-label={lang === "en" ? "Clear" : "清除"}
                    onClick={() => setShortcutQuery("")}
                  >
                    <CloseIcon size={12} />
                  </button>
                ) : null}
              </div>

              <div class="gd-shortcut-groups">
                {(["all", "布局导航", "会话与编辑", "终端与界面"] as const).map((grp) => (
                  <button
                    key={grp}
                    type="button"
                    class={`gd-filter-pill${shortcutGroup === grp ? " is-active" : ""}`}
                    onClick={() => setShortcutGroup(grp)}
                  >
                    {grp === "all" ? copy.shortcuts.allGroups : copy.shortcuts.groupLabels[grp]}
                  </button>
                ))}
              </div>
            </div>

            {filteredShortcuts.length === 0 ? (
              <div class="gd-empty-box">
                <KeyboardIcon size={18} />
                <span>{copy.shortcuts.emptyResult}</span>
              </div>
            ) : (
              <div class="gd-shortcut-grid">
                {filteredShortcuts.map((item, idx) => {
                  const keys = isMac ? item.macKeys : item.otherKeys;
                  return (
                    <div key={`${item.guideId ?? item.action}-${idx}`} class="gd-shortcut-card">
                      <span class="gd-shortcut-label">{uiText(item.label)}</span>
                      <span class="gd-keycaps">
                        {keys.map((k, kIdx) => (
                          <kbd key={kIdx} class="gd-keycap">{k}</kbd>
                        ))}
                      </span>
                    </div>
                  );
                })}
                {filteredShortcuts.length > 1 && filteredShortcuts.length % 2 === 1 ? (
                  <button
                    type="button"
                    class="gd-shortcut-card is-tip"
                    onClick={() => setSpotlightOpen(true)}
                  >
                    <span class="gd-shortcut-label">
                      {lang === "en" ? "Search this entire guide anytime" : "随时一键检索整篇使用指南"}
                    </span>
                    <span class="gd-keycaps">
                      <kbd class="gd-keycap">{isMac ? "⌘" : "Ctrl"}</kbd>
                      <kbd class="gd-keycap">K</kbd>
                    </span>
                  </button>
                ) : null}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* ARCHITECTURAL FOOTER */}
      <footer class="gd-footer">
        <div class="gd-container gd-footer-inner">
          <div class="gd-footer-brand">
            <BrandMark size={24} />
            <span>{copy.footer.tagline}</span>
          </div>
          <div class="gd-footer-links">
            <a href="/">{copy.footer.openStudio}</a>
            <a href="/settings/models">{copy.footer.openSettings}</a>
            <button
              type="button"
              class="gd-top-btn"
              onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
            >
              <ArrowUpIcon size={13} />
              <span>{copy.footer.backToTop}</span>
            </button>
          </div>
        </div>
      </footer>

      {/* SPOTLIGHT SEARCH MODAL (Cmd/Ctrl + K) */}
      {spotlightOpen ? (
        <div class="gd-modal-backdrop" onClick={() => setSpotlightOpen(false)}>
          <div
            class="gd-spotlight"
            role="dialog"
            aria-modal="true"
            aria-label={copy.topbar.searchButton}
            onClick={(e) => e.stopPropagation()}
          >
            <div class="gd-spotlight-input-row">
              <SearchIcon size={16} />
              <input
                ref={spotlightInputRef}
                type="text"
                placeholder={copy.spotlight.placeholder}
                value={spotlightQuery}
                onInput={(e) => {
                  setSpotlightQuery(e.currentTarget.value);
                  setSpotlightIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSpotlightIdx((i) => Math.min(filteredSpotlight.length - 1, i + 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSpotlightIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === "Enter" && filteredSpotlight[spotlightIdx]) {
                    e.preventDefault();
                    activateSpotlightItem(filteredSpotlight[spotlightIdx]!);
                  }
                }}
              />
              <button type="button" class="gd-clear-btn" onClick={() => setSpotlightOpen(false)}>
                <CloseIcon size={14} />
              </button>
            </div>

            <div class="gd-spotlight-results">
              {filteredSpotlight.length === 0 ? (
                <div class="gd-spotlight-empty">{copy.spotlight.empty}</div>
              ) : (
                filteredSpotlight.map((item, idx) => (
                  <button
                    key={item.id}
                    type="button"
                    class={`gd-spotlight-item${idx === spotlightIdx ? " is-selected" : ""}`}
                    onMouseEnter={() => setSpotlightIdx(idx)}
                    onClick={() => activateSpotlightItem(item)}
                  >
                    <span class="gd-spotlight-badge">
                      {item.kind === "section"
                        ? copy.spotlight.sectionBadge
                        : item.kind === "command"
                          ? copy.spotlight.commandBadge
                          : copy.spotlight.shortcutBadge}
                    </span>
                    <span class="gd-spotlight-text">
                      <strong>{item.title}</strong>
                      <span>{item.subtitle}</span>
                    </span>
                  </button>
                ))
              )}
            </div>

            <div class="gd-spotlight-foot">
              <span>{copy.spotlight.enterHint}</span>
              <span>{copy.spotlight.escHint}</span>
            </div>
          </div>
        </div>
      ) : null}

      {/* IMAGE LIGHTBOX */}
      {lightbox ? (
        <div class="gd-modal-backdrop is-dark" onClick={() => setLightbox(null)}>
          <div class="gd-lightbox" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              class="gd-lightbox-close"
              aria-label={lang === "en" ? "Close preview" : "关闭预览"}
              onClick={() => setLightbox(null)}
            >
              <CloseIcon size={18} />
            </button>
            <img src={lightbox.src} alt={lightbox.alt} />
          </div>
        </div>
      ) : null}
    </div>
  );
}
