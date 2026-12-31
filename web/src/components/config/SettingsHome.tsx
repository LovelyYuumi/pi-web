import type { ComponentChildren } from "preact";
import { useEffect, useId, useState } from "preact/hooks";
import { Select } from "../Select";
import { fetchDefaultPermissionMode } from "../../lib/api";
import type { SafeModelInfo, SessionPermissionMode } from "@shared/types";
import { PALETTES, type PaletteId } from "../../lib/appearance";
import { uiText } from "../../lib/i18n";
import { BarChartIcon, BookOpenIcon, CheckIcon, ChevronRightIcon, FileTextIcon, KeyIcon, MinusIcon,
  MonitorIcon, PlusIcon, ShieldIcon, SparklesIcon } from "../Icons";
import { SettingRow } from "./SettingControls";
import type { ConfigPanelId, SaveDefaultPermission } from "./types";
import type { SettingLink } from "./settings-search";

// Each palette gets a silhouette in its own colors. No image fetch or running effect.
function ThemeArt({ id }: { id: PaletteId }) {
  const uid = useId();
  const fill = "url(#" + uid + ")";
  return <svg class="theme-art" viewBox="0 0 160 86" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
    <defs>
      <linearGradient id={uid} x1="0" y1="0" x2="0.25" y2="1">
        <stop stop-color="var(--accent)" stop-opacity=".05" />
        <stop offset="1" stop-color="var(--accent)" stop-opacity=".6" />
      </linearGradient>
    </defs>
    <rect width="160" height="86" fill="var(--canvas)" />
    <g fill="var(--accent)">
      <rect width="160" height="86" fill={fill} opacity=".55" />
      {id === "jade" && <>
        <circle cx="110" cy="26" r="13" fill="var(--canvas)" />
        <path d="M0 57Q25 47 41 35T80 36Q122 60 160 32V86H0Z" opacity=".19"/>
        <path d="M0 36Q24 31 53 51T108 60T160 44V86H0Z" opacity=".38"/>
        <path d="M0 58Q18 48 48 68Q86 84 120 64Q139 52 160 53V86H0Z" opacity=".68"/>
        <path d="M0 68Q15 64 35 75T80 83L160 65V86H0Z" />
        <path d="M39 17q4-2 7 2q2-4 7-3m3 6q3-1 5 1q2-3 5-2" stroke="var(--accent)" fill="none"/>
      </>}
      {id === "blueprint" && <>
        <g stroke="var(--accent)" opacity=".19">
          {Array.from({length:10},(_,i)=><path key={i} d={`M${i*18} 0v86M0 ${i*14}h160`} />)}
        </g>
        <g stroke="var(--accent)" stroke-width="1.3" fill="none">
          <path d="M-4 65L47 36L99 65L48 93Z M43 72L99 40L158 72L100 105Z"/>
          <path d="M47 36V8M99 65V37M25 48V20M122 54V26" stroke-dasharray="3 3"/>
          <path d="M26 40L77 11L130 40L78 70Z" fill="var(--canvas)"/>
          <path d="M26 40V50L78 80V70L130 40V50L78 80" fill={fill}/>
        </g>
        <path d="M52 40L77 26L103 40L78 54Z"/>
      </>}
      {id === "prism" && <>
        <path d="M0 50L68 40L160 8V82L68 45L0 52Z" fill={fill}/>
        {["#d595ff","#9c88ff","#70beff","#54dbd2"].map((color,i)=>
          <path key={color} d={`M84 43L170 ${12+i*15}`} stroke={color} stroke-width="2" opacity=".84"/>)}
        <path d="M-2 51L79 42" stroke="#fff" opacity=".8"/>
        <path d="M43 68L78 14L113 68Z" stroke="#d9bcff" stroke-width="1.5" fill={fill}/>
        <path d="M78 14L91 58L43 68L113 68L91 58Z" fill="#ddcbff" opacity=".5"/>
      </>}
      {id === "forge" && <>
        <circle cx="80" cy="51" r="40" opacity=".1"/>
        <circle cx="80" cy="51" r="32" fill={fill} stroke="var(--accent)" />
        <circle cx="80" cy="51" r="22" />
        <path d="M0 24L36 44L64 52L90 69L131 42L160 28V86H0Z" fill="var(--canvas)"/>
        {Array.from({length:7},(_,i)=><path key={i} transform={`translate(0 ${i*5})`} d="M0 24L36 44L64 52L90 69L131 42L160 28" stroke="var(--accent)" opacity={1-i/9} fill="none" />)}
      </>}
      {id === "aurora" && <>
        {Array.from({length:17},(_,i)=><path key={i} transform={`translate(0 ${-i*2})`} d="M-8 38C44 110 50 17 91 43S133 47 170 6"
          stroke={i>8?"#76a6ff":"#40efda"} opacity={.8/(i+1)} stroke-width="4" fill="none" />)}
        <path d="M0 77L36 42L59 68L89 35L148 86H0Z" fill={fill}/>
        <path d="M36 42L28 64L36 60L39 68L44 62L59 68Z M89 35L70 71L91 54L107 63L100 50L135 75Z" opacity=".85"/>
        <path d="M0 64L57 81L111 73L160 52V86H0Z" fill="var(--canvas)" opacity=".9"/>
      </>}
      {id === "sakura" && <>
        <circle cx="104" cy="36" r="23" fill="var(--canvas)"/>
        <path d="M-5 85Q32 38 68 30T130 5M25 55Q26 28 44 15M53 36L90 47M107 16L135 27" stroke="var(--accent)" stroke-width="2" fill="none"/>
        {[[22,49,1],[40,19,.75],[63,30,1.2],[88,46,.65],[106,16,.76],[136,27,.72],[49,63,.4],[124,61,.38]].map(([x,y,s])=>
          <g key={x} transform={`translate(${x} ${y}) scale(${s})`}>
            {[0,72,144,216,288].map(a=><ellipse key={a} cy="-6" rx="4" ry="6" transform={`rotate(${a})`} fill="var(--canvas)" stroke="var(--accent)" stroke-width=".6"/>)}
            <circle r="2.5"/>
          </g>)}
      </>}
      {id === "astral" && <>
        <circle cx="122" cy="22" r="11" fill="var(--canvas)"/>
        <path d="M12 66L38 32L66 50L96 20L134 40" stroke="var(--accent)" stroke-width="1.2" fill="none" opacity=".85"/>
        {[[12,66,2.2],[38,32,2.8],[66,50,2],[96,20,3],[134,40,2.4],[80,72,1.4],[52,70,1.5],[146,70,1.3]].map(([x,y,r])=>
          <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill="var(--canvas)" stroke="var(--accent)" stroke-width=".7"/>)}
        <path d="M0 76Q34 68 68 76T160 70V86H0Z" fill={fill} opacity=".55"/>
      </>}
      {id === "eclipse" && <>
        <circle cx="80" cy="42" r="31" fill={fill} opacity=".6"/>
        <circle cx="80" cy="42" r="31" stroke="var(--accent)" stroke-width="1.6" fill="none"/>
        <circle cx="80" cy="42" r="21" fill="var(--canvas)"/>
        <circle cx="87" cy="38" r="16" fill="var(--accent)" opacity=".82"/>
        <path d="M0 70Q40 56 80 66T160 60V86H0Z" fill="var(--canvas)" opacity=".86"/>
        <path d="M0 76Q44 66 90 76T160 72V86H0Z" fill={fill} opacity=".7"/>
      </>}
      {id === "abyss" && <>
        <circle cx="80" cy="34" r="28" fill={fill} opacity=".45"/>
        {[[30,26,2.2],[52,44,1.6],[70,18,2.6],[96,34,1.8],[116,22,2.4],[130,48,1.6],[44,60,1.5],[106,58,1.5]].map(([x,y,r])=>
          <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill="var(--canvas)" stroke="var(--accent)" stroke-width=".8"/>)}
        <path d="M0 58Q30 46 60 58T118 56T160 52V86H0Z" fill="var(--canvas)" opacity=".9"/>
        <path d="M0 68Q34 58 68 68T132 66T160 64V86H0Z" fill={fill} opacity=".78"/>
      </>}
      {id === "xuan" && <>
        <circle cx="118" cy="24" r="13" fill="var(--accent)" opacity=".9"/>
        <path d="M0 62Q34 42 58 54T96 46T160 62V86H0Z" fill={fill} opacity=".5"/>
        <path d="M0 70Q28 56 56 66T118 62T160 72V86H0Z" fill={fill}/>
        <path d="M0 77Q30 68 60 77T126 75T160 78V86H0Z" fill="var(--canvas)" opacity=".55"/>
        <rect x="124" y="58" width="15" height="15" rx="2.5" fill="var(--accent)"/>
        <path d="M128 63h7M128 68h7M131.5 60.5v10" stroke="var(--canvas)" stroke-width="1.2"/>
      </>}
      {id === "fizz" && <>
        <circle cx="112" cy="24" r="17" fill="var(--canvas)" opacity=".72" stroke="var(--accent)" stroke-width="1.5"/>
        <circle cx="112" cy="24" r="9.5" fill="none" stroke="var(--accent)" stroke-width="1" opacity=".7"/>
        <path d="M112 7v34M95 24h34M100 12l24 24M124 12l-24 24" stroke="var(--accent)" stroke-width=".9" opacity=".42"/>
        {[[30,26,5],[54,46,3.2],[74,16,4],[40,60,2.6],[142,54,4.4],[90,40,2.4],[150,18,2.8]].map(([x,y,r])=>
          <circle key={`${x}-${y}`} cx={x} cy={y} r={r} fill="var(--canvas)" opacity=".7" stroke="var(--accent)" stroke-width="1.1"/>)}
        <path d="M0 68Q30 54 60 66T120 62T160 68V86H0Z" fill={fill}/>
        <path d="M0 78Q36 70 72 78T140 76T160 78V86H0Z" fill="var(--canvas)" opacity=".6"/>
      </>}
      {id === "honey" && <>
        <circle cx="80" cy="46" r="26" fill={fill} stroke="var(--accent)" stroke-width="1.2"/>
        <circle cx="80" cy="46" r="17" fill="var(--canvas)" opacity=".38"/>
        {[[26,24],[40,52],[128,26],[140,54],[56,74],[112,68]].map(([x,y])=>
          <path key={`${x}-${y}`} d="M-7 0L-3.5 -6L3.5 -6L7 0L3.5 6L-3.5 6Z" transform={`translate(${x} ${y})`} fill="var(--canvas)" opacity=".45" stroke="var(--accent)" stroke-width="1"/>)}
        <path d="M0 72Q40 60 80 70T160 64V86H0Z" fill={fill} opacity=".82"/>
        <circle cx="34" cy="18" r="10" fill="var(--canvas)" opacity=".35"/>
        <circle cx="132" cy="18" r="7" fill="var(--canvas)" opacity=".35"/>
      </>}
    </g>
  </svg>;
}

