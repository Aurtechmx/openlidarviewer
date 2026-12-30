/**
 * compareEpochs.ts
 *
 * Produce two co-registered DTMs from two point clouds and compare them. The
 * pure terrain leaves (`classifyGroundSmrf` → `rasterizeDtm` → surface build)
 * are composed onto ONE shared grid — a common origin, cell size, and
 * dimensions spanning both clouds — so the difference is cell-for-cell
 * meaningful rather than a measurement of two different rasters. The honest
 * co-registration verdict (CRS / datum / origin) rides through `compareDtms`.
 *
 * Pure data: no DOM, no three.js, no I/O — so the whole two-epoch path is
 * unit-testable. The caller gathers each cloud's positions; the heatmap/wipe
 * visualisation of the result is a separate, browser-verified layer.
 *
 * Cost note: this boxes positions into points and runs two ground filters; it
 * is an on-demand action, not a per-frame path.
 */

import { classifyGroundSmrf } from '../ground/groundFilter';
import { rasterizeDtm } from '../ground/rasterizeDtm';
import { buildSurfaceFromRaster } from '../ground/surfaceFromRaster';
import { holdoutValidateDtm } from '../validate/holdoutRmse';
import { makeTrainOnlyReclassifier } from '../validate/trainOnlyReclassify';
// Tiny pure constant — the unit-aware cell floor must agree with the
// metres-per-degree scale the rest of the terrain pipeline uses.
import { METRES_PER_DEGREE, metresPerDegreeLatitude } from '../ground/horizontalScale';
import type { TerrainPoint } from '../TerrainContracts';
import { positionsSpacing } from './pointSpacing';
import { compareDtms, type CompareDtmsOptions, type EpochComparison, type EpochDtm } from './compareDtms';
import { isWithheld } from '../../science/withheldPolicy';
import { alignedClasses, isNoiseClass, noiseExcludedClause } from '../ground/classificationFilter';
import { horizontalSpanXY } from '../../render/measure/measureDerivations';
import {
  alignedFlags,
  describeWithheldRead,
  withheldReadCounts,
  type WithheldReadCounts,
} from '../../science/withheldCounts';

/** One epoch: its render-local xyz positions (z up) and declared CRS / datum. */
export interface EpochCloud {
  /** Interleaved x/y/z, length 3N, in render-local space (z is vertical). */
  readonly positions: Float32Array;
  /**
   * The cloud's world-space origin shift (positions are local = world − origin).
   * REQUIRED for a correct comparison: two clouds are recentered by their own
   * origins, so they are only comparable once both are returned to a common
   * world frame. Defaults to [0,0,0] for an already-world input.
   */
  readonly origin?: readonly [number, number, number];
  readonly crs?: string | null;
  readonly verticalDatum?: string | null;
  /** Declared vertical EPSG code; the datum check reads it before the label. */
  readonly verticalEpsg?: number | null;
  /** Set when the source gives no code and `verticalEpsg` was read from the name. */
  readonly verticalEpsgFromName?: boolean;
  /** The geoid model the source names, when it names one. */
  readonly verticalGeoid?: string;
  /**
   * True when the horizontal frame is geographic (degrees). The shared grid
   * lives in world SOURCE-CRS units, so the ~0.25 m cell floor must be
   * expressed in those units — a raw 0.25 on a degree grid is ≈ 28 km cells
   * (the same unit-blind floor the analysis runner had). Also threads into
   * the surface build so the confidence roughness slope reads degree cells
   * as metres-per-degree, not metres. Default false (projected).
   */
  readonly isGeographic?: boolean | null;
  /** Metres per source horizontal unit (~0.3048 for feet). Default 1. */
  readonly linearUnitToMetres?: number | null;
  /**
   * Metres per source VERTICAL unit, when the frame declares one of its own.
   *
   * Z had been scaled by the HORIZONTAL factor. On a compound frame — foot
   * heights over a metre grid, which GeoTIFF key 4099 and a VERT_CS UNIT both
   * express — that made the SMRF ground tolerances wrong by the ratio between
   * the two: the physical 0.5 m / 2.5 m limits were applied as 0.5 / 2.5 feet,
   * about 3.3x too tight, so the filter kept the wrong points as ground. The
   * differenced elevations were already scaled correctly downstream; this is
   * about which points the surfaces were built from in the first place.
   *
   * Null / omitted falls back to the horizontal factor, which is right for
   * every single-unit frame and keeps existing callers unchanged.
   */
  readonly verticalUnitToMetres?: number | null;
}

