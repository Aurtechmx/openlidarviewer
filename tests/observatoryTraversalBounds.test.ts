/**
 * Voxel traversal stays inside the grid and follows the half-open cell rule
 * (OB-LED-01: voxel i owns [i*h, (i+1)*h) on every axis, so the grid's own
 * max faces belong to no cell).
 *
 * The reference below is independent of the DDA: it lists every parameter at
 * which the segment crosses a grid plane, takes the cell of the entry point
 * and of each open interval's midpoint, and keeps only cells inside [0, n).
 * Inputs are dyadic (halves, quarters, integers), so plain double arithmetic
 * is exact here and the reference needs no rounding argument. Directions are
 * left unnormalised on purpose: the cell list does not depend on the scale.
 */
import { describe, expect, it } from 'vitest';
import type { AcquisitionStation } from '../src/model/AcquisitionStations';
import type { ObservationRayChunk } from '../src/observation/rays';
import {
  clipRayToDomain,
  domainGrid,
  packVoxelKey,
  packVoxelKeyInGrid,
  traverseRayChunks,
  traverseVoxelSteps,
  traverseVoxels,
  type ObservationDomain,
} from '../src/observation/ledger';

type V3 = readonly [number, number, number];
type Cell = [number, number, number];

const DOMAIN: ObservationDomain = { min: [0, 0, 0], max: [4, 4, 4] };
const H = 1;
const N: V3 = [4, 4, 4];

/** Independent segment/grid reference over [tEntry, tExit] (exact for dyadic inputs). */
function referenceCells(o: V3, d: V3, tEntry: number, tExit: number): Cell[] {
  const at = (t: number): number[] => [0, 1, 2].map((a) => o[a]! + t * d[a]!);
  const cellOf = (p: number[]): Cell => [0, 1, 2].map((a) => Math.floor((p[a]! - DOMAIN.min[a]!) / H)) as Cell;
  const ts = new Set<number>([tEntry, tExit]);
  for (let a = 0; a < 3; a++) {
    if (d[a] === 0) continue;
    for (let k = -2; k <= N[a]! + 2; k++) {
      const t = (DOMAIN.min[a]! + k * H - o[a]!) / d[a]!;
      if (t > tEntry && t < tExit) ts.add(t);
    }
  }
  const sorted = [...ts].sort((x, y) => x - y);
  const raw: Cell[] = [cellOf(at(tEntry))];
  for (let i = 0; i + 1 < sorted.length; i++) raw.push(cellOf(at((sorted[i]! + sorted[i + 1]!) / 2)));
  const out: Cell[] = [];
  for (const c of raw) {
    if (c.some((v, a) => v < 0 || v >= N[a]!)) continue;
    const last = out[out.length - 1];
    if (last && last[0] === c[0] && last[1] === c[1] && last[2] === c[2]) continue;
    out.push(c);
  }
  return out;
}

function dda(o: V3, d: V3, tMax = Infinity): Cell[] {
  const clip = clipRayToDomain(o, d, 0, tMax, DOMAIN);
  if (clip === null) return [];
  return traverseVoxels(o, d, clip.tEntry, clip.tExit, DOMAIN, H).map((v) => [v.ix, v.iy, v.iz]);
}

function ref(o: V3, d: V3, tMax = Infinity): Cell[] {
  const clip = clipRayToDomain(o, d, 0, tMax, DOMAIN);
  if (clip === null) return [];
  return referenceCells(o, d, clip.tEntry, clip.tExit);
}

const keysOf = (cells: Cell[]): number[] => cells.map(([x, y, z]) => packVoxelKey(x, y, z, 4, 4));

