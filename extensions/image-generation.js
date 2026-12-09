import { getAgentDir, SessionManager } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { availableCodexImage, CODEX_IMAGE, CODEX_IMAGE_ERRORS, generateCodexImage } from "./codex-image.mjs";
import { startImageMcp } from "./image-mcp.mjs";
import { ANTIGRAVITY_PROVIDER } from "./antigravity-policy.mjs";
import { availableMagpieImageModels, generateMagpieImage, isMagpieImageModelId, MAGPIE_IMAGE_ERRORS } from "./magpie-image.mjs";
import { availableQoderImage, generateQoderImage, QODER_IMAGE, QODER_IMAGE_ERRORS } from "./qoder/image.mjs";

const DEFAULT_NATIVE_MODEL = "openrouter/google/gemini-2.5-flash-image";
const key = (model) => `${model.provider}/${model.id}`;
const imageTool = {
  name: "generate_image",
  description: "Create an image using the user's configured image model and save it in the project. Call this when the user asks for an actual generated image, including in ordinary chat. If the provider rejects the request, report the tool's reason without guessing what triggered it.",
  inputSchema: Type.Object({ prompt: Type.String({ minLength: 1, maxLength: 4000, description: "Description of the image to generate" }) })
};

async function showDirectResult(pi, ctx, prompt, details, content) {
  const message = { customType: "pi-studio-image", content, display: true, details: { prompt, ...details } };
  const currentFile = ctx.sessionManager.getSessionFile();
  if (currentFile && !existsSync(currentFile)) {
    // Pi only creates a transcript after a user or assistant message. Make a
    // normal native session for an image-only chat, without a text model call.
    const session = SessionManager.create(ctx.cwd, ctx.sessionManager.getSessionDir());
    if (ctx.model) session.appendModelChange(ctx.model.provider, ctx.model.id);
    session.appendThinkingLevelChange(pi.getThinkingLevel());
    session.appendMessage({ role: "user", content: `/generate-image${prompt ? ` ${prompt}` : ""}`, timestamp: Date.now() });
    const result = await ctx.switchSession(session.getSessionFile(), {
      withSession: async (replacement) => {
        await replacement.sendMessage(message);
        replacement.ui.setStatus("pi-studio-image", undefined);
      }
    });
    if (!result.cancelled) return true;
  }
  pi.sendMessage(message);
  return false;
}

function readPreference() {
  try {
    const configured = JSON.parse(readFileSync(join(getAgentDir(), "pi-studio", "image-generation.json"), "utf8"));
    return typeof configured.model === "string" ? configured.model : "auto";
  } catch {
    return "auto";
  }
}

async function nativeModels(registry, signal) {
  if (typeof registry.getAvailableOfType !== "function") return [];
  const models = await registry.getAvailableOfType("image", undefined, { signal, allowRefresh: false });
  return models.filter(model => model.provider !== ANTIGRAVITY_PROVIDER)
    .sort((a, b) => Number(key(b) === DEFAULT_NATIVE_MODEL) - Number(key(a) === DEFAULT_NATIVE_MODEL)
    || key(a).localeCompare(key(b), "en"));
}

function imageExtension(bytes) {
  if (bytes.length > 16 * 1024 * 1024) return;
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "jpg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp";
}

async function generate(prompt, ctx, signal) {
  if (!prompt || prompt.length > 4000) throw new Error("图片描述须为 1–4000 个字符。");
  const modelId = readPreference();
  if (modelId === "off") throw new Error("图片生成已停用。请到设置中选择生图模型。");
  const deadline = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(180_000)]);
  const models =
    modelId === CODEX_IMAGE.id || modelId === QODER_IMAGE.id || isMagpieImageModelId(modelId)
      ? []
      : await nativeModels(ctx.modelRegistry, deadline);
  const model = modelId === "auto" ? models[0] : models.find((item) => key(item) === modelId);
  let output;
  if (modelId === QODER_IMAGE.id) {
    output = await generateQoderImage(getAgentDir(), prompt, deadline);
  } else if (isMagpieImageModelId(modelId)) {
    output = await generateMagpieImage(getAgentDir(), modelId, prompt, deadline);
  } else if (modelId === CODEX_IMAGE.id) {
    output = await generateCodexImage(prompt, deadline);
  } else if (modelId === "auto" && !model) {
    try {
      output = await generateCodexImage(prompt, deadline);
    } catch (codexErr) {
      const codexUnavailable =
        codexErr?.message === CODEX_IMAGE_ERRORS.cli ||
        codexErr?.message === CODEX_IMAGE_ERRORS.login ||
        codexErr?.message === CODEX_IMAGE_ERRORS.unsupported;
      if (!codexUnavailable) throw codexErr;
      const magpieModels = await availableMagpieImageModels(getAgentDir(), deadline).catch(() => []);
      if (magpieModels.length > 0) {
        output = await generateMagpieImage(getAgentDir(), magpieModels[0].id, prompt, deadline);
      } else {
        throw codexErr;
      }
    }
  } else {
    if (!model) throw new Error("没有可用的生图模型。请在设置中连接支持生成图片的 Provider。");
    const result = await ctx.modelRegistry.generateImages(model, { input: [{ type: "text", text: prompt }] }, { signal: deadline });
    if (result.stopReason !== "stop") throw new Error("生图模型未返回结果。请检查账号额度或稍后重试。");
    output = result.output.filter((block) => block.type === "image" && typeof block.data === "string")
      .slice(0, 4).map((block) => Buffer.from(block.data, "base64"));
  }
  deadline.throwIfAborted();
  const directory = join(ctx.cwd, ".pi-studio-images");
  mkdirSync(directory, { mode: 0o700, recursive: true });
  if (!lstatSync(directory).isDirectory()) throw new Error("图片保存目录不可用。");
  const saved = [];
  try {
    for (const bytes of output) {
      const ext = imageExtension(bytes);
      if (!ext) continue;
      const name = `${randomUUID()}.${ext}`;
      writeFileSync(join(directory, name), bytes, { flag: "wx", mode: 0o600 });
      saved.push(`.pi-studio-images/${name}`);
    }
  } catch {
    for (const file of saved) rmSync(join(ctx.cwd, file), { force: true });
    throw new Error("无法保存生成的图片。");
  }
  if (!saved.length) throw new Error("生图模型未返回支持的图片格式。");
  return saved;
}

