/**
 * A skinned glTF mesh opens in the pose its skin gives at rest: each vertex is
 * sum(weight_i * jointMatrix_i) * v, where jointMatrix_i is the joint node's
 * global transform times its inverse bind matrix, and the mesh node's own
 * transform is ignored (glTF 2.0, Skins). Reading the bind shape and applying
 * the mesh node's transform would open a vertex weighted to a joint at X = 12
 * at X = 0.
 *
 * Inputs are built here; the cases mirror a small reference set of static
 * skins (joint at +12, bind at -3 and -12, identity, rigid control).
 */
import { describe, expect, it } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { globalPoints, xyzExportPoints } from './helpers/meshFileBytes';

type Pt = readonly [number, number, number];
type Kind = 'f32' | 'u8' | 'u16' | 'u8n' | 'u16n';

const TRIANGLE = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const ALL_ON_JOINT0 = { kind: 'u8' as Kind, values: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
const FULL_WEIGHT = { kind: 'f32' as Kind, values: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] };

const translate = (x: number, y = 0, z = 0): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

interface Typed {
  kind: Kind;
  values: number[];
}

interface SkinSpec {
  positions?: number[];
  normals?: number[];
  joints?: Typed | null;
  weights?: Typed | null;
  /** Further attributes, e.g. JOINTS_1. */
  extra?: Record<string, Typed & { type?: string }>;
  /** Column-major MAT4 values, 16 per matrix; null leaves inverseBindMatrices out. */
  ibm?: number[] | null;
  /** Nodes after the mesh node (node 0). */
  jointNodes?: Record<string, unknown>[];
  /** Skin joint indices; [1] by default. */
  skinJoints?: unknown;
  /** Extra properties of the mesh node, e.g. its own translation. */
  meshNode?: Record<string, unknown>;
  /** Scene roots; node 0 and the joint roots by default. */
  roots?: number[];
  /** Mesh morph weights and POSITION deltas, xyz per vertex. */
  meshWeights?: number[];
  targets?: number[][];
  noSkin?: boolean;
}

const ARRAYS = {
  f32: { ctor: Float32Array, componentType: 5126, normalized: false },
  u8: { ctor: Uint8Array, componentType: 5121, normalized: false },
  u16: { ctor: Uint16Array, componentType: 5123, normalized: false },
  u8n: { ctor: Uint8Array, componentType: 5121, normalized: true },
  u16n: { ctor: Uint16Array, componentType: 5123, normalized: true },
} as const;

const COMPONENTS: Record<string, number> = { VEC3: 3, VEC4: 4, MAT4: 16 };

function pad4(bytes: Uint8Array, fill = 0): Uint8Array {
  const out = new Uint8Array(Math.ceil(bytes.byteLength / 4) * 4).fill(fill);
  out.set(bytes);
  return out;
}

