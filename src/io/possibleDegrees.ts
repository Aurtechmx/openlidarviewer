/**
 * possibleDegrees.ts: whether x and y with no stated system can be degrees.
 *
 * Longitude and latitude written with 3 decimals are rounded to about 111 m.
 * A source that states no coordinate system and no unit does not say what its
 * axes are, so when every x and y lies in the range of degrees and at least
 * one is finer than 0.001, a writer keeps 7 decimals. Nothing is claimed: no
 * CRS, unit or axis name follows from this test.
 *
 * Pure: no DOM, no I/O.
 */

/** Relative spacing of a 32-bit value: a coordinate can differ from its source by this much of the extent. */
const FLOAT32_SPACING = 1.2e-7;

/** The formats that carry a survey's own coordinates with no system: a mesh or an instrument scan is in lengths. */
const SURVEY_FORMATS: ReadonlySet<string> = new Set(['xyz', 'csv', 'las', 'laz', 'copc']);

/** Whether a file of this format can hold longitude and latitude without saying so. */
export const mayHoldDegrees = (sourceFormat: string): boolean => SURVEY_FORMATS.has(sourceFormat);

/** True when all `n` finite points fit longitude and latitude and 0.001 would round one of them. `at` fills `out` with x and y. */
export function canBeDegrees(n: number, at: (i: number, out: number[]) => void): boolean {
  const p = [0, 0, 0];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    at(i, p);
    const x = p[0]!, y = p[1]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < -180 || x > 360 || y < -90 || y > 90) return false;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (minX > maxX) return false;
  // A value stored in 32 bits is a little off its source: that is not a finer value.
  const slack = 1e-6 + Math.max(maxX - minX, maxY - minY) * FLOAT32_SPACING;
  const finer = (v: number): boolean => Math.abs(v - Math.round(v * 1000) / 1000) > slack;
  for (let i = 0; i < n; i++) {
    at(i, p);
    if (finer(p[0]!) || finer(p[1]!)) return true;
  }
  return false;
}
