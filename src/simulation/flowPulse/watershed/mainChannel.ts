/**
 * mainChannel.ts — the longest flow path of a catchment, its profile and the
 * slopes read from it.
 *
 * The main channel is the D8 path from the cell with the longest flow length
 * to the outlet (ties go to the lowest cell index), followed downstream with
 * `receiver`. `cells` runs from the divide end to the outlet.
 *
 * Profile. `distanceM[i]` is the flow distance from the divide end to cell i,
 * so the first entry is 0 and the last is the channel length. `elevationM[i]`
 * is the height of the cell above the outlet cell, in metres (height
 * differences times `verticalToMetres`); it is NaN when the vertical unit is
 * not known in metres. `interpolated[i]` is 1 where the DTM `coverage` of the
 * cell is 1 (filled from neighbours, not measured), else 0.
 *
 * Ground. Given the original DTM heights (`ground.z`), `groundM[i]` is the
 * ground height of cell i on the same reference as `elevationM`: above the
 * outlet's filled level, so an offset between the two is kept rather than
 * subtracted away. `riseM[i]` is how far conditioning raised the cell: the
 * epsilon-free spill level (`ground.spill`) minus the ground, in metres. Both
 * are NaN where the vertical unit is not in metres or the cell has no ground
 * height (no finite DTM height, or DTM coverage 0).
 *
 * Slopes, both metres of fall per metre of channel:
 *  - 10-85: (E85 - E10) / (0.75 L), where E10 and E85 are the heights at 10 %
 *    and 85 % of the length measured up the channel from the outlet, read from
 *    the profile by linear interpolation.
 *  - Taylor-Schwarz: [L / sum(l_i / sqrt(S_i))]^2 over 10 equal reaches by
 *    length, S_i the fall over reach i. A reach flatter than 1e-4 (one that
 *    does not fall, or falls less) uses S_i = 1e-4, so it counts as nearly
 *    level rather than dividing by zero. The floor applies to any reach below
 *    it: a filled flat on the routed surface falls by about 1e-13 m, and
 *    taken as its own slope that one reach would set the whole figure.
 *  - Three reaches (thirds, from the divide end) are reported for the report's
 *    reach table; their slopes are the plain fall over length, and may be zero
 *    or negative on a channel that rises over a short stretch.
 *
 * Why a figure is withheld, in order: 'open-catchment' (the channel may extend
 * beyond the data, so only its length is stated, as a minimum), then
 * 'vertical-unresolved' (no height in metres), then 'too-small' (a channel
 * without length) or 'not-applicable' (a cell without a height).
 *
 * D8 lengths run long: a path made of steps in 8 grid directions is longer
 * than the straight line it follows. On square cells the worst case is about
 * 8.2 %; on cells with unequal sides it is more. The bound for the run's own
 * grid (see `d8LengthBiasForCell`) is carried in `d8LengthBiasMax` so the
 * report can state it.
 *
 * Pure: no DOM. Reads the grid, the routing and the mask; changes none.
 */

import type { FlowGrid } from '../flowTypes';
import { traceDownstream, type D8Result } from '../d8Flow';
import { flowLengthToOutlet } from '../flowLength';
import type { Figure, Withheld, WithheldReason } from './catchmentMorphometrics';

/**
 * The worst-case relative excess of a D8 path over the straight line it
 * follows, on cells `dx` by `dy` (any common unit): the maximum over line
 * directions of (shortest 8-direction path / straight length) - 1. For square
 * cells it is sqrt(4 - 2 sqrt 2) - 1, about 0.0824; it grows as the cell sides
 * differ. Returns NaN for a cell without a positive finite size.
 */
export function d8LengthBiasForCell(dx: number, dy: number): number {
  if (!(dx > 0 && dy > 0 && Number.isFinite(dx) && Number.isFinite(dy))) return NaN;
  const diag = Math.hypot(dx, dy);
  // A line covering `a` cells along the long-step axis and `b <= a` across:
  // the shortest path is b diagonal steps plus (a - b) axis steps. The ratio
  // of a linear cost to a norm is quasi-concave on the segment, so a ternary
  // search over t = b / a in [0, 1] finds its maximum.
  const worst = (sa: number, sb: number): number => {
    const ratio = (t: number) => (t * diag + (1 - t) * sa) / Math.hypot(sa, t * sb);
    let lo = 0, hi = 1;
    for (let k = 0; k < 200; k++) {
      const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
      if (ratio(m1) < ratio(m2)) lo = m1; else hi = m2;
    }
    return ratio((lo + hi) / 2);
  };
  return Math.max(worst(dx, dy), worst(dy, dx)) - 1;
}

