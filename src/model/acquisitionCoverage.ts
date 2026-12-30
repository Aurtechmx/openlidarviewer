/**
 * acquisitionCoverage.ts — was a world-space position INTERROGATED by any
 * scanner setup, or did nobody ever look that way?
 *
 * A terrain raster records a void as one undifferentiated absence: a cell no
 * point landed in. The acquisition grid behind an organized cloud already
 * separates two situations that absence merges:
 *
 *   INTERROGATED    a setup's grid addresses that direction, and the cell it
 *                   addresses is one the source described. A NO_RETURN cell is
 *                   the interesting member: the grid fired that way and nothing
 *                   came back.
 *   UNINTERROGATED  no setup's grid addresses that direction at all, or the one
 *                   that does was never decoded and never supplied. Nobody
 *                   looked, or this session never read what was looked at.
 *
 * WHAT THIS PROVES, AND WHAT IT DOES NOT.
 *
 * This module proves RAY COVERAGE, NOT SURFACE ABSENCE. A verdict of
 * "interrogated" says a scanner setup's acquisition grid addresses that
 * direction and the source described the cell. It says NOTHING about why no
 * return came back from it. A no return can be dark asphalt, glass, water, a
 * mirrored surface, or a distance past the instrument. This code names none of
 * those and no caller may name them on its behalf.
 *
 * OCCLUSION IS NOT HANDLED. A ray can be stopped by geometry nearer the setup
 * than the position asked about, so "inside the grid extent" is an UPPER BOUND
 * on what was actually seen. A position behind a wall reads interrogated here
 * while the wall, not the position, is what the grid observed. Any claim built
 * on this must carry that bound.
 *
 * A DERIVED PARAMETERIZATION, NOT A DECLARED ONE. `OrganizedRangeFrame` stores
 * cell state, record identity and range; it stores no angular start or step,
 * because no supported source hands one over in a form worth trusting. The
 * per-setup angular extent here is therefore FITTED from the frame's own valid
 * cells, whose directions come from the display records they produced. Where a
 * frame supplies too few distinct rows or columns to fit, the answer is
 * `indeterminate` and never `uninterrogated`.
 *
 * ALLOCATION. Every array sized here is sized from `cellState.length`, the
 * bytes that actually exist, and a frame whose declared `width * height`
 * disagrees with that length is refused rather than sized from the
 * declaration. Clouds with no acquisition grid allocate nothing at all:
 * `buildAcquisitionCoverage` returns `null` before it touches a buffer.
 *
 * Pure and DOM-free, so it runs under Node and inside a worker.
 */

import {
  CellState,
  cellIndexOf,
  type AcquisitionPose,
  type CellStateValue,
  type OrganizedRangeFrame,
  type OrganizedRangeSet,
} from './OrganizedRange';

/** Which source-frame axis points up. Matches the terrain pipeline's convention. */
export type UpAxis = 'y' | 'z';

/**
 * The answer for one world position.
 *
 * `indeterminate` is a first-class third answer, not a failure. A cloud with no
 * acquisition grid, or a setup whose extent cannot be fitted, has said nothing
 * about whether anyone looked, and reporting that as `uninterrogated` would
 * invent evidence.
 */
export type CoverageVerdict = 'interrogated' | 'uninterrogated' | 'indeterminate';

/** Where a record sits in the same world frame the queried positions use. */
export type RecordPosition = (record: number) => readonly [number, number, number] | null;

export interface AcquisitionCoverageOptions {
  readonly recordPosition: RecordPosition;
  /** The axis the angles are about for a pose that declares no scanner axes. Default `'z'`. */
  readonly upAxis?: UpAxis;
  /**
   * A fallback pose for a frame that carries none of its own.
   *
   * Structured E57 is the format this exists for: `E57GridBuilder.frame()`
   * never sets `OrganizedRangeFrame.acquisitionPose` (PTX and PCD both do), so
   * without this a structured-E57 setup is always `unfittedFrames`. Every
   * existing caller that omits it keeps today's behaviour exactly: a frame
   * with no `acquisitionPose` and no callback still fits nothing.
   */
  readonly poseForFrame?: (frame: OrganizedRangeFrame) => AcquisitionPose | undefined;
}

