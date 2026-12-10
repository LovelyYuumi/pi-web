import { useMemo, useState } from "preact/hooks";
import type { Turn, TurnFileChangeSummary } from "@shared/types";
import { toolPath } from "@shared/workspace-path";
import { uiText } from "../lib/i18n";
import {
  type AuthorizedFolderRef,
  executeTurnFileRevert,
  fileTypeTag,
  getTurnDisplayFileChangesWithImages,
  isGeneratedImageChange,
  splitDisplayPath,
  summarizeChangeTotals,
  turnFileStatusBadge
} from "../lib/turn-file-ui";
import { ChevronRightIcon, FileCodeIcon, FileTextIcon, ImageIcon, UndoIcon } from "./Icons";

type BusyRevertState = null | { kind: "all" } | { kind: "file"; path: string };

export function TurnFiles({
  cwd,
  projectFolders,
  sessionKey,
  turn,
  onOpenFile,
  onOpenTurnDiff,
  onReviewTurn,
  onReverted,
  onNotify
}: {
  sessionKey: string;
  cwd: string;
  projectFolders?: ReadonlyArray<AuthorizedFolderRef>;
  turn: Turn;
  onOpenFile?: (file: string, type?: "file" | "diff", line?: number, override?: { folderId?: string; relPath?: string }) => void;
  onOpenTurnDiff?: (turnId: string, item: TurnFileChangeSummary) => void;
  onReviewTurn?: (turnId: string, items: TurnFileChangeSummary[], focusPath?: string) => void;
  onReverted?: (turnId: string, revertedPaths: string[]) => void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [busyRevert, setBusyRevert] = useState<BusyRevertState>(null);
  const [confirmAll, setConfirmAll] = useState(false);

  const items = useMemo<TurnFileChangeSummary[]>(
    () => getTurnDisplayFileChangesWithImages(turn, cwd, projectFolders),
    [turn, cwd, projectFolders]
  );

  if (items.length === 0) return null;

  const reviewableItems = items.filter((item) => !isGeneratedImageChange(item));
  const allGeneratedImages = reviewableItems.length === 0;
  const canRevertTurn = turn.status !== "running" && turn.status !== "waiting_input";
  const revertibleItems = items.filter((item) => item.revertible && !item.reverted);
  const { totalAdded, totalRemoved, hasStats: hasAnyStats } = summarizeChangeTotals(items);
  const isSingle = items.length === 1;
  const singleItem = isSingle ? items[0]! : null;
  const singleParts = singleItem ? splitDisplayPath(singleItem.path) : null;
  const singleTag = singleItem ? fileTypeTag(singleItem.path) : null;
  const singleBadge =
    singleItem && (singleItem.reverted || singleItem.kind !== "edited")
      ? turnFileStatusBadge(singleItem.kind, singleItem.reverted)
      : null;

  const handleRevert = async (item?: TurnFileChangeSummary) => {
    if (busyRevert || !canRevertTurn) return;
    setConfirmAll(false);
    setBusyRevert(item ? { kind: "file", path: item.path } : { kind: "all" });
    try {
      await executeTurnFileRevert({
        sessionKey,
        turnId: turn.id,
        path: item?.path,
        folderId: item?.folderId,
        relPath: item?.relPath,
        onReverted: (res) => onReverted?.(turn.id, res.revertedPaths),
        onNotify
      });
    } finally {
      setBusyRevert(null);
    }
  };

  const openReview = (focusItem?: TurnFileChangeSummary) => {
    if (focusItem && isGeneratedImageChange(focusItem)) {
      openSource(focusItem);
      return;
    }
    const targetList = reviewableItems.length > 0 ? reviewableItems : items;
    if (onReviewTurn) {
      onReviewTurn(turn.id, targetList, focusItem?.path);
      return;
    }
    const fallback = focusItem ?? targetList[0];
    if (fallback) onOpenTurnDiff?.(turn.id, fallback);
  };

  const openSource = (item: TurnFileChangeSummary) => {
    if (!onOpenFile || (item.kind === "deleted" && !item.reverted)) {
      openReview(item);
      return;
    }
    const targetPath =
      isGeneratedImageChange(item) || turn.fileChanges !== undefined ? item.path : toolPath(cwd, item.path);
    onOpenFile?.(
      targetPath,
      "file",
      undefined,
      item.folderId && item.relPath ? { folderId: item.folderId, relPath: item.relPath } : undefined
    );
  };

  return (
    <section class={`turn-files ${expanded ? "is-expanded" : ""}`} aria-label={uiText("本轮修改")}>
      <div class="tf-head">
        <button
          type="button"
          class="tf-head-toggle"
          aria-expanded={isSingle ? undefined : expanded}
          data-tooltip={singleItem?.path}
          onClick={() => singleItem ? openSource(singleItem) : setExpanded((prev) => !prev)}
        >
          {isSingle && singleTag && singleParts ? (
            <>
              <span class={`tf-type-badge ${singleTag.tone}`}>{singleTag.label}</span>
              <span class={`tf-head-title ${singleItem?.reverted ? "is-reverted" : ""}`}>{singleParts.fileName}</span>
              {singleParts.dirPath ? <span class="tf-head-dir">{singleParts.dirPath}</span> : null}
              {singleItem?.external ? <span class="file-badge is-external">{uiText("项目外")}</span> : null}
              {singleBadge ? <span class={`file-badge ${singleBadge.cls}`}>{uiText(singleBadge.label)}</span> : null}
            </>
          ) : (
            <span class="tf-head-title">
              {allGeneratedImages
                ? uiText("已生成 {0} 张图片", items.length)
                : uiText("{0} 个文件已更改", items.length)}
            </span>
          )}
          {hasAnyStats ? (
            <span class="file-totals" data-tooltip={uiText("本轮变更净增删行数之和")}>
              <b>+{totalAdded}</b> <i>-{totalRemoved}</i>
            </span>
          ) : null}
          {!isSingle ? <ChevronRightIcon size={13} class={`tf-chevron ${expanded ? "is-open" : ""}`} /> : null}
        </button>

        <div class="tf-head-actions">
          {revertibleItems.length > 0 && canRevertTurn ? (
            <button
              type="button"
              class="tf-icon-action"
              disabled={Boolean(busyRevert)}
              aria-expanded={confirmAll}
              onClick={() => setConfirmAll((prev) => !prev)}
              aria-label={isSingle ? uiText("撤销对 {0} 的修改", singleItem!.path) : uiText("撤销本轮修改")}
              data-tooltip={isSingle ? uiText("恢复该文件至本轮修改前") : uiText("撤销本轮全部可撤销修改")}
            >
              <UndoIcon size={13} />
            </button>
          ) : null}
          {allGeneratedImages ? (
            <button
              type="button"
              class="tf-review-btn"
              onClick={() => openSource(items[0]!)}
              data-tooltip={uiText("在右侧工作台查看生成的图片")}
            >
              <ImageIcon size={13} />
              <span>{uiText("查看")}</span>
            </button>
          ) : (
            <button
              type="button"
              class="tf-review-btn"
              onClick={() => openReview()}
              data-tooltip={uiText("在右侧工作台审查本轮文件变更")}
            >
              <FileCodeIcon size={13} />
              <span>{uiText("审查")}</span>
            </button>
          )}
        </div>
      </div>

      {confirmAll && revertibleItems.length > 0 ? (
        <div
          class="turn-files-confirm"
          role="region"
          aria-label={uiText("确认撤销修改")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setConfirmAll(false);
            }
          }}
        >
          <span>
            {revertibleItems.length === 1
              ? uiText("确认撤销 {0} 的本轮修改？", splitDisplayPath(revertibleItems[0]!.path).fileName)
              : uiText("确认撤销 {0} 个可撤销文件的本轮修改？", revertibleItems.length)}
          </span>
          <div class="turn-files-confirm-actions">
            <button
              type="button"
              class="file-revert-confirm"
              disabled={Boolean(busyRevert)}
              onClick={() => void handleRevert(revertibleItems.length === 1 ? revertibleItems[0] : undefined)}
            >
              {busyRevert ? uiText("撤销中…") : uiText("确认撤销")}
            </button>
            <button
              type="button"
              class="file-diff"
              onClick={() => setConfirmAll(false)}
            >
              {uiText("取消")}
            </button>
          </div>
        </div>
      ) : null}

      {expanded && !isSingle ? (
        <ul class="tf-list">
          {items.map((item) => {
            const { fileName, dirPath } = splitDisplayPath(item.path);
            const tag = fileTypeTag(item.path);
            const showStats = !item.statsUnavailable && !item.isBinary && !item.tooLarge;
            const showSpecialBadge = item.reverted || item.kind !== "edited";
            const badge = showSpecialBadge ? turnFileStatusBadge(item.kind, item.reverted) : null;
            const isGenImage = isGeneratedImageChange(item);
            const isBusy =
              busyRevert?.kind === "all" || (busyRevert?.kind === "file" && busyRevert.path === item.path);

            return (
              <li key={item.path} class={item.reverted ? "is-reverted" : undefined}>
                <div class="tf-row">
                  <button
                    type="button"
                    class="tf-row-main"
                    onClick={() => (isGenImage ? openSource(item) : openReview(item))}
                    data-tooltip={item.path}
                  >
                    <span class={`tf-type-badge ${tag.tone}`}>{tag.label}</span>
                    <span class={`tf-file-name ${item.reverted ? "is-reverted" : ""}`}>{fileName}</span>
                    {dirPath ? <span class="tf-file-dir">{dirPath}</span> : null}
                    {item.external ? <span class="file-badge is-external">{uiText("项目外")}</span> : null}
                    {badge ? <span class={`file-badge ${badge.cls}`}>{uiText(badge.label)}</span> : null}
                    {showStats ? (
                      <span class="file-totals">
                        <b>+{item.added}</b> <i>-{item.removed}</i>
                      </span>
                    ) : (
                      <span class="file-meta-note">
                        {isGenImage ? uiText("图片") : item.isBinary ? uiText("二进制") : item.tooLarge ? uiText("超大文件") : ""}
                      </span>
                    )}
                  </button>

                  <div class="tf-row-actions">
                    {!item.external && !(item.kind === "deleted" && !item.reverted) ? (
                      <button
                        type="button"
                        class="tf-row-action-btn"
                        onClick={() => openSource(item)}
                        aria-label={uiText("打开源文件：{0}", item.path)}
                        data-tooltip={uiText("打开源文件")}
                      >
                        <FileTextIcon size={12} />
                      </button>
                    ) : null}
                    {item.revertible && !item.reverted && canRevertTurn ? (
                      <button
                        type="button"
                        class="tf-row-action-btn is-revert"
                        disabled={Boolean(busyRevert)}
                        onClick={() => void handleRevert(item)}
                        aria-label={uiText("撤销对 {0} 的修改", item.path)}
                        data-tooltip={isBusy ? uiText("撤销中…") : uiText("恢复该文件至本轮修改前")}
                      >
                        <UndoIcon size={12} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
