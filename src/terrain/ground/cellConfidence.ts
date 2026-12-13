/**
 * cellConfidence.ts
 *
 * Pure-data leaf — and the load-bearing one for the honesty
 * contract. Takes a raw `DemRaster` (which leaves empty cells as `NaN`)
 * and produces a complete `DtmGrid`: every cell has an elevation AND a
 * 0..100 confidence describing how much that elevation can be trusted.
 *
 * WHY this matters. The key reliability principle
 * was that a confidence band you never derive from real evidence is
 * unfalsifiable — i.e. dishonest. Here confidence is computed once, per
 * cell, from observable quantities, and becomes the single source of
 * truth every downstream view reads: contour solid/dashed/gap, the
 * confidence-map overlay, and the per-contour banding in exports. No
 * other module recomputes uncertainty.
 *
 * Confidence model (documented so it can be argued with, not hidden):
 *   - MEASURED cell (>=1 ground return): confidence rises with sample
 *     density relative to the scene's typical density (median count).
 *     A cell sampled at or above the median is fully trusted on the
 *     density axis; a thinly-sampled cell is proportionally less so.
 *   - INTERPOLATED cell (no ground return, value filled from nearest
 *     data): confidence falls with distance-to-data (each cell of
 *     interpolation distance costs trust) AND with local surface
 *     roughness (interpolating across rough ground is a bigger guess
 *     than across flat ground).
 *   - A cell with no reachable data at all stays `value: null`
 *     equivalent — confidence 0, coverage `none` — so the UI renders a
 *     true "—"/gap rather than a fabricated height.
 *
 * The thresholds are constants here, not magic numbers buried in a
 * renderer: `solid`/`dashed`/`gap` cutoffs live with the data so the
 * grammar is consistent everywhere.
 *
 * Pure data: no DOM, no three.js, no I/O. Deterministic.
 */

import type { TerrainCoverageMode } from '../TerrainContracts';
import type { DemRaster } from './rasterizeDtm';
import type { TerrainCoreParams } from '../contour/analyseContours';
import { inpaintNearest } from './groundFilter';
import { idwFill } from './idwFill';
import { geodesicFillWithReport, GEODESIC_NODE_BUDGET } from './geodesicFill';
import { hornSlope } from './terrainDerivatives';
import { horizontalCellMetresXY } from './horizontalScale';
import { coverageFootprint } from './coverageFootprint';
import type { ContourDisplayGrade } from './displayGrade';

/** Per-cell provenance: how the elevation in this cell came to be. */
export type CellCoverage =
  | 0 // none — no reachable data; height is undefined, confidence 0
  | 1 // interpolated — filled from nearest measured cell
  | 2; // measured — at least one ground return landed here

export {
  type ContourDisplayGrade,
  EVIDENCE_THRESHOLDS,
  gradeForConfidence,
} from './displayGrade';

/** Warning of a surface built with no CRS. */
export const CRS_UNKNOWN_WARNING =
  'CRS unknown: exports must resolve a CRS before they are usable downstream';

/** The grid's declared local frame name, as a spread for a DtmGrid literal. */
function localFrameOf(params: CellConfidenceParams): { localFrameName?: string } {
  return params.crs == null && params.localFrameName ? { localFrameName: params.localFrameName } : {};
}

/**
 * @deprecated Renamed to {@link ContourDisplayGrade} to stop display grade being
 * read as scientific evidence. Kept for one release for compatibility; migrate
 * imports to `ContourDisplayGrade`.
 */
export type EvidenceGrade = ContourDisplayGrade;

/** The void fill a grid was built with. */
export interface VoidFillRecord {
  readonly requested: 'idw' | 'geodesic';
  /** What ran: 'idw' also when the geodesic pass was abandoned. */
  readonly executed: 'idw' | 'geodesic';
  /** Cells with no ground return that the fill was allowed to reach. */
  readonly voidCells: number;
  /** Why the geodesic pass was abandoned. */
  readonly stoppedBy?: string;
}

