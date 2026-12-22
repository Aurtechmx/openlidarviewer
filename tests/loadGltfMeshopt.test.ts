/**
 * loadGltfMeshopt.test.ts: a glTF or GLB whose buffer views are compressed
 * with EXT_meshopt_compression or KHR_meshopt_compression opens with the
 * decoder in the app. The fixtures are encoded here from known coordinates,
 * and every check compares the opened points with those coordinates, within
 * the step the encoder was given where the encoding rounds.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { loadGltf } from '../src/io/loadGltf';
import { LoadError, describeLoadError } from '../src/io/loadErrors';
import { scanReport } from '../src/analysis/modules/scanReport';
import { storedPositionStepText } from '../src/io/storedPositionStepText';
import type { PointCloud } from '../src/model/PointCloud';
import { DRACO, assembleGlb, encodeDraco } from './helpers/dracoGlb';
import { EXT, KHR, MeshoptFile, floatPoints, type MeshoptName, type MeshoptSettings } from './helpers/meshoptGlb';
import { globalPoints } from './helpers/meshFileBytes';

const NAMES: MeshoptName[] = [EXT, KHR];

/** A repeatable pseudo-random sequence in [0, 1). */
function sequence(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/** `n` points over a 40 x 25 x 6 m block; more than one 256-vertex block of the codec when n > 256. */
function scan(n: number): Float32Array {
  const random = sequence(11);
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) out.set([random() * 40 - 20, random() * 25, random() * 6 - 1], i * 3);
  return out;
}

/** Largest difference between the opened points and `xyz`, vertex by vertex. */
function worst(cloud: PointCloud, xyz: ArrayLike<number>): number {
  expect(cloud.pointCount).toBe(xyz.length / 3);
  return Math.max(...globalPoints(cloud).flatMap((p, i) => p.map((v, k) => Math.abs(v - xyz[i * 3 + k]))));
}

// The cloud keeps float32 offsets from a whole-number origin, so a value is held to this.
const FLOAT32 = 1e-5;

const POINTS = (attributes: Record<string, number>, more: Record<string, unknown> = {}) =>
  ({ meshes: [{ primitives: [{ attributes, mode: 0, ...more }] }] });

/** Linear [0, 1] to the sRGB byte the cloud stores (IEC 61966-2-1). */
const srgb = (x: number): number => Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));

async function refusal(buffer: ArrayBuffer, options: { maxVertices?: number; container?: 'glb' | 'gltf' } = {}): Promise<LoadError> {
  const err = await loadGltf(buffer, options.container ?? 'glb', 'x', options).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LoadError);
  return err as LoadError;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('meshopt glTF: the decoded points are the source points', () => {
  const source = scan(700);

  for (const name of NAMES) {
    for (const container of ['glb', 'gltf'] as const) {
      for (const required of [true, false]) {
        for (const fallbackData of [false, true]) {
          test(`${name}, ${container}, ${required ? 'required' : 'optional'}, fallback ${fallbackData ? 'with' : 'without'} data`, async () => {
            const { file, rest } = await floatPoints(source, name);
            const cloud = await loadGltf(file.build(rest, { container, required, fallbackData }), container);
            expect(worst(cloud, source)).toBeLessThan(FLOAT32);
            // Float positions with no filter are stored as they were: there is no step to state.
            expect(cloud.metadata?.storedPositionStep).toBeUndefined();
          });
        }
      }
    }
  }

  test('interleaved attributes in one stream', async () => {
    const n = source.length / 3;
    const file = await MeshoptFile.create();
    const rows = new DataView(new ArrayBuffer(n * 20));
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) rows.setFloat32(i * 20 + k * 4, source[i * 3 + k], true);
      // A normal along -Y and a colour whose red counts up.
      rows.setInt8(i * 20 + 13, -127);
      rows.setUint8(i * 20 + 16, i % 256);
      rows.setUint8(i * 20 + 18, 255);
      rows.setUint8(i * 20 + 19, 255);
    }
    const view = file.view({ stored: rows, count: n, stride: 20 });
    const cloud = await loadGltf(file.build(POINTS({
      POSITION: file.accessor(view, 5126, 'VEC3', n),
      NORMAL: file.accessor(view, 5120, 'VEC3', n, { byteOffset: 12, normalized: true }),
      COLOR_0: file.accessor(view, 5121, 'VEC4', n, { byteOffset: 16, normalized: true }),
    })), 'glb');
    expect(worst(cloud, source)).toBeLessThan(FLOAT32);
    for (const i of [0, 1, 200, 699]) {
      expect([...cloud.normals!.subarray(i * 3, i * 3 + 3)].map((v) => v + 0)).toEqual([0, -1, 0]);
      expect([...cloud.colors!.subarray(i * 3, i * 3 + 3)]).toEqual([srgb((i % 256) / 255), 0, 255]);
    }
  });

  test('two scans of the same views under survey-coordinate nodes', async () => {
    const { file, rest } = await floatPoints(source);
    const cloud = await loadGltf(file.build({
      ...rest,
      scenes: [{ nodes: [0, 1] }],
      nodes: [{ mesh: 0, translation: [500000, 5000000, 0] }, { mesh: 0, translation: [500100, 5000000, 0] }],
    }), 'glb');
    const expected = [500000, 500100].flatMap((x) => Array.from(source, (v, i) => v + [x, 5000000, 0][i % 3]));
    expect(worst(cloud, expected)).toBeLessThan(FLOAT32);
  });

  test('a file that names the extension and compresses nothing opens as an uncompressed file', async () => {
    const triangle = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    for (const name of NAMES) {
      const doc = {
        asset: { version: '2.0' }, extensionsUsed: [name], extensionsRequired: [name], scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
        buffers: [{ byteLength: 36 }], bufferViews: [{ buffer: 0, byteLength: 36 }],
        accessors: [{ bufferView: 0, componentType: 5126, type: 'VEC3', count: 3 }], ...POINTS({ POSITION: 0 }),
      };
      expect(worst(await loadGltf(assembleGlb(doc, new Uint8Array(triangle.buffer)), 'glb'), triangle)).toBe(0);
    }
  });

  test('no request, worker or object URL is made while a meshopt file loads', async () => {
    const seen: unknown[] = [];
    vi.stubGlobal('fetch', (url: unknown) => { seen.push(url); return Promise.reject(new Error('no fetch in this test')); });
    vi.stubGlobal('Worker', class { constructor(url: unknown) { seen.push(url); } });
    const objectUrl = vi.spyOn(URL, 'createObjectURL');
    const { file, rest } = await floatPoints(source);
    expect((await loadGltf(file.build(rest, { container: 'gltf' }), 'gltf')).pointCount).toBe(700);
    expect(seen).toEqual([]);
    expect(objectUrl).not.toHaveBeenCalled();
  });
});

