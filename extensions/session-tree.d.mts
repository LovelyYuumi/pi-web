export declare const TREE_NAV_COMMAND = "pi-studio-tree-nav";
export declare const TREE_NAV_STATUS_KEY = "pi-studio-tree-nav";

export interface ParsedTreeNavPayload {
  reqId: string;
  targetId: string;
  summarize: boolean;
  customInstructions?: string;
  label?: string;
}

export declare function parseTreeNavPayload(rawArgs: string): ParsedTreeNavPayload | null;
export default function sessionTreeExtension(pi: any): void;
