import { useCallback, useEffect, useState } from "preact/hooks";
import type { WebBrowserMode, WebToolsError, WebToolsStatus } from "@shared/types";
import { fetchWebTools, setWebToolsEnabled } from "../lib/api";
import { uiText } from "../lib/i18n";
import { CheckIcon, FileCodeIcon, GlobeIcon, SearchIcon } from "./Icons";
import { Select } from "./Select";

const TOOLS = [
  { name: "联网搜索", description: "通过 Exa 搜索公开网页，必要时使用 DuckDuckGo。", Icon: SearchIcon },
  { name: "网页抓取", description: "从链接读取正文，适合文档、文章和规范。", Icon: FileCodeIcon },
  { name: "浏览器操作", description: "打开页面、点击、填写表单和截图。可使用已登录的 Chrome 标签页。", Icon: GlobeIcon }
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
  checking: "正在检查 Pi 能否连接两项 MCP 服务…",
  disabling: "正在停用网页工具…"
};

export function WebToolsSettings() {
  const [status, setStatus] = useState<WebToolsStatus>();
  const [selectedMode, setSelectedMode] = useState<WebBrowserMode>();
  const [requesting, setRequesting] = useState(false);
  const [requestError, setRequestError] = useState("");
  const pending = Boolean(status?.pending);
  const enabled = status?.installed && status.enabledCount === 2;
  const mode = selectedMode ?? status?.browserMode ?? "chrome";
  const modeChanged = enabled && mode !== status?.browserMode;
  const updateAvailable = enabled && status?.updateAvailable;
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
      setStatus(await setWebToolsEnabled(enable, enable ? mode : undefined));
    } catch (error) {
      setRequestError(error instanceof Error ? error.message : uiText("更新网页工具失败。"));
    } finally {
      setRequesting(false);
    }
  };

  const statusLabel = status?.pending ? PENDING[status.pending]
    : updateAvailable ? "已有新版网页工具，可启用第三方 Agent 支持。"
    : enabled ? "已启用，Pi、Qoder 和 Antigravity 会话可使用网页工具。"
    : status?.enabledCount ? "网页工具仅部分可用，可以重新启用。"
    : status?.installed ? "已安装，当前已停用。"
    : status ? "尚未安装" : "正在读取网页工具状态…";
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
      <div class="web-tools-browser-setting">
        <fieldset disabled={pending || requesting}>
        <label class="field-label" for="web-tools-browser">{uiText("浏览器模式")}</label>
        <Select id="web-tools-browser" label={uiText("浏览器模式")} value={mode} onChange={setSelectedMode}
          options={[
            { value: "chrome", label: uiText("现有 Google Chrome") },
            { value: "isolated", label: uiText("独立 Chromium") }
          ]} />
        </fieldset>
        {mode === "chrome" ? (
          <p class="wb-empty-note">
            {uiText("在常用 Chrome 安装扩展。Agent 第一次使用浏览器时，在 Chrome 选择并授权标签页，即可沿用该页面登录态。")}{" "}
            <a href="https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm" target="_blank" rel="noopener noreferrer">
              {uiText("安装 Playwright 官方扩展")}
            </a>
          </p>
        ) : <p class="wb-empty-note">{uiText("独立 Chromium 使用临时资料。首次切换到该模式时会下载 Chromium。")}</p>}
      </div>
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
        {!enabled || updateAvailable || modeChanged ? (
          <button type="button" class="btn-primary" disabled={!canEnable || pending || requesting} onClick={() => void update(true)}>
            {uiText(modeChanged ? "应用浏览器模式" : updateAvailable ? "更新网页工具" : status?.installed ? "启用网页工具" : "安装并启用")}
          </button>
        ) : null}
        {Boolean(status?.enabledCount) ? (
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
