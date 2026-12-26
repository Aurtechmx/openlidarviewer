/**
 * The step of coordinates a file stores as 32-bit floats.
 *
 * Positions are held as Float32 offsets from an origin near the cloud, so a
 * file with 32-bit coordinates of 3,200,000 is held on a fine grid although
 * its own values are 0.25 m apart. The loaders record that source step here,
 * per axis, and the measurement tools read it beside the step of the held
 * positions (`render/measure/geometry.ts`).
 */
import type { SourceFloat32Step } from '../model/PointCloud';
import { float32Spacing } from '../geo/inMemoryPrecision';

type Triple = readonly [number, number, number];

const none = (step: readonly number[]): boolean =>
  step.every((s) => s === 0) || step.some((s) => !Number.isFinite(s));

/**
 * Per axis, the largest Float32 step of the values `at(point, axis)` over
 * `count` points; 0 for an axis not in `stored`. Points with a non-finite
 * coordinate are left out, as the loaders leave them out of the cloud.
 */
export function largestFloat32Steps(
  count: number,
  at: (point: number, axis: number) => number,
  stored: readonly [boolean, boolean, boolean] = [true, true, true],
): [number, number, number] {
  let rx = 0, ry = 0, rz = 0;
  for (let i = 0; i < count; i++) {
    const x = Math.abs(at(i, 0)), y = Math.abs(at(i, 1)), z = Math.abs(at(i, 2));
    if (!Number.isFinite(x + y + z)) continue;
    if (x > rx) rx = x;
    if (y > ry) ry = y;
    if (z > rz) rz = z;
  }
  return [stored[0] ? float32Spacing(rx) : 0, stored[1] ? float32Spacing(ry) : 0, stored[2] ? float32Spacing(rz) : 0];
}

/**
 * The record for float64 `coords` (xyz interleaved) whose axes marked in
 * `stored` were read from 32-bit floats holding the coordinate less `zero`.
 * Undefined when no axis is stored that way.
 */
export function sourceFloat32Step(
  coords: ArrayLike<number>,
  stored: readonly [boolean, boolean, boolean],
  zero: Triple = [0, 0, 0],
): SourceFloat32Step | undefined {
  if (!stored.some(Boolean)) return undefined;
  const step = largestFloat32Steps(Math.floor(coords.length / 3), (i, a) => coords[i * 3 + a] - zero[a], stored);
  return none(step) ? undefined : { step, zero: [zero[0], zero[1], zero[2]] };
}

/**
 * The record for coordinates stored at `steps` per axis and placed by the
 * column-major 4x4 matrix `m`. A pure translation keeps the point at which the
 * stored value is zero; under any other matrix a coordinate mixes the stored
 * axes, so each axis gets the sum of the steps that reach it.
 */
export function placedFloat32Step(steps: Triple, m: readonly number[]): SourceFloat32Step | undefined {
  const row = (r: number): number => Math.abs(m[r]) * steps[0] + Math.abs(m[r + 4]) * steps[1] + Math.abs(m[r + 8]) * steps[2];
  const step: [number, number, number] = [row(0), row(1), row(2)];
  if (none(step)) return undefined;
  const translated = [0, 1, 2].every((c) => [0, 1, 2].every((r) => m[c * 4 + r] === (r === c ? 1 : 0)));
  return translated ? { step, zero: [m[12], m[13], m[14]] } : { step };
}

/** Two records of one cloud as one: the coarser step per axis, and the zero point only when they share it. */
export function coarserFloat32Step(
  a: SourceFloat32Step | undefined,
  b: SourceFloat32Step | undefined,
): SourceFloat32Step | undefined {
  if (!a || !b) return a ?? b;
  const step: [number, number, number] = [Math.max(a.step[0], b.step[0]), Math.max(a.step[1], b.step[1]), Math.max(a.step[2], b.step[2])];
  const { zero } = a;
  // A record counts as stated by the file when the statement is what sets its coarsest axis.
  const top = Math.max(...step);
  const stated = Math.max(...a.step) === top && Math.max(...b.step) === top ? a.stated && b.stated : Math.max(...a.step) === top ? a.stated : b.stated;
  const how = stated ? { stated } : {};
  return zero && b.zero && zero.every((v, i) => v === b.zero![i]) ? { step, zero, ...how } : { step, ...how };
}
