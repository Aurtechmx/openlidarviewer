/**
 * wideRecords.ts: records of a point list with more fields than its header.
 *
 * In a comma-separated record a comma inside a value (`100,75`, `1,250.5`,
 * `BM 12, 1987`) puts every later value one column on. A remark or a further
 * value at the end moves nothing. The records before it tell the two apart: a
 * value is taken as cut when it and the next field can be one number, or when a
 * whole number stands in a column that has decimals behind a text, or behind a
 * column that is not x, y or z, as long as every later value also fits its
 * column one field on. A record that fits both readings is taken as cut.
 *
 * Pure: no I/O.
 */
import { DECIMALS, WHOLE, mayBeOneNumber } from './delimitedText';

/** The fields a record may have: all of them, those up to the last with a value, and the line they were counted on. */
export interface RowWidth { readonly raw: number; readonly filled: number; readonly of: 'the header' | 'the first record' }

/** The width of a header, or that of a record with more fields. */
export const widerOf = (header: RowWidth, record: RowWidth): RowWidth =>
  record.filled > header.filled ? { raw: Math.max(record.raw, header.raw), filled: record.filled, of: record.of } : header;

/** The columns a record is read from: those of x, y and z, and those of intensity, colour and class. */
export interface ReadColumns { readonly coordinates: readonly number[]; readonly others: readonly number[] }

/** Records the kinds of the columns are learned from. */
const LEARNED_RECORDS = 1000;

const POINTED = /^[-+]?\d*\.\d/;
/** The start of a number, whatever follows it. */
const NUMBER_START = /^[-+]?\.?\d/;
/** An empty field, or a mark of a missing value. */
const MISSING = /^(?:[-+]?(?:nan|inf|infinity)(?:\(ind\))?|#?n[./]?a\.?|#nv|n\/?d|no ?data|missing|<?null>?|none|nil|-+|\?+|\*+)?$/i;
/** Digits with a point between the thousands, as in `1.250,75`. */
const POINT_GROUPED = /^[-+]?\d{1,3}(?:\.\d{3})+$/;
/** Whether a value may go on behind a comma: any text, or a number with a point between its thousands. */
const mayGoOn = (f: string): boolean => !Number.isFinite(Number(f)) || POINT_GROUPED.test(f);

/** What the columns of a comma-separated file hold, learned from its first records. */
export class ColumnKinds {
  private readonly decimals = new Set<number>();
  private readonly thousands = new Set<number>();
  private readonly numbers = new Set<number>();
  private readonly words = new Set<number>();
  private records = 0;
  private readonly low: number[] = [];

  learn(fields: readonly string[]): void {
    if (this.records >= LEARNED_RECORDS) return;
    this.records++;
    fields.forEach((f, i) => {
      const v = Number(f);
      if (f !== '' && Number.isFinite(v)) this.low[i] = Math.min(this.low[i] ?? v, v);
      if (POINTED.test(f)) this.decimals.add(i);
      if (/^[-+]?\d{4}/.test(f)) this.thousands.add(i);
      if (NUMBER_START.test(f)) this.numbers.add(i);
      else if (!MISSING.test(f)) this.words.add(i);
    });
  }

  /**
   * Whether a comma may have moved a value that is read, on a record with
   * `extra` fields past its `width` columns.
   */
  mayBeCut(fields: readonly string[], { coordinates, others }: ReadColumns, width: number, extra: number): boolean {
    const first = Math.min(...coordinates);
    const last = Math.max(...coordinates, ...others);
    // A field fits a column of numbers when it starts like one. x, y and z are never missing.
    // Beside a value that lacks its decimals, a column that is not read may hold its first word.
    const fits = (column: number, f: string, whole: boolean): boolean => NUMBER_START.test(f) || (!coordinates.includes(column)
      && (MISSING.test(f) || this.words.has(column) || !this.numbers.has(column) || (whole && !others.includes(column))));
    // An x or y far below every one read so far is another column's value. Heights may differ that much.
    const near = (column: number, f: string): boolean => {
      const low = this.low[column] ?? 0;
      return !coordinates.includes(column) || column === coordinates[2] || low < 1000 || !(Number.parseFloat(f) < low / 100);
    };
    const fitFrom = (column: number, by: number, whole: boolean): boolean => {
      while (column < width && fits(column, fields[column + by] ?? '', whole) && near(column, fields[column + by] ?? '')) column++;
      return column >= width;
    };
    // The first of x, y and z has its decimals, so no number before it has lost its own.
    const inPlace = this.decimals.has(first) && fields[first]!.includes('.');
    const cutAt = (k: number): boolean => {
      const value = fields[k]!;
      const next = fields[k + 1] ?? '';
      if (coordinates.includes(k) || this.decimals.has(k)) return mayBeOneNumber(value, next);
      if (this.thousands.has(k) && /^[-+]?\d{1,3}$/.test(value) && /^\d{3}$/.test(next)) return true;
      return k < first && !inPlace && DECIMALS.test(next);
    };
    for (let k = 0; k <= last; k++) {
      if (!WHOLE.test(fields[k]!)) continue;
      const behind = k > 0 && this.decimals.has(k) && (!coordinates.includes(k - 1) || mayGoOn(fields[k - 1]!));
      const cut = cutAt(k);
      const whole = this.decimals.has(k);
      for (let by = 1; by <= extra && NUMBER_START.test(fields[k + by] ?? ''); by++) {
        // A cut that would leave the last column empty needs a value that lacks its decimals.
        if (!whole && MISSING.test(fields[width - 1 + by] ?? '')) continue;
        if ((behind && fitFrom(k, by, whole)) || (cut && fitFrom(k + 1, by, whole))) return true;
      }
    }
    return false;
  }
}
