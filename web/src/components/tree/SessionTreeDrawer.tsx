import { useEffect, useState } from "preact/hooks";
import type { SessionTreeNodeView, SessionTreeResponse, TreeNavigateResponse } from "@shared/types";
import { fetchSessionTree, navigateSessionTree } from "../../lib/api";
import { uiText } from "../../lib/i18n";
import { CloseIcon, GitBranchIcon, RefreshIcon } from "../Icons";
import "../../styles/tree.css";

interface SessionTreeDrawerProps {
  open: boolean;
  sessionKey: string;
  sessionBusy: boolean;
  onClose: () => void;
  onNavigated: (res: TreeNavigateResponse) => void;
  onForkFromEntry: (entryId: string) => Promise<void>;
  onError: (message: string) => void;
}

function flattenNodes(nodes: SessionTreeNodeView[]): SessionTreeNodeView[] {
  const out: SessionTreeNodeView[] = [];
  const walk = (list: SessionTreeNodeView[]) => {
    for (const node of list) {
      out.push(node);
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

function roleLabel(role: SessionTreeNodeView["role"]): string {
  if (role === "user") return uiText("用户");
  if (role === "assistant") return uiText("助手");
  if (role === "compaction") return uiText("压缩摘要");
  if (role === "branch_summary") return uiText("分支摘要");
  if (role === "custom") return uiText("状态记录");
  return uiText("节点");
}

export function SessionTreeDrawer({
  open,
  sessionKey,
  sessionBusy,
  onClose,
  onNavigated,
  onForkFromEntry,
  onError
}: SessionTreeDrawerProps) {
  const [tree, setTree] = useState<SessionTreeResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [navigatingId, setNavigatingId] = useState("");
  const [forkingId, setForkingId] = useState("");
  const [summarize, setSummarize] = useState(false);

  const loadTree = async () => {
    setLoading(true);
    try {
      const res = await fetchSessionTree(sessionKey);
      setTree(res);
    } catch (err) {
      onError(err instanceof Error ? err.message : uiText("读取会话分支树失败。"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void loadTree();
  }, [open, sessionKey]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const flatNodes = tree ? flattenNodes(tree.roots) : [];

  const handleNavigate = async (node: SessionTreeNodeView) => {
    if (sessionBusy || navigatingId) return;
    setNavigatingId(node.id);
    try {
      const res = await navigateSessionTree(sessionKey, { targetId: node.id, summarize });
      onNavigated(res);
      if (!res.cancelled) {
        onClose();
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : uiText("切换分支失败。"));
    } finally {
      setNavigatingId("");
    }
  };

  const handleFork = async (node: SessionTreeNodeView) => {
    if (sessionBusy || forkingId) return;
    setForkingId(node.id);
    try {
      await onForkFromEntry(node.id);
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : uiText("会话分叉失败。"));
    } finally {
      setForkingId("");
    }
  };

  return (
    <div class="tree-drawer-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section class="tree-drawer-modal" role="dialog" aria-modal="true" aria-labelledby="tree-drawer-title">
        <div class="tree-drawer-head">
          <div class="tree-drawer-title-group">
            <GitBranchIcon size={16} />
            <h2 id="tree-drawer-title" class="tree-drawer-title">{uiText("会话分支树 (/tree)")}</h2>
            {tree ? (
              <span class="tree-drawer-meta-pill">{uiText("{0} 个分支", tree.branchCount)}</span>
            ) : null}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <button
              type="button"
              class="btn-ghost btn-icon-xs"
              disabled={loading}
              onClick={() => void loadTree()}
              aria-label={uiText("刷新分支树")}
              data-tooltip={uiText("刷新分支树")}
            >
              <RefreshIcon size={14} />
            </button>
            <button type="button" class="btn-ghost btn-icon-xs" onClick={onClose} aria-label={uiText("关闭")}>
              <CloseIcon size={15} />
            </button>
          </div>
        </div>

        {tree?.isDetachedFromDiskTail ? (
          <div class="tree-drawer-banner" role="status">
            {uiText("当前处于历史分支叶节点，尚未追加新消息；刷新或冷重启会默认回到磁盘末条记录。")}
          </div>
        ) : null}

        {sessionBusy ? (
          <div class="tree-drawer-banner is-busy" role="status">
            {uiText("当前正在生成、排队追问或等待交互确认，仅可浏览分支树（暂停后可切换分支节点）。")}
          </div>
        ) : null}

        <div class="tree-drawer-controls">
          <label class="tree-drawer-summarize-toggle">
            <input
              type="checkbox"
              checked={summarize}
              onChange={(e) => setSummarize((e.target as HTMLInputElement).checked)}
            />
            <span>{uiText("切换离开原分支时自动生成分支摘要")}</span>
          </label>
          <span class="tree-inline-note" style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
            {uiText("切换分支仅移动对话树叶节点，不会自动撤销已落盘代码文件。")}
          </span>
        </div>

        <div class="tree-drawer-list">
          {loading && flatNodes.length === 0 ? (
            <div class="wb-empty-note" style={{ padding: "24px", textAlign: "center" }}>{uiText("正在加载分支结构…")}</div>
          ) : flatNodes.length === 0 ? (
            <div class="wb-empty-note" style={{ padding: "24px", textAlign: "center" }}>{uiText("当前会话尚未写入可浏览的分支记录。")}</div>
          ) : (
            flatNodes.map((node) => (
              <div
                key={node.id}
                class={`tree-node-row${node.isOnActiveBranch ? " is-on-branch" : ""}${node.isActiveLeaf ? " is-active-leaf" : ""}`}
                style={{ "--tree-depth": node.depth }}
              >
                <div class="tree-node-main">
                  <div class="tree-node-top">
                    <span class={`tree-role-pill role-${node.role || "other"}`}>{roleLabel(node.role)}</span>
                    {node.label ? <span class="tree-flag-pill">{node.label}</span> : null}
                    {node.isActiveLeaf ? (
                      <span class="tree-flag-pill is-active">{uiText("当前活跃叶节点")}</span>
                    ) : null}
                    {node.isDiskTail ? (
                      <span class="tree-flag-pill">{uiText("磁盘末条记录")}</span>
                    ) : null}
                    <span class="mono" style={{ fontSize: "11px", color: "var(--text-muted)" }}>{node.id.slice(0, 8)}</span>
                  </div>
                  <div class="tree-node-excerpt">{node.excerpt}</div>
                </div>
                <div class="tree-node-actions">
                  {node.forkable ? (
                    <button
                      type="button"
                      class="btn-ghost-sm"
                      disabled={sessionBusy || Boolean(forkingId)}
                      onClick={() => void handleFork(node)}
                    >
                      {forkingId === node.id ? uiText("分叉中…") : uiText("从此处分叉")}
                    </button>
                  ) : null}
                  {!node.isActiveLeaf ? (
                    <button
                      type="button"
                      class="btn-secondary btn-xs"
                      disabled={sessionBusy || Boolean(navigatingId)}
                      onClick={() => void handleNavigate(node)}
                    >
                      {navigatingId === node.id ? uiText("切换中…") : uiText("切换到此节点")}
                    </button>
                  ) : null}
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