const CASES: { name: string; o: V3; d: V3; tMax?: number; expected?: Cell[] }[] = [
  { name: 'interior, axis-aligned', o: [0.5, 1.5, 2.5], d: [1, 0, 0], tMax: 3, expected: [[0, 1, 2], [1, 1, 2], [2, 1, 2], [3, 1, 2]] },
  { name: 'boundary: along the interior y=1 face', o: [0.5, 1, 2.5], d: [1, 0, 0], tMax: 3, expected: [[0, 1, 2], [1, 1, 2], [2, 1, 2], [3, 1, 2]] },
  { name: 'diagonal through an interior corner', o: [0.5, 0.5, 0.5], d: [1, 1, 0], tMax: 2.5, expected: [[0, 0, 0], [1, 1, 0], [2, 2, 0]] },
  { name: 'corner: 3D diagonal entering at the min corner', o: [-1, -1, -1], d: [1, 1, 1], expected: [[0, 0, 0], [1, 1, 1], [2, 2, 2], [3, 3, 3]] },
  { name: 'tangent: along the interior edge y=2, z=2', o: [-1, 2, 2], d: [1, 0, 0], expected: [[0, 2, 2], [1, 2, 2], [2, 2, 2], [3, 2, 2]] },
  { name: 'entering at the max X face, y=0.5, z=1.5', o: [6, 0.5, 1.5], d: [-1, 0, 0], expected: [[3, 0, 1], [2, 0, 1], [1, 0, 1], [0, 0, 1]] },
  { name: 'lying on the excluded max Y face', o: [-1, 4, 1.5], d: [1, 0, 0], expected: [] },
  { name: 'lying on the excluded max X face, moving in Y', o: [4, -1, 1.5], d: [0, 1, 0], expected: [] },
  { name: 'along the excluded max X / max Y edge', o: [4, 4, -1], d: [0, 0, 1], expected: [] },
  { name: 'entering at the max X/Y edge, diagonal', o: [5, 5, 2.5], d: [-1, -1, 0], expected: [[3, 3, 2], [2, 2, 2], [1, 1, 2], [0, 0, 2]] },
  { name: 'interior, leaving through the min faces', o: [2.5, 2.5, 2.5], d: [-1, -0.5, 0] },
  { name: 'entering exactly on the min X face', o: [-2, 0.5, 0.5], d: [1, 0, 0] },
  { name: 'oblique, crossing all three axes', o: [-0.5, 0.25, 3.75], d: [1, 0.5, -0.75] },
  { name: 'oblique from above the max Z face', o: [1.25, 0.75, 6], d: [0.5, 0.25, -1] },
  { name: 'zero-length, inside one cell', o: [1.5, 1.5, 1.5], d: [1, 0, 0], tMax: 0, expected: [[1, 1, 1]] },
];

describe('voxel traversal against an independent segment/grid reference (4x4x4)', () => {
  for (const c of CASES) {
    it(c.name, () => {
      const got = dda(c.o, c.d, c.tMax);
      expect(got).toEqual(ref(c.o, c.d, c.tMax));
      if (c.expected) expect(got).toEqual(c.expected);
      for (const cell of got) {
        for (let a = 0; a < 3; a++) {
          expect(cell[a]).toBeGreaterThanOrEqual(0);
          expect(cell[a]).toBeLessThan(N[a]!);
        }
      }
    });
  }

  it('the ray entering max X at y=0.5, z=1.5 gives keys 16..19 only', () => {
    expect(keysOf(dda([6, 0.5, 1.5], [-1, 0, 0])).sort((a, b) => a - b)).toEqual([16, 17, 18, 19]);
  });
});

describe('packVoxelKeyInGrid', () => {
  const grid = { nx: 4, ny: 4, nz: 4 };
  it('packs an in-grid cell as packVoxelKey does', () => {
    expect(packVoxelKeyInGrid(0, 1, 1, grid)).toBe(20);
  });
  it('refuses an index that would alias a real cell', () => {
    // (4, 0, 1) would pack to 20, the key of (0, 1, 1).
    expect(packVoxelKey(4, 0, 1, 4, 4)).toBe(20);
    expect(() => packVoxelKeyInGrid(4, 0, 1, grid)).toThrow(/outside/);
    expect(() => packVoxelKeyInGrid(-1, 0, 0, grid)).toThrow(/outside/);
    expect(() => packVoxelKeyInGrid(0, 0, 4, grid)).toThrow(/outside/);
  });
});

function oneRayChunk(d: V3, range: number): ObservationRayChunk {
  const len = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]);
  return {
    originIndex: Uint16Array.from([0]),
    direction: Float32Array.from([d[0] / len, d[1] / len, d[2] / len]),
    range: Float32Array.from([range]),
    returnOffset: Uint32Array.from([0]),
  };
}

function stationAt(origin: V3): AcquisitionStation {
  return { id: 's', source: 'ptx-block', pose: { worldTranslation: origin, localPositionSource: 'not-applicable' }, recordRange: { start: 0, end: 1 }, originStatus: 'DECLARED' };
}

