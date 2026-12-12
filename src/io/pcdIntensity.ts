/**
 * pcdIntensity.ts: the PCD intensity channel, as measured and as displayed.
 *
 * The viewer displays intensity from a Uint16 store. A 0 to 1 file is
 * rescaled ×65535 onto it (the documented contract), and any other file is
 * stored as raw values, rounded and clamped to 0 to 65535. When that store
 * changes a measured value (a 0 to 1 value scaled ×65535, a negative, a value
 * above 65535, or a fraction), the measured values are kept beside it in
 * `sourceIntensity`, and the counts are recorded for the export that cannot
 * write them.
 *
 * Pure: no DOM, no I/O.
 */

import type { SourceIntensityFacts } from './sourceSpectral';

/** The Uint16 display store, the validity of each sample, and the measurements the store does not hold. */
export interface PcdIntensityStore {
  readonly intensity: Uint16Array;
  /** 1 for a missing sample (a non-finite value), or undefined when every sample is present. */
  readonly invalid?: Uint8Array;
  /** The measured values, NaN where missing; only when the store changes one. */
  readonly sourceIntensity?: Float64Array;
  readonly facts?: SourceIntensityFacts;
}

/** Round and clamp a value into the 0–65535 Uint16 range. */
function clampU16(v: number): number {
  if (v < 0) return 0;
  if (v > 65535) return 65535;
  return Math.round(v);
}

/**
 * The shortest decimal that reads back as the same float32. A 4-byte float
 * field holds 0.1 as 0.100000001490116...; this gives 0.1, which a float32
 * reader takes to the same bits.
 */
export function shortestFloat32(v: number): number {
  if (!Number.isFinite(v) || Math.fround(v) !== v) return v;
  for (let p = 1; p <= 9; p++) {
    const t = Number(v.toPrecision(p));
    if (Math.fround(t) === v) return t;
  }
  return v;
}

/** PCDLoader's float32 intensity values, for a file whose field could not be read again. */
export function pcdLoaderIntensity(attr: { getX(i: number): number }, count: number): Float64Array {
  const out = new Float64Array(count);
  for (let i = 0; i < count; i++) out[i] = attr.getX(i);
  return out;
}

/**
 * Build the display store from intensity read at its declared `type` and
 * `size`. Missing samples take no part in choosing the range.
 *
 * `shiftNegative` (PTS): a range with negative values is shifted up by its
 * minimum so the display store starts at 0. The shift changes every stored
 * value, so the measured values are then always kept beside the store.
 */
export function pcdIntensityStore(
  measured: Float64Array,
  type: string,
  size: number,
  opts: { readonly shiftNegative?: boolean } = {},
): PcdIntensityStore {
  const n = measured.length;
  let maxI = 0;
  let minI = 0;
  for (let i = 0; i < n; i++) {
    const v = measured[i];
    if (!Number.isFinite(v)) continue;
    if (v > maxI) maxI = v;
    if (v < minI) minI = v;
  }
  const offset = opts.shiftNegative && minI < 0 ? -minI : 0;
  const range = maxI + offset;
  const scale = range > 0 && range <= 1 ? 65535 : 1;
  const intensity = new Uint16Array(n);
  let invalid: Uint8Array | undefined;
  let rounded = 0;
  let clamped = 0;
  for (let i = 0; i < n; i++) {
    const v = measured[i];
    if (!Number.isFinite(v)) {
      invalid ??= new Uint8Array(n);
      invalid[i] = 1;
      continue;
    }
    const scaled = (v + offset) * scale;
    const stored = clampU16(scaled);
    intensity[i] = stored;
    if (scaled < 0 || scaled > 65535) clamped++;
    else if (stored !== scaled) rounded++;
  }
  // A shifted or scaled store holds no measured value in the file's own
  // units, so the measurements are kept whenever the display shifts or scales
  // them, and whenever a raw value was rounded or clamped.
  if (scale === 1 && offset === 0 && rounded + clamped === 0) return { intensity, ...(invalid ? { invalid } : {}) };
  const tidy = type === 'F' && size === 4;
  const sourceIntensity = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const v = measured[i];
    sourceIntensity[i] = Number.isFinite(v) ? (tidy ? shortestFloat32(v) : v) : NaN;
  }
  return {
    intensity,
    ...(invalid ? { invalid } : {}),
    sourceIntensity,
    facts: { rounded, clamped, scale, ...(offset > 0 ? { offset } : {}) },
  };
}
