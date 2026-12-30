/**
 * checkpointCsv.ts: reading surveyed checkpoints from a delimited text file.
 *
 * The file has a header row and one checkpoint per line. Columns are mapped
 * by role (ID, X, Y, Z, usage, stratum, reference uncertainty); the roles are
 * guessed from the header names and the caller may change them. Lines that
 * start with `#` are skipped. A value that cannot be read is kept with a
 * problem stated, so every line of the file stays accounted for. A line with a
 * value past the last column the header names is not read: a comma inside a
 * number (`100,75`, `1,250.5`) or a column with no name puts values in the wrong
 * columns. Empty fields at the end of a line are ignored.
 */

import { filledCount, mayBeOneNumber, semicolonSeparated, splitCsv, splitTabs, unquote } from '../io/delimitedText';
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
    return { refusal: `Line ${headerAt + 1} holds numbers, not column names. Add a header row above it that names the columns.` };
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

/** What to change in a file whose lines have values past the last column the header names. */
export const pastHeaderFix = ({ separator }: CheckpointTable): string =>
  separator === ',' ? 'Name every column, and write numbers with no comma inside, such as 100.75 or 1250.5.' : 'Name every column.';

/** Whether a line has a value past the last column the header names, so that its values cannot be matched to the columns. */
export const isPastHeader = (table: CheckpointTable, fields: readonly string[]): boolean => filledCount(fields) > filledCount(table.header);

/**
 * The place of the first column whose name is in `names`, leaving out the places
 * in `taken`. `e`, `n` and `h` can also head a number or an hour, so they count
 * only when no other name fits.
 */
export function columnNamed(header: readonly string[], names: readonly string[], taken: ReadonlySet<number> = new Set()): number {
  const norm = header.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const find = (of: readonly string[]): number => norm.findIndex((h, i) => !taken.has(i) && of.includes(h));
  const at = find(names.filter((name) => !/^[enh]$/.test(name)));
  return at >= 0 ? at : find(names);
}