describe('meshopt glTF: indices', () => {
  // A 20 x 20 grid of vertices and one vertex no triangle uses.
  const side = 20;
  const grid: number[] = [];
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) grid.push(x * 0.5, y * 0.25, (x * y) / 64);
  const positions = new Float32Array([...grid, 900, 900, 900]);
  const triangles: number[] = [];
  for (let y = 0; y < side - 1; y++) {
    for (let x = 0; x < side - 1; x++) {
      const a = y * side + x;
      triangles.push(a, a + 1, a + side, a + 1, a + side + 1, a + side);
    }
  }

  for (const mode of ['TRIANGLES', 'INDICES'] as const) {
    for (const width of [2, 4] as const) {
      test(`${mode} indices of ${width} bytes pick the vertices they name`, async () => {
        const { file, rest } = await floatPoints(positions);
        const stored = width === 2 ? Uint16Array.from(triangles) : Uint32Array.from(triangles);
        const view = file.view({ stored, count: stored.length, stride: width, mode });
        const indices = file.accessor(view, width === 2 ? 5123 : 5125, 'SCALAR', stored.length);
        const { attributes } = (rest.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0].primitives[0];
        const cloud = await loadGltf(file.build(POINTS(attributes, { mode: 4, indices })), 'glb');
        // The unused vertex at (900, 900, 900) is not part of the mesh.
        expect(worst(cloud, grid)).toBeLessThan(FLOAT32);
      });
    }
  }

  test('an index that names no vertex is a damaged file, not a smaller cloud', async () => {
    const { file, rest } = await floatPoints(positions);
    const stored = Uint16Array.from([...triangles.slice(0, -1), 5000]);
    const indices = file.accessor(file.view({ stored, count: stored.length, stride: 2, mode: 'INDICES' }), 5123, 'SCALAR', stored.length);
    const { attributes } = (rest.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0].primitives[0];
    const err = await refusal(file.build(POINTS(attributes, { mode: 4, indices })));
    expect(err.category).toBe('malformed-file');
    expect(describeLoadError(err)).toMatch(/meshopt data that cannot be decoded/);
  });

  test('the same holds for indices compressed as attributes and for sparse indices', async () => {
    const build = async (last: number, sparse: boolean): Promise<ArrayBuffer> => {
      const { file, rest } = await floatPoints(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]));
      const base = file.view({ stored: Uint32Array.of(0, 1, sparse ? 9 : last), count: 3, stride: 4 });
      delete file.views[base].byteStride;
      const indices = file.accessor(base, 5125, 'SCALAR', 3);
      if (sparse) {
        const at = file.plainView(Uint16Array.of(2, 0));
        const values = file.view({ stored: Uint32Array.of(last, 0, 0), count: 3, stride: 4, mode: 'INDICES' });
        file.accessors[indices].sparse = { count: 1, indices: { bufferView: at, componentType: 5123 }, values: { bufferView: values } };
      }
      const { attributes } = (rest.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0].primitives[0];
      return file.build(POINTS(attributes, { mode: 4, indices }));
    };
    for (const sparse of [false, true]) {
      expect((await loadGltf(await build(3, sparse), 'glb')).pointCount).toBe(3);
      expect((await refusal(await build(9, sparse))).category).toBe('malformed-file');
    }
  });
});

describe('meshopt glTF: KHR_mesh_quantization positions', () => {
  const source = scan(300);
  const n = source.length / 3;
  const min = [-20, 0, -1];

  /** Positions rounded to `bits` over 40 m, with the node transform that places them back, as gltfpack writes them. */
  async function quantized(bits: number, normalized: boolean, node: (scale: number) => Record<string, unknown>, name: MeshoptName = EXT) {
    const top = 2 ** bits - 1;
    const stored = new Uint16Array(n * 4);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) stored[i * 4 + k] = Math.round(((source[i * 3 + k] - min[k]) / 40) * top);
    const file = await MeshoptFile.create(name);
    const view = file.view({ stored, count: n, stride: 8 });
    const POSITION = file.accessor(view, 5123, 'VEC3', n, normalized ? { normalized } : {});
    const scale = normalized ? (40 * 65535) / top : 40 / top;
    file.extra.extensionsUsed = [name, 'KHR_mesh_quantization'];
    file.extra.extensionsRequired = [name, 'KHR_mesh_quantization'];
    return loadGltf(file.build({ ...POINTS({ POSITION }), nodes: [{ mesh: 0, ...node(scale) }] }), 'glb');
  }

  for (const normalized of [false, true]) {
    test(`${normalized ? 'normalized' : 'plain'} 14-bit unsigned shorts land within half a step of the source`, async () => {
      const step = 40 / (2 ** 14 - 1);
      const cloud = await quantized(14, normalized, (s) => ({ translation: min, scale: [s, s, s] }), normalized ? KHR : EXT);
      expect(worst(cloud, source)).toBeLessThanOrEqual(step / 2 + FLOAT32);
      expect(worst(cloud, source)).toBeGreaterThan(step / 4);
      // The file states the step: one stored unit under the node scale.
      expect(cloud.metadata?.storedPositionStep?.step).toBeCloseTo(step, 9);
      expect(cloud.metadata?.storedPositionStep?.largest).toBe(false);
      expect(cloud.metadata?.dracoPositionStep).toBeUndefined();
      expect(scanReport.run(cloud).rows.find((r) => r.label === 'Stored position step')?.value).toBe('0.00244 m');
    });
  }

  test('a node scale that differs by axis states the largest step', async () => {
    const cloud = await quantized(10, false, (s) => ({ scale: [s, 3 * s, s] }));
    expect(cloud.metadata?.storedPositionStep?.step).toBeCloseTo((3 * 40) / 1023, 9);
    expect(storedPositionStepText(cloud.metadata!.storedPositionStep!)).toBe('0.117 m (largest)');
  });
});

