import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Turn } from "../../src/shared/types.js";
import {
  askSideQuestion,
  buildFallbackRecap,
  generateProjectAgentsDraft,
  generateSessionRecap,
  parseRecapJson,
  scanProjectForAgentsMd,
  writeProjectAgentsMd
} from "../../src/pi/quick-actions.js";

const tempDirs: string[] = [];

function mkTemp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function sampleTurns(): Turn[] {
  return [
    {
      id: "t1",
      startedAt: Date.now() - 60_000,
      status: "completed",
      userMessage: {
        text: "Please fix auth token validation in src/server/auth.ts and add unit tests.",
        timestamp: Date.now() - 60_000
      },
      assistantText: "Updated src/server/auth.ts to enforce expiry checks and added 4 unit tests.",
      thinkingBlocks: [],
      toolCalls: [
        {
          toolCallId: "tc1",
          toolName: "edit",
          argsPreview: "path=src/server/auth.ts",
          status: "done",
          isError: false,
          startedAt: Date.now() - 55_000
        }
      ],
      summaryLabel: "Done",
      liveStatusText: "",
      stats: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 }
    },
    {
      id: "t2",
      startedAt: Date.now() - 10_000,
      status: "completed",
      userMessage: {
        text: "Remember to avoid exposing sk-proj-secret1234567890123456 in logs.",
        timestamp: Date.now() - 10_000
      },
      assistantText: "Confirmed — stripped sensitive tokens from all error paths.",
      thinkingBlocks: [],
      toolCalls: [],
      summaryLabel: "Done",
      liveStatusText: "",
      stats: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 }
    }
  ];
}

describe("Quick actions backend (/btw, /recap, /init)", () => {
  it("runs /btw read-only side question with secret redaction and side history", async () => {
    const complete = vi.fn(async (opts) => {
      expect(opts.userPrompt).not.toContain("sk-proj-secret1234567890123456");
      expect(opts.userPrompt).toContain("src/server/auth.ts");
      expect(opts.userPrompt).toContain("Previous Side-Question Thread");
      return { text: "Token TTL is 60 seconds for handoff codes.", modelLabel: "test/model" };
    });

    const res = await askSideQuestion({
      question: "How long does the handoff code stay valid?",
      history: [
        { role: "user", content: "Which file handles auth?" },
        { role: "assistant", content: "src/server/auth.ts" }
      ],
      turns: sampleTurns(),
      projectName: "pi-web",
      cwd: "/tmp/pi-web",
      language: "en",
      complete
    });

    expect(res.answer).toContain("60 seconds");
    expect(res.modelLabel).toBe("test/model");
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("parses /recap JSON cleanly even with fences/prose and falls back deterministically on failure", async () => {
    const parsed = parseRecapJson(
      "Here is the summary:\n```json\n{\"goal\":\"Harden auth\",\"completed\":[\"Fixed expiry check\"],\"openItems\":[\"Run full e2e\"],\"nextStep\":\"Run npm test\"}\n```\nHope this helps!"
    );
    expect(parsed.goal).toBe("Harden auth");
    expect(parsed.completed).toEqual(["Fixed expiry check"]);
    expect(parsed.openItems).toEqual(["Run full e2e"]);
    expect(parsed.nextStep).toBe("Run npm test");

    const ok = await generateSessionRecap({
      turns: sampleTurns(),
      projectName: "pi-web",
      cwd: "/tmp/pi-web",
      language: "zh-CN",
      complete: async () => ({
        text: JSON.stringify({
          goal: "完善鉴权校验",
          completed: ["更新 src/server/auth.ts", "补齐单元测试"],
          openItems: ["回归集成测试"],
          nextStep: "运行 npx vitest run test/unit/auth.test.ts"
        }),
        modelLabel: "fast/model"
      })
    });
    expect(ok.usedFallback).toBeUndefined();
    expect(ok.completed).toHaveLength(2);
    expect(ok.nextStep).toContain("vitest");

    const fallback = await generateSessionRecap({
      turns: sampleTurns(),
      projectName: "pi-web",
      cwd: "/tmp/pi-web",
      language: "zh-CN",
      complete: async () => {
        throw new Error("offline");
      }
    });
    expect(fallback.usedFallback).toBe(true);
    expect(fallback.turnCount).toBe(2);
    expect(fallback.completed.some((line) => line.includes("src/server/auth.ts"))).toBe(true);
    expect(buildFallbackRecap(sampleTurns(), "en").turnCount).toBe(2);
  });

  it("scans project manifests, drafts AGENTS.md, and enforces symlink-safe atomic write", async () => {
    const root = mkTemp("pi-web-init-");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.mkdirSync(path.join(root, "node_modules", "ignored-pkg"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "demo-app",
        scripts: { typecheck: "tsc --noEmit", test: "vitest run" }
      })
    );
    fs.writeFileSync(path.join(root, "src", "index.ts"), "export const ok = true;\n");

    const scan = scanProjectForAgentsMd(root);
    expect(scan.exists).toBe(false);
    expect(scan.detectedFiles).toContain("package.json");
    expect(scan.treeLines.some((l) => l.includes("node_modules"))).toBe(false);

    const draftRes = await generateProjectAgentsDraft({
      projectRoot: root,
      guidance: "Focus on strict typechecks",
      language: "zh-CN",
      complete: async (opts) => {
        expect(opts.userPrompt).toContain("Focus on strict typechecks");
        expect(opts.userPrompt).toContain("vitest run");
        return { text: "```markdown\nSure thing!\n\n# AGENTS.md\n\n- Run `npm run typecheck`\n```", modelLabel: "demo/m" };
      }
    });
    expect(draftRes.draft).toBe("# AGENTS.md\n\n- Run `npm run typecheck`");
    expect(draftRes.usedFallback).toBeUndefined();

    const fallbackRes = await generateProjectAgentsDraft({
      projectRoot: root,
      language: "en"
    });
    expect(fallbackRes.usedFallback).toBe(true);
    expect(fallbackRes.draft).toContain("npm run typecheck");

    // Leaked DSML / tool-call markup from --no-tools models must fall back cleanly
    const dsmlFallback = await generateProjectAgentsDraft({
      projectRoot: root,
      language: "zh-CN",
      complete: async () => ({
        text: '<｜DSML｜function_calls><｜DSML｜invoke name="Bash"><｜DSML｜parameter name="command">ls -la</｜DSML｜parameter></｜DSML｜invoke></｜DSML｜function_calls>',
        modelLabel: "deepseek-flash"
      })
    });
    expect(dsmlFallback.usedFallback).toBe(true);
    expect(dsmlFallback.draft).not.toContain("DSML");
    expect(dsmlFallback.draft).toContain("# AGENTS.md");

    const written = writeProjectAgentsMd(root, draftRes.draft);
    expect(written.bytes).toBeGreaterThan(0);
    expect(fs.readFileSync(path.join(root, "AGENTS.md"), "utf8")).toContain("npm run typecheck");

    // Reject symlink escaping project root
    const outsideDir = mkTemp("pi-web-outside-");
    const outsideFile = path.join(outsideDir, "outside.md");
    fs.writeFileSync(outsideFile, "do not touch");
    fs.unlinkSync(path.join(root, "AGENTS.md"));
    fs.symlinkSync(outsideFile, path.join(root, "AGENTS.md"));
    expect(() => writeProjectAgentsMd(root, "malicious")).toThrow(/symlink outside project root/i);
  });
});
