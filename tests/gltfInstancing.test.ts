/**
 * EXT_mesh_gpu_instancing: a node's mesh opens once per instance, placed by
 * the node's world matrix times that instance's translation, rotation and
 * scale.
 *
 * Expected places are worked out by hand, or come from three's GLTFLoader,
 * which reads the same file with code of its own. Each test says which.
 */
import { describe, expect, it } from 'vitest';
import { InstancedMesh, Matrix3, Matrix4, Vector3, type Mesh } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptEncoder } from 'meshoptimizer/encoder';
import { loadGltf } from '../src/io/loadGltf';
import { describeLoadError, LoadError } from '../src/io/loadErrors';
import type { PointCloud } from '../src/model/PointCloud';
import { DRACO, assembleGlb, encodeDraco } from './helpers/dracoGlb';
import { GltfBuilder, type AccessorSpec } from './helpers/gltfBuild';
import { globalPoints } from './helpers/meshFileBytes';
import { floatPoints } from './helpers/meshoptGlb';

const NAME = 'EXT_mesh_gpu_instancing';
const FLOAT = 5126;
const TRIANGLE = [0.125, 0, 0, 1.125, 0, 0, 0.125, 1, 0.5];

const vec3 = (values: number[]): AccessorSpec => ({ values, componentType: FLOAT, type: 'VEC3' });
const vec4 = (values: number[]): AccessorSpec => ({ values, componentType: FLOAT, type: 'VEC4' });
const withInstances = (attributes: unknown, node: object = {}): object => ({ mesh: 0, ...node, extensions: { [NAME]: { attributes } } });

/** A file whose one node places `positions` with the given per-instance accessors. */
function instanced(attributes: Record<string, AccessorSpec>, node: object = {}, positions: number[] = TRIANGLE): ArrayBuffer {
  const b = new GltfBuilder();
  const POSITION = b.add(vec3(positions));
  const indices = Object.fromEntries(Object.entries(attributes).map(([name, spec]) => [name, b.add(spec)]));
  return b.build({ extensionsUsed: [NAME], extensionsRequired: [NAME], meshes: [{ primitives: [{ attributes: { POSITION } }] }], nodes: [withInstances(indices, node)] });
}

/** The same document and buffer as a GLB, which three reads without a request. */
function asGlb(gltf: ArrayBuffer): ArrayBuffer {
  const doc = JSON.parse(new TextDecoder().decode(gltf)) as { buffers: { byteLength: number; uri?: string }[] };
  const bin = Buffer.from(doc.buffers[0].uri!.split(',')[1], 'base64');
  return assembleGlb({ ...doc, buffers: [{ byteLength: bin.length }] }, bin);
}

function expectPoints(cloud: PointCloud, expected: number[][], digits = 5): void {
  const got = globalPoints(cloud);
  expect(got).toHaveLength(expected.length);
  got.forEach((p, i) => p.forEach((v, axis) => expect(v, `point ${i} axis ${axis}`).toBeCloseTo(expected[i][axis], digits)));
}

async function refusal(file: ArrayBuffer, options: { maxVertices?: number } = {}): Promise<LoadError> {
  const err = await loadGltf(file, 'glb', 'x', options).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(LoadError);
  return err as LoadError;
}

const chunk3 = (values: ArrayLike<number>): number[][] =>
  Array.from({ length: values.length / 3 }, (_, i) => [values[i * 3], values[i * 3 + 1], values[i * 3 + 2]]);