describe('meshopt glTF: filters', () => {
  for (const name of NAMES) {
    test(`EXPONENTIAL positions under ${name} land within the step the file states`, async () => {
      const source = scan(300);
      const n = source.length / 3;
      const bits = 12;
      const file = await MeshoptFile.create(name);
      const stored = MeshoptEncoder.encodeFilterExp(source, n, 12, bits, 'SharedComponent');
      const view = file.view({ stored, count: n, stride: 12, filter: 'EXPONENTIAL' });
      const cloud = await loadGltf(file.build(POINTS({ POSITION: file.accessor(view, 5126, 'VEC3', n) })), 'glb');
      // Each axis is rounded to 12 signed bits under one exponent; the widest axis reaches 20 to 32 m.
      const step = 2 ** (5 - (bits - 1));
      expect(cloud.metadata?.storedPositionStep).toEqual({ step, largest: true });
      expect(worst(cloud, source)).toBeLessThanOrEqual(step / 2 + FLOAT32);
      expect(worst(cloud, source)).toBeGreaterThan(step / 8);
    });
  }

  for (const stride of [4, 8] as const) {
    test(`OCTAHEDRAL normals of ${stride} bytes point the way the source did`, async () => {
      const n = 300;
      const random = sequence(5);
      const normals = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        const v = [random() - 0.5, random() - 0.5, random() - 0.5];
        const length = Math.hypot(...v);
        normals.set([...v.map((c) => c / length), 0], i * 4);
      }
      const { file, rest } = await floatPoints(scan(n));
      const stored = MeshoptEncoder.encodeFilterOct(normals, n, stride, stride === 4 ? 8 : 12);
      const view = file.view({ stored, count: n, stride, filter: 'OCTAHEDRAL' });
      const { attributes } = (rest.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0].primitives[0];
      attributes.NORMAL = file.accessor(view, stride === 4 ? 5120 : 5122, 'VEC3', n, { normalized: true });
      const cloud = await loadGltf(file.build(rest), 'glb');
      let least = 1;
      for (let i = 0; i < n; i++) {
        least = Math.min(least, [0, 1, 2].reduce((sum, k) => sum + cloud.normals![i * 3 + k] * normals[i * 4 + k], 0));
      }
      // 8 bits hold a direction within about a degree, 12 bits within a tenth of one.
      expect(Math.acos(Math.min(1, least)) * (180 / Math.PI)).toBeLessThan(stride === 4 ? 1 : 0.1);
    });

    test(`COLOR colours of ${stride} bytes are the source colours`, async () => {
      const n = 300;
      const random = sequence(9);
      const colours = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) colours.set([random(), random(), random(), 1], i * 4);
      const { file, rest } = await floatPoints(scan(n), KHR);
      const stored = MeshoptEncoder.encodeFilterColor(colours, n, stride, stride === 4 ? 8 : 12);
      const view = file.view({ stored, count: n, stride, filter: 'COLOR' });
      const { attributes } = (rest.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0].primitives[0];
      attributes.COLOR_0 = file.accessor(view, stride === 4 ? 5121 : 5123, 'VEC4', n, { normalized: true });
      const cloud = await loadGltf(file.build(rest), 'glb');
      // Compared as linear values: the sRGB curve is steep near black.
      const linear = (byte: number): number => (byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4);
      let off = 0;
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) off = Math.max(off, Math.abs(linear(cloud.colors![i * 3 + k]) - colours[i * 4 + k]));
      expect(off).toBeLessThan(0.012);
    });
  }

  test('a QUATERNION stream beside the points does not disturb them', async () => {
    const source = scan(20);
    const { file, rest } = await floatPoints(source);
    const quats = new Float32Array(Array.from({ length: 8 }, () => [0, 0, 0, 1]).flat());
    const view = file.view({ stored: MeshoptEncoder.encodeFilterQuat(quats, 8, 8, 12), count: 8, stride: 8, filter: 'QUATERNION' });
    file.accessor(view, 5122, 'VEC4', 8, { normalized: true });
    expect(worst(await loadGltf(file.build(rest), 'glb'), source)).toBeLessThan(FLOAT32);
  });
});