/** The column for each role, guessed from the header names. */
export function guessCheckpointColumns(header: readonly string[]): CheckpointMapping {
  const out: CheckpointMapping = {};
  const taken = new Set<number>();
  for (const role of CHECKPOINT_ROLES) {
    const at = columnNamed(header, ALIASES[role], taken);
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

/** Two values of a line that may be one number with a comma inside (`100,75`). */
export interface SplitNumber { readonly line: number; readonly first: string; readonly next: string }

/**
 * The lines of a comma-separated file that are read although two of their values
 * may be one number with a comma inside: a whole height and the digits after it
 * (`100,75`), or X, Y or the height and three digits with decimals after it
 * (`1,250.5`) where a value of 1 or more stands behind the last coordinate. Such
 * a line leaves out its last column, so it is no wider than the header. With
 * `decimalColumns`, only a value whose column has decimals on most lines counts:
 * a path's whole heights beside whole speeds or times are ordinary.
 */
export function maybeSplitNumbers(table: CheckpointTable, mapping: CheckpointMapping, decimalColumns = false): SplitNumber[] {
  const { id, x, y, z } = mapping;
  if (table.separator !== ',' || x === undefined || y === undefined || z === undefined) return [];
  const after = Math.max(x, y, z) + 1;
  const heightIsLast = ![id, x, y].includes(z + 1);
  // X and Y with decimals on most lines: a whole one with digits after it may be split.
  const mostlyDecimal = (c: number): boolean => table.rows.filter((r) => (r.fields[c] ?? '').includes('.')).length * 2 > table.rows.length;
  const pointed = [x, y].filter(mostlyDecimal);
  const counts = [x, y, z].filter((c) => !decimalColumns || mostlyDecimal(c));
  const splitWhole = (c: number, fields: readonly string[]): boolean => pointed.includes(c) && mayBeOneNumber(fields[c]!, fields[c + 1] ?? '') && (fields[after] ?? '') !== '';
  return table.rows.flatMap(({ line, fields }) => {
    if (isPastHeader(table, fields) || ![x, y, z].every((c) => isNumber(fields[c]))) return [];
    const pair = (c: number): boolean => mayBeOneNumber(fields[c]!, fields[c + 1] ?? '');
    const grouped = (c: number): boolean => pair(c) && fields[c + 1]!.includes('.') && Number(fields[after]) >= 1;
    const at = heightIsLast && counts.includes(z) && pair(z) && Number.parseFloat(fields[z + 1]!) > 0 ? z : counts.find((c) => grouped(c) || splitWhole(c, fields));
    return at === undefined ? [] : [{ line, first: fields[at]!, next: fields[at + 1]! }];
  });
}

/** The first of the lines `maybeSplitNumbers` found, and how many there are. */
export interface SplitNumbers extends SplitNumber { readonly lines: number }

export const splitNumbers = (split: readonly SplitNumber[]): SplitNumbers | undefined => split[0] && { ...split[0], lines: split.length };

/** What to check on those lines, or ''. */
export function splitNumberNote(split: SplitNumbers | undefined): string {
  if (!split) return '';
  const { line, first, next, lines } = split;
  const which = lines === 1 ? `Line ${line} has ${first},${next}` : `${lines.toLocaleString('en-US')} lines have a pair such as ${first},${next} on line ${line}`;
  return `${which}, read as ${first} and then ${next}. If that is one number, write it with no comma inside, such as 100.75 or 1250.5.`;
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
  // A row with no ID at the X and Y of another row is the same place, so it takes that row's ID.
  const unnamed = new Set<number>();
  const rows = table.rows.map(({ line, fields }): CheckpointRow => {
    const past = isPastHeader(table, fields);
    const at = (role: CheckpointRole) => (mapping[role] === undefined ? undefined : fields[mapping[role]!]);
    const x = number(at('x'));
    const y = number(at('y'));
    const z = number(at('z'));
    // A field too many shifts the columns after it, never the first one.
    const stated = (past && mapping.id !== 0 ? '' : at('id') ?? '').trim();
    if (!stated) unnamed.add(line);
    const id = stated || `line ${line}`;
    const usageText = mapping.usage === undefined ? (defaultUsage ?? 'not stated') : (at('usage') ?? '').trim();
    const usage = mapping.usage === undefined ? defaultUsage : readUsage(usageText);
    if (past) {
      const problem = `The line has ${filledCount(fields)} fields and the header names ${filledCount(table.header)}. ${pastHeaderFix(table)}`;
      return { line, id, x: NaN, y: NaN, z: NaN, usage, usageText, stratum: null, sigma: null, problem };
    }
    const stratum = (at('stratum') ?? '').trim() || null;
    const sigmaText = at('sigma');
    const sigma = sigmaText === undefined || sigmaText.trim() === '' ? null : number(sigmaText);
    let problem: string | null = null;
    if (!Number.isFinite(x) || !Number.isFinite(y)) problem = 'X or Y is not a number.';
    else if (!Number.isFinite(z)) problem = 'Z is not a number.';
    else if (sigma !== null && !(Number.isFinite(sigma) && sigma >= 0)) problem = 'The reference uncertainty is not a number of zero or more.';
    return { line, id, x, y, z, usage, usageText, stratum, sigma, problem };
  });
  const idAt = new Map<string, string>();
  const place = (r: CheckpointRow): string => `${r.x},${r.y}`;
  for (const named of [true, false]) {
    for (const r of rows) if (unnamed.has(r.line) !== named && Number.isFinite(r.x) && Number.isFinite(r.y) && !idAt.has(place(r))) idAt.set(place(r), r.id);
  }
  return rows.map((r) => (unnamed.has(r.line) ? { ...r, id: idAt.get(place(r)) ?? r.id } : r));
}
