import { useState } from "preact/hooks";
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

/** Lives with the workspace view, so drafts never enter browser storage. */
export class ComposerDrafts {
  private readonly sessions = new Map<string, Draft>();

  constructor(private readonly onChange: () => void) {}

  get(key: string): Readonly<Draft> {
    return this.sessions.get(key) ?? EMPTY;
  }

  update(key: string, patch: Partial<Draft>) {
    const next = { ...this.get(key), ...patch };
    if (next.prompt.length || next.images.length || next.sending || next.reading || next.attachmentNotice) {
      this.sessions.set(key, next);
    } else {
      this.sessions.delete(key);
    }
    this.onChange();
  }

  async send(key: string, deliver: (text: string, images: ImageContent[]) => Promise<void>) {
    const draft = this.get(key);
    const message = promptMessage(draft.prompt);
    if (draft.sending || draft.reading || (!message.trim() && !draft.images.length)) return;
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

export function useComposerDrafts() {
  const [, setRevision] = useState(0);
  return useState(() => new ComposerDrafts(() => setRevision(value => value + 1)))[0];
}
