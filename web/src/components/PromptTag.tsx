import { uiText } from "../lib/i18n";
import { CloseIcon, FileCodeIcon, ImageIcon } from "./Icons";

type PromptTagProps = ({ kind: "image" } | { kind: "skill"; name: string }) & {
  labelId?: string;
  onRemove?: () => void;
  disabled?: boolean;
};

export function PromptTag(props: PromptTagProps) {
  const label = props.kind === "image" ? uiText("生成图片") : props.name;
  const removeLabel = props.kind === "image" ? uiText("移除生图命令") : uiText("移除技能 {0}", props.name);
  return (
    <span class="prompt-tag">
      {props.kind === "image" ? <ImageIcon size={13} /> : <FileCodeIcon size={13} />}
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