type Axes = readonly (readonly [number, number, number])[];

/** The axes a scanner sweeps about, from its declared pose. */
export interface SensorAxes {
  /** The scanner's X, Y and Z axes in the file's coordinates. */
  readonly toWorld: Axes;
  /** The inverse, by row. */
  readonly toSensor: Axes;
}

/** One setup's fitted angular extent, ready to answer queries. */
export interface SetupCoverage {
  readonly frame: OrganizedRangeFrame;
  readonly origin: readonly [number, number, number];
  /** The axis the polar angle is measured from: the scanner's own Z when its axes are declared. */
  readonly upAxis: UpAxis;
  /** The scanner's axes when the pose declares them. The angles are then about these. */
  readonly sensorAxes?: SensorAxes;
  /** Azimuth of column 0, and radians per column. */
  readonly azimuth0: number;
  readonly azimuthStep: number;
  /** Polar angle of row 0, and radians per row. */
  readonly polar0: number;
  readonly polarStep: number;
}

export interface AcquisitionCoverageIndex {
  readonly setups: readonly SetupCoverage[];
  /** Frames present that could not be fitted. A query they might have answered reads indeterminate. */
  readonly unfittedFrames: number;
}

/** Cell states that mean the source described the cell, so a ray addressed it. */
function isDescribed(state: CellStateValue): boolean {
  // NOT_DECODED is a decision this session took, not an observation, so it can
  // never count as interrogation. SOURCE_RECORD_MISSING is a cell the grid
  // declared and the file never supplied, which is equally silent about the
  // scene. Everything else was described by the source.
  return state !== CellState.NOT_DECODED && state !== CellState.SOURCE_RECORD_MISSING;
}

function project(
  x: number,
  y: number,
  z: number,
  upAxis: UpAxis,
): { h1: number; h2: number; v: number } {
  return upAxis === 'y' ? { h1: x, h2: z, v: y } : { h1: x, h2: y, v: z };
}

/** Least squares slope and intercept of `y` against `x`, or null when degenerate. */
function fitLine(
  xs: readonly number[],
  ys: readonly number[],
): { readonly intercept: number; readonly slope: number } | null {
  const n = xs.length;
  if (n < 2) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i]!;
    sy += ys[i]!;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx;
    sxx += dx * dx;
    sxy += dx * (ys[i]! - my);
  }
  if (!(Math.abs(sxx) > 0)) return null;
  const slope = sxy / sxx;
  if (!Number.isFinite(slope) || slope === 0) return null;
  const intercept = my - slope * mx;
  if (!Number.isFinite(intercept)) return null;
  return { intercept, slope };
}

const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: readonly number[], b: readonly number[]): [number, number, number] =>
  [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];

/**
 * The scanner axes a pose declares, as a transform (PTX) or a quaternion (E57).
 * A grid's rows and columns are even steps about these axes, so on a tilted
 * scanner they are not even about the vertical. Undefined for a pose with neither.
 */