describe('meshopt glTF: the stored step counts only what places a point', () => {
  const triangle = [0, 0, 0, 1, 0, 0, 0, 1, 0];

  /** Integer positions, `weights` for two joints per vertex, and a scale for each joint. */
  async function skinned(units: number[], weights: number[][], scales: number[], more: Record<string, unknown> = {}): Promise<PointCloud> {
    const n = units.length / 3;
    const file = await MeshoptFile.create();
    const stored = new Int16Array(n * 4);
    units.forEach((v, i) => { stored[Math.floor(i / 3) * 4 + (i % 3)] = v; });
    const POSITION = file.accessor(file.view({ stored, count: n, stride: 8 }), 5122, 'VEC3', n);
    const joints = Uint8Array.from({ length: n * 4 }, (_, i) => (i % 4 === 1 ? 1 : 0));
    const JOINTS_0 = file.accessor(file.view({ stored: joints, count: n, stride: 4 }), 5121, 'VEC4', n);
    const quads = Float32Array.from(weights.flatMap(([a, b]) => [a, b, 0, 0]));
    const WEIGHTS_0 = file.accessor(file.view({ stored: quads, count: n, stride: 16 }), 5126, 'VEC4', n);
    const index = more.indices ? { indices: file.accessor(file.view({ stored: more.indices as Uint16Array, count: 3, stride: 2, mode: 'INDICES' }), 5123, 'SCALAR', 3), mode: 4 } : {};
    return loadGltf(file.build({
      ...POINTS({ POSITION, JOINTS_0, WEIGHTS_0 }, index),
      scenes: [{ nodes: [0, 1, 2] }],
      nodes: [{ mesh: 0, skin: 0 }, ...scales.map((s) => ({ scale: [s, s, s] }))],
      skins: [{ joints: [1, 2] }],
    }), 'glb');
  }

  test.each([0.001, 1, 100])('a joint of scale %d with no weight does not change the step', async (idle) => {
    const cloud = await skinned(triangle.map((v) => v * 1000), [[1, 0], [1, 0], [1, 0]], [0.001, idle]);
    expect(worst(cloud, triangle)).toBeLessThan(FLOAT32);
    expect(cloud.metadata?.storedPositionStep).toEqual({ step: 0.001, largest: false });
  });

  test('a joint that moves only a vertex no index names does not change the step', async () => {
    const units = [...triangle.map((v) => v * 1000), 5, 5, 5];
    const cloud = await skinned(units, [[1, 0], [1, 0], [1, 0], [0, 1]], [0.001, 100], { indices: Uint16Array.of(0, 1, 2) });
    expect(worst(cloud, triangle)).toBeLessThan(FLOAT32);
    expect(cloud.metadata?.storedPositionStep).toEqual({ step: 0.001, largest: false });
  });

  test('a vertex shared by two joints has the step of their blend', async () => {
    const cloud = await skinned([4, 0, 0, 0, 4, 0], [[0.25, 0.75], [0.25, 0.75]], [1, 3]);
    expect(worst(cloud, [10, 0, 0, 0, 10, 0])).toBeLessThan(FLOAT32);
    expect(cloud.metadata?.storedPositionStep).toEqual({ step: 2.5, largest: false });
  });

  test('float32 weights that sum to 1 only within rounding do not mark the step as the largest of several', async () => {
    const cloud = await skinned([4, 0, 0, 0, 4, 0], [[0.1, 0.9], [0.7, 0.3]], [2, 2]);
    expect(cloud.metadata?.storedPositionStep?.step).toBeCloseTo(2, 6);
    expect(cloud.metadata?.storedPositionStep?.largest).toBe(false);
  });

  /** EXPONENTIAL positions, each component under its own exponent, in a triangle of the first three. */
  async function exponential(xyz: number[]): Promise<{ file: MeshoptFile; POSITION: number; indices: number }> {
    const n = xyz.length / 3;
    const file = await MeshoptFile.create();
    const stored = MeshoptEncoder.encodeFilterExp(Float32Array.from(xyz), n, 12, 15, 'Separate');
    const POSITION = file.accessor(file.view({ stored, count: n, stride: 12, filter: 'EXPONENTIAL' }), 5126, 'VEC3', n);
    const indices = file.accessor(file.view({ stored: Uint16Array.of(0, 1, 2), count: 3, stride: 2, mode: 'INDICES' }), 5123, 'SCALAR', 3);
    return { file, POSITION, indices };
  }
  // 1 is stored as 2^13 x 2^-13 at 15 signed bits.
  const ONE = 2 ** -13;

  test('an EXPONENTIAL vertex no index names does not change the step', async () => {
    const { file, POSITION, indices } = await exponential([...triangle, 9e8, 9e8, 9e8]);
    const indexed = await loadGltf(file.build(POINTS({ POSITION }, { mode: 4, indices })), 'glb');
    expect(worst(indexed, triangle)).toBeLessThan(FLOAT32);
    expect(indexed.metadata?.storedPositionStep).toEqual({ step: ONE, largest: false });
    // Drawn as points the vertex is part of the cloud, and its step is the largest.
    const all = await loadGltf(file.build(POINTS({ POSITION })), 'glb');
    expect(all.pointCount).toBe(4);
    expect(all.metadata?.storedPositionStep).toEqual({ step: 65536, largest: true });
  });

  test('an EXPONENTIAL vertex takes the step of the joint that moves it', async () => {
    const { file, POSITION } = await exponential([1, 0, 0, 1024, 0, 0]);
    const JOINTS_0 = file.accessor(file.view({ stored: Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 0), count: 2, stride: 4 }), 5121, 'VEC4', 2);
    const WEIGHTS_0 = file.accessor(file.view({ stored: Uint8Array.of(255, 0, 0, 0, 255, 0, 0, 0), count: 2, stride: 4 }), 5121, 'VEC4', 2, { normalized: true });
    const cloud = await loadGltf(file.build({
      ...POINTS({ POSITION, JOINTS_0, WEIGHTS_0 }),
      scenes: [{ nodes: [0, 1, 2] }],
      nodes: [{ mesh: 0, skin: 0 }, { scale: [1024, 1024, 1024] }, {}],
      skins: [{ joints: [1, 2] }],
    }), 'glb');
    expect(worst(cloud, [1024, 0, 0, 1024, 0, 0])).toBeLessThan(FLOAT32);
    expect(cloud.metadata?.storedPositionStep).toEqual({ step: ONE * 1024, largest: false });
  });

  test('a sparse accessor takes the step of its replacements for the vertices it replaces', async () => {
    const { file, POSITION } = await exponential([...triangle, 9e8, 9e8, 9e8]);
    const indices = file.plainView(Uint16Array.of(3));
    const replace = (values: number): void => {
      file.accessors[POSITION].sparse = { count: 1, indices: { bufferView: indices, componentType: 5123 }, values: { bufferView: values } };
    };
    replace(file.plainView(Float32Array.of(1, 1, 1)));
    const plain = await loadGltf(file.build(POINTS({ POSITION })), 'glb');
    expect(worst(plain, [...triangle, 1, 1, 1])).toBeLessThan(FLOAT32);
    expect(plain.metadata?.storedPositionStep).toEqual({ step: ONE, largest: false });

    const stored = MeshoptEncoder.encodeFilterExp(Float32Array.of(4, 4, 4), 1, 12, 15, 'Separate');
    const values = file.view({ stored, count: 1, stride: 12, filter: 'EXPONENTIAL' });
    delete file.views[values].byteStride;
    replace(values);
    const rounded = await loadGltf(file.build(POINTS({ POSITION })), 'glb');
    expect(worst(rounded, [...triangle, 4, 4, 4])).toBeLessThan(FLOAT32);
    expect(rounded.metadata?.storedPositionStep).toEqual({ step: ONE * 4, largest: true });
  });
});

