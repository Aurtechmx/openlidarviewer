export const POINTER_FILES: string[];
export const REGISTER: string;
export const CLAIM_PAGE: string;
export const EVIDENCE: string;
export const RELEASE_LINTS: Array<{ name: string; args?: string[]; releaseMode?: boolean }>;
export const USAGE: string;
export class UsageError extends Error {}
export function isPrerelease(v: string): boolean;
export function compareVersions(a: string, b: string): number;
export function doiProblem(doi: string): string | null;
export interface ReleaseArgs { version: string | null; date: string | null; doi: string | null; dryRun: boolean; allowDirty: boolean; help: boolean }
export function parseArgs(argv: string[]): ReleaseArgs;
export function versionRegex(v: string): RegExp;
export function replaceVersion(text: string, from: string, to: string): string;
export function editJson(text: string, path: string, mutate: (value: any) => void): string;
export function bumpLockfile(text: string, version: string): string;
export function citationDois(text: string): Array<{ line: number; value: string | null; description: string | null }>;
export function bumpCitation(text: string, opts: { version: string; date: string; doi?: string | null }): string;
export function bumpCodemeta(text: string, opts: { version: string; date: string; doi?: string | null; versionDois?: string[]; conceptDoi?: string | null }): string;
export function changelogDate(text: string | null, v: string): string | null;
export function bumpChangelog(text: string, opts: { from: string; to: string; date: string }): { text: string; how: string; dropped: string[] | null };
export function rewriteCurrentRelease(text: string, opts: { from: string; to: string }): string;
export function dropDraftMarker(text: string): string;
export function bumpRegister(text: string, opts: { version: string }): string;
export interface ReleasePlan {
  from: string;
  to: string;
  date: string;
  doi: string | null;
  moves: Array<{ from: string; to: string }>;
  /** Documents an earlier run moved before it stopped: new name, old version. */
  resumed: string[];
  files: Map<string, { before: string; after: string; why: string[] }>;
  review: string[];
  untouched: Array<{ path: string; why: string }>;
  notes: string[];
}
export function planRelease(opts: {
  read: (path: string) => string | null;
  listTracked: () => string[];
  listContaining: (needle: string) => string[];
  listTags?: () => string[];
  from: string;
  to: string;
  date: string;
  doi?: string | null;
}): ReleasePlan;
export function lineDiff(before: string, after: string, limit?: number): string[];
export function describePlan(plan: ReleasePlan): string[];
export function applyPlan(root: string, plan: ReleasePlan, opts: { move: (from: string, to: string) => void; exists?: (path: string) => boolean }): void;
export function changedPaths(entries: string[]): string[];
export function dirtyTreeRefusal(paths: string[], allowDirty: boolean): string | null;
