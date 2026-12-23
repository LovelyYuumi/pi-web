export const MAX_SNAPSHOT_BYTES: number;
export const MAX_GIT_PRE_TOTAL_BYTES: number;
export const MAX_GIT_PRE_FILES: number;
export const GIT_TIMEOUT_MS: number;
export const AUTHORIZED_ROOTS_FILE: string;
export const ACP_FILE_CHANGES_ENTRY: string;

export interface CapturedFileSnapshot {
  existed: boolean;
  size: number;
  mtimeMs?: number;
  mode?: number;
  isBinary: boolean;
  tooLarge: boolean;
  sha256: string | null;
  contentBase64: string | null;
}

export interface CapturedToolPreFile {
  toolCallId: string;
  toolName: string;
  absPath: string;
  capturedAt: number;
  runEpoch?: number;
  snapshot: CapturedFileSnapshot;
}

export interface CapturedAcpFileChange {
  absPath: string;
  toolName: "write" | "edit";
  before: CapturedFileSnapshot;
  after: CapturedFileSnapshot;
  completedAt: number;
  runEpoch?: number;
}

export interface CapturedGitDirtyFile {
  status: string;
  relPath: string;
  origRelPath?: string;
  absPath: string;
  snapshot: CapturedFileSnapshot;
}

export interface CapturedGitPreRecord {
  capturedAt: number;
  runEpoch?: number;
  repos: Array<{
    repoRoot: string;
    headCommit?: string | null;
    dirtyFiles: CapturedGitDirtyFile[];
  }>;
}

export interface MergedGitPorcelainEntry {
  status: string;
  statuses: string[];
  hasTrackedStatus: boolean;
  hasUntracked: boolean;
  path: string;
  origPath?: string;
}

export function resolveCanonicalWithinRoots(absPath: string, authorizedRoots: string[]): string | null;
export function verifyPinnedRoot(pinnedCanonicalPath: string): string | null;
export function isWithinAuthorizedRoots(absPath: string, authorizedRoots: string[]): boolean;
export function resolveLiteralToolPathArg(rawPath: unknown): string;
export function cleanToolPathArg(rawPath: unknown): string;
export function resolveToolPathArg(
  rawPath: unknown,
  cwd?: string,
  options?: { preferLiteral?: boolean; toolName?: string }
): string;
export function currentCheckBase(cwd: string): Promise<{ head: string; dirty: boolean } | undefined>;
export function captureCheckBase(snapDir: string, cwd: string, runEpoch: number, id: string, command: string): Promise<void>;
export function takeCheckBase(snapDir: string, runEpoch: number, id: string): { head: string; dirty: boolean } | undefined;
export function callSnapshotFileName(toolCallId: string): string;
export function isBinaryBuffer(buf: Buffer): boolean;
export function readFileSnapshotSync(absPath: string, metadataOnly?: boolean): CapturedFileSnapshot | null;
export function parseGitPorcelainZ(stdout: string): Array<{ status: string; path: string; origPath?: string }>;
export function mergeGitPorcelainEntries(
  entries: Array<{ status: string; path: string; origPath?: string }>
): MergedGitPorcelainEntry[];
export function captureToolPreSnapshot(params: {
  snapDir: string;
  toolCallId: string;
  toolName: string;
  rawPath: string;
  cwd?: string;
  authorizedRoots?: string[];
  runEpoch?: number;
}): { recorded: boolean; absPath?: string; outPath?: string; reason?: string };
export function captureGitPreSnapshot(params: {
  snapDir: string;
  cwd?: string;
  authorizedRoots?: string[];
  runEpoch?: number;
}): { captured: boolean; repoCount?: number; outPath?: string; reason?: string };
export default function turnFileTracker(pi: unknown): void;