describe('meshopt glTF: with other features', () => {
  const base = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);

  test('a compressed morph target moves the compressed base', async () => {
    const { file, rest } = await floatPoints(base);
    const delta = new Float32Array([0, 0, 8, 0, 0, 4, 0, 0, 2, 0, 0, 1]);
    const target = file.accessor(file.view({ stored: delta, count: 4, stride: 12 }), 5126, 'VEC3', 4);
    const { attributes } = (rest.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0].primitives[0];
    const cloud = await loadGltf(file.build({ meshes: [{ primitives: [{ attributes, mode: 0, targets: [{ POSITION: target }] }], weights: [0.5] }] }), 'glb');
    expect(worst(cloud, [0, 0, 4, 1, 0, 2, 0, 1, 1, 1, 1, 0.5])).toBeLessThan(FLOAT32);
  });

  test('compressed joints, weights and bind matrices pose quantized positions', async () => {
    // Positions stored in units of 1/8; the inverse bind matrices scale them back, as gltfpack writes them.
    const file = await MeshoptFile.create();
    const stored = new Int16Array(16);
    base.forEach((v, i) => { stored[Math.floor(i / 3) * 4 + (i % 3)] = v * 8; });
    const POSITION = file.accessor(file.view({ stored, count: 4, stride: 8 }), 5122, 'VEC3', 4);
    const joints = new Uint8Array(16);
    const weights = new Uint8Array(16);
    // Vertices 0 and 1 follow joint 0, vertices 2 and 3 joint 1.
    for (let i = 0; i < 4; i++) { joints[i * 4] = i < 2 ? 0 : 1; weights[i * 4] = 255; }
    const JOINTS_0 = file.accessor(file.view({ stored: joints, count: 4, stride: 4 }), 5121, 'VEC4', 4);
    const WEIGHTS_0 = file.accessor(file.view({ stored: weights, count: 4, stride: 4 }), 5121, 'VEC4', 4, { normalized: true });
    const eighth = [0.125, 0, 0, 0, 0, 0.125, 0, 0, 0, 0, 0.125, 0, 0, 0, 0, 1];
    const ibm = file.accessor(file.view({ stored: new Float32Array([...eighth, ...eighth]), count: 2, stride: 64 }), 5126, 'MAT4', 2);
    const cloud = await loadGltf(file.build({
      ...POINTS({ POSITION, JOINTS_0, WEIGHTS_0 }),
      scenes: [{ nodes: [0, 1, 2] }],
      nodes: [{ mesh: 0, skin: 0, translation: [99, 99, 99] }, { translation: [0, 0, 5] }, { translation: [10, 0, 0] }],
      skins: [{ joints: [1, 2], inverseBindMatrices: ibm }],
    }), 'glb');
    expect(worst(cloud, [0, 0, 5, 1, 0, 5, 10, 1, 0, 11, 1, 0])).toBeLessThan(FLOAT32);
    expect(cloud.metadata?.storedPositionStep).toEqual({ step: 0.125, largest: false });
  });

  test('a sparse accessor replaces values of a compressed base', async () => {
    const { file, rest } = await floatPoints(base);
    const indices = file.plainView(Uint16Array.of(1, 3));
    const values = file.view({ stored: new Float32Array([7, 7, 7, 9, 9, 9]), count: 2, stride: 12 });
    delete file.views[values].byteStride;
    file.accessors[0].sparse = { count: 2, indices: { bufferView: indices, componentType: 5123 }, values: { bufferView: values } };
    const cloud = await loadGltf(file.build(rest), 'glb');
    expect(worst(cloud, [0, 0, 0, 7, 7, 7, 0, 1, 0, 9, 9, 9])).toBeLessThan(FLOAT32);
  });

  test('a Draco primitive beside a meshopt one opens both', async () => {
    const { file, rest } = await floatPoints(base);
    const far = Float32Array.from(base, (v, i) => (i % 3 === 0 ? v + 50 : v));
    const draco = await encodeDraco({ positions: far, positionBits: 16 });
    const bufferView = file.plainView(draco.bytes);
    file.accessors.push({ componentType: 5126, type: 'VEC3', count: 4 });
    const { primitives } = (rest.meshes as { primitives: object[] }[])[0];
    primitives.push({ attributes: { POSITION: 1 }, mode: 0, extensions: { [DRACO]: { bufferView, attributes: { POSITION: draco.ids.POSITION } } } });
    const cloud = await loadGltf(file.build(rest), 'glb');
    const points = globalPoints(cloud);
    expect(points).toHaveLength(8);
    expect(points.slice(0, 4).flat()).toEqual([...base]);
    // Draco keeps no vertex order.
    const near = points.slice(4).map((p) => p.map((v) => Math.round(v * 100) / 100).join()).sort();
    expect(near).toEqual(['50,0,0', '50,1,0', '51,0,0', '51,1,0']);
    expect(cloud.metadata?.dracoPositionStep).toBeDefined();
    expect(cloud.metadata?.storedPositionStep).toBeUndefined();
  });

  test('instancing is refused before the stream is decoded', async () => {
    const { file, view, rest } = await floatPoints(base);
    file.stream(view).fill(7);
    const err = await refusal(file.build({ ...rest, nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: {} } } }] }));
    expect(describeLoadError(err)).toMatch(/EXT_mesh_gpu_instancing/);
  });
});

