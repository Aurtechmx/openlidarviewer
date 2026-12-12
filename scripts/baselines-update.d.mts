export const MONOLITH_BASELINE: string;
export const GRAPH_BASELINE: string;
export const MAP: string;
export interface WatchPick { map: string; value: string }
export function watchedRises(before: any, after: any, pick: WatchPick): Array<{ file: string; banked: number; current: number }>;
export function missingWatched(before: any, after: any, pick: WatchPick): Array<{ file: string; banked: number }>;
export function keepWatchedValues<T>(before: T, after: T, pick: WatchPick): T;
export function graphRises(before: any, after: any): string[];
export function monolithGrowth(baseline: any, lines: (path: string) => number | null): Array<{ file: string; banked: number; current: number }>;
export function nextMonolithBaseline(baseline: any, lines: (path: string) => number | null): any;
export interface DocRewrite { kind: string; doc: string; stated?: string; value: number | string; file?: string; paths?: string[] }
export function parseArchitectureProblems(lines: string[]): { rewrites: DocRewrite[]; other: string[] };
export function applyRewrite(text: string, rewrite: DocRewrite): string | null;
export function rewriteMonolithCounts(text: string, changes: Array<{ file: string; from: number; to: number }>): string;
export function planDocRewrites(opts: {
  read: (path: string) => string | null;
  problems: string[];
  monolithChanges?: Array<{ file: string; from: number; to: number }>;
  limitationsDoc?: string | null;
}): { files: Map<string, { before: string; after: string }>; unhandled: string[]; leftovers: string[] };
