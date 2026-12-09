import { existsSync, readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";

export const DEFAULT_MAGPIE_GATEWAY_URL = "http://127.0.0.1:3425";
export const MAGPIE_IMAGE_PREFIX = "magpie-image/";
const MAGPIE_API_KEY = "magpie-pi";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const MAX_CATALOG_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_RESPONSE_BYTES = 48 * 1024 * 1024;
const MAX_SINGLE_IMAGE_BYTES = 16 * 1024 * 1024;
const PROBE_TIMEOUT_MS = 2_500;

export const MAGPIE_IMAGE_ERRORS = {
  offline: "未检测到运行中的本机 Magpie 网关，请先启动 Magpie 或选择其他生图模型。",
  timeout: "Magpie 生图超时，请稍后重试。",
  failed: "Magpie 生图未返回可用的图片，请检查 Magpie 对应账号额度或稍后重试。"
};

export function isMagpieImageModelId(modelId) {
  return typeof modelId === "string" && modelId.startsWith(MAGPIE_IMAGE_PREFIX) && modelId.length > MAGPIE_IMAGE_PREFIX.length;
}

export function stripMagpieImagePrefix(modelId) {
  return isMagpieImageModelId(modelId) ? modelId.slice(MAGPIE_IMAGE_PREFIX.length) : modelId;
}

function normalizeLoopbackRoot(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, "").replace(/\/v1$/i, "");
    return `${parsed.protocol}//${parsed.host}${cleanPath}`;
  } catch {
    return null;
  }
}

export function resolveMagpieGatewayUrl(agentDir) {
  if (!agentDir) return null;
  try {
    const modelsPath = join(agentDir, "models.json");
    if (!existsSync(modelsPath)) return null;
    const parsed = JSON.parse(readFileSync(modelsPath, "utf8"));
    const baseUrl = parsed?.providers?.magpie?.baseUrl;
    return normalizeLoopbackRoot(baseUrl);
  } catch {
    return null;
  }
}

function loopbackJsonRequest({ url, method = "GET", headers = {}, body, timeoutMs = PROBE_TIMEOUT_MS, maxBytes = MAX_CATALOG_BYTES, signal }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error("Invalid gateway URL"));
      return;
    }
    if (parsed.protocol !== "http:" || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      reject(new Error("Non-loopback gateway rejected"));
      return;
    }
    if (signal?.aborted) {
      reject(signal.reason || new Error("Aborted"));
      return;
    }

    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), "utf8") : undefined;
    const req = httpRequest(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: {
          Accept: "application/json",
          ...(payload ? { "Content-Type": "application/json", "Content-Length": String(payload.length) } : {}),
          ...headers
        },
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy(new Error("Response too large"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = null;
          }
          resolve({ status: res.statusCode ?? 0, data });
        });
        res.once("error", reject);
      }
    );

    const onAbort = () => req.destroy(signal.reason || new Error("Aborted"));
    signal?.addEventListener("abort", onAbort, { once: true });
    req.on("timeout", () => req.destroy(Object.assign(new Error("Request timed out"), { name: "TimeoutError" })));
    req.on("error", reject);
    req.on("close", () => signal?.removeEventListener("abort", onAbort));
    if (payload) req.write(payload);
    req.end();
  });
}

export function parseMagpieImageCatalog(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : [];
  const seen = new Set();
  const models = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rawId = typeof row.id === "string" ? row.id.trim() : "";
    if (!rawId || seen.has(rawId)) continue;
    const outModalities = Array.isArray(row.output_modalities)
      ? row.output_modalities
      : Array.isArray(row.modalities?.output)
        ? row.modalities.output
        : [];
    const isImage = row.kind === "image" || outModalities.includes("image");
    if (!isImage) continue;
    seen.add(rawId);
    const label =
      (typeof row.magpie_label === "string" && row.magpie_label.trim()) ||
      (typeof row.display_name === "string" && row.display_name.trim()) ||
      rawId;
    models.push({
      id: `${MAGPIE_IMAGE_PREFIX}${rawId}`,
      provider: "magpie",
      name: label
    });
  }
  return models;
}

/**
 * Discovers image-generation models exposed by a running local Magpie gateway
 * (`GET /v1/models?kind=image` with `X-Magpie-Drawers: 1`).
 */
export async function availableMagpieImageModels(agentDir, signal, gatewayUrlOverride) {
  if (signal?.aborted) return [];
  const gatewayUrl = normalizeLoopbackRoot(gatewayUrlOverride) || resolveMagpieGatewayUrl(agentDir);
  if (!gatewayUrl) return [];
  try {
    const res = await loopbackJsonRequest({
      url: `${gatewayUrl}/v1/models?kind=image`,
      method: "GET",
      headers: {
        Authorization: `Bearer ${MAGPIE_API_KEY}`,
        "X-Magpie-Drawers": "1"
      },
      timeoutMs: PROBE_TIMEOUT_MS,
      maxBytes: MAX_CATALOG_BYTES,
      signal
    });
    if (res.status !== 200 || !res.data) return [];
    return parseMagpieImageCatalog(res.data);
  } catch {
    return [];
  }
}

/**
 * Generates up to 4 images via local Magpie `POST /v1/images/generations`.
 */
export async function generateMagpieImage(agentDir, modelId, prompt, signal, gatewayUrlOverride) {
  const gatewayUrl = normalizeLoopbackRoot(gatewayUrlOverride) || resolveMagpieGatewayUrl(agentDir);
  if (!gatewayUrl) throw new Error(MAGPIE_IMAGE_ERRORS.offline);
  const rawModel = stripMagpieImagePrefix(modelId);
  if (!rawModel) throw new Error(MAGPIE_IMAGE_ERRORS.failed);

  let res;
  try {
    res = await loopbackJsonRequest({
      url: `${gatewayUrl}/v1/images/generations`,
      method: "POST",
      headers: {
        Authorization: `Bearer ${MAGPIE_API_KEY}`
      },
      body: {
        model: rawModel,
        prompt,
        response_format: "b64_json"
      },
      timeoutMs: 180_000,
      maxBytes: MAX_IMAGE_RESPONSE_BYTES,
      signal
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    if (err?.name === "TimeoutError" || signal?.reason?.name === "TimeoutError") {
      throw new Error(MAGPIE_IMAGE_ERRORS.timeout);
    }
    if (err?.code === "ECONNREFUSED" || err?.code === "ECONNRESET") {
      throw new Error(MAGPIE_IMAGE_ERRORS.offline);
    }
    throw new Error(MAGPIE_IMAGE_ERRORS.failed);
  }

  if (res.status !== 200 || !Array.isArray(res.data?.data)) {
    throw new Error(MAGPIE_IMAGE_ERRORS.failed);
  }

  const buffers = [];
  for (const entry of res.data.data.slice(0, 4)) {
    const b64 = typeof entry?.b64_json === "string" ? entry.b64_json.trim() : "";
    if (!b64) continue;
    const raw = Buffer.from(b64, "base64");
    if (raw.length > 0 && raw.length <= MAX_SINGLE_IMAGE_BYTES) {
      buffers.push(raw);
    }
  }
  if (!buffers.length) {
    throw new Error(MAGPIE_IMAGE_ERRORS.failed);
  }
  return buffers;
}
