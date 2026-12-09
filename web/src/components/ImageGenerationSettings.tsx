import { useEffect, useRef, useState } from "preact/hooks";
import type { ImageGenerationSettings as Settings, MagpieStatusInfo } from "@shared/types";
import { fetchImageSettings, fetchMagpieStatus, setImageModel } from "../lib/api";
import { uiText } from "../lib/i18n";
import { ImageIcon, RefreshIcon } from "./Icons";
import { Select } from "./Select";
import { ConfigGroup, SettingRow } from "./config/SettingControls";
import { ExternalUpdateBanner, useConfigAutoRefresh } from "./config/useConfigAutoRefresh";

const IMAGE_WATCH_RESOURCES = ["models", "auth", "settings"] as const;

export function ImageGenerationSettings({
  active = true,
  configRevision = 0,
  lastConfigResource,
  onOpenProviders
}: {
  active?: boolean;
  configRevision?: number;
  lastConfigResource?: string;
  onOpenProviders: () => void;
}) {
  const [settings, setSettings] = useState<Settings>();
  const [magpieStatus, setMagpieStatus] = useState<MagpieStatusInfo | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const reqSeqRef = useRef(0);
  const activeCtrlRef = useRef<AbortController | null>(null);

  const refresh = async (force = false, callerSignal?: AbortSignal) => {
    const seq = ++reqSeqRef.current;
    activeCtrlRef.current?.abort();
    const ctrl = new AbortController();
    activeCtrlRef.current = ctrl;
    const signal = callerSignal ? AbortSignal.any([callerSignal, ctrl.signal]) : ctrl.signal;
    setPending(true);
    setError("");
    try {
      const result = await fetchImageSettings(force, signal);
      if (seq === reqSeqRef.current && !signal.aborted) setSettings(result);
    } catch (error) {
      if (seq === reqSeqRef.current && !signal.aborted) {
        setError(error instanceof Error ? error.message : uiText("读取生图模型失败。"));
      }
    } finally {
      if (seq === reqSeqRef.current && !callerSignal?.aborted) setPending(false);
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    void refresh(false, controller.signal);
    void fetchMagpieStatus()
      .then((res) => {
        if (!controller.signal.aborted) setMagpieStatus(res.status);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      activeCtrlRef.current?.abort();
    };
  }, []);

  const { hasExternalUpdate, dismissExternalUpdate, acceptExternalUpdate } = useConfigAutoRefresh({
    active,
    configRevision,
    lastConfigResource,
    watchResources: IMAGE_WATCH_RESOURCES,
    isDirty: false,
    // Focus/activation/broadcast refreshes reuse the server cache; only the
    // explicit "re-detect" button forces a fresh (process-spawning) probe.
    onReload: () => refresh(false)
  });

  const select = async (model: string) => {
    setPending(true);
    setError("");
    try {
      setSettings(await setImageModel(model));
    } catch (error) {
      setError(error instanceof Error ? error.message : uiText("保存生图设置失败。"));
    } finally {
      setPending(false);
    }
  };

  const automatic = settings?.models.find((model) => model.id === settings.automatic);
  const options = [
    { value: "auto", label: uiText("自动选择可用生图模型") },
    { value: "off", label: uiText("停用生图") },
    ...(settings?.models ?? []).map(({ id, provider, name }) => ({ value: id, label: `${name} · ${provider}` }))
  ];
  if (settings && !options.some((option) => option.value === settings.model)) {
    options.push({ value: settings.model, label: uiText("{0}（当前不可用）", settings.model) });
  }

  const feedbackText = pending
    ? uiText("正在检查生图模型…")
    : settings?.status === "offline"
      ? uiText("离线模式下无法使用生图模型。")
      : settings?.status === "unavailable"
        ? uiText("当前 Pi 未返回生图模型目录。请重新检测或更新 Pi。")
        : settings && !settings.models.length
          ? uiText("未检测到可用的生图模型。可连接支持图片生成的 Pi Provider，例如 OpenRouter。")
          : settings?.model === "auto" && automatic
            ? uiText("自动选择使用 {0}。", automatic.name)
            : settings?.model === "auto" && settings.models.some((model) => model.provider === "qoder")
              ? uiText("可手动选择 Qoder · ImageGen。")
              : "";

  return (
    <div class="cfg-panel-stack">
      <ExternalUpdateBanner
        visible={hasExternalUpdate}
        onReload={acceptExternalUpdate}
        onDismiss={dismissExternalUpdate}
      />
      {error ? (
        <div class="cfg-banner is-danger" role="alert">
          <span>{error}</span>
        </div>
      ) : null}

      <ConfigGroup icon={ImageIcon}
        title={uiText("生图模型与接入状态")}
        description={uiText("选择画图工具使用的默认模型，或在「Provider 认证」中补充可用凭据。")}
        actions={
          <>
            <button type="button" class="btn-secondary" disabled={pending} onClick={() => void refresh(true)}>
              <RefreshIcon size={13} />
              <span>{uiText("重新检测")}</span>
            </button>
            <button type="button" class="btn-secondary" onClick={onOpenProviders}>
              {uiText("Provider 认证")}
            </button>
          </>
        }
      >
        <SettingRow
          label={uiText("默认生图模型")}
          description={uiText("决定对话中的图像生成请求或 /generate-image 命令使用的模型。")}
          control={
            <fieldset
              style={{ border: "none", padding: 0, margin: 0, minWidth: 0 }}
              disabled={pending || !settings || settings.status === "offline"}
            >
              <Select
                id="default-image-model"
                label={uiText("默认生图模型")}
                value={settings?.model ?? "auto"}
                options={options}
                onChange={(value) => void select(value)}
              />
            </fieldset>
          }
        />

        {feedbackText ? (
          <div class="cfg-setting-row" role="status">
            <div class="cfg-setting-info">
              <div class="cfg-setting-label-line">
                <span class="cfg-setting-label">{uiText("可用性状态")}</span>
                <span
                  class={`cfg-status-dot ${
                    settings?.status === "offline" || (settings && !settings.models.length)
                      ? "is-warn"
                      : pending
                        ? "is-off"
                        : ""
                  }`}
                  aria-hidden="true"
                />
              </div>
              <p class="cfg-setting-desc">{feedbackText}</p>
            </div>
          </div>
        ) : null}

        <div class="cfg-setting-row">
          <div class="cfg-setting-info">
            <span class="cfg-setting-label">{uiText("调用方式与回退顺序")}</span>
            <p class="cfg-setting-desc">
              {uiText(
                "在对话中要求生成图片，或使用 /generate-image 加上图片描述直接生成。自动模式优先使用 Pi 生图模型，其次使用本机已登录的 Codex CLI，以及本机 Magpie 网关暴露的生图模型。"
              )}
              {settings?.models.some((model) => model.provider === "qoder")
                ? ` ${uiText("Qoder · ImageGen 需要手动选择，使用 Qoder 账号的 Credits。")}`
                : ""}
            </p>
            {magpieStatus?.hasQoderModels && !settings?.models.some((model) => model.provider === "qoder") ? (
              <p class="cfg-setting-desc" style={{ marginTop: "6px" }}>
                {uiText(
                  "提示：Magpie 直连的 Qoder 暂不提供 ImageGen 接口；如需使用 Qoder 生图，可在「Provider 认证」连接 Qoder CLI，或直接使用上方其他可用生图模型。"
                )}
              </p>
            ) : null}
          </div>
        </div>
      </ConfigGroup>
    </div>
  );
}
