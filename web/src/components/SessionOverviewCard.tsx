import type { SessionFileChangeSummary, SessionSnapshot, SubagentRunSummary, Turn } from "@shared/types";
import type { JSX, Ref } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { uiText, useLanguage } from "../lib/i18n";
import { captureHistoricalTurn, type HistoricalTurnTarget } from "../lib/session-workbench-state";
import { ProjectOverview, UsageOverview } from "./SessionInsights";
import { SharedWriteNotice } from "./SubagentRuns";
import { LocalReview } from "./LocalReview";
import { BgProcessBar } from "./BgProcessBar";
import { DeliveryArtifactCard } from "./DeliveryArtifactCard";
import type { LightboxImageItem } from "../lib/image-lightbox";
import { findTurns, sessionOutputs, type TimelineFilter } from "../lib/session-index";
import { checkEvidence, checkLabel, primaryCheck } from "../lib/verification";
import {
  type AuthorizedFolderRef, deriveSessionFileChanges, getTurnDisplayFileChanges, splitDisplayPath, summarizeChangeTotals
} from "../lib/turn-file-ui";
import {
  AlertIcon, CheckIcon, ChevronRightIcon, ClockIcon, FileCodeIcon, FileTextIcon, FolderIcon, GitBranchIcon,
  SearchIcon, SessionSummaryIcon, TerminalIcon, UsersIcon
} from "./Icons";

interface OverviewContext {
  snapshot: SessionSnapshot;
  folders?: ReadonlyArray<AuthorizedFolderRef>;
  onReview: (target: HistoricalTurnTarget, path?: string) => void;
  onJump: (turnId: string, checks?: boolean) => void;
  onPreview: (items: LightboxImageItem[], start: number) => void;
  onDraft: (sessionKey: string, text: string) => void;
  onInspect: (run: SubagentRunSummary) => void;
  onOpenFile: (path: string, type: "file", line?: number, override?: { folderId?: string; relPath?: string }) => void;
}

interface SessionOverviewProps {
  id: string;
  branch?: string;
  turnsCount: number;
  sessionChanges?: SessionFileChangeSummary[];
  overview?: OverviewContext;
  terminalActive: boolean;
  onOpenReview: (focusPath?: string) => void;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
}

interface SessionOverviewCardProps extends SessionOverviewProps {
  open: boolean;
  onAction?: () => void;
  onDismiss?: () => void;
  popover?: "auto";
  onToggle?: JSX.GenericEventHandler<HTMLElement>;
}

function turnTitle(turn: Turn) {
  return turn.userMessage.text.slice(0, 180).replace(/\s+/g, " ").trim() ||
    (turn.userMessage.images?.length ? uiText("图片提问") : uiText("未命名任务"));
}

function statusText(turn: Turn) {
  switch (turn.status) {
    case "waiting_input": return uiText("等待输入");
    case "running": return uiText("进行中");
    case "error": return uiText("执行出错");
    case "interrupted": return uiText("已中断");
    default: return uiText("已完成");
  }
}

