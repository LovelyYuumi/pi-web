import { describe, expect, it, vi } from "vitest";
import type { ImageContent } from "../../src/shared/types.js";
import { ComposerDrafts } from "../../web/src/lib/composer-drafts.js";

const image: ImageContent = { type: "image", mimeType: "image/png", data: "AQID" };
const textAttachment = { id: "note", fileName: "note.txt", sanitized: "example", charCount: 7, redactedCount: 0, truncated: false };

describe("composer drafts", () => {
  it("moves input and attachments to an empty scope without mixing independent drafts", () => {
    const drafts = new ComposerDrafts(() => {});
    drafts.bindFile("source", "project", "first.jsonl");
    drafts.bindFile("destination", "standalone", "second.jsonl");
    drafts.update("source", { prompt: ["from project"], images: [image], textAttachments: [textAttachment] });
    drafts.update("destination", { prompt: ["existing draft"] });
    expect(drafts.moveInput("source", "destination")).toBe(false);
    expect(drafts.get("source").textAttachments).toEqual([textAttachment]);
    expect(drafts.get("destination").prompt).toEqual(["existing draft"]);

    drafts.update("destination", { prompt: [] });
    expect(drafts.moveInput("source", "destination")).toBe(true);
    expect(drafts.get("destination")).toMatchObject({
      prompt: ["from project"], images: [image], textAttachments: [textAttachment]
    });
    expect(drafts.get("source")).toMatchObject({ prompt: [], images: [], textAttachments: [] });
  });

  it("restores failed content to the originating session and keeps subsequent edits", async () => {
    const drafts = new ComposerDrafts(() => {});
    const skill = { kind: "skill", name: "review" } as const;
    drafts.update("first", { prompt: ["第一条", skill], images: [image], textAttachments: [textAttachment] });
    let rejectSend!: (reason: Error) => void;
    const pending = drafts.send("first", () => new Promise((_, reject) => { rejectSend = reject; }));
    expect(drafts.get("first")).toMatchObject({ prompt: [], images: [], textAttachments: [], sending: true });

    drafts.update("first", { prompt: ["后续要求"] });
    drafts.update("second", { prompt: ["另一场对话"] });
    rejectSend(new Error("disconnected"));
    await expect(pending).rejects.toThrow("disconnected");
    expect(drafts.get("first")).toMatchObject({
      prompt: ["第一条", skill, "\n", "后续要求"], images: [image], textAttachments: [textAttachment], sending: false
    });
    expect(drafts.get("second").prompt).toEqual(["另一场对话"]);
  });

  it("allows each session to send independently and leaves the next draft after acknowledgement", async () => {
    const drafts = new ComposerDrafts(() => {});
    drafts.update("first", { prompt: ["first"] });
    drafts.update("second", { images: [image] });
    let acknowledge!: () => void;
    const pending = drafts.send("first", () => new Promise((resolve) => { acknowledge = resolve; }));
    const deliver = vi.fn(async () => {});

    drafts.update("first", { prompt: ["next"] });
    await drafts.send("first", deliver);
    expect(deliver).not.toHaveBeenCalled();
    await drafts.send("second", deliver);
    expect(deliver).toHaveBeenCalledWith("", [image], []);

    acknowledge();
    await pending;
    expect(drafts.get("first").prompt).toEqual(["next"]);
    expect(drafts.get("second").images).toEqual([]);
  });

  it("waits for attachments before sending an otherwise valid text prompt", async () => {
    const drafts = new ComposerDrafts(() => {});
    const deliver = vi.fn(async () => {});
    drafts.update("first", { prompt: ["inspect"], reading: true });
    await drafts.send("first", deliver);
    expect(deliver).not.toHaveBeenCalled();
    drafts.update("first", { images: [image], reading: false });
    await drafts.send("first", deliver);
    expect(deliver).toHaveBeenCalledWith("inspect", [image], []);
  });
});

it("restores per-session text and prompt tags without persisting image data or resurrecting a sent draft", async () => {
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
    clear: () => values.clear(),
    key: index => [...values.keys()][index] ?? null
  };
  const first = new ComposerDrafts(() => {}, storage);
  first.update("a", { prompt: ["keep ", { kind: "skill", name: "review" }], images: [image] });
  first.bindFile("a", "project", "first.jsonl");
  first.update("b", { prompt: ["other session"] });
  expect(first.persist()).toBe(true);
  expect([...values.values()].join("")).not.toContain(image.data);
  const reopened = new ComposerDrafts(() => {}, storage);
  reopened.bindFile("resumed", "project", "first.jsonl");
  expect(reopened.get("resumed")).toMatchObject({ prompt: ["keep ", { kind: "skill", name: "review" }], images: [] });
  await reopened.send("resumed", async () => {});
  reopened.persist();
  const again = new ComposerDrafts(() => {}, storage);
  again.bindFile("later", "project", "first.jsonl");
  expect(again.get("later").prompt).toEqual([]);
  expect(again.get("b").prompt).toEqual(["other session"]);
});
