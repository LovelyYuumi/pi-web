import { type ComposerDrafts, useComposerDrafts } from "../lib/composer-drafts";
import { promptMessage } from "../lib/commands";
import { uiText, serverText, useLanguage } from "../lib/i18n";
import { memo, useSyncExternalStore } from "preact/compat";
import type { SessionViewStore } from "../lib/session-view-store";
import type { FitAddon } from "@xterm/addon-fit";
import type { Terminal } from "@xterm/xterm";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RegisteredProject, SessionSnapshot, TerminalSessionInfo, Turn } from "@shared/types";
import { prefersReducedMotion, TERMINAL_THEMES, type AppearancePrefs } from "../lib/appearance";
import { connectTerminalWs, createTerminal, deleteTerminal } from "../lib/api";
import {
  BoltIcon,
  CloseIcon,
  MinusIcon,
  PinIcon,
  PlusIcon,
  RefreshIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
  UnpinIcon
} from "./Icons";

export type TerminalDockMode = "pinned" | "unpinned";
export type TerminalSubMode = "console" | "pty";

interface FloatingRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface TerminalPanelProps {
  sessionView: SessionViewStore;
  project?: RegisteredProject;
  snapshot: SessionSnapshot;
  /** Whether the host chat workspace is currently visible (hides terminal on Settings/Usage/Automations/Archive while keeping PTY alive). */
  hostVisible?: boolean;
  workbenchOpen: boolean;
  workbenchTerminalActive: boolean;
  slotRect: { left: number; top: number; width: number; height: number } | null;
  dockMode: TerminalDockMode;
  minimized: boolean;
  subMode: TerminalSubMode;
  resolvedTheme: "light" | "dark";
  appearance: AppearancePrefs;
  onChangeDockMode: (mode: TerminalDockMode) => void;
  onSetMinimized: (min: boolean) => void;
  onChangeSubMode: (mode: TerminalSubMode) => void;
  onOpenPinnedTab: () => void;
  onSendPrompt: (text: string) => Promise<void>;
  onAbortSession: () => Promise<void>;
  onTuiTakeover: (cols?: number, rows?: number) => Promise<TerminalSessionInfo | null>;
  onTuiReturn: () => Promise<void>;
  onActivePtyChange: (running: boolean) => void;
  onNotify: (msg: string, notifyType: "info" | "warning" | "error") => void;
}

const FLOAT_RECT_STORAGE_KEY = "pi-web-terminal-float-rect";

function readDefaultFloatRect(): FloatingRect {
  if (typeof window === "undefined") return { x: 160, y: 120, w: 580, h: 400 };
  try {
    const raw = localStorage.getItem(FLOAT_RECT_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FloatingRect>;
      if (
        typeof parsed.x === "number" &&
        typeof parsed.y === "number" &&
        typeof parsed.w === "number" &&
        typeof parsed.h === "number"
      ) {
        return clampFloatRect(parsed as FloatingRect);
      }
    }
  } catch {
    // ignore
  }
  const w = Math.min(620, Math.max(380, window.innerWidth - 80));
  const h = Math.min(430, Math.max(300, window.innerHeight - 120));
  return {
    x: Math.max(20, window.innerWidth - w - 36),
    y: Math.max(60, window.innerHeight - h - 36),
    w,
    h
  };
}

