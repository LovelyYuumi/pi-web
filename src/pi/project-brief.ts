import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import type { ProjectBrief } from "../shared/types.js";

const manifests = {
  "package.json":"Node.js", "tsconfig.json":"TypeScript", "Cargo.toml":"Rust", "go.mod":"Go",
  "pyproject.toml":"Python", "requirements.txt":"Python", "pom.xml":"Maven", "build.gradle":"Gradle",
  "build.gradle.kts":"Gradle", "Gemfile":"Ruby", "composer.json":"PHP", "Package.swift":"Swift"
};
const locks = {
  "package-lock.json":"npm", "npm-shrinkwrap.json":"npm", "yarn.lock":"yarn",
  "pnpm-lock.yaml":"pnpm", "bun.lock":"bun", "bun.lockb":"bun"
};
const paths = ["AGENTS.md", "README.md", "CONTRIBUTING.md", ...Object.keys(manifests),
  "Makefile", "index.html", "index.js", "main.go", "main.py", ...Object.keys(locks)];
const maxManifest = 128 * 1024;

async function packageInfo(path: string) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxManifest) return;
    const bytes = Buffer.alloc(stat.size + 1);
    const {bytesRead} = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size) return;
    return JSON.parse(bytes.toString("utf8", 0, bytesRead)) as {
      packageManager?:unknown; scripts?:Record<string,unknown>
    };
  } finally {
    await file.close();
  }
}

// No tree walk, script bodies, arbitrary paths, subprocesses or model requests.
export async function projectBrief(cwd: string): Promise<ProjectBrief> {
  const present = await Promise.all(paths.map(name =>
    lstat(join(cwd,name)).then(stat => stat.isFile(), () => false)));
  const found = new Set(paths.filter((_,i) => present[i]));
  const stack = new Set(Object.entries(manifests).filter(([name]) => found.has(name)).map(([,kind]) => kind));
  const files = [...found].filter(name => !Object.hasOwn(locks,name));
  const checks: string[] = [];
  const managers = new Set(Object.entries(locks).filter(([name]) => found.has(name)).map(([,kind]) => kind));
  if (found.has("package.json")) {
    const pkg = await packageInfo(join(cwd,"package.json")).catch(() => undefined);
    const declared = typeof pkg?.packageManager === "string" &&
      /^(npm|pnpm|yarn|bun)@\d[^\s]*$/.exec(pkg.packageManager)?.[1];
    if (declared) managers.add(declared);
    if (managers.size === 1 && (!pkg?.packageManager || declared)) {
      const [manager] = managers;
      stack.add(manager!);
      for (const name of ["test","typecheck","lint","check","build"]) {
        const script = pkg?.scripts?.[name];
        if (typeof script === "string" && script.trim() && !script.includes("Error: no test specified")) {
          checks.push(manager + " run " + name);
        }
      }
    }
  }
  if (found.has("Cargo.toml")) checks.push("cargo test");
  if (found.has("go.mod")) checks.push("go test ./...");
  return {stack:[...stack], files, checks, ambiguousManager:found.has("package.json") && managers.size > 1};
}
