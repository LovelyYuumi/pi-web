import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePiInvocation } from "../platform/pi-spawn.js";

export type PiSchemaKind = "settings" | "mcp" | "models" | "keybindings" | "theme";

export interface SchemaIssue {
  path: string;
  message: string;
  code: string;
  severity: "error" | "warning";
}

export interface SchemaResolution {
  file: PiSchemaKind;
  schema: Record<string, unknown>;
  source: "pi-install" | "bundled";
  schemaVersion: string;
}

export interface SchemaValidationResult {
  valid: boolean;
  errors: SchemaIssue[];
  warnings: SchemaIssue[];
  source: "pi-install" | "bundled";
  schemaVersion: string;
}

const VALID_KINDS = new Set<PiSchemaKind>(["settings", "mcp", "models", "keybindings", "theme"]);
const BUNDLED_SCHEMA_VERSION = "1.10.0";

const adjacentSchemaRootCache = new Map<string, { schemasDir: string; version: string } | null>();
const resolvedSchemaCache = new Map<string, SchemaResolution>();

/** Clear cached Pi schema roots and parsed schema JSON documents (for tests or after Pi upgrade). */
export function clearPiSchemaCache(): void {
  adjacentSchemaRootCache.clear();
  resolvedSchemaCache.clear();
}

