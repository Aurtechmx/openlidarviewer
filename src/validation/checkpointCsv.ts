/**
 * checkpointCsv.ts: reading surveyed checkpoints from a delimited text file.
 *
 * The file has a header row and one checkpoint per line. Columns are mapped
 * by role (ID, X, Y, Z, usage, stratum, reference uncertainty); the roles are
 * guessed from the header names and the caller may change them. Lines that
 * start with `#` are skipped. A value that cannot be read is kept with a
 * problem stated, so every line of the file stays accounted for.
 */

import { semicolonSeparated, splitCsv, splitTabs, unquote } from '../io/delimitedText';
import { CHECKPOINT_USAGES, type CheckpointUsage } from './checkpointAccuracy';

export const CHECKPOINT_ROLES = ['id', 'x', 'y', 'z', 'usage', 'stratum', 'sigma'] as const;
export type CheckpointRole = (typeof CHECKPOINT_ROLES)[number];
export type CheckpointMapping = Partial<Record<CheckpointRole, number>>;

export interface CheckpointTable {
  readonly header: readonly string[];
  readonly separator: ',' | ';' | '\t';
  readonly rows: ReadonlyArray<{ readonly line: number; readonly fields: readonly string[] }>;
}

export interface CheckpointRow {
  /** Line number in the file, counting from 1. */
  readonly line: number;
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** The usage read from the file or the default; null when it could not be read. */
  readonly usage: CheckpointUsage | null;
  /** The usage text as written, for display. */
  readonly usageText: string;
  readonly stratum: string | null;
  /** Reference uncertainty in the file's units, or null when none is given. */
  readonly sigma: number | null;
  /** Why the line cannot be compared, or null. */
  readonly problem: string | null;
}

/** Most lines read from one file. */
export const MAX_CHECKPOINT_ROWS = 100_000;

const ALIASES: Readonly<Record<CheckpointRole, readonly string[]>> = {
  id: ['id', 'name', 'point', 'pointid', 'point_id', 'pt', 'label', 'station'],
  x: ['x', 'e', 'east', 'easting'],
  y: ['y', 'n', 'north', 'northing'],
  z: ['z', 'h', 'elev', 'elevation', 'height', 'surveyed_z', 'z_survey'],
  usage: ['usage', 'use', 'role', 'type', 'kind'],
  stratum: ['stratum', 'class', 'landcover', 'land_cover', 'cover', 'group'],
  sigma: ['sigma', 'uncertainty', 'std', 'stdev', 'sd', 'z_sigma', 'sigma_z', 'vertical_sigma'],
};

const USAGE_WORDS: Readonly<Record<string, CheckpointUsage>> = {
  check: 'independent',
  checkpoint: 'independent',
  chk: 'independent',
  gcp: 'control',
  tuning: 'parameter-tuning',
};

const isNumber = (f: string | undefined): boolean => f !== undefined && f.trim() !== '' && Number.isFinite(Number(f));

/**
 * Whether a first line that does not name X, Y and Z reads as data and not as
 * column names. Two numbers are enough to hold a position. A header may name
 * columns by a whole number, such as a year: it is one when it has more names
 * over columns that mostly hold numbers than numbers.
 */
function firstLineIsData(first: readonly string[], rows: CheckpointTable['rows']): boolean {
  const numbers = first.filter(isNumber);
  if (numbers.length < 2) return false;
  if (numbers.filter((f) => f.includes('.')).length >= 2) return true;
  const names = first.filter((h, i) => {
    if (h === '' || isNumber(h)) return false;
    const below = rows.map((r) => r.fields[i] ?? '').filter((f) => f !== '');
    return below.filter(isNumber).length * 2 > below.length;
  });
  return names.length <= numbers.length;
}

/** Whether a semicolon or tab separated line holds two or more values with a decimal comma. */
const hasDecimalCommas = (line: string): boolean =>
  line.split(/[;\t]/).filter((f) => /^[-+]?\d+,\d+$/.test(unquote(f))).length >= 2;

const namesPosition = (header: readonly string[]): boolean => {
  const m = guessCheckpointColumns(header);
  return m.x !== undefined && m.y !== undefined && m.z !== undefined;
};

/** Read the header and rows of a checkpoint file. */
export function readCheckpointTable(text: string): CheckpointTable | { readonly refusal: string } {
  return readDelimitedTable(text, 'checkpoints', MAX_CHECKPOINT_ROWS, namesPosition);
}

/**
 * Read the header and rows of a delimited text file (comma, semicolon or
 * tab), naming its rows `noun` in a refusal and reading at most `max` rows.
 * `isHeader` says whether a line names X, Y and Z in the caller's words.
 */