/**
 * The confidence-aware DTM. This is the product; contours, hillshade,
 * exports, and the confidence overlay are all projections of it.
 */
export interface DtmGrid {
  /** Elevation per cell, row-major. Filled (never NaN) where `coverage>0`. */
  readonly z: Float32Array;
  /** 0..100 trust per cell. */
  readonly confidence: Float32Array;
  /** Per-cell provenance. */
  readonly coverage: Uint8Array; // values are CellCoverage
  /** Ground-return count per cell (0 for interpolated/none). */
  readonly counts: Uint32Array;
  /** Interpolation distance in cells (0 for measured cells). */
  readonly interpDistanceCells: Float32Array;
  /**
   * Median absolute deviation of the ground returns per cell, source vertical
   * units; NaN under two returns. Carried from the raster when its aggregation
   * kept every return; absent otherwise.
   */
  readonly verticalDispersion?: Float32Array;
  /** The void fill that ran; absent on a grid with no ground, or built before it was recorded. */
  readonly fill?: VoidFillRecord;
  /**
   * 1 where a drawn area's polygon reaches the cell. Present only on a
   * drawn-area grid, where every cell outside it has no height.
   */
  readonly selection?: Uint8Array;
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  /** Metres per grid unit, for judging `cellSizeM` in metres; null when no linear scale resolved. Absent on an older cached core. */
  readonly cellUnitToMetres?: number | null;
  /**
   * Metres per cell along columns (east) and rows (north): per axis for a
   * geographic grid, at the grid latitude. Set by the terrain core; absent on
   * an older cached core or a hand-built grid.
   */
  readonly cellMetresXY?: { readonly x: number; readonly y: number } | null;
  readonly originH1: number;
  readonly originH2: number;
  /** Horizontal CRS identifier (e.g. "EPSG:32610") or null when unknown. */
  readonly crs: string | null;
  /**
   * Name of the local frame the scan declares (a WKT LOCAL_CS or ENGCRS) when
   * `crs` is null; absent when it declares none.
   */
  readonly localFrameName?: string;
  /**
   * Numeric horizontal EPSG, carried from the resolver so exports never
   * recover a code from the display label — `CH1903+ / LV95` once became
   * EPSG:1903 that way. Null = the resolver had none.
   */
  readonly horizontalEpsg?: number | null;
  /** Vertical datum identifier (e.g. "EPSG:5703") or null when unknown. */
  readonly verticalDatum: string | null;
  /** Numeric vertical EPSG from the resolver; null = none declared. */
  readonly verticalEpsg?: number | null;
  /** Vertical unit factor the analysis ran with (metres per Z unit). */
  readonly verticalUnitToMetres?: number | null;
  // ── honesty contract (whole-grid summary) ─────────────────────────
  readonly coverageMode: TerrainCoverageMode;
  readonly sourcePointCount: number;
  readonly analyzedPointCount: number;
  /**
   * Whether points the producer marked Withheld were left out of the gather
   * this surface was fitted through: `null` when that could not be known.
   * Absent on a grid built outside the application's gather.
   */
  readonly withheldExcluded?: boolean | null;
  /** Sampled points left out as Withheld; absent with the field above. */
  readonly withheldExcludedCount?: number;
  /** Mean confidence over cells that carry a height (coverage>0). */
  readonly meanConfidence: number;
  readonly warnings: string[];
}

