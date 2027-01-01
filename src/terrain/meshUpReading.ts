/**
 * meshUpReading.ts: which stored axis of a PLY or OBJ with no coordinate system
 * is up, read from its points.
 *
 * Neither format states an up axis. Programs that register walked and indoor
 * scans mostly write Z up; modelling and phone programs mostly write Y up. Two
 * readings of the points are used, and only a clear one counts:
 *
 * - Level surfaces. Floors, ceilings and flat ground put many points at a few
 *   heights, however the scan is turned about the vertical. The share of points
 *   in the four fullest of the height bins is compared between Y and Z. X is
 *   never up and is the control: a trunk, a pole or a column has as many points
 *   at a few X values as at a few Y values, and neither is a level surface.
 * - Ground. The axis whose lowest surface is a wide, flat, single sheet
 *   (`upAxisScores`), or else the axis along which the scan is thin, as open
 *   ground is. This settles sloped terrain and objects on a base.
 *
 * When neither is clear, or the two disagree, the result is null and the layer
 * keeps the app's rule for the format. A flat wall on its own has the same
 * layout as flat ground, so it reads as ground. Pure: no DOM, no three.js.
 */

import type { CloudMetadata } from '../model/PointCloud';
import { upAxisScores } from './scanShape';

/** Points read at most. */
const MAX_SAMPLES = 60_000;
/** Too few points to read a layout from. */
const MIN_POINTS = 200;
/** Height bins across the smallest extent of the scan. */
const BINS = 40;
/** The share of points the fullest bins must hold, and by what factor over both other axes. */
const LEVEL_SHARE = 0.18;
const LEVEL_RATIO = 1.5;
/** The ground score that counts, and its lead over the other axis. */
const GROUND_SCORE = 0.6;
const GROUND_LEAD = 0.5;
/** Open ground: the height extent is at most this share of both other extents. */
const THIN = 0.4;

/** Share of `values` in the four fullest bins of `width`. */
function levelShare(values: Float64Array, width: number): number {
  const counts = new Map<number, number>();
  for (const v of values) {
    const bin = Math.floor(v / width);
    counts.set(bin, (counts.get(bin) ?? 0) + 1);
  }
  const top = [...counts.values()].sort((a, b) => b - a).slice(0, 4);
  return top.reduce((sum, c) => sum + c, 0) / values.length;
}

/** The up axis the points show, or null when they do not show one clearly. */
export function readMeshUp(positions: Float32Array): 'y' | 'z' | null {
  const n = Math.floor(positions.length / 3);
  if (n < MIN_POINTS) return null;
  const stride = Math.max(1, Math.floor(n / MAX_SAMPLES));
  const axes = [0, 1, 2].map((axis) => {
    const sorted = new Float64Array(Math.ceil(n / stride));
    let k = 0;
    for (let i = 0; i < n; i += stride) {
      const v = positions[i * 3 + axis];
      if (Number.isFinite(v)) sorted[k++] = v;
    }
    const values = sorted.subarray(0, k).sort();
    // The outer 1% at each end is left out, so a stray point does not set the extent.
    const low = values[Math.floor(k * 0.01)] ?? 0;
    const high = values[Math.min(k - 1, Math.floor(k * 0.99))] ?? 0;
    return { values: values.map((v) => v - low), extent: high - low };
  });
  if (axes.some((a) => a.values.length < MIN_POINTS)) return null;
  const smallest = Math.min(...axes.map((a) => a.extent).filter((e) => e > 0));
  if (!Number.isFinite(smallest)) return null;
  const [x, y, z] = axes.map((a) => levelShare(a.values, smallest / BINS));
  const level = z >= LEVEL_SHARE && z >= LEVEL_RATIO * Math.max(x, y) ? 'z' : y >= LEVEL_SHARE && y >= LEVEL_RATIO * Math.max(x, z) ? 'y' : null;
  const [, sy, sz] = upAxisScores(positions, n, stride, 64);
  const [ex, ey, ez] = axes.map((a) => a.extent);
  const thin = ez <= THIN * Math.min(ex, ey) ? 'z' : ey <= THIN * Math.min(ex, ez) ? 'y' : null;
  const ground = sz >= GROUND_SCORE && sz >= sy + GROUND_LEAD ? 'z' : sy >= GROUND_SCORE && sy >= sz + GROUND_LEAD ? 'y' : thin;
  if (level && ground && level !== ground) return null;
  return level ?? ground;
}

/** `metadata` with the reading recorded; unchanged when there are too few points to read. */
export function withUpReading(positions: Float32Array, metadata: CloudMetadata | undefined): CloudMetadata | undefined {
  if (positions.length / 3 < MIN_POINTS) return metadata;
  return { ...metadata, upReading: readMeshUp(positions) ?? 'unclear' };
}
