export const REDACTED_SENTINEL = "__PI_STUDIO_REDACTED__";

const SECRET_ENV_NAME_RE = /(?:token|key|secret|pass|pwd|auth|credential|cookie|bearer)/i;
const STRICT_ENV_REF_RE = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;
const STRICT_HEADER_REF_RE = /^(?:Bearer\s+)?\$\{[A-Za-z_][A-Za-z0-9_]*\}$/i;
const CMD_RESOLVER_RE = /^![^\r\n]+$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `${ENV}` variables (or `Bearer ${ENV}` / `!command` resolvers) are symbolic references, not raw secrets. */
export function isSecretReference(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return STRICT_ENV_REF_RE.test(trimmed) || STRICT_HEADER_REF_RE.test(trimmed) || CMD_RESOLVER_RE.test(trimmed);
}

export function containsRedactedSentinel(value: unknown): boolean {
  if (value === REDACTED_SENTINEL) return true;
  if (typeof value === "string") return value.includes(REDACTED_SENTINEL);
  if (Array.isArray(value)) return value.some(containsRedactedSentinel);
  if (isPlainObject(value)) return Object.values(value).some(containsRedactedSentinel);
  return false;
}

function maskIfLiteralSecret(value: unknown): unknown {
  if (typeof value !== "string" || !value.trim()) return value;
  return isSecretReference(value) ? value : REDACTED_SENTINEL;
}

function redactHeadersMap(headers: unknown): unknown {
  if (!isPlainObject(headers)) return headers;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = maskIfLiteralSecret(v);
  }
  return out;
}

function redactEnvMap(env: unknown): unknown {
  if (!isPlainObject(env)) return env;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(env)) {
    out[k] = SECRET_ENV_NAME_RE.test(k) ? maskIfLiteralSecret(v) : v;
  }
  return out;
}

function rehydrateStringMap(incoming: unknown, existing: unknown, onlyKeys?: (k: string) => boolean): unknown {
  if (!isPlainObject(incoming) || !isPlainObject(existing)) return incoming;
  const out: Record<string, unknown> = { ...incoming };
  for (const [k, v] of Object.entries(incoming)) {
    if (onlyKeys && !onlyKeys(k)) continue;
    if (v === REDACTED_SENTINEL && typeof existing[k] === "string") {
      out[k] = existing[k];
    }
  }
  return out;
}

const MODEL_OVERRIDE_KEYS = ["modelOverrides", "imageModelOverrides", "classifierModelOverrides"] as const;

function modelEntryKey(model: Record<string, unknown>): string {
  const rawType = typeof model.type === "string" ? model.type.trim() : "";
  const type = rawType || "chat";
  return `${type}:${String(model.id ?? "")}`;
}

function redactOverridesMap(rawMap: unknown): unknown {
  if (!isPlainObject(rawMap)) return rawMap;
  const overrides: Record<string, unknown> = {};
  for (const [mid, rawOv] of Object.entries(rawMap)) {
    if (isPlainObject(rawOv) && rawOv.headers !== undefined) {
      overrides[mid] = { ...rawOv, headers: redactHeadersMap(rawOv.headers) };
    } else {
      overrides[mid] = rawOv;
    }
  }
  return overrides;
}

function rehydrateOverridesMap(incomingMap: unknown, diskMap: unknown): unknown {
  if (!isPlainObject(incomingMap) || !isPlainObject(diskMap)) return incomingMap;
  const overrides: Record<string, unknown> = { ...incomingMap };
  for (const [mid, rawOv] of Object.entries(incomingMap)) {
    const diskOv = diskMap[mid];
    if (isPlainObject(rawOv) && isPlainObject(diskOv) && rawOv.headers !== undefined) {
      overrides[mid] = { ...rawOv, headers: rehydrateStringMap(rawOv.headers, diskOv.headers) };
    }
  }
  return overrides;
}

/**
 * Strip literal secrets from `models.json` or `mcp.json` before returning JSON to the browser.
 * Preserves `${VAR}` env refs and `!command` resolvers so users can inspect/edit wiring cleanly.
 */
