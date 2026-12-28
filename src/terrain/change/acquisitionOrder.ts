/**
 * acquisitionOrder.ts: when each scan of a comparison was recorded, read from
 * the per-point GPS time the files carry, and whether the scan chosen as
 * Before was recorded first.
 *
 * Compare elevation reports after minus before in the order the user picked.
 * A pair picked the wrong way round flips every gain and loss. This check
 * states each scan's recording dates and warns when the Before scan's median
 * point time is later than the After scan's. It changes no figure and swaps
 * nothing.
 *
 * Time. Only Adjusted Standard GPS Time (LAS Global Encoding bit 0 set; E57
 * scans with a declared start) gives a date: GPS seconds since 1980-01-06
 * 00:00:00 minus 1e9. GPS Week Time counts seconds from the start of a week
 * whose number the file does not hold, so it gives no date. The LAS header's
 * file creation date is not a recording date and is never read here.
 *
 * Values read. A point's time is skipped when it is not finite, when the
 * point's GPS time is flagged invalid, or when it is exactly 0, the value
 * writers leave in the field when no time was logged. When every remaining
 * time lies within one week of 0, the file most likely holds GPS week time
 * under the standard flag, and the order is not checked. Nor is it when the
 * times give a date before the GPS epoch or in the future: they are held in
 * another unit (milliseconds, microseconds), count from another start (GPS
 * seconds without the 1e9 offset, Unix time) or are not times.
 *
 * Bounds. The dates stated are the UTC calendar days of the 0.1 % and 99.9 %
 * quantiles of the point times, not the minimum and maximum: one stray
 * timestamp (a corrupt record, a leftover sentinel) would otherwise stretch
 * the stated range by years. The order test compares the medians.
 *
 * Cost. One pass counts the usable times, a second takes every k-th of them
 * (at most {@link SAMPLE_CAP}), and only that sample is sorted: O(n) over the
 * points, O(m log m) over the sample. For points stored in time order (a
 * flight line, a scan) the stride sample is close to exact.
 *
 * GPS to UTC. UTC = GPS time minus the GPS-UTC leap-second offset in force,
 * from the table below (0 s from 1980-01-06 to 18 s from 2017-01-01). No leap
 * second has been inserted since 2017-01-01; a later one would need a row.
 * During an inserted leap second (23:59:60) the day is the day it ends.
 *
 * Pure data: no DOM, no I/O.
 */
import { ATTR_TIME_INVALID } from '../../model/PointCloud';
import { isStreamedCloud } from '../../io/streamedClouds';

/** Adjusted Standard GPS Time is GPS seconds minus this. */
const ADJUSTED_STANDARD_OFFSET_S = 1e9;
/** Seconds in one GPS week: the span GPS Week Time runs over. */
const WEEK_S = 604800;
const DAY_S = 86400;
/** The GPS epoch, 1980-01-06T00:00:00 UTC, in Unix milliseconds. */
const GPS_EPOCH_MS = Date.UTC(1980, 0, 6);
/** The latest Adjusted Standard GPS Time read as a date: a day after `nowMs`, since the clock of the computer can be behind. */
const latestS = (nowMs: number): number => (nowMs - GPS_EPOCH_MS) / 1000 + DAY_S - ADJUSTED_STANDARD_OFFSET_S;
/** Most point times sorted per scan. */
export const SAMPLE_CAP = 262144;

/**
 * GPS-UTC leap-second offsets: from each UTC day (as year, month, day), GPS
 * time runs `offset` seconds ahead of UTC.
 */
const LEAP_TABLE: readonly (readonly [number, number, number, number])[] = [
  [1981, 7, 1, 1], [1982, 7, 1, 2], [1983, 7, 1, 3], [1985, 7, 1, 4], [1988, 1, 1, 5],
  [1990, 1, 1, 6], [1991, 1, 1, 7], [1992, 7, 1, 8], [1993, 7, 1, 9], [1994, 7, 1, 10],
  [1996, 1, 1, 11], [1997, 7, 1, 12], [1999, 1, 1, 13], [2006, 1, 1, 14], [2009, 1, 1, 15],
  [2012, 7, 1, 16], [2015, 7, 1, 17], [2017, 1, 1, 18],
];
/** Each offset's start, in UTC seconds since the GPS epoch, newest first. */
const LEAPS = LEAP_TABLE.map(([y, m, d, offset]) => ({ startUtcS: (Date.UTC(y, m - 1, d) - GPS_EPOCH_MS) / 1000, offset })).reverse();

