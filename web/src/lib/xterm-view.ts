import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

export function mountTerminalView(
  container: HTMLElement,
  onData: (data: string) => void,
  onResize: (size: { cols: number; rows: number }) => void
) {
  const term = new Terminal({
    cursorBlink: true,
    scrollback: 5000,
    fontSize: 13,
    lineHeight: 1.35,
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim()
      || 'ui-monospace, "SF Mono", Menlo, Consolas, monospace'
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.open(container);
  term.onData(onData);
  term.onResize(onResize);
  const observer = new ResizeObserver(() => {
    if (container.clientWidth > 40 && container.clientHeight > 40) fitAddon.fit();
  });
  observer.observe(container);

  return {
    term,
    fitAddon,
    dispose() {
      observer.disconnect();
      term.dispose();
    }
  };
}
