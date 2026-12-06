import { useEffect, useState } from "preact/hooks";
import type { ImageContent } from "@shared/types";
import { promptMessage, type ComposerPrompt } from "./commands";

interface Draft {
  prompt: ComposerPrompt;
  images: ImageContent[];
  sending: boolean;
  reading: boolean;
  attachmentNotice: string;
}

const EMPTY: Draft = { prompt: [], images: [], sending: false, reading: false, attachmentNotice: "" };

export function joinDraftPrompts(first: ComposerPrompt, second: ComposerPrompt): ComposerPrompt {
  if (!first.length || !second.length) return first.length ? first : second;
  const prior = first.filter((part) => typeof part === "string" || !second.some((next) =>
    typeof next !== "string" && next.kind === part.kind));
  return prior.length ? [...prior, "\n", ...second] : second;
}

const STORAGE_KEY = "pi-studio:tab-prompts:v1";

function validPrompt(value: unknown): value is ComposerPrompt {
  return Array.isArray(value) && value.every(part => typeof part === "string" ||
    (part && typeof part === "object" && (part.kind === "skill" ? typeof part.name === "string" :
      ["image", "grill-me", "goal", "plan", "review", "export", "agent", "team"].includes(part.kind))));
}

export class ComposerDrafts {
  private readonly sessions = new Map<string, Draft>();
  private readonly files = new Map<string, string>();
  private saveTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly onChange: () => void, private readonly storage?: Storage) {
    try {
      const saved: unknown = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "{}");
      for (const [key, prompt] of Object.entries(saved ?? {})) {
        if (validPrompt(prompt) && prompt.length) this.sessions.set(key, { ...EMPTY, prompt });
      }
    } catch { /* Browser storage is optional. */ }
  }

  bindFile(runtimeKey: string, projectId: string, sessionFile?: string) {
    if (!sessionFile) return;
    const stableKey = JSON.stringify([projectId, sessionFile]);
    const previous = this.files.get(runtimeKey) ?? runtimeKey;
    if (previous === stableKey) return;
    const draft = this.sessions.get(previous);
    if (draft) {
      this.sessions.set(stableKey, draft);
      this.sessions.delete(previous);
    }
    this.files.set(runtimeKey, stableKey);
  }

  persist = () => {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.storage) return ![...this.sessions.values()].some(draft => draft.prompt.length);
    const prompts = [...this.sessions].filter(([, draft]) => draft.prompt.length).map(([key, draft]) => [key, draft.prompt]);
    try {
      if (prompts.length) this.storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(prompts)));
      else this.storage.removeItem(STORAGE_KEY);
      return true;
    } catch { return false; }
  };

  hasAttachments = () => [...this.sessions.values()].some(draft => draft.images.length || draft.reading);
  hasPendingInput = () => [...this.sessions.values()].some(draft => draft.prompt.length || draft.images.length || draft.reading);

  get(key: string): Readonly<Draft> {
    return this.sessions.get(this.files.get(key) ?? key) ?? EMPTY;
  }

  update(key: string, patch: Partial<Draft>) {
    const next = { ...this.get(key), ...patch };
    const id = this.files.get(key) ?? key;
    if (next.prompt.length || next.images.length || next.sending || next.reading || next.attachmentNotice) {
      this.sessions.set(id, next);
    } else {
      this.sessions.delete(id);
    }
    this.onChange();
    if (this.storage && patch.prompt !== undefined && !this.saveTimer)
      this.saveTimer = setTimeout(this.persist, 250);
  }

  async send(key: string, deliver: (text: string, images: ImageContent[]) => Promise<void>, allowEmptyText = false) {
    const draft = this.get(key);
    const message = promptMessage(draft.prompt);
    if (draft.sending || draft.reading || (!allowEmptyText && !message.trim() && !draft.images.length)) return;
    this.update(key, { prompt: EMPTY.prompt, images: [], sending: true, attachmentNotice: "" });
    try {
      await deliver(message, draft.images);
    } catch (err) {
      const current = this.get(key);
      this.update(key, {
        prompt: joinDraftPrompts(draft.prompt, current.prompt),
        images: [...draft.images, ...current.images]
      });
      throw err;
    } finally {
      this.update(key, { sending: false });
    }
  }
}

export function useComposerDrafts(persistPrompt = false) {
  const [, setRevision] = useState(0);
  const [drafts] = useState(() => {
    let storage: Storage | undefined;
    try { if (persistPrompt) storage = window.sessionStorage; } catch { /* private browsing */ }
    return new ComposerDrafts(() => setRevision(value => value + 1), storage);
  });
  const guardNavigation = persistPrompt && drafts.hasPendingInput();
  useEffect(() => {
    if (!guardNavigation) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      const saved = drafts.persist();
      if (!saved || drafts.hasAttachments()) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [drafts, guardNavigation]);
  useEffect(() => {
    if (!persistPrompt) return;
    const onVisibility = () => { if (document.hidden) drafts.persist(); };
    window.addEventListener("pagehide", drafts.persist);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      drafts.persist();
      window.removeEventListener("pagehide", drafts.persist);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [drafts, persistPrompt]);
  return drafts;
}