/** Options for {@link buildDtmGrid}. */
export interface CellConfidenceParams {
  /**
   * Ground returns per cell that earns full density confidence. When
   * omitted, the scene's own median measured count is used (robust to
   * outliers) — the grid is judged against its own typical density.
   */
  readonly targetCount?: number;
  /**
   * Surface slope (rise/run) at which interpolation roughness fully
   * penalises an interpolated cell. Default 1.0 (45°). Steeper local
   * ground means a riskier interpolation.
   */
  readonly roughnessFullPenaltySlope?: number;
  /** Horizontal CRS, passed through to the grid (no export without it). */
  readonly crs?: string | null;
  /** Declared local frame name when `crs` is null, passed through to the grid. */
  readonly localFrameName?: string | null;
  readonly horizontalEpsg?: number | null;
  readonly verticalEpsg?: number | null;
  /** Vertical datum, passed through to the grid. */
  readonly verticalDatum?: string | null;
  /**
   * Absolute sample-adequacy half-count: the per-cell ground-return count
   * at which the absolute-density factor reaches 0.5. A measured cell's
   * density confidence is `relative × absolute`, where `absolute =
   * count / (count + halfCount)`. This stops a 1-return cell in a sparse
   * scene from scoring 100% just because it matches the (low) scene
   * median. Default 3. Set 0 to disable the absolute floor (relative
   * only — the pre-0.4 behaviour).
   */
  readonly absoluteHalfCount?: number;
  /**
   * DTM hardening — withhold (don't interpolate) cells whose interpolation
   * distance exceeds this many cells: far-reach fill is unreliable, so the
   * cell becomes a genuine gap (coverage 0) instead of an invented surface.
   * Undefined = no limit (interpolate every reachable cell, the default).
   */
  readonly maxInterpDistanceCells?: number;
  /**
   * Explicit, bounded nearest-fill policy for voids the IDW interpolator cannot
   * reach. When set, a void within this many cells of measured data is filled
   * from the nearest measured cell; beyond it the cell stays NaN (unsupported).
   * Undefined (the default) means NO nearest-fill: an unreachable void is NaN,
   * so the interpolation radius is never silently bypassed.
   */
  readonly nearestFallbackMaxCells?: number;
  /**
   * Data footprint: when set, only cells inside the closing of the measured
   * cells by a disc of this radius (in cells), or inside a void the measured
   * cells enclose, may be filled (see `coverageFootprint.ts`). Every other
   * cell stays NaN with coverage 0, however close the fill's radius would
   * reach. Undefined = no footprint (every reachable cell is filled).
   */
  readonly coverageRadiusCells?: number;
  /**
   * DTM hardening — withhold interpolated cells whose local surface slope
   * (rise/run, Horn) exceeds this: interpolating across steep ground invents
   * the least trustworthy surface. Undefined = no limit (the default).
   */
  readonly maxInterpSlope?: number;
  /**
   * True when the horizontal frame is geographic (degrees), so the roughness
   * slope converts the cell size to metres. Default false (projected).
   */
  readonly isGeographic?: boolean;
  /**
   * WORLD grid-centre latitude (degrees) for the geographic cos φ E–W scale.
   * The raster origin is usually render-recentred (≈ 0), which would silently
   * degrade cos φ to 1 — so callers that know the cloud's world origin must
   * pass the real latitude here. Null / omitted falls back to the
   * raster-origin estimate (correct only for un-recentred grids).
   */
  readonly latitudeDeg?: number | null;
  /**
   * Metres per source horizontal unit (~0.3048 for feet) for a projected frame,
   * so the roughness slope's run is in metres. Ignored when `isGeographic`
   * (metres-per-degree is used instead). Default 1.
   */
  readonly horizontalUnitToMetres?: number;
  /**
   * Metres per source VERTICAL unit (~0.3048 for feet). The roughness slope's
   * rise is in native Z units, so it is scaled to metres to match the metres
   * run — otherwise a foot-CRS DTM reads ~3.28× too rough and its confidence
   * is understated. Default 1 (metric, or Z already in metres).
   */
  readonly verticalUnitToMetres?: number;
  /**
   * Void interpolation method. `'geodesic'` measures distance along the
   * surface (won't fill a valley void from across a ridge); `'idw'` is the
   * plain Euclidean inverse-distance blend. Default `'idw'`.
   */
  readonly interpolation?: 'idw' | 'geodesic';
  /**
   * Ceiling on the geodesic pass's search steps, defaulting to
   * {@link GEODESIC_NODE_BUDGET}. Above it the whole grid keeps the Euclidean
   * prefill and a warning says so. A caller willing to wait longer for a better
   * surface across large data gaps raises it; one on a slow device lowers it.
   */
  readonly geodesicNodeBudget?: number;
  /**
   * DTM hardening — extrapolation guard. An interpolated cell whose
   * supporting data lies only on one side is an *extrapolation*, not an
   * interpolation, and is the least trustworthy filled surface: there is no
   * data bracketing it, so the height is a directional guess. The guard
   * scans eight rays out to `radiusCells` and measures the angular spread of
   * the directions in which data is found; a cell whose data is confined to
   * an arc narrower than 180° is "one-sided".
   *   - `penalty` (default 0.5) multiplies a one-sided cell's confidence, so
   *     a confident extrapolation is demoted toward dashed/gap.
   *   - `dropSingleDirection` (default false), when true, drops a cell with
   *     data in only a single ray-direction to a genuine gap (coverage 0).
   * Undefined disables the guard entirely (the default — backwards compatible).
   */
  readonly extrapolationGuard?: {
    readonly radiusCells?: number;
    readonly penalty?: number;
    readonly dropSingleDirection?: boolean;
  };
}