function sensorAxesOf(pose: AcquisitionPose): SensorAxes | undefined {
  let m: Axes;
  if (pose.transform) {
    m = pose.transform.slice(0, 3).map((r) => [r[0]!, r[1]!, r[2]!] as const);
  } else if (pose.rotation) {
    const { w, x, y, z } = pose.rotation;
    m = [
      [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
      [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
      [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
    ];
  } else return undefined;
  const [a, b, c] = m as [Axes[0], Axes[1], Axes[2]];
  const det = dot(a, cross(b, c));
  if (!Number.isFinite(det) || det === 0) return undefined;
  return { toWorld: m, toSensor: [cross(b, c), cross(c, a), cross(a, b)].map((r) => [r[0] / det, r[1] / det, r[2] / det] as const) };
}

/** The angles of an offset from the scanner, and its length, about the axes of a setup. Null at the scanner itself. */
function anglesOf(dx: number, dy: number, dz: number, axes: SensorAxes | undefined, upAxis: UpAxis): { azimuth: number; polar: number } | null {
  const d = [dx, dy, dz];
  const q = axes ? project(dot(axes.toSensor[0]!, d), dot(axes.toSensor[1]!, d), dot(axes.toSensor[2]!, d), upAxis) : project(dx, dy, dz, upAxis);
  const len = Math.hypot(q.h1, q.h2, q.v);
  if (!(len > 0) || !Number.isFinite(len)) return null;
  return { azimuth: Math.atan2(q.h2, q.h1), polar: Math.acos(Math.min(1, Math.max(-1, q.v / len))) };
}

/** Write into `out` the unit direction, in the file's coordinates, that the fit of `setup` gives a cell. */
export function writeCellDirection(
  setup: Pick<SetupCoverage, 'azimuth0' | 'azimuthStep' | 'polar0' | 'polarStep' | 'sensorAxes'> & { readonly upAxis?: UpAxis },
  row: number, column: number, out: { x: number; y: number; z: number },
): void {
  const azimuth = setup.azimuth0 + setup.azimuthStep * column;
  const polar = setup.polar0 + setup.polarStep * row;
  const h1 = Math.sin(polar) * Math.cos(azimuth);
  const h2 = Math.sin(polar) * Math.sin(azimuth);
  const v = Math.cos(polar);
  out.x = h1;
  out.y = setup.upAxis === 'y' ? v : h2;
  out.z = setup.upAxis === 'y' ? h2 : v;
  if (!setup.sensorAxes) return;
  const { x, y, z } = out;
  const [ax, ay, az] = setup.sensorAxes.toWorld as [Axes[0], Axes[1], Axes[2]];
  out.x = x * ax[0] + y * ay[0] + z * az[0];
  out.y = x * ax[1] + y * ay[1] + z * az[1];
  out.z = x * ax[2] + y * ay[2] + z * az[2];
  const len = Math.sqrt(out.x * out.x + out.y * out.y + out.z * out.z);
  out.x /= len;
  out.y /= len;
  out.z /= len;
}

/**
 * How far the fitted directions are from the measured ones: the root mean
 * square angle, in radians, over the cells with a return. A grid that is not
 * even in angle, such as that of a camera, has a large one.
 */
export function fitError(setup: SetupCoverage, recordPosition: RecordPosition): number {
  const { frame, origin } = setup;
  const f = { x: 0, y: 0, z: 0 };
  let sum = 0;
  let n = 0;
  for (let row = 0; row < frame.height; row++) {
    for (let column = 0; column < frame.width; column++) {
      const idx = cellIndexOf(row, column, frame.width);
      if (frame.cellState[idx] !== CellState.VALID_RETURN || frame.cellToRecord[idx]! < 0) continue;
      const p = recordPosition(frame.cellToRecord[idx]!);
      if (!p) continue;
      const d = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]];
      const len = Math.hypot(d[0]!, d[1]!, d[2]!);
      if (!(len > 0) || !Number.isFinite(len)) continue;
      writeCellDirection(setup, row, column, f);
      const c = cross([f.x, f.y, f.z], d);
      const angle = Math.atan2(Math.hypot(c[0], c[1], c[2]), dot([f.x, f.y, f.z], d));
      sum += angle * angle;
      n++;
    }
  }
  return n > 0 ? Math.sqrt(sum / n) : Infinity;
}

const TURN = 2 * Math.PI;

/**
 * Radians per column, from the observed columns that lie closest together
 * (`xs`, increasing) and their azimuths. Null with fewer than two columns, and
 * null when whole turns between those columns leave more than one step with
 * which the grid sweeps no more than a turn: columns 0 and 32 of 36, 40° short
 * of a full turn apart, may lie 320° or -40° from each other.
 */
function columnStep(xs: readonly number[], azimuths: readonly number[], width: number): number | null {
  let gap = Infinity;
  for (let i = 1; i < xs.length; i++) gap = Math.min(gap, xs[i]! - xs[i - 1]!);
  if (!Number.isFinite(gap)) return null;
  // The mean over every such pair, as a direction, so the branch cut does not enter.
  let c = 0;
  let s = 0;
  for (let i = 1; i < xs.length; i++) {
    if (xs[i]! - xs[i - 1]! !== gap) continue;
    c += Math.cos(azimuths[i]! - azimuths[i - 1]!);
    s += Math.sin(azimuths[i]! - azimuths[i - 1]!);
  }
  const turn = Math.atan2(s, c);
  // Neighbouring columns are less than half a turn apart.
  if (gap === 1) return turn;
  // Some scanners overlap the start of their sweep by a few columns.
  const longest = 1.05 * TURN * (gap / (width - 1));
  return Math.abs(turn + TURN) <= longest || Math.abs(turn - TURN) <= longest ? null : turn / gap;
}

/** Fit one frame's angular extent from the cells it actually decoded. */
function fitFrame(
  frame: OrganizedRangeFrame,
  options: AcquisitionCoverageOptions,
): SetupCoverage | null {
  const pose = frame.acquisitionPose ?? options.poseForFrame?.(frame);
  if (!pose) return null;
  const width = frame.width;
  const height = frame.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) return null;
  // The declaration is never trusted to size anything. `cellState` is the data
  // that exists; a grid header claiming more cells than the file delivered has
  // already cost this project three oversized allocations.
  if (frame.cellState.length !== width * height) return null;

  const origin = pose.worldTranslation;
  if (!origin.every(Number.isFinite)) return null;
  // The grid of an organized PCD is that of a camera image, with no sweep axis to turn it to.
  const sensorAxes = frame.sourceKind === 'pcd-organized' ? undefined : sensorAxesOf(pose);
  const upAxis = sensorAxes ? 'z' : options.upAxis ?? 'z';

  // Sized from the grid the buffer proves, one accumulator per column and row.
  const colCos = new Float64Array(width);
  const colSin = new Float64Array(width);
  const colN = new Uint32Array(width);
  const rowPolar = new Float64Array(height);
  const rowN = new Uint32Array(height);

  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const idx = cellIndexOf(row, column, width);
      if (frame.cellState[idx] !== CellState.VALID_RETURN) continue;
      const record = frame.cellToRecord[idx]!;
      if (record < 0) continue;
      const p = options.recordPosition(record);
      if (!p) continue;
      const at = anglesOf(p[0] - origin[0], p[1] - origin[1], p[2] - origin[2], sensorAxes, upAxis);
      if (!at) continue;
      colCos[column] += Math.cos(at.azimuth);
      colSin[column] += Math.sin(at.azimuth);
      colN[column]!++;
      rowPolar[row] += at.polar;
      rowN[row]!++;
    }
  }

  // Azimuth is circular, so a column's representative angle is the direction of
  // its summed unit vector, not the mean of its atan2 values. The columns are
  // then unwrapped in increasing order so a grid crossing the atan2 branch cut
  // fits the same straight line as one that does not.
  const colX: number[] = [];
  const colY: number[] = [];
  for (let column = 0; column < width; column++) {
    if (colN[column] === 0) continue;
    colX.push(column);
    colY.push(Math.atan2(colSin[column]!, colCos[column]!));
  }
  const step = columnStep(colX, colY, width);
  if (step === null) return null;
  for (let i = 1; i < colX.length; i++) {
    const expected = colY[i - 1]! + step * (colX[i]! - colX[i - 1]!);
    colY[i]! += TURN * Math.round((expected - colY[i]!) / TURN);
  }

  const rowX: number[] = [];
  const rowY: number[] = [];
  for (let row = 0; row < height; row++) {
    if (rowN[row] === 0) continue;
    rowX.push(row);
    rowY.push(rowPolar[row]! / rowN[row]!);
  }

  const azimuthFit = fitLine(colX, colY);
  const polarFit = fitLine(rowX, rowY);
  if (!azimuthFit || !polarFit) return null;

  return {
    frame,
    origin,
    upAxis,
    ...(sensorAxes ? { sensorAxes } : {}),
    azimuth0: azimuthFit.intercept,
    azimuthStep: azimuthFit.slope,
    polar0: polarFit.intercept,
    polarStep: polarFit.slope,
  };
}