type ThemeGalleryFilter = "all" | "light" | "dark";

export function ThemeGallery({ palette, scheme, onChoose }: {
  palette: PaletteId;
  scheme: "light" | "dark";
  onChoose: (id: PaletteId) => void;
}) {
  const name = useId();
  const [filter, setFilter] = useState<ThemeGalleryFilter>("all");
  const standard = PALETTES.filter(theme => theme.tier === "standard");
  const special = PALETTES.filter(theme => theme.tier === "special");
  const visibleSpecial = special.filter(theme => filter === "all" || theme.schemes.includes(filter) || theme.id === palette);

  const renderOption = (theme: (typeof PALETTES)[number]) => {
    const active = palette === theme.id;
    const single = theme.schemes.length === 1;
    const variant = single ? theme.schemes[0] : scheme;
    return <label key={theme.id} class="theme-option" data-active={active || undefined}
      data-scheme={variant}
      data-tooltip={theme.description ? uiText(theme.description) : undefined}>
      <input class="sr-only" type="radio" name={name} checked={active} aria-label={uiText(theme.label)}
        onChange={() => onChoose(theme.id)} />
      <span class="theme-print" data-swatch={theme.id} data-swatch-theme={variant}>
        <ThemeArt id={theme.id}/>
        {theme.tier === "special" && <span class="theme-print-badge">{uiText("特效")}</span>}
      </span>
      {active && <span class="theme-chosen"><CheckIcon size={12}/></span>}
      <strong>{uiText(theme.label)}</strong>
      <small>{uiText(!single ? "浅色 / 深色" : variant === "dark" ? "仅深色" : "仅浅色")}</small>
    </label>;
  };

  return <fieldset class="theme-gallery" data-setting={uiText("色彩主题")}>
    <legend class="sr-only">{uiText("色彩主题")}</legend>
    <div class="theme-gallery-group">
      <div class="theme-gallery-head">
        <span class="theme-gallery-title">{uiText("标准主题")}</span>
        <small>{uiText("支持浅色与深色")}</small>
      </div>
      <div class="theme-gallery-grid is-standard">{standard.map(renderOption)}</div>
    </div>
    <div class="theme-gallery-group">
      <div class="theme-gallery-head">
        <span class="theme-gallery-title">{uiText("特效主题")}<em>{special.length}</em></span>
        <div class="theme-gallery-filter" role="group" aria-label={uiText("按明暗筛选特效主题")}>
          {(([["all", "全部"], ["light", "浅色"], ["dark", "深色"]]) as const).map(([id, label]) =>
            <button type="button" key={id} class={filter === id ? "is-active" : ""} aria-pressed={filter === id}
              onClick={() => setFilter(id)}>{uiText(label)}</button>)}
        </div>
      </div>
      <div class="theme-gallery-grid is-special">{visibleSpecial.map(renderOption)}</div>
    </div>
  </fieldset>;
}