/**
 * Build a confidence-aware DTM from a raw raster. Deterministic.
 */
export function buildDtmGrid(raster: DemRaster, params: CellConfidenceParams = {}): DtmGrid {
  const warnings = [...raster.warnings];
  const { cols, rows, cellSizeM, originH1, originH2 } = raster;
  const nCells = cols * rows;

  if (nCells === 0) {
    return {
      z: new Float32Array(0),
      confidence: new Float32Array(0),
      coverage: new Uint8Array(0),
      counts: new Uint32Array(0),
      interpDistanceCells: new Float32Array(0),
      cols,
      rows,
      cellSizeM,
      originH1,
      originH2,
      crs: params.crs ?? null,
      ...localFrameOf(params),
      horizontalEpsg: params.horizontalEpsg ?? null,
      verticalDatum: params.verticalDatum ?? null,
      verticalEpsg: params.verticalEpsg ?? null,
      verticalUnitToMetres: params.verticalUnitToMetres ?? null,
      coverageMode: 'full',
      sourcePointCount: raster.sourcePointCount,
      analyzedPointCount: raster.analyzedPointCount,
      meanConfidence: Number.NaN,
      warnings,
    };
  }

  // had-data mask from counts.
  const hadData = new Uint8Array(nCells);
  for (let i = 0; i < nCells; i++) hadData[i] = raster.counts[i] > 0 ? 1 : 0;

  // Fill heights. IDW (inverse-distance over the k nearest measured
  // cells) gives a smooth, locally-supported interpolant; nearest-finite
  // is the fallback for reachable cells that fall outside the IDW search
  // radius, so every reachable cell still gets a finite height and the
  // coverage semantics below are unchanged. Measured cells keep their
  // own value verbatim. (v0.4.0 — was nearest-neighbour everywhere.)
  // Per-axis cell size in METRES — one derivation shared by the geodesic step
  // cost below and the Horn slope further down, so the two stages can never
  // disagree about how long a cell is. For a geographic frame the cell is in
  // degrees, so convert per axis — longitude shrinks by cos(latitude) — or the
  // E–W run is overstated off-equator and every cell reads as near-vertical.
  const cellM = horizontalCellMetresXY(
    cellSizeM,
    params.isGeographic,
    // Prefer the caller's WORLD latitude: the raster origin is render-
    // recentred for viewer-fed grids (≈ 0 → cos φ silently 1). The origin
    // fallback stays correct for grids built in absolute coordinates.
    //
    // Sign checked: rasterizeDtm sets originH2 = minH2 (the SOUTH edge) and
    // bins with row = floor((y − originH2)/cell), so rows run NORTHWARD and
    // origin + half the rows is the grid centre, not its mirror. This now
    // steers interpolated heights as well as slope, so it is worth pinning.
    params.latitudeDeg ?? originH2 + (rows / 2) * cellSizeM,
    params.horizontalUnitToMetres,
  );

  // Footprint first, so the fill never spends work on (or gives a height to)
  // ground outside the data's coverage.
  const footprint = params.coverageRadiusCells != null
    ? coverageFootprint(hadData, cols, rows, params.coverageRadiusCells)
    : undefined;

  const nearest = inpaintNearest(raster.z, hadData, cols, rows);
  const requested = params.interpolation ?? 'idw';
  let abandonedBy: string | null = null;
  let idw: Float32Array;
  if (params.interpolation === 'geodesic') {
    const filled = geodesicFillWithReport(raster.z, hadData, cols, rows, {
      // The geodesic cost adds a horizontal step to a vertical rise, so
      // both must be metres. Passing the raw cell size collapsed the cost
      // to vertical-only on a degree grid (~1e-5 beside metre heights).
      cellMetresX: cellM.x,
      cellMetresY: cellM.y,
      verticalUnitToMetres: params.verticalUnitToMetres,
      nodeBudget: params.geodesicNodeBudget,
      fillMask: footprint,
    });
    idw = filled.z;
    if (filled.report.abandoned) {
      abandonedBy = filled.report.stoppedBy ?? 'budget';
      // The grid's voids are large enough that walking them would have cost
      // more than the pass allows, so every void carries the Euclidean fill.
      // Said here because the method name promises geodesic distance, and a
      // report that names a method the run did not use is the overclaim.
      //
      // The size of the loss is measured, not cited. `geodesicFillAccuracy`
      // fills analytic surfaces both ways and compares against known truth: a
      // void beside a softened scarp is 20% closer to truth under the geodesic
      // fill, a void away from any contrast is unchanged, and on the flank of a
      // symmetric ridge the geodesic fill is 10% WORSE, because crossing a
      // crest whose far side sits at the same height costs nothing while the
      // rise in the path cost still biases the estimate downhill. So the
      // wording names the condition rather than claiming a general loss.
      const ceilingM = Math.round(
        (params.geodesicNodeBudget ?? GEODESIC_NODE_BUDGET) / 1e6,
      );
      // The two stops need different words. Only the projection can say the
      // cost was estimated above the ceiling; the ceiling itself fires when the
      // estimate was below it and the real pass ran out.
      const cause =
        filled.report.stoppedBy === 'projection'
          ? `was projected to cost ${Math.round(filled.report.projectedNodes / 1e6).toLocaleString('en-US')}M ` +
            `search steps, above the ${ceilingM}M ceiling`
          : `reached the ${ceilingM}M search-step ceiling before it finished`;
      warnings.push(
        `void fill fell back to Euclidean IDW: the geodesic pass over ` +
          `${filled.report.voids.toLocaleString('en-US')} void cells ${cause}; ` +
          `heights in gaps beside a break in slope are the ones affected, ` +
          `by around 20% of their error on a synthetic scarp, and gaps away ` +
          `from one are unchanged`,
      );
    }
  } else {
    idw = idwFill(raster.z, hadData, cols, rows, { fillMask: footprint });
  }

  // Distance-to-data in cells (multi-source BFS, 8-connectivity).
  const interpDistanceCells = distanceToData(hadData, cols, rows);

  // Fill contract (v0.6.5 hardening): a void the interpolator can defend gets
  // its IDW value (INTERPOLATED); a void beyond IDW's support radius is
  // UNSUPPORTED and stays NaN — nearest-fill would otherwise invent a height
  // from arbitrarily far away, making the interpolation radius meaningless. A
  // caller that genuinely wants nearest-fill must opt in with an explicit
  // bounded distance (`nearestFallbackMaxCells`); beyond that bound it is still
  // NaN, and such cells carry lower confidence downstream.
  const nearestBound = params.nearestFallbackMaxCells;
  const z = new Float32Array(nCells);
  for (let i = 0; i < nCells; i++) {
    if (hadData[i] === 1) { z[i] = raster.z[i]; continue; }
    if (Number.isFinite(idw[i])) { z[i] = idw[i]; continue; }
    const inFootprint = footprint === undefined || footprint[i] === 1;
    z[i] = inFootprint && nearestBound != null && interpDistanceCells[i] <= nearestBound
      ? nearest[i]
      : Number.NaN;
  }

  // Target density: explicit, else median of measured counts.
  const target = params.targetCount ?? medianMeasuredCount(raster.counts);
  const safeTarget = target > 0 ? target : 1;
  const roughFull = params.roughnessFullPenaltySlope ?? 1.0;
  const absoluteHalfCount = Math.max(0, params.absoluteHalfCount ?? 3);
  const maxInterpDist = params.maxInterpDistanceCells;
  const maxInterpSlope = params.maxInterpSlope;
  const guard = params.extrapolationGuard != null;
  const guardRadius = Math.max(1, Math.round(params.extrapolationGuard?.radiusCells ?? 8));
  const guardPenalty = clamp01(params.extrapolationGuard?.penalty ?? 0.5);
  const guardDrop = params.extrapolationGuard?.dropSingleDirection ?? false;

  // Horn 3x3 slope — isotropic, the same estimator GDAL and other GIS software use —
  // drives the interpolation roughness penalty. (v0.4.0 — was a crude
  // max-neighbour difference.) Reuses the `cellM` derived above the fill.
  const slope = hornSlope(z, cols, rows, cellM.x, cellM.y, params.verticalUnitToMetres ?? 1);

  const confidence = new Float32Array(nCells);
  const coverage = new Uint8Array(nCells);
  let confSum = 0;
  let confCells = 0;

  const anyData = raster.filledCellCount > 0;
  let voidCells = 0;
  for (let i = 0; i < nCells; i++) if (hadData[i] === 0 && (!footprint || footprint[i] === 1)) voidCells++;
  const fill: VoidFillRecord | null = anyData
    ? { requested, executed: abandonedBy !== null ? 'idw' : requested, voidCells, ...(abandonedBy !== null ? { stoppedBy: abandonedBy } : {}) }
    : null;
  for (let i = 0; i < nCells; i++) {
    if (!anyData) {
      coverage[i] = 0;
      confidence[i] = 0;
      continue;
    }
    if (raster.counts[i] > 0) {
      // measured. Density confidence combines RELATIVE adequacy (count vs
      // the scene's typical density) with ABSOLUTE adequacy (count vs a
      // half-saturation floor), so a single-return cell is never fully
      // trusted just because the whole scene is sparse. absoluteHalfCount
      // = 0 disables the floor (pre-0.4 relative-only behaviour).
      coverage[i] = 2;
      const count = raster.counts[i];
      const relative = clamp01(count / safeTarget);
      const absolute = absoluteHalfCount > 0 ? count / (count + absoluteHalfCount) : 1;
      confidence[i] = Math.round(100 * relative * absolute);
    } else if (Number.isFinite(z[i]) && Number.isFinite(interpDistanceCells[i])) {
      // interpolated from reachable data — unless DTM hardening withholds it.
      // Requires a finite filled value: a BFS-reachable cell the IDW interpolator
      // could not defend (z left NaN, no nearest policy) is UNSUPPORTED, not
      // interpolated, so coverage never disagrees with the height it describes.
      const tooFar = maxInterpDist != null && interpDistanceCells[i] > maxInterpDist;
      const tooSteep = maxInterpSlope != null && slope[i] > maxInterpSlope;
      if (tooFar || tooSteep) {
        // Far-reach or steep interpolation is the least trustworthy surface —
        // leave it a genuine gap rather than invent it.
        coverage[i] = 0;
        confidence[i] = 0;
      } else {
        const interpScore = 1 / (1 + interpDistanceCells[i]);
        const roughPenalty = clamp01(slope[i] / (roughFull > 0 ? roughFull : 1)) * 0.8;
        let base = interpScore * (1 - roughPenalty);
        // Extrapolation guard: a fill supported only on one side is a
        // directional guess, not a bracketed interpolation. Demote it (or
        // drop it to a gap when configured) so one-sided surface can't read
        // as confident.
        if (guard) {
          const sup = directionalSupport(hadData, cols, rows, i % cols, (i - (i % cols)) / cols, guardRadius);
          if (guardDrop && sup.directions <= 1) {
            coverage[i] = 0;
            confidence[i] = 0;
            continue;
          }
          if (sup.directions > 0 && sup.oneSided) base *= guardPenalty;
        }
        coverage[i] = 1;
        confidence[i] = Math.round(100 * base);
      }
    } else {
      // unreachable — genuine gap
      coverage[i] = 0;
      confidence[i] = 0;
    }
    if (coverage[i] > 0) {
      confSum += confidence[i];
      confCells++;
    }
  }

  if (params.crs == null) {
    // A declared local frame has a coordinate system with no tie to the Earth: named, not unknown.
    warnings.push(params.localFrameName ? `Local frame ${params.localFrameName}: exports are not georeferenced until a CRS is assigned` : CRS_UNKNOWN_WARNING);
  }

  return {
    z,
    confidence,
    coverage,
    counts: raster.counts,
    interpDistanceCells,
    ...(raster.dispersion ? { verticalDispersion: raster.dispersion } : {}),
    ...(fill ? { fill } : {}),
    cols,
    rows,
    cellSizeM,
    originH1,
    originH2,
    crs: params.crs ?? null,
    ...localFrameOf(params),
    horizontalEpsg: params.horizontalEpsg ?? null,
    verticalDatum: params.verticalDatum ?? null,
    verticalEpsg: params.verticalEpsg ?? null,
    verticalUnitToMetres: params.verticalUnitToMetres ?? null,
    coverageMode: raster.coverage,
    sourcePointCount: raster.sourcePointCount,
    analyzedPointCount: raster.analyzedPointCount,
    meanConfidence: confCells > 0 ? confSum / confCells : Number.NaN,
    warnings,
  };
}

