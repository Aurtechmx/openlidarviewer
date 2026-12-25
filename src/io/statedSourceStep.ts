/**
 * statedSourceStep.ts: the source coordinate step an OpenLiDARViewer export
 * states about itself, read back when the file is opened.
 *
 * A LAS, LAZ, XYZ, ASC, PLY or OBJ written from 32-bit coordinates holds finer
 * numbers than its source had, and says so in one fixed line
 * (`sourceStepLine`). That line is the only trace of the source's step, so it
 * limits the reopened file as the step limited its source. The line is matched
 * whole, its numbers are bounded and have to agree with their unit, and the
 * step is only ever added to what the reader found in the file itself.
 *
 * The line names the coarsest axis of the source, and every other axis is no
 * coarser. The two ground axes both take the stated step, since a reprojection
 * mixes them; each remaining axis takes the 32-bit step of its own largest
 * coordinate, up to the stated one.
 */
import type { SourceFloat32Step } from '../model/PointCloud';
import type { CrsInfo } from './crs';
import { isLinearUnitKnown } from '../geo/CoordinateTypes';
import { float32Spacing } from '../geo/inMemoryPrecision';
import { UNIT_FACTORS } from '../units/units';

/** One statement, with the axis as it lies in the file. */
export interface StatedStep {
  readonly step: number;
  /** The step in metres, where the line gives it. */
  readonly metres: number | null;
  readonly degrees: boolean;
  readonly axis: 0 | 1 | 2;
  /** The file was given another CRS and its coordinates were not moved, so the step keeps its number. */
  readonly assigned?: true;
}

/** Largest step accepted, in its unit and in metres; a wider one is not a step of coordinates. */
const MAX_STEP = 1024;
/** Longest line and most statements read. */
const MAX_LINE = 400;
const MAX_STATEMENTS = 64;
/** Metres per degree, as the writer converts them. */
const METRES_PER_DEGREE = 111_000;

const NUMBER = '(\\d{1,7}(?:\\.\\d{1,12})?(?:e[+-]?\\d{1,2})?)';
const STATEMENT = new RegExp(
  `^Source coordinate step: up to ${NUMBER} (m|ft|degrees|units)(?: \\((at most about )?${NUMBER} m\\))? on the source ([XYZ]) axis`
  + '(, size of the unit in metres not known|, ground size of the unit varies with latitude)? '
  + '\\(32-bit source coordinates\\)\\. The points are no more precise than this step\\.$',
);
/** The converter's line for a Y-up model written Z-up: source (x, y, z) is written as (x, -z, y). */
const ROTATED = /^Conversion event axes-y-up-to-z-up: /;
/** The converter's line for a CRS assigned to coordinates it did not move. */
const ASSIGNED = /^Conversion event crs-assigned: /;
const ROTATED_AXIS = [0, 2, 1] as const;
const AXES = ['X', 'Y', 'Z'] as const;

function readStatement(line: string): StatedStep | null {
  const m = STATEMENT.exec(line);
  if (!m) return null;
  const step = Number(m[1]);
  const unit = m[2]!;
  const given = m[4] === undefined ? null : Number(m[4]);
  const metres = unit === 'm' ? step : given;
  const ok = (v: number): boolean => v > 0 && v <= MAX_STEP;
  if (!ok(step) || (metres !== null && !ok(metres))) return null;
  // A unit with a size gives its metres, and only an unknown one says so.
  if ((metres === null) !== (m[6] !== undefined) || (unit === 'm') !== (given === null && metres !== null)) return null;
  if ((unit === 'degrees') !== (m[3] !== undefined) || (unit === 'degrees' && metres === null)) return null;
  const size = unit === 'ft' ? UNIT_FACTORS.M_PER_FT : unit === 'degrees' ? METRES_PER_DEGREE : null;
  if (size !== null && (metres === null || Math.abs(metres / (step * size) - 1) > 0.02)) return null;
  const axis = AXES.indexOf(m[5] as 'X' | 'Y' | 'Z') as 0 | 1 | 2;
  // A Mercator grid metre is at most a metre on the ground, so the step is taken at that size.
  return { step, metres: m[6]?.includes('latitude') ? step : metres, degrees: unit === 'degrees', axis };
}

