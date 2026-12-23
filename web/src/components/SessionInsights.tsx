import type { ProjectBrief, SessionRepoMapPayload, Turn } from "@shared/types";
import { cacheRate } from "@shared/execution";
import { useCallback, useEffect, useMemo, useState } from "preact/hooks";
import { apiFetch, fetchSessionRepoMap } from "../lib/api";
import { uiText } from "../lib/i18n";
import { sessionCost } from "../lib/session-cost";
import { ChevronRightIcon, CopyIcon, FileCodeIcon, FileTextIcon, RefreshIcon } from "./Icons";
import { Dialog } from "./ui/Dialog";

export function ProjectOverview({ sessionKey, open, draft }: {
  sessionKey:string; open:(file:string)=>void; draft:(text:string)=>void
}) {
  const [attempt,retry] = useState(0);
  const [brief,setBrief] = useState<ProjectBrief | null>();
  const [repoData, setRepoData] = useState<SessionRepoMapPayload | null>(null);
  const [repoLoading, setRepoLoading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [focusDraft, setFocusDraft] = useState("");
  const [maxTokens, setMaxTokens] = useState(1500);
  const [copied, setCopied] = useState(false);

  const loadRepoMap = useCallback(async (opts?: { focus?: string; maxTokens?: number; rebuild?: boolean }) => {
    setRepoLoading(true);
    try {
      const res = await fetchSessionRepoMap(sessionKey, opts);
      setRepoData(res);
    } catch {
      // keep existing or empty
    } finally {
      setRepoLoading(false);
    }
  }, [sessionKey]);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setBrief(undefined);
    void apiFetch<ProjectBrief>("/api/sessions/" + encodeURIComponent(sessionKey) + "/project-brief",{signal})
      .then(value => { if (!signal.aborted) setBrief(value); })
      .catch(() => { if (!signal.aborted) setBrief(null); });
    void fetchSessionRepoMap(sessionKey, { maxTokens: 1500 }, signal)
      .then(value => { if (!signal.aborted) setRepoData(value); })
      .catch(() => {});
    return () => controller.abort();
  }, [sessionKey,attempt]);

  if (brief === undefined) return <p role="status" class="overview-caption">{uiText("正在识别项目…")}</p>;
  if (!brief) return <button class="header-summary-row" onClick={() => retry(n=>n+1)}>{uiText("读取项目失败，点击重试")}</button>;
  const stack = brief.stack.join(" · ");
  const checks = brief.checks.join(", ");
  const draftText = [
    uiText("当前工作目录的项目线索"),
    stack,
    brief.files.join(", "),
    checks && uiText("候选命令（请先核对脚本和权限） {0}",checks)
  ].filter(Boolean).join("\n");
  const st = repoData?.status;
  return <section class="header-summary-section overview-insights">
    <h3>{stack || uiText("当前工作目录")}</h3>
    {!brief.files.length && <p class="overview-caption">{uiText("未识别到常见入口文件，可在项目文件中浏览。")}</p>}
    {brief.files.map(name => <button key={name} class="header-summary-row" type="button" onClick={() => open(name)}>
      <FileTextIcon size={14}/><span class="header-summary-primary">{name}</span><ChevronRightIcon size={12}/>
    </button>)}
    {brief.ambiguousManager && <p class="overview-caption">{uiText("检测到多个包管理器，请以项目说明为准。")}</p>}
    {!!checks && <>
      <h3>{uiText("候选命令")}</h3>
      {brief.checks.map(command => <code key={command}>{command}</code>)}
    </>}
    {!!brief.files.length && <>
      <p class="overview-caption">{uiText("只添加文件名和项目线索，不会发送消息或执行命令。")}</p>
      <button type="button" class="header-summary-row header-summary-link" onClick={() => draft(draftText)}>
        {uiText("添加项目线索到草稿")}<ChevronRightIcon size={12}/>
      </button>
    </>}
    <h3>{uiText("代码库结构索引")}</h3>
    {st ? (
      <div class="repo-map-overview-card">
        <dl>
          <div>
            <dt>{uiText("已索引文件 / 符号")}</dt>
            <dd class="num">{st.fileCount} / {st.symbolCount}</dd>
          </div>
          <div>
            <dt>{uiText("依赖边 / 构建耗时")}</dt>
            <dd class="num">{st.edgeCount} · {st.buildDurationMs ?? 1}ms</dd>
          </div>
        </dl>
        <div class="repo-map-overview-actions">
          <button
            type="button"
            class="btn-ghost-sm"
            disabled={repoLoading}
            onClick={() => void loadRepoMap({ focus: focusDraft.trim() || undefined, maxTokens, rebuild: true })}
          >
            <RefreshIcon size={12} />
            {repoLoading ? uiText("索引中…") : uiText("重建索引")}
          </button>
          <button
            type="button"
            class="btn-secondary btn-xs"
            onClick={() => setPreviewOpen(true)}
          >
            <FileCodeIcon size={12} />
            {uiText("查看 Repo Map 预览")}
          </button>
        </div>
      </div>
    ) : (
      <p class="overview-caption">{uiText("正在构建代码库结构索引…")}</p>
    )}
    <Dialog
      open={previewOpen}
      onClose={() => setPreviewOpen(false)}
      title={uiText("代码库结构骨架（Repo Map）")}
      description={uiText("Agent 调用 repo_map 时实际看到的精简符号与依赖骨架（不注入固定系统前缀，不破坏 Prompt Cache）。")}
      size="l"
      footer={
        <div class="repo-map-dialog-footer">
          <button
            type="button"
            class="btn-ghost-sm"
            disabled={!repoData?.map.tree}
            onClick={() => {
              if (!repoData?.map.tree) return;
              void navigator.clipboard?.writeText(repoData.map.tree);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1600);
            }}
          >
            <CopyIcon size={13} />
            {copied ? uiText("已复制") : uiText("复制骨架")}
          </button>
          <button type="button" class="btn-primary btn-sm" onClick={() => setPreviewOpen(false)}>
            {uiText("关闭")}
          </button>
        </div>
      }
    >
      <div class="repo-map-dialog-controls">
        <input
          type="text"
          class="ui-input"
          value={focusDraft}
          placeholder={uiText("按文件或符号关键词聚焦周边依赖，例如 runtime 或 auth")}
          onInput={(e) => setFocusDraft((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void loadRepoMap({ focus: focusDraft.trim() || undefined, maxTokens });
            }
          }}
        />
        <select
          class="ui-input repo-map-token-select"
          aria-label={uiText("Token 预算上限")}
          value={String(maxTokens)}
          onChange={(e) => {
            const next = Number((e.target as HTMLSelectElement).value) || 1500;
            setMaxTokens(next);
            void loadRepoMap({ focus: focusDraft.trim() || undefined, maxTokens: next });
          }}
        >
          <option value="800">800 tok</option>
          <option value="1500">1500 tok</option>
          <option value="3000">3000 tok</option>
          <option value="5000">5000 tok</option>
        </select>
        <button
          type="button"
          class="btn-secondary btn-xs"
          disabled={repoLoading}
          onClick={() => void loadRepoMap({ focus: focusDraft.trim() || undefined, maxTokens })}
        >
          {repoLoading ? uiText("生成中…") : uiText("刷新预览")}
        </button>
      </div>
      {repoData?.map ? (
        <div class="repo-map-meta-bar num">
          <span>{uiText("纳入 {0}/{1} 文件", repoData.map.includedFiles, repoData.map.fileCount)}</span>
          <span>{uiText("约 {0} / {1} tokens", repoData.map.estimatedTokens, repoData.map.maxTokens)}</span>
          <span>{repoData.map.buildDurationMs}ms</span>
        </div>
      ) : null}
      <pre class="repo-map-preview-pre">{repoData?.map.tree || uiText("暂无可索引的源码文件。")}</pre>
    </Dialog>
  </section>;
}