/** The shared grid spec both epochs are rasterised onto. */
interface SharedGrid {
  readonly originH1: number;
  readonly originH2: number;
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  /**
   * Cell of the ground filter's own minimum-surface grid: the extent rule
   * (~256 cells, 0.25 m floor), independent of the coarser support cell the
   * DTMs are rasterised on, so the spacing rule changes which cells are
   * compared, not which points are called ground.
   */
  readonly filterCellSizeM: number;
  /** Whether the plan extents of the two epochs meet. */
  readonly overlap: boolean;
}

/** The two co-registered DTMs plus the grid they share. */
export interface EpochDtms {
  /** Heights in `z` are above {@link zOrigin}, not absolute. */
  readonly before: EpochDtm;
  readonly after: EpochDtm;
  /** Add to a `z` of either grid for the absolute height, source vertical units. */
  readonly zOrigin: number;
  readonly cellSizeM: number;
  readonly cols: number;
  readonly rows: number;
  /**
   * Each epoch's hold-out RMSEz (m), the uniform σz of the propagated level of
   * detection. Present only when requested; null for an epoch whose hold-out
   * could not run (too few ground returns) or whose vertical unit is unknown.
   */
  readonly sigmaZ?: { readonly before: number | null; readonly after: number | null };
}

/** Options for {@link buildSharedEpochDtms}. */
export interface SharedEpochDtmOptions {
  /** Run a hold-out RMSEz pass per epoch (20 % split, seed 1) for the LoD. Default false. */
  readonly holdoutSigmaZ?: boolean;
}

const ZERO: readonly [number, number, number] = [0, 0, 0];

/** Smallest shared change-grid cell, in mean point spacings of the sparser epoch. */
export const CELL_SPACINGS = 2;

/**
 * One height origin for both epochs, source vertical units: the lower of the
 * two clouds' own. The same number is subtracted from both, so it cancels in
 * the difference. The lower one keeps every gridded height at least as large as
 * its loaded local value (which is above its own origin), so the rounding
 * `detectChange` allows for covers the loaded value's too.
 */
function sharedHeightOrigin(before: EpochCloud, after: EpochCloud): number {
  const z = Math.min(before.origin?.[2] ?? 0, after.origin?.[2] ?? 0);
  return Number.isFinite(z) ? z : 0;
}

/**
 * Box an interleaved xyz buffer into `TerrainPoint[]`: world x/y (local +
 * origin), z above `zOrigin`. The offset is formed in Float64 before the
 * Float32 rasters store a height, so a height keeps the precision it was
 * loaded with at any elevation.
 */
function boxPoints(positions: Float32Array, origin: readonly [number, number, number], zOrigin: number): TerrainPoint[] {
  const n = (positions.length / 3) | 0;
  const ox = origin[0];
  const oy = origin[1];
  const oz = origin[2] - zOrigin;
  const points: TerrainPoint[] = new Array(n);
  for (let i = 0; i < n; i++) {
    points[i] = { x: positions[i * 3] + ox, y: positions[i * 3 + 1] + oy, z: positions[i * 3 + 2] + oz };
  }
  return points;
}

