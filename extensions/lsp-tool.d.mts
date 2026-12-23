export declare const LSP_TOOL_NAME = "lsp";
export declare const LSP_BRIDGE_TITLE = "__PI_STUDIO_LSP_V1__";
export declare function formatPostEditDiagnosticsNote(
  filePath: string,
  newErrors: ReadonlyArray<{ path?: string; line?: number; column?: number; code?: string; message?: string }>
): string;
export default function lspToolExtension(pi: any): void;