function publicImageError(error) {
  const messages = new Set([
    "图片描述须为 1–4000 个字符。", "图片生成已停用。请到设置中选择生图模型。",
    ...Object.values(CODEX_IMAGE_ERRORS), ...Object.values(MAGPIE_IMAGE_ERRORS), ...Object.values(QODER_IMAGE_ERRORS),
    "没有可用的生图模型。请在设置中连接支持生成图片的 Provider。",
    "生图模型未返回结果。请检查账号额度或稍后重试。", "图片保存目录不可用。",
    "无法保存生成的图片。", "生图模型未返回支持的图片格式。"
  ]);
  return messages.has(error?.message) ? error.message : "图片生成失败，请检查生图设置或稍后重试。";
}

export default function imageGeneration(pi) {
  if (process.env.PI_STUDIO_IMAGE_CATALOG === "1") {
    pi.on("session_start", async (_event, ctx) => {
      const signal = AbortSignal.timeout(25_000);
      try {
        const [models, codex, magpieModels, qoder] = await Promise.all([
          nativeModels(ctx.modelRegistry, signal),
          availableCodexImage(signal),
          availableMagpieImageModels(getAgentDir(), signal).catch(() => []),
          availableQoderImage(getAgentDir(), signal).catch(() => false)
        ]);
        const available = models.map((model) => ({ id: key(model), provider: model.provider, name: model.name }));
        if (codex) available.push(CODEX_IMAGE);
        for (const item of magpieModels) available.push(item);
        const automatic = available[0]?.id ?? null;
        if (qoder) available.push(QODER_IMAGE);
        writeSync(3, JSON.stringify({ type: "pi_studio_image_catalog", models: available, automatic }) + "\n");
      } finally {
        ctx.shutdown();
      }
    });
    return;
  }
  if (process.argv.includes("--offline")) return;
  let command;
  pi.on("session_shutdown", () => command?.abort());

  // Qoder owns its ACP tool loop. Share the same image generator with that
  // session using MCP instead of spawning a second Pi or copying credentials.
  pi.events.on("pi-studio:qoder-image-server", ({ ctx, signal, resolve }) => {
    if (readPreference() === "off" || !pi.getActiveTools().includes(imageTool.name)) return;
    resolve(startImageMcp(imageTool, async (prompt, requestSignal) => {
      try {
        const images = await generate(prompt, ctx, requestSignal);
        pi.sendMessage({
          customType: "pi-studio-image-result", content: "", display: true, details: { piStudioImages: images }
        }, { triggerTurn: false });
        return { content: [{ type: "text", text: `Generated images: ${images.join(", ")}` }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: publicImageError(error) }] };
      }
    }, signal));
  });

  pi.registerTool({
    name: imageTool.name,
    label: "Generate image",
    description: imageTool.description,
    promptSnippet: "Create a new image with the user's configured image model",
    promptGuidelines: [
      "Call generate_image when the user wants you to create an actual image. An ordinary chat request is sufficient.",
      "If generate_image fails, report the provided reason. Do not speculate about what triggered a moderation rejection or rephrase it for another attempt. Wait for the user to request another attempt before generating again.",
      "For a request about existing images or image models, use the appropriate tool for that request. Report generated files only after generate_image returns their paths."
    ],
    parameters: imageTool.inputSchema,
    async execute(_id, { prompt }, signal, _onUpdate, ctx) {
      const images = await generate(prompt.trim(), ctx, signal).catch((error) => {
        signal?.throwIfAborted();
        throw new Error(publicImageError(error));
      });
      return {
        content: [{ type: "text", text: `Generated images: ${images.join(", ")}` }],
        details: { piStudioImages: images }
      };
    }
  });

  pi.registerCommand("generate-image", {
    description: "Generate an image with the configured image provider",
    async handler(args, ctx) {
      if (command || !ctx.isIdle()) {
        ctx.ui.notify("请等当前任务结束后再生成图片。", "warning");
        return;
      }
      const prompt = args.trim();
      command = new AbortController();
      ctx.ui.setStatus("pi-studio-image", "正在生成图片");
      let replaced = false;
      try {
        let details;
        try {
          details = { piStudioImages: await generate(prompt, ctx, command.signal) };
        } catch (error) {
          details = command.signal.aborted ? { imageAborted: true } : { imageError: publicImageError(error) };
        }
        replaced = await showDirectResult(pi, ctx, prompt.slice(0, 4000), details, details.piStudioImages ? "图片已生成。" : "");
      } finally {
        command = undefined;
        if (!replaced) ctx.ui.setStatus("pi-studio-image", undefined);
      }
    }
  });
  pi.registerCommand("cancel-image", {
    description: "Cancel the current image generation",
    async handler() { command?.abort(); }
  });
}
