/**
 * KHR_mesh_quantization lets a mesh store POSITION as integers. A normalized
 * integer accessor stands for value / type maximum (glTF 2.0, 3.11), and the
 * node's transform then scales it back to the model's size. The loader read
 * the raw integers, so such a mesh opened 32,767 times too large.
 */
import { describe, expect, it } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { globalPoints } from './helpers/meshFileBytes';

/** One triangle with SHORT positions, under a node that scales by 10. */
function quantizedGltf(normalized: boolean): ArrayBuffer {
  const pos = new Int16Array([0, 0, 0, 32767, 0, 0, 0, 16384, -32767]);
  const bytes = new Uint8Array(20);
  bytes.set(new Uint8Array(pos.buffer));
  const doc = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_mesh_quantization'],
    extensionsRequired: ['KHR_mesh_quantization'],
    buffers: [{ byteLength: 20, uri: `data:application/octet-stream;base64,${Buffer.from(bytes).toString('base64')}` }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 18 }],
    accessors: [{
      bufferView: 0, componentType: 5122, count: 3, type: 'VEC3', normalized,
      min: [0, 0, -32767], max: [32767, 16384, 0],
    }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }],
    nodes: [{ mesh: 0, scale: [10, 10, 10] }],
    scenes: [{ nodes: [0] }],
    scene: 0,
  };
  return new TextEncoder().encode(JSON.stringify(doc)).buffer as ArrayBuffer;
}

describe('quantized glTF positions', () => {
  it('normalized SHORT positions are decoded before the node transform', async () => {
    const pts = globalPoints(await loadGltf(quantizedGltf(true), 'gltf', 'q.gltf'));
    const expected = [[0, 0, 0], [10, 0, 0], [0, 10 * 16384 / 32767, -10]];
    expect(pts.length).toBe(3);
    pts.forEach((p, i) => p.forEach((v, k) => expect(v).toBeCloseTo(expected[i][k], 6)));
  });

  it('plain integer positions are read as stored', async () => {
    const pts = globalPoints(await loadGltf(quantizedGltf(false), 'gltf', 'q.gltf'));
    const expected = [[0, 0, 0], [327670, 0, 0], [0, 163840, -327670]];
    pts.forEach((p, i) => p.forEach((v, k) => expect(v).toBeCloseTo(expected[i][k], 6)));
  });
});
