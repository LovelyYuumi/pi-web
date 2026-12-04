import { uiText } from "../lib/i18n";
import { CloseIcon, DownloadIcon, FileCodeIcon, HelpCircleIcon, ImageIcon, TargetIcon } from "./Icons";

type PromptTagProps = (
  | { kind: "image" }
  | { kind: "grill-me" }
  | { kind: "goal" }
  | { kind: "export" }
  | { kind: "skill"; name: string }
) & {
  labelId?: string;
  onRemove?: () => void;
  disabled?: boolean;
};

export function PromptTag(props: PromptTagProps) {
  const label =
    props.kind === "image"
      ? uiText("生成图片")
      : props.kind === "grill-me"
        ? uiText("深度访谈 /grill-me")
        : props.kind === "goal"
          ? uiText("目标模式 /goal")
          : props.kind === "export"
            ? uiText("导出交接 /export")
            : props.name;
  const removeLabel =
    props.kind === "image"
      ? uiText("移除生图命令")
      : props.kind === "grill-me"
        ? uiText("移除深度访谈命令")
        : props.kind === "goal"
          ? uiText("移除目标模式命令")
          : props.kind === "export"
            ? uiText("移除导出交接命令")
            : uiText("移除技能 {0}", props.name);
  return (
    <span class="prompt-tag">
      {props.kind === "image" ? (
        <ImageIcon size={13} />
      ) : props.kind === "grill-me" ? (
        <HelpCircleIcon size={13} />
      ) : props.kind === "goal" ? (
        <TargetIcon size={13} />
      ) : props.kind === "export" ? (
        <DownloadIcon size={13} />
      ) : (
        <FileCodeIcon size={13} />
      )}
      <span class="prompt-tag-name" id={props.labelId}>{label}</span>
      {props.onRemove ? (
        <button type="button" class="prompt-tag-remove" disabled={props.disabled}
          aria-label={removeLabel} onClick={props.onRemove}>
          <CloseIcon size={12} />
        </button>
      ) : null}
    </span>
  );
}
