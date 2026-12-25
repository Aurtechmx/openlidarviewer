/**
 * surveyDates.ts: a range of calendar days, and whether a catalogue item was
 * acquired in it.
 *
 * Days are UTC days. A range holds its first day from midnight and its last day
 * up to the midnight that ends it, which is not in it. The catalogue is asked
 * with both ends included, since its query has no other form, so an item dated
 * exactly at the closing midnight is left out here.
 *
 * Pure: no DOM, no network.
 */

/** The dates a catalogue item states, as written. */
export interface StatedDates {
  /** Acquisition: one instant, or the start and end of a period. */
  readonly datetime?: string;
  readonly start?: string;
  readonly end?: string;
  /** When the catalogue entry was made and last changed. Not acquisition dates. */
  readonly created?: string;
  readonly updated?: string;
}

/** The acquisition an item states, in milliseconds since 1970 UTC, or why it cannot be read. */
export type Acquisition =
  | { readonly kind: 'stated'; readonly from: number; readonly to: number }
  | { readonly kind: 'absent' }
  | { readonly kind: 'unclear'; readonly why: string };

export interface DayRange {
  /** First instant in the range, or null for no start. */
  readonly from: number | null;
  /** First instant after the range, or null for no end. */
  readonly before: number | null;
  /** The `datetime` value sent to the catalogue, or null when no date is asked for. */
  readonly datetime: string | null;
}

/** Why days cannot be searched for, with a code that stays the same when the sentence changes. */
export interface DatesRefusal {
  readonly code: 'dates.invalid';
  readonly refusal: string;
}

const DAY_MS = 86_400_000;
const FIRST_YEAR = 1900;
const LAST_YEAR = 2100;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** An RFC 3339 date and time with its offset from UTC. Its hours run from 00 to 23. */
const INSTANT = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;

/** Midnight UTC of a calendar day written YYYY-MM-DD, or null when there is no such day. */
function dayStart(text: string): number | null {
  const m = DAY.exec(text);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d);
  return at.getUTCFullYear() === y && at.getUTCMonth() === mo - 1 && at.getUTCDate() === d ? at.getTime() : null;
}

/** A UTC day as YYYY-MM-DD. */
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const midnight = (ms: number): string => `${utcDay(ms)}T00:00:00Z`;

/** The range between two days, each empty for none. */
export function dayRange(first: string, last: string): DayRange | DatesRefusal {
  const no = (refusal: string): DatesRefusal => ({ code: 'dates.invalid', refusal });
  const read = (text: string, name: string): number | null | string => {
    if (text === '') return null;
    const at = dayStart(text);
    if (at === null) return `The ${name} day "${text.slice(0, 20)}" is not a day of the calendar. Write it as year, month, day: 2020-05-31.`;
    const year = Number(text.slice(0, 4));
    return year < FIRST_YEAR || year > LAST_YEAR ? `The ${name} day must be in the years ${FIRST_YEAR} to ${LAST_YEAR}.` : at;
  };
  const from = read(first, 'first'), lastDay = read(last, 'last');
  if (typeof from === 'string') return no(from);
  if (typeof lastDay === 'string') return no(lastDay);
  if (from !== null && lastDay !== null && lastDay < from) return no(`The last day, ${last}, is before the first day, ${first}.`);
  const before = lastDay === null ? null : lastDay + DAY_MS;
  const start = from === null ? '..' : midnight(from);
  const end = before === null ? '..' : midnight(before);
  return {
    from, before,
    datetime: from === null && before === null ? null : `${start}/${end}`,
  };
}

/** The days of a range, as in "surveyed from 2020-05-01 to 2020-05-31 (UTC)", or null when every day is in it. */
export function rangeText({ from, before }: DayRange): string | null {
  const first = from === null ? null : utcDay(from), last = before === null ? null : utcDay(before - DAY_MS);
  if (first === null) return last === null ? null : `on or before ${last} (UTC)`;
  if (last === null) return `on or after ${first} (UTC)`;
  return first === last ? `on ${first} (UTC)` : `from ${first} to ${last} (UTC)`;
}

/** The instant a stated date gives, or null when it is no date and time with an offset. */
function instant(text: string): number | null {
  const m = INSTANT.exec(text.trim());
  if (!m || dayStart(m[1]!) === null) return null;
  const at = Date.parse(text.trim().toUpperCase());
  return Number.isFinite(at) ? at : null;
}

/** The UTC day of a stated date, or null when it is no date and time with an offset. */
export function statedDay(text: string | undefined): string | null {
  const at = text === undefined ? null : instant(text);
  return at === null ? null : utcDay(at);
}

/** When an item says it was acquired. Entry dates are never read as acquisition dates. */
export function acquisitionOf(dates: StatedDates | undefined): Acquisition {
  const { datetime, start, end } = dates ?? {};
  if (start !== undefined || end !== undefined) {
    if (start === undefined) return { kind: 'unclear', why: `it gives an end, ${end}, and no start` };
    if (end === undefined) return { kind: 'unclear', why: `it gives a start, ${start}, and no end` };
    const from = instant(start), to = instant(end);
    if (from === null || to === null) return { kind: 'unclear', why: `"${from === null ? start : end}" is not a date with a time and time zone` };
    if (to < from) return { kind: 'unclear', why: `its end, ${end}, is before its start, ${start}` };
    return { kind: 'stated', from, to };
  }
  if (datetime === undefined) return { kind: 'absent' };
  const at = instant(datetime);
  return at === null ? { kind: 'unclear', why: `"${datetime}" is not a date with a time and time zone` } : { kind: 'stated', from: at, to: at };
}

/** Whether any of the acquisition falls in the range. */
export function acquiredIn(a: Extract<Acquisition, { kind: 'stated' }>, range: DayRange): boolean {
  return (range.from === null || a.to >= range.from) && (range.before === null || a.from < range.before);
}
