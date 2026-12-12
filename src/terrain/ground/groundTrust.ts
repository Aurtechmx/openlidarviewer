/**
 * groundTrust.ts: whether a run builds its surface from the source's own
 * class-2 points or from the ground filter. Pure.
 */

import type { TerrainPoint } from '../TerrainContracts';
import { ASPRS_GROUND_CLASS } from './liveDtmConstants';
import { NON_GROUND_CLASSES } from './classificationFilter';

/**
 * Minimum class-2 points for AUTO trust to engage: enough to hold-out
 * cross-validate (which needs ≥ 4 ground returns to split). Below this the
 * classification is too sparse to be the authoritative surface, so the SMRF
 * path runs. `trustGroundClassification: true` bypasses this floor.
 */
const AUTO_TRUST_MIN_GROUND_POINTS = 4;

/** Resolved trust decision + the class-2 ground point set it will use. */
interface GroundTrustDecision {
  /** True when the DTM should be built from the class-2 set, skipping SMRF. */
  readonly trust: boolean;
  /** The ASPRS class-2 (ground) points, index-selected from the input. */
  readonly groundPoints: TerrainPoint[];
  /** True when trust was explicitly requested but no class-2 points exist. */
  readonly requestedButUnavailable: boolean;
}

/**
 * Decide whether to trust an existing ground classification (see
 * `TerrainCoreParams.trustGroundClassification`) and, when so, select the
 * class-2 point set to rasterise the DTM from.
 *
 * `keptCandidateCount` is the number of points that survive
 * {@link excludeNonGroundClasses} (the 0/1/2/9 ground candidates). AUTO trust
 * requires EVERY candidate to be class-2, so a cloud with unclassified ground
 * stays on the SMRF path and nothing is silently dropped.
 */
export function resolveGroundTrust(
  points: ReadonlyArray<TerrainPoint>,
  classification: ReadonlyArray<number> | Uint8Array | undefined,
  keptCandidateCount: number,
  explicit: boolean | undefined,
): GroundTrustDecision {
  const aligned = classification != null && classification.length === points.length;
  const groundPoints: TerrainPoint[] = [];
  if (aligned) {
    for (let i = 0; i < points.length; i++) {
      if (classification![i] === ASPRS_GROUND_CLASS) groundPoints.push(points[i]);
    }
  }
  const class2Count = groundPoints.length;

  if (explicit === false) {
    return { trust: false, groundPoints: [], requestedButUnavailable: false };
  }
  if (explicit === true) {
    if (class2Count >= 1) return { trust: true, groundPoints, requestedButUnavailable: false };
    return { trust: false, groundPoints: [], requestedButUnavailable: true };
  }
  // AUTO: a class-2 set of sufficient size, and the classification is
  // authoritative (every ground candidate is class-2).
  const auto =
    class2Count >= AUTO_TRUST_MIN_GROUND_POINTS && class2Count === keptCandidateCount;
  return {
    trust: auto,
    groundPoints: auto ? groundPoints : [],
    requestedButUnavailable: false,
  };
}

/**
 * The AUTO trust rule of {@link resolveGroundTrust} read from the class codes
 * present: class 2 is present and every ground candidate (a code that
 * {@link excludeNonGroundClasses} keeps) is class 2. Before a run this is what
 * decides whether the run builds from class 2 or from the ground filter.
 */
export function classCodesAutoTrustGround(codes: ReadonlyArray<number>): boolean {
  return codes.includes(ASPRS_GROUND_CLASS)
    && codes.every((c) => c === ASPRS_GROUND_CLASS || NON_GROUND_CLASSES.includes(c));
}
