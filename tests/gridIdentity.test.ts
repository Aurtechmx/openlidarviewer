/**
 * gridIdentity.test.ts: the ID of a terrain grid follows its heights, its
 * support, its selection and its place in the world, and nothing else.
 */
import { describe, it, expect } from 'vitest';
import { gridIdentity, placedGrid } from '../src/terrain/ground/gridIdentity';

const grid = (over: Record<string, unknown> = {}) => ({
  z: new Float32Array([1, 2, NaN, 4]), coverage: new Uint8Array([2, 1, 0, 2]), cols: 2, rows: 2, cellSizeM: 0.5, originH1: 3, originH2: 4, horizontalEpsg: 26919, verticalEpsg: null, ...over,
});
const place = { x: 500000, y: 4100000, z: 10 };
const frame = { crs: 'EPSG:26919', horizontalUnitToMetres: 1, verticalUnitToMetres: 1 };

describe('grid identity', () => {
  it('is an ID usable in a record, the same for equal grids', () => {
    const id = gridIdentity(grid(), place, frame);
    expect(id).toMatch(/^grid-[0-9a-f]{58}$/);
    expect(gridIdentity(grid(), { ...place }, { ...frame })).toBe(id);
    expect(gridIdentity(grid({ medianCount: 7 }), place, frame)).toBe(id);
  });

  it('changes with each thing it stands for', () => {
    const ids = [
      gridIdentity(grid(), place, frame),
      gridIdentity(grid({ z: new Float32Array([1, 2, NaN, 4.001]) }), place, frame),
      gridIdentity(grid({ coverage: new Uint8Array([2, 2, 0, 2]) }), place, frame),
      gridIdentity(grid({ cellSizeM: 0.25 }), place, frame),
      gridIdentity(grid({ originH1: 3.5 }), place, frame),
      gridIdentity(grid({ selection: new Uint8Array([1, 1, 1, 0]) }), place, frame),
      gridIdentity(grid(), { ...place, z: 11 }, frame),
      gridIdentity(grid(), place, { ...frame, verticalUnitToMetres: 0.3048 }),
      gridIdentity(grid(), place, { ...frame, crs: null }),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('names no coordinate system without a world position', () => {
    const panel = { crsName: 'EPSG:26919', resolvedUnitToMetres: 1, verticalUnitToMetres: 1, worldOriginX: 5, worldOriginY: 6, worldOriginZ: 7 };
    expect(placedGrid({}, panel)).toEqual({ worldOrigin: { x: 5, y: 6, z: 7 }, frame });
    expect(placedGrid({}, { ...panel, worldOriginZ: null })).toEqual({ worldOrigin: { x: 0, y: 0, z: 0 }, frame: { ...frame, crs: null } });
  });

  it('refuses a world position that is not finite', () => {
    expect(() => gridIdentity(grid(), { ...place, x: NaN }, frame)).toThrow(/worldOrigin\[0\] is not a finite number/);
  });
});
