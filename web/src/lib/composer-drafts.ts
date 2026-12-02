import { useState } from "preact/hooks";
import type { ImageContent } from "@shared/types";

interface Draft {
  text: string;
  images: ImageContent[];
  sending: boolean;
  reading: boolean;
  attachmentNotice: string;
}

const EMPTY: Draft = { text: "", images: [], sending: false, reading: false, attachmentNotice: "" };

export function joinDraftText(first: string, second: string): string {
  return first && second ? `${first}\n${second}` : first || second;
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
    if (next.text || next.images.length || next.sending || next.reading || next.attachmentNotice) {
      this.sessions.set(key, next);
    } else {
      this.sessions.delete(key);
    }
    this.onChange();
  }

  async send(key: string, deliver: (text: string, images: ImageContent[]) => Promise<void>) {
    const draft = this.get(key);
    if (draft.sending || draft.reading || (!draft.text.trim() && !draft.images.length)) return;
    this.update(key, { text: "", images: [], sending: true, attachmentNotice: "" });
    try {
      await deliver(draft.text, draft.images);
    } catch (err) {
      const current = this.get(key);
      this.update(key, {
        text: joinDraftText(draft.text, current.text),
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
