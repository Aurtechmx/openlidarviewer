/**
 * A glTF mesh with POSITION morph targets has a static shape of
 * base + sum(weight_i * delta_i), with node.weights taking precedence over
 * mesh.weights and 0 when neither is given, applied before the node's
 * transform. Reading the base POSITION only would open a mesh whose default
 * weights are nonzero in the wrong place.
 */
import { describe, expect, it } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { globalPoints } from './helpers/meshFileBytes';

type Pt = readonly [number, number, number];

const BASE = [0, 0, 0, 1, 0, 0, 0, 1, 0];
const DELTA_Z8 = [0, 0, 8, 0, 0, 8, 0, 0, 8];

interface MorphSpec {
  meshWeights?: number[];
  nodeWeights?: number[];
  /** One delta array per target, xyz per vertex. */
  targets?: number[][];
  /** Make the first target sparse: no buffer view, `values` placed at `indices`. */
  sparse?: { indices: number[]; values: number[] };
  nodeExtra?: Record<string, unknown>;
  /** Extra attributes on every target, e.g. NORMAL, pointing at extra float VEC3 accessors. */
  targetAttributes?: Record<string, number[]>;
  normals?: number[];
}

/** A self-contained .gltf: one triangle, one node, the given morph targets. */
function morphGltf(spec: MorphSpec): ArrayBuffer {
  const floats: number[] = [];
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const addFloats = (values: number[], type = 'VEC3'): number => {
    const byteOffset = floats.length * 4;
    floats.push(...values);
    bufferViews.push({ buffer: 0, byteOffset, byteLength: values.length * 4 });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5126, count: values.length / 3, type });
    return accessors.length - 1;
  };
  const attributes: Record<string, number> = { POSITION: addFloats(BASE) };
  if (spec.normals) attributes.NORMAL = addFloats(spec.normals);
  const targets: Record<string, number>[] = (spec.targets ?? []).map((delta) => ({ POSITION: addFloats(delta) }));
  if (spec.sparse) {
    // Index bytes: unsigned short, padded to four bytes.
    const idxOffset = floats.length * 4;
    const idx = new Uint16Array(spec.sparse.indices);
    const idxBytes = Math.ceil(idx.byteLength / 4) * 4;
    const idxAsFloats = new Float32Array(idxBytes / 4);
    new Uint8Array(idxAsFloats.buffer).set(new Uint8Array(idx.buffer));
    floats.push(...idxAsFloats);
    bufferViews.push({ buffer: 0, byteOffset: idxOffset, byteLength: idx.byteLength });
    const idxView = bufferViews.length - 1;
    const valOffset = floats.length * 4;
    floats.push(...spec.sparse.values);
    bufferViews.push({ buffer: 0, byteOffset: valOffset, byteLength: spec.sparse.values.length * 4 });
    accessors.push({
      componentType: 5126, count: 3, type: 'VEC3',
      sparse: { count: spec.sparse.indices.length, indices: { bufferView: idxView, componentType: 5123 }, values: { bufferView: bufferViews.length - 1 } },
    });
    targets.unshift({ POSITION: accessors.length - 1 });
  }
  if (spec.targetAttributes) {
    for (const t of targets) for (const [name, values] of Object.entries(spec.targetAttributes)) t[name] = addFloats(values);
  }
  const bytes = new Uint8Array(new Float32Array(floats).buffer);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, ...(spec.nodeWeights ? { weights: spec.nodeWeights } : {}), ...spec.nodeExtra }],
    meshes: [{ ...(spec.meshWeights ? { weights: spec.meshWeights } : {}), primitives: [{ attributes, ...(targets.length ? { targets } : {}) }] }],
    buffers: [{ byteLength: bytes.byteLength, uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}` }],
    bufferViews,
    accessors,
  };
  const out = new TextEncoder().encode(JSON.stringify(json));
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}

async function points(spec: MorphSpec): Promise<Pt[]> {
  return globalPoints(await loadGltf(morphGltf(spec), 'gltf'));
}

function expectEvery(got: readonly Pt[], expected: readonly Pt[]): void {
  expect(got).toHaveLength(expected.length);
  got.forEach((p, i) => {
    for (let a = 0; a < 3; a++) expect(p[a], `vertex ${i} axis ${a}`).toBeCloseTo(expected[i][a], 6);
  });
}

const atZ = (z: number): Pt[] => [[0, 0, z], [1, 0, z], [0, 1, z]];

describe('glTF morph targets: the static shape', () => {
  it('applies a mesh default weight of 1: every vertex at Z = 8', async () => {
    expectEvery(await points({ meshWeights: [1], targets: [DELTA_Z8] }), atZ(8));
  });

  it('lets node weights override mesh weights: 0.5 puts every vertex at Z = 4', async () => {
    expectEvery(await points({ meshWeights: [1], nodeWeights: [0.5], targets: [DELTA_Z8] }), atZ(4));
  });

  it('keeps the base shape for a mesh default weight of 0', async () => {
    expectEvery(await points({ meshWeights: [0], targets: [DELTA_Z8] }), atZ(0));
  });

  it('keeps the base shape when a node weight of 0 overrides a mesh weight of 1', async () => {
    expectEvery(await points({ meshWeights: [1], nodeWeights: [0], targets: [DELTA_Z8] }), atZ(0));
  });

  it('treats missing weights as 0', async () => {
    expectEvery(await points({ targets: [DELTA_Z8] }), atZ(0));
  });

  it('sums several weighted targets', async () => {
    const dx = [2, 0, 0, 2, 0, 0, 2, 0, 0];
    const got = await points({ meshWeights: [0.25, -1], targets: [DELTA_Z8, dx] });
    expectEvery(got, [[-2, 0, 2], [-1, 0, 2], [-2, 1, 2]]);
  });

  it('applies the deltas before the node transform', async () => {
    // Scale 2 then translate: (base + delta) * 2 + t.
    const got = await points({ meshWeights: [1], targets: [DELTA_Z8], nodeExtra: { scale: [2, 2, 2], translation: [100, 0, 0] } });
    expectEvery(got, [[100, 0, 16], [102, 0, 16], [100, 2, 16]]);
  });

  it('reads a sparse target', async () => {
    const got = await points({ meshWeights: [1], sparse: { indices: [1], values: [0, 0, 8] } });
    expectEvery(got, [[0, 0, 0], [1, 0, 8], [0, 1, 0]]);
  });

  it('applies normal deltas with the same weights', async () => {
    // Base normal +X, delta (-1, 0, 1) at weight 1: the morphed normal is +Z.
    const cloud = await loadGltf(
      morphGltf({
        meshWeights: [1],
        targets: [DELTA_Z8],
        normals: [1, 0, 0, 1, 0, 0, 1, 0, 0],
        targetAttributes: { NORMAL: [-1, 0, 1, -1, 0, 1, -1, 0, 1] },
      }),
      'gltf',
    );
    expect(Array.from(cloud.normals ?? [])).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  });
});

describe('glTF morph targets: refused cases', () => {
  it('refuses weights whose count does not match the targets', async () => {
    await expect(loadGltf(morphGltf({ meshWeights: [1, 0], targets: [DELTA_Z8] }), 'gltf')).rejects.toMatchObject({
      message: expect.stringMatching(/2 morph weights.*1 morph target/),
      userFacing: true,
    });
  });

  it('refuses node weights whose count does not match the targets', async () => {
    await expect(loadGltf(morphGltf({ nodeWeights: [1, 1], targets: [DELTA_Z8] }), 'gltf')).rejects.toThrow(/morph weights/);
  });

  it('refuses a target with a different vertex count from the base', async () => {
    await expect(loadGltf(morphGltf({ meshWeights: [1], targets: [[0, 0, 8, 0, 0, 8]] }), 'gltf')).rejects.toThrow(
      /morph target.*vertex count/,
    );
  });

  it('refuses a weight that is not a finite number', async () => {
    const file = new TextDecoder().decode(morphGltf({ meshWeights: [1], targets: [DELTA_Z8] })).replace('"weights":[1]', '"weights":["x"]');
    await expect(loadGltf(new TextEncoder().encode(file).buffer as ArrayBuffer, 'gltf')).rejects.toThrow(/morph weight/);
  });

  it('refuses an active colour target, which the viewer does not apply', async () => {
    await expect(
      loadGltf(morphGltf({ meshWeights: [1], targets: [DELTA_Z8], targetAttributes: { COLOR_0: [1, 0, 0, 1, 0, 0, 1, 0, 0] } }), 'gltf'),
    ).rejects.toThrow(/COLOR_0/);
  });

  it('opens an inactive colour target, which does not change the shape', async () => {
    expectEvery(
      await points({ meshWeights: [0], targets: [DELTA_Z8], targetAttributes: { COLOR_0: [1, 0, 0, 1, 0, 0, 1, 0, 0] } }),
      atZ(0),
    );
  });
});
