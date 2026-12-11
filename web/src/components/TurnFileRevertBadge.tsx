import { uiText } from "../lib/i18n";
import { turnFileRevertLabel } from "../lib/turn-file-ui";

export function TurnFileRevertBadge({ item, showAvailable = true }: {
  item: Parameters<typeof turnFileRevertLabel>[0];
  showAvailable?: boolean;
}) {
  const status = turnFileRevertLabel(item);
  if (!status || (!showAvailable && item.revertible)) return null;
  return <span class="file-badge" data-tooltip={uiText(status.detail)}>{uiText(status.label)}</span>;
}
