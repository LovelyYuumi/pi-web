import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { CloseIcon, SearchIcon } from "../components/Icons";
import type { Language } from "../lib/i18n";
import type { GuideGalleryCopy } from "./content";
import { GUIDE_SCREENSHOTS, type GuideScreenshot } from "./screenshots";

interface GuideFigureProps {
  screenshot: GuideScreenshot;
  language: Language;
  copy: GuideGalleryCopy;
}

export function GuideFigure({ screenshot, language, copy }: GuideFigureProps) {
  const { title, alt, caption } = copy.screenshots[screenshot];
  const { width, height, sources } = GUIDE_SCREENSHOTS[screenshot];
  const src = sources[language];
  const isOverview = screenshot === "overview";
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    if (open && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [open]);

  return (
    <figure class={isOverview ? "guide-figure guide-overview" : "guide-figure guide-detail"} data-screenshot={screenshot}>
      <button
        class="guide-figure-open"
        type="button"
        aria-label={`${copy.enlarge} (${title})`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <span class="guide-figure-stage">
          <img
            src={src}
            alt={alt}
            width={width}
            height={height}
            loading={isOverview ? undefined : "lazy"}
            fetchpriority={isOverview ? "high" : undefined}
          />
        </span>
        <span class="guide-figure-bar" aria-hidden="true">
          <span class="guide-figure-title">{title}</span>
          <span class="guide-figure-action"><SearchIcon size={13} />{copy.enlarge}</span>
        </span>
      </button>
      <figcaption>{caption}</figcaption>

      {open ? (
        <dialog
          ref={dialog}
          class="guide-image-dialog"
          aria-labelledby={titleId}
          {...({ closedby: "any" } as Record<string, string>)}
          onClick={(e) => {
            if (e.target === e.currentTarget) e.currentTarget.close();
          }}
          onClose={() => setOpen(false)}
        >
          <div class="guide-image-shell">
            <div class="guide-image-head">
              <h1 id={titleId}>{title}</h1>
              <div class="guide-image-actions">
                <a href={src} target="_blank" rel="noopener noreferrer">{copy.original}</a>
                <form method="dialog">
                  <button type="submit" aria-label={copy.close} autofocus><CloseIcon size={15} /></button>
                </form>
              </div>
            </div>
            <div class="guide-image-frame">
              <img src={src} alt={alt} width={width} height={height} />
            </div>
            <p>{caption}</p>
          </div>
        </dialog>
      ) : null}
    </figure>
  );
}
