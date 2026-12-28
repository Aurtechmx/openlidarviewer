/**
 * types.ts
 *
 * The measurement toolkit's data model — a discriminated set over the six
 * measurement kinds. Pure data: no three.js, no DOM, so it is unit-tested in
 * Node alongside `geometry.ts`.
 *
 * Coordinates in `Measurement.points` are LOCAL (render-space) — the same
 * space the cloud's positions live in. Derived values (length, area, angle …)
 * are never stored; `geometry.ts` recomputes them from `points`, so an edit
 * always stays consistent and there is a single source of truth.
 */

import type { LayerUpBasis } from '../../geo/frame/layerUpFrame';
import type { VerticalReference } from '../../geo/height';
import type { Vec3 } from '../navMath';
import type { MeasurementTrust } from './measurementTrust';
import type { ProfileProvenance } from './profileProvenance';
import type { ProfileFileRead } from '../../science/profileFileRead';
import type { ProfileSheetFields } from '../../model/deliverableFields';
import type { WithheldReadCounts } from '../../science/withheldCounts';
import type { SourceRecord } from '../../model/sourceRecord';
import type { WorkOwnership } from '../../model/workOwnership';

export type { Vec3 };
/** The restore check on a stored volume record lives beside the record's type. */
export {
  checkedVolumeFigures,
  checkedVolumeRecord,
  footprintVolumeReason,
  savedVolumeFigures,
  unitCheckedVolumeRecord,
  volumeUnitFactorsOf,
  withVolumeUnits,
  volumeFieldsProblem,
  volumeFiguresProblem,
  volumeFootprintPlanVerdict,
  volumeMethodHasShares,
  withheldVolumeRecord,
} from './volumeRecordCheck';
export type { MeasurementTrust };
/** How a footprint share is printed, for the exports that print one. */
export { equalAreaBaseClause, equalAreaFillPercent, interpolatedSharePercent, outsideSharePercent, sharePercent } from './volumeSupportRules';

/** The measurement kinds the toolkit supports. */
export type MeasurementKind =
  | 'distance'
  | 'polyline'
  | 'area'
  | 'height'
  | 'angle'
  | 'slope'
  /**
   * Cross-section / profile — a 2-point measurement that exposes the
   * full geometry of a line through space: 3D length, horizontal length,
   * vertical drop, and grade. The two endpoints define a profile line; a
   * future iteration will sample point-cloud heights along the line and
   * render a height-distance chart, persisted with the measurement. The
   * scalar fields land here first so the kind, its picker entry, and the
   * session schema are stable.
   */
  | 'profile'
  /**
   * Box — a 2-point axis-aligned bounding-box measurement. The two
   * picked points are opposite corners of a diagonal; the box is
   * normalised per-axis (so any pick direction yields the same box).
   * Headline shows width × depth × height + volume. Powers the
   * Box-clipping inspector toggle and provides the polygon for the
   * upcoming volume cut/fill measurement.
   */
  | 'box'
  /**
   * Volume — polygon footprint + horizontal reference plane → cubic
   * metres of fill (above plane) and cut (below plane). Open-ended
   * vertex count like `area`; the reference Z and the per-point
   * cut/fill bucket are computed by `volumeCutFill` against the loaded
   * cloud's positions. The flagship v0.3.7 surveyor capability.
   */
  | 'volume';

/**
 * Whether a geographic (degree) frame refuses this kind's figure. Every kind
 * whose number mixes degree X/Y with a linear Z is refused: lengths, areas,
 * grades, profiles, boxes, volumes and angles. A 3D angle is invariant under
 * uniform scaling only, so an arm mixing degree horizontal with linear
 * vertical gives a physically wrong angle. Only a pure-vertical height, a
 * difference along up in the Z unit, is kept. The live grade and every export
 * read this one rule.
 */
export function geographicRefusesKind(kind: MeasurementKind): boolean {
  return kind !== 'height';
}

/**
 * Kinds whose figure reads Z as a positive-up local elevation: a height, a
 * grade, a profile's rise and a volume's cut/fill. A frame with no valid local
 * vertical (geocentric, depth-positive-down) refuses these, whatever its
 * horizontal frame allows.
 */
export function verticalRefusesKind(kind: MeasurementKind): boolean {
  return kind === 'height' || kind === 'slope' || kind === 'profile' || kind === 'volume';
}

/**
 * THE kind refusal, from the frame's two canonical permissions
 * (`SpatialContext.horizontalMetricRefused` / `verticalMetricRefused`): the
 * sentence a refused figure prints in place of its number, or null when it is
 * allowed. The live grade, the overlay labels and the exports share this one
 * rule, so a figure the panel withholds never leaves in a file. `verticalScaleInvalid` is a declared vertical unit that cannot be
 * read (`SpatialContext.verticalScaleState === 'invalid'`): every kind's
 * headline reads Z at that scale (a height directly; a 3D length, tilted area,
 * angle, grade, profile, box or volume through it), so every kind is refused.
 * Purely horizontal figures survive in the exports (see `measurementExport`).
 */
