import type { ProjectBrief, Turn } from "@shared/types";
import { cacheRate } from "@shared/execution";
import { useEffect, useMemo, useState } from "preact/hooks";
import { apiFetch } from "../lib/api";
import { uiText } from "../lib/i18n";
import { sessionCost } from "../lib/session-cost";
import { ChevronRightIcon, FileTextIcon } from "./Icons";

export function ProjectOverview({ sessionKey, open, draft }: {
  sessionKey:string; open:(file:string)=>void; draft:(text:string)=>void
}) {
  const [attempt,retry] = useState(0);
  const [brief,setBrief] = useState<ProjectBrief | null>();
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setBrief(undefined);
    void apiFetch<ProjectBrief>("/api/sessions/" + encodeURIComponent(sessionKey) + "/project-brief",{signal})
      .then(value => { if (!signal.aborted) setBrief(value); })
      .catch(() => { if (!signal.aborted) setBrief(null); });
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
