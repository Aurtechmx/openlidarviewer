/**
 * KHR_mesh_quantization lets a mesh store POSITION as integers. A normalized
 * integer accessor stands for value / type maximum (glTF 2.0, 3.11), and the
 * node's transform then scales it back to the model's size. The loader read
 * the raw integers, so such a mesh opened 32,767 times too large.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import type { PointCloud } from '../src/model/PointCloud';
import { GltfBuilder } from './helpers/gltfBuild';
import { globalPoints } from './helpers/meshFileBytes';

/** One triangle with SHORT positions, under a node that scales by 10. */
function quantizedGltf(normalized: boolean): ArrayBuffer {
  const pos = new Int16Array([0, 0, 0, 32767, 0, 0, 0, 16384, -32767]);
  const bytes = new Uint8Array(20);
  bytes.set(new Uint8Array(pos.buffer));
  const doc = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_mesh_quantization'],
    extensionsRequired: ['KHR_mesh_quantization'],
    buffers: [{ byteLength: 20, uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}` }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 18 }],
    accessors: [{
      bufferView: 0, componentType: 5122, count: 3, type: 'VEC3', normalized,
      min: [0, 0, -32767], max: [32767, 16384, 0],
    }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }],
    nodes: [{ mesh: 0, scale: [10, 10, 10] }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return new TextEncoder().encode(JSON.stringify(doc)).buffer as ArrayBuffer;
}

describe('quantized glTF positions', () => {
  it('normalized SHORT positions are decoded before the node transform', async () => {
    const pts = globalPoints(await loadGltf(quantizedGltf(true), 'gltf', 'q.gltf'));
    const expected = [[0, 0, 0], [10, 0, 0], [0, 10 * 16384 / 32767, -10]];
    expect(pts.length).toBe(3);
    pts.forEach((p, i) => p.forEach((v, k) => expect(v).toBeCloseTo(expected[i][k], 6)));
  });

  it('plain integer positions are read as stored', async () => {
    const pts = globalPoints(await loadGltf(quantizedGltf(false), 'gltf', 'q.gltf'));
    const expected = [[0, 0, 0], [327670, 0, 0], [0, 163840, -327670]];
    pts.forEach((p, i) => p.forEach((v, k) => expect(v).toBeCloseTo(expected[i][k], 6)));
  });
});

/**
 * A mesh optimiser writes one vertex buffer and lets each primitive name its
 * own vertices. Decoding the whole buffer for each primitive takes 24 bytes per
 * vertex times the primitives, so the doubles a load allocates are counted here.
 */
describe('primitives that share quantized accessors', () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Load the file and count the bytes of the Float64Arrays it allocates. */
  async function countingDoubles(file: ArrayBuffer): Promise<{ cloud: PointCloud; bytes: number }> {
    let bytes = 0;
    vi.stubGlobal('Float64Array', new Proxy(Float64Array, {
      construct(target, args, newTarget) {
        const made = Reflect.construct(target, args, newTarget) as Float64Array;
        if (typeof args[0] === 'number') bytes += made.byteLength;
        return made;
      },
    }));
    const cloud = await loadGltf(file, 'gltf', 'shared.gltf');
    return { cloud, bytes };
  }

  /** The positions a load stages: xyz in double precision, once per point. */
  const staged = (cloud: PointCloud): number => (cloud.positions.length / 3) * 24;

  const COLUMNS = 200, ROWS = 100, PATCH = 10;
  const SCALE = [40, 20, 5], SHIFT = [512, 256, 128];
  const short = (c: number): number => Math.max(c / 32767, -1);
  const grid = (xyz: (column: number, row: number) => number[]): number[] =>
    Array.from({ length: ROWS * COLUMNS }, (_, v) => xyz(v % COLUMNS, Math.floor(v / COLUMNS))).flat();
  const full = (i: number, n: number): number => Math.round((i / (n - 1)) * 65535) - 32768;
  const POSITIONS = grid((c, r) => [full(c, COLUMNS), full(r, ROWS), Math.round(9000 * Math.sin(c / 9) * Math.cos(r / 7))]);
  const DELTAS = grid((c, r) => [c, -r, 131 * r - 41 * c]);

  /** 20,000 grid vertices in one buffer of normalized SHORT positions, in 20 primitives of ten columns each. */
  function gridGltf(extra: 'positions' | 'morph target' | 'normals'): ArrayBuffer {
    const b = new GltfBuilder();
    const vectors = (values: number[]): number => b.add({ values, componentType: 5122, type: 'VEC3', normalized: true });
    const attributes: Record<string, number> = { POSITION: vectors(POSITIONS) };
    if (extra === 'normals') attributes.NORMAL = vectors(grid(() => [0, 0, 32767]));
    const targets = extra === 'morph target' ? [{ POSITION: vectors(DELTAS) }] : undefined;
    const primitives = Array.from({ length: COLUMNS / PATCH }, (_, p) => {
      const triangles: number[] = [];
      for (let r = 0; r < ROWS - 1; r++) {
        for (let c = p * PATCH; c < (p + 1) * PATCH - 1; c++) {
          const v = r * COLUMNS + c;
          triangles.push(v, v + 1, v + COLUMNS, v + 1, v + COLUMNS + 1, v + COLUMNS);
        }
      }
      return { attributes, targets, indices: b.add({ values: triangles, componentType: 5125, type: 'SCALAR' }) };
    });
    return b.build({
      extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'],
      meshes: [{ primitives, ...(targets ? { weights: [0.5] } : {}) }],
      nodes: [{ mesh: 0, scale: SCALE, translation: SHIFT }],
    });
  }

  it.each(['positions', 'morph target', 'normals'] as const)('%s: every value is exact and no primitive copies the positions', async (extra) => {
    const { cloud, bytes } = await countingDoubles(gridGltf(extra));
    const weight = extra === 'morph target' ? 0.5 : 0;
    const expected: number[] = [];
    for (let p = 0; p < COLUMNS / PATCH; p++) {
      for (let r = 0; r < ROWS; r++) {
        for (let c = p * PATCH; c < (p + 1) * PATCH; c++) {
          for (let a = 0; a < 3; a++) {
            const i = (r * COLUMNS + c) * 3 + a;
            expected.push(Math.fround((short(POSITIONS[i]) + weight * short(DELTAS[i])) * SCALE[a] + SHIFT[a] - cloud.origin[a]));
          }
        }
      }
    }
    expect(Array.from(cloud.positions)).toEqual(expected);
    if (extra === 'normals') expect(Array.from(cloud.normals!)).toEqual(grid(() => [0, 0, 1]));
    expect(bytes).toBeLessThan(2 * staged(cloud));
  });

  it('a primitive that names one vertex of a zero-filled accessor costs one vertex', async () => {
    const b = new GltfBuilder();
    const primitives = Array.from({ length: 20 }, (_, i) => ({
      attributes: { POSITION: 20 }, indices: b.add({ values: [i * 1000], componentType: 5125, type: 'SCALAR' }), mode: 0,
    }));
    b.accessors.push({ componentType: 5120, count: 20_000, type: 'VEC3', normalized: true });
    const { cloud, bytes } = await countingDoubles(b.build({ meshes: [{ primitives }], nodes: [{ mesh: 0, translation: [7, 8, 9] }] }));
    expect(globalPoints(cloud)).toEqual(Array.from({ length: 20 }, () => [7, 8, 9]));
    expect(bytes).toBeLessThan(2 * staged(cloud));
  });
});
