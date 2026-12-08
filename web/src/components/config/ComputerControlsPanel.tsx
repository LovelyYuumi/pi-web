import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { ComputerControlsStatus, DesktopApprovalMode, DriverRevealResult } from "@shared/types";
import { apiFetch } from "../../lib/api";
import { uiText } from "../../lib/i18n";
import { ConfigBlock, PathCopyChip, ToggleSwitch } from "./SettingControls";
import { Select } from "../Select";
import { GlobeIcon, MonitorIcon, ShieldIcon } from "../Icons";

type Capability = "browser" | "desktop";

const revealMessages: Record<DriverRevealResult["outcome"], string> = {
  "selection-requested": "已请求文件管理器选中驱动。",
  "folder-opened": "已打开驱动所在文件夹。",
  "headless": "当前没有图形桌面，可复制驱动路径。",
  "manager-unavailable": "无法打开文件管理器，可复制驱动路径。"
};

export function ComputerControlsPanel({ onOpenAcpPermissions }: { onOpenAcpPermissions: () => void }) {
  const [status, setStatus] = useState<ComputerControlsStatus>();
  const [saving, setSaving] = useState<Capability>();
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [permission, setPermission] = useState("");
  const sequence = useRef(0);
  const browserProbe = useRef<AbortController>();
  const [testing, setTesting] = useState(false);
  const [browserResult, setBrowserResult] = useState("");
  function cancelBrowserTest() {
    browserProbe.current?.abort();
    browserProbe.current = undefined;
    setTesting(false);
    setBrowserResult("");
  }
  async function testBrowser() {
    const probe = new AbortController();
    browserProbe.current = probe;
    setTesting(true);
    setBrowserResult("");
    try {
      const { connection } = await apiFetch<{ connection: "tab" | "blank" }>("/api/computer-controls/browser-test", {
        method: "POST", body: "{}", signal: probe.signal
      });
      if (!probe.signal.aborted) setBrowserResult(connection === "tab" ? "已验证可访问授权网页。会话使用时由扩展确认目标。" : "连接成功，可从新标签页浏览网站。");
    } catch (e) { if (!probe.signal.aborted) setBrowserResult(e instanceof Error ? e.message : String(e)); }
    finally { if (!probe.signal.aborted) { browserProbe.current = undefined; setTesting(false); } }
  }
  const [revealing, setRevealing] = useState(false);
  const [location, setLocation] = useState<DriverRevealResult>();
  const [revealError, setRevealError] = useState("");
  async function revealDriver() {
    if (revealing) return;
    setRevealing(true);
    setLocation(undefined);
    setRevealError("");
    try {
      setLocation(await apiFetch<DriverRevealResult>("/api/computer-controls/reveal-driver", { method: "POST", body: "{}" }));
    } catch (e) {
      setRevealError(e instanceof Error ? e.message : String(e));
    } finally { setRevealing(false); }
  }
  async function checkPermissions() {
    setChecking(true);
    setPermission("");
    try {
      const { permission } = await apiFetch<{ permission: string }>("/api/computer-controls/permissions", { method: "POST", body: "{}" });
      setPermission(permission === "required" ? "系统权限待授权" : permission === "granted" ? "系统权限已授予" : "已连接桌面驱动");
    } catch (e) { setPermission(e instanceof Error ? e.message : String(e)); }
    finally { setChecking(false); }
  }
  const load = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const next = await apiFetch<ComputerControlsStatus>("/api/computer-controls");
      if (version === sequence.current) { setStatus(next); setError(""); }
    } catch (e) { if (version === sequence.current) setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => {
    void load();
    return () => { sequence.current++; browserProbe.current?.abort(); };
  }, [load]);
  async function change(capability: Capability, update: { enabled?: boolean; channel?: ComputerControlsStatus["browserChannel"]; approval?: DesktopApprovalMode }) {
    if (saving) return;
    const version = ++sequence.current;
    setSaving(capability);
    if (capability === "desktop" && update.enabled !== undefined) {
      setPermission("");
      setLocation(undefined);
      setRevealError("");
    } else if (capability === "browser") cancelBrowserTest();
    setError("");
    try {
      const next = await apiFetch<ComputerControlsStatus>("/api/computer-controls", {
        method: "PUT", body: JSON.stringify({ capability, ...update })
      });
      if (sequence.current === version) setStatus(next);
    } catch (e) {
      if (sequence.current === version) setError(e instanceof Error ? e.message : String(e));
    } finally { if (sequence.current === version) setSaving(undefined); }
  }
  const desktopHint = !status?.driverInstalled ? "缺少平台驱动。请重新安装 Pi Studio，并保留 npm 可选依赖。"
    : status.platform === "darwin" ? "首次操作时，请为 CuaDriver 授予辅助功能和屏幕录制权限。"
    : status.platform === "win32" ? "请保持桌面已登录并解锁。管理员窗口需要你亲自操作。"
    : status.display === "none" ? "尚未检测到图形桌面。请从已登录的桌面会话启动 Pi Studio。"
    : status.display === "wayland" ? "Wayland 可用操作取决于桌面环境。请按系统提示选择要共享的屏幕。"
    : "使用当前 X11 桌面。";
  const opencli = status?.browserChannel === "opencli";
  const desktopApproval = status?.desktopApproval ?? "ask";
  const revealLabel = status?.platform === "darwin" ? "在 Finder 显示 CuaDriver.app"
    : status?.platform === "win32" ? "在资源管理器中显示驱动"
    : status?.display === "none" ? "查看驱动路径" : "在文件管理器中显示驱动";
  return <div class="cfg-panel-inner">
    {(["browser", "desktop"] as const).map(key => {
      const browser = key === "browser";
      const label = uiText(browser ? "浏览器操控" : "Computer Use");
      const enabled = browser ? status?.browserEnabled : status?.desktopEnabled;
      const Icon = browser ? GlobeIcon : MonitorIcon;
      const conflict = browser ? status?.browserConflict : status?.desktopConflict;
      const feedback = saving === key ? "正在保存…" : !status ? "正在读取…" : conflict ? "配置冲突"
        : !browser && !status.driverInstalled ? "缺少驱动" : enabled ? "已启用" : "已停用";
      return <ConfigBlock key={key} icon={Icon} title={label}
        description={uiText(browser ? "在已登录的浏览器标签页中浏览、点击和填写表单。" : "查看应用窗口和屏幕，使用键盘与鼠标操作桌面应用。")}
        actions={<ToggleSwitch checked={!!enabled} ariaLabel={label} status={uiText(feedback)}
          disabled={!status || !!saving || conflict} onChange={value => void change(key, { enabled: value })} />}>
        {status && (enabled || (browser && status.browserConflict) || (!browser && !status.driverInstalled)) &&
          <div class="computer-control-detail">
            {browser ? status.browserConflict ? uiText("同名 MCP 配置已被自定义。请在 MCP 服务中检查冲突。")
               : <><div class="computer-browser-choice"><label for="control-browser-channel">{uiText("浏览器连接方式")}</label>
                <Select id="control-browser-channel" label={uiText("浏览器连接方式")} value={status.browserChannel} disabled={!!saving}
                  options={[
                    ...(status.opencliAvailable || opencli ? [{ value: "opencli" as const, label: "OpenCLI · Browser Bridge" }] : []),
                    { value: "chrome", label: "Playwright · Chrome" }, { value: "msedge", label: "Playwright · Edge" }
                  ]}
                  onChange={channel => void change("browser", { enabled: true, channel })} /></div>
                {uiText(opencli ? "在常用浏览器资料中启用 Browser Bridge。每个任务自动打开标签页，沿用该资料的网站登录态。" : "在常用浏览器中安装扩展。连接时直接点「允许」即可打开新标签页，沿用网站登录态。要操作已打开的页面，先勾选该标签页。")}{" "}
                <a href={opencli ? "https://chromewebstore.google.com/detail/opencli/ildkmabpimmkaediidaifkhjpohdnifk" : "https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm"} target="_blank" rel="noopener noreferrer">{uiText(opencli ? "安装 OpenCLI 官方扩展" : "安装 Playwright 官方扩展")}</a>
                <div class="computer-permission-check">
                  <button type="button" class="btn-secondary" onClick={() => testing ? cancelBrowserTest() : void testBrowser()}>
                    {uiText(testing ? "取消连接测试" : "测试浏览器连接")}</button>
                  <span role="status">{uiText(testing ? (opencli ? "正在检查 Browser Bridge…" : "等待你在浏览器中允许连接…") : browserResult)}</span>
                </div></>
              : <>{enabled && <div class="computer-approval-setting">
                  <div class="computer-browser-choice">
                    <label for="control-desktop-approval">{uiText("桌面操作审批")}</label>
                    <Select id="control-desktop-approval" label={uiText("桌面操作审批")} value={desktopApproval}
                      disabled={!!saving || conflict} options={[
                        { value: "ask", label: uiText("按范围确认") },
                        { value: "standard", label: uiText("标准模式自动允许") }
                      ]} onChange={approval => void change("desktop", { approval })} />
                  </div>
                  <div>{uiText(desktopApproval === "standard"
                    ? "自动允许标准会话查看窗口、截图及操作键鼠。系统权限仍由你授予。"
                    : "同一桌面连接会记住已确认的窗口、整屏截图和前台键鼠权限。")}</div>
                </div>}
                {uiText(desktopHint)} <span>{uiText("窗口截图会交给当前模型，并可能保存在会话历史中。")}</span>
                {enabled && status.driverInstalled && <div class="computer-permission-check">
                  <button type="button" class="btn-secondary" disabled={checking} onClick={() => void checkPermissions()}>
                    {uiText(checking ? "正在检查…" : "检查系统权限")}
                  </button>
                  <span role="status">{uiText(permission)}</span>
                  {permission === "系统权限待授权" && status.platform === "darwin" && <>
                    <a href="x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility">{uiText("辅助功能")}</a>
                    <a href="x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture">{uiText("屏幕录制")}</a>
                  </>}
                  <button type="button" class="btn-secondary" disabled={revealing} onClick={() => void revealDriver()}>
                    {uiText(revealLabel)}
                  </button>
                </div>}
                <div class={revealing || revealError || location ? "computer-permission-check" : undefined}>
                  <span role="status">{uiText(revealing ? "正在定位驱动…" : revealError || (location ? revealMessages[location.outcome] : ""))}</span>
                  {location && <PathCopyChip path={location.path} />}
                </div></>}
          </div>}
      </ConfigBlock>;
    })}
    <ConfigBlock icon={ShieldIcon} title={uiText("ACP 工具审批")}
      description={uiText("Qoder、Antigravity 的工具审批可独立设置。为已接入的 ACP 工具选择「全部自动放行」。")}
      actions={<button type="button" class="btn-secondary" onClick={onOpenAcpPermissions}>
        {uiText("打开 ACP 权限设置")}
      </button>} />
    {error && <div class="cfg-banner is-danger" role="alert"><span>{uiText(error)}</span>
      <button type="button" class="btn-secondary" onClick={() => void load()}>{uiText("重新读取")}</button></div>}
  </div>;
}
