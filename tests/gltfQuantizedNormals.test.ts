/**
 * KHR_mesh_quantization lets a mesh store NORMAL, and morph target NORMAL
 * deltas, as normalized signed bytes or shorts. Each component stands for
 * max(c / 127, -1) or max(c / 32767, -1). The loader decodes them before
 * morphing and the unit-length check, so the normals match the float file.
 */
import { describe, expect, it } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { availableModes } from '../src/render/colorModes';
import type { PointCloud } from '../src/model/PointCloud';
import { GltfBuilder } from './helpers/gltfBuild';

type Encoding = 'float' | 'short' | 'byte';
const ENCODINGS: Encoding[] = ['float', 'short', 'byte'];
const MAX = { float: 1, short: 32767, byte: 127 } as const;
const TYPE = { float: 5126, short: 5122, byte: 5120 } as const;

const POSITIONS = [0, 0, 0, 1, 0, 0, 0, 1, 0];

function normalAccessor(b: GltfBuilder, enc: Encoding, unit: number[]): number {
  return b.add({
    values: unit.map((v) => v * MAX[enc]),
    componentType: TYPE[enc],
    type: 'VEC3',
    normalized: enc !== 'float',
  });
}

/**
 * Three vertices. Without a morph each normal is +X. With a morph the base
 * normal is +Z and one target's NORMAL delta is (1, 0, -1), so the posed
 * normal turns from +Z (weight 0) to +X (weight 1).
 */
function normalsGltf(enc: Encoding, weight?: number): ArrayBuffer {
  const b = new GltfBuilder();
  const position = b.add({ values: POSITIONS, componentType: 5126, type: 'VEC3' });
  const morph = weight !== undefined;
  const base = morph ? [0, 0, 1, 0, 0, 1, 0, 0, 1] : [1, 0, 0, 1, 0, 0, 1, 0, 0];
  const normal = normalAccessor(b, enc, base);
  const primitive: Record<string, unknown> = { attributes: { POSITION: position, NORMAL: normal }, mode: 0 };
  if (morph) primitive.targets = [{ NORMAL: normalAccessor(b, enc, [1, 0, -1, 1, 0, -1, 1, 0, -1]) }];
  return b.build({
    ...(enc !== 'float' ? { extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'] } : {}),
    meshes: [{ primitives: [primitive], ...(morph ? { weights: [weight] } : {}) }],
    nodes: [{ mesh: 0 }],
  });
}

function angleDeg(a: ArrayLike<number>, b: readonly number[]): number {
  const dot = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const la = Math.hypot(a[0], a[1], a[2]);
  const lb = Math.hypot(b[0], b[1], b[2]);
  return (Math.acos(Math.min(1, Math.max(-1, dot / (la * lb)))) * 180) / Math.PI;
}

function expectNormals(cloud: PointCloud, reference: readonly number[]): void {
  expect(availableModes(cloud)).toContain('normal');
  const n = cloud.normals!;
  expect(n.length).toBe(9);
  for (let i = 0; i < 3; i++) expect(angleDeg(n.subarray(i * 3, i * 3 + 3), reference)).toBeLessThan(0.1);
}

describe('quantized glTF normals', () => {
  for (const enc of ENCODINGS) {
    it(`${enc}: a +X normal without a morph`, async () => {
      expectNormals(await loadGltf(normalsGltf(enc), 'gltf', 'n.gltf'), [1, 0, 0]);
    });

    for (const [weight, reference] of [[0, [0, 0, 1]], [0.5, [Math.SQRT1_2, 0, Math.SQRT1_2]], [1, [1, 0, 0]]] as const) {
      it(`${enc}: a morphed normal at weight ${weight}`, async () => {
        expectNormals(await loadGltf(normalsGltf(enc, weight), 'gltf', 'n.gltf'), reference);
      });
    }
  }

  it('an oblique 8-bit normal off unit length by its quantization is kept', async () => {
    // (90, 0, 90) / 127 has length 1.0022.
    const b = new GltfBuilder();
    const position = b.add({ values: POSITIONS, componentType: 5126, type: 'VEC3' });
    const normal = b.add({ values: [90, 0, 90, 90, 0, 90, 90, 0, 90], componentType: 5120, type: 'VEC3', normalized: true });
    const cloud = await loadGltf(b.build({
      extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'],
      meshes: [{ primitives: [{ attributes: { POSITION: position, NORMAL: normal }, mode: 0 }] }],
      nodes: [{ mesh: 0 }],
    }), 'gltf', 'n.gltf');
    expectNormals(cloud, [1, 0, 1]);
  });
});
