/**
 * spaceMetrics.ts
 *
 * Measurements for a NON-TERRAIN scan — an interior space (a room / 360 /
 * phone-LiDAR capture with a floor + ceiling) or a compact object — computed
 * in the detected up-frame. This is the space/object-appropriate analysis that
 * replaces terrain contours for scans `classifyScanShape` flags `nonTerrain`.
 *
 * Grounded in what phone room-scanning apps
 * surface: room dimensions, floor area, ceiling height, enclosed volume,
 * floor/wall/ceiling presence, storey count, and capture quality.
 *
 * HONESTY: every figure is derived from the points currently loaded / streamed
 * and may change as more streams in. Ceilings are often sparsely captured
 * (a known RoomPlan-style limitation), so ceiling height and enclosed volume
 * are approximate. No survey-grade / certified claims are made, and a point
 * cloud has no watertight interior — "enclosed volume" is floor area × ceiling
 * height, an envelope, not a solid measurement.
 *
 * Pure data, deterministic, O(sampled). A bounded consensus fit can
 * refine one pair of broad, parallel interior surfaces in a known unit.
 */

import { footprintRect, type Axis } from './scanShape';
import { ANGULAR_SUBSET_CAVEAT, objectMetrics } from './objectMetrics';
import { scalePositions } from './sourceScale';
// Re-exported so the Object-panel host reaches the ONE scaling implementation
// through the module that already owns the unit resolution.
export { positionsInMetres } from './sourceScale';
import { type LinearUnitScale, UNIT_FACTORS, knownUnit, unknownUnit } from '../units/units';
import { levelRanges, type SpaceLevel } from './space/levels';
import { indoorPlanePair, type IndoorPlanePair } from './space/indoorPlanePair';
import { denseFootprintBbox } from './space/floorplan/wallSlice';

// Exact metre→foot factor, single-sourced from the units module.
import { FT_PER_M } from '../units/units';

export const metresToFeet = (m: number): number => m * FT_PER_M;
export const sqMetresToSqFeet = (a: number): number => a * FT_PER_M * FT_PER_M;
export const cubicMetresToCubicFeet = (v: number): number => v * FT_PER_M * FT_PER_M * FT_PER_M;

/**
 * The foot printed beside metres in the object panel and the space report: the
 * US survey foot when the scan's linear unit is the US survey foot, otherwise
 * the international foot.
 */
export interface FootUnit {
  /** Feet per metre. */
  readonly perMetre: number;
  /** The unit symbol printed after the figure. */
  readonly label: 'ft' | 'US ft';
}
export const INTERNATIONAL_FOOT: FootUnit = { perMetre: FT_PER_M, label: 'ft' };
export const US_SURVEY_FOOT: FootUnit = { perMetre: 1 / UNIT_FACTORS.M_PER_US_FT, label: 'US ft' };

/** The foot that goes with a scan's linear unit scale. */
export function footForScale(scale: LinearUnitScale | undefined): FootUnit {
  return scale?.known && Math.abs(scale.metresPerUnit - UNIT_FACTORS.M_PER_US_FT) < 1e-9
    ? US_SURVEY_FOOT
    : INTERNATIONAL_FOOT;
}

/**
 * Decimal places for a "fine" area / volume figure, chosen from its MAGNITUDE.
 *
 * The object rows used two decimals unconditionally because a compact scan is
 * routinely under 1 m2 / 1 m3, where integer rounding erases the figure. Applied
 * to a 333,151,984 m3 bounding envelope derived from a 59k-point sample, the
 * same rule printed ten significant figures and claimed a cubic-centimetre
 * resolution the estimate does not have.
 */
export function fineDecimals(v: number): number {
  const a = Math.abs(v);
  if (a < 100) return 2;
  if (a < 10_000) return 1;
  return 0;
}

/**
 * A fine figure printed at the decimal count its magnitude supports, capped at
 * `maxDecimals` (2 for the metre column, 1 for the foot column, matching what
 * those columns have always printed at object scale). At zero decimals the
 * figure groups its thousands like the coarse rows.
 *
 * Only the printed digits change. The VALUE is the caller's, untouched.
 */
export function magnitudeFixed(v: number, maxDecimals: number): string {
  const d = Math.min(maxDecimals, fineDecimals(v));
  return d === 0 ? Math.round(v).toLocaleString('en-US') : v.toFixed(d);
}

/**
 * L × W × H, in metres. Length ≥ width, height vertical.
 *
 * L and W are the sides of the minimum-area rectangle around the horizontal
 * footprint, the same rectangle `classifyScanShape` measures its `aspect`
 * against (`footprintRect` in scanShape.ts). One definition of a footprint's
 * size for the whole subsystem, so the panel's L × W and the routing threshold
 * can never describe different rectangles.
 */
export interface SpaceDims {
  readonly lengthM: number;
  readonly widthM: number;
  readonly heightM: number;
}

export interface PlaneReport {
  readonly floorPresent: boolean;
  /** Floor plane area (m²) — null when no floor plane is detected. */
  readonly floorAreaM2: number | null;
  readonly ceilingPresent: boolean;
  /** Ceiling plane area (m²) — null when no ceiling is detected (open object). */
  readonly ceilingAreaM2: number | null;
  /** Share of perimeter footprint cells whose returns span most of the height. */
  readonly wallCoveragePct: number;
  /** Approximate count of dominant wall sides (0..4) — clearly an estimate. */
  readonly dominantWallDirections: number;
}

export interface CaptureQuality {
  /** Points actually used (after striding to the sample budget). */
  readonly sampledPointCount: number;
  /**
   * The LOADED / resident population the measured subset was drawn from. This
   * is what the viewer holds, NOT the file's declared point total: a
   * display-sampled load or a partially streamed cloud both report the resident
   * count here, so no consumer may label it "source" or "the full scan".
   */
  readonly sourcePointCount: number;
  /**
   * Points per m² of occupied footprint, describing the LOADED sample: the
   * measured count is scaled back up by the known stride (the points the
   * measured ones stand for over the points the stride visited, uniform
   * striding, so the ratio IS the stride; that count is sourcePointCount unless
   * a clip box or Withheld points make it smaller, see `densitySourceCount`).
   * Stray returns outside the dense footprint are dropped, not scaled. The
   * pre-v0.4.5 figure divided only the sample by the area, under-reporting
   * density by the stride factor (100× at stride 100).
   */
  readonly densityPerM2: number;
  /** Approximate mean point spacing (m), from the scan's areal density. */
  readonly meanSpacingM: number;
  /** Occupied footprint fraction (%) — coverage / completeness. */
  readonly coveragePct: number;
  /** Whether the scan carries per-point colour. */
  readonly hasRgb: boolean;
}