function clampFloatRect(rect: FloatingRect): FloatingRect {
  if (typeof window === "undefined") return rect;
  const maxW = Math.max(340, window.innerWidth - 24);
  const maxH = Math.max(240, window.innerHeight - 24);
  const w = Math.max(340, Math.min(maxW, Math.round(rect.w)));
  const h = Math.max(240, Math.min(maxH, Math.round(rect.h)));
  const x = Math.max(12, Math.min(window.innerWidth - Math.min(w, 180), Math.round(rect.x)));
  const y = Math.max(12, Math.min(window.innerHeight - 44, Math.round(rect.y)));
  return { x, y, w, h };
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

const ConsoleTurn = memo(function ConsoleTurn({ turn }: { turn: Turn }) {
  useLanguage();
  const latestThinking = turn.thinkingBlocks[turn.thinkingBlocks.length - 1]?.text || "";
  return (
    <div class="term-con-turn">
      <div class="term-con-prompt-line">
        <span class="term-con-sigil">❯</span>
        <span class="term-con-user">{turn.userMessage.text || uiText("（图片输入）")}</span>
      </div>

      {latestThinking ? (
        <div class="term-con-thinking">{uiText("· 思考摘要：")}{latestThinking.slice(0, 140)}
          {latestThinking.length > 140 ? "…" : ""}
        </div>
      ) : null}

      {turn.toolCalls.map((tc) => {
        const argPreview = tc.argsPreview || tc.filePath || "";
        const outPreview = tc.previewText
          ? tc.previewText.trimEnd().split("\n").slice(-5).join("\n")
          : "";
        return (
          <div key={tc.outputKey ?? tc.toolCallId} class={`term-con-tool ${tc.isError ? "is-error" : ""}`}>
            <div class="term-con-tool-head">
              <span class="term-con-tool-badge">{tc.toolName}</span>
              {argPreview ? <span class="term-con-tool-args">{argPreview}</span> : null}
              <span class="term-con-tool-state">
                {tc.status === "running" ? uiText("运行中…") : tc.isError ? uiText("失败") : uiText("完成")}
              </span>
            </div>
            {outPreview ? <pre class="term-con-tool-out">{outPreview}</pre> : null}
          </div>
        );
      })}

      {turn.assistantText ? <div class="term-con-assistant">{turn.assistantText}</div> : null}

      {turn.status === "running" || turn.status === "waiting_input" ? (
        <div class="term-con-live">{serverText(turn.liveStatusText) || uiText("正在生成…")}</div>
      ) : null}

      {turn.errorMessage || turn.status === "error" ? (
        <div class="term-con-error">
          {turn.status === "interrupted" ? uiText("已中断：") : uiText("错误：")}
          {turn.errorMessage || uiText("模型请求失败")}
        </div>
      ) : null}

      {turn.metrics?.decodeTps !== undefined ? (
        <div class="term-con-meta">
          <BoltIcon size={12} /> {turn.metrics.decodeTps.toFixed(1)} tok/s · out {turn.metrics.outputTokens}
        </div>
      ) : null}
    </div>
  );
});

function ConsoleTranscript({ sessionView, cwd }: { sessionView: SessionViewStore; cwd: string }) {
  const turns = useSyncExternalStore(sessionView.subscribe, sessionView.getTurns);
  const scroller = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length, last?.assistantText.length, last?.toolCalls.length, last?.status]);
  return (
    <div ref={scroller} class="term-con-scroll">
      {turns.length ? turns.map(turn => <ConsoleTurn key={turn.id} turn={turn} />) : (
        <div class="term-con-empty">
          <div class="mono">Pi Session Console · {cwd}</div>
          <p>{uiText("在此输入问题或 ")}<code>{uiText("/命令")}</code>{uiText("，左侧 Web 对话流会同步执行并实时镜像输出。")}</p>
        </div>
      )}
    </div>
  );
}

export function TerminalPanel(props: TerminalPanelProps) {
  const drafts = useComposerDrafts();
  // Reconnect through the server's project/folder-scoped PTY registry when changing chats.
  return <SessionTerminal key={props.snapshot.sessionKey} {...props} drafts={drafts} />;
}

