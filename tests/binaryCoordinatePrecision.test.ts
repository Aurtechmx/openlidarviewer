/**
 * Survey coordinates keep their precision through the binary and mesh loaders.
 *
 * Each file holds points near (500000, 5000000) whose first two points are
 * 0.200 m apart along a double-precision Y. Narrowing a coordinate to
 * float32 before the origin is subtracted would put both points on the same
 * 0.5 m float32 step and read the edge as 0.000 m. Cases: mixed-width binary
 * PCD, compressed PCD (mixed and all-double), mixed-width binary PLY in both
 * byte orders, an indexed OBJ, and glTF/GLB placed by a world translation,
 * with all-double binary PCD/PLY, a triangle OBJ, a vertex-only OBJ and a
 * local glTF/GLB as controls.
 *
 * An axis the file stores as float32 holds only a float32 value, so the
 * expectation for that axis is the float32 value, not the decimal written.
 * Every case is read twice: the loaded cloud and the app's XYZ export.
 */
import { describe, expect, it } from 'vitest';
import { loadPcd } from '../src/io/loadPcd';
import { loadPly } from '../src/io/loadPly';
import { loadObj } from '../src/io/loadObj';
import { loadGltf } from '../src/io/loadGltf';
import { expectSurveyPoints, firstEdge, globalPoints, gltfFile, objBytes, pcdBytes, plyBinaryBytes, type Pt } from './helpers/meshFileBytes';

const SURVEY: Pt[] = [
  [500000.3, 5000000.02, 100.0],
  [500000.3, 5000000.22, 100.0],
  [500001.25, 5000001.5, 101.5],
];
const EDGE = 0.2;

const firstEdgeOf = (cloud: Parameters<typeof globalPoints>[0]): number => firstEdge(globalPoints(cloud));

/** The survey points as the file stores them: float32 axes narrowed. */
function stored(widths: readonly number[]): Pt[] {
  return SURVEY.map((p) => p.map((v, a) => (widths[a] === 4 ? Math.fround(v) : v)) as unknown as Pt);
}

describe('PCD', () => {
  const cases: [string, [number, number, number], 'binary' | 'binary_compressed'][] = [
    ['binary, x float32 and y, z float64', [4, 8, 8], 'binary'],
    ['binary, all float64 (control)', [8, 8, 8], 'binary'],
    ['compressed, x float32 and y, z float64', [4, 8, 8], 'binary_compressed'],
    ['compressed, all float64', [8, 8, 8], 'binary_compressed'],
    ['binary, y float32 between float64 axes', [8, 4, 8], 'binary'],
  ];
  for (const [label, sizes, data] of cases) {
    it(label, async () => {
      const cloud = await loadPcd(pcdBytes(SURVEY, sizes, data));
      if (sizes[1] === 8) expectSurveyPoints(cloud, stored(sizes), EDGE);
      else {
        // A float32 Y cannot hold the edge; each point is still its stored float32 value.
        globalPoints(cloud).forEach((p, i) => p.forEach((v, a) => expect(Math.abs(v - stored(sizes)[i][a])).toBeLessThanOrEqual(0.001)));
      }
    });
  }

  it('a re-read for precision claims no new record identity on an organized grid', async () => {
    // Identity stays claimed only for ascii and all-8-byte binary bodies.
    const grid: Pt[] = [...SURVEY, [500002, 5000002, 102]];
    for (const [sizes, data, kind] of [
      [[8, 8, 8], 'binary', 'exact'],
      [[4, 8, 8], 'binary', 'unavailable'],
      [[8, 8, 8], 'binary_compressed', 'unavailable'],
    ] as const) {
      const cloud = await loadPcd(pcdBytes(grid, sizes, data, [2, 2]));
      expect(cloud.organizedRange?.frames[0].linkage.kind, `${data} ${sizes.join(' ')}`).toBe(kind);
      expect(Math.abs(firstEdgeOf(cloud) - EDGE)).toBeLessThanOrEqual(0.001);
    }
  });

  it('all float32 keeps the stored float32 values (control)', async () => {
    const cloud = await loadPcd(pcdBytes(SURVEY, [4, 4, 4], 'binary_compressed'));
    globalPoints(cloud).forEach((p, i) => p.forEach((v, a) => expect(v).toBe(stored([4, 4, 4])[i][a])));
  });
});

describe('PLY', () => {
  for (const littleEndian of [true, false]) {
    const order = littleEndian ? 'little-endian' : 'big-endian';
    it(`binary ${order}, x float and y, z double`, async () => {
      const cloud = await loadPly(plyBinaryBytes(SURVEY, ['float', 'double', 'double'], littleEndian));
      expectSurveyPoints(cloud, stored([4, 8, 8]), EDGE);
    });
    it(`binary ${order}, all double (control)`, async () => {
      const cloud = await loadPly(plyBinaryBytes(SURVEY, ['double', 'double', 'double'], littleEndian));
      expectSurveyPoints(cloud, SURVEY, EDGE);
    });
  }
});

describe('OBJ', () => {
  const fourth: Pt = [500002, 5000002, 102];

  it('an indexed mesh resolves its faces against the double-precision v records', async () => {
    const cloud = await loadObj(objBytes([...SURVEY, fourth], ['f 1 2 3', 'f 1 3 4']));
    expectSurveyPoints(cloud, [SURVEY[0], SURVEY[1], SURVEY[2], SURVEY[0], SURVEY[2], fourth], EDGE);
  });

  it('one triangle (control)', async () => {
    expectSurveyPoints(await loadObj(objBytes(SURVEY, ['f 1 2 3'])), SURVEY, EDGE);
  });

  it('vertices only (control)', async () => {
    expectSurveyPoints(await loadObj(objBytes(SURVEY)), SURVEY, EDGE);
  });
});

describe('glTF and GLB', () => {
  const T: Pt = [500000, 5000000, 100];
  const local = [0.3, 0.02, 0, 0.3, 0.22, 0, 1.25, 1.5, 1.5];
  /** Translation plus the float32 local value, in double precision. */
  const world: Pt[] = [0, 1, 2].map((i) => [0, 1, 2].map((a) => T[a] + Math.fround(local[i * 3 + a])) as unknown as Pt);

  for (const container of ['gltf', 'glb'] as const) {
    it(`a mesh placed by a world translation (${container})`, async () => {
      const cloud = await loadGltf(gltfFile({ positions: local, nodes: [{ mesh: 0, translation: [...T] }] }, container), container);
      expectSurveyPoints(cloud, world, EDGE);
    });

    it(`a mesh placed through a parent and a child node (${container})`, async () => {
      const nodes = [{ children: [1], translation: [T[0], T[1], 0] }, { mesh: 0, translation: [0, 0, T[2]] }];
      const cloud = await loadGltf(gltfFile({ positions: local, nodes, scenes: [{ nodes: [0] }] }, container), container);
      expectSurveyPoints(cloud, world, EDGE);
    });

    it(`a local mesh (control, ${container})`, async () => {
      const cloud = await loadGltf(gltfFile({ positions: local }, container), container);
      const expected = [0, 1, 2].map((i) => [0, 1, 2].map((a) => Math.fround(local[i * 3 + a])) as unknown as Pt);
      expectSurveyPoints(cloud, expected, EDGE);
    });
  }
});
