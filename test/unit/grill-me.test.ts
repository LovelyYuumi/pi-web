import { describe, expect, it, vi } from "vitest";
import registerGrillMe, {
  extractGrillMePrompt,
  GRILL_ME_COMMAND,
  GRILL_ME_IMAGE_PREFIX,
  GRILL_ME_SYSTEM_DIRECTIVE
} from "../../extensions/grill-me.mjs";
import {
  grillMeCommand,
  grillMeCommandPrompt,
  normalizeGrillMeDisplayPrompt
} from "../../src/shared/prompt-invocations.js";
import {
  describePrompt,
  promptCommand,
  promptMessage,
  recognizePromptTags
} from "../../web/src/lib/commands.js";

describe("/grill-me extension & prompt helpers", () => {
  it("extracts and normalizes /grill-me and [grill-me] prompts", () => {
    expect(extractGrillMePrompt("/grill-me")).toBe("");
    expect(extractGrillMePrompt("/grill-me  重构预览权限  ")).toBe("重构预览权限");
    expect(extractGrillMePrompt(`${GRILL_ME_IMAGE_PREFIX} 结合截图设计`)).toBe("结合截图设计");
    expect(extractGrillMePrompt("/grill-something")).toBeUndefined();

    expect(grillMeCommand("/grill-me foo")).toEqual({ argumentsStart: 10 });
    expect(grillMeCommandPrompt("/grill-me foo")).toBe("foo");
    expect(normalizeGrillMeDisplayPrompt(`${GRILL_ME_IMAGE_PREFIX} 图文需求`)).toBe(`${GRILL_ME_COMMAND} 图文需求`);
    expect(normalizeGrillMeDisplayPrompt(GRILL_ME_IMAGE_PREFIX)).toBe(GRILL_ME_COMMAND);
  });

  it("recognizes, formats, and serializes inline /grill-me tags in composer helpers", () => {
    const skills = new Set<string>(["my-skill"]);
    const recognized = recognizePromptTags(["/grill-me 优化体验"], 14, skills);
    expect(recognized.prompt[0]).toEqual({ kind: "grill-me" });
    expect(describePrompt(recognized.prompt)).toMatchObject({ grillMe: true, image: false });
    expect(promptCommand({ kind: "grill-me" })).toBe(GRILL_ME_COMMAND);
    expect(promptMessage([{ kind: "grill-me" }, " 构建发布流水线"])).toBe(`${GRILL_ME_COMMAND} 构建发布流水线`);
    expect(promptMessage([{ kind: "grill-me" }])).toBe(GRILL_ME_COMMAND);
  });

  it("registers /grill-me command and injects directive in before_agent_start without blocking handler", async () => {
    const commands = new Map<string, { handler: (args: string, ctx: { isIdle?: () => boolean }) => Promise<void> }>();
    const handlers = new Map<string, (event: Record<string, unknown>) => unknown>();
    const sendUserMessage = vi.fn().mockResolvedValue(undefined);

    registerGrillMe({
      registerCommand: (name: string, spec: { handler: (args: string, ctx: { isIdle?: () => boolean }) => Promise<void> }) => {
        commands.set(name, spec);
      },
      on: (event: string, fn: (event: Record<string, unknown>) => unknown) => {
        handlers.set(event, fn);
      },
      sendUserMessage
    });

    const cmd = commands.get("grill-me");
    const beforeStart = handlers.get("before_agent_start");
    expect(cmd).toBeDefined();
    expect(beforeStart).toBeDefined();

    // Command while busy queues as followUp and triggers directive
    await cmd!.handler("设计权限系统", { isIdle: () => false });
    expect(sendUserMessage).toHaveBeenCalledWith(`${GRILL_ME_COMMAND} 设计权限系统`, { deliverAs: "followUp" });

    const injected = beforeStart!({ prompt: `${GRILL_ME_COMMAND} 设计权限系统`, systemPrompt: "BASE" }) as {
      systemPrompt: string;
    };
    expect(injected.systemPrompt).toContain("BASE");
    expect(injected.systemPrompt).toContain(GRILL_ME_SYSTEM_DIRECTIVE);

    // Ordinary prompt afterward is NOT affected
    expect(beforeStart!({ prompt: "普通问题", systemPrompt: "BASE" })).toBeUndefined();

    // Image prompt with [grill-me] prefix triggers directive directly
    const imgInjected = beforeStart!({ prompt: `${GRILL_ME_IMAGE_PREFIX} 带图访谈`, systemPrompt: "BASE" }) as {
      systemPrompt: string;
    };
    expect(imgInjected.systemPrompt).toContain(GRILL_ME_SYSTEM_DIRECTIVE);
  });
});
