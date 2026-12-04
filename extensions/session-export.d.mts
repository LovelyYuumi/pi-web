export declare const EXPORT_COMMAND = "/export";
export declare const EXPORT_CUSTOM_TYPE = "pi-studio-export";
export declare const SESSION_EXPORT_SYSTEM_DIRECTIVE: string;

export function parseExportArgs(rawArgs: string): {
  raw: boolean;
  save: boolean;
  savePath?: string;
  focus: string;
};

export function redactExportSecrets(text: string): string;

export default function (pi: unknown): void;
