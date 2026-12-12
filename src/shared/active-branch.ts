/** Only include the selected leaf's ancestors. Never concatenate abandoned siblings on recovery. */
export function activeBranch(entries: Record<string, unknown>[], leaf: string | null | undefined) {
  const byId = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    if (typeof entry.id === "string") byId.set(entry.id, entry);
  }
  const branch: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  while (leaf) {
    const entry = byId.get(leaf);
    if (!entry || seen.has(leaf)) return [];
    branch.push(entry);
    seen.add(leaf);
    leaf = typeof entry.parentId === "string" ? entry.parentId : null;
  }
  return branch.reverse();
}
