import { useEffect, useState } from "preact/hooks";
import type { SessionTextMatch } from "@shared/types";
import { findSessionText } from "./api";

interface SearchResult {
  key: string;
  revision: unknown;
  byProject: Map<string, SessionTextMatch[]>;
  truncated: boolean;
  failed: boolean;
}

export function useSessionSearch(projectIds: string[], query: string, revision: unknown, location: "active" | "archive" = "active") {
  const ids = JSON.stringify(projectIds);
  const key = JSON.stringify([ids, location, query]);
  const [result, setResult] = useState<SearchResult>();
  useEffect(() => {
    if (!query || !projectIds.length) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const byProject = new Map<string, SessionTextMatch[]>();
      let truncated = false, failed = false;
      for (const id of projectIds) {
        try {
          const page = await findSessionText(id, query, controller.signal, location);
          byProject.set(id, page.matches);
          truncated ||= page.truncated;
        } catch { failed = true; }
        if (controller.signal.aborted) return;
      }
      setResult({ key, revision, byProject, truncated, failed });
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, revision]);
  return query && result?.key === key && Object.is(result.revision, revision) ? result : undefined;
}
