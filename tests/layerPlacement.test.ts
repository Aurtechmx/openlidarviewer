/**
 * The placement fold helpers (float64-transform.md step 3). Two properties
 * carry the whole design: the identity returns the SAME object — the wiring
 * into bounds/picking/accumulators is then a provable no-op while mounting
 * stays disabled — and a real translation folds in Float64 and round-trips
 * exactly, because nothing is re-quantised.
 */
import { describe, it, expect } from 'vitest';
import {
  isIdentityPlacement,
  placeAabb,
  placePoint,
  rayOriginToLayer,
  accumulatorOffset,
  mergePlacedBounds,
  placeBufferInto,
  contributorsShareOneOrigin,
  sharedDrawnOrigin,
} from '../src/render/layerPlacement';
import {
  createProjectFrame,
  layerTransform,
} from '../src/geo/ProjectSpatialFrame';

const FRAME = createProjectFrame([516_000, 4_644_000, 70]);
const IDENTITY = layerTransform(FRAME, [516_000, 4_644_000, 70]);
const OFFSET = layerTransform(FRAME, [516_100, 4_644_050, 71]);

describe('identity placement', () => {
  it('recognises null, undefined, and the zero transform', () => {
    expect(isIdentityPlacement(null)).toBe(true);
    expect(isIdentityPlacement(undefined)).toBe(true);
    expect(isIdentityPlacement(IDENTITY)).toBe(true);
    expect(isIdentityPlacement(OFFSET)).toBe(false);
  });

  it('returns the SAME objects, bit-identical', () => {
    const aabb = { min: [0, 0, 0] as [number, number, number], max: [1, 2, 3] as [number, number, number] };
    const p: readonly [number, number, number] = [4, 5, 6];
    expect(placeAabb(aabb, null)).toBe(aabb);
    expect(placeAabb(aabb, IDENTITY)).toBe(aabb);
    expect(placePoint(p, IDENTITY)).toBe(p);
    expect(rayOriginToLayer(p, IDENTITY)).toBe(p);
    expect(accumulatorOffset(IDENTITY)).toEqual([0, 0, 0]);
  });
});

describe('a real translation', () => {
  it('places an AABB by the sourceToProject delta', () => {
    const aabb = { min: [0, 0, 0] as [number, number, number], max: [10, 10, 5] as [number, number, number] };
    const placed = placeAabb(aabb, OFFSET);
    expect(placed.min).toEqual([100, 50, 1]);
    expect(placed.max).toEqual([110, 60, 6]);
    // The input is untouched — placement is data about the layer.
    expect(aabb.min).toEqual([0, 0, 0]);
  });

  it('ray-down then point-up round-trips exactly', () => {
    const rayOrigin: readonly [number, number, number] = [107.5, 53.25, 4.125];
    const down = rayOriginToLayer(rayOrigin, OFFSET);
    // In the layer frame the ray sits at project − delta…
    expect(down).toEqual([7.5, 3.25, 3.125]);
    // …and a hit found there lifts back to exactly where the ray was.
    expect(placePoint(down, OFFSET)).toEqual([107.5, 53.25, 4.125]);
  });

  it('accumulator offset is the concrete delta tuple', () => {
    expect(accumulatorOffset(OFFSET)).toEqual([100, 50, 1]);
  });

  it('agrees with the frame maths it composes with', () => {
    // placePoint must be sourceLocalToProjectLocal by another name — one
    // fold, written once. Divergence here would mean two definitions of
    // "where a layer sits".
    const p: readonly [number, number, number] = [1.5, 2.5, 3.5];
    const viaPlacement = placePoint(p, OFFSET);
    expect(viaPlacement).toEqual([
      p[0] + OFFSET.sourceToProject[0],
      p[1] + OFFSET.sourceToProject[1],
      p[2] + OFFSET.sourceToProject[2],
    ]);
  });
});

describe('mergePlacedBounds', () => {
  const A = { min: [0, 0, 0] as [number, number, number], max: [10, 10, 5] as [number, number, number] };
  const B = { min: [-2, 1, 0] as [number, number, number], max: [4, 20, 3] as [number, number, number] };

  it('merges identity layers exactly like a raw min/max merge', () => {
    const merged = mergePlacedBounds([
      { bounds: A, placement: IDENTITY },
      { bounds: B, placement: null },
    ]);
    expect(merged).toEqual([-2, 0, 0, 10, 20, 5]);
  });

  it('folds a placement before merging', () => {
    const merged = mergePlacedBounds([
      { bounds: A, placement: IDENTITY },
      { bounds: A, placement: OFFSET },
    ]);
    // The placed copy sits 100/50/1 away, so the union spans both.
    expect(merged).toEqual([0, 0, 0, 110, 60, 6]);
  });

  it('takes streaming bounds as a raw sextuple', () => {
    const merged = mergePlacedBounds([{ bounds: A }], [-5, -5, -5, 1, 1, 1]);
    expect(merged).toEqual([-5, -5, -5, 10, 10, 5]);
  });

  it('returns null for nothing visible', () => {
    expect(mergePlacedBounds([])).toBeNull();
    expect(mergePlacedBounds([], null)).toBeNull();
  });
});

