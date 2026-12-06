import { uiText } from "../lib/i18n";
import { CloseIcon, DownloadIcon, FileCodeIcon, HelpCircleIcon, ImageIcon, ShieldIcon, TargetIcon, UsersIcon } from "./Icons";

type PromptTagProps = (
  | { kind: "image" }
  | { kind: "grill-me" }
  | { kind: "goal" }
  | { kind: "plan" }
  | { kind: "review" }
  | { kind: "export" }
  | { kind: "agent" }
  | { kind: "team" }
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
          : props.kind === "plan"
            ? uiText("规划模式 /plan")
            : props.kind === "review"
              ? uiText("代码审查 /review")
              : props.kind === "export"
            ? uiText("导出交接 /export")
            : props.kind === "agent"
              ? uiText("指定角色 /agent")
              : props.kind === "team"
                ? uiText("多 Agent 协作 /team")
                : props.name;
  const removeLabel =
    props.kind === "image"
      ? uiText("移除生图命令")
      : props.kind === "grill-me"
        ? uiText("移除深度访谈命令")
        : props.kind === "goal"
          ? uiText("移除目标模式命令")
          : props.kind === "plan"
            ? uiText("移除规划模式命令")
            : props.kind === "review"
              ? uiText("移除代码审查命令")
              : props.kind === "export"
            ? uiText("移除导出交接命令")
            : props.kind === "agent"
              ? uiText("移除指定角色命令")
              : props.kind === "team"
                ? uiText("移除多 Agent 协作命令")
                : uiText("移除技能 {0}", props.name);
  return (
    <span class="prompt-tag">
      {props.kind === "image" ? (
        <ImageIcon size={13} />
      ) : props.kind === "grill-me" ? (
        <HelpCircleIcon size={13} />
      ) : props.kind === "goal" ? (
        <TargetIcon size={13} />
      ) : props.kind === "plan" || props.kind === "review" ? (
        <ShieldIcon size={13} />
      ) : props.kind === "export" ? (
        <DownloadIcon size={13} />
      ) : props.kind === "agent" || props.kind === "team" ? (
        <UsersIcon size={13} />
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
