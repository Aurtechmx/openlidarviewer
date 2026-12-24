/**
 * classificationFilter.ts
 *
 * Drop already-classified non-ground returns (vegetation, buildings, noise)
 * before the ground filter runs, so the bare-earth DTM — and the contours
 * built from it — never anchor to canopy or rooftops. This honours the
 * classification a survey already carries (or that the user has assigned with
 * the lasso editor) instead of trusting the algorithm blind; SMRF then refines
 * the remainder.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic.
 */

import type { TerrainPoint } from '../TerrainContracts';

/**
 * ASPRS classes removed before ground filtering by default:
 *   3 low vegetation · 4 medium vegetation · 5 high vegetation
 *   6 building
 *   7 low noise · 18 high noise
 * Everything else — including 0/1 unclassified, 2 ground and 9 water — is kept
 * for SMRF to decide. (255 is the "no class channel" sentinel; never excluded.)
 */
export const NON_GROUND_CLASSES: readonly number[] = [3, 4, 5, 6, 7, 18];

/** ASPRS noise classes: 7 low noise, 18 high noise. */
export const NOISE_CLASSES: readonly number[] = [7, 18];

/** ASPRS high noise. */
export const HIGH_NOISE_CLASS = 18;

/** The code the terrain gather gives a point whose source has no class channel. */
export const NO_CLASS_CODE = 255;

/** True for an ASPRS noise class (7 or 18). */
export function isNoiseClass(code: number): boolean {
  return code === 7 || code === 18;
}

/**
 * The classification channel when it lines up with `pointCount`, otherwise
 * undefined. A missing or misaligned channel excludes nothing, so an
 * unclassified file is read exactly as before.
 */
export function alignedClasses(
  classification: ArrayLike<number> | null | undefined,
  pointCount: number,
): ArrayLike<number> | undefined {
  return classification != null && classification.length === pointCount ? classification : undefined;
}

/** The report clause for noise points left out, or '' when there were none. */
export function noiseExcludedClause(count: number | undefined): string {
  if (!count || count <= 0) return '';
  return `${count.toLocaleString('en-US')} noise points (classes 7, 18) excluded`;
}

export interface ClassificationFilterResult {
  /** The kept points (a new array; input is not mutated). */
  readonly points: TerrainPoint[];
  /** How many points were dropped. */
  readonly excludedCount: number;
  /** Count dropped per ASPRS class, for an honest summary. */
  readonly byClass: Readonly<Record<number, number>>;
}

/**
 * Keep every point whose classification is NOT in `excluded`. When no
 * classification is supplied, or it is not index-aligned with `points`,
 * everything is kept (the caller's behaviour is unchanged).
 */
export function excludeNonGroundClasses(
  points: ReadonlyArray<TerrainPoint>,
  classification: ReadonlyArray<number> | Uint8Array | null | undefined,
  excluded: ReadonlyArray<number> = NON_GROUND_CLASSES,
): ClassificationFilterResult {
  // Two different absences. No classification at all is the valid
  // unclassified path and keeps every point. A classification that IS
  // supplied but does not cover the cloud is corrupt or misaligned, and used
  // to take the same branch: 999,999 codes on 1,000,000 points silently kept
  // vegetation and buildings in the ground candidate set. rasterizeDtm
  // already refuses a mask of the wrong length; the filter that feeds it
  // must not be laxer.
  if (classification != null && classification.length !== points.length) {
    throw new RangeError(
      `excludeNonGroundClasses: ${classification.length} classification codes for ` +
        `${points.length} points: length mismatch.`,
    );
  }
  if (classification == null || excluded.length === 0) {
    return { points: points.slice(), excludedCount: 0, byClass: {} };
  }
  const drop = new Set(excluded);
  const kept: TerrainPoint[] = [];
  const byClass: Record<number, number> = {};
  let excludedCount = 0;
  for (let i = 0; i < points.length; i++) {
    const c = classification[i];
    if (drop.has(c)) {
      excludedCount++;
      byClass[c] = (byClass[c] ?? 0) + 1;
    } else {
      kept.push(points[i]);
    }
  }
  return { points: kept, excludedCount, byClass };
}