describe('glTF GPU instancing: places', () => {
  it('places each translated instance (by hand)', async () => {
    const cloud = await loadGltf(instanced({ TRANSLATION: vec3([10, 0, 0, 20, 5, -1]) }), 'gltf');
    expectPoints(cloud, [
      [10.125, 0, 0], [11.125, 0, 0], [10.125, 1, 0.5],
      [20.125, 5, -1], [21.125, 5, -1], [20.125, 6, -0.5],
    ]);
  });

  it('scales, then turns, then moves, then applies the node (by hand)', async () => {
    // A quarter turn about Z takes (x, y, z) to (-y, x, z).
    const h = Math.SQRT1_2;
    const file = instanced(
      { TRANSLATION: vec3([10, 0, 0]), ROTATION: vec4([0, 0, h, h]), SCALE: vec3([2, 3, 4]) },
      { translation: [0, 0, 100], scale: [1, 1, 2] },
      [1, 0, 0, 0, 1, 0, 0, 0, 1],
    );
    // S: (2,0,0) (0,3,0) (0,0,4). R: (0,2,0) (-3,0,0) (0,0,4). T: x + 10. Node: z x 2 + 100.
    expectPoints(await loadGltf(file, 'gltf'), [[10, 2, 100], [7, 0, 100], [10, 0, 108]]);
  });

  it.each([
    ['signed byte', 5120 as const, 90],
    ['signed short', 5122 as const, 23170],
  ])('reads a normalized %s rotation as a quarter turn (by hand)', async (_, componentType, half) => {
    const file = instanced(
      { ROTATION: { values: [0, 0, half, half, 0, 0, 0, componentType === 5120 ? 127 : 32767], componentType, type: 'VEC4', normalized: true } },
      {},
      [100, 0, 0],
    );
    expectPoints(await loadGltf(file, 'gltf'), [[0, 100, 0], [100, 0, 0]]);
  });

  it('matches three for positions and normals under a mirrored, unevenly scaled parent, with a child placed once', async () => {
    const unit = (v: number[]): number[] => v.map((x) => x / Math.hypot(...v));
    const b = new GltfBuilder();
    const POSITION = b.add(vec3([0, 0, 0, 1, 0.25, 0, 0, 2, 0.5, 1, 1, 3]));
    const NORMAL = b.add(vec3([...unit([1, 2, 3]), ...unit([-1, 0.5, 2]), ...unit([0, 1, 1]), 1, 0, 0]));
    const TRANSLATION = b.add(vec3([4, 0, 1, -3, 2, 0.5, 0, 7, 7]));
    const ROTATION = b.add(vec4([...unit([0.1, 0.2, 0.3, 0.9]), ...unit([-0.5, 0.5, 0.1, 0.7]), 0, 0, 0, 1]));
    const SCALE = b.add(vec3([1, 2, 0.5, 3, 1, 1, 0.25, 0.5, -2]));
    const file = asGlb(b.build({
      extensionsUsed: [NAME],
      meshes: [{ primitives: [{ attributes: { POSITION, NORMAL } }] }],
      nodes: [
        { scale: [-1, 2, 0.5], translation: [3, -2, 1], children: [1] },
        withInstances({ TRANSLATION, ROTATION, SCALE }, { rotation: unit([0.3, 0, 0.1, 0.9]), children: [2] }),
        { mesh: 0, translation: [0, 0, 9] },
      ],
    }));

    const { scene } = await new GLTFLoader().parseAsync(file.slice(0), '');
    scene.updateMatrixWorld(true);
    const places: number[][] = [];
    const normals: number[][] = [];
    let instancedMeshes = 0;
    scene.traverse((object) => {
      const mesh = object as Mesh;
      if (!mesh.isMesh) return;
      const instances = mesh instanceof InstancedMesh ? mesh : null;
      if (instances) instancedMeshes++;
      for (let i = 0; i < (instances?.count ?? 1); i++) {
        const world = new Matrix4();
        instances?.getMatrixAt(i, world);
        world.premultiply(mesh.matrixWorld);
        const turn = new Matrix3().getNormalMatrix(world);
        const { position, normal } = mesh.geometry.attributes;
        for (let v = 0; v < position.count; v++) {
          places.push(new Vector3().fromBufferAttribute(position, v).applyMatrix4(world).toArray());
          normals.push(new Vector3().fromBufferAttribute(normal, v).applyMatrix3(turn).normalize().toArray());
        }
      }
    });
    expect(instancedMeshes).toBe(1);
    expect(places).toHaveLength(16);

    const cloud = await loadGltf(file, 'glb');
    expectPoints(cloud, places, 4);
    chunk3(cloud.normals!).forEach((n, i) => n.forEach((v, axis) => expect(v, `normal ${i} axis ${axis}`).toBeCloseTo(normals[i][axis], 5)));
  });

  it('keeps millimetres between instances at survey coordinates (by hand)', async () => {
    // Float32 steps are 0.03 m at 500000 and 0.5 m at 5000000.
    const file = instanced({ TRANSLATION: vec3([0, 0, 0, 0.001, 0.002, 0.003]) }, { translation: [500000.1, 5000000.2, 1500.3] }, [0, 0, 0]);
    expectPoints(await loadGltf(file, 'gltf'), [[500000.1, 5000000.2, 1500.3], [500000.101, 5000000.202, 1500.303]], 6);
  });

  it('gives every instance the vertex colours and only the vertices the indices name', async () => {
    const b = new GltfBuilder();
    const POSITION = b.add(vec3([...TRIANGLE, 900, 900, 900]));
    const COLOR_0 = b.add(vec3([1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 1]));
    const indices = b.add({ values: [2, 1, 0], componentType: 5123, type: 'VEC3' });
    b.accessors[indices] = { ...b.accessors[indices], type: 'SCALAR', count: 3 };
    delete b.bufferViews[indices].byteStride;
    const TRANSLATION = b.add(vec3([0, 0, 0, 8, 0, 0]));
    const rest = { meshes: [{ primitives: [{ attributes: { POSITION, COLOR_0 }, indices }] }], nodes: [withInstances({ TRANSLATION })] };
    const cloud = await loadGltf(b.build(rest), 'gltf', 'x', { maxVertices: 6 });
    const base = chunk3(TRIANGLE);
    expectPoints(cloud, [...base, ...base.map(([x, y, z]) => [x + 8, y, z])]);
    expect([...cloud.colors!]).toEqual([255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
    // The two instances emit six vertices, whatever the POSITION accessor holds.
    expect((await refusal(b.build(rest), { maxVertices: 5 })).category).toBe('memory-constraint');
  });

  it('opens a file that requires the extension and has no instanced node in the scene it opens', async () => {
    const b = new GltfBuilder();
    const POSITION = b.add(vec3(TRIANGLE));
    const cloud = await loadGltf(b.build({
      extensionsRequired: [NAME],
      meshes: [{ primitives: [{ attributes: { POSITION } }] }],
      nodes: [{ mesh: 0 }, withInstances({ TRANSLATION: 99 })],
      scenes: [{ nodes: [0] }, { nodes: [1] }],
    }), 'gltf');
    expectPoints(cloud, chunk3(TRIANGLE));
  });

  it('opens ordinary translated nodes at their places', async () => {
    const b = new GltfBuilder();
    const POSITION = b.add(vec3([1, 0, 0]));
    const cloud = await loadGltf(b.build({
      meshes: [{ primitives: [{ attributes: { POSITION } }] }],
      nodes: [{ mesh: 0, translation: [10, 0, 0] }, { mesh: 0, translation: [20, 0, 0] }],
      scenes: [{ nodes: [0, 1] }],
    }), 'gltf');
    expectPoints(cloud, [[11, 0, 0], [21, 0, 0]]);
  });
});

describe('glTF GPU instancing: attributes that are not kept', () => {
  it('names them in a load warning and keeps the points', async () => {
    const cloud = await loadGltf(instanced({
      TRANSLATION: vec3([1, 0, 0, 2, 0, 0]),
      _FEATURE_ID_0: vec3([0, 0, 0, 1, 0, 0]),
      COLOR_0: vec4([1, 0, 0, 1, 0, 1, 0, 1]),
    }), 'gltf');
    expect(cloud.pointCount).toBe(6);
    expect(cloud.metadata?.loadWarnings).toEqual([
      "The glTF's per-instance attributes _FEATURE_ID_0, COLOR_0 are not kept. Every instance is in its place.",
    ]);
  });

  it('gives no warning when there are none', async () => {
    expect((await loadGltf(instanced({ TRANSLATION: vec3([1, 0, 0]) }), 'gltf')).metadata?.loadWarnings).toBeUndefined();
  });
});

describe('glTF GPU instancing: normals under a scale', () => {
  const FLATTENED = "The glTF's normals are not kept: a node, instance or joint transform, such as a scale of 0, leaves some of them no direction.";
  const scaled = async (SCALE: number[], normal: number[]): Promise<PointCloud> => {
    const b = new GltfBuilder();
    const attributes = { POSITION: b.add(vec3([1, 2, 3])), NORMAL: b.add(vec3(normal)) };
    return loadGltf(b.build({ meshes: [{ primitives: [{ attributes }] }], nodes: [withInstances({ SCALE: b.add(vec3(SCALE)) })] }), 'gltf');
  };

  it.each([
    ['1e-7 on every axis', [1, 1, 1, 1e-7, 1e-7, 1e-7]],
    ['1e-7 on the axes the normal is across', [1, 1, 1, 1, 1e-7, 1e-7]],
    ['1e-15 on every axis', [1, 1, 1, 1e-15, 1e-15, 1e-15]],
    ['1e8 on every axis', [1, 1, 1, 1e8, 1e8, 1e8]],
    ['1e8 on the axis of the normal', [1, 1, 1, 1e8, 1, 1]],
  ])('keeps them at a scale of %s (by hand)', async (_, scale) => {
    // A normal along an axis keeps its direction under any scale along the axes.
    const cloud = await scaled(scale, [1, 0, 0]);
    expect([...cloud.normals!]).toEqual([1, 0, 0, 1, 0, 0]);
    expect(cloud.metadata?.loadWarnings).toBeUndefined();
  });

  it('says so when a scale of 0 leaves a normal no direction', async () => {
    const cloud = await scaled([1, 1, 1, 0, 0, 0], [1, 0, 0]);
    expectPoints(cloud, [[1, 2, 3], [0, 0, 0]]);
    expect(cloud.normals).toBeUndefined();
    expect(cloud.metadata?.loadWarnings).toEqual([FLATTENED]);
  });

  it('says so for an ordinary node', async () => {
    const b = new GltfBuilder();
    const attributes = { POSITION: b.add(vec3([1, 2, 3])), NORMAL: b.add(vec3([1, 0, 0])) };
    const cloud = await loadGltf(b.build({ meshes: [{ primitives: [{ attributes }] }], nodes: [{ mesh: 0, scale: [1, 0, 1] }] }), 'gltf');
    expect(cloud.normals).toBeUndefined();
    expect(cloud.metadata?.loadWarnings).toEqual([FLATTENED]);
  });
});

describe('glTF GPU instancing: stored position step', () => {
  /** KHR_mesh_quantization positions: a step of one unit before the transforms. */
  const integers = (attributes: Record<string, AccessorSpec>, node: object): ArrayBuffer => {
    const b = new GltfBuilder();
    const POSITION = b.add({ values: [0, 0, 0, 100, 0, 0, 0, 100, 0], componentType: 5122, type: 'VEC3' });
    const indices = Object.fromEntries(Object.entries(attributes).map(([name, spec]) => [name, b.add(spec)]));
    return b.build({ meshes: [{ primitives: [{ attributes: { POSITION } }] }], nodes: [withInstances(indices, node)] });
  };

  it('is the node scale times the largest instance scale (by hand)', async () => {
    const cloud = await loadGltf(integers({ SCALE: vec3([1, 1, 1, 2, 2, 8]) }, { scale: [0.25, 0.25, 0.25] }), 'gltf');
    expect(cloud.metadata?.storedPositionStep).toEqual({ step: 2, largest: true });
  });

  it('is one value when every instance has the same scale (by hand)', async () => {
    const h = Math.SQRT1_2;
    const cloud = await loadGltf(integers({ SCALE: vec3([4, 4, 4, 4, 4, 4]), ROTATION: vec4([0, 0, h, h, h, 0, 0, h]) }, { scale: [0.25, 0.25, 0.25] }), 'gltf');
    expect(cloud.metadata?.storedPositionStep?.step).toBeCloseTo(1, 6);
    expect(cloud.metadata?.storedPositionStep?.largest).toBe(false);
  });
});

describe('glTF GPU instancing: compressed files', () => {
  it('opens meshopt-compressed instance transforms and states the step the translations were rounded to (by hand)', async () => {
    const { file, rest } = await floatPoints(new Float32Array([100, 0, 0]));
    const h = Math.SQRT1_2;
    const moves = MeshoptEncoder.encodeFilterExp(new Float32Array([256, 0, 0, 0, 512, 0]), 2, 12, 15, 'Separate');
    const TRANSLATION = file.accessor(file.view({ stored: moves, count: 2, stride: 12, filter: 'EXPONENTIAL' }), FLOAT, 'VEC3', 2);
    const turns = MeshoptEncoder.encodeFilterQuat(new Float32Array([0, 0, 0, 1, 0, 0, h, h]), 2, 8, 16);
    const ROTATION = file.accessor(file.view({ stored: turns, count: 2, stride: 8, filter: 'QUATERNION' }), 5122, 'VEC4', 2, { normalized: true });
    const SCALE = file.accessor(file.view({ stored: new Float32Array([1, 1, 1, 2, 2, 2]), count: 2, stride: 12 }), FLOAT, 'VEC3', 2);
    // The compressed views carry no stride of their own, as for data that is not vertex data.
    for (const view of file.views) delete view.byteStride;
    const cloud = await loadGltf(file.build({ ...rest, nodes: [withInstances({ TRANSLATION, ROTATION, SCALE }, { scale: [2, 2, 2] })] }), 'glb');
    // Instance 1: (100 + 256) x 2. Instance 2: 100 x 2 turned onto Y, + 512, x 2.
    // The turn is stored in 16-bit steps, which move a point 200 out by up to 0.01.
    expectPoints(cloud, [[712, 0, 0], [0, 1424, 0]], 1);
    // 512 at 15 signed bits is 2^13 x 2^-4, and 256 is 2^13 x 2^-5; the node doubles both.
    expect(cloud.metadata?.storedPositionStep).toEqual({ step: 2 ** -3, largest: true });
  });

  it('refuses a compressed instance view whose stride does not fit its accessor', async () => {
    const { file, rest } = await floatPoints(new Float32Array(TRIANGLE));
    const view = file.view({ stored: new Float32Array(8), count: 2, stride: 16 });
    delete file.views[view].byteStride;
    const TRANSLATION = file.accessor(view, FLOAT, 'VEC3', 2);
    const err = await refusal(file.build({ ...rest, nodes: [withInstances({ TRANSLATION })] }));
    expect(err.message).toMatch(/byte stride of 16/);
  });

  it('opens a Draco mesh once per instance and scales its step (by hand)', async () => {
    // Quantised over an extent of 1 at 10 bits.
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    const encoded = await encodeDraco({ positions, positionBits: 10 });
    const at = Math.ceil(encoded.bytes.length / 4) * 4;
    const bin = new Uint8Array(at + 48);
    bin.set(encoded.bytes);
    bin.set(new Uint8Array(new Float32Array([50, 0, 0, 0, 0, 70]).buffer), at);
    bin.set(new Uint8Array(new Float32Array([1, 1, 1, 8, 8, 8]).buffer), at + 24);
    const doc = (maxInstances: number): object => ({
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0] }],
      nodes: [withInstances({ TRANSLATION: 1, SCALE: 2 })],
      meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0, extensions: { [DRACO]: { bufferView: 0, attributes: encoded.ids } } }] }],
      accessors: [
        { componentType: FLOAT, type: 'VEC3', count: 3 },
        { bufferView: 1, componentType: FLOAT, type: 'VEC3', count: maxInstances },
        { bufferView: 2, componentType: FLOAT, type: 'VEC3', count: maxInstances },
      ],
      bufferViews: [
        { buffer: 0, byteOffset: 0, byteLength: encoded.bytes.length },
        { buffer: 0, byteOffset: at, byteLength: 24 },
        { buffer: 0, byteOffset: at + 24, byteLength: 24 },
      ],
      buffers: [{ byteLength: bin.length }],
    });
    const cloud = await loadGltf(assembleGlb(doc(2), bin), 'glb');
    // Draco keeps no vertex order.
    const sorted = (points: readonly (readonly number[])[]): string[] => points.map((p) => p.map((v) => Math.round(v * 10) / 10 + 0).join()).sort();
    const got = globalPoints(cloud);
    expect(sorted(got.slice(0, 3))).toEqual(['50,0,0', '50,1,0', '51,0,0']);
    expect(sorted(got.slice(3))).toEqual(['0,0,70', '0,8,70', '8,0,70']);
    expect(cloud.metadata?.dracoPositionStep?.step).toBeCloseTo(8 / 1023, 9);
    expect(cloud.metadata?.dracoPositionStep?.largestAxis).toBe(true);
  });
});