function SessionTerminal({
  drafts,
  sessionView,
  project,
  snapshot,
  hostVisible = true,
  workbenchOpen,
  workbenchTerminalActive,
  slotRect,
  dockMode,
  minimized,
  subMode,
  resolvedTheme,
  appearance,
  onChangeDockMode,
  onSetMinimized,
  onChangeSubMode,
  onOpenPinnedTab,
  onSendPrompt,
  onAbortSession,
  onTuiTakeover,
  onTuiReturn,
  onActivePtyChange,
  onNotify
}: TerminalPanelProps & { drafts: ComposerDrafts }) {
  const [floatRect, setFloatRect] = useState<FloatingRect>(() => readDefaultFloatRect());
  const mounted = useRef(true);
  useLayoutEffect(() => () => { mounted.current = false; }, []);
  const floatRectRef = useRef(floatRect);
  floatRectRef.current = floatRect;

  // Live Console state
  const { prompt, sending: sendingConsole } = drafts.get(snapshot.sessionKey);
  const consoleInput = promptMessage(prompt);
  const setConsoleInput = (text: string) => drafts.update(snapshot.sessionKey, { prompt: text ? [text] : [] });
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);

  // Interactive PTY state
  const [activeTerminal, setActiveTerminal] = useState<TerminalSessionInfo | null>(null);
  const [ptyConnState, setPtyConnState] = useState<"idle" | "connecting" | "connected" | "disconnected">("idle");
  const [ptyOpening, setPtyOpening] = useState(false);
  const [tuiBusy, setTuiBusy] = useState(false);

  const [xtermModule, setXtermModule] = useState<typeof import("../lib/xterm-view") | null>(null);
  const [xtermLoadFailed, setXtermLoadFailed] = useState(false);
  const xtermHostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsCtrlRef = useRef<ReturnType<typeof connectTerminalWs> | null>(null);
  const ptyAutoAttemptedRef = useRef<string>("");

  const isVisible =
    hostVisible &&
    ((dockMode === "pinned" && workbenchOpen && workbenchTerminalActive && Boolean(slotRect)) ||
      (dockMode === "unpinned" && !minimized));

  // Save float rect changes
  useEffect(() => {
    try {
      localStorage.setItem(FLOAT_RECT_STORAGE_KEY, JSON.stringify(floatRect));
    } catch {
      // ignore
    }
  }, [floatRect]);

  useEffect(() => {
    const onWinResize = () => setFloatRect((r) => clampFloatRect(r));
    window.addEventListener("resize", onWinResize);
    return () => window.removeEventListener("resize", onWinResize);
  }, []);

  // Report running PTY / TUI indicator to parent
  useEffect(() => {
    onActivePtyChange(Boolean((activeTerminal && activeTerminal.running) || snapshot.tuiTerminalId));
  }, [activeTerminal?.terminalId, activeTerminal?.running, snapshot.tuiTerminalId, onActivePtyChange]);

  const ptyVisible = isVisible && subMode === "pty";
  useEffect(() => {
    if (!ptyVisible || xtermModule || xtermLoadFailed) return;
    let cancelled = false;
    void import("../lib/xterm-view").then(
      (module) => { if (!cancelled) setXtermModule(module); },
      () => { if (!cancelled) setXtermLoadFailed(true); }
    );
    return () => { cancelled = true; };
  }, [ptyVisible, xtermModule, xtermLoadFailed]);

  // Keep the initialized terminal (and its scrollback) across hide, dock and tab changes.
  useEffect(() => {
    const container = xtermHostRef.current;
    if (!container || !xtermModule) return;
    const view = xtermModule.mountTerminalView(
      container,
      (data) => wsCtrlRef.current?.sendInput(encodeUtf8Base64(data)),
      ({ cols, rows }) => wsCtrlRef.current?.sendResize(cols, rows)
    );
    termRef.current = view.term;
    fitRef.current = view.fitAddon;
    return () => {
      view.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [xtermModule]);

  // Sync xterm color palette with light/dark theme dynamically
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const colors = getComputedStyle(document.documentElement);
    const color = (token: string) => colors.getPropertyValue(`--${token}`).trim();
    term.options.fontFamily = color("font-mono");
    term.options.fontSize = (appearance.details?.terminalSize ?? 13) * parseFloat(colors.fontSize) / 16;
    const syncMotion = () => { term.options.cursorBlink = !prefersReducedMotion(); };
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    syncMotion();
    motion.addEventListener("change", syncMotion);
    const theme = appearance.details?.terminalTheme;
    const override = theme ? TERMINAL_THEMES[theme] : undefined;
    const ink = override?.foreground ?? color("ink");
    const accent = override?.accent ?? color("accent");
    const customAccent = document.documentElement.hasAttribute("data-custom-colors") && /^#[0-9a-f]{6}$/i.test(accent);
    // xterm accepts translucent hex colors for selections. Its canvas parser
    // cannot resolve a translucent CSS color-mix value.
    const selectionBackground = override ? `${accent}44` : customAccent ? `${accent}1f` : color("accent-soft");
    term.options.theme = {
      background: override?.background ?? color("canvas"),
      foreground: ink,
      cursor: accent,
      selectionBackground,
      black: (theme ?? resolvedTheme) === "dark" ? "#1c2128" : ink,
      white: (theme ?? resolvedTheme) === "dark" ? ink : "#e7ecef",
      red: override?.red ?? color("danger"), green: override?.green ?? color("tok-string"), yellow: override?.yellow ?? color("tok-number"),
      blue: override?.blue ?? color("tok-type"), magenta: override?.magenta ?? color("tok-attr"), cyan: accent
    };
    if (xtermHostRef.current && xtermHostRef.current.clientWidth >= 40) fitRef.current?.fit();
    return () => motion.removeEventListener("change", syncMotion);
  }, [resolvedTheme, appearance, xtermModule]);

  // Refit & focus xterm whenever visible in pty mode
  useEffect(() => {
    if (!isVisible || subMode !== "pty") return;
    const raf = requestAnimationFrame(() => {
      try {
        const container = xtermHostRef.current;
        if (container && container.clientWidth > 40 && container.clientHeight > 40) {
          fitRef.current?.fit();
          if (termRef.current) {
            wsCtrlRef.current?.sendResize(termRef.current.cols, termRef.current.rows);
            termRef.current.focus();
          }
        }
      } catch {
        // ignore
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [isVisible, subMode, dockMode, slotRect?.width, slotRect?.height, floatRect.w, floatRect.h, xtermModule]);

  // Bind WebSocket when activeTerminal changes
  useEffect(() => {
    wsCtrlRef.current?.close();
    wsCtrlRef.current = null;
    if (!activeTerminal || !termRef.current) {
      setPtyConnState("idle");
      return;
    }

    const ctrl = connectTerminalWs(activeTerminal.terminalId, {
      onConnectionChange: (st) => setPtyConnState(st),
      onMessage: (msg) => {
        if (msg.type === "terminal_init") {
          termRef.current?.reset();
          if (msg.replayBase64) {
            termRef.current?.write(decodeBase64ToBytes(msg.replayBase64));
          }
          setActiveTerminal(msg.terminal);
          if (termRef.current && msg.terminal.running) {
            ctrl.sendResize(termRef.current.cols, termRef.current.rows);
          }
        } else if (msg.type === "terminal_gap") {
          termRef.current?.write("\r\n[" + uiText("连接积压，部分终端输出未显示") + "]\r\n");
        } else if (msg.type === "terminal_data") {
          termRef.current?.write(decodeBase64ToBytes(msg.dataBase64));
        } else if (msg.type === "terminal_exit") {
          termRef.current?.write(uiText("\r\n\u001b[90m[进程已退出，exitCode={0}]\u001b[0m\r\n", msg.exitCode ?? "null"));
          setActiveTerminal((prev) =>
            prev && prev.terminalId === msg.terminalId
              ? { ...prev, running: false, exitCode: msg.exitCode }
              : prev
          );
        }
      }
    });
    wsCtrlRef.current = ctrl;
    return () => {
      ctrl.close();
      if (wsCtrlRef.current === ctrl) wsCtrlRef.current = null;
    };
  }, [activeTerminal?.terminalId, xtermModule]);

  const openOrAttachShell = useCallback(
    async (forceNew = false) => {
      if (!project || ptyOpening) return;
      setPtyOpening(true);
      try {
        const folderMatch = project.folders.find((f) => f.path === snapshot.cwd);
        const res = await createTerminal({
          projectId: project.projectId,
          folderId: folderMatch?.folderId || project.defaultFolderId,
          cols: termRef.current?.cols || 92,
          rows: termRef.current?.rows || 24,
          forceNew
        });
        setActiveTerminal(res.terminal);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : uiText("启动交互终端失败"), "error");
      } finally {
        setPtyOpening(false);
      }
    },
    [project, snapshot.cwd, ptyOpening, onNotify]
  );

  // Auto-switch/attach when snapshot.tuiTerminalId becomes active
  useEffect(() => {
    if (!xtermModule) return;
    if (snapshot.tuiTerminalId && snapshot.tuiTerminalId !== "pending") {
      if (activeTerminal?.terminalId !== snapshot.tuiTerminalId) {
        setActiveTerminal({
          terminalId: snapshot.tuiTerminalId,
          projectId: snapshot.projectId,
          cwd: snapshot.cwd,
          title: "Pi TUI",
          kind: "pi_tui",
          sessionKey: snapshot.sessionKey,
          cols: termRef.current?.cols || 92,
          rows: termRef.current?.rows || 24,
          running: true,
          createdAt: Date.now()
        });
      }
    }
  }, [snapshot.tuiTerminalId, snapshot.projectId, snapshot.cwd, snapshot.sessionKey, activeTerminal?.terminalId, xtermModule]);

  // Rebind shell PTY when switching between a project workspace and an isolated Worktree cwd
  useEffect(() => {
    if (activeTerminal?.kind === "shell" && activeTerminal.cwd !== snapshot.cwd) {
      setActiveTerminal(null);
      ptyAutoAttemptedRef.current = "";
    }
  }, [activeTerminal?.kind, activeTerminal?.cwd, snapshot.cwd]);

  // Lazily open shell PTY when user views PTY tab and none is open yet
  useEffect(() => {
    if (!ptyVisible || !xtermModule || !project || activeTerminal || snapshot.tuiTerminalId) return;
    const key = `${project.projectId}:${snapshot.cwd}`;
    if (ptyAutoAttemptedRef.current === key) return;
    ptyAutoAttemptedRef.current = key;
    void openOrAttachShell(false);
  }, [ptyVisible, xtermModule, project, snapshot.cwd, activeTerminal, snapshot.tuiTerminalId, openOrAttachShell]);

  const handleClosePty = async () => {
    if (!activeTerminal) return;
    const termId = activeTerminal.terminalId;
    if (activeTerminal.kind === "pi_tui") {
      setTuiBusy(true);
      try {
        await onTuiReturn();
        if (!mounted.current) return;
        setActiveTerminal(null);
        ptyAutoAttemptedRef.current = "";
      } finally {
        setTuiBusy(false);
      }
      return;
    }
    try {
      await deleteTerminal(termId);
      setActiveTerminal(null);
      ptyAutoAttemptedRef.current = "";
    } catch (err) {
      onNotify(err instanceof Error ? err.message : uiText("关闭终端失败"), "error");
    }
  };

  const handleTogglePiTui = async () => {
    if (tuiBusy) return;
    setTuiBusy(true);
    try {
      if (snapshot.tuiTerminalId) {
        await onTuiReturn();
        if (!mounted.current) return;
        setActiveTerminal(null);
        ptyAutoAttemptedRef.current = "";
        onChangeSubMode("console");
      } else {
        const term = await onTuiTakeover(termRef.current?.cols || 92, termRef.current?.rows || 24);
        if (term && mounted.current) {
          setActiveTerminal(term);
          onChangeSubMode("pty");
        }
      }
    } finally {
      setTuiBusy(false);
    }
  };

  const submitConsolePrompt = async () => {
    const trimmed = consoleInput.trim();
    if (!trimmed || sendingConsole) return;
    setHistory(prev => [...prev.slice(-49), trimmed]);
    setHistoryIdx(-1);
    // The shared send handler reports the error; the draft store restores the input.
    await drafts.send(snapshot.sessionKey, text => onSendPrompt(text.trim())).catch(() => {});
  };

  // Drag header: if floating -> move window; if pinned -> detach into Unpinned after 12px drag
  const handleHeaderPointerDown = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;

    if (dockMode === "unpinned") {
      const origin = floatRectRef.current;
      const onMove = (ev: PointerEvent) => {
        setFloatRect((prev) =>
          clampFloatRect({
            ...prev,
            x: origin.x + (ev.clientX - startX),
            y: origin.y + (ev.clientY - startY)
          })
        );
      };
      const onUp = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      return;
    }

    // Pinned mode: drag past threshold to pop out into floating window
    let detached = false;
    let originAfterDetach: FloatingRect | null = null;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!detached && Math.hypot(dx, dy) > 12) {
        detached = true;
        const w = Math.min(600, Math.max(400, (slotRect?.width ?? 440) + 100));
        const h = Math.min(440, Math.max(320, (slotRect?.height ?? 360) - 40));
        originAfterDetach = clampFloatRect({
          x: ev.clientX - w / 2,
          y: ev.clientY - 18,
          w,
          h
        });
        setFloatRect(originAfterDetach);
        onChangeDockMode("unpinned");
        onSetMinimized(false);
      } else if (detached && originAfterDetach) {
        setFloatRect(
          clampFloatRect({
            ...originAfterDetach,
            x: ev.clientX - originAfterDetach.w / 2,
            y: ev.clientY - 18
          })
        );
      }
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  };

  // Corner resize for floating unpinned mode
  const handleResizePointerDown = (e: PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const origin = floatRectRef.current;
    const onMove = (ev: PointerEvent) => {
      setFloatRect(
        clampFloatRect({
          ...origin,
          w: origin.w + (ev.clientX - startX),
          h: origin.h + (ev.clientY - startY)
        })
      );
    };
    const onUp = () => {
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
    };
    document.addEventListener("pointermove", onMove);
    document.addEventListener("pointerup", onUp);
  };

  const hostStyle: Record<string, string> = {};
  if (!isVisible) {
    hostStyle.display = "none";
  } else if (dockMode === "pinned" && slotRect) {
    hostStyle.left = `${Math.round(slotRect.left)}px`;
    hostStyle.top = `${Math.round(slotRect.top)}px`;
    hostStyle.width = `${Math.round(slotRect.width)}px`;
    hostStyle.height = `${Math.round(slotRect.height)}px`;
  } else if (dockMode === "unpinned") {
    hostStyle.left = `${floatRect.x}px`;
    hostStyle.top = `${floatRect.y}px`;
    hostStyle.width = `${floatRect.w}px`;
    hostStyle.height = `${floatRect.h}px`;
  }

  return (
    <>
      {hostVisible && dockMode === "unpinned" && minimized ? (
        <button
          type="button"
          class="terminal-mini-pill"
          onClick={() => onSetMinimized(false)}
          data-tooltip={uiText("展开悬浮终端")}
        >
          <span class={`status-dot ${snapshot.isStreaming || activeTerminal?.running ? "connected" : ""}`} />
          <TerminalIcon size={14} />
          <span>{snapshot.tuiTerminalId ? uiText("Pi TUI · 接管中") : uiText("终端 · 已最小化")}</span>
        </button>
      ) : null}

      <section
        class={`terminal-host ${dockMode === "unpinned" ? "is-unpinned" : "is-pinned"} ${!isVisible ? "is-hidden" : ""}`}
        style={hostStyle}
        aria-label={uiText("工作台终端面板")}
      >
        <header
          class="term-header"
          onPointerDown={handleHeaderPointerDown}
          data-tooltip={dockMode === "pinned" ? uiText("按住拖动可拖出为独立悬浮窗") : uiText("按住拖动调整悬浮终端位置")}
        >
          <div class="term-header-left">
            <div class="term-mode-switch" role="tablist" aria-label={uiText("终端模式")}>
              <button
                type="button"
                role="tab"
                aria-selected={subMode === "console"}
                class={`term-mode-btn ${subMode === "console" ? "is-active" : ""}`}
                onClick={() => onChangeSubMode("console")}
                data-tooltip={uiText("与左侧 Web 对话流实时双向同步")}
              >{uiText("会话同步")}</button>
              <button
                type="button"
                role="tab"
                aria-selected={subMode === "pty"}
                class={`term-mode-btn ${subMode === "pty" ? "is-active" : ""}`}
                onClick={() => onChangeSubMode("pty")}
                data-tooltip={uiText("项目真实交互式 Shell (PTY) 与 Pi TUI 接管")}
              >{uiText("交互 Shell")}{activeTerminal?.running ? <span class="term-live-dot" /> : null}
              </button>
            </div>
          </div>

          <div class="term-header-actions">
            {subMode === "pty" ? (
              <>
                <button
                  type="button"
                  class={`btn-ghost-sm ${snapshot.tuiTerminalId ? "is-warn-active" : ""}`}
                  disabled={tuiBusy || (!snapshot.tuiTerminalId && (!xtermModule || snapshot.isStreaming))}
                  onClick={() => void handleTogglePiTui()}
                  data-tooltip={
                    snapshot.tuiTerminalId
                      ? uiText("退出 Pi TUI 并无缝同步回左侧 Web 对话")
                      : uiText("挂起 Web RPC 并在终端直接启动原生 pi TUI")
                  }
                >
                  {tuiBusy
                    ? uiText("切换中…")
                    : snapshot.tuiTerminalId
                      ? uiText("归还 Web")
                      : uiText("Pi TUI 接管")}
                </button>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => void openOrAttachShell(true)}
                  disabled={!xtermModule || ptyOpening || Boolean(snapshot.tuiTerminalId)}
                  data-tooltip={uiText("新建一个交互 Shell")}
                  aria-label={uiText("新建 Shell")}
                >
                  <PlusIcon size={13} />
                </button>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => termRef.current?.clear()}
                  data-tooltip={uiText("清空终端屏幕")}
                  aria-label={uiText("清空终端屏幕")}
                >
                  <RefreshIcon size={12} />
                </button>
                {activeTerminal ? (
                  <button
                    type="button"
                    class="term-icon-btn"
                    onClick={() => void handleClosePty()}
                    data-tooltip={uiText("结束当前终端进程")}
                    aria-label={uiText("关闭当前终端进程")}
                  >
                    <TrashIcon size={13} />
                  </button>
                ) : null}
              </>
            ) : null}

            {dockMode === "pinned" ? (
              <button
                type="button"
                class="term-icon-btn"
                onClick={() => {
                  onChangeDockMode("unpinned");
                  onSetMinimized(false);
                }}
                data-tooltip={uiText("拖出为独立悬浮窗 (Unpin)")}
                aria-label={uiText("拖出为悬浮窗")}
              >
                <UnpinIcon size={13} />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => onSetMinimized(true)}
                  data-tooltip={uiText("最小化到右下角")}
                  aria-label={uiText("最小化悬浮终端")}
                >
                  <MinusIcon size={13} />
                </button>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => {
                    onChangeDockMode("pinned");
                    onOpenPinnedTab();
                  }}
                  data-tooltip={uiText("吸附回右侧工作台 (Pin)")}
                  aria-label={uiText("吸附回工作台")}
                >
                  <PinIcon size={13} />
                </button>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => onSetMinimized(true)}
                  data-tooltip={uiText("隐藏悬浮终端")}
                  aria-label={uiText("隐藏悬浮终端")}
                >
                  <CloseIcon size={13} />
                </button>
              </>
            )}
          </div>
        </header>

        {/* Sub-mode 1: Two-way Live Session Console */}
        <div class={`term-body-console ${subMode === "console" ? "" : "is-hidden"}`}>
          {isVisible && subMode === "console" && <ConsoleTranscript sessionView={sessionView} cwd={snapshot.cwd} />}

          <div class="term-con-input-bar">
            <span class="term-con-cwd mono" data-tooltip={snapshot.cwd}>
              π &gt;
            </span>
            <input
              type="text"
              class="term-con-input clean-input mono"
              disabled={Boolean(snapshot.tuiTerminalId) || snapshot.processState === "crashed"}
              placeholder={
                snapshot.tuiTerminalId
                  ? uiText("已切换至 Pi TUI 接管，请在「交互 Shell」操作")
                  : snapshot.isStreaming
                    ? uiText("输入追问（自动排队）或 /命令…")
                    : uiText("输入消息或 /命令，回车同步发送到 Pi 会话…")
              }
              value={consoleInput}
              onInput={(e) => setConsoleInput((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.isComposing || e.keyCode === 229) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submitConsolePrompt();
                } else if (e.key === "ArrowUp" && history.length > 0) {
                  e.preventDefault();
                  const nextIdx = historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
                  setHistoryIdx(nextIdx);
                  setConsoleInput(history[nextIdx] || "");
                } else if (e.key === "ArrowDown" && historyIdx !== -1) {
                  e.preventDefault();
                  if (historyIdx + 1 >= history.length) {
                    setHistoryIdx(-1);
                    setConsoleInput("");
                  } else {
                    const nextIdx = historyIdx + 1;
                    setHistoryIdx(nextIdx);
                    setConsoleInput(history[nextIdx] || "");
                  }
                }
              }}
            />
            {snapshot.isStreaming ? (
              <button
                type="button"
                class="btn-ghost-sm"
                onClick={() => void onAbortSession()}
                data-tooltip={uiText("中断当前生成")}
              >
                <StopIcon size={12} />{uiText(" 中断")}</button>
            ) : (
              <button
                type="button"
                class="btn-ghost-sm"
                disabled={!consoleInput.trim() || sendingConsole || Boolean(snapshot.tuiTerminalId)}
                onClick={() => void submitConsolePrompt()}
              >{uiText("发送")}</button>
            )}
          </div>
        </div>

        {/* Sub-mode 2: Real PTY Shell / Pi TUI via xterm.js */}
        <div class={`term-body-pty ${subMode === "pty" ? "" : "is-hidden"}`}>
          <div class="term-pty-statusline mono">
            <span>{activeTerminal ? activeTerminal.title : uiText("未连接 Shell")}</span>
            <span>·</span>
            <span data-tooltip={activeTerminal?.cwd || snapshot.cwd}>{activeTerminal?.cwd || snapshot.cwd}</span>
            <span class="term-pty-conn">
              {ptyOpening
                ? uiText("启动中…")
                : ptyConnState === "connected"
                  ? activeTerminal?.running
                    ? uiText("已连接")
                    : uiText("已退出")
                  : ptyConnState === "connecting"
                    ? uiText("连接中…")
                    : uiText("离线")}
            </span>
          </div>
          {!xtermModule && (
            <div class="term-con-empty" role="status">
              {xtermLoadFailed ? (
                <p>{uiText("终端界面加载失败。 ")}<button type="button" class="btn-ghost-sm" onClick={() => window.location.reload()}>{uiText("刷新页面重试")}</button></p>
              ) : uiText("正在加载终端…")}
            </div>
          )}
          <div class="term-xterm-stage" ref={xtermHostRef} />
        </div>

        {dockMode === "unpinned" ? (
          <div
            class="term-float-resizer"
            onPointerDown={handleResizePointerDown}
            data-tooltip={uiText("拖拽右下角缩放悬浮终端")}
          />
        ) : null}
      </section>
    </>
  );
}