/** One skinned triangle (node 0) and its joint nodes, as a .gltf or a GLB. */
function skinFile(spec: SkinSpec, container: 'gltf' | 'glb' = 'gltf'): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  let offset = 0;
  const add = (typed: Typed, type: string): number => {
    const { ctor, componentType, normalized } = ARRAYS[typed.kind];
    const bytes = new Uint8Array(ctor.from(typed.values).buffer);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.byteLength });
    accessors.push({
      bufferView: bufferViews.length - 1, componentType, type,
      count: typed.values.length / COMPONENTS[type], ...(normalized ? { normalized: true } : {}),
    });
    const padded = pad4(bytes);
    chunks.push(padded);
    offset += padded.byteLength;
    return accessors.length - 1;
  };
  const attributes: Record<string, number> = { POSITION: add({ kind: 'f32', values: spec.positions ?? TRIANGLE }, 'VEC3') };
  if (spec.normals) attributes.NORMAL = add({ kind: 'f32', values: spec.normals }, 'VEC3');
  const joints = spec.joints === undefined ? ALL_ON_JOINT0 : spec.joints;
  const weights = spec.weights === undefined ? FULL_WEIGHT : spec.weights;
  if (joints) attributes.JOINTS_0 = add(joints, 'VEC4');
  if (weights) attributes.WEIGHTS_0 = add(weights, 'VEC4');
  for (const [name, typed] of Object.entries(spec.extra ?? {})) attributes[name] = add(typed, typed.type ?? 'VEC4');
  const targets = (spec.targets ?? []).map((d) => ({ POSITION: add({ kind: 'f32', values: d }, 'VEC3') }));
  const ibm = spec.ibm === undefined ? translate(0) : spec.ibm;
  const ibmIndex = ibm ? add({ kind: 'f32', values: ibm }, 'MAT4') : undefined;
  const jointNodes = spec.jointNodes ?? [{ translation: [12, 0, 0] }];
  const bin = new Uint8Array(offset);
  let at = 0;
  for (const c of chunks) {
    bin.set(c, at);
    at += c.byteLength;
  }
  const json: Record<string, unknown> = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: spec.roots ?? [0, ...jointNodes.map((_, i) => i + 1)].filter((n) => !jointNodes.some((j) => (j.children as number[] | undefined)?.includes(n))) }],
    nodes: [{ mesh: 0, ...(spec.noSkin ? {} : { skin: 0 }), ...spec.meshNode }, ...jointNodes],
    ...(spec.noSkin ? {} : { skins: [{ joints: spec.skinJoints ?? [1], ...(ibmIndex === undefined ? {} : { inverseBindMatrices: ibmIndex }) }] }),
    meshes: [{ ...(spec.meshWeights ? { weights: spec.meshWeights } : {}), primitives: [{ attributes, ...(targets.length ? { targets } : {}) }] }],
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.byteLength }],
  };
  const enc = new TextEncoder();
  if (container === 'gltf') {
    (json.buffers as Record<string, unknown>[])[0].uri = `data:application/octet-stream;base64,${Buffer.from(bin).toString('base64')}`;
    const bytes = enc.encode(JSON.stringify(json));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  }
  const jsonChunk = pad4(enc.encode(JSON.stringify(json)), 0x20);
  const total = 12 + 8 + jsonChunk.byteLength + 8 + bin.byteLength;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunk.byteLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonChunk, 20);
  view.setUint32(20 + jsonChunk.byteLength, bin.byteLength, true);
  view.setUint32(24 + jsonChunk.byteLength, 0x004e4942, true);
  out.set(bin, 28 + jsonChunk.byteLength);
  return out.buffer;
}

/** The cloud keeps float32 offsets from its origin, so a fraction of a metre reads back to about 1e-7. */
function expectPoints(got: readonly Pt[], expected: readonly Pt[], digits = 9): void {
  expect(got).toHaveLength(expected.length);
  got.forEach((p, i) => {
    for (let a = 0; a < 3; a++) expect(p[a], `vertex ${i} axis ${a}`).toBeCloseTo(expected[i][a], digits);
  });
}

const atX = (x: number): Pt[] => [[x, 0, 0], [x + 1, 0, 0], [x, 1, 0]];

async function open(spec: SkinSpec, container: 'gltf' | 'glb' = 'gltf') {
  return loadGltf(skinFile(spec, container), container);
}