export interface SpaceMetrics {
  readonly spaceKind: 'interior' | 'object';
  readonly up: Axis;
  readonly dims: SpaceDims;
  /** Occupied-footprint area, m²: the plan cells any point covers (shown as "Footprint area"). */
  readonly floorAreaM2: number;
  /** Floor→ceiling height, m. Null without a clear ceiling, or when an interior has more than one level. */
  readonly ceilingHeightM: number | null;
  /** The levels of an interior with more than one, lowest first. */
  readonly levels?: readonly SpaceLevel[];
  /** Present when the ceiling height comes from a fitted floor and ceiling pair. */
  readonly indoorPlanePair?: IndoorPlanePair;
  /** Footprint area × ceiling height, m³. Only objects may fall back to a bounding envelope. */
  readonly enclosedVolumeM3: number | null;
  readonly planes: PlaneReport;
  /** Storey / level count from well-separated floor peaks (≥ ~2.2 m apart). */
  readonly storyCount: number;
  /**
   * How far a second floor-like surface lies above the lowest one, m. Present
   * on an interior without a clear ceiling, where the number of levels is not
   * determined and {@link storyCount} stays at 1.
   */
  readonly surfaceAboveM?: number;
  readonly quality: CaptureQuality;
  /**
   * The AUTHORITATIVE source-unit scale these figures were computed under,
   * carried on the result so every consumer (panel, report, PDF) reads the same
   * known/unknown verdict instead of guessing it from the factor's value. A
   * factor of 1 alone cannot tell a declared metre CRS from an unknown scan;
   * `SpaceMetricsParams.unitKnown` can, and it is resolved here once.
   */
  readonly linearUnit: LinearUnitScale;
  /**
   * The Mercator grid the scan is on, when its units are not ground metres.
   * Plan figures are then in source units, {@link linearUnit} is unknown and no
   * enclosed volume is given. Heights stay in metres, see {@link heightUnit}.
   */
  readonly groundGrid?: string;
  /** The vertical unit the heights were converted from; present with {@link groundGrid}. */
  readonly heightUnit?: LinearUnitScale;
  /** Honesty caveats + basis strings. */
  readonly reasons: readonly string[];
  /**
   * The same caveats as codes with their figures, one per entry of
   * {@link reasons} and in the same order, so a report in another language
   * can say them in that language. The English sentences stay in `reasons`.
   */
  readonly notes?: readonly SpaceNote[];
}

/** One caveat of {@link SpaceMetrics.reasons}, as a code and its figures. */
export type SpaceNote =
  | { readonly code: 'stream' }
  | { readonly code: 'stream-partial' }
  | { readonly code: 'unit-unverified' }
  | { readonly code: 'grid-not-ground'; readonly grid: string; readonly spaceKind: 'interior' | 'object'; readonly heightAssumed?: boolean }
  | { readonly code: 'too-few-points' }
  | { readonly code: 'stray-excluded'; readonly count: number }
  | {
      readonly code: 'density-scaled';
      readonly measured: number;
      readonly loaded: number;
      /** The loaded points the measured ones stand for, when fewer than `loaded`. */
      readonly scaled?: number;
      /** Whether a clip box limited `scaled`. */
      readonly clipped?: boolean;
    }
  | { readonly code: 'multiple-levels' }
  | { readonly code: 'close-surface' }
  | { readonly code: 'ceiling-approximate' }
  | { readonly code: 'ceiling-missing' }
  | { readonly code: 'levels-undetermined' }
  | { readonly code: 'walls-estimate' }
  | { readonly code: 'open-object' }
  /** An object measured on a strided subset: its angular coverage comes from that subset. */
  | { readonly code: 'angular-subset' };

/** The English density-scale caveat; the report's `noteDensityScaled*` words say the same. */
function densityScaledCaveat(n: Extract<SpaceNote, { code: 'density-scaled' }>): string {
  const i0 = (v: number): string => v.toLocaleString('en-US');
  const tail = 'Dimensions and footprint are measured on the same subset, so they can read slightly short of the full extent. ' +
    'The loaded sample is what the viewer holds, which may itself be a subset of the file.';
  if (n.scaled == null) {
    return `Density and spacing are scaled from a ${i0(n.measured)}-point measured subset ` +
      `to the ${i0(n.loaded)}-point loaded sample (uniform-stride assumption). ${tail}`;
  }
  const which = n.clipped ? 'the ones the clip box keeps, less any marked Withheld' : 'the ones not marked Withheld';
  return `Density and spacing are scaled from a ${i0(n.measured)}-point measured subset ` +
    `to ${i0(n.scaled)} of the ${i0(n.loaded)} loaded points: ${which} (uniform-stride assumption). ${tail}`;
}

/**
 * Resolve the source frame's linear-unit scale from the CRS-authority flag,
 * falling back to the legacy bare factor for callers that predate the flag.
 *
 * `unitKnown === true` is the CRS authority speaking, so a factor of exactly 1
 * is a DECLARED metre CRS and prints metres. `unitKnown === false` is an
 * explicit "not resolved" and is always unknown. When the flag is absent the
 * legacy bridge applies: a finite non-unit factor was supplied deliberately
 * from a known linear unit, while a bare 1 is ambiguous and fails closed to
 * unknown rather than fabricating a metre claim.
 */
export function resolveLinearUnitScale(
  unitToMetres: number | undefined,
  unitKnown: boolean | undefined,
): LinearUnitScale {
  const usable =
    unitToMetres != null && Number.isFinite(unitToMetres) && unitToMetres > 0
      ? unitToMetres
      : null;
  if (unitKnown === true) return knownUnit(usable ?? 1);
  if (unitKnown === false) return unknownUnit();
  return usable != null && usable !== 1 ? knownUnit(usable) : unknownUnit();
}

