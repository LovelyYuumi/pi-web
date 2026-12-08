import { useId } from "preact/hooks";
import { selectLanguage, useLanguage, type Language } from "../lib/i18n";
import { Select } from "./Select";

const languages = [
  { value: "zh-CN", label: "简体中文", lang: "zh-CN" },
  { value: "en", label: "English", lang: "en" }
] as const;

export function LanguageSelect({ showLabel = true }: { showLabel?: boolean } = {}) {
  const id = useId();
  const language = useLanguage();
  const label = language === "en" ? "Interface language" : "界面语言";
  const select = <Select<Language> id={id} label={label} value={language} options={languages} onChange={selectLanguage} />;
  if (!showLabel) return select;
  return (
    <div class="language-select">
      <label for={id}>{label}</label>
      {select}
    </div>
  );
}
