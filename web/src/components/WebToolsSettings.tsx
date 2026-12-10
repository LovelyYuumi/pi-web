import { useCallback, useEffect, useState } from "preact/hooks";
import type { WebToolsError, WebToolsStatus } from "@shared/types";
import { fetchWebTools, setWebToolsEnabled } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CheckIcon, FileCodeIcon, SearchIcon } from "./Icons";

const TOOLS = [
  { name: "联网搜索", description: "通过 Exa 搜索公开网页，必要时使用 DuckDuckGo。", Icon: SearchIcon },
  { name: "网页抓取", description: "从链接读取正文，适合文档、文章和规范。", Icon: FileCodeIcon },
] as const;

const ERRORS: Record<WebToolsError, string> = {
  offline: "当前服务以离线模式运行。请在联网模式下启用网页工具。",
  node_unsupported: "网页工具需要 Node.js 22.19 或更高版本。",
  pi_unsupported: "当前 Pi CLI 未能运行原生 MCP 命令。请升级 Pi 后重试。",
  config_conflict: "无法读取 mcp.json，或同名工具已被自定义。请检查 Pi 的 MCP 配置后重试。",
  install_failed: "网页工具下载或安装失败。请检查网络或磁盘空间后重试。",
  check_failed: "Pi 未能连接网页工具。请重试启用。",
  save_failed: "未能更新网页工具设置。请检查 Pi 配置目录的写入权限。"
};

const PENDING = {
  installing: "正在下载网页工具…",
  checking: "正在检查搜索服务连接…",
  disabling: "正在停用网页工具…"
};

export function WebToolsSettings() {
  const [status, setStatus] = useState<WebToolsStatus>();
  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState("");
  const pending = Boolean(status?.pending);
  const enabled = status?.searchEnabled;
  const deferredSessions = status?.deferredSessions ?? 0;
  const canEnable = status && status.error !== "config_conflict" && status.error !== "offline" && status.error !== "node_unsupported";

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setStatus(await fetchWebTools(signal));
      setRequestError("");
    } catch (error) {
      if (!signal?.aborted) setRequestError(error instanceof Error ? error.message : uiText("读取网页工具状态失败。"));
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      await load(controller.signal);
      if (!controller.signal.aborted) timer = window.setTimeout(poll, 1000);
    };
    timer = window.setTimeout(poll, 1000);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [load, pending]);

  const update = async (enable: boolean) => {
    setRequesting(true);
    setRequestError("");
    try {
      setStatus(await setWebToolsEnabled(enable, undefined, true));
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : uiText("更新网页工具失败。"));
    } finally {
      setRequesting(false);
    }
  };

  const statusLabel = status?.pending ? PENDING[status.pending]
    : enabled ? "已默认启用公开网页搜索与抓取，可随时停用。"
    : status?.installed ? "已安装，当前已停用。"
    : status ? "尚未启用" : "正在读取网页工具状态…";
  const error = requestError || (status?.error && uiText(ERRORS[status.error]));

  return (
    <div class="settings-card agent-setup-card web-tools-settings">
      <ul class="web-tools-list" aria-label={uiText("随 Pi 提供的网页工具")}>
        {TOOLS.map(({ name, description, Icon }) => (
          <li class="agent-setup-head" key={name}>
            <span class="agent-setup-icon" aria-hidden="true"><Icon size={18} /></span>
            <div class="agent-setup-identity">
              <h3>{uiText(name)}</h3>
              <p>{uiText(description)}</p>
            </div>
          </li>
        ))}
      </ul>
      <div class="web-tools-feedback" role="status">
        {!error ? (
          <p class={`agent-setup-status${enabled ? " is-ready" : ""}`}>
            {enabled && !pending ? <CheckIcon /> : null}{uiText(statusLabel)}
          </p>
        ) : null}
        {!pending && deferredSessions > 0 ? (
          <p class="wb-empty-note">{uiText("{0} 个忙碌会话结束当前任务后会应用这项设置。", deferredSessions)}</p>
        ) : null}
      </div>
      {error ? <p class="agent-setup-status is-error" role="alert">{error}</p> : null}
      <div class="agent-setup-actions">
        {status && !enabled ? (
          <button type="button" class="btn-primary" disabled={!canEnable || pending || requesting} onClick={() => void update(true)}>
            {uiText(status.installed ? "启用网页工具" : "安装并启用")}
          </button>
        ) : null}
        {enabled ? (
          <button type="button" class="btn-secondary" disabled={pending || requesting} onClick={() => void update(false)}>
            {uiText("停用网页工具")}
          </button>
        ) : null}
        {requestError || status?.error === "config_conflict" ? (
          <button type="button" class="btn-secondary" disabled={requesting} onClick={() => void load()}>{uiText("重新读取")}</button>
        ) : null}
      </div>
    </div>
  );
}
