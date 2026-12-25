/**
 * What an export or a terrain result states about the step of coordinates the
 * source holds as 32-bit floats (`CloudMetadata.sourceFloat32`): the coarsest
 * axis, in the scan's own unit and in metres where the unit has a known size.
 */
import type { SourceFloat32Step } from '../model/PointCloud';
import type { CrsInfo } from './crs';
import type { ResolvedCrs } from '../geo/CoordinateTypes';
import { spatialContextFrom, verticalMetresPerUnit, type SpatialContext } from '../geo/SpatialContext';
import { PRECISION_BUDGET_M, PRECISION_GRADE_THRESHOLDS_M } from '../geo/inMemoryPrecision';
import { verticalUnitLabel } from '../units/units';

/** Metres per degree; no degree of latitude or longitude is longer by more than 0.7%. */
const METRES_PER_DEGREE = 111_000;

/** How the source axes convert to metres; null where the unit has no known size. */
export interface SourceStepFrame {
  readonly geographic: boolean;
  /** Metres per unit of the ground axes. Not read when `geographic`. */
  readonly horizontalToMetres: number | null;
  readonly verticalToMetres: number | null;
  readonly upAxis: 'y' | 'z';
  /** A Web or World Mercator grid, whose ground axes have a unit of no single size on the ground. */
  readonly mercator?: boolean;
}

/** The coarsest axis of a source step. */
export interface SourceCoordinateStep {
  readonly axis: 'X' | 'Y' | 'Z';
  /** The step in `unit`. */
  readonly step: number;
  readonly unit: 'm' | 'ft' | 'degrees' | 'units';
  /** The step in metres, or null when the size of the unit is not known. */
  readonly metres: number | null;
  /** `metres` is null because the ground size of the unit varies with latitude. */
  readonly variesWithLatitude?: true;
  /** The step is the one the file states about its source. */
  readonly stated?: true;
}

const AXES = ['X', 'Y', 'Z'] as const;

/** The coarsest axis of `s`, the one a statement names first among equals. An axis with no known unit is compared by its number. */
export function sourceCoordinateStep(s: SourceFloat32Step, frame: SourceStepFrame): SourceCoordinateStep {
  const up = frame.upAxis === 'y' ? 1 : 2;
  let out: SourceCoordinateStep | null = null;
  for (const i of s.stated ? [AXES.indexOf(s.stated), 0, 1, 2] : [0, 1, 2]) {
    const step = s.step[i]!;
    const degrees = i !== up && frame.geographic;
    const factor = i === up ? frame.verticalToMetres : degrees ? METRES_PER_DEGREE : frame.horizontalToMetres;
    const metres = factor === null ? null : step * factor;
    if (out && (metres ?? step) <= (out.metres ?? out.step)) continue;
    out = { axis: AXES[i]!, step, unit: degrees ? 'degrees' : factor === null ? 'units' : verticalUnitLabel(factor), metres,
      ...(i !== up && metres === null && frame.mercator ? { variesWithLatitude: true as const } : {}) };
  }
  return s.stated ? { ...out!, stated: true } : out!;
}

/** The frame of a source's own coordinates, for {@link sourceCoordinateStep}. */
function sourceStepFrame(ctx: SpatialContext, upAxis: 'y' | 'z'): SourceStepFrame {
  // A geocentric axis is in metres; a Web or World Mercator grid unit is not a ground metre.
  const known = ctx.linearUnitKnown && (ctx.kind === 'geocentric' || !ctx.horizontalMetricRefused);
  return {
    geographic: ctx.isGeographic,
    horizontalToMetres: known ? ctx.linearUnitToMetres : null,
    verticalToMetres: verticalMetresPerUnit(ctx, 'horizontal-when-known') ?? null,
    upAxis,
    mercator: ctx.metricValidity === 'grid-only',
  };
}

/** Whether the step passes the budget the terrain products are held to. */
export function passesPrecisionBudget(s: SourceCoordinateStep): boolean {
  return (s.metres ?? s.step) > PRECISION_BUDGET_M;
}

/** "0.250 m", "0.250 ft (0.0762 m)", "0.0000305 degrees (at most about 3.39 m)" or "0.250 units". */
function stepText(s: SourceCoordinateStep): string {
  const own = `${s.step.toPrecision(3)} ${s.unit}`;
  if (s.metres === null || s.unit === 'm') return own;
  return `${own} (${s.unit === 'degrees' ? 'at most about ' : ''}${s.metres.toPrecision(3)} m)`;
}

/** Why a terrain result on such a source sits below Good; one phrase of the verdict. */
export function sourceStepCap(s: SourceCoordinateStep): string {
  const lead = `${s.stated ? 'the file states its source coordinates as' : 'the source coordinates are'} 32-bit floats in steps of up to ${stepText(s)}`;
  return s.metres === null
    ? `${lead}, which cannot be checked against the ${PRECISION_BUDGET_M * 1000} mm limit because the size of the unit in metres is not known`
    : `${lead}, coarser than the ${PRECISION_BUDGET_M * 1000} mm limit for terrain products`;
}

/** {@link sourceStepCap} as one sentence. */
export function sourceStepNote(s: SourceCoordinateStep): string {
  return `T${sourceStepCap(s).slice(1)}.`;
}

/** The step as a value of the provenance stamps: "up to 0.250 m on the source Y axis (32-bit source coordinates)". */
export function sourceStepValue(s: SourceCoordinateStep): string {
  const unknown = s.metres !== null ? '' : s.variesWithLatitude ? ', ground size of the unit varies with latitude' : ', size of the unit in metres not known';
  return `up to ${stepText(s)} on the source ${s.axis} axis${unknown} (32-bit source coordinates${s.stated ? ', as the file states' : ''})`;
}

/** What a point export states about its source's step, and whether the step passes the budget. */
export interface SourceStepLine {
  readonly text: string;
  readonly coarse: boolean;
}

/**
 * The line a converted file and its summary carry for a source with 32-bit
 * float coordinates, or null when it has none or their step is 1 mm or finer.
 * The axis is the source file's own.
 */
export function sourceStepLine(
  step: SourceFloat32Step | undefined,
  crs: CrsInfo | ResolvedCrs | null | undefined,
  upAxis: 'y' | 'z' = 'z',
): SourceStepLine | null {
  if (!step) return null;
  const s = sourceCoordinateStep(step, sourceStepFrame(spatialContextFrom(crs), upAxis));
  if ((s.metres ?? s.step) <= PRECISION_GRADE_THRESHOLDS_M.fine) return null;
  return {
    // One wording for every export, so a file that passes the line on is read the same way.
    text: `Source coordinate step: ${sourceStepValue({ ...s, stated: undefined })}. The points are no more precise than this step.`,
    coarse: passesPrecisionBudget(s),
  };
}
