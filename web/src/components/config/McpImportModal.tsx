import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ConfigScope, McpImportApplyItem, McpImportCandidate, McpImportScanPayload, McpServersPayload } from "@shared/types";
import { applyMcpImportApi, scanMcpImportApi } from "../../lib/config-api";
import { uiText } from "../../lib/i18n";
import { CheckIcon, CloseIcon, RefreshIcon, ShieldIcon, WarningIcon } from "../Icons";
import { Select } from "../Select";
import type { ActiveProjectSummary, NotifyFn } from "./types";

interface McpImportModalProps {
  open: boolean;
  scope: ConfigScope;
  project: ActiveProjectSummary | null;
  onClose: () => void;
  onImported: (payload: McpServersPayload, trustRequired: boolean) => void;
  onNotify: NotifyFn;
}

export function McpImportModal({
  open,
  scope,
  project,
  onClose,
  onImported,
  onNotify
}: McpImportModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [scan, setScan] = useState<McpImportScanPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [selected, setSelected] = useState(() => new Set<string>());
  const [policies, setPolicies] = useState<Record<string, "skip" | "rename" | "overwrite">>({});
  const [convertSecrets, setConvertSecrets] = useState(true);
  const [errMsg, setErrMsg] = useState("");

  const runScan = useCallback(async () => {
    setLoading(true);
    setErrMsg("");
    try {
      const res = await scanMcpImportApi(project?.projectId);
      setScan(res);
      const nextSelected = new Set<string>();
      const nextPolicies: Record<string, "skip" | "rename" | "overwrite"> = {};
      const seenCanonical = new Set<string>();
      for (const c of res.candidates) {
        if (!c.unsupportedSse) nextSelected.add(c.id);
        const canonical = c.name.replaceAll("-", "_").toLowerCase();
        const batchDup = seenCanonical.has(canonical);
        seenCanonical.add(canonical);
        nextPolicies[c.id] = c.collisionWith || batchDup ? "rename" : "overwrite";
      }
      setSelected(nextSelected);
      setPolicies(nextPolicies);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("扫描外部 MCP 配置失败"));
    } finally {
      setLoading(false);
    }
  }, [project?.projectId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      void runScan();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, runScan]);

  const handleApply = async () => {
    if (!scan || selected.size === 0) return;
    setApplying(true);
    setErrMsg("");
    try {
      const items: McpImportApplyItem[] = scan.candidates
        .filter((c) => selected.has(c.id) && !c.unsupportedSse)
        .map((c) => ({
          id: c.id,
          conflictPolicy: policies[c.id] || "rename",
          convertSecretsToEnvRef: convertSecrets
        }));
      const res = await applyMcpImportApi({
        scope,
        projectId: project?.projectId,
        items
      });
      onImported(res.payload, res.trustRequired);
      onNotify(
        uiText("已导入 {0} 个 MCP 服务（已默认设为停用，请在测试连接后按需启用）", res.imported.length),
        res.trustRequired ? "warning" : "info"
      );
      onClose();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("导入失败"));
    } finally {
      setApplying(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      class="cfg-import-dialog"
      aria-labelledby="mcp-import-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div class="cfg-dialog-head">
        <div>
          <h2 id="mcp-import-title" style={{ margin: 0, fontSize: "17px", fontWeight: 650 }}>
            {uiText("从本机其他 AI 客户端一键迁移 MCP")}
          </h2>
          <div class="cfg-field-hint">
            {scope === "project"
              ? uiText("目标作用域：当前项目 (.pi/mcp.json)")
              : uiText("目标作用域：全局 (~/.pi/agent/mcp.json)")}
          </div>
        </div>
        <button type="button" class="btn-ghost-sm" onClick={onClose} aria-label={uiText("关闭")}>
          <CloseIcon size={15} />
        </button>
      </div>

      <div class="cfg-dialog-body">
        <div class="cfg-banner is-accent">
          <div class="cfg-banner-content">
            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 600 }}>
              <ShieldIcon size={14} />
              <span>{uiText("安全默认策略：所有导入的 MCP 服务将默认停用 (enabled: false)")}</span>
            </div>
            <span class="cfg-field-hint">
              {uiText("导入只写入配置，不会自动拉起本地进程；你可以在列表中点击单个「测试连接」验证通过后再启用。")}
            </span>
          </div>
        </div>

        <label class="cfg-check-row">
          <input
            type="checkbox"
            checked={convertSecrets}
            onChange={(e) => setConvertSecrets(e.currentTarget.checked)}
          />
          <span>{uiText("将识别到的明文 Token / API Key 转换为 ${ENV_VAR} 环境变量占位符（推荐）")}</span>
        </label>

        {errMsg ? (
          <div class="cfg-banner is-danger" role="alert">
            <span>{errMsg}</span>
          </div>
        ) : null}

        {loading ? (
          <div class="wb-empty-note">{uiText("正在扫描 Claude Desktop / Claude Code / Cursor / VS Code / Codex / OpenCode…")}</div>
        ) : scan ? (
          <>
            <div class="dir-quick-roots">
              {scan.sources.map((s) => (
                <span key={`${s.source}-${s.path}`} class={`cfg-origin-pill ${s.found && s.count > 0 ? "is-project" : ""}`}>
                  {s.label}: {s.found ? uiText("{0} 个", s.count) : uiText("未发现")}
                </span>
              ))}
            </div>

            {scan.candidates.length === 0 ? (
              <div class="wb-empty-note">{uiText("未在常见 AI 客户端配置路径中发现可迁移的 MCP 服务。")}</div>
            ) : (
              <div class="cfg-list">
                {scan.candidates.map((c: McpImportCandidate) => {
                  const checked = selected.has(c.id);
                  return (
                    <div key={c.id} class="cfg-list-row" style={{ alignItems: "flex-start" }}>
                      <label class="cfg-check-row" style={{ paddingTop: "2px" }}>
                        <input
                          type="checkbox"
                          disabled={c.unsupportedSse}
                          checked={checked}
                          onChange={(e) => {
                            const next = new Set(selected);
                            if (e.currentTarget.checked) next.add(c.id);
                            else next.delete(c.id);
                            setSelected(next);
                          }}
                        />
                      </label>
                      <div class="cfg-list-row-main">
                        <div class="cfg-list-row-title">
                          <span>{c.name}</span>
                          <span class="mini-tag">{c.source}</span>
                          <span class="mini-tag">{c.transport}</span>
                          {c.unsupportedSse ? (
                            <span class="cfg-origin-pill is-warn">{uiText("旧版 SSE 不兼容")}</span>
                          ) : null}
                          {c.collisionWith ? (
                            <span class="cfg-origin-pill is-warn">
                              {uiText("与已有 {0} 同名冲突", c.collisionWith)}
                            </span>
                          ) : null}
                          {c.detectedSecrets.length > 0 ? (
                            <span class="cfg-origin-pill">
                              {uiText("检测到 {0} 处密钥", c.detectedSecrets.length)}
                            </span>
                          ) : null}
                        </div>
                        <div class="cfg-list-row-sub mono">{c.sourcePath}</div>
                        {c.warnings.map((w, i) => (
                          <div key={i} class="cfg-field-hint" style={{ color: "var(--warn)", display: "flex", gap: "4px" }}>
                            <WarningIcon size={12} />
                            <span>{w}</span>
                          </div>
                        ))}
                      </div>
                      {c.collisionWith && !c.unsupportedSse ? (
                        <Select<"skip" | "rename" | "overwrite">
                          id={`mcp-import-policy-${c.id}`}
                          className="cfg-select-compact"
                          label={uiText("冲突处理方式")}
                          value={policies[c.id] || "rename"}
                          options={[
                            { value: "rename", label: uiText("自动重命名") },
                            { value: "skip", label: uiText("跳过") },
                            { value: "overwrite", label: uiText("覆盖原条目") }
                          ]}
                          onChange={(nextPolicy) =>
                            setPolicies((prev) => ({
                              ...prev,
                              [c.id]: nextPolicy
                            }))
                          }
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : null}
      </div>

      <div class="cfg-dialog-foot">
        <button type="button" class="btn-secondary" disabled={loading || applying} onClick={() => void runScan()}>
          <RefreshIcon size={13} />
          <span>{uiText("重新扫描")}</span>
        </button>
        <div class="cfg-row-actions">
          <button type="button" class="btn-secondary" onClick={onClose}>
            {uiText("取消")}
          </button>
          <button
            type="button"
            class="btn-primary"
            disabled={applying || loading || selected.size === 0}
            onClick={() => void handleApply()}
          >
            <CheckIcon size={13} />
            <span>{applying ? uiText("正在导入…") : uiText("导入已选 ({0})", selected.size)}</span>
          </button>
        </div>
      </div>
    </dialog>
  );
}
