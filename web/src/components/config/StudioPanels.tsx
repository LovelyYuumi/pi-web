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
import { CheckIcon, RefreshIcon } from "../Icons";
import { LanguageSelect } from "../LanguageSelect";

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

  return (
    <div class="cfg-panel-inner">
      <div class="settings-card">
        <LanguageSelect />
      </div>

      <div class="appearance-live-preview">
        <div class="appearance-preview-head">
          <span class="settings-card-title">{uiText("实时排版与配色预览")}</span>
          <button type="button" class="btn-ghost-sm" onClick={onResetAppearance}>
            {uiText("恢复默认外观")}
          </button>
        </div>
        <p class="appearance-preview-prose">
          {uiText("Pi 会在安静的工作台中为你完成代码修改与验证；需要回顾详情时再展开每轮过程面板。")}
        </p>
        <pre class="appearance-preview-code">
          <span class="tok-keyword">const</span> mode:{" "}
          <span class="tok-type">UiPreset</span> ={" "}
          <span class="tok-string">"{appearance.uiFont}"</span>;{" "}
          <span class="tok-comment">// port 4721</span>{" "}
          <span class="tok-number">200</span>
        </pre>
      </div>

      <div class="settings-card">
        <div class="settings-card-head">
          <span class="settings-card-title">{uiText("色彩主题")}</span>
        </div>
        <div
          class="palette-grid"
          role="radiogroup"
          aria-label={uiText("色彩主题")}
          data-mode={resolveColorScheme(appearance.theme, osDark)}
        >
          {PALETTES.map((preset) => (
            <label class="palette-choice" data-swatch={preset.id} key={preset.id}>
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
        <fieldset class="appearance-mode">
          <legend>{uiText("明暗模式")}</legend>
          <div class="mode-options">
            {([
              ["system", uiText("跟随系统")],
              ["light", uiText("浅色")],
              ["dark", uiText("深色")]
            ] as const).map(([id, label]) => (
              <label class="mode-option" key={id}>
                <input
                  type="radio"
                  name="studio-mode"
                  checked={appearance.theme === id}
                  onChange={() => onChangeAppearance({ theme: id })}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <h3 class="cfg-section-title">{uiText("界面与正文字体")}</h3>
        </div>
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
      </section>

      <section class="cfg-section">
        <div class="cfg-section-head">
          <h3 class="cfg-section-title">{uiText("代码与终端等宽字体")}</h3>
        </div>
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
      </section>

      <div class="settings-card">
        <div class="settings-card-head">
          <span class="settings-card-title">{uiText("阅读字号与排版密度")}</span>
        </div>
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
      </div>
    </div>
  );
}

interface ServicePanelProps {
  serviceRestarting?: boolean;
  onRestartService?: (force: boolean) => Promise<void>;
  onServiceStopped: () => void;
}

export function ServicePanel({
  serviceRestarting = false,
  onRestartService,
  onServiceStopped
}: ServicePanelProps) {
  const [taskAlerts, setTaskAlerts] = useState(taskNotificationsEnabled);
  const [taskAlertError, setTaskAlertError] = useState(false);
  const [serviceStatus, setServiceStatus] = useState<DaemonStatusPayload | null>(null);
  const [serviceLoading, setServiceLoading] = useState(false);
  const [serviceStopping, setServiceStopping] = useState(false);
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

  return (
    <div class="cfg-panel-inner">
      {errMsg ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{errMsg}</span>
        </div>
      ) : null}

      {canShowTaskNotifications() ? (
        <div class="settings-card agent-setup-card">
          <label class="field-label">
            <input
              type="checkbox"
              checked={taskAlerts}
              onChange={async (event) => {
                const checkbox = event.currentTarget;
                const requested = checkbox.checked;
                try {
                  const enabled = await setTaskNotifications(requested);
                  setTaskAlerts(enabled);
                  setTaskAlertError(requested && !enabled);
                  checkbox.checked = enabled;
                } catch {
                  setTaskAlertError(true);
                  checkbox.checked = taskAlerts;
                }
              }}
            />{" "}
            {uiText("后台任务完成通知")}
          </label>
          <p class="wb-empty-note">
            {uiText("保留 Pi Studio 标签页。切到其他应用或标签页后，任务结束时会收到桌面通知。")}
          </p>
          {taskAlertError ? (
            <p class="agent-setup-status is-error" role="alert">
              {uiText("浏览器未授权通知。")}
            </p>
          ) : null}
        </div>
      ) : null}

      <ul class="dialog-desc-list">
        <li>
          <strong>{uiText("关闭浏览器标签页")}</strong>
          {uiText("：不会停止任务，后台 Pi 进程会继续执行；重新打开页面即可接回现场。")}
        </li>
        <li>
          <strong>{uiText("停止生成")}</strong>
          {uiText("：仅中止当前会话正在进行的回复与排队。")}
        </li>
        <li>
          <strong>{uiText("停止本地服务")}</strong>
          {uiText("：结束本机后台守护进程及所有活跃 Pi 子进程。")}
        </li>
      </ul>

      {serviceLoading ? (
        <div class="wb-empty-note">{uiText("正在读取本地服务状态…")}</div>
      ) : serviceStatus ? (
        <div class="service-stats-box">
          <div>
            {uiText("监听地址：")}
            <code>{serviceStatus.url}</code>（PID {serviceStatus.pid}）
          </div>
          <div>
            Pi CLI：<code>{serviceStatus.piBin}</code>（v{serviceStatus.piVersion}）
          </div>
          {serviceStatus.platform ? (
            <div>
              {uiText("运行环境：")}
              <code>
                {serviceStatus.platform.os} / {serviceStatus.platform.arch}
              </code>
              {" · "}
              {uiText("交互终端：")}
              <code>
                {serviceStatus.platform.pty.backend === "node-pty"
                  ? "node-pty"
                  : serviceStatus.platform.pty.backend === "python3"
                    ? uiText("python3（回退）")
                    : uiText("不可用")}
              </code>
              {serviceStatus.platform.pty.reason ? (
                <div class="wb-empty-note">{serverText(serviceStatus.platform.pty.reason)}</div>
              ) : null}
            </div>
          ) : null}
          <div>
            {uiText("已打开项目：")}
            {serviceStatus.projects.length}
            {uiText(" 个 · 活跃 Pi 会话：")}
            {serviceStatus.activeSessions.length}
            {uiText(" 个")}
          </div>
          {serviceStatus.buildId ? (
            <div>
              {uiText("运行构建指纹：")}
              <code>{serviceStatus.buildId}</code>
            </div>
          ) : null}

          {serviceStatus.staleBuild ? (
            <div class="top-notice warn" role="status" style={{ borderRadius: "8px", marginTop: "4px" }}>
              <span class="top-notice-content">
                {uiText("检测到磁盘上的 Pi Studio 构建已更新（当前构建：")}
                <code>{serviceStatus.currentBuildId}</code>
                {uiText("），建议重启后台服务使新接口与功能生效。")}
              </span>
            </div>
          ) : null}

          {busyCount > 0 ? (
            <div class="turn-error-box">
              {uiText("警告：当前仍有 ")}
              {busyCount}
              {uiText(" 个运行中或等待确认的任务，停止或重启服务会中断它们：")}
              <ul style={{ margin: "6px 0 0", paddingLeft: "18px" }}>
                {serviceStatus.busySessions.map((b) => (
                  <li key={b.sessionKey}>
                    [{b.status}] {b.sessionName || b.sessionId}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}

      <div class="cfg-sticky-bar" style={{ justifyContent: "flex-end" }}>
        <div class="cfg-row-actions">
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
    </div>
  );
}