describe('glTF skins: the rest pose', () => {
  for (const container of ['gltf', 'glb'] as const) {
    it(`places a vertex weighted to a joint at +12 m at X = 12 (${container})`, async () => {
      const cloud = await open({}, container);
      expectPoints(globalPoints(cloud), atX(12));
      expectPoints(xyzExportPoints(cloud), atX(12), 3);
    });

    it(`applies an inverse bind translation of -3 m: X = 9 (${container})`, async () => {
      expectPoints(globalPoints(await open({ ibm: translate(-3) }, container)), atX(9));
    });

    it(`cancels a joint at +12 against a bind of -12: X = 0 (${container})`, async () => {
      expectPoints(globalPoints(await open({ ibm: translate(-12) }, container)), atX(0));
    });

    it(`keeps the bind shape for an identity skin (${container})`, async () => {
      expectPoints(globalPoints(await open({ jointNodes: [{}] }, container)), atX(0));
    });

    it(`still places a rigid mesh by its node: X = 12 (${container})`, async () => {
      const cloud = await open({ noSkin: true, joints: null, weights: null, ibm: null, jointNodes: [], meshNode: { translation: [12, 0, 0] } }, container);
      expectPoints(globalPoints(cloud), atX(12));
    });
  }

  it('treats a missing inverseBindMatrices as identity matrices', async () => {
    expectPoints(globalPoints(await open({ ibm: null })), atX(12));
  });

  it("ignores the mesh node's own transform and its parent's", async () => {
    const cloud = await open({
      meshNode: { translation: [100, 0, 0], scale: [3, 3, 3] },
      jointNodes: [{ translation: [12, 0, 0] }, { translation: [0, 50, 0], children: [0] }],
      roots: [2, 1],
    });
    expectPoints(globalPoints(cloud), atX(12));
  });

  it('follows the joint hierarchy: a child joint under a scaled parent', async () => {
    // Parent scales by 2, child translates by 1: global = S(2) * T(1, 0, 0).
    const cloud = await open({ jointNodes: [{ scale: [2, 2, 2], children: [2] }, { translation: [1, 0, 0] }], skinJoints: [2] });
    expectPoints(globalPoints(cloud), [[2, 0, 0], [4, 0, 0], [2, 2, 0]]);
  });

  it('blends two joints by float weights', async () => {
    const cloud = await open({
      jointNodes: [{ translation: [4, 0, 0] }, { translation: [8, 0, 0] }],
      skinJoints: [1, 2],
      ibm: [...translate(0), ...translate(0)],
      joints: { kind: 'u8', values: [0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0] },
      weights: { kind: 'f32', values: [0.25, 0.75, 0, 0, 0.25, 0.75, 0, 0, 0.25, 0.75, 0, 0] },
    });
    expectPoints(globalPoints(cloud), atX(7));
  });

  it('decodes normalized unsigned byte and short weights', async () => {
    const two = { jointNodes: [{ translation: [4, 0, 0] }, { translation: [8, 0, 0] }], skinJoints: [1, 2], ibm: [...translate(0), ...translate(0)] };
    const joints: Typed = { kind: 'u16', values: [0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0] };
    const u8 = await open({ ...two, joints, weights: { kind: 'u8n', values: [64, 191, 0, 0, 64, 191, 0, 0, 64, 191, 0, 0] } });
    expectPoints(globalPoints(u8), atX((64 * 4 + 191 * 8) / 255), 6);
    const u16 = await open({ ...two, joints, weights: { kind: 'u16n', values: [16384, 49151, 0, 0, 16384, 49151, 0, 0, 16384, 49151, 0, 0] } });
    expectPoints(globalPoints(u16), atX((16384 * 4 + 49151 * 8) / 65535), 6);
  });

  it('keeps survey coordinates exact when the joint sits at them', async () => {
    const cloud = await open({
      positions: [0, 0, 0, 0.001, 0, 0, 0, 0.2, 0],
      jointNodes: [{ translation: [500000, 5000000, 100] }],
    });
    expectPoints(globalPoints(cloud), [[500000, 5000000, 100], [500000.001, 5000000, 100], [500000, 5000000.2, 100]], 6);
    expectPoints(xyzExportPoints(cloud), [[500000, 5000000, 100], [500000.001, 5000000, 100], [500000, 5000000.2, 100]], 3);
  });

  it('ignores a joint index whose weight is zero, even past the joint list', async () => {
    const cloud = await open({ joints: { kind: 'u8', values: [0, 9, 9, 9, 0, 9, 9, 9, 0, 9, 9, 9] } });
    expectPoints(globalPoints(cloud), atX(12));
  });

  it('applies morph targets before the skin', async () => {
    const cloud = await open({ meshWeights: [1], targets: [[0, 0, 8, 0, 0, 8, 0, 0, 8]] });
    expectPoints(globalPoints(cloud), [[12, 0, 8], [13, 0, 8], [12, 1, 8]]);
  });

  it('turns normals with the joint', async () => {
    // 90 degrees about Z: +X becomes +Y.
    const s = Math.SQRT1_2;
    const cloud = await open({ normals: [1, 0, 0, 1, 0, 0, 1, 0, 0], jointNodes: [{ rotation: [0, 0, s, s] }] });
    const n = Array.from(cloud.normals ?? []);
    expect(n).toHaveLength(9);
    for (let i = 0; i < 3; i++) {
      expect(n[i * 3]).toBeCloseTo(0, 6);
      expect(n[i * 3 + 1]).toBeCloseTo(1, 6);
    }
  });

  it('opens a mesh with joints and weights but no skin as a rigid mesh', async () => {
    const cloud = await open({ noSkin: true, ibm: null, jointNodes: [], meshNode: { translation: [5, 0, 0] } });
    expectPoints(globalPoints(cloud), atX(5));
  });
});

