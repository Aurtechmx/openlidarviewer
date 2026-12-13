/**
 * Which glTF scene becomes points. An empty selected scene is refused rather
 * than falling back to walking every node, which would open the triangle of
 * an alternate scene in its place. A file with no scene keeps the node walk.
 */
import { describe, expect, it } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { gltfFile, globalPoints } from './helpers/meshFileBytes';

const TRIANGLE = [0.125, 0, 0, 1.125, 0, 0, 0.125, 1, 0];

describe('glTF scene selection', () => {
  for (const container of ['gltf', 'glb'] as const) {
    it(`refuses an empty selected scene instead of opening another scene (${container})`, async () => {
      const file = gltfFile({ positions: TRIANGLE, scenes: [{}, { nodes: [0] }], scene: 0 }, container);
      await expect(loadGltf(file, container)).rejects.toMatchObject({
        message: expect.stringContaining('selected glTF scene is empty'),
        userFacing: true,
      });
    });

    it(`opens the triangle when the populated scene 1 is selected (${container})`, async () => {
      const file = gltfFile({ positions: TRIANGLE, scenes: [{}, { nodes: [0] }], scene: 1 }, container);
      const cloud = await loadGltf(file, container);
      expect(cloud.pointCount).toBe(3);
      expect(globalPoints(cloud)[0][0]).toBeCloseTo(0.125, 6);
    });
  }

  it('refuses scenes[0] when the file names no scene and that scene is empty', async () => {
    const file = gltfFile({ positions: TRIANGLE, scenes: [{ nodes: [] }, { nodes: [0] }], scene: null }, 'gltf');
    await expect(loadGltf(file, 'gltf')).rejects.toThrow(/selected glTF scene is empty/);
  });

  it('still walks every node when the file has no scene at all', async () => {
    const file = gltfFile({ positions: TRIANGLE, scenes: null, scene: null }, 'gltf');
    const cloud = await loadGltf(file, 'gltf');
    expect(cloud.pointCount).toBe(3);
  });
});
