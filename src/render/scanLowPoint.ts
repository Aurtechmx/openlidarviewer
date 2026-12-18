/**
 * The lowest kept height over loaded point buffers, for the reference plane's
 * "Use scan minimum".
 *
 * Noise (class 7 or 18) and Withheld points are left out, so one stray return
 * below the ground does not set the plane. A buffer whose class or flag channel
 * does not line up with its points is read without that channel.
 */
import { isNoiseClass } from '../terrain/ground/classificationFilter';
import { isWithheld } from '../science/withheldPolicy';

export interface LowPointBuffer {
  /** Interleaved XYZ. */
  readonly pos: Float32Array;
  readonly cls?: ArrayLike<number> | null;
  readonly flags?: ArrayLike<number> | null;
  /** Added to every point, for a layer placed in the project frame. */
  readonly offset?: readonly [number, number, number] | null;
}

export interface LowPoint {
  /** The lowest kept coordinate on the up axis. */
  readonly height: number;
  /** Points left out as noise or Withheld. */
  readonly leftOut: number;
}

/** The lowest kept coordinate on axis `upIndex`, or null when no point is kept. */
export function lowestKeptHeight(buffers: Iterable<LowPointBuffer>, upIndex: 1 | 2): LowPoint | null {
  let low = Infinity;
  let leftOut = 0;
  for (const b of buffers) {
    const n = Math.floor(b.pos.length / 3);
    const cls = b.cls && b.cls.length === n ? b.cls : null;
    const flags = b.flags && b.flags.length === n ? b.flags : null;
    const shift = b.offset ? b.offset[upIndex] : 0;
    for (let i = 0; i < n; i++) {
      if ((cls && isNoiseClass(cls[i])) || (flags && flags[i] !== 0 && isWithheld(flags[i]))) {
        leftOut++;
        continue;
      }
      const v = b.pos[i * 3 + upIndex] + shift;
      if (v < low) low = v;
    }
  }
  return Number.isFinite(low) ? { height: low, leftOut } : null;
}