/** World-frame (x,y) bounds of an xyz buffer (local + origin), or null when empty. */
function boundsXY(
  positions: Float32Array,
  origin: readonly [number, number, number],
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const ox = origin[0];
  const oy = origin[1];
  const n = (positions.length / 3) | 0;
  for (let i = 0; i < n; i++) {
    const x = positions[i * 3] + ox;
    const y = positions[i * 3 + 1] + oy;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return minX <= maxX && minY <= maxY ? { minX, minY, maxX, maxY } : null;
}

/**
 * A shared grid spanning both clouds in a COMMON WORLD frame. Each cloud is
 * recentred by its own origin, so the two are returned to world coordinates
 * (local + origin) before the grid is computed — gridding raw local coordinates
 * would difference mismatched locations. ~256 cells across the larger span,
 * never finer than {@link CELL_SPACINGS} mean point spacings of the sparser
 * epoch.
 */
function sharedGrid(before: EpochCloud, after: EpochCloud): SharedGrid | null {
  // Each buffer is read once, in world coordinates (local + origin), for both
  // the bounds and the point spacing.
  const beforeXyz = before.positions;
  const afterXyz = after.positions;
  const beforeOrigin = before.origin ?? ZERO;
  const afterOrigin = after.origin ?? ZERO;
  const a = boundsXY(beforeXyz, beforeOrigin);
  const b = boundsXY(afterXyz, afterOrigin);
  if (!a || !b) return null;
  const minX = Math.min(a.minX, b.minX);
  const minY = Math.min(a.minY, b.minY);
  const maxX = Math.max(a.maxX, b.maxX);
  const maxY = Math.max(a.maxY, b.maxY);
  // The ~0.25 m cell floor expressed in SOURCE units (the grid's units) —
  // the same unit-aware rule as the analysis runner's deriveCoreParams. The
  // BEFORE epoch's units are the reference, matching compareDtms (an
  // inter-epoch unit mismatch is flagged by the comparison itself).
  let metresPerUnit: number;
  if (before.isGeographic) {
    metresPerUnit = METRES_PER_DEGREE;
  } else if (before.linearUnitToMetres && before.linearUnitToMetres > 0) {
    metresPerUnit = before.linearUnitToMetres;
  } else {
    metresPerUnit = 1;
  }
  const extent = Math.max(maxX - minX, maxY - minY, 1 / metresPerUnit);
  // Not finer than the data support: a change cell is compared only where
  // both epochs hold a measured height, so a cell finer than the sparser
  // epoch's point spacing leaves most of the shared footprint as fill between
  // returns and out of the comparison. The extent rule and the 0.25 m floor
  // still apply when they are coarser, and a coarser cell only lowers the
  // ~256-cell count.
  const sparser = Math.max(
    positionsSpacing(beforeXyz, beforeOrigin),
    positionsSpacing(afterXyz, afterOrigin),
  );
  const supportCell = Number.isFinite(sparser) ? CELL_SPACINGS * sparser : 0;
  const filterCellSizeM = Math.max(0.25 / metresPerUnit, extent / 256);
  const cellSizeM = Math.max(filterCellSizeM, supportCell);
  return {
    originH1: minX,
    originH2: minY,
    cols: Math.max(1, Math.floor((maxX - minX) / cellSizeM) + 1),
    rows: Math.max(1, Math.floor((maxY - minY) / cellSizeM) + 1),
    cellSizeM,
    filterCellSizeM,
    overlap: a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY,
  };
}

/** Build one cloud's DTM on the shared world grid, matching the live analysis surface. */
function dtmOnGrid(cloud: EpochCloud, grid: SharedGrid, zOrigin: number, holdout = false): { dtm: EpochDtm; sigmaZ: number | null } {
  const points = boxPoints(cloud.positions, cloud.origin ?? ZERO, zOrigin);
  // Match the analysis runner's unit-aware slope-growth run (deriveCoreParams):
  // the SMRF threshold multiplies a rise/run slope by a horizontal run, so that
  // run must share z's unit. A geographic frame's degree-valued cell would
  // otherwise starve the growth term by ~1/111,000, pinning the threshold at
  // its base and rejecting legitimate slope ground. cellSizeZUnits rescales the
  // horizontal cell into z's unit; for a projected frame whose axes share one
  // linear unit the ratio is 1 and the filter sees the plain cell size.
  // Geographic: the meridional degree at the grid-centre latitude, the factor
  // resolveGroundFilterParams uses. This grid is in the WORLD frame, so its
  // centre Y is the world latitude.
  const horizToMetres = cloud.isGeographic
    ? metresPerDegreeLatitude(grid.originH2 + (grid.rows * grid.cellSizeM) / 2)
    : cloud.linearUnitToMetres && cloud.linearUnitToMetres > 0
      ? cloud.linearUnitToMetres
      : 1;
  // Z on its OWN declared scale where the frame states one; the horizontal
  // verdict is a fallback, not a substitute.
  // The geographic test governs the HORIZONTAL conversion only. A declared
  // vertical scale wins whatever the horizontal kind: geographic degrees over a
  // foot vertical is a valid compound frame, and forcing its z factor to 1 ran
  // the SMRF thresholds, the despike floor and the cell confidence in feet
  // while the Analyse panel converted them for the same scan. Without a
  // declared vertical, a geographic frame's z is metric by convention and a
  // projected frame's falls back to its horizontal unit — the rule
  // resolveGroundFilterParams applies.
  const vertToMetres =
    Number.isFinite(cloud.verticalUnitToMetres) && (cloud.verticalUnitToMetres as number) > 0
      ? (cloud.verticalUnitToMetres as number)
      : cloud.isGeographic
        ? 1
        : cloud.linearUnitToMetres && cloud.linearUnitToMetres > 0
          ? cloud.linearUnitToMetres
          : 1;
  // The 0.5 m / 2.5 m SMRF tolerances are physical; convert to source vertical
  // units so a foot frame keeps its physical ground tolerance (a geographic
  // frame's z is already metric, so zPerMetre is 1 there).
  const zPerMetre = 1 / vertToMetres;
  const smrfParams = {
    cellSizeM: grid.filterCellSizeM,
    cellSizeZUnits: grid.filterCellSizeM * (horizToMetres / vertToMetres),
    maxWindowCells: 8,
    slope: 0.2,
    elevationThresholdM: 0.5 * zPerMetre,
    maxElevationThresholdM: 2.5 * zPerMetre,
    floorPercentile: 5,
    verticalAxis: 'z' as const,
  };
  const gf = classifyGroundSmrf(points, smrfParams);
  const raster = rasterizeDtm(points, gf.isGround, {
    grid,
    aggregation: 'median',
    verticalAxis: 'z',
  });
  const surface = buildSurfaceFromRaster(raster, {
    crs: cloud.crs ?? null,
    verticalDatum: cloud.verticalDatum ?? null,
    verticalEpsg: cloud.verticalEpsg ?? null,
    // Degree cells must read as metres-per-degree in the confidence
    // roughness slope. No explicit latitudeDeg: this grid lives in the
    // WORLD frame (points are local + origin), so cellConfidence's
    // grid-origin latitude fallback is genuinely the world latitude here.
    isGeographic: cloud.isGeographic ?? false,
    horizontalUnitToMetres:
      cloud.linearUnitToMetres && cloud.linearUnitToMetres > 0
        ? cloud.linearUnitToMetres
        : 1,
    // The SAME factor the ground-filter thresholds above are scaled by. It was
    // omitted here, so a compound frame (metre horizontal, foot vertical)
    // classified correctly and then despiked and scored on the wrong scale:
    // despike's 0.30 m blunder floor became 0.30 FEET (~0.091 m) and removed
    // real sub-30 cm relief, and cell confidence read its roughness rise in
    // source units. Both consumers are inside buildSurfaceFromRaster.
    verticalUnitToMetres: vertToMetres,
  }).dtm;
  // What the datum check reads beside the code and label.
  const dtm: EpochDtm = {
    ...surface,
    ...(cloud.verticalEpsgFromName ? { verticalEpsgFromName: true } : {}),
    ...(cloud.verticalGeoid ? { verticalGeoid: cloud.verticalGeoid } : {}),
  };
  if (!holdout) return { dtm, sigmaZ: null };
  // Uniform σz for the propagated LoD: the same cell size, 20 % of the ground
  // returns withheld at random, and the ground re-classified from the TRAINING
  // points only (the same train-only reclassifier Analyse uses), so a withheld
  // point never helps decide its own ground membership. σz is the
  // point-vs-surface hold-out RMSEz, which includes the epoch's own bias; it is
  // not checkpoint accuracy nor a per-cell DEM uncertainty.
  // Only a declared or metre-resolvable vertical scale yields metres.
  const verticalKnown =
    (Number.isFinite(cloud.verticalUnitToMetres) && (cloud.verticalUnitToMetres as number) > 0) ||
    cloud.isGeographic === true ||
    (Number.isFinite(cloud.linearUnitToMetres) && (cloud.linearUnitToMetres as number) > 0);
  const report = holdoutValidateDtm(points, gf.isGround, {
    cellSizeM: grid.cellSizeM,
    // The cells of the surface that is compared, not cells laid from this epoch's own corner.
    grid,
    aggregation: 'median',
    verticalAxis: 'z',
    isGeographic: cloud.isGeographic ?? false,
    horizontalUnitToMetres:
      cloud.linearUnitToMetres && cloud.linearUnitToMetres > 0 ? cloud.linearUnitToMetres : 1,
    verticalUnitToMetres: vertToMetres,
    reclassifyGround: makeTrainOnlyReclassifier(smrfParams),
    reclassificationKind: 'train-only',
  });
  const sigmaZ = verticalKnown && report.sampleSize > 0 && Number.isFinite(report.rmse) ? report.rmse : null;
  return { dtm, sigmaZ };
}

/** Rasterise both epochs onto one shared grid, or null when either is empty. */
export function buildSharedEpochDtms(
  before: EpochCloud,
  after: EpochCloud,
  options: SharedEpochDtmOptions = {},
): EpochDtms | null {
  const grid = sharedGrid(before, after);
  if (!grid) return null;
  const holdout = options.holdoutSigmaZ === true;
  const zOrigin = sharedHeightOrigin(before, after);
  const b = dtmOnGrid(before, grid, zOrigin, holdout);
  const a = dtmOnGrid(after, grid, zOrigin, holdout);
  // Epochs that lie beside each other can share one row of cells, each with returns in its own part of the cell. No ground is in both.
  if (!grid.overlap) a.dtm.coverage.fill(0);
  return {
    before: b.dtm,
    after: a.dtm,
    zOrigin,
    cellSizeM: grid.cellSizeM,
    cols: grid.cols,
    rows: grid.rows,
    ...(holdout ? { sigmaZ: { before: b.sigmaZ, after: a.sigmaZ } } : {}),
  };
}

/**
 * Compare two epochs end-to-end: build co-registered DTMs on a shared grid,
 * then diff them. Returns null only when a cloud has no finite points.
 */
export function compareEpochClouds(
  before: EpochCloud,
  after: EpochCloud,
  options: CompareDtmsOptions = {},
): EpochComparison | null {
  const dtms = buildSharedEpochDtms(before, after);
  if (!dtms) return null;
  // The clouds know their frame; the DtmGrids can't carry it. Either epoch
  // declaring degrees makes the shared grid degree-denominated, so cut/fill
  // volumes must be refused (see CompareDtmsOptions.isGeographic). An
  // explicit caller option still wins.
  return compareDtms(dtms.before, dtms.after, {
    ...options,
    isGeographic:
      options.isGeographic ?? (before.isGeographic === true || after.isGeographic === true),
  });
}

/** An epoch with its Withheld points left out, and the record of what was read. */
export interface WithheldFilteredEpoch<T extends { readonly positions: Float32Array }> {
  /** The same object when nothing was excluded; a copy with fewer positions otherwise. */
  readonly cloud: T;
  readonly withheld: WithheldReadCounts;
  /** Points left out as ASPRS noise (classes 7 and 18); 0 without a class channel. */
  readonly noiseExcluded: number;
}

/**
 * One epoch's points as the comparison read them: every point in the epoch,
 * the points the ground filter and DTM read, the Withheld points left out
 * ('unknown' without flags), and the noise-class points left out that were not
 * also Withheld. A point both Withheld and noise counts once, as Withheld, so
 * analysed + Withheld + noise only = source when the flags are known.
 */
export interface EpochPointCounts {
  readonly source: number;
  readonly analysed: number;
  readonly withheld: number | 'unknown';
  readonly noiseOnly: number;
}

/** The {@link EpochPointCounts} of one filtered epoch. */
export function epochPointCounts(e: { readonly withheld: WithheldReadCounts; readonly noiseExcluded: number }): EpochPointCounts {
  return { source: e.withheld.sourcePoints, analysed: e.withheld.analysedPoints, withheld: e.withheld.withheldExcluded, noiseOnly: e.noiseExcluded };
}

/**
 * Leave the points the producer marked Withheld out of one epoch, as the
 * terrain gather and the lasso volume do (`withheldPolicy.ts`). Change detection
 * is scientific processing, so the alignment, both ground filters and the
 * difference read only the rest.
 *
 * `flags` indexes the epoch's own position buffer. A missing or misaligned
 * channel excludes nothing and records the count as 'unknown'. When no point is
 * Withheld the input object is returned as it was, so the comparison is the
 * same computation it was before.
 *
 * `classification`, when it lines up with the buffer, also leaves out the ASPRS
 * noise classes 7 and 18, counted in `noiseExcluded`, so a low-noise return
 * cannot pull either DTM down. Without a class channel nothing more is dropped.
 */
export function excludeWithheldEpoch<T extends { readonly positions: Float32Array }>(
  cloud: T,
  flags: ArrayLike<number> | null | undefined,
  classification?: ArrayLike<number> | null,
): WithheldFilteredEpoch<T> {
  const n = (cloud.positions.length / 3) | 0;
  const f = alignedFlags(flags, n);
  const c = alignedClasses(classification, n);
  const drop = (i: number): boolean => (f !== undefined && isWithheld(f[i])) || (c !== undefined && isNoiseClass(c[i]));
  let withheldCount = 0;
  let noiseExcluded = 0;
  for (let i = 0; i < n; i++) {
    if (f && isWithheld(f[i])) withheldCount += 1;
    else if (c && isNoiseClass(c[i])) noiseExcluded += 1;
  }
  // `analysedPoints` is what SMRF and the DTM read: noise is subtracted too,
  // so analysed + Withheld + noise = source.
  const base = f ? withheldReadCounts(n, withheldCount, true) : withheldReadCounts(n, 0, false);
  const withheld = { ...base, analysedPoints: base.analysedPoints - noiseExcluded };
  const kept = n - withheldCount - noiseExcluded;
  if (kept === n) return { cloud, withheld, noiseExcluded };
  const src = cloud.positions;
  const out = new Float32Array(kept * 3);
  let w = 0;
  for (let i = 0; i < n; i++) {
    if (drop(i)) continue;
    out[w++] = src[i * 3];
    out[w++] = src[i * 3 + 1];
    out[w++] = src[i * 3 + 2];
  }
  return { cloud: { ...cloud, positions: out }, withheld, noiseExcluded };
}

/** Compare-panel line naming the noise points each epoch left out, or none. */
export function epochNoiseLines(beforeNoise: number, afterNoise: number): string[] {
  const lines: string[] = [];
  if (beforeNoise > 0) lines.push(`Before points: ${noiseExcludedClause(beforeNoise)}`);
  if (afterNoise > 0) lines.push(`After points: ${noiseExcludedClause(afterNoise)}`);
  return lines;
}

/**
 * Compare-panel lines naming what each epoch read, or none when neither epoch
 * had a Withheld point to leave out.
 */
export function epochWithheldLines(before: WithheldReadCounts, after: WithheldReadCounts): string[] {
  const hit = (c: WithheldReadCounts): boolean => typeof c.withheldExcluded === 'number' && c.withheldExcluded > 0;
  if (!hit(before) && !hit(after)) return [];
  return [`Before points: ${describeWithheldRead(before)}`, `After points: ${describeWithheldRead(after)}`];
}

/** An epoch buffer with its origin. */
type PlacedEpoch = { readonly positions: Float32Array; readonly origin?: readonly [number, number, number] };

/**
 * A prepared comparison with both epochs' Withheld points left out, and the
 * compare-panel lines that say so. `a` and `b` are the loaded clouds whose
 * flags index the prepared epochs' buffers; every other field passes through.
 * `span` is the filtered before epoch's horizontal span in source units, for
 * the alignment's residual gate.
 */
export function withheldEpochs<T extends PlacedEpoch, P extends { readonly beforeCloud: T; readonly afterCloud: T }>(
  prepared: P,
  a: { readonly classificationFlags?: ArrayLike<number>; readonly classification?: ArrayLike<number> },
  b: { readonly classificationFlags?: ArrayLike<number>; readonly classification?: ArrayLike<number> },
): P & { readonly lines: string[]; readonly span: number; readonly beforePoints: EpochPointCounts; readonly afterPoints: EpochPointCounts } {
  const before = excludeWithheldEpoch(prepared.beforeCloud, a.classificationFlags, a.classification);
  const after = excludeWithheldEpoch(prepared.afterCloud, b.classificationFlags, b.classification);
  return {
    ...prepared,
    beforeCloud: before.cloud,
    afterCloud: after.cloud,
    beforePoints: epochPointCounts(before),
    afterPoints: epochPointCounts(after),
    lines: [
      ...epochWithheldLines(before.withheld, after.withheld),
      ...epochNoiseLines(before.noiseExcluded, after.noiseExcluded),
    ],
    span: horizontalSpanXY(before.cloud.positions, before.cloud.origin),
  };
}