/**
 * Structural honesty guard for a DtmGrid. A DtmGrid
 * is honest when its arrays are length-consistent, confidences are in
 * range, and no `measured`/`interpolated` cell carries a non-finite
 * height (only `coverage: none` cells may lack a height).
 */
export function isHonestDtm(g: DtmGrid): boolean {
  const n = g.cols * g.rows;
  if (
    g.z.length !== n ||
    g.confidence.length !== n ||
    g.coverage.length !== n ||
    g.counts.length !== n ||
    g.interpDistanceCells.length !== n
  ) {
    return false;
  }
  for (let i = 0; i < n; i++) {
    const c = g.confidence[i];
    if (!Number.isFinite(c) || c < 0 || c > 100) return false;
    if (g.coverage[i] > 0 && !Number.isFinite(g.z[i])) return false;
  }
  return true;
}

// ── helpers ─────────────────────────────────────────────────────────

/**
 * Distance (in cells) from each cell to the nearest cell that had data,
 * by multi-source BFS over 8-connectivity. Measured cells are 0.
 * Unreachable cells (no data anywhere connected) are `Infinity`.
 */
export function distanceToData(hadData: Uint8Array, cols: number, rows: number): Float32Array {
  const n = cols * rows;
  const dist = new Float32Array(n).fill(Infinity);
  let frontier: number[] = [];
  for (let i = 0; i < n; i++) {
    if (hadData[i] === 1) {
      dist[i] = 0;
      frontier.push(i);
    }
  }
  let step = 0;
  while (frontier.length > 0) {
    step++;
    const next: number[] = [];
    for (const i of frontier) {
      const col = i % cols;
      const row = (i - col) / cols;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const r = row + dr;
          const c = col + dc;
          if (r < 0 || r >= rows || c < 0 || c >= cols) continue;
          const j = r * cols + c;
          if (dist[j] !== Infinity) continue;
          dist[j] = step;
          next.push(j);
        }
      }
    }
    frontier = next;
  }
  return dist;
}

