/**
 * A mesh opens as the vertices its faces (or glTF primitive indices) use.
 *
 * An OBJ vertex no face references stays out of the cloud, even when the
 * expanded face count equals the number of `v` records, and a glTF primitive
 * contributes only the POSITION entries its indices name. Otherwise one stray
 * vertex at (1000, 1000, 1000) would set the bounds of a one-metre mesh.
 *
 * Duplication policy, unchanged: an OBJ face mesh keeps one point per face
 * corner in face order (a shared vertex repeats), as the parser expands it; a
 * glTF primitive keeps each referenced vertex once, in accessor order.
 */
import { describe, expect, it } from 'vitest';
import { loadObj } from '../src/io/loadObj';
import { loadGltf } from '../src/io/loadGltf';
import { globalPoints, gltfFile, objBytes, xyzExportPoints, type Pt } from './helpers/meshFileBytes';

const SQUARE: Pt[] = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
];
const FAR: Pt = [1000, 1000, 1000];

function maxOf(points: readonly Pt[]): number[] {
  return [0, 1, 2].map((a) => Math.max(...points.map((p) => p[a])));
}

/** Loaded and exported points both equal `expected`, in order. */
function expectPoints(cloud: Parameters<typeof globalPoints>[0], expected: readonly Pt[]): void {
  for (const got of [globalPoints(cloud), xyzExportPoints(cloud)]) {
    expect(got).toHaveLength(expected.length);
    got.forEach((p, i) => p.forEach((v, a) => expect(v).toBeCloseTo(expected[i][a], 3)));
  }
}

describe('OBJ face meshes open as the vertices their faces use', () => {
  const faces = ['f 1 2 3', 'f 1 3 4'];
  const expanded = [SQUARE[0], SQUARE[1], SQUARE[2], SQUARE[0], SQUARE[2], SQUARE[3]];

  it('two unused vertices (expanded count equals the v count) stay out of the cloud and its bounds', async () => {
    const cloud = await loadObj(objBytes([...SQUARE, FAR, [999, 999, 999]], faces));
    expectPoints(cloud, expanded);
    expect(maxOf(globalPoints(cloud))).toEqual([1, 1, 0]);
    expect(maxOf(xyzExportPoints(cloud))).toEqual([1, 1, 0]);
  });

  it('one unused vertex stays out of the cloud', async () => {
    const cloud = await loadObj(objBytes([...SQUARE, FAR], faces));
    expectPoints(cloud, expanded);
  });

  it('every vertex used once, in a different order from the v records, keeps the face order', async () => {
    const v: Pt[] = [
      [500000.1, 5000000.1, 10],
      [500000.2, 5000000.2, 20],
      [500000.3, 5000000.3, 30],
      [500000.4, 5000000.4, 40],
      [500000.5, 5000000.5, 50],
      [500000.6, 5000000.6, 60],
    ];
    const cloud = await loadObj(objBytes(v, ['f 2 3 1', 'f 5 6 4']));
    expectPoints(cloud, [v[1], v[2], v[0], v[4], v[5], v[3]]);
  });

  it('a point statement opens only the vertex it names', async () => {
    const cloud = await loadObj(objBytes([...SQUARE, FAR], ['p 2']));
    expectPoints(cloud, [SQUARE[1]]);
  });

  it('a vertex-only OBJ still opens every v record', async () => {
    const cloud = await loadObj(objBytes([...SQUARE, FAR]));
    expectPoints(cloud, [...SQUARE, FAR]);
  });
});

describe('glTF primitives open as the vertices their indices use', () => {
  const positions = [...SQUARE, FAR].flat();
  // One linear colour per vertex; the unused far vertex is the only red one.
  const colors = [0, 0, 1, 0, 1, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0];

  for (const container of ['gltf', 'glb'] as const) {
    it(`an indexed primitive leaves its unreferenced vertex out, colours aligned (${container})`, async () => {
      const cloud = await loadGltf(gltfFile({ positions, colors, indices: [0, 1, 2, 0, 2, 3] }, container), container);
      expectPoints(cloud, SQUARE);
      expect(maxOf(globalPoints(cloud))).toEqual([1, 1, 0]);
      expect([...cloud.colors!]).toEqual([0, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255]);
    });
  }

  it('an unindexed primitive keeps every vertex', async () => {
    const cloud = await loadGltf(gltfFile({ positions: SQUARE.slice(0, 3).flat() }, 'glb'), 'glb');
    expectPoints(cloud, SQUARE.slice(0, 3));
  });
});