export interface SpaceMetricsParams {
  /** Detected up axis (from classifyScanShape). */
  readonly upAxis: Axis;
  /** Which presentation to lean on. */
  readonly spaceKind: 'interior' | 'object';
  /** Scale from source units to metres (default 1 — assume metres). */
  readonly unitToMetres?: number;
  /**
   * Scale from source units to metres on the VERTICAL axis. A compound CRS
   * states it separately from the horizontal one (a metre grid over
   * US-survey-foot heights); applying the horizontal factor to the height
   * reported a 3.00 m ceiling as 9.84 m, a 50 m² room as 492 m³ rather than
   * 150, and made STOREY_SEP_M compare metres against feet so floors 0.67 m
   * apart counted as separate storeys. Defaults to {@link unitToMetres},
   * which is every single-unit scan, so those figures do not move.
   */
  readonly verticalUnitToMetres?: number;
  /**
   * Whether the source linear unit is KNOWN — the CRS resolved a real linear
   * unit. When explicitly `false`, `unitToMetres` is an assume-metres
   * placeholder (an unknown-unit or CRS-less scan yields factor 1 for display),
   * so the figures cannot be asserted as metres: a unit-unverified caveat is
   * added to `reasons` so the panel and PDF disclose the assumption instead of
   * printing a bare "m" claim. `undefined` keeps the legacy "assume known"
   * behaviour (no caveat) for callers that predate the flag. Mirrors the
   * `crs.linearUnit !== 'unknown'` gate the lasso / measurement / legend seams
   * already apply.
   */
  readonly unitKnown?: boolean;
  /**
   * The Mercator grid the scan is on, when its units are not ground metres. The
   * plan axes are then left in source units and only the height is converted.
   * Ignored when {@link unitKnown} is false.
   */
  readonly groundGrid?: string;
  /** Whether the file declares no height unit, so heights use the grid's. Read with {@link groundGrid} only. */
  readonly heightUnitAssumed?: boolean;
  /** Whether the scan carries colour. */
  readonly hasRgb?: boolean;
  /** Honest loaded/resident count the measured subset was drawn from. */
  readonly sourcePointCount?: number;
  /**
   * The loaded points the measured ones stand for, when fewer than
   * `sourcePointCount`: under a clip box only the ones it keeps, and never the
   * Withheld points the gather read and left out. Scales density and spacing
   * only; `quality.sourcePointCount` stays the loaded count. Default
   * `sourcePointCount`; never above it.
   */
  readonly densitySourceCount?: number;
  /** Whether a clip box limited `densitySourceCount`, so the caveat names it. */
  readonly densitySourceClipped?: boolean;
  /**
   * True when the analysed points are the resident subset of a still-streaming
   * cloud, not the whole scan. Leads the caveats with the stronger "Preliminary
   * — partial stream" note so the figures are not read as final. Default false.
   */
  readonly residentOnly?: boolean;
  /** Max points to sample. Default 60000. */
  readonly maxSamples?: number;
  /** Footprint grid resolution (cells per axis). Default 48. */
  readonly gridN?: number;
}

/** The median of the `heights` within `reach` of `level`, or `level` when there are none. */
function medianNear(heights: ArrayLike<number>, level: number, reach: number): number {
  const near = Array.from(heights).filter((h) => Math.abs(h - level) <= reach).sort((a, b) => a - b);
  return near[near.length >> 1] ?? level;
}

/** Vertical band (fraction of height) that counts as floor / ceiling. */
const PLANE_BAND = 0.15;
const PLANE_COVER = 0.45;
/** Min separation (m) between storeys. */
const STOREY_SEP_M = 2.2;
const STREAM_CAVEAT =
  'Based on the points loaded in the viewer.';
/**
 * Stronger caveat for a genuine PARTIAL stream (only the resident octree nodes
 * were measured). The dimensions/areas/volumes are computed on a coarse, partial
 * subsample, so they can shift a lot as the cloud fills in — say so plainly and
 * lead with it (see ObjectPanel._caveats). Parallels the terrain assessment's
 * "Preliminary" partial-stream verdict.
 */
const PARTIAL_STREAM_CAVEAT =
  'Preliminary: only the streamed-in part of the scan has been measured so far; dimensions, areas and volumes will change as more loads. Let the full cloud stream in, then re-run.';
/**
 * Caveat for a scan whose source linear unit could not be confirmed as metres
 * (no CRS, or a CRS that names no resolved linear unit). The figures are then
 * computed on the file's OWN coordinates and reported in those units, not in
 * metres — this line says which units they are, and what to do about it.
 *
 * It used to say the figures "assume metres" while the panel printed them as
 * metres with a foot conversion beside them. A caveat that concedes an
 * assumption underneath a figure stated in metric units does not undo the
 * figure. Both surfaces now report source units, so the caveat describes what is
 * on screen. Recognised by ObjectPanel._caveats to surface it as the visible
 * lead. Parallels the measurement-trust "unknown CRS" gate and the space-report
 * PDF's "scale unverified — not asserted as metres" provenance line.
 */
const UNVERIFIED_UNIT_CAVEAT =
  'Coordinate units are unverified, so dimensions, areas, volumes and densities are reported in the source file\'s own units, not in metres. Confirm the source CRS to state them in metres.';

const HEIGHT_ASSUMED = 'The file declares no height unit, so heights assume the unit of the grid and are given in metres.';

/** Which figures of a report on a Mercator grid are in source units. The report's `noteGridInterior`, `noteGridInteriorAssumed` and `noteGridObject` say the same. */
const gridNotGroundCaveat = (grid: string, kind: 'interior' | 'object', heightAssumed: boolean): string => (kind === 'interior'
  ? `${grid} grid units are not ground metres, so plan dimensions, areas, spacing and density are in source units and no enclosed volume is given. ${heightAssumed ? HEIGHT_ASSUMED : 'Heights are in metres.'}`
  : `${grid} grid units are not ground metres, so dimensions, areas, volumes, spacing and density are in source units.`);