export function frameRefusalText(kind: MeasurementKind, horizontalRefused: boolean, verticalRefused = false, verticalScaleInvalid = false): string | null {
  if (verticalRefused && verticalRefusesKind(kind)) return VERTICAL_NOT_AVAILABLE;
  if (horizontalRefused && geographicRefusesKind(kind)) return GEOGRAPHIC_NOT_AVAILABLE;
  if (verticalScaleInvalid) return VERTICAL_SCALE_NOT_AVAILABLE;
  return null;
}

/**
 * What a published surface (PDF row, CSV/GeoJSON note, KML description,
 * report finding) prints in place of a figure the live tool refuses on a
 * geographic frame. One string so every export reads the same.
 */
export const GEOGRAPHIC_NOT_AVAILABLE =
  'not available: horizontal CRS units are not ground distances (geographic degrees, world or ocean-wide Mercator grid or geocentric frame)';

/**
 * What a published surface prints in place of a figure that needs a local
 * vertical the frame does not have (a geocentric Z axis, or a depth-down one).
 */
export const VERTICAL_NOT_AVAILABLE =
  'not available: the frame has no valid local vertical (geocentric axis or depth-positive-down reference), so this is not an elevation figure';

/**
 * What a figure prints when the source declares a vertical unit that cannot be
 * read (an angular unit, or a zero, negative or non-finite factor). Heights
 * have no metres value, and neither does any figure that combines them.
 */
export const VERTICAL_SCALE_NOT_AVAILABLE =
  'not available: height unit could not be interpreted; metric height unavailable, and so is any figure that uses it';

/** Unit system for displayed values; toggled live from the Measurements panel. */
export type UnitSystem = 'metric' | 'imperial';

/**
 * A single height-vs-distance sample along a profile transect. NaN
 * `height` means "no points were near this bin" — the chart renders the
 * gap as a discontinuity rather than interpolating a phantom value.
 * See `profileSampler.ts`.
 */
export interface ProfileChartSample {
  /** Distance from the profile's start, measured in the horizontal plane. */
  distance: number;
  /** Elevation at this distance, measured along the world up vector. */
  height: number;
  /**
   * Corridor point count behind this bin's elevation estimate. Optional so a
   * measurement loaded from a pre-v0.4.5 session file (recorded before the
   * sampler stored counts) still validates; consumers (the profile CSV)
   * render an honest blank rather than a fabricated 0.
   */
  count?: number;
}

/**
 * Volume measurement result — populated by the controller from
 * `volumeCutFill` against the loaded cloud when the polygon commits.
 * Persisted so the headline can read its cut / fill / net without
 * re-sampling and so the PDF report has a stable record to include.
 */
/**
 * UNIT CONTRACT: a VolumeRecord stores volumes in the cloud's NATIVE (render /
 * source) linear units cubed — NOT cubic metres — exactly like every other
 * measurement. Display and export convert with `unitToMetres³`
 * (`formatVolumeRender`, the chain aggregator, and `measurementExport`'s volume
 * branch all do this). For a metre-based CRS native³ == m³; for a foot CRS it is
 * ft³. Storing native keeps one conversion seam at the boundary.
 */
/** The saved figures a withheld record keeps for recovery only. See `VolumeRecord.withheldFigures`. */
export interface WithheldVolumeFigures {
  readonly fill?: number;
  readonly cut?: number;
  readonly net?: number;
  readonly coverageFraction?: number;
  readonly interpolatedFraction?: number;
  readonly excludedFraction?: number;
  readonly gridAuthority?: 'measured' | 'preview' | 'withheld';
  readonly crossCheck?: { readonly fill: number; readonly cut: number; readonly net: number; readonly method: string };
  /** The saved footprint area, kept only when it did not match the footprint ring. */
  readonly footprintArea?: number;
}

