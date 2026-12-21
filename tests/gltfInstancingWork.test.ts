/**
 * Work done for a primitive that emits no vertices, under a node with many GPU
 * instances. The vertex limit does not bound such a primitive, so its cost may
 * not grow with the instance count. Counted in placed matrices, not in time.
 */
import { expect, it, vi } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import * as instancing from '../src/io/gltfInstancing';
import { GltfBuilder } from './helpers/gltfBuild';
import { globalPoints } from './helpers/meshFileBytes';

vi.mock('../src/io/gltfInstancing', { spy: true });

it('places no instance of a primitive that emits no vertices', async () => {
  const b = new GltfBuilder();
  const POSITION = b.add({ values: [1, 0, 0], componentType: 5126, type: 'VEC3' });
  const NORMAL = b.add({ values: [0, 0, 1], componentType: 5126, type: 'VEC3' });
  const TRANSLATION = b.add({ values: [10, 0, 0, 20, 0, 0, 30, 0, 0], componentType: 5126, type: 'VEC3' });
  const attributes = { POSITION, NORMAL };
  // A line loop with one vertex draws no line.
  const empty = Array.from({ length: 5 }, () => ({ attributes, mode: 2 }));
  const file = b.build({
    meshes: [{ primitives: [...empty, { attributes, mode: 0 }, ...empty] }],
    nodes: [{ mesh: 0, extensions: { EXT_mesh_gpu_instancing: { attributes: { TRANSLATION } } } }],
  });
  const cloud = await loadGltf(file, 'gltf');
  expect(globalPoints(cloud)).toEqual([[11, 0, 0], [21, 0, 0], [31, 0, 0]]);
  expect([...cloud.normals!]).toEqual([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  // Three instances of the one primitive with a vertex, once for normals and once for positions.
  expect(vi.mocked(instancing.instanceMatrix)).toHaveBeenCalledTimes(6);
});