const upOffsets = (a: Axis): { v: number; h1: number; h2: number } => {
  if (a === 'x') return { v: 0, h1: 1, h2: 2 };
  if (a === 'y') return { v: 1, h1: 0, h2: 2 };
  return { v: 2, h1: 0, h2: 1 };
};

interface StoreyFloors {
  /** Lowest first. */
  readonly floors: number[];
  /** A second broad surface with a room above it lies less than a storey above the lowest floor. */
  readonly closeSurface: boolean;
}
/** Nearer the floor than this, a surface is furniture or uneven ground. */
const CLOSE_SURFACE_M = 1;
/** A surface with another one this close above it is a ceiling with its slab. */
const SLAB_M = 0.6;
/** A ceiling lies at least this far above its floor. */
const MIN_CEILING_M = 1.9;
/** Share of its storey's points a top ceiling holds. */
const TOP_CEILING_SHARE = 0.06;

/**
 * The floors of the storeys in the height histogram, lowest first. A storey is a strong FLOOR peak with
 * a genuine room above it AND a real floor-to-floor separation to the next one.
 *
 * Robustness rules (deterministic; tuned to avoid over-counting):
 *   - peaks must clear a mass threshold (local maxima of ≥25% of the tallest bin);
 *   - candidate floor peaks merge when closer than one storey (STOREY_SEP_M),
 *     keeping the stronger — so a single thick slab is one storey, not several;
 *   - a merged peak only counts as a storey when there is point MASS in the room
 *     above it (distinguishing a floor from a ceiling, which has nothing above);
 *   - to count a SECOND (or later) storey, there must additionally be a real
 *     floor-to-floor gap to the previous counted floor AND a separating interface
 *     (point mass — a ceiling/floor slab) BETWEEN the two levels. This stops a
 *     single tall room's ceiling (a strong high peak with empty space below it)
 *     from being mistaken for a second floor.
 */
function storeyFloors(hist: Float64Array, binW: number, minV: number, total: number): StoreyFloors {
  const B = hist.length;
  let maxC = 0;
  for (let i = 0; i < B; i++) if (hist[i] > maxC) maxC = hist[i];
  if (maxC <= 0) return { floors: [], closeSurface: false };
  const thresh = 0.25 * maxC;
  const peaks: Array<{ level: number; count: number }> = [];
  for (let i = 0; i < B; i++) {
    if (hist[i] < thresh) continue;
    const lft = i > 0 ? hist[i - 1] : -1;
    const rgt = i < B - 1 ? hist[i + 1] : -1;
    if (hist[i] >= lft && hist[i] >= rgt) peaks.push({ level: minV + (i + 0.5) * binW, count: hist[i] });
  }
  // Merge peaks closer than one storey, keeping the stronger.
  const merged: Array<{ level: number; count: number }> = [];
  for (const p of peaks) {
    const last = merged.at(-1);
    if (!last || p.level - last.level >= STOREY_SEP_M) merged.push({ ...p });
    else if (p.count > last.count) { last.level = p.level; last.count = p.count; }
  }
  /** Point mass within the half-open height band (lo, hi]. */
  const massBetween = (lo: number, hi: number): number => {
    let mass = 0;
    for (let i = 0; i < B; i++) {
      const lv = minV + (i + 0.5) * binW;
      if (lv > lo && lv <= hi) mass += hist[i];
    }
    return mass;
  };
  // Count floors with a room above; require a real gap AND a separating interface
  // (point mass) between successive counted floors.
  const MIN_ROOM_MASS = 0.02 * total; // a real room above the floor
  const MIN_INTERFACE_MASS = 0.01 * total; // a slab/ceiling separating two storeys
  const floors: number[] = [];
  let prevFloorLevel = -Infinity;
  for (const p of merged) {
    const roomAbove = massBetween(p.level + 0.5, p.level + 4.0);
    if (roomAbove <= MIN_ROOM_MASS) continue; // a ceiling, not a floor — skip
    if (floors.length === 0) {
      floors.push(p.level);
      prevFloorLevel = p.level;
      continue;
    }
    // Second+ storey: needs a genuine floor-to-floor gap AND a separating
    // interface (point mass) between the previous floor and this one.
    const gapOk = p.level - prevFloorLevel >= STOREY_SEP_M;
    const interfaceMass = massBetween(prevFloorLevel + 0.5, p.level - 0.5);
    if (gapOk && interfaceMass > MIN_INTERFACE_MASS) {
      floors.push(p.level);
      prevFloorLevel = p.level;
    }
  }
  const lowest = peaks[0]?.level ?? minV;
  // Walls fill every height about evenly, so the median bin is their share.
  const walls = [...hist].sort((a, b) => a - b)[B >> 1];
  const broad = peaks.filter((p) => p.count >= 2 * walls);
  const isCeiling = (level: number): boolean => broad.some((q) => q.level - level > 1.5 * binW && q.level - level <= SLAB_M);
  const closeSurface = broad.some((p) => p.level - lowest >= CLOSE_SURFACE_M && p.level - lowest < STOREY_SEP_M && !isCeiling(p.level)
    && massBetween(p.level + 0.5, p.level + 4.0) > MIN_ROOM_MASS);
  return { floors: floors.length > 0 ? floors : [minV], closeSurface };
}

/**
 * Whether the storey over `floor`, the highest one, has a ceiling in the
 * histogram. Every storey below adds points, so its ceiling is weighed against
 * its own storey, and has to stand out from the walls under it.
 */
function topStoreyCeiling(hist: Float64Array, binW: number, minV: number, floor: number): boolean {
  const from = Math.max(0, Math.ceil((floor + 0.5 - minV) / binW));
  const lowest = Math.max(from + 1, Math.ceil((floor + MIN_CEILING_M - minV) / binW));
  let total = 0;
  for (let i = from; i < hist.length; i++) total += hist[i];
  let peak = lowest;
  for (let i = lowest + 1; i < hist.length; i++) if (hist[i] > hist[peak]) peak = i;
  if (peak >= hist.length || hist[peak] < TOP_CEILING_SHARE * total) return false;
  let walls = 0;
  for (let i = from; i < peak; i++) walls += hist[i];
  return hist[peak] >= 2 * (walls / (peak - from));
}

