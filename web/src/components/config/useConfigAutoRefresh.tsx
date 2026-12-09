import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { uiText } from "../../lib/i18n";
import { RefreshIcon, WarningIcon } from "../Icons";

interface UseConfigAutoRefreshOptions {
  /** Whether the parent panel/editor is currently mounted & visible. */
  active: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  watchResources: ReadonlyArray<string>;
  isDirty: boolean;
  /** Optional predicate returning true right after this panel's own auto-save to ignore self WS echoes. */
  suppressEcho?: () => boolean;
  onReload: (resource?: string) => void | Promise<void>;
}

/**
 * Automatically refreshes panel data on panel activation, window focus/visibility restore,
 * and backend `config_updated` broadcasts (`source === "external"` or `"ui"`).
 * When the panel has unsaved local edits (`isDirty`), sets `hasExternalUpdate` instead
 * of clobbering user drafts.
 */
export function useConfigAutoRefresh({
  active,
  configRevision = 0,
  lastConfigResource,
  watchResources,
  isDirty,
  suppressEcho,
  onReload
}: UseConfigAutoRefreshOptions) {
  const [hasExternalUpdate, setHasExternalUpdate] = useState(false);
  const lastSeenRevRef = useRef(configRevision);
  const wasActiveRef = useRef(active);
  const lastFocusRefreshAtRef = useRef(0);

  const onReloadRef = useRef(onReload);
  onReloadRef.current = onReload;
  const isDirtyRef = useRef(isDirty);
  isDirtyRef.current = isDirty;
  const suppressEchoRef = useRef(suppressEcho);
  suppressEchoRef.current = suppressEcho;

  const triggerOrNotify = useCallback((resource?: string) => {
    if (suppressEchoRef.current?.()) return;
    if (isDirtyRef.current) {
      setHasExternalUpdate(true);
    } else {
      setHasExternalUpdate(false);
      void onReloadRef.current(resource);
    }
  }, []);

  // Re-sync when panel transitions from hidden -> active
  useEffect(() => {
    const prevActive = wasActiveRef.current;
    wasActiveRef.current = active;
    if (active && !prevActive && !isDirtyRef.current) {
      triggerOrNotify();
    }
  }, [active, triggerOrNotify]);

  // React to server WS config_updated broadcasts
  useEffect(() => {
    if (configRevision === lastSeenRevRef.current) return;
    lastSeenRevRef.current = configRevision;
    const matched =
      !lastConfigResource ||
      lastConfigResource === "all" ||
      watchResources.includes(lastConfigResource);
    if (matched && (active || isDirtyRef.current)) triggerOrNotify(lastConfigResource);
  }, [configRevision, lastConfigResource, watchResources, active, triggerOrNotify]);

  // Re-sync on tab focus / visibility change while active (throttled >= 1500ms)
  useEffect(() => {
    if (!active) return;
    const onFocusOrVisible = () => {
      if (document.visibilityState === "hidden") return;
      const now = Date.now();
      if (now - lastFocusRefreshAtRef.current < 1500) return;
      lastFocusRefreshAtRef.current = now;
      if (!isDirtyRef.current) triggerOrNotify();
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [active, triggerOrNotify]);

  const dismissExternalUpdate = useCallback(() => setHasExternalUpdate(false), []);
  const acceptExternalUpdate = useCallback(() => {
    setHasExternalUpdate(false);
    void onReloadRef.current();
  }, []);

  useEffect(() => {
    if (!isDirty && hasExternalUpdate) {
      setHasExternalUpdate(false);
    }
  }, [isDirty, hasExternalUpdate]);

  return {
    hasExternalUpdate,
    dismissExternalUpdate,
    acceptExternalUpdate
  };
}

export function ExternalUpdateBanner({
  visible,
  onReload,
  onDismiss
}: {
  visible: boolean;
  onReload: () => void;
  onDismiss: () => void;
}) {
  if (!visible) return null;
  return (
    <div class="cfg-banner-alert is-warning" role="status">
      <WarningIcon size={14} />
      <span>{uiText("检测到磁盘配置已在外部更新，当前保留您的未保存草稿。")}</span>
      <div class="cfg-row-actions">
        <button type="button" class="btn-secondary btn-sm" onClick={onReload}>
          <RefreshIcon size={12} />
          <span>{uiText("重载最新配置")}</span>
        </button>
        <button type="button" class="btn-ghost btn-sm" onClick={onDismiss}>
          {uiText("暂不重载")}
        </button>
      </div>
    </div>
  );
}
