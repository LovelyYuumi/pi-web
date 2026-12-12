export declare const MEMORY_TOOL_NAMES: readonly ["memory_list", "memory_search", "memory_read", "memory_add_note"];
export declare function isMemoryUseEnabled(memoryDir: string): boolean;
export declare function resolveSafeMemoryPath(memoryDir: string, relPath: string): string;
export declare function buildMemoryDirective(memoryDir: string, cwd?: string): string;
export default function memoryExtension(pi: any): void;
