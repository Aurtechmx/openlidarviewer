/**
 * terrainAccessPrepare.ts — the up-front preparation `runTerrainAccess` and
 * `prepareTerrainAccessPreview` both need before they diverge: refuse for
 * every precondition a route search or a traversability-map preview shares
 * (no DTM, an unresolved scale, an invalid profile or cost weights, a grid too large or
 * malformed, no measured cell, no eligible cell), then hand back the grid/features/
 * eligibility a caller can build either a search or a map from.
 *
 * Extracted so the two callers cannot silently drift on what counts as a
 * valid profile or an unresolved scale — see `terrainAccessPreview.ts`'s own
 * module doc for why the split exists in the first place.
 *
 * Pure: no DOM, no three.js, no I/O.
 */

import {
  terrainDtmToAccessGrid, type AboveGroundSurface, type HorizontalScale, type InterpolatedPolicy,
} from './dtmTerrainAccessGrid';
import {
  DEFAULT_COST_WEIGHTS,
  applyWidthClearance,
  invalidCostWeights,
  nodeEligibility,
  prepareTerrainAccessFeaturesSteps,
  type CostWeights,
  type NodeEligibility,
  type TerrainAccessFeatures,
} from './traversabilityCost';
import {
  assertTerrainAccessGrid, validateProfile, type TerrainAccessGrid, type TerrainAccessProfile,
} from './terrainAccessTypes';
import { topBlockReasonSentence } from './terrainAccessExplain';
import type { SimulationCoverage, SimulationInputBasis } from '../simulationInputBasis';
import type { TerrainAccessRefusal } from './terrainAccessRunner';
import type { DtmGrid } from '../../terrain/ground/cellConfidence';
import { runSteps, type Steps } from '../simulationSteps';

/**
 * The one sentence for an above-ground obstruction limit that cannot be
 * evaluated: shown beside the disabled form control and at the head of the
 * refusal a restored or programmatic profile gets, so both say the same thing.
 */
export const ABOVE_GROUND_UNAVAILABLE = 'Above-ground evidence unavailable; this constraint cannot be evaluated.';

/** What a run or a preview needs in common, before either search or eligibility differ. */
export interface TerrainAccessPrepareParams {
  readonly interpolated: InterpolatedPolicy;
  readonly maxCells: number;
  readonly withheldExcluded: boolean | null;
  /** The input coverage to state when the terrain run analysed less than its grid says (a sample or a drawn area). */
  readonly inputCoverage?: SimulationCoverage;
  /** Above-ground surface, when available; optional per §12.4, and checked for alignment. */
  readonly dsm?: AboveGroundSurface | null;
  /** Region-of-interest mask, when the caller has declared one. */
  readonly roi?: Uint8Array | null;
  readonly weights?: CostWeights;
}

/** Everything a completed preparation hands to the run or the preview. */
export interface TerrainAccessPrepared {
  readonly ok: true;
  readonly grid: TerrainAccessGrid;
  readonly features: TerrainAccessFeatures;
  readonly eligibility: NodeEligibility;
  readonly basis: SimulationInputBasis;
  readonly gridWarnings: readonly string[];
  readonly weights: CostWeights;
}

/**
 * Run every shared precondition check, in the fixed order both
 * `runTerrainAccess` and `prepareTerrainAccessPreview` document, and build
 * the grid/features/eligibility a search or a traversability map needs.
 */
export function prepareTerrainAccessRun(...args: Parameters<typeof prepareTerrainAccessRunSteps>): TerrainAccessPrepared | TerrainAccessRefusal {
  return runSteps(prepareTerrainAccessRunSteps(...args));
}