describe('meshopt glTF: refusals', () => {
  const source = scan(48);

  const FIELDS: [string, (s: MeshoptSettings, view: Record<string, unknown>) => void, RegExp][] = [
    ['a source buffer that does not exist', (s) => { s.buffer = 9; }, /no data in the file/],
    ['a source buffer that is the empty fallback', (s) => { s.buffer = 1; }, /no data in the file/],
    ['a negative offset', (s) => { s.byteOffset = -4; }, /beyond its buffer/],
    ['an offset past the buffer', (s) => { s.byteOffset = 1 << 20; }, /beyond its buffer/],
    ['a length past the buffer', (s) => { s.byteLength = 1 << 20; }, /beyond its buffer/],
    ['no length', (s) => { s.byteLength = undefined; }, /beyond its buffer/],
    ['a stride of 0', (s) => { s.byteStride = 0; }, /stride/],
    ['a stride that is not a multiple of 4', (s) => { s.byteStride = 6; }, /stride/],
    ['a stride over 256', (s) => { s.byteStride = 260; }, /stride/],
    ['a stride unlike its view', (s) => { s.byteStride = 24; s.count = 24; }, /two different byte strides/],
    ['a fractional count', (s) => { s.count = 1.5; }, /element count/],
    ['a count of 0', (s) => { s.count = 0; }, /element count/],
    ['a count the view does not hold', (s) => { s.count = 47; }, /does not match its element count/],
    ['an unknown mode', (s) => { s.mode = 'POINTS'; }, /unknown compression mode/],
    ['no mode', (s) => { s.mode = undefined; }, /unknown compression mode/],
    ['an unknown filter', (s) => { s.filter = 'GZIP'; }, /filter/],
    ['a filter named like an object property', (s) => { s.filter = 'constructor'; }, /filter/],
    ['the OCTAHEDRAL filter on 12-byte elements', (s) => { s.filter = 'OCTAHEDRAL'; }, /OCTAHEDRAL filter does not allow/],
    ['the QUATERNION filter on 12-byte elements', (s) => { s.filter = 'QUATERNION'; }, /QUATERNION filter does not allow/],
    ['the COLOR filter under EXT', (s) => { s.filter = 'COLOR'; }, /does not define/],
    ['a view past its fallback buffer', (_s, view) => { view.byteOffset = 1 << 20; }, /beyond its buffer/],
    ['both extension names on one view', (s, view) => { (view.extensions as Record<string, unknown>)[KHR] = s; }, /both extension names/],
    ['a view with no settings', (_s, view) => { view.extensions = { [EXT]: 5 }; }, /no readable compression settings/],
  ];
  for (const [what, change, message] of FIELDS) {
    test(`${what} is refused as malformed`, async () => {
      const { file, view, rest } = await floatPoints(source);
      change(file.settings(view), file.views[view]);
      const err = await refusal(file.build(rest));
      expect(err.category).toBe('malformed-file');
      expect(describeLoadError(err)).toMatch(/invalid meshopt data/);
      expect(describeLoadError(err)).toMatch(message);
    });
  }

  test.each([
    ['TRIANGLES with a count that is not a multiple of 3', { mode: 'TRIANGLES', count: 5, stride: 2 }, {}, /multiple of 3/],
    ['TRIANGLES with a stride of 8', { mode: 'TRIANGLES', count: 6, stride: 2 }, { byteStride: 8 }, /stride/],
    ['INDICES with a filter', { mode: 'INDICES', count: 6, stride: 2 }, { filter: 'EXPONENTIAL' }, /names a filter/],
  ] as const)('%s is refused as malformed', async (_what, spec, change, message) => {
    const { file, rest } = await floatPoints(source);
    const view = file.view({ stored: Uint16Array.from({ length: 6 }, (_, i) => i), count: 6, stride: 2, mode: 'INDICES' });
    Object.assign(file.settings(view), { mode: spec.mode, count: spec.count, byteStride: spec.stride }, change);
    const err = await refusal(file.build(rest));
    expect(err.category).toBe('malformed-file');
    expect(describeLoadError(err)).toMatch(message);
  });

  test('an uncompressed view into the empty fallback buffer is refused, not read as zeros', async () => {
    const { file, view, rest } = await floatPoints(source);
    delete file.views[view].extensions;
    file.view({ stored: source, count: 48, stride: 12 });
    const err = await refusal(file.build(rest));
    expect(err.category).toBe('malformed-file');
    expect(describeLoadError(err)).toMatch(/not compressed but its buffer has no data/);
  });

  test('an accessor that runs past the decoded view is refused', async () => {
    const { file, rest } = await floatPoints(source);
    file.accessors[0].count = 49;
    expect(await refusal(file.build(rest))).toMatchObject({ category: 'malformed-file', message: expect.stringMatching(/extends beyond its buffer view/) });
  });

  describe('sizes a small file declares', () => {
    const declare = async (count: number, mode: 'ATTRIBUTES' | 'TRIANGLES', stride: number, maxVertices?: number): Promise<LoadError> => {
      const { file, view, rest } = await floatPoints(source);
      Object.assign(file.settings(view), { count, mode, byteStride: stride });
      Object.assign(file.views[view], { byteLength: count * stride, byteStride: stride });
      file.extra.buffers = [{ byteLength: file.stream(view).length }, { byteLength: count * stride, extensions: { [EXT]: { fallback: true } } }];
      const before = process.memoryUsage().arrayBuffers;
      const err = await refusal(file.build(rest), { maxVertices });
      expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(32 * 1024 * 1024);
      return err;
    };
    test('300 million vertices are too large to open', async () => {
      const err = await declare(300_000_000, 'ATTRIBUTES', 12);
      expect(err).toMatchObject({ category: 'memory-constraint', message: expect.stringMatching(/more than 8000000 vertices/) });
    });
    test('300 million indices are too large to open', async () => {
      const err = await declare(300_000_000, 'TRIANGLES', 4);
      expect(err).toMatchObject({ category: 'memory-constraint', message: expect.stringMatching(/decodes to more than 320000000 bytes/) });
    });
    test('views that fit one by one are held to the limit together', async () => {
      const { file, rest } = await floatPoints(source);
      for (let i = 0; i < 4; i++) file.view({ stored: source, count: 48, stride: 12 });
      // 48 vertices allow 1920 decoded bytes; five views of 576 need 2880.
      expect(await refusal(file.build(rest), { maxVertices: 48 })).toMatchObject({ category: 'memory-constraint' });
      expect((await loadGltf(file.build(rest), 'glb', 'x', { maxVertices: 72 })).pointCount).toBe(48);
    });
    test('a count under the limits that the stream is too short for is damaged', async () => {
      const err = await declare(3_000_000, 'ATTRIBUTES', 12);
      expect(err).toMatchObject({ category: 'malformed-file', message: expect.stringMatching(/too little compressed data/) });
      expect((await declare(3_000_000, 'TRIANGLES', 4)).category).toBe('malformed-file');
    });
  });

  test('a stream with a wrong header, or cut short, fails the file with a plain reason', async () => {
    const damage: ((bytes: Uint8Array, s: MeshoptSettings) => void)[] = [
      (bytes) => bytes.fill(7),
      (bytes) => bytes.fill(0xff),
      (bytes) => { bytes[0] = 0; },
      (_bytes, s) => { s.byteLength = (s.byteLength as number) - 8; },
      (_bytes, s) => { s.byteOffset = 4; s.byteLength = (s.byteLength as number) - 4; },
    ];
    for (const name of NAMES) {
      for (const change of damage) {
        const { file, view, rest } = await floatPoints(scan(700), name);
        change(file.stream(view), file.settings(view));
        const err = await refusal(file.build(rest));
        expect(err.category).toBe('malformed-file');
        expect(describeLoadError(err)).toBe(
          'This glTF has meshopt data that cannot be decoded. The file may be damaged. Export or download it again.',
        );
      }
    }
  });

  test('a changed byte refuses the file or opens every point, never some of them', async () => {
    const { file, view, rest } = await floatPoints(scan(700));
    const bytes = file.stream(view);
    const random = sequence(17);
    const outcomes = { refused: 0, opened: 0 };
    for (let i = 0; i < 250; i++) {
      const at = Math.floor(random() * bytes.length);
      const kept = bytes[at];
      bytes[at] ^= 1 + Math.floor(random() * 255);
      const result = await loadGltf(file.build(rest), 'glb').catch((e: unknown) => e);
      bytes[at] = kept;
      if (result instanceof LoadError) {
        expect(result.category).toBe('malformed-file');
        outcomes.refused++;
      } else {
        expect((result as PointCloud).pointCount).toBe(700);
        outcomes.opened++;
      }
    }
    expect(outcomes.refused).toBeGreaterThan(0);
    expect(outcomes.opened).toBeGreaterThan(0);
  });

  test.each([NaN, Infinity, -Infinity])('a position that decodes to %d refuses the file', async (value) => {
    const positions = scan(48);
    positions[100] = value;
    const { file, rest } = await floatPoints(positions);
    const err = await refusal(file.build(rest));
    expect(err.category).toBe('malformed-file');
    expect(describeLoadError(err)).toMatch(/meshopt data that cannot be decoded/);
  });

  test('a NaN in data that places no point opens, as it does in an uncompressed file', async () => {
    const { file, rest } = await floatPoints(source);
    const n = source.length / 3;
    const tangents = file.accessor(file.view({ stored: new Float32Array(n * 4).fill(NaN), count: n, stride: 16 }), 5126, 'VEC4', n);
    const { attributes } = (rest.meshes as { primitives: { attributes: Record<string, number> }[] }[])[0].primitives[0];
    expect(worst(await loadGltf(file.build(POINTS({ ...attributes, TANGENT: tangents })), 'glb'), source)).toBeLessThan(FLOAT32);
  });

  test('a fallback kept in another file is not needed, unless an uncompressed view reads it', async () => {
    const { file, rest } = await floatPoints(source);
    const withUri = (more: object[] = []): ArrayBuffer => {
      const buffers = [
        { byteLength: file.settings(0).byteLength },
        { byteLength: source.byteLength, uri: 'scene.fallback.bin', extensions: { [file.name]: { fallback: true } } },
      ];
      return file.build({ ...rest, buffers, bufferViews: [...file.views, ...more] }, { required: false });
    };
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    expect(worst(await loadGltf(withUri(), 'glb'), source)).toBeLessThan(FLOAT32);
    expect((await refusal(withUri([{ buffer: 1, byteLength: 12 }]))).message).toMatch(/external files/);
    expect(fetched).not.toHaveBeenCalled();
  });

  test('a sparse replacement that decodes to NaN, or to an index past the accessor, refuses the file', async () => {
    const build = async (index: number, x: number): Promise<ArrayBuffer> => {
      const { file, rest } = await floatPoints(source);
      const indices = file.view({ stored: Uint16Array.of(0, 1, index), count: 3, stride: 2, mode: 'INDICES' });
      const values = file.view({ stored: new Float32Array(9).fill(x), count: 3, stride: 12 });
      delete file.views[values].byteStride;
      file.accessors[0].sparse = { count: 3, indices: { bufferView: indices, componentType: 5123 }, values: { bufferView: values } };
      return file.build(rest);
    };
    expect((await loadGltf(await build(47, 1), 'glb')).pointCount).toBe(48);
    expect((await refusal(await build(48, 1))).category).toBe('malformed-file');
    expect((await refusal(await build(47, NaN))).category).toBe('malformed-file');
  });

  describe('a compressed view with no byte stride of its own', () => {
    /** Positions padded to four floats, or packed to three, with the stride given only to the codec. */
    const build = async (floats: 3 | 4, stride: number): Promise<ArrayBuffer> => {
      const stored = Float32Array.from({ length: 4 * floats }, (_, i) => (i % floats === 3 ? 99 : i));
      const file = await MeshoptFile.create();
      const view = file.view({ stored, count: stored.byteLength / stride, stride });
      delete file.views[view].byteStride;
      return file.build(POINTS({ POSITION: file.accessor(view, 5126, 'VEC3', 4) }));
    };
    test('is refused when its vertex data is not packed at the codec stride', async () => {
      const err = await refusal(await build(4, 16));
      expect(err.category).toBe('malformed-file');
      expect(describeLoadError(err)).toMatch(/byte stride of 16 and has no byte stride of its own, but its vertex data takes 12 bytes/);
    });
    test.each([12, 4])('opens packed vertex data under a codec stride of %d', async (stride) => {
      expect(worst(await loadGltf(await build(3, stride), 'glb'), Array.from({ length: 12 }, (_, i) => i))).toBe(0);
    });
  });

  test('a stream far longer than its elements can need is refused before it is decoded', async () => {
    const { file, view, rest } = await floatPoints(source);
    file.plainView(new Uint8Array(20_000));
    Object.assign(file.settings(view), { byteLength: 16_000 });
    expect(await refusal(file.build(rest))).toMatchObject({ category: 'malformed-file', message: expect.stringMatching(/more compressed data than/) });
  });

  test('the widest streams the encoder writes are within the length limit', async () => {
    const random = sequence(3);
    // One vertex of 256 random bytes, and triangles that share no vertex.
    const file = await MeshoptFile.create(KHR);
    const row = new Uint8Array(256).map(() => Math.floor(random() * 256));
    new Float32Array(row.buffer, 0, 3).set([1, 2, 3]);
    const POSITION = file.accessor(file.view({ stored: row, count: 1, stride: 256 }), 5126, 'VEC3', 1);
    const indices = Uint16Array.from({ length: 300 }, () => Math.floor(random() * 65535));
    file.view({ stored: indices, count: 300, stride: 2, mode: 'TRIANGLES' });
    file.view({ stored: indices, count: 300, stride: 2, mode: 'INDICES' });
    expect(worst(await loadGltf(file.build(POINTS({ POSITION })), 'glb'), [1, 2, 3])).toBe(0);
  });

  test('one damaged stream among good ones refuses the whole file, optional or with fallback data', async () => {
    const { file, rest } = await floatPoints(source);
    const second = file.view({ stored: source, count: 48, stride: 12 });
    file.accessor(second, 5126, 'VEC3', 48);
    (rest.meshes as { primitives: object[] }[])[0].primitives.push({ attributes: { POSITION: 1 }, mode: 0 });
    file.stream(second)[0] = 0;
    for (const options of [{}, { required: false }, { required: false, fallbackData: true }]) {
      expect((await refusal(file.build(rest, options))).category).toBe('malformed-file');
    }
  });

  test('EXPONENTIAL positions with an exponent outside the format are refused', async () => {
    const file = await MeshoptFile.create();
    const stored = new Uint8Array(12);
    new DataView(stored.buffer).setInt32(0, (120 << 24) | 5, true);
    const view = file.view({ stored, count: 1, stride: 12, filter: 'EXPONENTIAL' });
    expect((await refusal(file.build(POINTS({ POSITION: file.accessor(view, 5126, 'VEC3', 1) })))).category).toBe('malformed-file');
  });

  test('a data: URI shorter than its declared length is refused', async () => {
    const { file, rest } = await floatPoints(source);
    const text = new TextDecoder().decode(file.build(rest, { container: 'gltf' }));
    const doc = JSON.parse(text) as { buffers: { byteLength: number }[] };
    doc.buffers[0].byteLength += 64;
    const err = await refusal(new TextEncoder().encode(JSON.stringify(doc)).buffer as ArrayBuffer, { container: 'gltf' });
    expect(err).toMatchObject({ category: 'malformed-file', message: expect.stringMatching(/shorter than its declared length/) });
  });
});