interface HomeProps {
  models: SafeModelInfo[];
  navigate: (id: ConfigPanelId, link?: SettingLink) => void;
  gallery: ComponentChildren;
  onSaveDefaultPermission: SaveDefaultPermission;
  mode: ComponentChildren;
  locale: ComponentChildren;
  motion: ComponentChildren;
  size: number;
  onSize: (size: number | undefined) => void;
}

function DefaultPermission({ save }: { save: SaveDefaultPermission }) {
  const [mode, setMode] = useState<SessionPermissionMode>();
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const label = uiText("新会话默认权限");
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    void fetchDefaultPermissionMode(controller.signal).then(result => {
      if (!controller.signal.aborted) setMode(result.defaultMode);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [retry]);

  async function choose(next: SessionPermissionMode) {
    if (!mode || next === mode || saving) return;
    setSaving(true);
    try {
      if (await save(next)) setMode(next);
    } finally {
      setSaving(false);
    }
  }

  const descriptions = {
    "read-only": uiText("仅允许阅读与检索，拦截文件修改、命令执行与桌面控制"),
    "ask-risky": uiText("项目内常规编辑直接执行；高危命令、越界写入及 Computer Use 按范围询问"),
    auto: uiText("常规操作本地 AST 秒级放行，灰区自动调用分类器判险，硬红线与离线回退人工确认"),
    standard: uiText("已启用的代码工具、命令与 Computer Use 全部自动执行，无确认弹窗")
  };
  return <section class="home-permission">
    <div class="home-heading">
      <h2><ShieldIcon size={16}/>{uiText("权限与执行")}</h2>
      <span>{uiText("当前 Pi 配置 · 所有项目")}</span>
    </div>
    <SettingRow label={label}
      description={failed ? uiText("无法读取默认权限，请重试。") : mode ? descriptions[mode] : uiText("正在读取默认权限…")}
      control={failed
        ? <button type="button" class="btn-secondary" onClick={() => setRetry(n => n + 1)}>{uiText("重试")}</button>
        : mode && <Select<SessionPermissionMode> id="settings-default-permission" label={label}
            value={mode} onChange={choose} disabled={saving} align="end"
            options={[
              {value:"read-only", label:uiText("只读")},
              {value:"ask-risky", label:uiText("敏感确认（推荐）")},
              {value:"auto", label:uiText("智能自动")},
              {value:"standard", label:uiText("完全放行")}
            ]} />}
    />
  </section>;
}

export function SettingsHome({models,navigate,gallery,mode,locale,size,onSize,motion,onSaveDefaultPermission}: HomeProps) {
  const connected = models.length > 0;
  return <div class="cfg-panel-inner settings-home">
    <section class="home-connection">
      <span class="home-connection-mark">{connected ? <SparklesIcon size={21}/> : <KeyIcon size={21}/>}</span>
      <div>
        <h2>{connected ? uiText("可用模型 · {0}", models.length) : uiText("连接第一个模型")}</h2>
        <p>{connected ? uiText("为新对话选一个默认模型，之后也可以随时切换。") : uiText("登录已有订阅，或使用服务商提供的 API Key。")}</p>
      </div>
      <div class="home-connection-actions">
        <button type="button" class="settings-text-link" onClick={() => navigate(connected ? "providers" : "custom")}>
          {uiText(connected ? "管理账号" : "使用自定义端点")}
        </button>
        <button type="button" class="btn-primary btn-sm" onClick={() => connected
          ? navigate("models", {panel:"models",label:"新会话默认模型"}) : navigate("providers")}>
          {uiText(connected ? "选择默认模型" : "连接账号")}<ChevronRightIcon size={14}/>
        </button>
      </div>
    </section>
    <DefaultPermission save={onSaveDefaultPermission} />
    <section class="home-themes">
      <div class="home-heading">
        <h2>{uiText("界面主题")}</h2>
        <button type="button" class="settings-text-link" onClick={() => navigate("appearance")}>
          {uiText("全部外观设置")}<ChevronRightIcon size={14}/>
        </button>
      </div>
      {gallery}
    </section>
    <div class="home-columns">
      <section class="home-preferences">
        <h2>{uiText("阅读与显示")}</h2>
        {locale}
        {mode}
        <SettingRow label={uiText("内容字号")} description={uiText("调整回答和文档文字，菜单大小保持不变。")} control={
          <div class="home-stepper">
            <button type="button" disabled={size <= 13} aria-label={uiText("减小内容字号")} onClick={() => onSize(size - 1)}><MinusIcon/></button>
            <button type="button" class="num" aria-label={uiText("恢复默认字号")} data-tooltip={uiText("恢复默认字号")} onClick={() => onSize(undefined)}>{size} px</button>
            <button type="button" disabled={size >= 28} aria-label={uiText("增大内容字号")} onClick={() => onSize(size + 1)}><PlusIcon/></button>
          </div>
        } />
        <SettingRow label={uiText("减少动态效果")} description={uiText("关闭时沿用系统的动画偏好。")} control={motion} />
      </section>
      <section class="home-shortcuts">
        <h2>{uiText("你可能还想")}</h2>
        {([
          ["usage", BarChartIcon, "查看用量与额度", "哪些模型用得最多？"],
          ["context", FileTextIcon, "设置项目规则", "让 AI 遵守仓库的开发约定"],
          ["memory", BookOpenIcon, "管理记忆", "决定下次对话要保留什么"],
          ["computer-use", MonitorIcon, "连接浏览器", "让 AI 帮你检查网页"],
          ["trust", ShieldIcon, "检查项目信任", "查看项目请求加载的内容"]
        ] as const).map(([id,Icon,title,detail]) =>
          <button type="button" key={id} onClick={() => navigate(id)}>
            <Icon size={17}/><span><strong>{uiText(title)}</strong><small>{uiText(detail)}</small></span><ChevronRightIcon size={14}/>
          </button>)}
      </section>
    </div>
  </div>;
}