/**
 * Directional data support around an interpolated cell. Marches the eight
 * compass rays out to `radius` cells and records, for each, whether a
 * measured (had-data) cell is encountered. Returns how many of the eight
 * directions found data and whether that data is "one-sided" — i.e. confined
 * to an arc narrower than 180°, the signature of an extrapolation rather than
 * a bracketed interpolation.
 *
 * Exported for testing. Deterministic, pure.
 */
export function directionalSupport(
  hadData: Uint8Array,
  cols: number,
  rows: number,
  col: number,
  row: number,
  radius: number,
): { directions: number; oneSided: boolean } {
  // Eight rays, in degrees around the circle (order matters for the gap calc).
  const rays: ReadonlyArray<readonly [number, number, number]> = [
    [1, 0, 0], // E
    [1, 1, 45], // SE (screen-space; sign is irrelevant to the arc width)
    [0, 1, 90], // S
    [-1, 1, 135], // SW
    [-1, 0, 180], // W
    [-1, -1, 225], // NW
    [0, -1, 270], // N
    [1, -1, 315], // NE
  ];
  const hitAngles: number[] = [];
  for (const [dc, dr, deg] of rays) {
    for (let t = 1; t <= radius; t++) {
      const c = col + dc * t;
      const r = row + dr * t;
      if (c < 0 || c >= cols || r < 0 || r >= rows) break;
      if (hadData[r * cols + c] === 1) {
        hitAngles.push(deg);
        break;
      }
    }
  }
  const directions = hitAngles.length;
  if (directions === 0) return { directions: 0, oneSided: false };
  if (directions === 1) return { directions: 1, oneSided: true };
  // Largest empty arc between consecutive hit directions (wrapping 360°).
  hitAngles.sort((a, b) => a - b);
  let maxGap = 360 - hitAngles.at(-1)! + hitAngles[0];
  for (let k = 1; k < hitAngles.length; k++) {
    const gap = hitAngles[k] - hitAngles[k - 1];
    if (gap > maxGap) maxGap = gap;
  }
  // Data confined to an arc < 180° ⇒ the cell is not bracketed ⇒ one-sided.
  return { directions, oneSided: maxGap > 180 };
}

