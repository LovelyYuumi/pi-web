import { useEffect, useState } from "preact/hooks";

export type MacAppearance = { supported: boolean; scheme: "light" | "dark" | null };

export function useMacAppearance(enabled: boolean, follow: boolean): MacAppearance | undefined {
  const [appearance, setAppearance] = useState<MacAppearance>();

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let pending = false;
    let supported = true;

    async function refresh() {
      if (pending || document.hidden || !supported || controller.signal.aborted) return;
      pending = true;
      try {
        const response = await fetch("/api/platform/appearance", { signal: controller.signal });
        if (response.ok) {
          const next: MacAppearance = await response.json();
          supported = next.supported;
          if (!controller.signal.aborted) {
            setAppearance(current => current?.supported === next.supported && current.scheme === next.scheme ? current : next);
          }
        } else if (response.status === 401 || response.status === 403) {
          supported = false;
          if (!controller.signal.aborted) setAppearance(undefined);
        }
      } catch {
        // The browser preference remains available if the local service cannot be reached.
      } finally {
        pending = false;
        if (follow && supported && !document.hidden && !controller.signal.aborted) {
          timer = window.setTimeout(refresh, 3000);
        }
      }
    }

    const onVisibility = () => {
      window.clearTimeout(timer);
      void refresh();
    };
    if (follow) document.addEventListener("visibilitychange", onVisibility);
    else if (document.hidden) document.addEventListener("visibilitychange", onVisibility, { once: true });
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, follow]);

  return appearance;
}