/** {@link prepareTerrainAccessRun} in bounded steps. */
export function* prepareTerrainAccessRunSteps(
  dtm: DtmGrid | null,
  scale: HorizontalScale,
  profile: TerrainAccessProfile,
  params: TerrainAccessPrepareParams,
): Steps<TerrainAccessPrepared | TerrainAccessRefusal> {
  if (!dtm) {
    return {
      ok: false, code: 'NO_DTM',
      reason: 'No terrain surface is available. Run terrain analysis on a loaded scan first.',
    };
  }

  if (!scale.resolved) {
    return {
      ok: false, code: 'UNITS_UNRESOLVED',
      reason: 'The horizontal scale is unresolved, so longitudinal grade, cross slope and step '
        + 'height cannot be interpreted safely. Assign a CRS that resolves the horizontal scale.',
    };
  }
  if (scale.isGeographic && !Number.isFinite(scale.latitudeDeg ?? Number.NaN)) {
    return {
      ok: false, code: 'UNITS_UNRESOLVED',
      reason: 'The terrain is in geographic degrees and its latitude is unknown, so the '
        + 'east–west length of a cell cannot be derived. Assign a CRS that resolves the latitude.',
    };
  }
  const verticalUnitToMetres = dtm.verticalUnitToMetres;
  if (verticalUnitToMetres == null || !(verticalUnitToMetres > 0) || !Number.isFinite(verticalUnitToMetres)) {
    return {
      ok: false, code: 'UNITS_UNRESOLVED',
      reason: 'The vertical unit is unresolved, so an elevation difference cannot be interpreted '
        + 'in metres and grade/step constraints cannot be interpreted safely.',
    };
  }

  const profileProblems = validateProfile(profile);
  if (profileProblems.length > 0) {
    const problemList = profileProblems.map((p) => `${p.field} ${p.reason}`).join('; ');
    return {
      ok: false, code: 'INVALID_PROFILE',
      reason: `The mobility profile is not usable: ${problemList}.`,
    };
  }

  const weights = params.weights ?? DEFAULT_COST_WEIGHTS;
  const badWeights = invalidCostWeights(weights);
  if (badWeights.length > 0) {
    return {
      ok: false, code: 'INVALID_WEIGHTS',
      reason: `The cost weights are not usable: ${badWeights.join(', ')}. `
        + 'Every weight must be a finite number of 0 or more.',
    };
  }

  const cells = dtm.cols * dtm.rows;
  if (cells > params.maxCells) {
    return {
      ok: false, code: 'TOO_LARGE',
      reason: `The terrain grid holds ${cells} cells, above the ${params.maxCells} this run allows. `
        + 'Analyse a smaller extent or a coarser cell size.',
    };
  }

  if (!(Number.isInteger(dtm.cols) && Number.isInteger(dtm.rows) && dtm.cols > 0 && dtm.rows > 0)
    || !(Number.isFinite(dtm.cellSizeM) && dtm.cellSizeM > 0)) {
    return {
      ok: false, code: 'INVALID_GRID',
      reason: `The terrain grid is not usable: it is ${dtm.cols} × ${dtm.rows} cells of ${dtm.cellSizeM} units. `
        + 'A run needs a positive whole number of columns and rows and a finite cell size above 0. Re-run terrain analysis.',
    };
  }

  const built = terrainDtmToAccessGrid(dtm, scale, {
    interpolated: params.interpolated,
    withheldExcluded: params.withheldExcluded,
    coverage: params.inputCoverage,
    dsm: params.dsm,
    roi: params.roi,
  });
  if (!built.ok) return built;
  const { grid, basis, warnings: gridWarnings } = built;
  try {
    // The contract every module below reads: dimensions and arrays agree, and
    // the metric cell lengths are finite and positive.
    assertTerrainAccessGrid(grid);
  } catch (err) {
    return {
      ok: false, code: 'INVALID_GRID',
      reason: `The terrain grid is not usable: ${err instanceof Error ? err.message : String(err)}. Re-run terrain analysis.`,
    };
  }

  // An obstruction limit with no above-ground layer would leave every cell
  // 'not-evaluated', which eligibility does not block: the run would carry the
  // limit in its parameters while never applying it. Refuse instead.
  if (profile.obstacleHeightThreshold != null && grid.heightAboveGround == null) {
    return {
      ok: false, code: 'OBSTRUCTION_EVIDENCE_UNAVAILABLE',
      reason: `${ABOVE_GROUND_UNAVAILABLE} The profile sets an above-ground obstruction limit of `
        + `${profile.obstacleHeightThreshold} m, but no aligned above-ground surface is available for this terrain. `
        + 'Turn the obstruction limit off to run without it.',
    };
  }

  if (basis.readableCells === 0) {
    return {
      ok: false, code: 'INSUFFICIENT_EVIDENCE',
      reason: params.interpolated === 'block'
        ? 'No cell carries a measured elevation. Allow interpolated cells, or analyse terrain with more ground returns.'
        : 'No cell in the terrain grid carries an elevation.',
    };
  }

  yield;
  const features = yield* prepareTerrainAccessFeaturesSteps(grid, profile);
  yield;
  const eligibilityBeforeWidth = nodeEligibility(grid, features, profile);
  yield;
  const eligibility = applyWidthClearance(grid, eligibilityBeforeWidth, profile);
  yield;

  let eligibleCount = 0;
  for (const b of eligibility.blocked) if (b === 0) eligibleCount++;
  if (eligibleCount === 0 && eligibilityBeforeWidth.blocked.some((b) => b === 0)) {
    // Cells exist that the declared limits accept, but the footprint fits on
    // none of them: say so, rather than reporting the map as supported.
    const widthM = profile.vehicleWidth;
    return {
      ok: false, code: 'INSUFFICIENT_EVIDENCE',
      reason: `The declared vehicle width (${widthM} m) fits nowhere on the supported terrain: every cell the `
        + `profile's limits accept is closer than half that width (${widthM / 2} m) to unsupported terrain `
        + 'or the survey edge. Declare a narrower vehicle, or analyse a wider extent.',
    };
  }
  if (eligibleCount === 0) {
    const top = topBlockReasonSentence(eligibility, profile);
    return {
      ok: false, code: 'INSUFFICIENT_EVIDENCE',
      reason: 'No cell in the terrain grid is eligible under the declared mobility profile. '
        + (top ? `${top} ` : '')
        + 'Relax the profile\'s limits, or analyse terrain with better support.',
    };
  }

  return { ok: true, grid, features, eligibility, basis, gridWarnings, weights };
}
