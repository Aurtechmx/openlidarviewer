/**
 * surfaceFromRaster.ts
 *
 * THE one raster→grid constructor for the delivered DTM surface. Both the
 * live pipeline (`analyseContours.computeTerrainCore`) and the hold-out
 * validation (`holdoutRmse.holdoutValidateDtm`) build their surface through
 * this function, so the surface the validation measures is constructed with
 * the SAME despike pass, the SAME extrapolation guard, and the SAME unit
 * parameters as the surface the user receives.
 *
 * Before v0.4.5 the hold-out path skipped the despike and the extrapolation
 * guard and dropped the horizontal-unit scale, so hold-out
 * validation built a different surface than the live one and the confidence
 * calibration was fit on mismatched data. Centralising the construction here
 * makes that divergence structurally impossible.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic.
 */

import type { DemRaster } from './rasterizeDtm';
import { buildDtmGrid, type DtmGrid } from './cellConfidence';
import { removeSpikes } from './despike';

/** Void-fill method every production surface is built with (provenance). */
export const LIVE_INTERPOLATION = 'geodesic' as const;

/**
 * Extrapolation guard every production surface is built with: one-sided
 * (extrapolated) fills are demoted toward dashed/gap so surface supported
 * from a single direction can't read as confident.
 */
export const LIVE_EXTRAPOLATION_GUARD = { radiusCells: 8, penalty: 0.5 } as const;

/**
 * Data-footprint radius, in cells, every production surface is built with: a
 * cell over which an empty disc of this radius fits, and which no data
 * encloses, is left as no data rather than filled (see `coverageFootprint.ts`).
 * The same reach as the extrapolation guard, so gaps up to twice it across are
 * bridged and the data edge is never grown outward.
 */
export const LIVE_COVERAGE_RADIUS_CELLS = 8;

/**
 * Blunder-only despike thresholds (6σ MAD, ≥ 30 cm absolute) — conservative so
 * legitimate small features in flat terrain are kept; only gross outliers go.
 */
export const LIVE_DESPIKE = { madThreshold: 6, minDeviationM: 0.3 } as const;

export interface SurfaceFromRasterParams {
  /** Horizontal CRS, passed through to the grid. */
  readonly crs?: string | null;
  /** Declared local frame name when `crs` is null, passed through to the grid. */
  readonly localFrameName?: string | null;
  /** Numeric EPSG codes from the resolver, passed through to the grid. */
  readonly horizontalEpsg?: number | null;
  readonly verticalEpsg?: number | null;
  /** Vertical datum, passed through to the grid. */
  readonly verticalDatum?: string | null;
  /** True when the horizontal frame is geographic (degree cells). */
  readonly isGeographic?: boolean;
  /**
   * WORLD grid-centre latitude (degrees) for the geographic cos φ E–W scale.
   * The raster's own origin is render-recentred (≈ 0), so only the caller —
   * who knows the cloud's world origin — can supply the real latitude.
   * Null / omitted falls back to the raster-origin estimate (correct only
   * for un-recentred grids).
   */
  readonly latitudeDeg?: number | null;
  /** Metres per source horizontal unit (~0.3048 for feet). Default 1. */
  readonly horizontalUnitToMetres?: number;
  /** Metres per source vertical unit (~0.3048 for feet); scales the roughness
   *  slope's rise to metres. Default 1. */
  readonly verticalUnitToMetres?: number;
  /** Density (returns/cell) earning full confidence; default = scene median. */
  readonly targetCount?: number;
  /**
   * Run the blunder-only despike pass before building the surface. Default
   * `true` (the historical behaviour). Set `false` when the ground returns are
   * an AUTHORITATIVE classification the caller trusts (see
   * `analyseContours` `trustGroundClassification`): the despike's 6σ-MAD test
   * misreads legitimately-steep survey ground — escarpment and ridge nodes —
   * as spikes and void-fills them, so trusting the classification means keeping
   * every measured ground cell exactly as delivered.
   */
  readonly despike?: boolean;
  /**
   * Void-fill method. Default {@link LIVE_INTERPOLATION}. Only the DEM
   * sensitivity ensemble (demSensitivity.ts, member 3) sets another value.
   */
  readonly interpolation?: 'idw' | 'geodesic';
  /** Search-step ceiling of the geodesic pass; see {@link CellConfidenceParams}. */
  readonly geodesicNodeBudget?: number;
}

