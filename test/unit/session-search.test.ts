import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { searchSessionText } from "../../src/pi/session-search.js";
import type { HistoricalSessionMeta } from "../../src/shared/types.js";

it("searches visible messages on the active native branch and invalidates modified or removed history", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-studio-search-"));
  const fileName = "example.jsonl";
  const filePath = join(cwd, fileName);
  const session: HistoricalSessionMeta = {
    cwd, fileName, filePath, folderId: "f", sessionId: "s", messageCount: 4, firstMessage: "first",
    createdAt: "", modifiedAt: "", isActiveInWeb: false
  };
  const header = { type: "session", id: "s", cwd, version: 3 };
  const entry = (id: string, parentId: string | null, role: string, content: unknown, timestamp: number) =>
    ({ type: "message", id, parentId, message: { role, content, timestamp } });
  const original = [
    header, entry("1", null, "user", "first", 10), entry("2", "1", "assistant", "discarded branch", 11),
    entry("3", "1", "user", "第二个问题", 12),
    entry("4", "3", "assistant", [
      { type: "text", text: "test visible" },
      { type: "thinking", thinking: "private thought" },
      { type: "text", text: " reply" }
    ], 13)
  ];
  const save = (rows: object[]) => writeFile(filePath, rows.map(x => JSON.stringify(x)).join("\n"));
  const search = async (q: string) => (await searchSessionText([session], q, new AbortController().signal)).matches;
  try {
    await save(original);
    expect(await search("VISIBLE")).toMatchObject([{ fileName, role: "assistant", userTimestamp: 12, userOrdinal: 1, excerpt: "test visible reply" }]);
    expect(await search("visible reply")).toHaveLength(1);
    expect(await search("问题")).toHaveLength(1);
    expect(await search("discarded")).toEqual([]);
    expect(await search("private")).toEqual([]);
    expect(await search("newly")).toEqual([]);
    await save([...original, entry("5", "4", "user", "newly appended", 15)]);
    expect(await search("newly appended")).toMatchObject([{ userTimestamp: 15 }]);
    await rename(filePath, join(cwd, "archived.jsonl"));
    expect(await search("visible")).toEqual([]);
  } finally { await rm(cwd, { recursive: true, force: true }); }
});
