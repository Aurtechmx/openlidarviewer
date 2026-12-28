/**
 * possibleDegrees.ts: whether the values of x and y can be degrees.
 *
 * Longitude and latitude written with 3 decimals are rounded to about 111 m.
 * A source that states no coordinate system and no unit does not say what its
 * axes are, so when every x and y lies in the range of degrees and at least
 * one is finer than 0.001, a writer keeps 7 decimals. Nothing is claimed: no
 * CRS, unit or axis name follows from this test.
 *
 * A record can also give a geographic code where the code of a projected
 * system belongs. The code then says degrees, or names the base of a grid in
 * metres or feet, and only the values tell which.
 *
 * Pure: no DOM, no I/O.
 */

import type { PointCloud } from '../model/PointCloud';
import { checkSampleIndices } from './strideSample';

/** Relative spacing of a 32-bit value: a coordinate can differ from its source by this much of the extent. */
const FLOAT32_SPACING = 1.2e-7;

/** The formats that carry a survey's own coordinates with no system: a mesh or an instrument scan is in lengths. */
const SURVEY_FORMATS: ReadonlySet<string> = new Set(['xyz', 'csv', 'las', 'laz', 'copc']);

/** Whether a file of this format can hold longitude and latitude without saying so. */
export const mayHoldDegrees = (sourceFormat: string): boolean => SURVEY_FORMATS.has(sourceFormat);

const fitsLonLat = (x: number, y: number): boolean => x >= -180 && x <= 360 && y >= -90 && y <= 90;

/**
 * False when most points lie outside longitude and latitude; a few stray ones do not decide. `at` fills `out` with x and y.
 * It is asked for at most 4,096 points (`checkSampleIndices`).
 */
export function mostlyDegrees(n: number, at: (i: number, out: number[]) => void): boolean {
  const p = [0, 0, 0];
  let finite = 0;
  let fitting = 0;
  for (const i of checkSampleIndices(n)) {
    at(i, p);
    if (!Number.isFinite(p[0]!) || !Number.isFinite(p[1]!)) continue;
    finite++;
    if (fitsLonLat(p[0]!, p[1]!)) fitting++;
  }
  return fitting * 2 >= finite;
}

/** {@link mostlyDegrees} for the coordinates of a loaded scan. */
export function cloudFitsDegrees(cloud: Pick<PointCloud, 'pointCount' | 'worldXYZ'>): boolean {
  return mostlyDegrees(cloud.pointCount, (i, out) => { cloud.worldXYZ(i, out as [number, number, number]); });
}

/** What {@link streamFitsDegrees} reads of a stream. */
export interface StreamExtent {
  readonly renderOrigin?: readonly number[];
  /** Minimum, then maximum, about {@link renderOrigin}. */
  dataBounds?(): readonly number[] | null | undefined;
}

/** Whether the middle of a stream's extent lies in longitude and latitude; true when it states no extent. */
export function streamFitsDegrees(stream: StreamExtent): boolean {
  const b = stream.dataBounds?.();
  if (!b) return true;
  const [x, y] = [0, 1].map((i) => (b[i]! + b[i + 3]!) / 2 + (stream.renderOrigin?.[i] ?? 0));
  return !Number.isFinite(x) || !Number.isFinite(y) || fitsLonLat(x!, y!);
}

/** Whether the coordinates of the scan in view fit degrees; true with no scan. */
export function scanFitsDegrees(cloud: Parameters<typeof cloudFitsDegrees>[0] | null | undefined, stream: StreamExtent | null | undefined): boolean {
  return cloud ? cloudFitsDegrees(cloud) : !stream || streamFitsDegrees(stream);
}

/** True when all `n` finite points fit longitude and latitude and 0.001 would round one of them. `at` fills `out` with x and y. */
export function canBeDegrees(n: number, at: (i: number, out: number[]) => void): boolean {
  const p = [0, 0, 0];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    at(i, p);
    const x = p[0]!, y = p[1]!;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (!fitsLonLat(x, y)) return false;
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
