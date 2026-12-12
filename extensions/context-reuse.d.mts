interface FoldedLog {
  text: string;
  repeats: number;
  bytes: number;
}
export function foldLog(text: string): FoldedLog | undefined;
export function createLogFolder(): (
  messages: unknown[], options?: { logs?: boolean; reads?: boolean }
) => { messages: unknown[]; bytes: number; repeats: number; readReferences: number } | undefined;
export function observeContext(pi: unknown): (message: {stopReason?:string}) => Record<string,unknown> | undefined;