export function UsageOverview({turns,jump}:{turns:Turn[]; jump:(id:string)=>void}) {
  const data = useMemo(() => sessionCost(turns), [turns]);
  if (!data.total) return <p class="overview-caption">{uiText("暂无已结束的轮次")}</p>;
  const {all,same,switched,drop,total} = data;
  const row = (label:string, group:typeof all) => <div>
    <dt>{uiText("{0} · {1} 轮",label,group.count)}</dt>
    <dd class="num">{group.count ? ((cacheRate(group) ?? 0)*100).toFixed(1)+"%" : "—"}</dd>
  </div>;
  return <section class="header-summary-section overview-insights">
    <h3>{uiText("当前分支 · {0} 轮",total)}</h3>
    <dl>
      <div><dt>{uiText("会话出错或中断")}</dt><dd>{data.interrupted}</dd></div>
      <div><dt>{uiText("测试报告通过 / 失败")}</dt><dd>{data.reported} / {data.failed}</dd></div>
      {data.timed > 0 && <div><dt>{uiText("累计耗时 · {0} 轮",data.timed)}</dt>
        <dd class="num">{(data.elapsed/1000).toFixed(1)} s</dd></div>}
      <div><dt>{uiText("可估费用 · {0} 轮",data.priced)}</dt>
        <dd class="num">{data.priced ? "$"+data.estimate.toFixed(4) : "—"}</dd></div>
    </dl>
    <p class="overview-caption">{uiText("测试按当轮报告统计，未识别或需复测的轮次不计。")}</p>
    <p class="overview-caption">{uiText("订阅 {0} 轮，缺少完整价格 {1} 轮，均未计入估算。费用以账单为准。",
      data.subscription,total-data.priced-data.subscription)}</p>
    <h3>{uiText("主对话缓存命中率")}</h3>
    <dl>
      {row(uiText("有记录"),all)}
      {row(uiText("沿用模型"),same)}
      {row(uiText("切换模型"),switched)}
    </dl>
    <p class="overview-caption">{uiText("按输入 Token 加权。仅比较能确认模型的相邻轮次，差异也可能来自上下文变化。")}</p>
    {drop && <button type="button" class="header-summary-row header-summary-link" onClick={() => jump(drop.id)}>
      {uiText("第 {0} 轮 · {1}后下降 {2} 个百分点",drop.number,uiText(drop.switched ? "切换模型" : "沿用模型"),(drop.points*100).toFixed(1))}
      <ChevronRightIcon size={12}/>
    </button>}
  </section>;
}
