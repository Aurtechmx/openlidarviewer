/**
 * Types for the importable surface of `lint-doc-ai-tells.mjs`.
 *
 * The gate is plain ESM because it runs under bare `node` in CI with no build
 * step. Only the pure helpers are declared; the CLI body is not imported.
 */

/** One hit, with where it sits so a long document is navigable. */
export interface AiTellHit {
  /** The rule id, as the gate prints it. */
  readonly rule: string;
  /** 'error' fails the gate; 'warning' is printed only. */
  readonly severity: 'error' | 'warning';
  /** One-based line within the document. */
  readonly line: number;
  /** One-based column of the match. */
  readonly col: number;
  /** The matched text. */
  readonly match: string;
  /** The line around the match, trimmed. */
  readonly text: string;
}

export interface FindOptions {
  /** 'md' (default) or 'cff' for text already passed through cffTextOnly. */
  readonly kind?: 'md' | 'cff';
  /** Leave Markdown table rows unread. */
  readonly maskTables?: boolean;
}

/** Every hit in one document, ordered by line. */
export function findAiTells(text: string, options?: FindOptions): AiTellHit[];

/** CHANGELOG.md with everything outside [Unreleased] blanked, line count kept. */
export function unreleasedSection(text: string): string;

/** CITATION.cff with only the prose fields left, line count kept. */
export function cffTextOnly(text: string): string;

/** Whether a repository-relative path is in scope, by path alone. */
export function isInScope(rel: string, version?: string): boolean;

/** Every in-scope file under `root`, repository-relative. */
export function scopeFiles(root?: string): string[];

/** Hits for one in-scope file, with that file's slice applied. */
export function hitsForFile(rel: string, root?: string): AiTellHit[];
