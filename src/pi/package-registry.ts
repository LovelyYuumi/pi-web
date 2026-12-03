import type { PackageRegistryItem, PackageRegistryResult } from "../shared/types.js";
import { httpsJsonRequest } from "./net-proxy.js";

const CACHE_TTL_MS = 10 * 60_000;
const cache = new Map<string, { expiresAt: number; payload: PackageRegistryResult }>();

export async function searchPiPackageRegistry(opts: {
  query?: string;
  page?: number;
  offline?: boolean;
}): Promise<PackageRegistryResult> {
  if (opts.offline) {
    return { offline: true, query: opts.query ?? "", page: 0, total: 0, packages: [] };
  }
  const q = (opts.query || "").trim();
  const page = Math.max(0, Math.min(20, Math.floor(opts.page ?? 0)));
  const cacheKey = `${page}:${q.toLowerCase()}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.payload;

  const searchExpr = q ? `keywords:pi-package ${q}` : "keywords:pi-package";
  const url =
    `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(searchExpr)}&size=20&from=${page * 20}`;
  const { status, data } = await httpsJsonRequest(url, {
    timeoutMs: 12_000,
    maxBytes: 1024 * 1024,
    allowedHosts: ["registry.npmjs.org"]
  });
  if (status < 200 || status >= 300 || !data || typeof data !== "object") {
    throw new Error(`npm 仓库查询失败 (HTTP ${status})`);
  }

  const raw = data as {
    total?: number;
    objects?: Array<{
      package?: {
        name?: string;
        version?: string;
        description?: string;
        date?: string;
        links?: { npm?: string; repository?: string };
        publisher?: { username?: string };
      };
    }>;
  };

  const packages: PackageRegistryItem[] = (raw.objects ?? [])
    .map((o) => o.package)
    .filter((p): p is NonNullable<typeof p> => Boolean(p && typeof p.name === "string"))
    .map((p) => ({
      name: p.name!,
      version: typeof p.version === "string" ? p.version : "",
      description: typeof p.description === "string" ? p.description : "",
      author: typeof p.publisher?.username === "string" ? p.publisher.username : undefined,
      updatedAt: typeof p.date === "string" ? p.date : undefined,
      npmUrl: typeof p.links?.npm === "string" ? p.links.npm : undefined,
      repoUrl: typeof p.links?.repository === "string" ? p.links.repository : undefined
    }));

  const payload: PackageRegistryResult = {
    offline: false,
    query: q,
    page,
    total: typeof raw.total === "number" ? raw.total : packages.length,
    packages
  };
  cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
  return payload;
}
