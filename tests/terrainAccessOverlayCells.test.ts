import { describe, expect, it } from 'vitest';
import {
  buildTerrainAccessMapBuffers,
  buildTerrainAccessRouteBuffers,
  terrainAccessOverlayFrame,
} from '../src/render/terrainAccessOverlayGeometry';
import type { TerrainAccessGrid } from '../src/simulation/terrainAccess/terrainAccessTypes';
import type { TraversabilityMapCell } from '../src/simulation/terrainAccess/traversabilityCost';

/** A 3 x 2 grid with one valid cell at (col 2, row 1). */
function grid(): TerrainAccessGrid {
  const valid = new Uint8Array(6);
  valid[5] = 1;
  return { cols: 3, rows: 2, z: new Float32Array(6).fill(7), valid } as unknown as TerrainAccessGrid;
}
const map = Array.from({ length: 6 }, () => ({ state: 'low-cost' })) as unknown as TraversabilityMapCell[];

describe('Terrain Access overlay cells sit on the DTM cell they cover', () => {
  it('draws cell (col, row) over [origin + col·cell, origin + (col + 1)·cell) on both axes, Z-up', () => {
    const frame = terrainAccessOverlayFrame('z', 100, 200, 2);
    const { verts, cellsDrawn } = buildTerrainAccessMapBuffers(grid(), map, frame);
    expect(cellsDrawn).toBe(1);
    const xs = [], ys = [];
    for (let i = 0; i < verts.length; i += 3) { xs.push(verts[i]); ys.push(verts[i + 1]); }
    expect(Math.min(...xs)).toBe(104);
    expect(Math.max(...xs)).toBe(106);
    expect(Math.min(...ys)).toBe(202);
    expect(Math.max(...ys)).toBe(204);
  });

  it('negates the northing span for a Y-up scan', () => {
    const frame = terrainAccessOverlayFrame('y', 100, 200, 2);
    const { verts } = buildTerrainAccessMapBuffers(grid(), map, frame);
    const zs = [];
    for (let i = 0; i < verts.length; i += 3) zs.push(verts[i + 2]);
    expect(Math.min(...zs)).toBe(-204);
    expect(Math.max(...zs)).toBe(-202);
  });

  it('runs the route through cell centres', () => {
    const frame = terrainAccessOverlayFrame('z', 100, 200, 2);
    const { verts } = buildTerrainAccessRouteBuffers(grid(), [0, 5], frame);
    expect(Array.from(verts)).toEqual([101, 201, 7, 105, 203, 7]);
  });
});
