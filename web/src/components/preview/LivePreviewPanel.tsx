import { useCallback, useEffect, useMemo, useRef, useState } from "preact/hooks";
import type {
  BgProcessInfo,
  DomSourceCandidate,
  LivePreviewRuntimeErrorItem,
  LivePreviewSessionPayload,
  PickedDomElementPayload,
  RegisteredProject
} from "@shared/types";
import { createLivePreviewSessionApi, locateDomElementSourceApi } from "../../lib/api";
import { uiText } from "../../lib/i18n";
import {
  AlertIcon,
  CloseIcon,
  ExternalLinkIcon,
  FileCodeIcon,
  GlobeIcon,
  RefreshIcon,
  TargetIcon
} from "../Icons";
import "./live-preview.css";

export type PreviewViewportPreset = "desktop" | "tablet" | "mobile";

export interface LivePreviewPanelProps {
  project?: RegisteredProject;
  activeFolderId?: string;
  initialUrl?: string;
  bgProcesses?: readonly BgProcessInfo[];
  busy?: boolean;
  onOpenFile?: (folderId: string, relPath: string, line?: number) => void;
  onInsertToComposer?: (text: string) => void;
  onSendPrompt?: (text: string) => Promise<void> | void;
  onNotify?: (message: string, level: "info" | "warning" | "error") => void;
  onError?: (message: string) => void;
}

const MAX_RUNTIME_ERRORS = 30;

function formatCleanFontSize(raw: string): string {
  const num = Number.parseFloat(raw);
  if (!Number.isFinite(num)) return raw;
  const rounded = Math.round(num * 10) / 10;
  return `${rounded}px`;
}

function formatPickedElementPrompt(opts: {
  targetUrl: string;
  viewport: PreviewViewportPreset;
  element: PickedDomElementPayload;
  candidates: readonly DomSourceCandidate[];
  runtimeErrors: readonly LivePreviewRuntimeErrorItem[];
  instruction: string;
}): string {
  const { element, candidates, runtimeErrors, instruction, targetUrl, viewport } = opts;
  const vpLabel =
    viewport === "mobile" ? "390px (Mobile)" : viewport === "tablet" ? "768px (Tablet)" : "Desktop";
  const lines: string[] = [
    `[工作台实时预览 · 元素定位]`,
    `- 页面地址：${targetUrl}${element.route && element.route !== "/" ? ` (路由 ${element.route})` : ""} · 视口：${vpLabel}`,
    `- 选中元素：\`${element.selector}\` (\`<${element.tagName}>\` · ${element.rect.width}×${element.rect.height}px)`
  ];
  if (element.textPreview) {
    lines.push(`- 可见文本：${JSON.stringify(element.textPreview)}`);
  }
  const st = element.computedStyles;
  lines.push(
    `- 关键样式：display=${st.display}, font=${st.fontWeight} ${st.fontSize}, color=${st.color}, bg=${st.backgroundColor}, padding=${st.padding}, radius=${st.borderRadius}`
  );
  if (candidates.length > 0) {
    lines.push(
      `- 定位候选源码：${candidates.map((c) => `\`${c.relPath}:${c.line}\` (${c.confidence})`).join(", ")}`
    );
  }
  if (element.outerHtmlPreview) {
    lines.push(`- DOM 片段：\n\`\`\`html\n${element.outerHtmlPreview.slice(0, 480)}\n\`\`\``);
  }
  if (runtimeErrors.length > 0) {
    lines.push(
      `- 当前页面报错 (${runtimeErrors.length})：${runtimeErrors
        .slice(0, 3)
        .map((e) => `[${e.kind}] ${e.message}`)
        .join(" ; ")}`
    );
  }
  if (instruction.trim()) {
    lines.push("", `修改要求：${instruction.trim()}`);
  }
  return lines.join("\n");
}