export interface SurfaceFromRasterResult {
  /** The finished grid (despiked raster → geodesic fill → guarded confidence). */
  readonly dtm: DtmGrid;
  /** The raster the grid was built from (despiked copy, or the input as-is). */
  readonly raster: DemRaster;
  /** Outlier cells actually removed (0 when none, or when the cap engaged). */
  readonly despikedCellCount: number;
  /**
   * Outlier cells flagged but LEFT IN PLACE because they exceeded the 2 %
   * safety cap — that much "spike" is noise, and removing it would distort
   * the surface. 0 when the despike applied (or found nothing).
   */
  readonly cappedOutlierCount: number;
}

/**
 * Build the delivered DTM grid from a rasterised DEM: blunder-only despike
 * (with the 2 % safety cap), then `buildDtmGrid` with the production
 * interpolation + extrapolation guard + data footprint + unit parameters. Identical inputs ⇒
 * identical surface, wherever it is called from.
 */
export function buildSurfaceFromRaster(
  raster: DemRaster,
  params: SurfaceFromRasterParams = {},
): SurfaceFromRasterResult {
  // DTM hardening — drop blunder cells (a lone ground return far from its
  // neighbours) so they don't warp the surface; the builder re-fills them by
  // interpolation. Real outliers only — smooth terrain loses nothing.
  let workingRaster = raster;
  let despikedCellCount = 0;
  let cappedOutlierCount = 0;
  // Skip the despike entirely when the caller trusts an authoritative ground
  // classification — steep survey ground must not be void-filled as a "spike".
  if (params.despike !== false) {
    const hadData0 = new Uint8Array(raster.counts.length);
    let measuredCellCount = 0;
    for (let i = 0; i < hadData0.length; i++) {
      if (raster.counts[i] > 0) { hadData0[i] = 1; measuredCellCount++; }
    }
    // `raster.z` is in native source vertical units and LIVE_DESPIKE's floor is
    // metres, so the factor has to travel with it — otherwise 30 cm reads as
    // 30 source units and a foot-vertical scan loses real sub-30 cm features.
    const despiked = removeSpikes(raster.z, hadData0, raster.cols, raster.rows, {
      ...LIVE_DESPIKE,
      verticalUnitToMetres: params.verticalUnitToMetres,
    });
    // Safety cap: if "outliers" exceed 2% of measured cells the data is noisy,
    // not spiky — removing that much would distort the surface, so leave it.
    const removalCap = Math.max(4, Math.ceil(measuredCellCount * 0.02));
    if (despiked.removed > 0 && despiked.removed <= removalCap) {
      const counts2 = raster.counts.slice();
      let filled = 0;
      for (let i = 0; i < counts2.length; i++) {
        if (despiked.hadData[i] === 0) counts2[i] = 0;
        if (counts2[i] > 0) filled++;
      }
      workingRaster = { ...raster, z: despiked.z, counts: counts2, filledCellCount: filled };
      despikedCellCount = despiked.removed;
    } else if (despiked.removed > removalCap) {
      cappedOutlierCount = despiked.removed;
    }
  }

  const dtm = buildDtmGrid(workingRaster, {
    crs: params.crs,
    localFrameName: params.localFrameName,
    horizontalEpsg: params.horizontalEpsg,
    verticalDatum: params.verticalDatum,
    verticalEpsg: params.verticalEpsg,
    targetCount: params.targetCount,
    isGeographic: params.isGeographic,
    latitudeDeg: params.latitudeDeg,
    horizontalUnitToMetres: params.horizontalUnitToMetres,
    verticalUnitToMetres: params.verticalUnitToMetres,
    interpolation: params.interpolation ?? LIVE_INTERPOLATION,
    ...(params.geodesicNodeBudget !== undefined ? { geodesicNodeBudget: params.geodesicNodeBudget } : {}),
    extrapolationGuard: LIVE_EXTRAPOLATION_GUARD,
    coverageRadiusCells: LIVE_COVERAGE_RADIUS_CELLS,
  });

  return { dtm, raster: workingRaster, despikedCellCount, cappedOutlierCount };
}
