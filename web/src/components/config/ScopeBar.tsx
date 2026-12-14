import type { ConfigScope, ProjectTrustNotice } from "@shared/types";
import { uiText } from "../../lib/i18n";
import { CodeIcon, FolderIcon, MonitorIcon, ShieldIcon, WarningIcon } from "../Icons";
import type { ActiveProjectSummary, PanelScopeMode } from "./types";

interface ScopeBarProps {
  scopeMode: PanelScopeMode;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  trustStatus?: ProjectTrustNotice | null;
  onChangeScope: (next: ConfigScope) => void;
  onOpenTrustAudit?: () => void;
  editorMode?: "form" | "json";
  onChangeEditorMode?: (mode: "form" | "json") => void;
}

/**
 * Mixed pages describe each setting’s scope next to its control.
 * 1) "browser" -> 当前浏览器
 * 2) "pi-global" -> 当前 Pi 配置 (~/.pi/agent)
 * 3) "dual-scope" -> [全局 | 当前项目] segmented switcher (+ project trust status)
 */
export function ScopeBar({
  scopeMode,
  scope,
  project,
  trustStatus,
  onChangeScope,
  onOpenTrustAudit,
  editorMode,
  onChangeEditorMode
}: ScopeBarProps) {
  if (scopeMode === "mixed") return null;
  const needsTrust =
    scope === "project" &&
    project !== null &&
    Boolean(trustStatus?.hasProtectedResources) &&
    trustStatus?.status !== "saved_approved" &&
    trustStatus?.status !== "global_always";

  return (
    <div class="cfg-scope-slot">
      {editorMode && onChangeEditorMode ? (
        <div class="cfg-mode-toggle" role="group" aria-label={uiText("编辑视图模式")}>
          <button
            type="button"
            class={`cfg-mode-btn ${editorMode === "form" ? "is-active" : ""}`}
            aria-pressed={editorMode === "form"}
            onClick={() => onChangeEditorMode("form")}
          >
            <span>{uiText("表单视图")}</span>
          </button>
          <button
            type="button"
            class={`cfg-mode-btn ${editorMode === "json" ? "is-active" : ""}`}
            aria-pressed={editorMode === "json"}
            onClick={() => onChangeEditorMode("json")}
          >
            <CodeIcon size={12} />
            <span>JSON</span>
          </button>
        </div>
      ) : null}

      {scopeMode === "browser" ? (
        <span class="cfg-scope-pill" title={uiText("仅保存在当前浏览器 localStorage")}>
          <MonitorIcon size={13} />
          <span>{uiText("当前浏览器")}</span>
        </span>
      ) : scopeMode === "pi-global" ? (
        <span class="cfg-scope-pill" title={uiText("作用于本机全局 Pi 配置")}>
          <ShieldIcon size={13} />
          <span>{uiText("当前 Pi 配置")}</span>
        </span>
      ) : (
        <div class="cfg-scope-segmented" role="group" aria-label={uiText("配置作用域")}>
          <button
            type="button"
            class={`cfg-scope-seg-btn ${scope === "global" ? "is-active" : ""}`}
            aria-pressed={scope === "global"}
            onClick={() => onChangeScope("global")}
          >
            {uiText("全局 ~/.pi")}
          </button>
          <button
            type="button"
            class={`cfg-scope-seg-btn ${scope === "project" ? "is-active" : ""}`}
            disabled={!project}
            aria-pressed={scope === "project"}
            onClick={() => onChangeScope("project")}
            title={project ? project.cwd : uiText("请先在左侧打开或选择一个项目")}
          >
            <FolderIcon size={12} />{" "}
            <span>{project ? uiText("项目：{0}", project.name) : uiText("当前项目")}</span>
          </button>
        </div>
      )}

      {needsTrust && onOpenTrustAudit ? (
        <button
          type="button"
          class="btn-ghost-sm"
          style={{ color: "var(--warn)" }}
          onClick={onOpenTrustAudit}
          data-tooltip={uiText("当前项目存在受 trust.json 门禁保护的配置，点击前往安全审计")}
        >
          <WarningIcon size={13} />
          <span>{uiText("待信任审计")}</span>
        </button>
      ) : null}
    </div>
  );
}