export interface VolumeRecord {
  /**
   * Fill above the reference plane, native render units³ (×unitToMetres³ →
   * m³). Absent exactly when `gridAuthority` is `'withheld'`: a withheld
   * lasso carries no volume figure at all rather than a borrowed one.
   */
  fill?: number;
  /** Cut below the reference plane; see `fill` for when this is absent. */
  cut?: number;
  /** Net = fill − cut; see `fill` for when this is absent. */
  net?: number;
  /** Reference Z used (local render-space), native units. */
  referenceZ: number;
  /** Polygon footprint area on the horizontal plane, native units² (×unitToMetres² → m²). */
  footprintArea: number;
  /** Cloud points whose XY projection lay inside the polygon. */
  pointsInPolygon: number;
  /**
   * Sample density inside the polygon, points per NATIVE horizontal-unit²
   * (divide by (linearUnitToMetres)² for pts/m²). Was `density`; renamed to stop
   * a native figure being read as metric. Old sessions migrate their `density`.
   */
  densityNative: number;
  /**
   * Confidence band, derived from `pointsInPolygon`:
   *   - `'high'`   — ≥ 1 000 points
   *   - `'medium'` — 100..999 points
   *   - `'low'`    — < 100 points
   *
   * The PDF report card surfaces this so a low-coverage result reads
   * as an estimate rather than a survey-grade volume. The methodology
   * caveat (area-weighted grid, covered share of the footprint) is the
   * same on every confidence level — the badge is what the analyst sees
   * first when scanning the report.
   */
  confidence: 'high' | 'medium' | 'low';
  /**
   * The estimator that produced these numbers, as `id@version`.
   *
   * Two estimators can answer for one lasso: the cut-fill integration this
   * record comes from (`olv.volume.stockpile`, area-weighted from v3), and the
   * area-grid stockpile figure the toast reports. They do
   * not produce the same figure, so a stored record has to say which one it is
   * rather than leaving a reader to assume the current default.
   *
   * Absent on a record written before the field existed. Absent means unknown,
   * and specifically NOT the newer method: a historical figure keeps its own
   * identity rather than acquiring a meaning it was never computed under.
   */
  method?: string;
  /**
   * Points inside the footprint whose height was non-finite
   * (organized-cloud invalid points, loader sentinels) and was excluded
   * from the integration — see `VolumeResult.skippedNonFinite`. The
   * fill/cut figures could not see these returns, so the record carries
   * the count instead of presenting full coverage. Absent (treat as 0)
   * for fully-finite clouds and for records from older session files.
   */
  skippedNonFinite?: number;
  /**
   * Share of the footprint (0..1) whose grid cells held points, from
   * v3 of `olv.volume.stockpile` on. `fill`/`cut`/`net` are integrated over that
   * share only; cells without points are not read as zero. Absent on a record
   * from an earlier method version.
   */
  coverageFraction?: number;
  /**
   * Share of the footprint (0..1) whose surface was interpolated across a gap
   * between covered cells. Above 0.25 the record is low-confidence; above 0.5
   * its figures are withheld. Absent before v3 of `olv.volume.stockpile`.
   */
  interpolatedFraction?: number;
  /** Share of the footprint outside the covered extent, left out (0..1). */
  excludedFraction?: number;
  /**
   * Lasso only, present on a lasso record saved with the grid as its figure, when `method` names the
   * area-weighted grid: the coverage verdict `fill`/`cut`/`net` stand under.
   * `'measured'` is a plain figure; `'preview'` is the same arithmetic under a
   * scope the app cannot yet call complete (a streaming source short of full
   * residency, a device-budget sample, a footprint short of the grid's
   * support threshold); `'withheld'` means the grid could not support a
   * figure at all, and `fill`/`cut`/`net` are then absent rather than holding
   * a number under a verdict that refused one.
   *
   * Absent on the hand-drawn polygon Volume tool, which has no grid
   * counterpart, and on a record saved before the switch.
   */
  gridAuthority?: 'measured' | 'preview' | 'withheld';
  /** Why `gridAuthority` is not `'measured'` (`''` when it is). Present iff `gridAuthority` is. */
  gridAuthorityReason?: string;
  /**
   * The point-sample cut/fill figure, kept as a labelled cross-check beside
   * the grid once the grid became the canonical figure. Same
   * unit contract as `fill`/`cut`/`net` (native render units³). Present only
   * alongside `gridAuthority` — a record from before the switch, and the
   * polygon tool's record, already have the point-sample number as their
   * ONLY figure and carry no second copy of it.
   */
  crossCheck?: {
    readonly fill: number;
    readonly cut: number;
    readonly net: number;
    /** id@version of the cross-check estimator (the point-sample integration). */
    readonly method: string;
  };
  /**
   * Schema version of the canonical lasso result this record was built as
   * (`stockpileResult.ts`, built once and read by the toast, the session, the
   * exports and the report). Absent on a record saved before it and on the
   * polygon Volume tool; such a record is read as saved, never rebuilt.
   */
  resultSchema?: number;
  /**
   * The figures a saved record carried when it failed the restore check
   * (`volumeRecordCheck.ts`): cut or fill below zero, a net that is not fill
   * minus cut, a share outside 0..1, shares that do not partition the
   * footprint, no observed support, more interpolation than the live rule
   * allows, a saved footprint area that is not its ring's, or a footprint
   * that is no simple plan ring. The record is then withheld (`gridAuthority: 'withheld'`, with the
   * reason) and these values are kept only so the file's own numbers can be
   * recovered. No display, export or report reads them.
   */
  withheldFigures?: WithheldVolumeFigures;
  /** Lasso only: how many points the volume read, and how many were Withheld. */
  withheld?: VolumeWithheldCounts;
  /**
   * Lasso only: the spread of the lowest-ground base, native vertical units,
   * as the lasso result shows it. Absent on the polygon Volume tool and on a
   * record saved before it was kept.
   */
  baseUncertainty?: number;
  /**
   * Lasso only: the equal-area base minus `referenceZ`, native vertical units,
   * kept when uneven point density moves the base by more than 5% of the fill
   * (stockpileBaseWeighting.ts). A difference, so moving the record between
   * frames leaves it as it is. Absent on an evenly sampled footprint, on the
   * polygon Volume tool and on a record saved before it was kept.
   */
  equalAreaBaseOffset?: number;
  /**
   * Metres per horizontal unit of the layer the record was saved on, written
   * by the session writer when that unit is known. A restore onto a layer with
   * another factor withholds the figures, and the comparison drops this field
   * (`unitCheckedVolumeRecord`). Absent on a record saved without it, which is
   * restored as saved.
   */
  horizontalUnitToMetres?: number;
  /** Metres per vertical unit of the layer the record was saved on; see `horizontalUnitToMetres`. */
  verticalUnitToMetres?: number;
}