function formatRuntimeErrorsPrompt(
  targetUrl: string,
  errors: readonly LivePreviewRuntimeErrorItem[]
): string {
  const lines = [
    `请排查并修复实时预览页面（${targetUrl}）捕获到的以下运行时报错，修复后验证无报错：`,
    ""
  ];
  for (const err of errors.slice(0, 8)) {
    lines.push(`- **[${err.kind}]** ${err.message}${err.count > 1 ? ` (×${err.count})` : ""}`);
    if (err.detail) {
      lines.push(`  \`\`\`\n  ${err.detail.slice(0, 360)}\n  \`\`\``);
    }
  }
  return lines.join("\n");
}

export function LivePreviewPanel({
  project,
  activeFolderId,
  initialUrl,
  bgProcesses = [],
  busy = false,
  onOpenFile,
  onInsertToComposer,
  onSendPrompt,
  onNotify,
  onError
}: LivePreviewPanelProps) {
  const runningPortProcs = useMemo(
    () =>
      bgProcesses.filter(
        (p) => (p.status === "running" || p.status === "starting") && typeof p.readyPort === "number"
      ),
    [bgProcesses]
  );

  const defaultUrl = useMemo(() => {
    if (initialUrl && initialUrl.trim()) return initialUrl.trim();
    if (runningPortProcs[0]?.readyPort) {
      return `http://127.0.0.1:${runningPortProcs[0].readyPort}/`;
    }
    return "http://127.0.0.1:5173/";
  }, [initialUrl, runningPortProcs]);

  const [urlInput, setUrlInput] = useState(defaultUrl);
  const [session, setSession] = useState<LivePreviewSessionPayload | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [viewport, setViewport] = useState<PreviewViewportPreset>("desktop");

  const [pickerActive, setPickerActive] = useState(false);
  const [currentRoute, setCurrentRoute] = useState("/");
  const [runtimeErrors, setRuntimeErrors] = useState<LivePreviewRuntimeErrorItem[]>([]);
  const [errorsDrawerOpen, setErrorsDrawerOpen] = useState(false);

  const [pickedElement, setPickedElement] = useState<PickedDomElementPayload | null>(null);
  const [sourceCandidates, setSourceCandidates] = useState<DomSourceCandidate[]>([]);
  const [locatingSource, setLocatingSource] = useState(false);
  const [instruction, setInstruction] = useState("");

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const autoConnectedUrlRef = useRef<string>("");
  const locateReqSeqRef = useRef(0);
  const pickerActiveRef = useRef(pickerActive);
  pickerActiveRef.current = pickerActive;
  const lastProjectIdRef = useRef(project?.projectId);

  const folderId = activeFolderId || project?.defaultFolderId || project?.folders[0]?.folderId || "";

  useEffect(() => {
    if (lastProjectIdRef.current === project?.projectId) return;
    lastProjectIdRef.current = project?.projectId;
    autoConnectedUrlRef.current = "";
    locateReqSeqRef.current++;
    setSession(null);
    setPickerActive(false);
    setPickedElement(null);
    setSourceCandidates([]);
    setRuntimeErrors([]);
    setErrorsDrawerOpen(false);
  }, [project?.projectId]);

  const postToBridge = useCallback(
    (type: "set_picker" | "clear_highlight" | "ping", extra?: Record<string, unknown>) => {
      const win = iframeRef.current?.contentWindow;
      if (!win || !session) return;
      try {
        win.postMessage(
          {
            source: "pi-studio-host",
            nonce: session.bridgeNonce,
            type,
            ...extra
          },
          session.previewOrigin
        );
      } catch {
        // Ignore transient cross-origin frame navigation races.
      }
    },
    [session]
  );

  const connectToUrl = useCallback(
    async (rawTargetUrl: string) => {
      if (!project) return;
      const trimmed = rawTargetUrl.trim();
      if (!trimmed) return;
      const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
      setUrlInput(normalized);
      setConnecting(true);
      setPickerActive(false);
      setPickedElement(null);
      setSourceCandidates([]);
      setRuntimeErrors([]);
      try {
        const res = await createLivePreviewSessionApi(project.projectId, normalized);
        setSession(res.session);
        setCurrentRoute(res.session.initialRoute || "/");
        setReloadNonce((n) => n + 1);
      } catch (err) {
        onError?.(err instanceof Error ? err.message : uiText("连接实时预览失败"));
      } finally {
        setConnecting(false);
      }
    },
    [project, onError]
  );

  // Auto-connect when an explicit `initialUrl` is requested or a running `bg_process` port exists
  useEffect(() => {
    if (!project) return;
    const candidate =
      initialUrl?.trim() ||
      (runningPortProcs[0]?.readyPort ? `http://127.0.0.1:${runningPortProcs[0].readyPort}/` : "");
    if (!candidate || autoConnectedUrlRef.current === candidate) return;
    autoConnectedUrlRef.current = candidate;
    void connectToUrl(candidate);
  }, [project?.projectId, initialUrl, runningPortProcs, connectToUrl]);

  // Listen to bridge messages strictly matching `session.previewOrigin` + `session.bridgeNonce`
  useEffect(() => {
    if (!session || !project) return;
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== session.previewOrigin) return;
      const data = ev.data as
        | {
            source?: string;
            nonce?: string;
            type?: string;
            payload?: Record<string, unknown>;
          }
        | undefined;
      if (!data || data.source !== "pi-studio-preview" || data.nonce !== session.bridgeNonce) return;

      const payload = data.payload ?? {};
      if (data.type === "bridge_ready" || data.type === "pong") {
        if (typeof payload.route === "string" && payload.route) {
          setCurrentRoute(payload.route);
        }
        if (data.type === "bridge_ready" && pickerActiveRef.current) {
          postToBridge("set_picker", { active: true });
        }
        return;
      }

      if (data.type === "picker_state") {
        setPickerActive(Boolean(payload.active));
        if (typeof payload.route === "string" && payload.route) {
          setCurrentRoute(payload.route);
        }
        return;
      }

      if (data.type === "runtime_error") {
        const kind =
          payload.kind === "pageerror" || payload.kind === "network" ? payload.kind : "console";
        const message = typeof payload.message === "string" ? payload.message.trim() : "";
        if (!message) return;
        const detail = typeof payload.detail === "string" ? payload.detail : undefined;
        const ts = typeof payload.ts === "number" ? payload.ts : Date.now();
        setRuntimeErrors((prev) => {
          const existingIdx = prev.findIndex((item) => item.kind === kind && item.message === message);
          if (existingIdx >= 0) {
            const copy = [...prev];
            const hit = copy[existingIdx]!;
            copy[existingIdx] = { ...hit, count: hit.count + 1, ts };
            return copy;
          }
          const nextItem: LivePreviewRuntimeErrorItem = {
            id: `${ts}-${Math.random().toString(36).slice(2, 7)}`,
            kind,
            message,
            ...(detail ? { detail } : {}),
            ts,
            count: 1
          };
          return [nextItem, ...prev].slice(0, MAX_RUNTIME_ERRORS);
        });
        return;
      }

      if (data.type === "element_picked") {
        const el = payload as unknown as PickedDomElementPayload;
        if (!el || typeof el.tagName !== "string") return;
        setPickerActive(false);
        setPickedElement(el);
        setSourceCandidates([]);
        setLocatingSource(true);
        if (el.route) setCurrentRoute(el.route);
        window.setTimeout(() => noteInputRef.current?.focus(), 20);

        const reqSeq = ++locateReqSeqRef.current;
        void locateDomElementSourceApi(project.projectId, {
          folderId: folderId || undefined,
          element: el
        })
          .then((res) => {
            if (locateReqSeqRef.current === reqSeq) {
              setSourceCandidates(res.candidates);
            }
          })
          .catch(() => {
            if (locateReqSeqRef.current === reqSeq) {
              setSourceCandidates([]);
            }
          })
          .finally(() => {
            if (locateReqSeqRef.current === reqSeq) {
              setLocatingSource(false);
            }
          });
      }
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [session, project, folderId, postToBridge]);

  useEffect(() => {
    if (!pickerActive) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setPickerActive(false);
        postToBridge("set_picker", { active: false });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pickerActive, postToBridge]);

  const togglePicker = () => {
    if (!session) return;
    const next = !pickerActive;
    setPickerActive(next);
    postToBridge("set_picker", { active: next });
  };

  const handleRefreshFrame = () => {
    if (!session) {
      void connectToUrl(urlInput);
      return;
    }
    setPickerActive(false);
    setRuntimeErrors([]);
    setReloadNonce((n) => n + 1);
  };

  const handleCloseInspector = () => {
    setPickedElement(null);
    setSourceCandidates([]);
    setInstruction("");
    postToBridge("clear_highlight");
  };

  const handleApplyElementPrompt = async (sendNow: boolean) => {
    if (!pickedElement || !session) return;
    const text = formatPickedElementPrompt({
      targetUrl: session.targetOrigin,
      viewport,
      element: pickedElement,
      candidates: sourceCandidates,
      runtimeErrors,
      instruction
    });
    if (sendNow && onSendPrompt && !busy) {
      await onSendPrompt(text);
      setInstruction("");
      onNotify?.(uiText("已发送元素上下文，Agent 正在修改"), "info");
    } else if (onInsertToComposer) {
      onInsertToComposer(`${text}\n`);
      setInstruction("");
    }
  };

  const handleTriggerBrowserVerify = async () => {
    if (!session) return;
    const vpSize =
      viewport === "mobile"
        ? "{ width: 390, height: 844 }"
        : viewport === "tablet"
          ? "{ width: 768, height: 1024 }"
          : "{ width: 1280, height: 800 }";
    const verifyPrompt = uiText(
      "请对当前本地页面 {0}（路由 {1}，视口 {2}）调用 `browser_verify` 执行无头浏览器验收，检查控制台报错、网络失败、横向溢出与核心交互。",
      session.targetOrigin,
      currentRoute || "/",
      vpSize
    );
    if (onSendPrompt && !busy) {
      await onSendPrompt(verifyPrompt);
    } else if (onInsertToComposer) {
      onInsertToComposer(verifyPrompt);
    }
  };

  if (!project) {
    return (
      <div class="lp-panel">
        <div class="lp-empty">
          <GlobeIcon size={24} />
          <h4>{uiText("需要项目工作区")}</h4>
          <p>{uiText("请先打开一个项目工作区，再连接本机回环开发服务开启实时预览与源码定位。")}</p>
        </div>
      </div>
    );
  }

  const totalErrorOccurrences = runtimeErrors.reduce((sum, e) => sum + e.count, 0);
  const iframeSrc = session ? `${session.iframeUrl}&_r=${reloadNonce}` : "";

  return (
    <div class="lp-panel">
      <div class="lp-toolbar">
        {runningPortProcs.length > 0 ? (
          <select
            class="lp-port-select mono"
            aria-label={uiText("选择运行中的后台服务端口")}
            value=""
            onChange={(e) => {
              const port = (e.target as HTMLSelectElement).value;
              if (port) {
                void connectToUrl(`http://127.0.0.1:${port}/`);
              }
            }}
          >
            <option value="">{uiText("后台端口 ({0})", runningPortProcs.length)}</option>
            {runningPortProcs.map((proc) => (
              <option key={proc.processId} value={String(proc.readyPort)}>
                {proc.label} :{proc.readyPort}
              </option>
            ))}
          </select>
        ) : null}

        <form
          class="lp-url-form"
          onSubmit={(e) => {
            e.preventDefault();
            void connectToUrl(urlInput);
          }}
        >
          <input
            type="text"
            class="lp-url-input mono"
            aria-label={uiText("本机回环预览地址")}
            placeholder="http://127.0.0.1:5173/"
            value={urlInput}
            onInput={(e) => setUrlInput((e.target as HTMLInputElement).value)}
          />
          <button
            type="submit"
            class="btn-secondary btn-xs"
            disabled={connecting || !urlInput.trim()}
          >
            {connecting ? uiText("连接中…") : uiText("连接")}
          </button>
        </form>

        <div class="lp-vp-group" role="group" aria-label={uiText("预览视口尺寸")}>
          {(
            [
              ["desktop", "桌面"],
              ["tablet", "768"],
              ["mobile", "390"]
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              class={`lp-vp-btn ${viewport === id ? "is-active" : ""}`}
              aria-pressed={viewport === id}
              onClick={() => setViewport(id)}
            >
              {uiText(label)}
            </button>
          ))}
        </div>

        <button
          type="button"
          class={`btn-secondary btn-xs lp-picker-btn ${pickerActive ? "is-active" : ""}`}
          disabled={!session}
          aria-pressed={pickerActive}
          onClick={togglePicker}
          data-tooltip={uiText("开启后在预览画面悬停并点击任意 DOM 元素，自动定位工作区源码行")}
        >
          <TargetIcon size={12} />
          <span>{pickerActive ? uiText("退出拾取") : uiText("拾取元素")}</span>
        </button>

        <button
          type="button"
          class={`lp-err-btn ${totalErrorOccurrences > 0 ? "has-errors" : ""}`}
          disabled={!session}
          aria-expanded={errorsDrawerOpen}
          onClick={() => setErrorsDrawerOpen((v) => !v)}
          data-tooltip={uiText("页面运行时报错（console.error / 未捕获异常 / 4xx-5xx 请求）")}
        >
          <AlertIcon size={12} />
          <span>{totalErrorOccurrences}</span>
        </button>

        {session ? (
          <button
            type="button"
            class="btn-ghost-sm"
            onClick={() => void handleTriggerBrowserVerify()}
            data-tooltip={uiText("让 Agent 调用 browser_verify 对当前预览地址执行无头验收")}
          >
            {uiText("无头验收")}
          </button>
        ) : null}

        <button
          type="button"
          class="btn-ghost btn-icon-xs"
          onClick={handleRefreshFrame}
          aria-label={uiText("刷新预览")}
          data-tooltip={uiText("刷新预览")}
        >
          <RefreshIcon size={13} />
        </button>

        {session ? (
          <a
            class="btn-ghost btn-icon-xs"
            href={`${session.targetOrigin}${currentRoute || "/"}`}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={uiText("在外部浏览器打开")}
            data-tooltip={uiText("在外部浏览器打开直连地址")}
          >
            <ExternalLinkIcon size={13} />
          </a>
        ) : null}
      </div>

      {errorsDrawerOpen && session ? (
        <div class="lp-errors-drawer" role="region" aria-label={uiText("页面运行时报错列表")}>
          <div class="lp-errors-head">
            <span>
              {runtimeErrors.length > 0
                ? uiText("捕获到 {0} 类页面报错", runtimeErrors.length)
                : uiText("当前页面零运行时报错")}
            </span>
            <div class="lp-errors-actions">
              {runtimeErrors.length > 0 ? (
                <>
                  {onInsertToComposer ? (
                    <button
                      type="button"
                      class="btn-primary btn-xs"
                      onClick={() => {
                        onInsertToComposer(
                          `${formatRuntimeErrorsPrompt(`${session.targetOrigin}${currentRoute}`, runtimeErrors)}\n`
                        );
                        setErrorsDrawerOpen(false);
                      }}
                    >
                      {uiText("把报错填入输入框修复")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    class="btn-ghost-sm"
                    onClick={() => setRuntimeErrors([])}
                  >
                    {uiText("清空")}
                  </button>
                </>
              ) : null}
              <button
                type="button"
                class="btn-ghost btn-icon-xs"
                aria-label={uiText("收起报错列表")}
                onClick={() => setErrorsDrawerOpen(false)}
              >
                <CloseIcon size={12} />
              </button>
            </div>
          </div>
          {runtimeErrors.map((err) => (
            <div key={err.id} class="lp-error-item">
              <span class="lp-error-kind">{err.kind}</span>
              <span class="lp-error-msg mono">
                {err.message}
                {err.count > 1 ? ` (×${err.count})` : ""}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <div class={`lp-stage ${viewport !== "desktop" ? "is-framed" : ""}`}>
        {session ? (
          <div class={`lp-frame-shell vp-${viewport}`}>
            <iframe
              ref={iframeRef}
              key={`${session.token}:${reloadNonce}`}
              class="lp-iframe"
              src={iframeSrc}
              title={uiText("工作台实时网页预览")}
              sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups"
            />
          </div>
        ) : (
          <div class="lp-empty">
            <GlobeIcon size={26} />
            <h4>{uiText("工作台独立隔离实时预览")}</h4>
            <p>
              {uiText(
                "连接本机开发服务器（Vite / Next.js / Webpack 等），在独立跨源隔离端口中享受 60fps 热更新，开启「拾取元素」点哪改哪并自动反查工作区源码行。"
              )}
            </p>
            {runningPortProcs.length > 0 ? (
              <div class="lp-quick-ports">
                {runningPortProcs.map((proc) => (
                  <button
                    key={proc.processId}
                    type="button"
                    class="btn-primary btn-xs mono"
                    onClick={() => void connectToUrl(`http://127.0.0.1:${proc.readyPort}/`)}
                  >
                    {uiText("预览")} {proc.label} :{proc.readyPort}
                  </button>
                ))}
              </div>
            ) : (
              <button
                type="button"
                class="btn-primary btn-xs"
                onClick={() => void connectToUrl(urlInput)}
              >
                {uiText("连接预览地址")}
              </button>
            )}
          </div>
        )}
      </div>

      {pickedElement ? (
        <div class="lp-inspector" role="region" aria-label={uiText("选中 DOM 元素检查器")}>
          <div class="lp-inspector-head">
            <div class="lp-el-summary">
              <span class="lp-el-selector mono" title={pickedElement.selector}>
                {pickedElement.selector}
              </span>
              <span class="lp-style-pill mono">
                {pickedElement.rect.width}×{pickedElement.rect.height}
              </span>
              <span class="lp-style-pill mono">
                {formatCleanFontSize(pickedElement.computedStyles.fontSize)}
              </span>
              <span class="lp-style-pill mono">pad {pickedElement.computedStyles.padding}</span>
              {pickedElement.componentName ? (
                <span class="lp-style-pill mono">&lt;{pickedElement.componentName}&gt;</span>
              ) : null}
            </div>
            <button
              type="button"
              class="btn-ghost btn-icon-xs"
              aria-label={uiText("关闭元素检查条")}
              onClick={handleCloseInspector}
            >
              <CloseIcon size={12} />
            </button>
          </div>

          <div class="lp-sources-row">
            <span class="lp-source-label">
              {locatingSource
                ? uiText("正在定位源码…")
                : sourceCandidates.length > 0
                  ? uiText("定位源码：")
                  : uiText("未匹配到静态源码行（仍可将 DOM 选择器发送给 Agent）")}
            </span>
            {sourceCandidates.map((cand) => (
              <button
                key={`${cand.relPath}:${cand.line}`}
                type="button"
                class="lp-source-chip mono"
                onClick={() => folderId && onOpenFile?.(folderId, cand.relPath, cand.line)}
                data-tooltip={cand.snippet}
              >
                <span class={`lp-conf-dot is-${cand.confidence}`} />
                <FileCodeIcon size={11} />
                <span>
                  {cand.relPath}:{cand.line}
                </span>
              </button>
            ))}
          </div>

          <div class="lp-prompt-bar">
            <input
              ref={noteInputRef}
              type="text"
              class="lp-note-input"
              aria-label={uiText("针对选中元素的修改说明")}
              placeholder={uiText("输入修改要求（例如：调大内边距、调整配色或修复点击逻辑）…")}
              value={instruction}
              onInput={(e) => setInstruction((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleApplyElementPrompt(true);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  void handleApplyElementPrompt(false);
                }
              }}
            />
            <div class="lp-prompt-actions">
              <button
                type="button"
                class="btn-secondary btn-xs"
                onClick={() => void handleApplyElementPrompt(false)}
                data-tooltip={uiText("将元素选择器、样式与源码位置追加到主输入框草稿（支持连续点选多个元素）")}
              >
                {uiText("填入主输入框")}
              </button>
              {onSendPrompt ? (
                <button
                  type="button"
                  class="btn-primary btn-xs"
                  disabled={busy}
                  onClick={() => void handleApplyElementPrompt(true)}
                  data-tooltip={uiText("立即将选中元素上下文与修改要求发给 Agent 执行 (⌘/Ctrl+Enter)")}
                >
                  {uiText("立即让 Agent 修改")}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