describe('glTF skins: refused cases', () => {
  const refused = async (spec: SkinSpec, pattern: RegExp): Promise<void> => {
    await expect(open(spec)).rejects.toMatchObject({ message: expect.stringMatching(pattern), userFacing: true });
  };

  it('refuses more than four joint influences', async () => {
    await refused(
      { extra: { JOINTS_1: ALL_ON_JOINT0, WEIGHTS_1: { kind: 'f32', values: new Array(12).fill(0) } } },
      /more than four joints/,
    );
  });

  it('refuses a skinned mesh with no JOINTS_0', async () => {
    await refused({ joints: null }, /JOINTS_0/);
  });

  it('refuses a skinned mesh with no WEIGHTS_0', async () => {
    await refused({ weights: null }, /WEIGHTS_0/);
  });

  it('refuses float weights that do not sum to 1', async () => {
    await refused({ weights: { kind: 'f32', values: [0.9, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] } }, /sum to 1/);
  });

  it('refuses normalized byte weights that do not sum to 255', async () => {
    await refused({ weights: { kind: 'u8n', values: [254, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0] } }, /sum to 1/);
  });

  it('refuses a negative weight', async () => {
    await refused({ weights: { kind: 'f32', values: [1.5, -0.5, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] } }, /negative/);
  });

  it('refuses integer weights that are not normalized', async () => {
    await refused({ weights: { kind: 'u8', values: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] } }, /WEIGHTS_0/);
  });

  it('refuses float joint indices', async () => {
    await refused({ joints: { kind: 'f32', values: new Array(12).fill(0) } }, /JOINTS_0/);
  });

  it('refuses joints and weights with a different vertex count from the mesh', async () => {
    await refused({ joints: { kind: 'u8', values: [0, 0, 0, 0, 0, 0, 0, 0] } }, /JOINTS_0/);
  });

  it('refuses a weighted joint index past the joint list', async () => {
    await refused({ joints: { kind: 'u8', values: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] } }, /joint 1/);
  });

  it('refuses a skin that names a missing node', async () => {
    await refused({ skinJoints: [7] }, /joint/);
  });

  it('refuses a mesh node whose skin index names no skin', async () => {
    await refused({ meshNode: { skin: 5 } }, /skin cannot be read/);
  });

  it('refuses a skin with no joints', async () => {
    await refused({ skinJoints: [] }, /joint/);
  });

  it('refuses fewer inverse bind matrices than joints', async () => {
    await refused({ skinJoints: [1, 1], jointNodes: [{ translation: [12, 0, 0] }] }, /inverse bind/);
  });

  it('refuses an inverse bind matrix that is not finite or not affine', async () => {
    await refused({ ibm: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, NaN, 0, 0, 1] }, /inverse bind/);
    await refused({ ibm: [1, 0, 0, 0.5, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }, /inverse bind/);
  });

  it('refuses a skin whose joint hierarchy is cyclic', async () => {
    await refused({ jointNodes: [{ children: [2] }, { children: [1] }], roots: [0] }, /joint/);
  });
});