describe('placeBufferInto', () => {
  it('the identity copies positions verbatim and returns the advanced offset', () => {
    const src = new Float32Array([1, 2, 3, 4, 5, 6]);
    const dest = new Float32Array(6);
    const next = placeBufferInto(dest, 0, src, IDENTITY);
    expect(Array.from(dest)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(next).toBe(6);
  });

  it('a real placement folds the translation into every point', () => {
    const [dx, dy, dz] = accumulatorOffset(OFFSET);
    const src = new Float32Array([0, 0, 0, 10, 20, 30]);
    const dest = new Float32Array(6);
    placeBufferInto(dest, 0, src, OFFSET);
    expect(Array.from(dest)).toEqual([dx, dy, dz, 10 + dx, 20 + dy, 30 + dz]);
  });

  it('writes at a non-zero destination offset without touching earlier slots', () => {
    const src = new Float32Array([7, 8, 9]);
    const dest = new Float32Array([1, 1, 1, 0, 0, 0]);
    const next = placeBufferInto(dest, 3, src, IDENTITY);
    expect(Array.from(dest)).toEqual([1, 1, 1, 7, 8, 9]);
    expect(next).toBe(6);
  });
});

describe('contributorsShareOneOrigin', () => {
  const O: readonly [number, number, number] = [500_000, 4_000_000, 100];
  const placed = {
    sourceOrigin: O,
    sourceToProject: [1000, 0, 0] as const,
    projectToSource: [-1000, 0, 0] as const,
  };

  it('is true for unplaced contributors sharing one origin', () => {
    expect(contributorsShareOneOrigin([
      { placement: null, cloud: { sourceOrigin: O } },
      { placement: null, cloud: { sourceOrigin: [500_000, 4_000_000, 100] } },
    ])).toBe(true);
  });

  it('is false when the origins differ', () => {
    expect(contributorsShareOneOrigin([
      { placement: null, cloud: { sourceOrigin: O } },
      { placement: null, cloud: { sourceOrigin: [501_000, 4_000_000, 100] } },
    ])).toBe(false);
  });

  it('is true for a single PLACED contributor, anchored at its origin less its placement', () => {
    // A scan left on its own after the scan that set the project origin was
    // closed: its surface is in the project frame, one translation from its
    // own origin, so the export is anchored at the project origin.
    expect(contributorsShareOneOrigin([
      { placement: placed, cloud: { sourceOrigin: O } },
    ])).toBe(true);
  });

  it('is false for a placed contributor read with another at the same origin', () => {
    expect(contributorsShareOneOrigin([
      { placement: placed, cloud: { sourceOrigin: O } },
      { placement: null, cloud: { sourceOrigin: O } },
    ])).toBe(false);
  });

  it('treats an identity placement as unplaced', () => {
    expect(contributorsShareOneOrigin([
      { placement: { sourceOrigin: O, sourceToProject: [0, 0, 0], projectToSource: [0, 0, 0] }, cloud: { sourceOrigin: O } },
    ])).toBe(true);
  });
});

describe('sharedDrawnOrigin', () => {
  const P: [number, number, number] = [516_000, 4_644_000, 70];
  const far: [number, number, number] = [516_100, 4_644_050, 71];
  const anchor = { cloud: { sourceOrigin: P }, placement: IDENTITY, compatibility: 'verified' as const };
  const placed = { cloud: { sourceOrigin: far }, placement: OFFSET, compatibility: 'verified' as const };

  it('is the project origin for layers placed in one frame, and for one of them alone', () => {
    expect(sharedDrawnOrigin([anchor, placed])).toEqual(P);
    expect(sharedDrawnOrigin([placed])).toEqual(P);
  });

  it('is the file origin of layers read from the same one, whatever their verdicts', () => {
    expect(sharedDrawnOrigin([{ cloud: { sourceOrigin: far } }, { cloud: { sourceOrigin: [...far] }, compatibility: 'horizontal-only' }])).toEqual(far);
  });

  it('is null when a layer read from another origin is not verified, even where the numbers agree', () => {
    for (const compatibility of ['horizontal-only', 'unknown', 'incompatible', undefined] as const) {
      expect(sharedDrawnOrigin([anchor, { ...placed, compatibility }])).toBeNull();
      expect(sharedDrawnOrigin([placed, { cloud: { sourceOrigin: P }, compatibility }])).toBeNull();
    }
  });

  it('is null for no layer, and for a layer with no origin', () => {
    expect(sharedDrawnOrigin([])).toBeNull();
    expect(sharedDrawnOrigin([anchor, { cloud: { sourceOrigin: null }, compatibility: 'verified' }])).toBeNull();
  });
});