export function readDelimitedTable(text: string, noun: string, max: number, isHeader: (first: readonly string[]) => boolean): CheckpointTable | { readonly refusal: string } {
  const lines = text.replace(/^﻿/, '').split(/\r\n|\n|\r/);
  let headerAt = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (l !== '' && !l.startsWith('#')) { headerAt = i; break; }
  }
  if (headerAt < 0) return { refusal: 'The file has no lines to read.' };
  const first = lines[headerAt]!;
  const separator: ',' | ';' | '\t' = first.includes('\t') ? '\t' : semicolonSeparated(first) ? ';' : ',';
  const split = (l: string) => (separator === '\t' ? splitTabs(l) : splitCsv(l, separator));
  const header = split(first).map(unquote);
  if (header.length < 3) return { refusal: 'The first line must name at least three columns, separated by commas, semicolons or tabs.' };
  if (header.every((h) => h !== '' && Number.isFinite(Number(h)))) {
    return { refusal: 'The first line holds numbers. The file needs a header row that names the columns.' };
  }
  if (hasDecimalCommas(first)) {
    return { refusal: `Line ${headerAt + 1} holds values with a decimal comma, not column names. Add a header row above it that names the columns, and write decimals with a point.` };
  }
  const rows: { line: number; fields: string[] }[] = [];
  for (let i = headerAt + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trim() === '' || l.trim().startsWith('#')) continue;
    if (rows.length >= max) return { refusal: `The file has more than ${max.toLocaleString('en-US')} ${noun}.` };
    rows.push({ line: i + 1, fields: split(l).map(unquote) });
  }
  if (!isHeader(header) && firstLineIsData(header, rows)) {
    return { refusal: `Line ${headerAt + 1} holds values, not column names. Add a header row above it that names the columns.` };
  }
  if (rows.length === 0) return { refusal: `The file has a header but no ${noun}.` };
  return { header, separator, rows };
}

/** The column for each role, guessed from the header names. */
export function guessCheckpointColumns(header: readonly string[]): CheckpointMapping {
  const norm = header.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const out: CheckpointMapping = {};
  const taken = new Set<number>();
  for (const role of CHECKPOINT_ROLES) {
    const at = norm.findIndex((h, i) => !taken.has(i) && ALIASES[role].includes(h));
    if (at >= 0) { out[role] = at; taken.add(at); }
  }
  return out;
}

/** The roles a comparison needs a column for, each its own. */
export const REQUIRED_CHECKPOINT_ROLES: readonly CheckpointRole[] = ['x', 'y', 'z'];

/** Required roles set to a column another required role already uses. */
export function sharedCheckpointColumns(m: CheckpointMapping): CheckpointRole[] {
  const set = REQUIRED_CHECKPOINT_ROLES.filter((r) => m[r] !== undefined);
  return set.filter((r) => set.some((o) => o !== r && m[o] === m[r]));
}

/** A usage written in the file, or null when it is not one this reader knows. */
export function readUsage(text: string): CheckpointUsage | null {
  const t = text.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if ((CHECKPOINT_USAGES as readonly string[]).includes(t)) return t as CheckpointUsage;
  return USAGE_WORDS[t] ?? null;
}

const number = (f: string | undefined): number => (f === undefined || f.trim() === '' ? NaN : Number(f.trim()));

/**
 * The checkpoints in a table under a column mapping. `defaultUsage` applies
 * when no usage column is mapped; null leaves every checkpoint without a usage.
 */
export function mapCheckpointRows(table: CheckpointTable, mapping: CheckpointMapping, defaultUsage: CheckpointUsage | null): CheckpointRow[] {
  return table.rows.map(({ line, fields }) => {
    const at = (role: CheckpointRole) => (mapping[role] === undefined ? undefined : fields[mapping[role]!]);
    const x = number(at('x'));
    const y = number(at('y'));
    const z = number(at('z'));
    const id = (at('id') ?? '').trim() || `line ${line}`;
    const usageText = mapping.usage === undefined ? (defaultUsage ?? 'not stated') : (at('usage') ?? '').trim();
    const usage = mapping.usage === undefined ? defaultUsage : readUsage(usageText);
    const stratum = (at('stratum') ?? '').trim() || null;
    const sigmaText = at('sigma');
    const sigma = sigmaText === undefined || sigmaText.trim() === '' ? null : number(sigmaText);
    let problem: string | null = null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) problem = 'X or Y is not a number.';
    else if (!Number.isFinite(z)) problem = 'Z is not a number.';
    else if (sigma !== null && !(Number.isFinite(sigma) && sigma >= 0)) problem = 'The reference uncertainty is not a number of zero or more.';
    return { line, id, x, y, z, usage, usageText, stratum, sigma, problem };
  });
}
