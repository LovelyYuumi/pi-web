import { useCallback, useEffect, useState } from "preact/hooks";
import type { DaemonStatusPayload } from "@shared/types";
import { fetchServiceStatus, stopService } from "../../lib/api";
import {
  type AppearancePrefs,
  FONT_SIZE_PRESETS,
  MONO_FONT_PRESETS,
  PALETTES,
  UI_FONT_PRESETS,
  resolveColorScheme
} from "../../lib/appearance";
import { uiText, serverText } from "../../lib/i18n";
import { canShowTaskNotifications, setTaskNotifications, taskNotificationsEnabled } from "../../lib/task-notification";
import { BookOpenIcon, CheckIcon, CodeIcon, GlobeIcon, InfoIcon, MonitorIcon, PaletteIcon, RefreshIcon, ServerIcon, SlidersIcon } from "../Icons";
import { LanguageSelect } from "../LanguageSelect";
import { ConfigBlock, ConfigGroup, SettingRow, ToggleSwitch } from "./SettingControls";

interface AppearancePanelProps {
  appearance: AppearancePrefs;
  osDark: boolean;
  onChangeAppearance: (patch: Partial<AppearancePrefs>) => void;
  onResetAppearance: () => void;
}

export function AppearancePanel({
  appearance,
  osDark,
  onChangeAppearance,
  onResetAppearance
}: AppearancePanelProps) {
  const activeMonoPreset = MONO_FONT_PRESETS.find((p) => p.id === appearance.monoFont) ?? MONO_FONT_PRESETS[0]!;
  const resolvedScheme = resolveColorScheme(appearance.theme, osDark);

  return (
    <div class="cfg-panel-inner">
      <ConfigBlock icon={MonitorIcon} title={uiText("实时排版与配色预览")}
        actions={<button type="button" class="btn-secondary" onClick={onResetAppearance}>{uiText("恢复默认外观")}</button>}>
        <div class="cfg-showcase">
          <div class="cfg-showcase-chrome">
            <span class="cfg-showcase-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span class="cfg-showcase-title">Pi Studio · {resolvedScheme === "dark" ? uiText("深色") : uiText("浅色")}</span>
          </div>
          <div class="cfg-showcase-stage">
            <div class="cfg-showcase-rail" aria-hidden="true">
              <div class="cfg-showcase-rail-item is-active">
                <span class="cfg-showcase-dot-active" />
                <span>pi-web</span>
              </div>
              <div class="cfg-showcase-rail-item">
                <span>src/server</span>
              </div>
              <div class="cfg-showcase-rail-item">
                <span>web/styles</span>
              </div>
            </div>
            <div class="cfg-showcase-main">
              <div class="cfg-showcase-bubble">{uiText("帮我检查 config.css 的响应式对齐")}</div>
              <p class="cfg-showcase-prose">
                {uiText("Pi 会在安静的工作台中为你完成代码修改与验证；需要回顾详情时再展开每轮过程面板。")}
              </p>
              <pre class="cfg-showcase-code">
                <span>
                  <span class="tok-keyword">const</span> mode:{" "}
                  <span class="tok-type">UiPreset</span> ={" "}
                  <span class="tok-string">"{appearance.uiFont}"</span>;{" "}
                  <span class="tok-comment">// port 4721</span>{" "}
                  <span class="tok-number">200</span>
                </span>
                <span class="cfg-showcase-diff" aria-hidden="true">
                  <span class="is-add">+12</span>
                  <span class="is-del">-3</span>
                </span>
              </pre>
            </div>
          </div>
        </div>

      </ConfigBlock>

      <ConfigGroup icon={GlobeIcon}
        title={uiText("语言与区域")}
        description={uiText("切换界面与使用指南语言，保留当前草稿与对话原文。")}
      >
        <div class="cfg-setting-row">
          <div class="cfg-setting-info" style={{ width: "100%" }}>
            <LanguageSelect />
          </div>
        </div>
      </ConfigGroup>

      <ConfigGroup icon={PaletteIcon}
        title={uiText("色彩与明暗")}
        description={uiText("四套低饱和建筑感配色，自动适配浅色、深色与系统外观。")}
        bare
      >
        <div
          class="palette-grid"
          role="radiogroup"
          aria-label={uiText("色彩主题")}
          data-mode={resolvedScheme}
        >
          {PALETTES.map((preset) => (
            <label
              class="palette-choice"
              data-swatch={preset.id}
              data-swatch-theme={resolvedScheme}
              key={preset.id}
            >
              <input
                type="radio"
                name="studio-palette"
                checked={appearance.palette === preset.id}
                onChange={() => onChangeAppearance({ palette: preset.id })}
              />
              <span class="palette-sample" aria-hidden="true">
                <span class="sample-rail" />
                <span class="sample-lines">
                  <i />
                  <i />
                  <i />
                </span>
              </span>
              <span class="palette-caption">
                {uiText(preset.label)}
                {appearance.palette === preset.id && <CheckIcon size={14} />}
              </span>
            </label>
          ))}
        </div>

        <div class="cfg-inset-list">
          <SettingRow
            label={uiText("明暗模式")}
            description={uiText("可跟随系统自动切换，或固定为浅色 / 深色界面。")}
            control={
              <div class="cfg-tristate" role="radiogroup" aria-label={uiText("明暗模式")}>
                {([
                  ["system", uiText("跟随系统")],
                  ["light", uiText("浅色")],
                  ["dark", uiText("深色")]
                ] as const).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={appearance.theme === id}
                    class={`cfg-tristate-btn ${appearance.theme === id ? "is-active" : ""}`}
                    onClick={() => onChangeAppearance({ theme: id })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            }
          />
        </div>
      </ConfigGroup>

      <ConfigGroup icon={BookOpenIcon}
        title={uiText("界面与正文字体")}
        description={uiText("应用于导航栏、对话正文与表单标签。")}
        bare
      >
        <div class="appearance-font-grid" role="radiogroup" aria-label={uiText("界面与正文字体")}>
          {UI_FONT_PRESETS.map((preset) => {
            const isSelected = appearance.uiFont === preset.id;
            const previewFamily = preset.id === "monospace-ui" ? activeMonoPreset.cssStack : preset.cssStack;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                class={`font-choice-card ${isSelected ? "is-selected" : ""}`}
                onClick={() => onChangeAppearance({ uiFont: preset.id })}
              >
                <div class="font-choice-head">
                  <span class="font-choice-label">{uiText(preset.label)}</span>
                  {isSelected ? <CheckIcon size={13} /> : null}
                </div>
                <span class="font-choice-sub">{uiText(preset.subtitle)}</span>
                <span class="font-choice-sample" style={{ fontFamily: previewFamily }}>
                  {uiText(preset.sample)}
                </span>
              </button>
            );
          })}
        </div>
      </ConfigGroup>

      <ConfigGroup icon={CodeIcon}
        title={uiText("代码与终端等宽字体")}
        description={uiText("应用于代码块、Diff 审阅、JSON 编辑器与交互终端。")}
        bare
      >
        <div class="appearance-font-grid" role="radiogroup" aria-label={uiText("代码与终端等宽字体")}>
          {MONO_FONT_PRESETS.map((preset) => {
            const isSelected = appearance.monoFont === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                class={`font-choice-card ${isSelected ? "is-selected" : ""}`}
                onClick={() => onChangeAppearance({ monoFont: preset.id })}
              >
                <div class="font-choice-head">
                  <span class="font-choice-label">{uiText(preset.label)}</span>
                  {isSelected ? <CheckIcon size={13} /> : null}
                </div>
                <span class="font-choice-sub">{uiText(preset.subtitle)}</span>
                <span class="font-choice-sample is-mono" style={{ fontFamily: preset.cssStack }}>
                  {uiText(preset.sample)}
                </span>
              </button>
            );
          })}
        </div>
      </ConfigGroup>

      <ConfigGroup icon={SlidersIcon}
        title={uiText("阅读字号与排版密度")}
        description={uiText("基于 rem 缩放，完整尊重浏览器原生缩放比例。")}
        bare
      >
        <div class="font-size-segmented" role="radiogroup" aria-label={uiText("阅读字号与排版密度")}>
          {FONT_SIZE_PRESETS.map((preset) => {
            const isSelected = appearance.fontSize === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                class={`font-size-btn ${isSelected ? "is-selected" : ""}`}
                onClick={() => onChangeAppearance({ fontSize: preset.id })}
              >
                <span class="font-size-btn-title">{uiText(preset.label)}</span>
                <span class="font-size-btn-sub">{uiText(preset.subtitle)}</span>
              </button>
            );
          })}
        </div>
      </ConfigGroup>
    </div>
  );
}