/**
 * The input a lasso volume read. `source` is every point the lasso and the
 * visibility filters selected; `excluded` those left out as Withheld, or
 * `'unknown'` when a contributing source carried no flags (a decode without
 * point semantics, a format with none); `analysed` what the estimators
 * integrated after the occlusion test.
 */
export interface VolumeWithheldCounts {
  readonly source: number;
  readonly excluded: number | 'unknown';
  readonly analysed: number;
  /** Points left out as ASPRS noise (classes 7, 18). Absent when none were. */
  readonly noiseExcluded?: number;
  /**
   * Set on a record saved by an earlier build whose walk read voxel centroids
   * without their labels: neither exclusion was applied to that source, so
   * `excluded` reads `'unknown'` and `noiseExcluded`, when present, counts the
   * other sources only.
   */
  readonly exclusionUnavailable?: 'reduced-sample';
  /**
   * Set when a contributing source was a voxel reduction whose noise and
   * Withheld points were kept in centroids of their own, so both exclusions
   * were applied to it. A restored voxel record without it is read as
   * `exclusionUnavailable`.
   */
  readonly centroidGroups?: true;
  /** How the reduced sources were reduced; absent when every source was whole. */
  readonly reduction?: VolumeSourceReduction;
}

/** The reduction behind a volume's source points. */
export interface VolumeSourceReduction {
  /** Voxel centroids, or original records kept by a stride. */
  readonly mode: 'voxel-centroids' | 'strided-records';
  /** Points held, summed over the reduced sources. */
  readonly resident: number;
  /** Points the source files declared, summed over the same sources. */
  readonly declared: number;
}

