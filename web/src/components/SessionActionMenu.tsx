import { uiText } from "../lib/i18n";
import { ActionMenu } from "./ActionMenu";

export type SessionRowAction = "pin" | "unpin" | "export" | "clone" | "archive" | "delete";

const actions = [
  ["export", "导出原始记录 (.md)"],
  ["clone", "创建会话副本"],
  ["archive", "归档会话"],
  ["delete", "删除会话"]
] as const;

export function SessionActionMenu({ title, updated, pinned = false, onAction }: {
  updated: string;
  title: string;
  pinned?: boolean;
  onAction: (action: SessionRowAction) => Promise<void>;
}) {
  const pinEntry: readonly [SessionRowAction, string] = pinned ? ["unpin", "取消置顶"] : ["pin", "置顶会话"];
  return <ActionMenu label={uiText("管理会话 {0}", title)} triggerClass="tree-session-menu" caption={updated}
    entries={() => [pinEntry, ...actions].map(([action, label]) => ({
      label: uiText(label), onSelect: () => onAction(action), danger: action === "delete"
    }))} />;
}