export const TAYLOR_SCHWARZ_REACHES = 10;
/** Slope used for a reach that falls less than this, or not at all (m/m). */
export const TAYLOR_SCHWARZ_FLOOR_SLOPE = 1e-4;
const REPORT_REACHES = 3;

export interface MainChannel {
  /** Divide end to outlet. */
  readonly cells: Int32Array;
  /** Bound 'minimum' when the catchment is open. */
  readonly lengthM: Figure<number>;
  readonly profile: {
    /** Flow distance from the divide end. */
    readonly distanceM: Float64Array;
    /** Height above the outlet cell; NaN when the vertical unit is unresolved. */
    readonly elevationM: Float64Array;
    /** 1 where the cell's DTM coverage is 1 (interpolated). */
    readonly interpolated: Uint8Array;
    /** Ground (original DTM) height above the outlet's filled level; absent without a ground. */
    readonly groundM?: Float64Array;
    /** Conditioning rise, epsilon-free spill level minus ground; absent without a ground. */
    readonly riseM?: Float64Array;
    /** DTM coverage per station: 2 measured, 1 interpolated, 0 none. */
    readonly support?: Uint8Array;
  };
  /** (E85 - E10) / (0.75 L), m/m. */
  readonly slope1085: Figure<number>;
  /** [L / sum(l_i / sqrt(S_i))]^2 over 10 equal reaches, m/m. */
  readonly slopeTaylorSchwarz: Figure<number>;
  /** Three reaches (thirds from the divide end); empty when slopes are withheld. */
  readonly reachSlopes: readonly { readonly fromM: number; readonly toM: number; readonly slope: number }[];
  /**
   * The largest fraction by which a straight channel's D8 length can exceed
   * its true length on this grid; about 0.0824 on square cells.
   */
  readonly d8LengthBiasMax: number;
}

/** What a station's ground height rests on. */
export type ProfileSupport = 'measured' | 'interpolated' | 'none';

/** The support of station `k`: measured, interpolated, or none (no ground height). */
export function profileSupport(ch: MainChannel, k: number): ProfileSupport {
  const p = ch.profile;
  // A missing ground height shows only where the filled height is known.
  const noGround = p.groundM !== undefined && Number.isNaN(p.groundM[k]!) && Number.isFinite(p.elevationM[k]!);
  if (p.support?.[k] === 0 || noGround) return 'none';
  return p.interpolated[k] === 1 ? 'interpolated' : 'measured';
}

function withheld(reason: WithheldReason): Withheld {
  return { withheld: reason };
}

/** Height at distance `d` from the divide end, by linear interpolation along the profile. */
function elevationAt(distance: Float64Array, elevation: Float64Array, d: number): number {
  const last = distance.length - 1;
  if (d <= distance[0]) return elevation[0];
  if (d >= distance[last]) return elevation[last];
  // Binary search for the segment holding d.
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (distance[mid] <= d) lo = mid; else hi = mid;
  }
  const span = distance[hi] - distance[lo];
  if (!(span > 0)) return elevation[lo];
  return elevation[lo] + ((elevation[hi] - elevation[lo]) * (d - distance[lo])) / span;
}

/**
 * Taylor-Schwarz slope of a profile, m/m: [L / sum(l_i / sqrt(S_i))]^2 over
 * 10 equal reaches, heights read by linear interpolation. `distanceM` runs
 * from the divide end (0) to the outlet (`lengthM`).
 */
export function taylorSchwarzSlope(distanceM: Float64Array, elevationM: Float64Array, lengthM: number): number {
  const reachLength = lengthM / TAYLOR_SCHWARZ_REACHES;
  let sum = 0;
  for (let r = 0; r < TAYLOR_SCHWARZ_REACHES; r++) {
    const fall = elevationAt(distanceM, elevationM, r * reachLength) - elevationAt(distanceM, elevationM, (r + 1) * reachLength);
    const slope = fall / reachLength;
    sum += reachLength / Math.sqrt(Math.max(slope, TAYLOR_SCHWARZ_FLOOR_SLOPE));
  }
  return (lengthM / sum) ** 2;
}