export function redactConfigForBrowser(file: "models" | "mcp", doc: unknown): Record<string, unknown> {
  if (!isPlainObject(doc)) return {};
  if (file === "models") {
    const out: Record<string, unknown> = { ...doc };
    if (isPlainObject(doc.providers)) {
      const providers: Record<string, unknown> = {};
      for (const [id, rawProv] of Object.entries(doc.providers)) {
        if (!isPlainObject(rawProv)) {
          providers[id] = rawProv;
          continue;
        }
        const prov: Record<string, unknown> = { ...rawProv };
        if (prov.apiKey !== undefined) prov.apiKey = maskIfLiteralSecret(prov.apiKey);
        if (prov.headers !== undefined) prov.headers = redactHeadersMap(prov.headers);
        for (const key of MODEL_OVERRIDE_KEYS) {
          if (isPlainObject(prov[key])) {
            prov[key] = redactOverridesMap(prov[key]);
          }
        }
        if (Array.isArray(prov.models)) {
          prov.models = prov.models.map((m) =>
            isPlainObject(m) && m.headers !== undefined ? { ...m, headers: redactHeadersMap(m.headers) } : m
          );
        }
        providers[id] = prov;
      }
      out.providers = providers;
    }
    return out;
  }

  const out: Record<string, unknown> = { ...doc };
  if (isPlainObject(doc.mcpServers)) {
    const servers: Record<string, unknown> = {};
    for (const [name, rawSrv] of Object.entries(doc.mcpServers)) {
      if (!isPlainObject(rawSrv)) {
        servers[name] = rawSrv;
        continue;
      }
      const srv: Record<string, unknown> = { ...rawSrv };
      if (srv.headers !== undefined) srv.headers = redactHeadersMap(srv.headers);
      if (srv.env !== undefined) srv.env = redactEnvMap(srv.env);
      if (isPlainObject(srv.oauth) && srv.oauth.clientSecret !== undefined) {
        srv.oauth = { ...srv.oauth, clientSecret: maskIfLiteralSecret(srv.oauth.clientSecret) };
      }
      servers[name] = srv;
    }
    out.mcpServers = servers;
  }
  return out;
}

/**
 * Restore untouched `REDACTED_SENTINEL` secrets from the on-disk document before writing back.
 */
export function rehydrateRedactedSecrets(
  file: "models" | "mcp",
  incoming: Record<string, unknown>,
  disk: Record<string, unknown>
): Record<string, unknown> {
  if (file === "models") {
    const out = { ...incoming };
    if (isPlainObject(incoming.providers) && isPlainObject(disk.providers)) {
      const providers: Record<string, unknown> = { ...incoming.providers };
      for (const [id, rawProv] of Object.entries(incoming.providers)) {
        const diskProv = disk.providers[id];
        if (!isPlainObject(rawProv) || !isPlainObject(diskProv)) continue;
        const prov: Record<string, unknown> = { ...rawProv };
        if (prov.apiKey === REDACTED_SENTINEL && typeof diskProv.apiKey === "string") {
          prov.apiKey = diskProv.apiKey;
        }
        if (prov.headers !== undefined) prov.headers = rehydrateStringMap(prov.headers, diskProv.headers);
        for (const key of MODEL_OVERRIDE_KEYS) {
          if (isPlainObject(prov[key]) && isPlainObject(diskProv[key])) {
            prov[key] = rehydrateOverridesMap(prov[key], diskProv[key]);
          }
        }
        if (Array.isArray(prov.models) && Array.isArray(diskProv.models)) {
          const diskByKey = new Map<string, Record<string, unknown>>();
          for (const dm of diskProv.models) {
            if (isPlainObject(dm) && typeof dm.id === "string") diskByKey.set(modelEntryKey(dm), dm);
          }
          prov.models = prov.models.map((m) => {
            if (!isPlainObject(m) || typeof m.id !== "string") return m;
            const dm = diskByKey.get(modelEntryKey(m));
            if (!dm || m.headers === undefined) return m;
            return { ...m, headers: rehydrateStringMap(m.headers, dm.headers) };
          });
        }
        providers[id] = prov;
      }
      out.providers = providers;
    }
    return out;
  }

  const out = { ...incoming };
  if (isPlainObject(incoming.mcpServers) && isPlainObject(disk.mcpServers)) {
    const servers: Record<string, unknown> = { ...incoming.mcpServers };
    for (const [name, rawSrv] of Object.entries(incoming.mcpServers)) {
      const diskSrv = disk.mcpServers[name];
      if (!isPlainObject(rawSrv) || !isPlainObject(diskSrv)) continue;
      const srv: Record<string, unknown> = { ...rawSrv };
      if (srv.headers !== undefined) srv.headers = rehydrateStringMap(srv.headers, diskSrv.headers);
      if (srv.env !== undefined) {
        srv.env = rehydrateStringMap(srv.env, diskSrv.env, (k) => SECRET_ENV_NAME_RE.test(k));
      }
      if (isPlainObject(srv.oauth) && isPlainObject(diskSrv.oauth)) {
        if (srv.oauth.clientSecret === REDACTED_SENTINEL && typeof diskSrv.oauth.clientSecret === "string") {
          srv.oauth = { ...srv.oauth, clientSecret: diskSrv.oauth.clientSecret };
        }
      }
      servers[name] = srv;
    }
    out.mcpServers = servers;
  }
  return out;
}

/** Strip secret-looking env/header literals, partial quoted values, and token patterns in raw text previews. */
export function redactPreviewText(text: string): string {
  return text
    .replace(
      /"([^"\n]*(?:token|key|secret|pass|pwd|auth|credential|cookie|bearer|x-[a-z0-9-]+)[^"\n]*)"\s*:\s*"([^"$!\n][^"\n]*)(?:"|$)/gi,
      `"$1": "${REDACTED_SENTINEL}"`
    )
    .replace(/\bBearer\s+(?!\$\{)[A-Za-z0-9._~+/-]{6,}=*/gi, `Bearer ${REDACTED_SENTINEL}`)
    .replace(/(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{12,}|AIza[A-Za-z0-9_-]{12,})/g, REDACTED_SENTINEL);
}
