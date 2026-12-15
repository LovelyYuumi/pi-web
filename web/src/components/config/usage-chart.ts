// Keep a long series to one tab stop, with the latest sample as its starting point.
export function chartCursor(length: number, index: number | null, select: (index: number | null) => void, text?: string) {
  if (!length) return { role: "img" as const };
  const last = length - 1;
  const current = Math.min(index ?? last, last);
  return {
    role: "slider" as const,
    tabIndex: 0,
    "aria-valuemin": 1,
    "aria-valuemax": length,
    "aria-valuenow": current + 1,
    "aria-valuetext": text,
    onFocus: () => select(current),
    onBlur: () => select(null),
    onMouseLeave: (event: MouseEvent) => {
      if (event.currentTarget !== document.activeElement) select(null);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
      switch (event.key) {
        case "Home": select(0); break;
        case "End": select(last); break;
        case "ArrowRight": case "ArrowUp": select(Math.min(last, current + 1)); break;
        case "ArrowLeft": case "ArrowDown": select(Math.max(0, current - 1)); break;
        default: return;
      }
      event.preventDefault();
    }
  };
}