describe('glTF GPU instancing: the vertex limit', () => {
  it('counts every instance before a stream is decoded', async () => {
    const { file, view, rest } = await floatPoints(new Float32Array(TRIANGLE));
    const TRANSLATION = file.accessor(file.plainView(new Float32Array(30)), FLOAT, 'VEC3', 10);
    const nodes = [withInstances({ TRANSLATION })];
    expect((await loadGltf(file.build({ ...rest, nodes }), 'glb', 'x', { maxVertices: 30 })).pointCount).toBe(30);
    // A damaged stream would be reported if it were decoded first.
    file.stream(view).fill(7);
    const err = await refusal(file.build({ ...rest, nodes }), { maxVertices: 29 });
    expect(err.category).toBe('memory-constraint');
    expect(err.message).toMatch(/more than 29 vertices/);
  });

  it('refuses a small file that declares millions of instances', async () => {
    const b = new GltfBuilder();
    const POSITION = b.add(vec3(TRIANGLE));
    // No buffer view: the format reads such an accessor as zeros.
    b.accessors.push({ componentType: FLOAT, type: 'VEC3', count: 3_000_000 });
    const err = await refusal(b.build({ meshes: [{ primitives: [{ attributes: { POSITION } }] }], nodes: [withInstances({ TRANSLATION: 1 })] }));
    expect(err.category).toBe('memory-constraint');
    expect(err.message).toMatch(/more than 8000000 vertices/);
  });
});