/** Whether a comment line is one {@link statedSteps} reads. */
export const isStatedStepLine = (line: string): boolean =>
  line.length <= MAX_LINE * 2 && (line.startsWith('Source coordinate step: ') || ROTATED.test(line) || ASSIGNED.test(line));

/** The statements in the header lines of an OpenLiDARViewer export, without their comment marks. */
export function statedSteps(lines: Iterable<string>): StatedStep[] {
  const out: StatedStep[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const last = out.at(-1);
    if (ROTATED.test(line)) {
      if (last) out[out.length - 1] = { ...last, axis: ROTATED_AXIS[last.axis] };
    } else if (ASSIGNED.test(line)) {
      if (last) out[out.length - 1] = { ...last, assigned: true };
    } else if (line.length <= MAX_LINE && out.length < MAX_STATEMENTS) {
      const s = readStatement(line);
      if (s) out.push(s);
    }
  }
  return out;
}

type Triple = readonly [number, number, number];

/** A stated step in a unit of `toMetres` metres. The line's own number where the units agree or a size is not known. */
function inUnit(s: StatedStep, toMetres: number | null): number {
  if (s.assigned || s.metres === null || toMetres === null || !(toMetres > 0)) return s.step;
  const own = (s.step * toMetres) / s.metres;
  return Math.abs(own - 1) < 0.02 ? s.step : s.metres / toMetres;
}

/** The record for a reopened export: the coarsest of its statements, in the units of `crs`. `largest` is the largest coordinate size per axis. */
export function statedFloat32Step(steps: readonly StatedStep[], crs: CrsInfo | null | undefined, largest: Triple): SourceFloat32Step | undefined {
  if (steps.length === 0) return undefined;
  const linear = crs && isLinearUnitKnown(crs) ? crs.linearUnitToMetres : null;
  const ground = crs?.isGeographic ? METRES_PER_DEGREE : linear;
  // A height is never in degrees, so there the metres are read.
  const height = (s: StatedStep): number => inUnit(s, crs?.verticalUnitToMetres ?? linear ?? (s.degrees ? 1 : null));
  const step: [number, number, number] = [0, 0, 0];
  let named = steps[0]!;
  for (const s of steps) {
    const g = inUnit(s, ground);
    const own = (axis: 0 | 1 | 2, stated: number): number => Math.min(stated, float32Spacing(largest[axis]) || stated);
    // Under an assigned CRS the units of the other axes are not known, so the wider number bounds them.
    const bound = (v: number): number => (s.assigned ? Math.max(s.step, s.metres ?? 0) : v);
    const of: Triple = s.axis === 2 ? [own(0, bound(g)), own(1, bound(g)), height(s)] : [g, g, own(2, bound(height(s)))];
    for (let a = 0; a < 3; a++) step[a] = Math.max(step[a]!, of[a]!);
    if ((s.metres ?? s.step) > (named.metres ?? named.step)) named = s;
  }
  return { step, stated: AXES[named.axis] };
}

/** The largest coordinate size per axis inside a box. */
export function largestInBox(min: Triple, max: Triple, origin: Triple = [0, 0, 0]): [number, number, number] {
  const of = (a: 0 | 1 | 2): number => Math.max(Math.abs(min[a] + origin[a]), Math.abs(max[a] + origin[a]));
  return [of(0), of(1), of(2)];
}

/** The largest coordinate size per axis of `xyz`, the coordinates a file holds. */
export function largestCoordinates(xyz: ArrayLike<number>): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < xyz.length; i++) {
    const v = Math.abs(xyz[i]!);
    if (v > out[i % 3]!) out[i % 3] = v;
  }
  return out;
}
