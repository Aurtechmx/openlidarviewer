/**
 * classLookupPlan.ts: which entries of the source's Classification Lookup a
 * LAS write carries.
 *
 * An entry says what one class number meant to the producer. It is written
 * only while it still describes every point the file holds under that number:
 *
 *   - with the source's codes unchanged (an export or clip of the file), every
 *     source entry is kept, including classes the clip left without points;
 *   - after a clear, a derive or a fill, entries are kept for the classes still
 *     present whose points all keep their producer code;
 *   - an entry is dropped when some of its source points are written with
 *     another number (a LAS 1.4 translation of class 8 or 12, a LAS 1.2 wrap),
 *     or when some points written under its number did not carry it in the
 *     source, since the description would then name points it never meant;
 *   - LAS 1.2 holds classes 0 to 31 only, so entries above 31 are dropped there.
 *
 * Every dropped entry that described points is reported as an event, which the
 * converter writes into the file's provenance. The other dropped entries are
 * returned as `unused`.
 *
 * Pure data. No DOM, no I/O.
 */

import type { ClassLookupEntry } from '../io/lasClassLookup';
import type { ConversionEvent } from './conversionEvents';

/** Highest class a legacy (LAS 1.2) record holds. */
const LEGACY_MAX_CLASS = 31;

export interface ClassLookupPlanInput {
  /** The source's lookup entries. */
  readonly entries: readonly ClassLookupEntry[] | null | undefined;
  /** Where the live codes came from (`PointCloud.classificationProvenance`). */
  readonly provenance: string | undefined;
  /** Producer codes kept by the first whole-scan replace, aligned with `live`. */
  readonly producer: Uint8Array | undefined;
  /** The live codes, before any translation for the target. */
  readonly live: Uint8Array | undefined;
  /** The codes handed to the writer, after any translation. */
  readonly written: Uint8Array | undefined;
  readonly count: number;
  readonly target: 'legacy' | 'extended';
}

export interface ClassLookupPlan {
  /** Entries to write, in source order. */
  readonly entries: readonly ClassLookupEntry[];
  /** One event per dropped entry that described points. */
  readonly events: readonly ConversionEvent[];
  /** The dropped entries that described no point of the file. */
  readonly unused: readonly ClassLookupEntry[];
}

const points = (n: number): string => `${n.toLocaleString('en-US')} point${n === 1 ? '' : 's'}`;

export function planClassLookup(input: ClassLookupPlanInput): ClassLookupPlan {
  const { entries, live, written, count, target } = input;
  if (!entries || entries.length === 0 || !live || !written) return { entries: [], events: [], unused: [] };
  const whole = input.provenance === 'source';
  const producer = !whole && (input.producer?.length ?? 0) >= count ? input.producer : undefined;
  const legacy = target === 'legacy';

  const present = new Uint32Array(256);
  /** Points written under a number they did not carry in the source. */
  const foreign = new Uint32Array(256);
  /** Source points of a class written under another number. */
  const moved = new Uint32Array(256);
  /** Source points of a class, whatever they are written as. */
  const sourced = new Uint32Array(256);
  for (let i = 0; i < count; i++) {
    const w = legacy ? written[i] & 0x1f : written[i];
    const p = whole || (producer !== undefined && producer[i] === live[i]) ? live[i] : -1;
    present[w]++;
    if (p !== w) foreign[w]++;
    if (p >= 0) {
      sourced[p]++;
      if (p !== w || (legacy && p > LEGACY_MAX_CLASS)) moved[p]++;
    }
  }

  const kept: ClassLookupEntry[] = [];
  const events: ConversionEvent[] = [];
  const unused: ClassLookupEntry[] = [];
  const drop = (e: ClassLookupEntry, affected: number, reason: string): void => {
    if (affected === 0) {
      unused.push(e);
      return;
    }
    events.push({
      id: `class-lookup-${e.code}-dropped`, kind: 'dropped', level: 'warn', points: affected, acknowledged: false,
      message: `The source describes class ${e.code} as "${e.description}". The description is not written: ${reason}.`,
    });
  };
  for (const e of entries) {
    const c = e.code;
    if (legacy && c > LEGACY_MAX_CLASS) {
      drop(e, sourced[c], 'LAS 1.2 holds classes 0 to 31 only');
    } else if (moved[c] > 0) {
      drop(e, moved[c], `${points(moved[c])} of source class ${c} ${moved[c] === 1 ? 'is' : 'are'} written with another class number`);
    } else if (foreign[c] > 0) {
      drop(e, foreign[c], `${points(foreign[c])} written as class ${c} did not carry that class in the source`);
    } else if (whole || present[c] > 0) {
      kept.push(e);
    } else {
      unused.push(e);
    }
  }
  return { entries: kept, events, unused };
}