/** UTC calendar day (YYYY-MM-DD) of a time in GPS seconds since the GPS epoch. */
export function gpsSecondsToUtcDay(gpsS: number): string {
  let utcS = gpsS;
  for (let i = 0; i < LEAPS.length; i++) {
    const { startUtcS, offset } = LEAPS[i]!;
    if (gpsS - offset >= startUtcS) { utcS = gpsS - offset; break; }
    const before = LEAPS[i + 1]?.offset ?? 0;
    // The inserted second 23:59:60 belongs to the day it ends.
    if (gpsS - before >= startUtcS) { utcS = startUtcS - 0.5; break; }
  }
  return new Date(GPS_EPOCH_MS + Math.floor(utcS / DAY_S) * DAY_S * 1000).toISOString().slice(0, 10);
}

/** UTC calendar day of an Adjusted Standard GPS Time value. */
export const adjustedStandardToUtcDay = (t: number): string => gpsSecondsToUtcDay(t + ADJUSTED_STANDARD_OFFSET_S);

/** The fields of a layer the check reads. */
export interface TimedLayer {
  readonly gpsTime?: Float64Array;
  readonly attributeInvalid?: Uint8Array;
  readonly metadata?: { readonly gpsTimeType?: 'adjusted-standard' | 'week'; readonly truncation?: unknown } | undefined;
}

/** Why a scan's recording dates could not be read. */
export type ScanTimeGap = 'none' | 'week' | 'undeclared' | 'empty' | 'week-like' | 'out-of-range';

/** A scan's recording dates, as UTC calendar days. */
export interface ScanTimeSpan {
  readonly firstDay: string;
  readonly lastDay: string;
  /** Median point time, Adjusted Standard GPS seconds. */
  readonly medianS: number;
  /** True when the layer holds part of its source (a streamed or truncated scan). */
  readonly loadedOnly: boolean;
}

export type ScanTime = { readonly ok: true; readonly span: ScanTimeSpan } | { readonly ok: false; readonly gap: ScanTimeGap };

/** A scan's recording dates from its point times, or why there are none. `nowMs`: the current time, Unix milliseconds. */
export function readScanTime(layer: TimedLayer, nowMs = Date.now()): ScanTime {
  const t = layer.gpsTime;
  if (!t || t.length === 0) return { ok: false, gap: 'none' };
  const type = layer.metadata?.gpsTimeType;
  if (type === 'week') return { ok: false, gap: 'week' };
  if (type !== 'adjusted-standard') return { ok: false, gap: 'undeclared' };
  const flags = layer.attributeInvalid;
  const usable = (i: number): boolean => {
    const v = t[i]!;
    return Number.isFinite(v) && v !== 0 && !(flags && (flags[i]! & ATTR_TIME_INVALID));
  };
  let count = 0;
  for (let i = 0; i < t.length; i++) if (usable(i)) count++;
  if (count === 0) return { ok: false, gap: 'empty' };
  const step = Math.ceil(count / SAMPLE_CAP);
  const sample = new Float64Array(Math.ceil(count / step));
  for (let i = 0, seen = 0, n = 0; i < t.length && n < sample.length; i++) {
    if (!usable(i)) continue;
    if (seen++ % step === 0) sample[n++] = t[i]!;
  }
  sample.sort();
  // Nearest ranks, rounded outward: one value or a few give their own bounds.
  const lo = sample[Math.floor(0.001 * (sample.length - 1))]!, hi = sample[Math.ceil(0.999 * (sample.length - 1))]!;
  if (lo >= 0 && hi <= WEEK_S) return { ok: false, gap: 'week-like' };
  if (lo < -ADJUSTED_STANDARD_OFFSET_S || hi > latestS(nowMs)) return { ok: false, gap: 'out-of-range' };
  const mid = (sample.length - 1) / 2;
  const medianS = (sample[Math.floor(mid)]! + sample[Math.ceil(mid)]!) / 2;
  const loadedOnly = isStreamedCloud(layer) || layer.metadata?.truncation !== undefined;
  return { ok: true, span: { firstDay: adjustedStandardToUtcDay(lo), lastDay: adjustedStandardToUtcDay(hi), medianS, loadedOnly } };
}

