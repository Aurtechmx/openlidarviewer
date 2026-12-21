/**
 * A glTF that places its mesh with EXT_mesh_gpu_instancing is refused before
 * any points are made. The viewer does not apply instance transforms, so
 * opening it would show one copy at the node with every instance missing.
 */
import { describe, expect, it } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { gltfFile, globalPoints } from './helpers/meshFileBytes';
import { floatPoints } from './helpers/meshoptGlb';

const TRIANGLE = [0.125, 0, 0, 1.125, 0, 0, 0.125, 1, 0];

/** Two instances of the triangle, at x + 10 and x + 20. */
function instanced(required: boolean): ArrayBuffer {
  return gltfFile(
    {
      positions: TRIANGLE,
      nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 1 } } } }],
      extraAccessors: [{ values: [10, 0, 0, 20, 0, 0], type: 'VEC3' }],
      extensionsUsed: ['EXT_mesh_gpu_instancing'],
      ...(required ? { extensionsRequired: ['EXT_mesh_gpu_instancing'] } : {}),
    },
    'glb',
  );
}

describe('glTF GPU instancing', () => {
  it('refuses a file that requires EXT_mesh_gpu_instancing, with what to do instead', async () => {
    await expect(loadGltf(instanced(true), 'glb')).rejects.toMatchObject({
      message: expect.stringMatching(/EXT_mesh_gpu_instancing.*expanded to separate mesh nodes/),
      userFacing: true,
    });
  });

  it('refuses a file that uses instancing without requiring it, rather than open one copy at the node', async () => {
    await expect(loadGltf(instanced(false), 'glb')).rejects.toThrow(/EXT_mesh_gpu_instancing/);
  });

  it('opens two ordinary translated nodes at their places', async () => {
    const file = gltfFile(
      { positions: TRIANGLE, nodes: [{ mesh: 0, translation: [10, 0, 0] }, { mesh: 0, translation: [20, 0, 0] }], scenes: [{ nodes: [0, 1] }] },
      'glb',
    );
    const pts = globalPoints(await loadGltf(file, 'glb'));
    expect(pts).toHaveLength(6);
    expect(pts[0][0]).toBeCloseTo(10.125, 5);
    expect(pts[3][0]).toBeCloseTo(20.125, 5);
  });

  it('refuses instancing in a meshopt-compressed file too', async () => {
    const { file, rest } = await floatPoints(new Float32Array(TRIANGLE));
    const bytes = file.build({ ...rest, nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION: 0 } } } }] });
    await expect(loadGltf(bytes, 'glb')).rejects.toThrow(/EXT_mesh_gpu_instancing/);
  });
});