describe('glTF GPU instancing: refusals', () => {
  const T = vec3([1, 0, 0, 2, 0, 0]);
  const build = (extension: unknown, node: object = { mesh: 0 }, more: object = {}): ArrayBuffer => {
    const b = new GltfBuilder();
    const POSITION = b.add(vec3(TRIANGLE));
    b.add(T);
    return b.build({ meshes: [{ primitives: [{ attributes: { POSITION } }] }], nodes: [{ ...node, extensions: { [NAME]: extension } }], ...more });
  };

  const CASES: [string, () => ArrayBuffer, RegExp][] = [
    ['counts that differ', () => instanced({ TRANSLATION: T, SCALE: vec3([1, 1, 1]) }), /2 TRANSLATION values and 1 SCALE values/],
    ['a count that differs on an attribute that is not kept', () => instanced({ TRANSLATION: T, _ID: vec3([1, 1, 1]) }), /2 TRANSLATION values and 1 _ID values/],
    ['an extension that is not an object', () => build(null), /names no attributes/],
    ['no attributes', () => build({}), /names no attributes/],
    ['an attribute list', () => build({ attributes: [1] }), /names no attributes/],
    ['an empty attribute object', () => build({ attributes: {} }), /no TRANSLATION, ROTATION or SCALE/],
    ['only an attribute that places nothing', () => instanced({ _ID: T }), /no TRANSLATION, ROTATION or SCALE/],
    ['an accessor the file does not have', () => build({ attributes: { TRANSLATION: 9 } }), /TRANSLATION names no readable data/],
    ['a node with no mesh', () => build({ attributes: { TRANSLATION: 1 } }, {}), /node with no mesh/],
    ['a skinned mesh', () => build({ attributes: { TRANSLATION: 1 } }, { mesh: 0, skin: 0 }, { skins: [{ joints: [0] }] }), /skinned mesh with GPU instancing/],
    ['an attribute the format does not define', () => instanced({ TRANSLATION: T, SHEAR: T }), /attribute SHEAR, which the format does not define/],
    ['an attribute with an empty name', () => instanced({ TRANSLATION: T, '': T }), /attribute "", which the format does not define/],
    ['a translation of four values', () => instanced({ TRANSLATION: vec4([1, 0, 0, 0]) }), /TRANSLATION is in a number type/],
    ['an integer scale', () => instanced({ SCALE: { values: [1, 1, 1], componentType: 5120, type: 'VEC3', normalized: true } }), /SCALE is in a number type/],
    ['an integer rotation that is not normalized', () => instanced({ ROTATION: { values: [0, 0, 0, 1], componentType: 5122, type: 'VEC4' } }), /ROTATION is in a number type/],
    ['an unsigned rotation', () => instanced({ ROTATION: { values: [0, 0, 0, 255], componentType: 5121, type: 'VEC4', normalized: true } }), /ROTATION is in a number type/],
    ['a translation that is not finite', () => instanced({ TRANSLATION: vec3([1, 0, 0, NaN, 0, 0]) }), /TRANSLATION is not a finite number/],
    ['a scale that is infinite', () => instanced({ SCALE: vec3([1, 1, Infinity]) }), /SCALE is not a finite number/],
    ['a rotation of length 0', () => instanced({ ROTATION: vec4([0, 0, 0, 0]) }), /ROTATION has a length of 0/],
    ['a rotation of length 2', () => instanced({ ROTATION: vec4([0, 0, 0, 2]) }), /ROTATION has a length of 2/],
  ];

  it.each(CASES)('%s', async (_, file, reason) => {
    const err = await refusal(file());
    expect(describeLoadError(err)).toMatch(reason);
    expect(describeLoadError(err)).toMatch(/EXT_mesh_gpu_instancing.*expanded to separate mesh nodes\.$/);
  });

  it('a compressed translation that is not finite', async () => {
    const { file, rest } = await floatPoints(new Float32Array(TRIANGLE));
    const TRANSLATION = file.accessor(file.view({ stored: new Float32Array([1, NaN, 0]), count: 1, stride: 12 }), FLOAT, 'VEC3', 1);
    expect((await refusal(file.build({ ...rest, nodes: [withInstances({ TRANSLATION })] }))).category).toBe('malformed-file');
  });
});
