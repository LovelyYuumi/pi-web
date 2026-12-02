import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { RegisteredProject, SessionSnapshot, TerminalSessionInfo, Turn } from "@shared/types";
import { connectTerminalWs, createTerminal, deleteTerminal } from "../lib/api";
import {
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
  project?: RegisteredProject;
  snapshot: SessionSnapshot;
  workbenchOpen: boolean;
  workbenchTerminalActive: boolean;
  slotRect: { left: number; top: number; width: number; height: number } | null;
  dockMode: TerminalDockMode;
  minimized: boolean;
  subMode: TerminalSubMode;
  resolvedTheme: "light" | "dark";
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

function renderConsoleTurn(turn: Turn) {
  const latestThinking = turn.thinkingBlocks[turn.thinkingBlocks.length - 1]?.text || "";
  return (
    <div key={turn.id} class="term-con-turn">
      <div class="term-con-prompt-line">
        <span class="term-con-sigil">❯</span>
        <span class="term-con-user">{turn.userMessage.text || "（图片输入）"}</span>
      </div>

      {latestThinking ? (
        <div class="term-con-thinking">
          · 思考摘要：{latestThinking.slice(0, 140)}
          {latestThinking.length > 140 ? "…" : ""}
        </div>
      ) : null}

      {turn.toolCalls.map((tc) => {
        const argPreview = tc.argsPreview || tc.filePath || "";
        const outPreview = tc.previewText
          ? tc.previewText.trimEnd().split("\n").slice(-5).join("\n")
          : "";
        return (
          <div key={tc.toolCallId} class={`term-con-tool ${tc.isError ? "is-error" : ""}`}>
            <div class="term-con-tool-head">
              <span class="term-con-tool-badge">{tc.toolName}</span>
              {argPreview ? <span class="term-con-tool-args">{argPreview}</span> : null}
              <span class="term-con-tool-state">
                {tc.status === "running" ? "运行中…" : tc.isError ? "失败" : "完成"}
              </span>
            </div>
            {outPreview ? <pre class="term-con-tool-out">{outPreview}</pre> : null}
          </div>
        );
      })}

      {turn.assistantText ? <div class="term-con-assistant">{turn.assistantText}</div> : null}

      {turn.status === "running" || turn.status === "waiting_input" ? (
        <div class="term-con-live">{turn.liveStatusText || "正在生成…"}</div>
      ) : null}

      {turn.errorMessage ? (
        <div class="term-con-error">
          {turn.status === "interrupted" ? "已中断：" : "错误："}
          {turn.errorMessage}
        </div>
      ) : null}

      {turn.metrics?.decodeTps !== undefined ? (
        <div class="term-con-meta">
          ⚡ {turn.metrics.decodeTps.toFixed(1)} tok/s · out {turn.metrics.outputTokens}
        </div>
      ) : null}
    </div>
  );
}

export function TerminalPanel({
  project,
  snapshot,
  workbenchOpen,
  workbenchTerminalActive,
  slotRect,
  dockMode,
  minimized,
  subMode,
  resolvedTheme,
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
}: TerminalPanelProps) {
  const [floatRect, setFloatRect] = useState<FloatingRect>(() => readDefaultFloatRect());
  const floatRectRef = useRef(floatRect);
  floatRectRef.current = floatRect;

  // Live Console state
  const [consoleInput, setConsoleInput] = useState("");
  const [sendingConsole, setSendingConsole] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const consoleScrollRef = useRef<HTMLDivElement>(null);

  // Interactive PTY state
  const [activeTerminal, setActiveTerminal] = useState<TerminalSessionInfo | null>(null);
  const [ptyConnState, setPtyConnState] = useState<"idle" | "connecting" | "connected" | "disconnected">("idle");
  const [ptyOpening, setPtyOpening] = useState(false);
  const [tuiBusy, setTuiBusy] = useState(false);

  const xtermHostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsCtrlRef = useRef<ReturnType<typeof connectTerminalWs> | null>(null);
  const ptyAutoAttemptedRef = useRef<string>("");

  const isVisible =
    (dockMode === "pinned" && workbenchOpen && workbenchTerminalActive && Boolean(slotRect)) ||
    (dockMode === "unpinned" && !minimized);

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

  // Console auto-follow bottom
  const lastTurn = snapshot.turns[snapshot.turns.length - 1];
  const consoleSig = `${snapshot.turns.length}:${lastTurn?.assistantText.length ?? 0}:${lastTurn?.toolCalls.length ?? 0}:${lastTurn?.status ?? ""}`;
  useEffect(() => {
    if (subMode !== "console" || !isVisible) return;
    const el = consoleScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [consoleSig, subMode, isVisible]);

  // Initialize / dispose xterm instance once for this panel lifetime
  useEffect(() => {
    const container = xtermHostRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      scrollback: 5000,
      fontSize: 13,
      lineHeight: 1.35,
      fontFamily:
        getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() ||
        'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
      allowProposedApi: false
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    termRef.current = term;
    fitRef.current = fitAddon;

    const dataDisp = term.onData((data) => {
      wsCtrlRef.current?.sendInput(encodeUtf8Base64(data));
    });
    const resizeDisp = term.onResize(({ cols, rows }) => {
      wsCtrlRef.current?.sendResize(cols, rows);
    });

    const ro = new ResizeObserver(() => {
      try {
        if (container.clientWidth > 40 && container.clientHeight > 40) {
          fitAddon.fit();
        }
      } catch {
        // ignore resize before open layout settles
      }
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      dataDisp.dispose();
      resizeDisp.dispose();
      wsCtrlRef.current?.close();
      wsCtrlRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  // Sync xterm color palette with light/dark theme dynamically
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const isDark = resolvedTheme === "dark";
    term.options.theme = isDark
      ? {
          background: "#12161C",
          foreground: "#E8EDF2",
          cursor: "#45BEB0",
          selectionBackground: "rgba(69, 190, 176, 0.25)",
          black: "#1C2128",
          red: "#F0756D",
          green: "#6EE7B7",
          yellow: "#FBBF24",
          blue: "#7DD3FC",
          magenta: "#C4B5FD",
          cyan: "#5EEAD4",
          white: "#E8EDF2"
        }
      : {
          background: "#F8FAFA",
          foreground: "#14181D",
          cursor: "#136B62",
          selectionBackground: "rgba(19, 107, 98, 0.2)",
          black: "#14181D",
          red: "#B42318",
          green: "#1F7A4C",
          yellow: "#B45309",
          blue: "#2563EB",
          magenta: "#7C3AED",
          cyan: "#0F6A62",
          white: "#E7ECEF"
        };
  }, [resolvedTheme]);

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
  }, [isVisible, subMode, dockMode, slotRect?.width, slotRect?.height, floatRect.w, floatRect.h]);

  // Bind WebSocket when activeTerminal changes
  useEffect(() => {
    wsCtrlRef.current?.close();
    wsCtrlRef.current = null;
    if (!activeTerminal) {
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
        } else if (msg.type === "terminal_data") {
          termRef.current?.write(decodeBase64ToBytes(msg.dataBase64));
        } else if (msg.type === "terminal_exit") {
          termRef.current?.write(`\r\n\x1b[90m[进程已退出，exitCode=${msg.exitCode ?? "null"}]\x1b[0m\r\n`);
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
  }, [activeTerminal?.terminalId]);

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
        onNotify(err instanceof Error ? err.message : "启动交互终端失败", "error");
      } finally {
        setPtyOpening(false);
      }
    },
    [project, snapshot.cwd, ptyOpening, onNotify]
  );

  // Auto-switch/attach when snapshot.tuiTerminalId becomes active
  useEffect(() => {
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
  }, [snapshot.tuiTerminalId, snapshot.projectId, snapshot.cwd, snapshot.sessionKey, activeTerminal?.terminalId]);

  // Lazily open shell PTY when user views PTY tab and none is open yet
  useEffect(() => {
    if (!isVisible || subMode !== "pty" || !project || activeTerminal || snapshot.tuiTerminalId) return;
    const key = `${project.projectId}:${snapshot.cwd}`;
    if (ptyAutoAttemptedRef.current === key) return;
    ptyAutoAttemptedRef.current = key;
    void openOrAttachShell(false);
  }, [isVisible, subMode, project, snapshot.cwd, activeTerminal, snapshot.tuiTerminalId, openOrAttachShell]);

  const handleClosePty = async () => {
    if (!activeTerminal) return;
    const termId = activeTerminal.terminalId;
    if (activeTerminal.kind === "pi_tui") {
      setTuiBusy(true);
      try {
        await onTuiReturn();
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
      onNotify(err instanceof Error ? err.message : "关闭终端失败", "error");
    }
  };

  const handleTogglePiTui = async () => {
    if (tuiBusy) return;
    setTuiBusy(true);
    try {
      if (snapshot.tuiTerminalId) {
        await onTuiReturn();
        setActiveTerminal(null);
        ptyAutoAttemptedRef.current = "";
        onChangeSubMode("console");
      } else {
        const term = await onTuiTakeover(termRef.current?.cols || 92, termRef.current?.rows || 24);
        if (term) {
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
    setSendingConsole(true);
    setConsoleInput("");
    setHistory((prev) => [...prev.slice(-49), trimmed]);
    setHistoryIdx(-1);
    try {
      await onSendPrompt(trimmed);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : "发送终端消息失败", "error");
    } finally {
      setSendingConsole(false);
    }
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
      {dockMode === "unpinned" && minimized ? (
        <button
          type="button"
          class="terminal-mini-pill"
          onClick={() => onSetMinimized(false)}
          title="展开悬浮终端"
        >
          <span class={`status-dot ${snapshot.isStreaming || activeTerminal?.running ? "connected" : ""}`} />
          <TerminalIcon size={14} />
          <span>{snapshot.tuiTerminalId ? "Pi TUI · 接管中" : "终端 · 已最小化"}</span>
        </button>
      ) : null}

      <section
        class={`terminal-host ${dockMode === "unpinned" ? "is-unpinned" : "is-pinned"} ${!isVisible ? "is-hidden" : ""}`}
        style={hostStyle}
        aria-label="工作台终端面板"
      >
        <header
          class="term-header"
          onPointerDown={handleHeaderPointerDown}
          title={dockMode === "pinned" ? "按住拖动可拖出为独立悬浮窗" : "按住拖动调整悬浮终端位置"}
        >
          <div class="term-header-left">
            <div class="term-mode-switch" role="tablist" aria-label="终端模式">
              <button
                type="button"
                role="tab"
                aria-selected={subMode === "console"}
                class={`term-mode-btn ${subMode === "console" ? "is-active" : ""}`}
                onClick={() => onChangeSubMode("console")}
                title="与左侧 Web 对话流实时双向同步"
              >
                会话同步
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subMode === "pty"}
                class={`term-mode-btn ${subMode === "pty" ? "is-active" : ""}`}
                onClick={() => onChangeSubMode("pty")}
                title="项目真实交互式 Shell (PTY) 与 Pi TUI 接管"
              >
                交互 Shell
                {activeTerminal?.running ? <span class="term-live-dot" /> : null}
              </button>
            </div>
          </div>

          <div class="term-header-actions">
            {subMode === "pty" ? (
              <>
                <button
                  type="button"
                  class={`btn-ghost-sm ${snapshot.tuiTerminalId ? "is-warn-active" : ""}`}
                  disabled={tuiBusy || (!snapshot.tuiTerminalId && snapshot.isStreaming)}
                  onClick={() => void handleTogglePiTui()}
                  title={
                    snapshot.tuiTerminalId
                      ? "退出 Pi TUI 并无缝同步回左侧 Web 对话"
                      : "挂起 Web RPC 并在终端直接启动原生 pi TUI"
                  }
                >
                  {tuiBusy
                    ? "切换中…"
                    : snapshot.tuiTerminalId
                      ? "归还 Web"
                      : "Pi TUI 接管"}
                </button>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => void openOrAttachShell(true)}
                  disabled={ptyOpening || Boolean(snapshot.tuiTerminalId)}
                  title="新建一个交互 Shell"
                  aria-label="新建 Shell"
                >
                  <PlusIcon size={13} />
                </button>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => termRef.current?.clear()}
                  title="清空终端屏幕"
                  aria-label="清空终端屏幕"
                >
                  <RefreshIcon size={12} />
                </button>
                {activeTerminal ? (
                  <button
                    type="button"
                    class="term-icon-btn"
                    onClick={() => void handleClosePty()}
                    title="结束当前终端进程"
                    aria-label="关闭当前终端进程"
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
                title="拖出为独立悬浮窗 (Unpin)"
                aria-label="拖出为悬浮窗"
              >
                <UnpinIcon size={13} />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => onSetMinimized(true)}
                  title="最小化到右下角"
                  aria-label="最小化悬浮终端"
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
                  title="吸附回右侧工作台 (Pin)"
                  aria-label="吸附回工作台"
                >
                  <PinIcon size={13} />
                </button>
                <button
                  type="button"
                  class="term-icon-btn"
                  onClick={() => onSetMinimized(true)}
                  title="隐藏悬浮终端"
                  aria-label="隐藏悬浮终端"
                >
                  <CloseIcon size={13} />
                </button>
              </>
            )}
          </div>
        </header>

        {/* Sub-mode 1: Two-way Live Session Console */}
        <div class={`term-body-console ${subMode === "console" ? "" : "is-hidden"}`}>
          <div ref={consoleScrollRef} class="term-con-scroll">
            {snapshot.turns.length === 0 ? (
              <div class="term-con-empty">
                <div class="mono">Pi Session Console · {snapshot.cwd}</div>
                <p>在此输入问题或 <code>/命令</code>，左侧 Web 对话流会同步执行并实时镜像输出。</p>
              </div>
            ) : (
              snapshot.turns.map(renderConsoleTurn)
            )}
          </div>

          <div class="term-con-input-bar">
            <span class="term-con-cwd mono" title={snapshot.cwd}>
              π &gt;
            </span>
            <input
              type="text"
              class="term-con-input clean-input mono"
              disabled={Boolean(snapshot.tuiTerminalId) || snapshot.processState === "crashed"}
              placeholder={
                snapshot.tuiTerminalId
                  ? "已切换至 Pi TUI 接管，请在「交互 Shell」操作"
                  : snapshot.isStreaming
                    ? "输入追问（自动排队）或 /命令…"
                    : "输入消息或 /命令，回车同步发送到 Pi 会话…"
              }
              value={consoleInput}
              onInput={(e) => setConsoleInput((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (e.isComposing || e.keyCode === 229) return;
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
                title="中断当前生成"
              >
                <StopIcon size={12} /> 中断
              </button>
            ) : (
              <button
                type="button"
                class="btn-ghost-sm"
                disabled={!consoleInput.trim() || sendingConsole || Boolean(snapshot.tuiTerminalId)}
                onClick={() => void submitConsolePrompt()}
              >
                发送
              </button>
            )}
          </div>
        </div>

        {/* Sub-mode 2: Real PTY Shell / Pi TUI via xterm.js */}
        <div class={`term-body-pty ${subMode === "pty" ? "" : "is-hidden"}`}>
          <div class="term-pty-statusline mono">
            <span>{activeTerminal ? activeTerminal.title : "未连接 Shell"}</span>
            <span>·</span>
            <span title={activeTerminal?.cwd || snapshot.cwd}>{activeTerminal?.cwd || snapshot.cwd}</span>
            <span class="term-pty-conn">
              {ptyOpening
                ? "启动中…"
                : ptyConnState === "connected"
                  ? activeTerminal?.running
                    ? "已连接"
                    : "已退出"
                  : ptyConnState === "connecting"
                    ? "连接中…"
                    : "离线"}
            </span>
          </div>
          <div class="term-xterm-stage" ref={xtermHostRef} />
        </div>

        {dockMode === "unpinned" ? (
          <div
            class="term-float-resizer"
            onPointerDown={handleResizePointerDown}
            title="拖拽右下角缩放悬浮终端"
          />
        ) : null}
      </section>
    </>
  );
}