function Timeline({ turns, jump }: { turns: Turn[]; jump: (id: string) => void }) {
  const language = useLanguage();
  const date = useMemo(() => new Intl.DateTimeFormat(language, {
    month: "numeric", day: "numeric", hour:"2-digit", minute:"2-digit", hour12:false
  }), [language]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TimelineFilter>("all");
  const [limit, setLimit] = useState(16);
  const matches = useMemo(() => findTurns(turns, query, filter), [turns, query, filter]);
  return <div class="overview-timeline">
    <label class="overview-search">
      <SearchIcon size={14} />
      <input type="search" class="clean-input" value={query} aria-label={uiText("搜索本会话")}
        placeholder={uiText("问题、文件名或 #轮次")}
        onInput={e => { setQuery(e.currentTarget.value); setLimit(16); }}
        onKeyDown={e => {
          if (e.isComposing) return;
          if (e.key === "Enter" && matches.length) {
            e.preventDefault();
            jump(turns[matches[0]!]!.id);
          } else if (e.key === "Escape" && query) {
            e.preventDefault();
            e.stopPropagation();
            setQuery("");
          }
        }} />
    </label>
    <div class="overview-filters">
      {([["all","全部"],["changes","有变更"],["issues","异常与等待"]] as const).map(([id,label]) =>
        <button type="button" key={id} aria-pressed={filter === id}
          onClick={() => { setFilter(id); setLimit(16); }}>{uiText(label)}</button>)}
    </div>
    <p role="status" class="overview-caption">{matches.length ? uiText("共 {0} 轮 · 最近在前", matches.length) : uiText("没有匹配的轮次")}</p>
    {matches.slice(0,limit).map(index => {
      const turn = turns[index]!;
      const count = turn.fileChanges?.filter(file => !file.reverted).length ?? 0;
      const check = primaryCheck(checkEvidence(turn.toolCalls));
      const issue = check?.status === "failed" ? uiText("测试失败") :
        turn.subagentRuns?.some(run => run.status === "error") ? uiText("子任务出错") : "";
      return <button key={turn.id} type="button" class="header-summary-row overview-event" onClick={() => jump(turn.id)}>
        <span class="num">#{index+1}</span>
        <span class="header-summary-primary">
          <span>{turnTitle(turn)}</span>
          <small>{[issue || statusText(turn), count ? uiText("{0} 个文件",count) : ""].filter(Boolean).join(" · ")}</small>
          {Number.isFinite(turn.startedAt) && <small class="num">{date.format(turn.startedAt)}</small>}
        </span>
        <ChevronRightIcon size={12}/>
      </button>;
    })}
    {limit < matches.length && <button type="button" class="header-summary-row header-summary-link"
      onClick={() => setLimit(n => n+16)}>{uiText("显示更多轮次")}</button>}
  </div>;
}

function LatestTurn({ turn, jump }: { turn: Turn; jump: (checks: boolean) => void }) {
  const settled = turn.status !== "running" && turn.status !== "waiting_input";
  const check = useMemo(() => settled ? primaryCheck(checkEvidence(turn.toolCalls)) : undefined, [turn,settled]);
  const retest = check?.status === "changed" || turn.fileChanges?.some(file => file.reverted);
  const tone = retest ? "unknown" : check?.status;
  const needsReview = turn.status === "completed" && (tone === "failed" || retest || turn.subagentRuns?.some(run => run.status === "error"));
  const Icon = tone === "reported" ? CheckIcon : tone === "failed" ? AlertIcon : ClockIcon;
  return <div class="overview-latest">
    <button type="button" class="overview-title" onClick={() => jump(false)}>
      <small><span>{uiText("最近一轮")}</span><span data-status={needsReview ? "waiting_input" : turn.status}>{needsReview ? uiText("需要检查") : statusText(turn)}</span></small>
      <strong>{turnTitle(turn)}</strong>
    </button>
    {settled && (check || turn.fileChanges?.length) ? <button type="button" class="overview-check"
      data-result={tone} onClick={() => jump(true)}>
      <Icon size={14} /><span>{checkLabel(check,turn)}</span><ChevronRightIcon size={12}/>
    </button> : null}
  </div>;
}

function OverviewBody({ overview, sessionChanges, branch, terminalActive, onAction, onDismiss, onOpenFiles, onOpenTerminal, onOpenReview }: SessionOverviewCardProps) {
  const [tab,setTab] = useState<"overview"|"timeline"|"project"|"usage">("overview");
  const [reviewId, setReviewId] = useState<string>();
  const [more, setMore] = useState(false);
  const turns = overview?.snapshot.turns;
  const last = turns?.at(-1);
  const cwd = overview?.snapshot.cwd;
  const folders = overview?.folders;
  const changes = useMemo(() => overview ? deriveSessionFileChanges(overview.snapshot, folders) : sessionChanges ?? [],
    [turns, overview?.snapshot.sessionFileChanges, cwd, folders, sessionChanges]);
  const latest = useMemo(() => last && cwd ? getTurnDisplayFileChanges(last, cwd, folders) : [], [last, cwd, folders]);
  const agents = last?.subagentRuns ?? [];
  const canReviewLast = !!last?.userEntryId && last.status !== "running" && last.status !== "waiting_input" && latest.some(file => !file.reverted);
  const scoped = canReviewLast && reviewId === last.id;
  const files = scoped ? latest : changes;
  const outputs = useMemo(() => scoped && last
    ? sessionOutputs(latest.map(file => ({...file, latestTurnId:last.id, turnCount:1})),[last])
    : sessionOutputs(changes,turns ?? []), [scoped,last,latest,changes,turns]);
  const turnNumbers = useMemo(() => new Map(turns?.map((turn,i) => [turn.id,i+1])), [turns]);
  const draft = (text: string) => {
    if (overview) runAction(() => overview.onDraft(overview.snapshot.sessionKey,text));
  };
  const { totalAdded, totalRemoved, hasStats, activeCount } = summarizeChangeTotals(files);
  const previewFiles = files.filter(file => !file.reverted).slice(0,4);
  const runAction = (action: () => void) => { onAction?.(); action(); };
  const review = (path?: string) => runAction(() => {
    if (scoped && overview && last) overview.onReview(captureHistoricalTurn(last),path);
    else onOpenReview(path);
  });
  const jump = (id: string, checks = false) => {
    if (!overview) return;
    onDismiss?.();
    overview.onJump(id,checks);
  };

  return <>
    {overview && <div class="overview-tabs" role="group" aria-label={uiText("会话摘要")}>
      <button type="button" aria-pressed={tab==="overview"} onClick={() => setTab("overview")}>{uiText("概览")}</button>
      {last && <button type="button" aria-pressed={tab==="timeline"} onClick={() => setTab("timeline")}>{uiText("时间线")}</button>}
      <button type="button" aria-pressed={tab==="project"} onClick={() => setTab("project")}>{uiText("项目")}</button>
      {last && <button type="button" aria-pressed={tab==="usage"} onClick={() => setTab("usage")}>{uiText("用量")}</button>}
    </div>}
    {tab==="project" && overview ? <ProjectOverview key={overview.snapshot.sessionKey}
      sessionKey={overview.snapshot.sessionKey} draft={draft}
      open={name => runAction(() => overview.onOpenFile(name,"file"))} /> :
      tab==="usage" && last && turns ? <UsageOverview turns={turns} jump={jump} /> :
      tab==="timeline" && last && turns ? <Timeline turns={turns} jump={jump} /> : <>
      {last && <LatestTurn turn={last} jump={checks => jump(last.id,checks)} />}
      {overview && (overview.snapshot.browserVerifications?.length || last?.toolCalls.some(tc => tc.goalAcceptance)) ? (
        <DeliveryArtifactCard
          sessionKey={overview.snapshot.sessionKey}
          turns={turns ?? []}
          verifications={overview.snapshot.browserVerifications ?? []}
          changedFileCount={activeCount}
          onReviewDiff={() => review()}
          onPreview={overview.onPreview}
        />
      ) : null}
      {overview && overview.snapshot.bgProcesses && overview.snapshot.bgProcesses.length > 0 ? (
        <BgProcessBar
          sessionKey={overview.snapshot.sessionKey}
          processes={overview.snapshot.bgProcesses}
          compact
        />
      ) : null}
      <div class="header-summary-section">
        {canReviewLast && <div class="overview-filters">
          <button type="button" aria-pressed={!scoped} onClick={() => setReviewId(undefined)}>{uiText("全部变更")}</button>
          <button type="button" aria-pressed={scoped} onClick={() => setReviewId(last.id)}>{uiText("最近一轮")}</button>
        </div>}
        <button type="button" class="header-summary-row header-summary-review" onClick={() => review()}>
          <GitBranchIcon size={15}/>
          <span class="header-summary-primary">
            <span>{scoped ? uiText("审查本轮变更") : uiText("会话变更")}</span>
            <small>{[branch, activeCount ? uiText("{0} 个文件",activeCount) : uiText("无变更")].filter(Boolean).join(" · ")}</small>
          </span>
          {hasStats && <span class="file-totals"><b>+{totalAdded}</b> <i>-{totalRemoved}</i></span>}
          <ChevronRightIcon size={13}/>
        </button>
        {previewFiles.map(file => {
          const path = file.relPath || file.path;
          const { fileName, dirPath } = splitDisplayPath(path);
          return <button type="button" key={JSON.stringify([file.folderId,path])}
            class="header-summary-row header-summary-file" title={path} onClick={() => review(file.path)}>
            <FileCodeIcon size={14}/>
            <span class="header-summary-primary"><span>{fileName}</span>{dirPath && <small>{dirPath}</small>}</span>
            <small class="overview-file-action">{scoped ? uiText("本轮差异") : uiText("会话差异")}</small>
          </button>;
        })}
        {activeCount > previewFiles.length && <button type="button" class="header-summary-row header-summary-link"
          onClick={() => review()}>{uiText("查看全部 {0} 个变更文件",activeCount)}</button>}
      </div>
      {overview && outputs.length > 0 && <div class="header-summary-section">
        <h3>{uiText("文档与图片")} · {outputs.length}</h3>
        <p class="overview-caption">{uiText("文件打开当前版 · # 跳到变更轮次")}</p>
        {outputs.slice(0,more ? undefined : 4).map(file => {
          const path = file.relPath || file.path;
          const {fileName,dirPath} = splitDisplayPath(path);
          const number = file.latestTurnId && turnNumbers.get(file.latestTurnId);
          return <div class="overview-artifact" key={JSON.stringify([file.folderId,path])}>
            <button type="button" class="header-summary-row overview-output"
            title={path} onClick={() => runAction(() => overview.onOpenFile(file.path, "file", undefined, file))}>
            <FileTextIcon size={14}/><span class="header-summary-primary"><span>{fileName}</span>
              {dirPath && <small>{dirPath}</small>}</span><ChevronRightIcon size={12}/>
            </button>
            {number && file.latestTurnId && <button type="button" class="btn-ghost-sm num"
              aria-label={uiText("跳到第 {0} 轮",number)} onClick={() => jump(file.latestTurnId!)}>#{number}</button>}
            <button type="button" class="btn-ghost-sm" aria-label={uiText("反馈 {0}",fileName)}
              onClick={() => draft(uiText("关于当前文件 {0} 的反馈（{1}）：",JSON.stringify(path),number ? "#" + number : uiText("会话变更")))}>{uiText("反馈")}</button>
          </div>;
        })}
        {outputs.length > 4 && <button type="button" class="header-summary-row header-summary-link"
          onClick={() => setMore(v => !v)}>{uiText(more ? "收起" : "显示全部产物")}</button>}
      </div>}
      {overview && agents.length > 0 && <div class="header-summary-section">
        <h3>{uiText("本轮子任务")} · {agents.length}</h3>
        <SharedWriteNotice runs={agents} onReview={canReviewLast
          ? () => runAction(() => overview.onReview(captureHistoricalTurn(last))) : undefined} />
        {agents.map(run => <button type="button" class="header-summary-row overview-agent" key={run.runId}
          onClick={() => runAction(() => overview.onInspect(run))}>
          <UsersIcon size={14}/><span class="header-summary-primary"><span>{run.role}</span><small>{run.task}</small></span>
          <small data-status={run.status}>{uiText(({ running:"进行中", queued:"排队中", completed:"已完成", error:"出错", cancelled:"已取消" })[run.status])}</small>
        </button>)}
      </div>}
      {overview && last && <LocalReview key={overview.snapshot.sessionKey} append={draft} preview={overview.onPreview} />}
      <div class="header-summary-tools">
        <button type="button" onClick={() => runAction(onOpenFiles)}><FolderIcon size={14} /> {uiText("项目文件")}</button>
        <button type="button" onClick={() => runAction(onOpenTerminal)}>
          <TerminalIcon size={14}/> {uiText("终端")}
          {terminalActive && <span class="ui-dot ui-dot-run" aria-label={uiText("终端运行中")} />}
        </button>
      </div>
    </>}
  </>;
}

export function SessionOverviewCard(props: SessionOverviewCardProps) {
  const {id,open,popover,onToggle,turnsCount} = props;
  return <section id={id} class="header-summary-card" hidden={!popover && !open} popover={popover}
    onToggle={onToggle} aria-labelledby={id + "-title"}>
    <div class="header-summary-heading">
      <h2 id={id + "-title"}>{uiText("会话摘要")}</h2>
      <p class="header-summary-turns">{uiText("{0} 轮对话",turnsCount)}</p>
    </div>
    {open && <OverviewBody {...props} />}
  </section>;
}

export function SessionOverviewToggle({ panelId, open, onToggle, triggerRef, popoverTarget }: {
  panelId: string;
  open: boolean;
  onToggle: JSX.MouseEventHandler<HTMLButtonElement>;
  triggerRef?: Ref<HTMLButtonElement>;
  popoverTarget?: string;
}) {
  const label = uiText("会话摘要");
  return (
    <button
      ref={triggerRef}
      type="button"
      class={`ui-icon-btn ui-icon-btn-sm header-summary-trigger ${open ? "is-on" : ""}`}
      onClick={onToggle}
      aria-label={label}
      aria-controls={panelId}
      aria-expanded={open}
      popovertarget={popoverTarget}
      data-tooltip={label}
    >
      <SessionSummaryIcon size={16} />
    </button>
  );
}

const supportsAnchoredPopover = typeof HTMLElement !== "undefined" && "showPopover" in HTMLElement.prototype
  && typeof CSS !== "undefined" && CSS.supports("top", "anchor(bottom)");

export function SessionOverviewPreview(props: SessionOverviewProps) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  function dismiss() {
    if (supportsAnchoredPopover) wrapper.current?.querySelector<HTMLElement>("[popover]")?.hidePopover();
    setOpen(false);
  }

  useLayoutEffect(() => {
    if (!open) return;
    function dismissOutside(event: Event) {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) dismiss();
    }
    if (!supportsAnchoredPopover) document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    window.addEventListener("blur", dismiss);
    return () => {
      if (!supportsAnchoredPopover) document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
      window.removeEventListener("blur", dismiss);
    };
  }, [open]);

  function dismissFromPanel() {
    trigger.current?.focus({ preventScroll: true });
    dismiss();
  }

  return (
    <div class="header-summary-preview" ref={wrapper}
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        dismissFromPanel();
      }}>
      <SessionOverviewToggle panelId={props.id} open={open} triggerRef={trigger}
        popoverTarget={supportsAnchoredPopover ? props.id : undefined}
        onToggle={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          if (!supportsAnchoredPopover) setOpen((visible) => !visible);
        }} />
      <SessionOverviewCard {...props} open={open}
        onAction={dismissFromPanel}
        onDismiss={dismissFromPanel}
        popover={supportsAnchoredPopover ? "auto" : undefined}
        onToggle={(event) => setOpen(event.currentTarget.matches(":popover-open"))} />
    </div>
  );
}