/** A single placed measurement. */
export interface Measurement {
  /** Stable unique identifier. */
  id: string;
  /** Which measurement kind this is. */
  kind: MeasurementKind;
  /** User-facing, renameable label (e.g. "Polyline 2"). */
  name: string;
  /** Vertices in LOCAL (render-space) coordinates, in placement order. */
  points: Vec3[];
  /** Area only — true once the polygon ring has been closed. */
  closed?: boolean;
  /**
   * Box only — drawn with Draw clipping box. Its footprint is from the two
   * clicks and its height is the scan's, so it reports no height or volume.
   */
  clipRegion?: boolean;
  /**
   * Profile only — a sampled height-vs-distance series, populated by the
   * controller after the second vertex lands. Optional so a measurement
   * loaded from a pre-chart session file still validates; the panel falls
   * back to the scalar metrics row in that case.
   */
  profileChart?: ProfileChartSample[];
  /**
   * Profile only — true when the chart was sampled against a streaming
   * cloud's resident node set rather than a fully-loaded static cloud.
   * The Measurements panel surfaces this as a "Resident-node analysis
   * only — may refine as streaming loads" caption so the analyst knows
   * the profile can change as more nodes stream in.
   */
  profileChartResidentOnly?: boolean;
  /**
   * Profile only — the corridor half-width the sampler ACTUALLY used, in
   * RENDER (source) units, the same space as `points`. Stamped at commit
   * (v0.4.5, B4) so the PDF/CSV provenance can print the real value instead
   * of "auto"; converted to metres at the controller's summary boundary
   * alongside the chart series. Optional: pre-v0.4.5 measurements omit it.
   */
  profileCorridorWidth?: number;
  /**
   * Profile only — the corridor percentile (0..100) the sampler reduced
   * each corridor with. Dimensionless, so no unit conversion. Optional, same
   * provenance rationale as `profileCorridorWidth`.
   */
  profileGroundPercentile?: number;
  /**
   * Profile only — what shaped the sample: the method and corridor-definition
   * version, the normalised `up`, every source read by STABLE layer id with
   * its classification kind and streaming state, the class-exclusion policy,
   * whether the read was resident-only, and the unit / vertical-reference
   * context (see `profileProvenance.ts`).
   *
   * Counts and identity only — never the accepted returns themselves, which
   * number in the millions and belong to the cloud, not to a session file.
   *
   * Optional: a measurement from a session written before the record existed
   * carries none, and the panel falls back to the corridor width and
   * percentile alone.
   */
  profileProvenance?: ProfileProvenance;
  /**
   * Profile only — points walked, Withheld points left out, and points the
   * percentile read (`withheldCounts.ts`). Absent on a profile sampled before
   * the exclusion, which read every point.
   */
  profileWithheld?: WithheldReadCounts;
  /** Profile only — the method tag; absent on a profile sampled under v1. */
  profileMethod?: string;
  /**
   * Profile only: the truncation note ("Truncated: 4 of 2,601 points read")
   * when the profile was sampled from a truncated file. Absent otherwise.
   */
  profileCoverageNote?: string;
  /**
   * Profile only: this corridor was read from the file at some time, and the
   * chart here is of the loaded points. A profile drawn from the read itself
   * carries it on {@link profileProvenance} instead. Dropped with the line or
   * the width it was read for.
   */
  profileFileRead?: ProfileFileRead;
  /**
   * Volume only — the cut/fill record from `volumeCutFill`. Optional so
   * a volume measurement loaded from a session file that pre-dates the
   * sampler (or one with no cloud loaded) still validates; the panel
   * shows a "—" placeholder in that case.
   */
  volume?: VolumeRecord;
  /**
   * Volume only — true when the cut/fill record was sampled from
   * streaming resident points only. The Measurements panel surfaces a
   * coverage caption beneath the volume headline so the analyst knows
   * the cubic-metres figure can refine as more nodes stream in.
   */
  volumeResidentOnly?: boolean;
  /**
   * The up axis the stored profile chart or volume record was cut along. A
   * session reopened, or a CRS assigned, replaced or cleared, under which the
   * layer resolves to another up axis re-cuts it (`MeasureController.recutDerived`).
   */
  derivedUpAxis?: 'y' | 'z';
  /**
   * Why the stored profile chart or volume record was withheld: it was cut
   * along an up axis the layer no longer resolves to, and could not be re-cut
   * here. Cleared by a successful re-cut.
   */
  derivedWithheld?: string;
  /**
   * The per-measurement honesty grade — red/yellow/green plus the reasons
   * behind it and a `presentable` refusal flag. Stamped at commit from the
   * support under each endpoint (snapped-to-a-return? returns nearby?) and the
   * cloud's caveats (CRS known? streaming subset?). Optional: a measurement
   * placed with no cloud loaded, or one from a pre-grade session file, omits it.
   */
  trust?: MeasurementTrust;
  /**
   * Which layer this measurement belongs to, and which frame `points` are
   * already in: the layer's own source-local frame, or the project frame (see
   * `model/workOwnership.ts`). The owning layer is named by its STABLE id,
   * never by a filename or a display label, so ownership survives a rename, a
   * duplicate filename, layer reordering, removal of a sibling layer, and a
   * session round trip.
   *
   * Optional: a measurement from a session written before ownership existed
   * carries none, and `io/sessionOwnership.ts` attributes it to the anchor
   * layer with the assignment marked inferred rather than asserted.
   */
  owner?: WorkOwnership;
  /**
   * Stable ids of the layers this measurement's points were picked on, set
   * only while more than one layer is open. The export places the points
   * through these layers rather than the owner.
   */
  pickLayers?: string[];
  /** The source this was recorded on, when reapplied to a file not confirmed to be it. */
  sourceRecord?: SourceRecord;
  /** Profile only: the words the user gave its exported sheets (see `model/deliverableFields.ts`). */
  sheet?: ProfileSheetFields;
}

/** Minimum vertex count for a measurement of each kind to be meaningful. */
export const MIN_POINTS: Record<MeasurementKind, number> = {
  distance: 2,
  polyline: 2,
  area: 3,
  height: 2,
  angle: 3,
  slope: 2,
  profile: 2,
  box: 2,
  volume: 3,
};

/**
 * Kinds whose vertex count is fixed — placement auto-completes once the count
 * is reached. `polyline` and `area` accept an open-ended number of vertices.
 */
export const FIXED_POINTS: Partial<Record<MeasurementKind, number>> = {
  distance: 2,
  height: 2,
  angle: 3,
  slope: 2,
  profile: 2,
  box: 2,
};

/** True once a measurement has enough vertices to display a result. */
export function isComplete(m: Measurement): boolean {
  if (m.points.length < MIN_POINTS[m.kind]) return false;
  if (m.kind === 'area') return m.closed === true;
  const fixed = FIXED_POINTS[m.kind];
  return fixed === undefined || m.points.length >= fixed;
}

/** True once placing a further vertex is no longer allowed for this kind. */
export function isFull(m: Measurement): boolean {
  const fixed = FIXED_POINTS[m.kind];
  return fixed !== undefined && m.points.length >= fixed;
}

/**
 * How many significant figures a displayed length, area or volume aims to
 * show. See `displayDecimals` in ./format for the full policy.
 */
export const DISPLAY_SIG_FIGS = 5;