export function mainChannel(input: {
  grid: FlowGrid;
  routed: D8Result;
  outlet: number;
  mask: Uint8Array;
  complete: boolean;
  verticalToMetres: number | null;
  coverage: Uint8Array;
  /** The original DTM heights and, from a conditioned run, the epsilon-free spill levels. */
  ground?: { readonly z: ArrayLike<number>; readonly spill?: ArrayLike<number> | null } | null;
}): MainChannel {
  const { grid, routed, outlet, mask, complete, coverage } = input;
  const vertical = input.verticalToMetres != null && Number.isFinite(input.verticalToMetres) && input.verticalToMetres > 0
    ? input.verticalToMetres
    : null;

  // --- The longest path ----------------------------------------------------
  const flow = flowLengthToOutlet(grid, routed, outlet, 'm');
  let start = -1;
  let best = -1;
  for (let i = 0; i < flow.length.length; i++) {
    const len = flow.length[i];
    if (mask[i] === 0 || Number.isNaN(len)) continue;
    if (len > best) { best = len; start = i; } // strict: the lowest index wins a tie
  }

  let cells = new Int32Array(0);
  if (start >= 0) {
    const path = traceDownstream(routed, start);
    const stop = path.indexOf(outlet);
    cells = stop >= 0 ? Int32Array.from(path.subarray(0, stop + 1)) : Int32Array.from(path);
  }

  const n = cells.length;
  const lengthValue = start >= 0 ? best : 0;
  const open = !complete;
  const lengthM: Figure<number> = start < 0 && !open ? withheld('too-small')
    : open ? { value: lengthValue, bound: 'minimum' } : { value: lengthValue };

  // --- Profile -------------------------------------------------------------
  const distanceM = new Float64Array(n);
  const elevationM = new Float64Array(n);
  const interpolated = new Uint8Array(n);
  const outletZ = outlet >= 0 && outlet < grid.z.length ? grid.z[outlet] : NaN;
  for (let k = 0; k < n; k++) {
    const cell = cells[k];
    distanceM[k] = lengthValue - flow.length[cell];
    elevationM[k] = vertical === null ? NaN : (grid.z[cell] - outletZ) * vertical;
    interpolated[k] = coverage[cell] === 1 ? 1 : 0;
  }
  const ground = input.ground ?? null;
  let profile: MainChannel['profile'] = { distanceM, elevationM, interpolated };
  if (ground) {
    const groundM = new Float64Array(n);
    const riseM = new Float64Array(n);
    const support = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      const cell = cells[k];
      support[k] = coverage[cell] ?? 0;
      const gz = ground.z[cell];
      if (vertical === null || support[k] === 0 || !Number.isFinite(gz)) {
        groundM[k] = NaN;
        riseM[k] = NaN;
        continue;
      }
      groundM[k] = (gz - outletZ) * vertical;
      const top = ground.spill ? ground.spill[cell] : grid.z[cell];
      riseM[k] = Math.max(0, (top - gz) * vertical);
    }
    profile = { ...profile, groundM, riseM, support };
  }

  // --- Slopes --------------------------------------------------------------
  let gate: Withheld | null = null;
  if (open) gate = withheld('open-catchment');
  else if (vertical === null) gate = withheld('vertical-unresolved');
  else if (!(lengthValue > 0) || n < 2) gate = withheld('too-small');
  else if (elevationM.some((e) => !Number.isFinite(e))) gate = withheld('not-applicable');

  if (gate !== null) {
    return { cells, lengthM, profile, slope1085: gate, slopeTaylorSchwarz: gate, reachSlopes: [], d8LengthBiasMax: d8LengthBiasForCell(grid.cellMetresX, grid.cellMetresY) };
  }

  const L = lengthValue;
  const heightAt = (d: number) => elevationAt(distanceM, elevationM, d);

  // Up the channel from the outlet: 85 % is 0.15 L from the divide end, 10 % is 0.90 L.
  const e85 = heightAt(0.15 * L);
  const e10 = heightAt(0.9 * L);
  const slope1085: Figure<number> = { value: (e85 - e10) / (0.75 * L) };

  const slopeTaylorSchwarz: Figure<number> = { value: taylorSchwarzSlope(distanceM, elevationM, L) };

  const reachSlopes: { fromM: number; toM: number; slope: number }[] = [];
  for (let r = 0; r < REPORT_REACHES; r++) {
    const fromM = (r * L) / REPORT_REACHES;
    const toM = ((r + 1) * L) / REPORT_REACHES;
    reachSlopes.push({ fromM, toM, slope: (heightAt(fromM) - heightAt(toM)) / (toM - fromM) });
  }

  return { cells, lengthM, profile, slope1085, slopeTaylorSchwarz, reachSlopes, d8LengthBiasMax: d8LengthBiasForCell(grid.cellMetresX, grid.cellMetresY) };
}
