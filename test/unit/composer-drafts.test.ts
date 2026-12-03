import { describe, expect, it, vi } from "vitest";
import type { ImageContent } from "../../src/shared/types.js";
import { ComposerDrafts } from "../../web/src/lib/composer-drafts.js";

const image: ImageContent = { type: "image", mimeType: "image/png", data: "AQID" };

describe("composer drafts", () => {
  it("restores failed content to the originating session and keeps subsequent edits", async () => {
    const drafts = new ComposerDrafts(() => {});
    const skill = { kind: "skill", name: "review" } as const;
    drafts.update("first", { prompt: ["第一条", skill], images: [image] });
    let rejectSend!: (reason: Error) => void;
    const pending = drafts.send("first", () => new Promise((_, reject) => { rejectSend = reject; }));
    expect(drafts.get("first")).toMatchObject({ prompt: [], images: [], sending: true });

    drafts.update("first", { prompt: ["后续要求"] });
    drafts.update("second", { prompt: ["另一场对话"] });
    rejectSend(new Error("disconnected"));
    await expect(pending).rejects.toThrow("disconnected");
    expect(drafts.get("first")).toMatchObject({ prompt: ["第一条", skill, "\n", "后续要求"], images: [image], sending: false });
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
    expect(deliver).toHaveBeenCalledWith("", [image]);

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
    expect(deliver).toHaveBeenCalledWith("inspect", [image]);
  });
});