/** Median of the positive (measured) counts; 0 when none are measured. */
function medianMeasuredCount(counts: Uint32Array): number {
  const measured: number[] = [];
  for (const c of counts) if (c > 0) measured.push(c);
  if (measured.length === 0) return 0;
  measured.sort((a, b) => a - b);
  const mid = measured.length >> 1;
  return measured.length % 2 === 1 ? measured[mid] : (measured[mid - 1] + measured[mid]) / 2;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

/**
 * How to build a DTM again: the parameters it was built with and a run that
 * rebuilds it from the same points under other parameters. Recorded by the
 * terrain core cache for every DTM it hands out, and read by the DEM export's
 * sensitivity ensemble. It lives beside {@link DtmGrid} because both the core
 * cache and the DEM package already load this module.
 */
export interface DtmRebuild {
  readonly params: TerrainCoreParams;
  /** The terrain run over points still held. */
  readonly run?: DtmRun;
  /** Reads the points again first; the returned run holds them only while it is held. */
  readonly prepare?: (signal?: AbortSignal) => Promise<DtmRun>;
}

type DtmRun = (params: TerrainCoreParams, signal?: AbortSignal) => Promise<DtmGrid>;

const dtmRebuilds = new WeakMap<object, DtmRebuild>();

/** Record how `dtm` can be rebuilt. */
export function recordDtmRebuild(dtm: object, rebuild: DtmRebuild): void {
  dtmRebuilds.set(dtm, rebuild);
}

/** How `dtm` can be rebuilt, or null when nothing was recorded for it. */
export function dtmRebuildFor(dtm: object): DtmRebuild | null {
  return dtmRebuilds.get(dtm) ?? null;
}