export function spaceMetrics(
  positions: Float32Array | ReadonlyArray<number>,
  params: SpaceMetricsParams,
): SpaceMetrics {
  const up = params.upAxis;
  const spaceKind = params.spaceKind;
  const horizontal = params.unitToMetres && params.unitToMetres > 0 ? params.unitToMetres : 1;
  const grid = params.unitKnown === false ? undefined : params.groundGrid;
  const u2m = grid === undefined ? horizontal : 1;
  // The vertical factor falls back to the horizontal one, so a caller that
  // does not know about compound units keeps its previous behaviour exactly.
  const v2m = params.verticalUnitToMetres && params.verticalUnitToMetres > 0
    ? params.verticalUnitToMetres
    : horizontal;
  const hasRgb = params.hasRgb === true;
  const gridN = Math.max(8, Math.floor(params.gridN ?? 48));
  const maxSamples = Math.max(100, Math.floor(params.maxSamples ?? 60_000));
  const n = Math.floor(positions.length / 3);
  const sourcePointCount = params.sourcePointCount ?? params.densitySourceCount ?? n;
  const densitySourceCount =
    params.densitySourceCount != null && Number.isFinite(params.densitySourceCount)
      ? Math.min(params.densitySourceCount, sourcePointCount)
      : sourcePointCount;

  const linearUnit = grid === undefined ? resolveLinearUnitScale(params.unitToMetres, params.unitKnown) : unknownUnit();
  const onGrid = grid === undefined ? {} : { groundGrid: grid, heightUnit: knownUnit(v2m) };

  const reasons: string[] = [params.residentOnly ? PARTIAL_STREAM_CAVEAT : STREAM_CAVEAT];
  const notes: SpaceNote[] = [{ code: params.residentOnly ? 'stream-partial' : 'stream' }];
  // Fail closed on an unverified scale: when the caller knows the linear unit is
  // NOT resolved, every metre figure below is an assume-metres default, so
  // disclose it rather than let "X m" read as a confirmed metric claim. Pushed
  // after the stream caveat so `reasons[0]` (the partial-stream lead contract)
  // is untouched; the panel promotes this caveat to the visible lead itself.
  if (params.unitKnown === false) { reasons.push(UNVERIFIED_UNIT_CAVEAT); notes.push({ code: 'unit-unverified' }); }
  if (grid !== undefined) {
    const heightAssumed = spaceKind === 'interior' && params.heightUnitAssumed === true;
    reasons.push(gridNotGroundCaveat(grid, spaceKind, heightAssumed));
    notes.push({ code: 'grid-not-ground', grid, spaceKind, ...(heightAssumed ? { heightAssumed } : {}) });
  }
  const blankQuality: CaptureQuality = {
    sampledPointCount: 0, sourcePointCount, densityPerM2: 0,
    meanSpacingM: 0, coveragePct: 0, hasRgb,
  };
  const blank: SpaceMetrics = {
    spaceKind, up,
    dims: { lengthM: 0, widthM: 0, heightM: 0 },
    floorAreaM2: 0, ceilingHeightM: null, enclosedVolumeM3: null,
    planes: { floorPresent: false, floorAreaM2: null, ceilingPresent: false, ceilingAreaM2: null, wallCoveragePct: 0, dominantWallDirections: 0 },
    storyCount: 0, quality: blankQuality, linearUnit, ...onGrid,
    reasons: [...reasons, 'Too few points to measure this space yet.'],
    notes: [...notes, { code: 'too-few-points' }],
  };
  if (n < 16) return blank;

  const { v: vOff, h1: h1Off, h2: h2Off } = upOffsets(up);
  const stride = Math.max(1, Math.floor(n / maxSamples));

  let H1: number[] = [], H2: number[] = [], V: number[] = [];
  // Points the local stride visited: n over this count is that stride.
  let visited = 0;
  for (let i = 0; i < n; i += stride) {
    visited++;
    const b = i * 3;
    const h1 = positions[b + h1Off] * u2m, h2 = positions[b + h2Off] * u2m, vv = positions[b + vOff] * v2m;
    if (!Number.isFinite(h1) || !Number.isFinite(h2) || !Number.isFinite(vv)) continue;
    H1.push(h1); H2.push(h2); V.push(vv);
  }
  if (V.length < 16) return blank;

  // ── Dense-footprint clip — the SAME rule the floor-plan slice applies ──
  // 360 scans trail sparse stray returns ("noise arms") tens of metres past
  // the building. The floor plan clips them before tracing walls; until
  // v0.4.5 the panel did NOT, so the panel's L × W (PCA over everything,
  // arms included) could disagree with the plan sheet's extents by 2×. Both
  // now measure the same dense footprint, and the exclusion is reported.
  let clippedCount = 0;
  const denseBox = denseFootprintBbox(H1, H2);
  if (denseBox) {
    const [bx0, by0, bx1, by1] = denseBox;
    const fH1: number[] = [], fH2: number[] = [], fV: number[] = [];
    for (let i = 0; i < V.length; i++) {
      if (H1[i] < bx0 || H1[i] > bx1 || H2[i] < by0 || H2[i] > by1) continue;
      fH1.push(H1[i]); fH2.push(H2[i]); fV.push(V[i]);
    }
    // Only ever REMOVE outliers — keep the raw sample if the clip would eat
    // most of the scan (pathological distribution).
    if (fV.length >= Math.max(16, V.length * 0.5)) {
      clippedCount = V.length - fV.length;
      H1 = fH1; H2 = fH2; V = fV;
    }
  }
  if (clippedCount > 0) {
    notes.push({ code: 'stray-excluded', count: clippedCount });
    reasons.push(
      `${clippedCount.toLocaleString('en-US')} stray return(s) outside the dense footprint were excluded: dimensions describe the scanned space, matching the floor-plan sheet.`,
    );
  }

  let minH1 = Infinity, maxH1 = -Infinity, minH2 = Infinity, maxH2 = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let i = 0; i < V.length; i++) {
    if (H1[i] < minH1) minH1 = H1[i];
    if (H1[i] > maxH1) maxH1 = H1[i];
    if (H2[i] < minH2) minH2 = H2[i];
    if (H2[i] > maxH2) maxH2 = H2[i];
    if (V[i] < minV) minV = V[i];
    if (V[i] > maxV) maxV = V[i];
  }
  const m = V.length;

  const ex1 = Math.max(0, maxH1 - minH1);
  const ex2 = Math.max(0, maxH2 - minH2);
  const exV = Math.max(0, maxV - minV);

  // ── Oriented dimensions (footprint rectangle, height from the vertical AABB) ──
  // The sides of the minimum-area rectangle around the clipped footprint, from
  // the same helper `classifyScanShape` measures `aspect` against, so the
  // panel's L × W and the size the router thresholds describe one rectangle.
  //
  // Until v0.6.6 this pair came from a local 2-D PCA: the covariance
  // eigenvectors set the rectangle's direction, then the projections onto them
  // set its sides. An isotropic footprint has no principal direction, since a
  // square room and a circular scan both have covariance c*I, so the direction
  // came from sampling noise and the rectangle drifted toward the footprint's
  // diagonal. The 8 x 8 x 4 m fixture in spaceMetrics.test.ts reported
  // 11.31 x 11.17 m, its diagonal, and two samplings of one room disagreed.
  const fp = footprintRect(H1, H2);
  const dims: SpaceDims = { lengthM: fp.longSide, widthM: fp.shortSide, heightM: exV };

  // ── Footprint occupancy grid + per-cell vertical span ──
  // Size the grid to the data: cells finer than the point spacing would leave
  // gaps and undercount floor area, so derive a target cell ≈ 2× the floor's
  // horizontal spacing (estimated from the floor-band point count), capped at
  // the requested resolution.
  const band0 = PLANE_BAND * exV;
  let floorBandPts = 0;
  for (let i = 0; i < m; i++) if (V[i] <= minV + band0) floorBandPts++;
  const bboxArea = ex1 * ex2;
  let cols = gridN, rows = gridN;
  if (floorBandPts > 0 && bboxArea > 0) {
    const targetCell = 2 * Math.sqrt(bboxArea / floorBandPts);
    if (targetCell > 0) {
      cols = Math.min(gridN, Math.max(4, Math.round(ex1 / targetCell)));
      rows = Math.min(gridN, Math.max(4, Math.round(ex2 / targetCell)));
    }
  }
  const cellW = ex1 > 0 ? ex1 / cols : 1;
  const cellH = ex2 > 0 ? ex2 / rows : 1;
  // The 1 above is a divisor placeholder that keeps the binning below from
  // dividing by zero on an axis with no extent. It is not a measured cell size,
  // so it must not become one: a footprint with no extent in either horizontal
  // axis encloses no area. Multiplying the placeholder out gave a cloud of
  // coincident points a floor of 1 m² — and, through `densityPerM2` and
  // `meanSpacingM` below, a point density and a spacing derived from it.
  const cellArea = ex1 > 0 && ex2 > 0 ? cellW * cellH : 0;
  const zMin = new Float32Array(cols * rows).fill(Infinity);
  const zMax = new Float32Array(cols * rows).fill(-Infinity);
  const occ = new Uint8Array(cols * rows);
  for (let i = 0; i < m; i++) {
    let c = Math.floor((H1[i] - minH1) / cellW); if (c < 0) c = 0; else if (c >= cols) c = cols - 1;
    let r = Math.floor((H2[i] - minH2) / cellH); if (r < 0) r = 0; else if (r >= rows) r = rows - 1;
    const idx = r * cols + c;
    occ[idx] = 1;
    if (V[i] < zMin[idx]) zMin[idx] = V[i];
    if (V[i] > zMax[idx]) zMax[idx] = V[i];
  }
  let occupied = 0;
  for (const o of occ) if (o) occupied++;
  const floorAreaM2 = occupied * cellArea;
  const coveragePct = (100 * occupied) / (cols * rows);

  // ── Height histogram (density over vertical extent) — the primary signal ──
  // Built before plane detection so floor/ceiling are picked from density-weighted
  // peaks (where the point MASS sits), which survives a cluttered floor or a
  // partial ceiling far better than a raw per-cell band-coverage test alone.
  const B = 64;
  const binW = exV > 0 ? exV / B : 1;
  const hist = new Float64Array(B);
  for (let i = 0; i < m; i++) {
    let bi = Math.floor((V[i] - minV) / binW); if (bi < 0) bi = 0; else if (bi >= B) bi = B - 1;
    hist[bi]++;
  }
  /** Bin (level) of the strongest histogram peak within [loFrac, hiFrac). */
  const peakBin = (loFrac: number, hiFrac: number): { bin: number; count: number; level: number } => {
    const loB = Math.floor(loFrac * B), hiB = Math.min(B, Math.ceil(hiFrac * B));
    let bi = loB, best = -1;
    for (let i = loB; i < hiB; i++) if (hist[i] > best) { best = hist[i]; bi = i; }
    return { bin: bi, count: best, level: minV + (bi + 0.5) * binW };
  };

  // ── Floor / ceiling planes ──
  // Per-cell band coverage (does each footprint cell carry a return near the very
  // bottom / top of the extent?) — kept as a corroborating signal.
  const band = PLANE_BAND * exV;
  const floorHi = minV + band;
  const ceilLo = maxV - band;
  // Walk cells by (r, c) so each cell knows whether it sits on the footprint
  // EDGE — a real ceiling is a horizontal surface over the room, so its returns
  // land on INTERIOR cells too, while wall tops reach the top band only on
  // perimeter cells. Counting interior ceiling cells separately lets the
  // ceiling test reject wall mass (a 360 scan of an open-top space otherwise
  // "detects" a ceiling that is not there — v0.4.5 vertical-axis bug).
  let floorCells = 0, ceilCells = 0, interiorOcc = 0, ceilInteriorCells = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!occ[idx]) continue;
      if (zMin[idx] <= floorHi) floorCells++;
      const hitsCeil = zMax[idx] >= ceilLo;
      if (hitsCeil) ceilCells++;
      const edge =
        c === 0 || c === cols - 1 || r === 0 || r === rows - 1 ||
        !occ[idx - 1] || !occ[idx + 1] ||
        (r > 0 && !occ[idx - cols]) || (r < rows - 1 && !occ[idx + cols]);
      if (!edge) {
        interiorOcc++;
        if (hitsCeil) ceilInteriorCells++;
      }
    }
  }
  const floorCoverage = occupied > 0 ? floorCells / occupied : 0;
  const ceilCoverage = occupied > 0 ? ceilCells / occupied : 0;

  // Density-weighted peaks: the dominant low-band and high-band histogram peaks.
  // A peak is "strong" when it carries a meaningful share of the total mass,
  // so a sparsely-captured (partial) ceiling or a clutter-occluded floor — which
  // a raw coverage test can miss — is still found by the mass it concentrates.
  const PEAK_MASS_FRACTION = 0.04; // ≥4% of points in one ~1/64-extent bin
  const massThresh = PEAK_MASS_FRACTION * m;
  /**
   * The floor is the LOWEST strong peak of the lower band and the ceiling the
   * HIGHEST strong peak of the upper band: a strong local maximum carrying at
   * least `massThresh`. The single fullest bin is the fallback only. A bed or
   * table top concentrates its mass in one bin while a floor that is not quite
   * level spreads over two, so "fullest" took furniture for the floor and
   * printed a 1.9 m ceiling height for a 2.45 m room.
   */
  const strongPeakBin = (loFrac: number, hiFrac: number, fromTop: boolean): { bin: number; count: number; level: number } => {
    const loB = Math.floor(loFrac * B), hiB = Math.min(B, Math.ceil(hiFrac * B));
    const isPeak = (i: number): boolean =>
      hist[i] >= massThresh && (i === 0 || hist[i] >= hist[i - 1]) && (i === B - 1 || hist[i] >= hist[i + 1]);
    if (fromTop) {
      for (let i = hiB - 1; i >= loB; i--) if (isPeak(i)) return { bin: i, count: hist[i], level: minV + (i + 0.5) * binW };
    } else {
      for (let i = loB; i < hiB; i++) if (isPeak(i)) return { bin: i, count: hist[i], level: minV + (i + 0.5) * binW };
    }
    return peakBin(loFrac, hiFrac);
  };
  const floorPeak = strongPeakBin(0, 0.45, false);
  const ceilPeak = strongPeakBin(0.55, 1, true);
  const floorPeakStrong = exV > 0 && floorPeak.count >= massThresh;
  const ceilPeakStrong = exV > 0 && ceilPeak.count >= massThresh && ceilPeak.bin > floorPeak.bin;

  // Floor present when EITHER a strong low peak OR good band coverage says so.
  const floorPresent = exV > 0 && (floorPeakStrong || floorCoverage >= PLANE_COVER);
  const { floors, closeSurface } = storeyFloors(hist, binW, minV, m);
  const topCeiling = spaceKind === 'interior' && floors.length > 1
    && topStoreyCeiling(hist, binW, minV, floors.at(-1)!);
  // Interior-cell evidence gate for the ceiling: when the footprint has interior
  // cells at all, require that a meaningful share of them carry a top-band
  // return. Wall tops alone (perimeter-only top-band mass) must never read as a
  // ceiling. Degenerate grids with no interior cells skip the gate rather than
  // false-negative a tiny room.
  const ceilInteriorOk =
    interiorOcc === 0 || ceilInteriorCells >= Math.max(2, 0.05 * interiorOcc);
  // Ceiling present (requires a floor) when EITHER a strong, separated high peak
  // OR good band coverage says so — AND the interior-cell evidence holds.
  const ceilingPresent =
    exV > 0 && floorPresent && ceilInteriorOk && (ceilPeakStrong || topCeiling || ceilCoverage >= PLANE_COVER);

  // ── Ceiling height from the density-weighted floor / ceiling peaks ──
  let ceilingHeightM: number | null = null;
  if (ceilingPresent) {
    const floorLevel = floorPeak.level;
    const ceilingLevel = ceilPeak.level;
    const h = ceilingLevel - floorLevel;
    if (h > 0) ceilingHeightM = h;
  }

  // ── Walls: perimeter footprint cells whose returns span most of the height ──
  let perim = 0, wallCells = 0;
  const sideCount = [0, 0, 0, 0]; // left(-h1), right(+h1), front(-h2), back(+h2)
  const wallSpan = 0.6 * exV;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      if (!occ[idx]) continue;
      const edge =
        c === 0 || c === cols - 1 || r === 0 || r === rows - 1 ||
        !occ[idx - 1] || !occ[idx + 1] ||
        (r > 0 && !occ[idx - cols]) || (r < rows - 1 && !occ[idx + cols]);
      if (!edge) continue;
      perim++;
      if (exV > 0 && zMax[idx] - zMin[idx] >= wallSpan) {
        wallCells++;
        const dl = c, dr = cols - 1 - c, df = r, db = rows - 1 - r;
        const mn = Math.min(dl, dr, df, db);
        if (mn === dl) sideCount[0]++;
        else if (mn === dr) sideCount[1]++;
        else if (mn === df) sideCount[2]++;
        else sideCount[3]++;
      }
    }
  }
  const wallCoveragePct = perim > 0 ? (100 * wallCells) / perim : 0;
  let dominantWallDirections = 0;
  if (wallCells > 0) {
    const sideThresh = Math.max(2, 0.1 * wallCells);
    for (const s of sideCount) if (s >= sideThresh) dominantWallDirections++;
  }

  // ── Storey / level count ──
  // Multi-storey claims are gated on a detected ceiling: without any top
  // surface the histogram peaks are wall / clutter mass, and the live v0.4.4
  // bug showed an open-top space reporting 3 storeys. One floor ⇒ one storey,
  // never more, until a ceiling is actually captured.
  const rawStoreys = floors.length;
  const storyCount =
    spaceKind === 'interior' && !ceilingPresent ? Math.min(rawStoreys, 1) : rawStoreys;
  // The surface above is still reported: under a pitched or open roof it can be a floor.
  const stacked = spaceKind === 'interior' && rawStoreys > storyCount ? levelRanges(V, floors) : [];
  const surfaceAboveM = stacked.length > 1 ? stacked[1].floorM - medianNear(V, floors[0], binW / 2) : undefined;

  // Across levels, the lowest floor and the highest ceiling belong to no one room.
  const multipleLevels = spaceKind === 'interior' && storyCount > 1;
  if (multipleLevels) ceilingHeightM = null;
  const levels = multipleLevels ? levelRanges(V, floors) : [];

  // The fit's thresholds are in metres, so both scales must be known, and the
  // sample must not be the resident part of a stream. Otherwise the peaks stand.
  const known = (k: number | undefined): boolean => Number.isFinite(k ?? 1) && (k ?? 1) > 0;
  const canFit = spaceKind === 'interior' && storyCount === 1 && ceilingHeightM !== null
    && params.unitKnown === true && grid === undefined && !params.heightUnitAssumed && !params.residentOnly
    && known(params.unitToMetres) && known(params.verticalUnitToMetres);
  const pair = canFit ? indoorPlanePair({
    x: H1, y: H2, z: V, minX: minH1, minY: minH2, minZ: minV, width: ex1, depth: ex2,
  }, ceilingHeightM!) : null;
  if (pair) ceilingHeightM = pair.upAxisHeightM;

  // ── Enclosed volume (envelope) ──
  // GATED on a detected ceiling for interiors: "floor area × ceiling height"
  // is only honest when a ceiling exists. The old OBB-envelope fallback printed
  // a confident m³ figure on the same panel that said "ceiling not detected"
  // (live v0.4.4 bug: 1,750 m³ on an open-top space) — interiors now report
  // null instead, matching the reason string below. Objects keep the envelope
  // fallback, which their reason string has always described as an envelope.
  let enclosedVolumeM3: number | null;
  if (grid !== undefined) {
    // A plan area in source units has no volume in cubic metres.
    enclosedVolumeM3 = null;
  } else if (ceilingHeightM != null) {
    enclosedVolumeM3 = floorAreaM2 * ceilingHeightM;
  } else if (spaceKind === 'object') {
    // Open object: fall back to the OBB envelope volume (in metres).
    const om = objectMetrics(u2m === 1 ? positions : scalePositions(positions, u2m), { maxSamples });
    enclosedVolumeM3 = om.envelopeVolumeM3 > 0 ? om.envelopeVolumeM3 : dims.lengthM * dims.widthM * dims.heightM;
  } else {
    enclosedVolumeM3 = null;
  }

  // ── Capture quality ──
  // Density must describe the SCAN, not the sample: the gather + the local
  // stride both subsample uniformly, so the source count over the points the
  // local stride visited is exactly the combined stride and scales the density
  // back. A bare `m / floorAreaM2` would under-report a stride-100 scan
  // 100×. The visited count is taken before the stray clip:
  // strays dropped there are not a stride, so an unstrided read keeps scale 1.
  // Guarded ≥ 1 so a caller passing a stale/smaller sourcePointCount can
  // never silently SHRINK the measured density. The scale reads the points the
  // measured ones stand for, which a clip box or Withheld points can make
  // fewer than the loaded count the Points row shows.
  const sampleScale = densitySourceCount > visited ? densitySourceCount / visited : 1;
  const densityPerM2 = floorAreaM2 > 0 ? (m * sampleScale) / floorAreaM2 : 0;
  const meanSpacingM = densityPerM2 > 0 ? Math.sqrt(1 / densityPerM2) : 0;
  const quality: CaptureQuality = {
    sampledPointCount: m, sourcePointCount, densityPerM2, meanSpacingM, coveragePct, hasRgb,
  };
  if (sampleScale > 1) {
    const note: SpaceNote = densitySourceCount < sourcePointCount
      ? {
          code: 'density-scaled', measured: m, loaded: sourcePointCount,
          scaled: densitySourceCount, clipped: params.densitySourceClipped === true,
        }
      : { code: 'density-scaled', measured: m, loaded: sourcePointCount };
    notes.push(note);
    reasons.push(densityScaledCaveat(note));
  }

  if (spaceKind === 'interior') {
    if (multipleLevels) {
      reasons.push('More than one level was detected (for example storeys, a mezzanine, stair landings or high racks), so no single ceiling height or volume is given. Put a clip box around one level, or around an area with a clear view from floor to ceiling.');
      notes.push({ code: 'multiple-levels' });
    } else if (ceilingPresent) {
      reasons.push('Ceilings are often sparsely captured: ceiling height and enclosed volume are approximate.');
      notes.push({ code: 'ceiling-approximate' });
    } else {
      reasons.push('No clear ceiling captured yet: height and volume are unavailable until the top surface is scanned.');
      notes.push({ code: 'ceiling-missing' });
      if (surfaceAboveM !== undefined) {
        reasons.push('A second floor-like surface lies above the lowest one and no clear ceiling was found, so the number of levels was not determined. To measure one level, put a clip box around it.');
        notes.push({ code: 'levels-undetermined' });
      }
    }
    if (closeSurface) {
      reasons.push('Another broad surface lies a short way above the lowest one, as with a ground floor above outside ground, or a split level. Heights start at the lowest surface. To measure from the higher one, put a clip box around the part above it.');
      notes.push({ code: 'close-surface' });
    }
    reasons.push('Wall and plane figures are pragmatic estimates, not a certified survey.');
    notes.push({ code: 'walls-estimate' });
  } else {
    reasons.push('Open object: enclosed volume is a bounding-box envelope, not a solid measurement.');
    notes.push({ code: 'open-object' });
    if (sampleScale > 1) {
      reasons.push(ANGULAR_SUBSET_CAVEAT);
      notes.push({ code: 'angular-subset' });
    }
  }

  return {
    spaceKind, up, dims, floorAreaM2, ceilingHeightM, enclosedVolumeM3,
    ...(levels.length > 0 ? { levels } : {}),
    ...(pair ? { indoorPlanePair: pair } : {}),
    planes: {
      floorPresent,
      floorAreaM2: floorPresent ? floorCells * cellArea : null,
      ceilingPresent,
      ceilingAreaM2: ceilingPresent ? ceilCells * cellArea : null,
      wallCoveragePct, dominantWallDirections,
    },
    storyCount, ...(surfaceAboveM !== undefined ? { surfaceAboveM } : {}), quality, linearUnit, ...onGrid, reasons, notes,
  };
}