function repoRoot(): string {
  // Works both from src/pi/* and dist/pi/*.
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

function findAdjacentSchemaRoot(piBin?: string): { schemasDir: string; version: string } | null {
  if (!piBin) return null;
  if (adjacentSchemaRootCache.has(piBin)) {
    return adjacentSchemaRootCache.get(piBin) ?? null;
  }
  const invocation = resolvePiInvocation(piBin, []);
  const candidates = [invocation.resolvedBinaryPath, ...(invocation.args[0] ? [invocation.args[0]] : [])];
  for (const rawTarget of candidates) {
    if (!rawTarget || (!rawTarget.includes("/") && !rawTarget.includes("\\") && !existsSync(rawTarget))) continue;
    let cur: string;
    try {
      cur = dirname(realpathSync(rawTarget));
    } catch {
      cur = dirname(rawTarget);
    }
    for (let depth = 0; depth < 5; depth++) {
      const schemaDir = join(cur, "schemas");
      if (existsSync(join(schemaDir, "settings.schema.json"))) {
        let pkgVersion = BUNDLED_SCHEMA_VERSION;
        const pkgPath = join(cur, "package.json");
        if (existsSync(pkgPath)) {
          try {
            const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
            if (typeof parsed.version === "string" && parsed.version.trim()) pkgVersion = parsed.version.trim();
          } catch {
            // keep default
          }
        }
        const found = { schemasDir: schemaDir, version: pkgVersion };
        adjacentSchemaRootCache.set(piBin, found);
        return found;
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  adjacentSchemaRootCache.set(piBin, null);
  return null;
}

export function isSchemaKind(value: string): value is PiSchemaKind {
  return VALID_KINDS.has(value as PiSchemaKind);
}

/**
 * Load the authoritative Pi JSON schema, preferring the connected Pi package's
 * own schemas directory and falling back to Pi Studio's vendored baseline schemas.
 */
export function resolvePiSchema(file: PiSchemaKind, piBin?: string, piVersion?: string): SchemaResolution {
  const cacheKey = `${file}\0${piBin ?? ""}\0${piVersion ?? ""}`;
  const cached = resolvedSchemaCache.get(cacheKey);
  if (cached) return cached;

  const adjacent = findAdjacentSchemaRoot(piBin);
  if (adjacent) {
    const candidatePath = join(adjacent.schemasDir, `${file}.schema.json`);
    if (existsSync(candidatePath)) {
      const resolved: SchemaResolution = {
        file,
        schema: JSON.parse(readFileSync(candidatePath, "utf8")) as Record<string, unknown>,
        source: "pi-install",
        schemaVersion: piVersion || adjacent.version
      };
      resolvedSchemaCache.set(cacheKey, resolved);
      return resolved;
    }
  }
  const bundledPath = join(repoRoot(), "schemas", "baseline", `${file}.schema.json`);
  const resolved: SchemaResolution = {
    file,
    schema: JSON.parse(readFileSync(bundledPath, "utf8")) as Record<string, unknown>,
    source: "bundled",
    schemaVersion: BUNDLED_SCHEMA_VERSION
  };
  resolvedSchemaCache.set(cacheKey, resolved);
  return resolved;
}

function compareSemver(a?: string, b?: string): number {
  const parse = (s?: string) => {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(s ?? "");
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i]! - pb[i]!;
  }
  return 0;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function resolveRef(root: Record<string, unknown>, ref: string): Record<string, unknown> | null {
  if (!ref.startsWith("#/")) return null;
  let cur: unknown = root;
  for (const seg of ref.slice(2).split("/")) {
    const key = seg.replaceAll("~1", "/").replaceAll("~0", "~");
    if (!isPlainObject(cur)) return null;
    cur = cur[key];
  }
  return isPlainObject(cur) ? cur : null;
}

function matchesType(value: unknown, expected: string): boolean {
  if (expected === "string") return typeof value === "string";
  if (expected === "boolean") return typeof value === "boolean";
  if (expected === "null") return value === null;
  if (expected === "array") return Array.isArray(value);
  if (expected === "object") return isPlainObject(value);
  if (expected === "number") return typeof value === "number" && Number.isFinite(value);
  if (expected === "integer") return typeof value === "number" && Number.isInteger(value);
  return true;
}

interface ValidateContext {
  root: Record<string, unknown>;
  downgradeAdditionalProps: boolean;
  /** In patch mode, unknown properties on disk outside touchedKeys warn instead of blocking. */
  touchedTopKeys?: Set<string>;
  /** Union member known properties at an `anyOf` path must stay strict errors so sibling variants cannot be bypassed. */
  unionKnownPropsAtPath?: { path: string; keys: Set<string> };
}

function validateNode(
  value: unknown,
  schema: Record<string, unknown>,
  jsonPath: string,
  ctx: ValidateContext,
  depth = 0
): SchemaIssue[] {
  if (depth > 40) return [];
  if (typeof schema.$ref === "string") {
    const target = resolveRef(ctx.root, schema.$ref);
    if (target) return validateNode(value, target, jsonPath, ctx, depth + 1);
  }

  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf.filter(isPlainObject);
    // First pass: evaluate branches strictly (without downgrading unknown_property) so e.g. a stdio
    // server with numeric args cannot falsely satisfy a tiny project-override branch via warnings.
    if (ctx.downgradeAdditionalProps) {
      for (const branch of branches) {
        const strictRes = validateNode(value, branch, jsonPath, { ...ctx, downgradeAdditionalProps: false }, depth + 1);
        if (strictRes.every((i) => i.severity !== "error")) return strictRes;
      }
    }
    let branchCtx = ctx;
    if (isPlainObject(value)) {
      const unionKeys = new Set<string>();
      for (const branch of branches) {
        const resolved = typeof branch.$ref === "string" ? resolveRef(ctx.root, branch.$ref) ?? branch : branch;
        if (isPlainObject(resolved.properties)) {
          for (const k of Object.keys(resolved.properties)) unionKeys.add(k);
        }
      }
      if (unionKeys.size > 0) {
        branchCtx = { ...ctx, unionKnownPropsAtPath: { path: jsonPath, keys: unionKeys } };
      }
    }
    let bestIssues: SchemaIssue[] | null = null;
    let bestScore = Infinity;
    for (const branch of branches) {
      const branchIssues = validateNode(value, branch, jsonPath, branchCtx, depth + 1);
      const hardCount = branchIssues.filter((i) => i.severity === "error").length;
      const warnCount = branchIssues.filter((i) => i.severity === "warning").length;
      const score = hardCount * 100 + warnCount;
      if (score === 0) return branchIssues;
      if (score < bestScore) {
        bestScore = score;
        bestIssues = branchIssues;
      }
    }
    if (bestIssues && branches.length > 0) {
      const consts = branches.map((b) => b.const).filter((c) => c !== undefined);
      if (consts.length === branches.length) {
        return [{
          path: jsonPath,
          code: "enum_mismatch",
          severity: "error",
          message: `值必须为 ${consts.map((c) => JSON.stringify(c)).join(" | ")} 之一`
        }];
      }
      return bestIssues;
    }
  }

  const issues: SchemaIssue[] = [];
  if (schema.const !== undefined && value !== schema.const) {
    issues.push({ path: jsonPath, code: "const_mismatch", severity: "error", message: `值必须为 ${JSON.stringify(schema.const)}` });
    return issues;
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    issues.push({
      path: jsonPath,
      code: "enum_mismatch",
      severity: "error",
      message: `值必须为 ${schema.enum.map((v) => JSON.stringify(v)).join(" | ")} 之一`
    });
    return issues;
  }
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!allowed.some((t) => typeof t === "string" && matchesType(value, t))) {
      issues.push({
        path: jsonPath,
        code: "type_mismatch",
        severity: "error",
        message: `类型应为 ${allowed.join(" | ")}`
      });
      return issues;
    }
  }

  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      issues.push({ path: jsonPath, code: "min_length", severity: "error", message: `长度不能少于 ${schema.minLength}` });
    }
    if (typeof schema.pattern === "string") {
      try {
        if (!new RegExp(schema.pattern).test(value)) {
          issues.push({ path: jsonPath, code: "pattern", severity: "error", message: `格式不符合约束 (${schema.pattern})` });
        }
      } catch {
        // ignore invalid regex in external schema
      }
    }
  }

  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      issues.push({ path: jsonPath, code: "minimum", severity: "error", message: `数值不能小于 ${schema.minimum}` });
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      issues.push({ path: jsonPath, code: "exclusive_minimum", severity: "error", message: `数值必须大于 ${schema.exclusiveMinimum}` });
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      issues.push({ path: jsonPath, code: "maximum", severity: "error", message: `数值不能大于 ${schema.maximum}` });
    }
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      issues.push({ path: jsonPath, code: "min_items", severity: "error", message: `至少需要 ${schema.minItems} 项` });
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      issues.push({ path: jsonPath, code: "max_items", severity: "error", message: `最多允许 ${schema.maxItems} 项` });
    }
    if (isPlainObject(schema.items)) {
      const itemSchema = schema.items;
      value.forEach((item, idx) => {
        issues.push(...validateNode(item, itemSchema, `${jsonPath}[${idx}]`, ctx, depth + 1));
      });
    }
  }

  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (typeof reqKey === "string" && !Object.hasOwn(value, reqKey)) {
          issues.push({
            path: jsonPath ? `${jsonPath}.${reqKey}` : reqKey,
            code: "required",
            severity: "error",
            message: `缺少必填字段 ${reqKey}`
          });
        }
      }
    }

    const props = isPlainObject(schema.properties) ? schema.properties : {};
    const patterns = isPlainObject(schema.patternProperties)
      ? Object.entries(schema.patternProperties)
          .filter(([, sub]) => isPlainObject(sub))
          .map(([pat, sub]) => ({ re: new RegExp(pat), schema: sub as Record<string, unknown> }))
      : [];

    for (const [k, v] of Object.entries(value)) {
      if (jsonPath === "" && ctx.touchedTopKeys && !ctx.touchedTopKeys.has(k)) {
        continue;
      }
      const childPath = jsonPath ? `${jsonPath}.${k}` : k;
      let matched = false;
      if (Object.hasOwn(props, k) && isPlainObject(props[k])) {
        matched = true;
        issues.push(...validateNode(v, props[k] as Record<string, unknown>, childPath, ctx, depth + 1));
      }
      for (const p of patterns) {
        if (p.re.test(k)) {
          matched = true;
          issues.push(...validateNode(v, p.schema, childPath, ctx, depth + 1));
        }
      }
      if (!matched) {
        if (schema.additionalProperties === false) {
          const isUnionDiscriminatorKey =
            ctx.unionKnownPropsAtPath?.path === jsonPath && ctx.unionKnownPropsAtPath.keys.has(k);
          const asWarning =
            !isUnionDiscriminatorKey && (ctx.downgradeAdditionalProps || (jsonPath === "" && Boolean(ctx.touchedTopKeys)));
          issues.push({
            path: childPath,
            code: "unknown_property",
            severity: asWarning ? "warning" : "error",
            message: `未知字段 ${k}`
          });
        } else if (isPlainObject(schema.additionalProperties)) {
          issues.push(...validateNode(v, schema.additionalProperties, childPath, ctx, depth + 1));
        }
      }
    }
  }

  return issues;
}