/**
 * A volume figure (no unit) at {@link DISPLAY_SIG_FIGS} significant figures,
 * digit-grouped, signed: 499,909.6 reads "499,910", 12.3456 reads "12.346",
 * 0.5 reads "0.5000" (never zero for a small real volume). The decimal count
 * follows the magnitude, up to 4, as lengths and areas do. Display text only:
 * the CSV and GeoJSON exports keep the full value.
 */
export function formatVolumeNumber(value: number, maxDecimals?: number): string {
  if (!Number.isFinite(value)) return '—';
  const rounded = Number(value.toPrecision(DISPLAY_SIG_FIGS));
  const abs = Math.abs(rounded);
  const cap = maxDecimals ?? 4;
  const forSigFigs = abs > 0 ? DISPLAY_SIG_FIGS - 1 - Math.floor(Math.log10(abs)) : 0;
  const decimals = Math.min(cap, Math.max(0, forSigFigs));
  return rounded.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

/**
 * The caveat a figure computed on voxel centroids carries, or null when the
 * walk's noise and Withheld labels were usable.
 */
export function reducedSampleCaveat(w: VolumeWithheldCounts | undefined): string | null {
  if (!w || w.exclusionUnavailable !== 'reduced-sample') return null;
  const r = w.reduction;
  const of = r ? ` (${r.resident.toLocaleString('en-US')} resident of ${r.declared.toLocaleString('en-US')} declared points)` : '';
  return `Computed on a reduced sample of voxel centroids${of} without noise-class (7, 18) or Withheld filtering.`;
}

/** A short form for a panel row or a toast. */
export function reducedSampleClause(w: VolumeWithheldCounts | undefined): string {
  return w?.exclusionUnavailable === 'reduced-sample'
    ? 'noise and Withheld exclusion unavailable (reduced sample)'
    : '';
}

/**
 * The export columns (CSV, GeoJSON) for a volume measured on a reduced source.
 * `noise_excluded` reads `unavailable` where a voxel source's labels could not
 * support a count, never 0; the caveat key is present only when there is one.
 */
export function reductionExportFields(w: VolumeWithheldCounts): Record<string, string | number> {
  const r = w.reduction;
  const caveat = reducedSampleCaveat(w);
  return {
    ...(w.exclusionUnavailable ? { withheld_excluded: 'unavailable' } : {}),
    noise_excluded: w.exclusionUnavailable ? 'unavailable' : (w.noiseExcluded ?? 0),
    ...(r ? { reduction_mode: r.mode, resident_points: r.resident, declared_points: r.declared } : {}),
    ...(caveat ? { reduction_caveat: caveat } : {}),
  };
}

/**
 * The unit authority a measurement's readouts are converted with: the factors
 * and frame verdicts of the layer it was taken on. Render space keeps each
 * layer's source units, so these belong to the layer, not to the active scan.
 */
export const CROSS_FRAME_MEASUREMENT = 'Not available: the picked scans have no verified common horizontal coordinate system.';

/** What work picked across several scans prints when one of them is not open. */
export const PICKED_SCAN_NOT_OPEN = 'Not available: a scan this was picked on is not open. Open it again.';

/** What a figure that reads a height prints when its scans share a map grid and no height frame. */
export const HEIGHTS_NOT_IN_ONE_FRAME = 'Not available: the points are on scans whose heights are not in one frame. Measure on one scan.';

/** Why an outline that stands upright between such scans has no area: its area is read on the map. */
export const NO_MAP_AREA_HEIGHTS_APART = 'The outline has no area on the map, and the points are on scans whose heights are not in one frame. Measure on one scan.';

export interface MeasureUnitFrame {
  /** A proven horizontal frame, null when unresolved; omitted by legacy providers. */
  readonly horizontalIdentity?: string | null;
  /**
   * The vertical datum the layer's heights are in, null or absent when it names
   * none. {@link pickedUnitFrame} compares it and leaves it out of the frame it
   * returns.
   */
  readonly verticalIdentity?: string | null;
  /** The points belong to different layers whose horizontal frames cannot be combined. */
  readonly crossFrameRefusal?: boolean;
  /**
   * Where the layer's render zero sits in its CRS: file origin less placement
   * offset. Layers with one base are placed in one frame. {@link pickedUnitFrame}
   * compares it and leaves it out of the frame it returns. Absent: not known.
   */
  readonly base?: Vec3;
  /**
   * The points belong to different layers that share a map grid and no height
   * frame: the sentence a figure that reads a height prints. A length or an
   * area is then read on the map plane.
   */
  readonly heightRefusal?: string;
  readonly unitToMetres: number;
  /** Up-axis factor; null rides the horizontal one. */
  readonly verticalUnitToMetres: number | null;
  /**
   * The file declares a valid vertical unit. On a geographic frame the
   * horizontal factor is not a linear unit, so without one a height has no
   * known unit at all.
   */
  readonly verticalUnitKnown: boolean;
  /**
   * The file declares a vertical unit that cannot be read. Every figure that
   * reads Z is withheld; `verticalUnitToMetres` is then only a drawing factor.
   */
  readonly verticalUnitInvalid: boolean;
  /** The file declares no vertical unit and its heights are read in the horizontal one. Absent: they are not. */
  readonly verticalUnitBorrowed?: boolean;
  readonly crsKnown: boolean;
  readonly geographic: boolean;
  readonly verticalRefused: boolean;
  /** Projected with an EPSG code, so +Y is grid north. */
  readonly projected: boolean;
  /** That EPSG code, when `projected`; true north is worked from it. */
  readonly projectedEpsg?: number;
  /** The CRS's WKT, when `projected`; true north is read from it when OLV holds no definition for the code. */
  readonly projectedWkt?: string;
  /** How the unit the file states contradicts that code (`ownCodeUnitConflict`), when it does; true north is then not given. */
  readonly projectedUnitConflict?: string;
  /**
   * The surface the layer's heights are measured from, resolved from its
   * vertical datum (`verticalReferenceFromDatum`). Absent: unknown. Recorded
   * on a profile; no readout is converted by it.
   */
  readonly verticalReference?: VerticalReference;
  /**
   * The layer's own up axis: Z for a survey format, Y for a mesh format.
   * Absent: the scene's up. Layers share one render space but not one up, so
   * a height, grade, profile, box or cut/fill reads along this vector.
   */
  readonly up?: Vec3;
  /** The points sit on layers with different up axes: no vertical is shared. */
  readonly upConflict?: boolean;
  /** What settled {@link up} (`geo/frame/layerUpFrame.ts`); absent: the scene's up. */
  readonly upBasis?: LayerUpBasis;
  /**
   * The layer has no resolved up axis (a glTF under a CRS): the sentence every
   * axis-dependent figure prints instead of a number. {@link up} is then only
   * the axis the layer is drawn with.
   */
  readonly upRefusal?: string;
}

/** What an up-dependent figure prints when its points span layers with different up axes. */
export const UP_AXIS_CONFLICT = 'not combined: the points sit on layers with different up axes';

/** Kinds whose figure reads along the up axis (a 3D length, a polyline, a tilted area and an angle do not). */
export function upAxisRefusesKind(kind: MeasurementKind): boolean {
  return kind === 'height' || kind === 'slope' || kind === 'profile' || kind === 'box' || kind === 'volume';
}

/** Kinds with no figure while the points share no height frame: the up-dependent ones, and an angle between two arms in space. */
export function heightsRefuseKind(kind: MeasurementKind): boolean {
  return upAxisRefusesKind(kind) || kind === 'angle';
}

/** Why a cross-layer figure of `kind` is withheld: a layer that is not open comes first, and an up-dependent figure names the up conflict. */
export function crossFrameRefusalText(kind: MeasurementKind, upRefusal: string | null): string {
  if (upRefusal === UNRESOLVED_UNIT_FRAME.upRefusal) return PICKED_SCAN_NOT_OPEN;
  return upRefusal === UP_AXIS_CONFLICT && upAxisRefusesKind(kind) ? UP_AXIS_CONFLICT : CROSS_FRAME_MEASUREMENT;
}

/** Whether two up vectors are the same axis. */
export function sameUp(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** Why a figure that needs an up axis is withheld when its owner layer cannot be found. */
export const OWNER_LAYER_NOT_OPEN = 'owner layer not open, or more than one open layer matches it';

/**
 * The frame of work whose units cannot be resolved: it names a layer that is
 * not open (or that several open layers carry), or it spans layers with
 * different units. No factor applies, so its values read as unverified.
 */
export const UNRESOLVED_UNIT_FRAME: MeasureUnitFrame = Object.freeze({
  // No layer, so no axis: without this a height on a closed layer was read
  // along whichever scan happens to be active.
  upRefusal: `not available: no up axis; ${OWNER_LAYER_NOT_OPEN}`,
  unitToMetres: 1,
  verticalUnitToMetres: null,
  verticalUnitKnown: false,
  verticalUnitInvalid: false,
  crsKnown: false,
  geographic: false,
  verticalRefused: false,
  projected: false,
});

/**
 * Whether `f` is the frame of work whose scan is not open, or that several open
 * layers carry. The scene's origin and points are another scan's, so such work
 * takes no height and no sample from them.
 */
export function ownerNotOpen(f: MeasureUnitFrame | null): boolean {
  return f !== null && f.upRefusal === UNRESOLVED_UNIT_FRAME.upRefusal;
}

/** Whether two unit frames convert every readout identically. */
export function sameUnitFrame(a: MeasureUnitFrame, b: MeasureUnitFrame): boolean {
  return a.unitToMetres === b.unitToMetres &&
    (a.verticalUnitToMetres ?? a.unitToMetres) === (b.verticalUnitToMetres ?? b.unitToMetres) &&
    a.verticalUnitKnown === b.verticalUnitKnown && a.verticalUnitInvalid === b.verticalUnitInvalid &&
    a.crsKnown === b.crsKnown && a.geographic === b.geographic &&
    a.verticalRefused === b.verticalRefused && a.projected === b.projected;
}

/** Two layer bases further apart than this along an axis are two places. The exports compare with the same tolerance. */
const BASE_TOLERANCE = 1e-6;

/**
 * Whether layers of one measurement share no frame. `cross`: their horizontal
 * systems differ, or they place one point at two places on the map. `heights`:
 * they differ along their up axis alone, or name different vertical datums (or
 * only some name one), whose distance is not known. Null: one frame, or a
 * caller that supplies no identity and no base. With no up axis in common any
 * difference is `cross`.
 */
function layersApart(own: readonly MeasureUnitFrame[], worldUp: Vec3): 'cross' | 'heights' | null {
  const first = own[0]!;
  const identity = first.horizontalIdentity;
  if (own.some((f) => f.horizontalIdentity !== undefined) && (!identity || !own.every((f) => f.horizontalIdentity === identity))) return 'cross';
  const up = first.up ?? worldUp;
  const oneUp = own.every((f) => !f.upRefusal && sameUp(f.up ?? worldUp, up));
  let heights = own.some((f) => (f.verticalIdentity ?? null) !== (first.verticalIdentity ?? null));
  if (heights && !oneUp) return 'cross';
  for (const { base } of own) {
    if (!base || !first.base) continue;
    const d = [base[0] - first.base[0], base[1] - first.base[1], base[2] - first.base[2]];
    const along = oneUp ? d[0]! * up[0] + d[1]! * up[1] + d[2]! * up[2] : 0;
    if (d.some((c, i) => Math.abs(c - along * up[i]!) > BASE_TOLERANCE)) return 'cross';
    if (Math.abs(along) > BASE_TOLERANCE) heights = true;
  }
  return heights ? 'heights' : null;
}

/** Combine the frames of one measurement's picks. The caller supplies at least one frame. */
export function pickedUnitFrame(picked: readonly MeasureUnitFrame[], hasDistinctLayers: boolean, worldUp: Vec3): MeasureUnitFrame {
  // A layer that is not open is the first reason: its frame is unknown.
  if (hasDistinctLayers && picked.some(ownerNotOpen)) return { ...UNRESOLVED_UNIT_FRAME, up: worldUp, crossFrameRefusal: true };
  const apart = hasDistinctLayers ? layersApart(picked, worldUp) : null;
  if (apart === 'cross') {
    // Layers that also disagree on up keep that reason for up-dependent figures.
    const upConflict = !picked.every((f) => sameUp(f.up ?? worldUp, picked[0]!.up ?? worldUp));
    return { ...UNRESOLVED_UNIT_FRAME, up: worldUp, upRefusal: CROSS_FRAME_MEASUREMENT, crossFrameRefusal: true, ...(upConflict ? { upConflict } : {}) };
  }
  // Without a common height frame no height is read, so the layers' vertical units do not have to agree.
  const own = apart === 'heights'
    ? picked.map((f) => ({ ...f, verticalUnitToMetres: null, verticalUnitKnown: false, verticalUnitInvalid: false, verticalRefused: false }))
    : picked;
  const { base: _base, verticalIdentity: _datum, ...first } = own[0]!;
  const same: MeasureUnitFrame = own.every((f) => sameUnitFrame(f, first)) ? first : UNRESOLVED_UNIT_FRAME;
  // A reference holds across picks only when every layer names the same one.
  const { verticalReference: ref0, ...sameRest } = same;
  const refUnits: MeasureUnitFrame = ref0 !== undefined && own.every((f) => f.verticalReference === ref0) ? same : sameRest;
  // So does a projected EPSG code, which true north is worked from.
  const { projectedEpsg: epsg0, ...noEpsg } = refUnits;
  const byEpsg: MeasureUnitFrame = epsg0 !== undefined && own.every((f) => f.projectedEpsg === epsg0) ? refUnits : noEpsg;
  // And the WKT beside it.
  const { projectedWkt: wkt0, ...noWkt } = byEpsg;
  const units: MeasureUnitFrame = wkt0 !== undefined && byEpsg.projectedEpsg !== undefined && own.every((f) => f.projectedWkt === wkt0) ? byEpsg : noWkt;
  // The up axis is the layers' own, never the scene's: a Z-up survey keeps Z
  // while a Y-up scan drives navigation. Layers that disagree share no vertical.
  // A layer with no resolved up axis withholds every axis-dependent figure.
  const ups = own.map((f) => f.up ?? worldUp);
  if (!ups.every((u) => sameUp(u, ups[0]!))) return { ...units, up: worldUp, upConflict: true };
  const upRefusal = own.find((f) => f.upRefusal)?.upRefusal;
  const { upRefusal: _drop, ...rest } = units;
  return {
    ...rest, up: ups[0]!, upConflict: false, ...(upRefusal ? { upRefusal } : {}),
    ...(apart === 'heights' ? { heightRefusal: HEIGHTS_NOT_IN_ONE_FRAME } : {}),
  };
}