/**
 * The order check over a Before/After pair. `in-order`: the Before median is
 * earlier; `same-time`: the medians are equal; `reversed`: the Before median
 * is later; `not-checked`: a scan gives no date.
 */
export interface AcquisitionOrder {
  readonly status: 'in-order' | 'same-time' | 'reversed' | 'not-checked';
  readonly before: ScanTime;
  readonly after: ScanTime;
}

export function acquisitionOrder(before: TimedLayer, after: TimedLayer): AcquisitionOrder {
  const b = readScanTime(before), a = readScanTime(after);
  if (!b.ok || !a.ok) return { status: 'not-checked', before: b, after: a };
  const d = b.span.medianS - a.span.medianS;
  return { status: d > 0 ? 'reversed' : d === 0 ? 'same-time' : 'in-order', before: b, after: a };
}

/** "2023-02-14" or "2023-02-14 to 2023-02-16". */
export const spanDays = (s: ScanTimeSpan): string => (s.firstDay === s.lastDay ? s.firstDay : `${s.firstDay} to ${s.lastDay}`);

const GAP_TEXT: Record<ScanTimeGap, string> = {
  none: 'has no GPS time',
  week: 'stores GPS week time, which carries no date',
  undeclared: 'does not declare how its GPS time is stored',
  empty: 'has no valid GPS time',
  'week-like': 'holds times that read as GPS week time, which carries no date',
  'out-of-range': 'holds GPS times that give dates before 1980 or after today',
};

/** The warning shown when the Before scan was recorded after the After scan. */
export const SURVEY_ORDER_REVERSED_TEXT =
  'Survey order: the before scan was recorded after the after scan, so gains and losses are reversed relative to the survey dates. Swap Before and After to compare in date order.';

/** Why the order was not checked, as one clause, or null when it was. */
export function surveyOrderGapText(o: AcquisitionOrder): string | null {
  const parts = ([['before', o.before], ['after', o.after]] as const).flatMap(([side, s]) => (s.ok ? [] : [`the ${side} scan ${GAP_TEXT[s.gap]}`]));
  return parts.length === 0 ? null : parts.join('; ');
}

/** The Compare result lines: each scan's recording dates, then the warning or why the order was not checked. */
export function acquisitionOrderLines(o: AcquisitionOrder): string[] {
  const dated = ([['Before', o.before], ['After', o.after]] as const).flatMap(([side, s]) =>
    s.ok ? [`${side} scan recorded ${spanDays(s.span)} UTC (from the GPS time of ${s.span.loadedOnly ? 'the loaded points' : 'its points'}).`] : []);
  const gap = surveyOrderGapText(o);
  return [...dated, ...(o.status === 'reversed' ? [SURVEY_ORDER_REVERSED_TEXT] : []), ...(gap ? [`Survey order not checked: ${gap}.`] : [])];
}

/** The check as difference-metadata lines. */
export function acquisitionOrderMetadata(o: AcquisitionOrder): string[] {
  const dated = ([['Before', o.before], ['After', o.after]] as const).flatMap(([side, s]) =>
    s.ok ? [`${side} scan recorded: ${spanDays(s.span)} UTC, from the GPS time of ${s.span.loadedOnly ? 'the loaded points' : 'its points'} (0.1% to 99.9% quantiles)`] : []);
  const order = {
    'in-order': 'checked, the before scan was recorded first',
    'same-time': 'checked, both scans have the same median point time',
    reversed: 'reversed, the before scan was recorded after the after scan, so gains and losses are reversed relative to the survey dates',
    'not-checked': `not checked, ${surveyOrderGapText(o) ?? ''}`,
  }[o.status];
  return [...dated, `Survey order: ${order}`];
}
