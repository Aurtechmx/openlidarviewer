/**
 * pointFilterAccept.ts
 *
 * A pure per-point visibility predicate that mirrors, on the CPU, exactly what
 * the GPU size-node folds do on screen (see `Viewer._applySizeMode` and the
 * `_elevMaskMultiplier` / `_classMaskMultiplier` / `_intenMaskMultiplier`
 * nodes). Interaction paths — picking, measuring, snapping, probing,
 * annotating, focus — use this so "you can't select a point you can't see":
 * a point hidden by the class, elevation, or intensity filter is rejected as a
 * hit candidate, keeping pick and render in lockstep point-for-point.
 *
 * Pure data in / function out: no three.js, no DOM, unit-tested in Node.
 */

import { classVisibleAt } from './class/classMaskUniform';
import { elevWindowFor } from './elevationWindowResolver';
import type { UpAxis } from './elevationFilterUniform';
import { ATTR_INTENSITY_INVALID } from '../model/PointCloud';
import { INTENSITY_VALIDITY_ATTRIBUTE } from './pointAttributeLayout';

/**
 * A snapshot of the active filter windows, in the SAME spaces the GPU uniforms
 * use, so the CPU test matches the shader bit-for-bit:
 *   - `elevMin`/`elevMax` are in ATTRIBUTE space (origin-shifted along the up
 *     axis), the same space the mesh's local `positions` live in;
 *   - `intenMin`/`intenMax` are raw intensity units (no shift);
 *   - `classMask` is the shared 256-entry visibility mask.
 * Each channel is applied only when its `*Active` flag is set (mirroring the
 * gated folds), and only when the buffer actually carries that attribute.
 */
export interface PointFilterWindow {
  classActive: boolean;
  classMask: ArrayLike<number> | null;
  elevActive: boolean;
  /** Index into an interleaved xyz triple for the up axis: 2 = Z-up, 1 = Y-up. */
  elevAxisIdx: 1 | 2;
  elevMin: number;
  elevMax: number;
  intenActive: boolean;
  intenMin: number;
  intenMax: number;
}

/**
 * Build a `(index) => boolean` accept predicate for one point buffer, or
 * `undefined` when no filter applies to it (the all-visible hot path — callers
 * then pass no predicate and the search runs exactly as it did pre-feature).
 *
 * A channel contributes a test only when it is BOTH active AND backed by the
 * needed data (class needs `classMask` + `classification`; intensity needs
 * `intensity`; elevation always has positions). Windows are inclusive on both
 * ends, matching the shader's `step(min,x) * step(x,max)` fold.
 *
 * `attributeInvalid` is the cloud's per-point validity mask. While the
 * intensity filter applies, a point flagged `ATTR_INTENSITY_INVALID` (its
 * stored 0 is a placeholder, not a measurement) never passes, matching the
 * shader's `aIntenValid` fold. Omitted, every intensity counts as measured.
 */
export function buildPointFilterAccept(
  positions: ArrayLike<number>,
  classification: ArrayLike<number> | null | undefined,
  intensity: ArrayLike<number> | null | undefined,
  w: PointFilterWindow,
  attributeInvalid?: ArrayLike<number> | null,
): ((index: number) => boolean) | undefined {
  const useClass = w.classActive && w.classMask != null && classification != null;
  const useElev = w.elevActive;
  const useInten = w.intenActive && intensity != null;
  if (!useClass && !useElev && !useInten) return undefined;

  const mask = w.classMask;
  const axis = w.elevAxisIdx;
  return (index: number): boolean => {
    if (useClass && !classVisibleAt(mask as ArrayLike<number>, classification![index])) {
      return false;
    }
    if (useElev) {
      const e = positions[index * 3 + axis];
      if (e < w.elevMin || e > w.elevMax) return false;
    }
    if (useInten) {
      const v = intensity![index];
      if (v < w.intenMin || v > w.intenMax) return false;
      if (!intensityMeasuredAt(attributeInvalid, index)) return false;
    }
    return true;
  };
}

/** The elevation portion of a {@link PointFilterWindow}, in one cloud's attribute space. */
export interface ElevWindowFields {
  /** Index into an interleaved xyz triple for the up axis: 2 = Z-up, 1 = Y-up. */
  readonly elevAxisIdx: 1 | 2;
  readonly elevMin: number;
  readonly elevMax: number;
}

