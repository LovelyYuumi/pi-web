import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getDefaultSessionDirPath } from "../../src/pi/discovery.js";
import { listProjectSessions, resolveAuthorizedSessionFile } from "../../src/pi/session-store.js";

const dirsToClean: string[] = [];

afterEach(() => {
  while (dirsToClean.length > 0) {
    fs.rmSync(dirsToClean.pop()!, { recursive: true, force: true });
  }
});

describe("Pi session store", () => {
  it("lists Pi v3 JSONL sessions, extracts session_info name, and blocks path traversal", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-store-"));
    dirsToClean.push(tmp);
    const projectA = path.join(tmp, "proj-a");
    const projectB = path.join(tmp, "proj-b");
    const sessionDir = path.join(tmp, "shared-sessions");
    fs.mkdirSync(projectA, { recursive: true });
    fs.mkdirSync(projectB, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });

    const fileA = path.join(sessionDir, "2026-12-02_sess-a.jsonl");
    fs.writeFileSync(
      fileA,
      [
        JSON.stringify({ type: "session", version: 3, id: "sess-a", timestamp: "2026-12-02T01:00:00.000Z", cwd: projectA }),
        JSON.stringify({
          type: "message",
          id: "m1",
          parentId: null,
          timestamp: "2026-12-02T01:00:01.000Z",
          message: {
            role: "user",
            content: [
              { type: "text", text: "Hello A" },
              {
                type: "text",
                text: "[Image: original 3292x2146, displayed at 2000x1304. Multiply coordinates by 1.65 to map to original image.]"
              }
            ],
            timestamp: 1
          }
        }),
        JSON.stringify({ type: "session_info", id: "s1", parentId: "m1", timestamp: "2026-12-02T01:00:02.000Z", name: "项目 A 重构" })
      ].join("\n") + "\n"
    );

    const fileB = path.join(sessionDir, "2026-12-02_sess-b.jsonl");
    fs.writeFileSync(
      fileB,
      [
        JSON.stringify({ type: "session", version: 3, id: "sess-b", timestamp: "2026-12-02T02:00:00.000Z", cwd: projectB }),
        JSON.stringify({ type: "message", id: "m2", parentId: null, timestamp: "2026-12-02T02:00:01.000Z", message: { role: "user", content: "Hello B", timestamp: 2 } })
      ].join("\n") + "\n"
    );

    const listA = listProjectSessions(projectA, sessionDir, true);
    expect(listA).toHaveLength(1);
    expect(listA[0]!.sessionId).toBe("sess-a");
    expect(listA[0]!.name).toBe("项目 A 重构");
    expect(listA[0]!.firstMessage).toBe("Hello A");

    expect(resolveAuthorizedSessionFile(projectA, sessionDir, "sess-a", true)?.filePath).toBe(path.resolve(fileA));
    expect(resolveAuthorizedSessionFile(projectA, sessionDir, "sess-b", true)).toBeNull();
    expect(resolveAuthorizedSessionFile(projectA, sessionDir, "../2026-12-02_sess-b.jsonl", true)).toBeNull();

    // Pi encodes the resolved cwd; derive the expectation from the same resolution so the
    // test holds on POSIX and on Windows (drive letters, backslashes).
    const cwd = path.resolve("demo-repo");
    const agent = path.resolve("agent-home");
    const encodedCwd = cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-");
    expect(getDefaultSessionDirPath(cwd, agent)).toBe(path.join(agent, "sessions", `--${encodedCwd}--`));
    if (process.platform !== "win32") {
      expect(getDefaultSessionDirPath("/Users/demo/repo", "/tmp/agent")).toBe(
        path.join("/tmp/agent", "sessions", "--Users-demo-repo--")
      );
    }
  });

  it("updates cached summaries after appends and same-size replacements with copied timestamps", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-store-refresh-"));
    dirsToClean.push(dir);
    const file = path.join(dir, "session.jsonl");
    const header = JSON.stringify({ type: "session", version: 3, id: "refresh-me", cwd: dir });
    const name = (value: string) => JSON.stringify({ type: "session_info", name: value });
    const message = JSON.stringify({ type: "message", message: { role: "user", content: "new prompt" } });
    fs.writeFileSync(file, `${header}\n${name("first")}\n`);
    const initial = listProjectSessions(dir, dir)[0]!;
    expect(initial).toMatchObject({ name: "first", messageCount: 0 });
    initial.name = "changed by caller";
    expect(listProjectSessions(dir, dir)[0]?.name).toBe("first");

    fs.appendFileSync(file, `${message}\n${name("later")}\n`);
    const timestamp = new Date("2026-01-01T00:00:00.000Z");
    fs.utimesSync(file, timestamp, timestamp);
    expect(listProjectSessions(dir, dir)[0]).toMatchObject({ name: "later", messageCount: 1, firstMessage: "new prompt" });

    const times = fs.statSync(file);
    const replacement = path.join(dir, "replacement.tmp");
    fs.writeFileSync(replacement, `${header}\n${name("first")}\n${message}\n${name("other")}\n`);
    expect(fs.statSync(replacement).size).toBe(times.size);
    fs.utimesSync(replacement, times.atime, times.mtime);
    fs.renameSync(replacement, file);
    expect(listProjectSessions(dir, dir)[0]).toMatchObject({ name: "other", messageCount: 1 });

    fs.unlinkSync(file);
    expect(listProjectSessions(dir, dir)).toEqual([]);
  });
});