/** Validate a Pi config document or patch against the active Pi JSON Schema + 1.8.0 safety rules. */
export function validatePiConfigDocument(opts: {
  file: PiSchemaKind;
  doc: unknown;
  mode: "patch" | "full";
  touchedTopKeys?: Iterable<string>;
  piBin?: string;
  piVersion?: string;
  scope?: "global" | "project";
}): SchemaValidationResult {
  const res = resolvePiSchema(opts.file, opts.piBin, opts.piVersion);
  const piNewerThanSchema = Boolean(opts.piVersion && compareSemver(opts.piVersion, res.schemaVersion) > 0);
  const ctx: ValidateContext = {
    root: res.schema,
    downgradeAdditionalProps: opts.mode === "patch" || piNewerThanSchema,
    touchedTopKeys: opts.mode === "patch" && opts.touchedTopKeys ? new Set(opts.touchedTopKeys) : undefined
  };

  const allIssues = validateNode(opts.doc, res.schema, "", ctx);

  // Additional Pi 1.8.0 MCP invariants that JSON Schema alone expresses loosely.
  if (opts.file === "mcp" && isPlainObject(opts.doc) && isPlainObject(opts.doc.mcpServers)) {
    const canonicalNames = new Map<string, string>();
    for (const [name, srv] of Object.entries(opts.doc.mcpServers)) {
      const canonical = name.replaceAll("-", "_");
      const prev = canonicalNames.get(canonical);
      if (prev && prev !== name) {
        allIssues.push({
          path: `mcpServers.${name}`,
          code: "mcp_alias_collision",
          severity: "error",
          message: `服务名 "${name}" 与 "${prev}" 仅相差 '-'/'_'，在 Pi 中属于同名冲突`
        });
      } else {
        canonicalNames.set(canonical, name);
      }
      if (!isPlainObject(srv)) continue;
      if (srv.type === "sse") {
        allIssues.push({
          path: `mcpServers.${name}.type`,
          code: "mcp_legacy_sse_unsupported",
          severity: "error",
          message: `Pi 不支持旧版 sse 传输，请改用 streamable-http / http 或 stdio`
        });
      }
      if (opts.scope === "global" && srv.command === undefined && srv.url === undefined && srv.type === undefined) {
        allIssues.push({
          path: `mcpServers.${name}`,
          code: "mcp_partial_override_project_only",
          severity: "error",
          message: "全局 mcp.json 条目必须指定 command 或 url；仅项目 .pi/mcp.json 允许局部覆写"
        });
      }
      if (opts.scope === "project" && srv.auth !== undefined) {
        allIssues.push({
          path: `mcpServers.${name}.auth`,
          code: "mcp_auth_global_only",
          severity: "error",
          message: "auth.provider 凭据透传仅允许在全局 mcp.json 中配置"
        });
      }
      if (typeof srv.command === "string" && /\s/.test(srv.command.trim()) && !existsSync(srv.command.trim())) {
        allIssues.push({
          path: `mcpServers.${name}.command`,
          code: "mcp_command_embedded_args",
          severity: "error",
          message: "Pi 1.8.0+ 要求 command 仅填单个可执行文件名，参数请放入 args 数组（例如 command: \"npx\", args: [\"-y\", ...]）"
        });
      }
    }
  }

  const errors = allIssues.filter((i) => i.severity === "error");
  const warnings = allIssues.filter((i) => i.severity === "warning");
  return {
    valid: errors.length === 0,
    errors,
    warnings,
    source: res.source,
    schemaVersion: res.schemaVersion
  };
}
