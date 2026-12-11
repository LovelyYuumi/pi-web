import { mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ImageGenerationSettings, ImageGenerationModel } from "../shared/types.js";
import { writeAtomicSecure } from "../server/state-files.js";
import { resolveCodexCliAsync } from "../../extensions/codex-image.mjs";
import { resolveAgentDir } from "./discovery.js";
import { runSetupProcess } from "./setup-process.js";

export const imageGenerationExtension = fileURLToPath(new URL("../../extensions/image-generation.js", import.meta.url));

type Catalog = Pick<ImageGenerationSettings, "models" | "automatic" | "status">;

export class ImageGenerationManager {
  private readonly agentDir: string;
  private readonly file: string;
  private cached?: { at: number; catalog: Catalog };
  private inFlight?: Promise<Catalog>;
  private readonly controllers = new Set<AbortController>();
  private generation = 0;

  constructor(private readonly piBin: string, agentDir?: string, private readonly offline?: boolean) {
    this.agentDir = resolveAgentDir(agentDir);
    this.file = join(this.agentDir, "pi-studio", "image-generation.json");
  }

  async settings(refresh = false): Promise<ImageGenerationSettings> {
    let model = "auto";
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      if (typeof data.model === "string") model = data.model;
    } catch {
      // Old profiles use automatic selection.
    }
    if (this.offline) return { model, models: [], automatic: null, status: "offline" };
    // Auto-refreshes (focus/broadcast) arrive with refresh=false and reuse the cache;
    // only explicit re-detect forces a fresh probe and supersedes any older in-flight probe
    // without aborting an earlier caller's active request.
    if (refresh && this.inFlight) {
      this.generation++;
      this.inFlight = undefined;
    }
    const age = this.cached ? Date.now() - this.cached.at : Number.POSITIVE_INFINITY;
    if (!this.inFlight && (refresh || !this.cached || age > 30_000)) {
      const gen = ++this.generation;
      const controller = new AbortController();
      this.controllers.add(controller);
      const task: Promise<Catalog> = this.probe(controller.signal)
        .catch((): Catalog => ({ models: [], automatic: null, status: "unavailable" }))
        .then(async (catalog): Promise<Catalog> => {
          if (!controller.signal.aborted && gen === this.generation) {
            this.cached = { at: Date.now(), catalog };
            return catalog;
          }
          if (!controller.signal.aborted) {
            if (this.inFlight && this.inFlight !== task) {
              return this.inFlight;
            }
            if (this.cached) {
              return this.cached.catalog;
            }
          }
          return catalog;
        })
        .finally(() => {
          this.controllers.delete(controller);
          if (this.inFlight === task) {
            this.inFlight = undefined;
          }
        });
      this.inFlight = task;
      return { model, ...(await task) };
    }
    return { model, ...(this.inFlight ? await this.inFlight : this.cached!.catalog) };
  }

  async select(model: string): Promise<ImageGenerationSettings> {
    const settings = await this.settings();
    if (model !== "auto" && model !== "off" && !settings.models.some((item) => item.id === model)) {
      throw new Error("该生图模型当前不可用。");
    }
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeAtomicSecure(this.file, JSON.stringify({ model }) + "\n");
    return { ...settings, model };
  }

  invalidateCache(): void {
    this.generation++;
    this.cached = undefined;
    this.inFlight = undefined;
  }

  cancel(): void {
    this.generation++;
    for (const controller of this.controllers) {
      controller.abort();
    }
    this.controllers.clear();
    this.inFlight = undefined;
  }

  private async probe(signal: AbortSignal): Promise<Catalog> {
    const cwd = await mkdtemp(join(tmpdir(), "pi-studio-image-catalog-"));
    let catalog: Catalog | undefined;
    try {
      const codexCli = await resolveCodexCliAsync();
      // Pass --offline so Pi's fire-and-forget RPC background modelRuntime.refresh() does not race
      // with ctx.shutdown() -> process.exit(0) and orphan models-store.json.lock (the probe already
      // queries native image models with allowRefresh: false and probes local CLIs directly).
      const success = await runSetupProcess(this.piBin, [
        "--mode", "rpc", "--offline", "--agent-dir", this.agentDir, "--no-session", "--no-mcp", "--extension", imageGenerationExtension
      ], cwd, AbortSignal.any([signal, AbortSignal.timeout(30_000)]), {
        env: {
          PI_STUDIO_IMAGE_CATALOG: "1",
          // Only pin a discovered absolute path; injecting the bare "codex" fallback
          // would disable the extension's own discovery in the probe child.
          ...(isAbsolute(codexCli) ? { PI_STUDIO_CODEX_BIN: codexCli } : {})
        },
        onResultLine: (line) => {
          try {
            const value = JSON.parse(line);
            if (value.type !== "pi_studio_image_catalog" || !Array.isArray(value.models)) return;
            const models: ImageGenerationModel[] = [];
            for (const row of value.models.slice(0, 500)) {
              if (typeof row.id === "string" && typeof row.name === "string" && typeof row.provider === "string") {
                models.push({ id: row.id, name: row.name, provider: row.provider });
              }
            }
            catalog = { models, automatic: models.find((item) => item.id === value.automatic)?.id ?? null, status: "ready" };
          } catch {
            // Ignore unrelated extension output.
          }
        }
      });
      return success && catalog ? catalog : { models: [], automatic: null, status: "unavailable" };
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
}
