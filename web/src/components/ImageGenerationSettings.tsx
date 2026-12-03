import { useEffect, useState } from "preact/hooks";
import type { ImageGenerationSettings as Settings } from "@shared/types";
import { fetchImageSettings, setImageModel } from "../lib/api";
import { uiText } from "../lib/i18n";
import { Select } from "./Select";

export function ImageGenerationSettings({ onOpenProviders }: { onOpenProviders: () => void }) {
  const [settings, setSettings] = useState<Settings>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const refresh = async (force = false, signal?: AbortSignal) => {
    setPending(true);
    setError("");
    try {
      const result = await fetchImageSettings(force, signal);
      if (!signal?.aborted) setSettings(result);
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : uiText("读取生图模型失败。"));
    } finally {
      if (!signal?.aborted) setPending(false);
    }
  };
  useEffect(() => {
    const controller = new AbortController();
    void refresh(false, controller.signal);
    return () => controller.abort();
  }, []);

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

  return (
    <div class="settings-card agent-setup-card">
      <fieldset class="image-model-select" disabled={pending || !settings || settings.status === "offline"}>
        <label class="field-label" for="default-image-model">{uiText("默认生图模型")}</label>
        <Select id="default-image-model" label={uiText("默认生图模型")} value={settings?.model ?? "auto"} options={options}
          onChange={(value) => void select(value)} />
      </fieldset>
      <div role="status" class="web-tools-feedback">
        {pending ? uiText("正在检查生图模型…")
          : settings?.status === "offline" ? uiText("离线模式下无法使用生图模型。")
          : settings?.status === "unavailable" ? uiText("当前 Pi 未返回生图模型目录。请重新检测或更新 Pi。")
          : settings && !settings.models.length ? uiText("未检测到可用的生图模型。可连接支持图片生成的 Pi Provider，例如 OpenRouter。")
          : settings?.model === "auto" && automatic ? uiText("自动选择使用 {0}。", automatic.name)
          : settings?.model === "auto" && settings.models.some(model => model.provider === "qoder") ? uiText("可手动选择 Qoder · ImageGen。") : ""}
      </div>
      {error ? <p class="agent-setup-status is-error" role="alert">{error}</p> : null}
      <p class="wb-empty-note">{uiText("在对话中要求生成图片，或使用 /generate-image 加上图片描述直接生成。自动模式优先使用 Pi 生图模型，其次使用本机已登录的 Codex CLI。")}
        {settings?.models.some(model => model.provider === "qoder") ? ` ${uiText("Qoder · ImageGen 需要手动选择，使用 Qoder 账号的 Credits。")}` : ""}
      </p>
      <div class="agent-setup-actions">
        <button type="button" class="btn-secondary" disabled={pending} onClick={() => void refresh(true)}>{uiText("重新检测")}</button>
        <button type="button" class="btn-secondary" onClick={onOpenProviders}>{uiText("Provider 认证")}</button>
      </div>
    </div>
  );
}