function ledgerKeys(origin: V3, d: V3, range: number, domain = DOMAIN, h = H): number[] {
  const result = traverseRayChunks({
    domain,
    voxelEdge: h,
    stations: [stationAt(origin)],
    returnedChunks: [{ sourceIndex: 0, chunk: oneRayChunk(d, range), tauAbs: 0.25, tauRel: 0 }],
    notReadChunks: [],
  });
  return result.rows.map((r) => r.key).sort((a, b) => a - b);
}

describe('ledger rows from boundary rays', () => {
  it('a returned ray entering at max X credits only keys 16..19', () => {
    expect(ledgerKeys([6, 0.5, 1.5], [-1, 0, 0], 4.5)).toEqual([16, 17, 18, 19]);
  });

  it('a no-return ray entering at max X credits only keys 16..19', () => {
    expect(ledgerKeys([6, 0.5, 1.5], [-1, 0, 0], Number.NaN)).toEqual([16, 17, 18, 19]);
  });

  it('a ray lying on the excluded max Y face credits nothing', () => {
    expect(ledgerKeys([-1, 4, 1.5], [1, 0, 0], 3)).toEqual([]);
    expect(ledgerKeys([-1, 4, 1.5], [1, 0, 0], Number.NaN)).toEqual([]);
  });
});

describe('every emitted index is in range on a non-dyadic grid', () => {
  // A 6x6x4 grid whose planes are not exactly representable, so rounding in
  // the entry point and the crossings is real. Rays are fired at points on
  // faces, edges and corners as well as interior points, from inside and
  // outside the box.
  const h = 0.1;
  const domain: ObservationDomain = { min: [0.1, 0.2, 0.3], max: [0.1 + 6 * h, 0.2 + 6 * h, 0.3 + 4 * h] };
  const grid = domainGrid(domain, h);
  const cellCount = grid.nx * grid.ny * grid.nz;

  let seed = 12345;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const snap = (a: number): number => {
    const r = rand();
    const n = [grid.nx, grid.ny, grid.nz][a]!;
    if (r < 0.3) return domain.min[a]! + Math.floor(rand() * (n + 1)) * h; // a grid plane, including both outer faces
    if (r < 0.4) return domain.max[a]!;
    return domain.min[a]! - 0.2 + rand() * (domain.max[a]! - domain.min[a]! + 0.4);
  };

  it('never emits an out-of-range step or key', () => {
    let steps = 0;
    for (let i = 0; i < 4000; i++) {
      const o: V3 = [snap(0), snap(1), snap(2)];
      const target: V3 = [snap(0), snap(1), snap(2)];
      const d0: V3 = [target[0] - o[0], target[1] - o[1], target[2] - o[2]];
      const len = Math.sqrt(d0[0] * d0[0] + d0[1] * d0[1] + d0[2] * d0[2]);
      if (!(len > 0)) continue;
      const d: V3 = [d0[0] / len, d0[1] / len, d0[2] / len];
      const clip = clipRayToDomain(o, d, 0, Infinity, domain);
      if (clip === null) continue;
      for (const s of traverseVoxelSteps(o, d, clip.tEntry, clip.tExit, domain, h)) {
        steps++;
        expect(s.ix >= 0 && s.ix < grid.nx && s.iy >= 0 && s.iy < grid.ny && s.iz >= 0 && s.iz < grid.nz).toBe(true);
        expect(s.tLeave).toBeGreaterThanOrEqual(s.tEnter);
      }
      for (const key of ledgerKeys(o, d, len, domain, h)) {
        expect(key).toBeGreaterThanOrEqual(0);
        expect(key).toBeLessThan(cellCount);
      }
      for (const key of ledgerKeys(o, d, Number.NaN, domain, h)) {
        expect(key).toBeGreaterThanOrEqual(0);
        expect(key).toBeLessThan(cellCount);
      }
    }
    expect(steps).toBeGreaterThan(1000);
  });
});

describe('engine-independent arithmetic on the ray and traversal path', () => {
  // Math.hypot is not required to be correctly rounded, and engines differ in
  // its last bit; that was enough to move a ray across a cell plane and change
  // counters between browsers. The ray builder, the ledger and the strength
  // sampler use Math.sqrt of the sum of squares, which IEEE-754 fixes exactly.
  it('uses no Math.hypot in rays.ts, ledger.ts or strength.ts', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['src/observation/rays.ts', 'src/observation/ledger.ts', 'src/observation/strength.ts']) {
      const code = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
        .map((line) => line.replace(/\/\/.*$/, ''))
        .join('\n');
      expect(code, file).not.toMatch(/Math\.hypot\(/);
    }
  });
});