/**
 * Convert a world-space elevation window into ONE cloud's attribute space using
 * THAT cloud's origin and up-axis — the exact per-cloud conversion the GPU takes
 * (`elevationWindowResolver.elevWindowFor`), so a CPU pick / lasso edit and the
 * shader clip the same true height on EVERY layer, not just the primary one.
 * Positions are stored origin-shifted, so a window converted with cloud A's
 * origin tests cloud B (recentred elsewhere) at the wrong height — this is the
 * seam that stops that. Reuses the resolver; it never forks a second convention.
 * Off (`world === undefined`) still returns finite bounds (never consulted, since
 * the caller gates on `elevActive`), matching the resolver and the shader.
 */
export function elevWindowFieldsFor(
  world: readonly [number, number] | undefined,
  originAlongAxis: number,
  axis: UpAxis,
): ElevWindowFields {
  const w = elevWindowFor(world, originAlongAxis, axis);
  return { elevAxisIdx: w.axisIsZ === 1 ? 2 : 1, elevMin: w.min, elevMax: w.max };
}

/** Whether any of `count` points passes `accept`; with no predicate, whether there is a point. Stops at the first hit. */
export function anyAccepted(count: number, accept: ((index: number) => boolean) | undefined): boolean {
  if (!accept) return count > 0;
  for (let i = 0; i < count; i++) if (accept(i)) return true;
  return false;
}

/** One layer for {@link ShownPointsMemo}: what its answer depends on, its point count, and its predicate, built only when asked. */
export interface ShownLayer {
  readonly key: unknown;
  readonly count: number;
  readonly accept: () => ((index: number) => boolean) | undefined;
}

/**
 * Whether any point of the given layers is drawn, remembered against the state
 * it was worked out for. With every point hidden the answer walks every point,
 * so a caller that asks once a frame only pays that when the state changes.
 */
export class ShownPointsMemo {
  private _key: string | null = null;
  private _shown = false;

  shown(state: unknown, layers: readonly ShownLayer[]): boolean {
    const key = JSON.stringify([state, layers.map((l) => l.key)]);
    if (key !== this._key) {
      this._key = key;
      this._shown = layers.some((l) => anyAccepted(l.count, l.accept()));
    }
    return this._shown;
  }
}

/*
 * Missing intensities. A point whose intensity is missing stores 0 in the
 * intensity buffer and sets `ATTR_INTENSITY_INVALID` in `attributeInvalid`.
 * The intensity filter must never pass such a point, or a missing return would
 * sit inside any window that contains 0 and be drawn, counted and picked as if
 * it were measured. The shader cannot read `attributeInvalid`, so a cloud with
 * at least one missing intensity uploads a per-point `aIntenValid` attribute
 * (1 measured, 0 missing) that the intensity mask multiplies in. A cloud with
 * none uploads nothing extra and keeps the plain mask.
 */

/** The geometry attribute name the size graph reads for intensity validity. */
export const INTENSITY_VALID_ATTRIBUTE = INTENSITY_VALIDITY_ATTRIBUTE.name;

/** Whether point `index` carries a measured intensity (no missing flag). */
export function intensityMeasuredAt(
  attributeInvalid: ArrayLike<number> | null | undefined,
  index: number,
): boolean {
  return !attributeInvalid || ((attributeInvalid[index] ?? 0) & ATTR_INTENSITY_INVALID) === 0;
}

/**
 * The per-point validity data for the `aIntenValid` attribute: 1 where the
 * intensity was measured, 0 where it is missing, one float per instance.
 * Null when the cloud carries no intensity, no mask, or no missing intensity
 * among its `count` points, so such clouds upload nothing extra.
 */
export function intensityValidityData(
  count: number,
  intensity: ArrayLike<number> | null | undefined,
  attributeInvalid: ArrayLike<number> | null | undefined,
): Float32Array | null {
  if (!intensity || !attributeInvalid) return null;
  const n = Math.max(0, Math.trunc(count));
  const m = Math.min(n, attributeInvalid.length);
  let first = -1;
  for (let i = 0; i < m; i++) {
    if ((attributeInvalid[i] & ATTR_INTENSITY_INVALID) !== 0) { first = i; break; }
  }
  if (first < 0) return null;
  const data = new Float32Array(n).fill(1);
  for (let i = first; i < m; i++) {
    if ((attributeInvalid[i] & ATTR_INTENSITY_INVALID) !== 0) data[i] = 0;
  }
  return data;
}