interface ServicePanelProps {
  serviceRestarting?: boolean;
  onRestartService?: (force: boolean) => Promise<void>;
  onInstallManagedPi?: (force: boolean) => Promise<void>;
  onServiceStopped: () => void;
}

export function ServicePanel({
  serviceRestarting = false,
  onRestartService,
  onInstallManagedPi,
  onServiceStopped
}: ServicePanelProps) {
  const [taskAlerts, setTaskAlerts] = useState(taskNotificationsEnabled);
  const [taskAlertError, setTaskAlertError] = useState(false);
  const [serviceStatus, setServiceStatus] = useState<DaemonStatusPayload | null>(null);
  const [serviceLoading, setServiceLoading] = useState(false);
  const [serviceStopping, setServiceStopping] = useState(false);
  const [installingManagedPi, setInstallingManagedPi] = useState(false);
  const [errMsg, setErrMsg] = useState("");

  const loadService = useCallback(async () => {
    setServiceLoading(true);
    setErrMsg("");
    try {
      const res = await fetchServiceStatus();
      setServiceStatus(res);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : uiText("读取服务状态失败"));
    } finally {
      setServiceLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadService();
  }, [loadService]);

  const busyCount = serviceStatus?.busySessions.length ?? 0;
  const kpiCount = serviceStatus ? 3 + (serviceStatus.platform ? 1 : 0) + (serviceStatus.buildId ? 1 : 0) : 0;
  const wideCount = kpiCount === 5 ? 2 : kpiCount === 4 ? 4 : 0;

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      {serviceStatus?.staleBuild ? (
        <div class="cfg-banner is-warn" role="status">
          <div class="cfg-banner-content">
            <span>
              {uiText("检测到磁盘上的 Pi Studio 构建已更新（当前构建：")}
              <code>{serviceStatus.currentBuildId}</code>
              {uiText("），建议重启后台服务使新接口与功能生效。")}
            </span>
          </div>
        </div>
      ) : null}

      {busyCount > 0 && serviceStatus ? (
        <div class="cfg-banner is-danger" role="alert">
          <div class="cfg-banner-content">
            <strong>
              {uiText("警告：当前仍有 ")}
              {busyCount}
              {uiText(" 个运行中或等待确认的任务，停止或重启服务会中断它们：")}
            </strong>
            <ul style={{ margin: "4px 0 0", paddingLeft: "18px" }}>
              {serviceStatus.busySessions.map((b) => (
                <li key={b.sessionKey}>
                  [{b.status}] {b.sessionName || b.sessionId}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      {serviceStatus?.piWarning ? (
        <div class="cfg-banner is-warn" role="status">
          <div class="cfg-banner-content">
            <strong>{uiText("Pi CLI 版本低于参考基线 v{0}", serviceStatus.piReferenceVersion || "1.8.0")}</strong>
            <span>{serverText(serviceStatus.piWarning)}</span>
            <span class="cfg-banner-hint">
              {uiText("若全局 npm 镜像尚未同步新版本，可执行")}
              {" "}
              <code>npm install -g @earendil-works/pi-coding-agent@latest --registry=https://registry.npmjs.org</code>
              {serviceStatus.canInstallManagedPi ? uiText("，或直接切换到 Pi Studio 托管的官方发布包。") : ""}
            </span>
          </div>
          {onInstallManagedPi && serviceStatus.canInstallManagedPi && serviceStatus.canRestart !== false ? (
            <div class="cfg-banner-actions">
              <button
                type="button"
                class="btn-primary"
                disabled={installingManagedPi || serviceRestarting || serviceStopping || serviceLoading}
                onClick={async () => {
                  if (installingManagedPi || serviceRestarting) return;
                  setInstallingManagedPi(true);
                  setErrMsg("");
                  try {
                    await onInstallManagedPi(busyCount > 0);
                  } catch (err) {
                    setErrMsg(err instanceof Error ? err.message : uiText("安装并切换托管版 Pi CLI 失败"));
                  } finally {
                    setInstallingManagedPi(false);
                  }
                }}
              >
                {installingManagedPi
                  ? uiText("正在下载并切换…")
                  : serviceStatus.piManagedInstalled
                    ? uiText("切换到托管版 Pi v{0}", serviceStatus.piReferenceVersion || "1.8.0")
                    : uiText("安装并切换到托管版 Pi v{0}", serviceStatus.piReferenceVersion || "1.8.0")}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {serviceLoading ? (
        <div class="wb-empty-note">{uiText("正在读取本地服务状态…")}</div>
      ) : serviceStatus ? (
        <ConfigBlock icon={ServerIcon} title={uiText("服务运行状态")}>
          <dl class="cfg-kpi-grid">
            <div class={`cfg-kpi-tile ${wideCount >= 1 ? "is-wide" : ""}`}>
              <dt class="cfg-kpi-label">
                <span class="cfg-status-dot" aria-hidden="true" />
                <span>{uiText("本地守护进程")}</span>
              </dt>
              <dd class="cfg-kpi-value" title={serviceStatus.url || ""}>
                {(serviceStatus.url || "").replace(/^https?:\/\//, "") || "127.0.0.1"}
              </dd>
              <dd class="cfg-kpi-sub">PID {serviceStatus.pid}</dd>
            </div>

            <div class={`cfg-kpi-tile ${wideCount >= 2 ? "is-wide" : ""}`}>
              <dt class="cfg-kpi-label">
                <span>{uiText("Pi CLI 内核")}</span>
                {serviceStatus.piUsingManaged ? (
                  <span class="cfg-kpi-pill">{uiText("托管")}</span>
                ) : serviceStatus.piWarning ? (
                  <span class="cfg-kpi-pill is-warn">{uiText("建议升级")}</span>
                ) : null}
              </dt>
              <dd class="cfg-kpi-value">v{serviceStatus.piVersion}</dd>
              <dd class="cfg-kpi-sub" title={serviceStatus.piBin}>
                {serviceStatus.piBin}
              </dd>
            </div>

            <div class={`cfg-kpi-tile ${wideCount >= 3 ? "is-wide" : ""}`}>
              <dt class="cfg-kpi-label">{uiText("项目与活跃会话")}</dt>
              <dd class="cfg-kpi-value">
                {serviceStatus.projects.length} / {serviceStatus.activeSessions.length}
              </dd>
              <dd class="cfg-kpi-sub">
                {uiText("已打开项目：")}
                {serviceStatus.projects.length}
                {uiText(" 个 · 活跃 Pi 会话：")}
                {serviceStatus.activeSessions.length}
                {uiText(" 个")}
              </dd>
            </div>

            {serviceStatus.platform ? (
              <div class={`cfg-kpi-tile ${wideCount >= 4 ? "is-wide" : ""}`}>
                <dt class="cfg-kpi-label">{uiText("运行环境")}</dt>
                <dd class="cfg-kpi-value">
                  {serviceStatus.platform.os} / {serviceStatus.platform.arch}
                </dd>
                <dd class="cfg-kpi-sub">
                  {uiText("交互终端：")}
                  {serviceStatus.platform.pty.backend === "node-pty"
                    ? "node-pty"
                    : serviceStatus.platform.pty.backend === "python3"
                      ? uiText("python3（回退）")
                      : uiText("不可用")}
                </dd>
              </div>
            ) : null}

            {serviceStatus.buildId ? (
              <div class="cfg-kpi-tile">
                <dt class="cfg-kpi-label">{uiText("运行构建指纹")}</dt>
                <dd class="cfg-kpi-value">{serviceStatus.buildId}</dd>
                <dd class="cfg-kpi-sub">
                  {serviceStatus.staleBuild ? uiText("检测到新构建待重启") : uiText("与磁盘构建一致")}
                </dd>
              </div>
            ) : null}
          </dl>
        </ConfigBlock>
      ) : null}

      {serviceStatus?.platform?.pty.reason ? (
        <div class="cfg-banner is-warn" role="status">
          <span>{serverText(serviceStatus.platform.pty.reason)}</span>
        </div>
      ) : null}

      {canShowTaskNotifications() ? (
        <ConfigGroup icon={MonitorIcon}
          title={uiText("桌面通知")}
          description={uiText("浏览器标签页在后台保持连接时，接收任务完成提醒。")}
        >
          <SettingRow
            label={uiText("后台任务完成通知")}
            description={uiText("保留 Pi Studio 标签页。切到其他应用或标签页后，任务结束时会收到桌面通知。")}
            control={
              <ToggleSwitch
                checked={taskAlerts}
                ariaLabel={uiText("后台任务完成通知")}
                onChange={async (requested) => {
                  try {
                    const enabled = await setTaskNotifications(requested);
                    setTaskAlerts(enabled);
                    setTaskAlertError(requested && !enabled);
                  } catch {
                    setTaskAlertError(true);
                  }
                }}
              />
            }
          />
          {taskAlertError ? (
            <div class="cfg-setting-row">
              <span class="cfg-field-error" role="alert">
                {uiText("浏览器未授权通知。")}
              </span>
            </div>
          ) : null}
        </ConfigGroup>
      ) : null}

      <ConfigGroup icon={InfoIcon}
        title={uiText("生命周期说明")}
        description={uiText("了解关闭页面、停止生成与停止后台服务的区别。")}
      >
        <div class="cfg-setting-row">
          <div class="cfg-setting-info">
            <span class="cfg-setting-label">{uiText("关闭浏览器标签页")}</span>
            <p class="cfg-setting-desc">
              {uiText("不会停止任务，后台 Pi 进程会继续执行；重新打开页面即可接回现场。")}
            </p>
          </div>
        </div>
        <div class="cfg-setting-row">
          <div class="cfg-setting-info">
            <span class="cfg-setting-label">{uiText("停止生成")}</span>
            <p class="cfg-setting-desc">{uiText("仅中止当前会话正在进行的回复与排队。")}</p>
          </div>
        </div>
        <div class="cfg-setting-row">
          <div class="cfg-setting-info">
            <span class="cfg-setting-label">{uiText("停止本地服务")}</span>
            <p class="cfg-setting-desc">{uiText("结束本机后台守护进程及所有活跃 Pi 子进程。")}</p>
          </div>
        </div>
      </ConfigGroup>

      <div class="cfg-service-actions">
        <button
          type="button"
          class="btn-secondary"
          disabled={serviceLoading || serviceRestarting}
          onClick={() => void loadService()}
        >
          <RefreshIcon size={13} />
          <span>{uiText("刷新服务状态")}</span>
        </button>
        {onRestartService && serviceStatus?.canRestart !== false ? (
          <button
            type="button"
            class="btn-primary"
            disabled={serviceRestarting || serviceStopping || serviceLoading}
            onClick={async () => {
              if (serviceRestarting) return;
              try {
                await onRestartService(busyCount > 0);
              } catch (err) {
                setErrMsg(err instanceof Error ? err.message : uiText("重启服务失败"));
              }
            }}
          >
            <RefreshIcon size={13} />
            <span>
              {serviceRestarting
                ? uiText("正在重启…")
                : busyCount > 0
                  ? uiText("中断任务并重启服务")
                  : uiText("重启本地服务")}
            </span>
          </button>
        ) : null}
        <button
          type="button"
          class="btn-danger"
          disabled={serviceStopping || serviceRestarting || serviceLoading}
          onClick={async () => {
            if (serviceStopping) return;
            setServiceStopping(true);
            try {
              await stopService(true);
              onServiceStopped();
            } catch (err) {
              setErrMsg(err instanceof Error ? err.message : uiText("停止服务失败"));
            } finally {
              setServiceStopping(false);
            }
          }}
        >
          {serviceStopping
            ? uiText("正在停止…")
            : busyCount > 0
              ? uiText("仍要中断任务并停止服务")
              : uiText("停止本地服务")}
        </button>
      </div>
    </div>
  );
}