/**
 * Build the queryable index for a cloud's acquisition grids.
 *
 * Returns `null` when there is no grid to read. An ordinary cloud (a LAS, say)
 * therefore pays one property read and allocates nothing.
 */
export function buildAcquisitionCoverage(
  set: OrganizedRangeSet | undefined,
  options: AcquisitionCoverageOptions,
): AcquisitionCoverageIndex | null {
  if (!set || set.frames.length === 0) return null;
  const setups: SetupCoverage[] = [];
  let unfittedFrames = 0;
  for (const frame of set.frames) {
    const fitted = fitFrame(frame, options);
    if (fitted) setups.push(fitted);
    else unfittedFrames++;
  }
  return { setups, unfittedFrames };
}

/** What one setup says about one world position. */
function verdictForSetup(
  setup: SetupCoverage,
  x: number,
  y: number,
  z: number,
): CoverageVerdict {
  const at = anglesOf(x - setup.origin[0], y - setup.origin[1], z - setup.origin[2], setup.sensorAxes, setup.upAxis);
  // A position AT the setup origin has no direction, so this setup cannot say.
  if (!at) return 'indeterminate';

  const frame = setup.frame;
  const row = Math.round((at.polar - setup.polar0) / setup.polarStep);
  if (!Number.isFinite(row) || row < 0 || row >= frame.height) return 'uninterrogated';

  // Bring the queried azimuth onto the same branch the fit lives on before
  // inverting it, using the grid's own centre column as the reference.
  const centre = setup.azimuth0 + setup.azimuthStep * ((frame.width - 1) / 2);
  let azimuth = at.azimuth;
  azimuth += 2 * Math.PI * Math.round((centre - azimuth) / (2 * Math.PI));
  const column = Math.round((azimuth - setup.azimuth0) / setup.azimuthStep);
  if (!Number.isFinite(column) || column < 0 || column >= frame.width) return 'uninterrogated';

  const state = frame.cellState[cellIndexOf(row, column, frame.width)] as CellStateValue;
  return isDescribed(state) ? 'interrogated' : 'uninterrogated';
}

/**
 * Was this world position interrogated by ANY setup in the index?
 *
 * One setup saying yes settles it, which is why `interrogated` short-circuits.
 * Otherwise an indeterminate setup outranks a uninterrogated one: a setup that
 * could not be fitted has not shown that nobody looked.
 *
 * The angles are about the axes the index was fitted with.
 *
 * Remember the two limits stated at the top of this file: the answer is ray
 * coverage, not surface absence, and occlusion is not modelled.
 */
export function coverageAtWorldPoint(
  index: AcquisitionCoverageIndex | null,
  x: number,
  y: number,
  z: number,
): CoverageVerdict {
  if (!index) return 'indeterminate';
  let sawUninterrogated = false;
  let unsure = index.unfittedFrames > 0;
  for (const setup of index.setups) {
    const verdict = verdictForSetup(setup, x, y, z);
    if (verdict === 'interrogated') return 'interrogated';
    if (verdict === 'uninterrogated') sawUninterrogated = true;
    else unsure = true;
  }
  if (unsure) return 'indeterminate';
  return sawUninterrogated ? 'uninterrogated' : 'indeterminate';
}
