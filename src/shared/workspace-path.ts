/** Resolve paths using the workspace host's path syntax, independent of the browser's OS. */
function windowsPath(path: string) {
  return /^[A-Za-z]:[\\/]|^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/.test(path);
}

export function workspacePathKey(path: string): string {
  return windowsPath(path) ? path.replaceAll("\\", "/").toLowerCase() : path;
}

export function windowsShellPath(path: string): string {
  if (path.includes("\\")) return path;
  return path.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i,
    (_, drive: string, rest?: string) => drive.toUpperCase() + ":/" + (rest ?? ""));
}

export function toolPath(cwd: string, path: string): string {
  // Preserve real scoped folder names like `@types/global.d.ts` (Pi 1.11+); only strip a
  // legacy `@` prefix before home/absolute roots (`@~/.npmrc`, `@/etc/hosts`, `@C:\...`).
  const cleaned = path.replace(/^@(?=[~/\\]|[A-Za-z]:[\\/])/, "").trim();
  if (cleaned === "~" || cleaned === "~/" || cleaned === "~\\") {
    return "~";
  }
  if (cleaned.startsWith("~/") || cleaned.startsWith("~\\")) {
    const parts: string[] = [];
    for (const piece of cleaned.slice(2).replaceAll("\\", "/").split("/")) {
      if (piece === "..") parts.pop();
      else if (piece && piece !== ".") parts.push(piece);
    }
    return parts.length > 0 ? `~/${parts.join("/")}` : "~";
  }
  const windows = windowsPath(cwd);
  const base = windows ? cwd.replaceAll("\\", "/") : cwd;
  const input = windows ? windowsShellPath(cleaned).replaceAll("\\", "/") : cleaned;
  const winRoot = (value: string) => value.match(/^(?:[A-Za-z]:|\/\/[^/]+\/[^/]+)(?=\/|$)/)?.[0];
  const absolute = windows && winRoot(input) ? input
    : input.startsWith("/") ? (windows ? winRoot(base) ?? "" : "") + input : base + "/" + input;
  const root = windows ? winRoot(absolute) ?? "" : "";
  const parts: string[] = [];
  for (const piece of absolute.slice(root.length).split("/")) {
    if (piece === "..") parts.pop();
    else if (piece && piece !== ".") parts.push(piece);
  }
  return root + "/" + parts.join("/");
}

export function workspaceRelative(root: string, absolute: string): string | undefined {
  const normalized = toolPath(root, root);
  const prefix = normalized.endsWith("/") ? normalized : normalized + "/";
  const canonical = toolPath(root, absolute);
  const inside = workspacePathKey(canonical).startsWith(workspacePathKey(prefix));
  return inside ? canonical.slice(prefix.length) : undefined;
}

export function workspaceFile<F extends { path: string }>(project: { folders: F[] }, cwd: string, path: string) {
  const absolute = toolPath(cwd, path);
  let best: { folder: F; relPath: string } | undefined;
  for (const folder of project.folders) {
    const relPath = workspaceRelative(folder.path, absolute);
    if (relPath && (!best || folder.path.length > best.folder.path.length)) best = { folder, relPath };
  }
  return best;
}
