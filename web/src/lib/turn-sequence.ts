import type { Turn, TurnThinkingBlock, TurnToolCall } from "@shared/types";

export type TurnActivity =
  | { kind: "thinking"; block: TurnThinkingBlock }
  | { kind: "tool"; block: TurnToolCall };

type TurnPart =
  | { kind: "text"; offset: number; text: string }
  | { kind: "process"; offset: number; items: TurnActivity[]; liveStatus?: string };

export function turnSequence(turn: Turn): TurnPart[] {
  const items: TurnActivity[] = [
    ...turn.thinkingBlocks.filter((block) => block.text.trim()).map((block) => ({ kind: "thinking" as const, block })),
    ...turn.toolCalls.map((block) => ({ kind: "tool" as const, block }))
  ];
  const parts: TurnPart[] = [];
  const text = turn.assistantText;
  let position = 0;
  const offsetOf = ({ block }: TurnActivity) => Math.max(0, Math.min(text.length, block.position?.offset ?? 0));
  items.sort((a, b) => offsetOf(a) - offsetOf(b) || (a.block.position?.order ?? 0) - (b.block.position?.order ?? 0));
  for (const item of items) {
    const offset = offsetOf(item);
    const section = text.slice(position, offset);
    if (section.trim()) parts.push({ kind: "text", offset: position, text: section });
    position = offset;
    const last = parts.at(-1);
    if (last?.kind === "process") last.items.push(item);
    else parts.push({ kind: "process", offset, items: [item] });
  }
  const remaining = text.slice(position);
  if (remaining.trim()) parts.push({ kind: "text", offset: position, text: remaining });
  if (turn.status === "running" || turn.status === "waiting_input") {
    const last = parts.at(-1);
    if (last?.kind === "process") last.liveStatus = turn.liveStatusText;
    else if (!last || turn.liveStatusText !== "正在输出正文") {
      parts.push({ kind: "process", offset: text.length, items: [], liveStatus: turn.liveStatusText });
    }
  }
  return parts;
}
