/**
 * gltfMeshoptCancel.test.ts: an aborted meshopt load stops between streams.
 * The decoder is replaced by a wrapper that aborts the load while the first
 * stream decodes, so the test sees that no later stream is decoded.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { loadGltf } from '../src/io/loadGltf';
import { floatPoints } from './helpers/meshoptGlb';

const hooks = vi.hoisted(() => ({ decoded: 0, onDecode: (): void => {} }));

vi.mock('three/examples/jsm/libs/meshopt_decoder.module.js', async (importOriginal) => {
  const { MeshoptDecoder } = await importOriginal<typeof import('three/examples/jsm/libs/meshopt_decoder.module.js')>();
  const decodeGltfBuffer: typeof MeshoptDecoder.decodeGltfBuffer = (...args) => {
    MeshoptDecoder.decodeGltfBuffer(...args);
    hooks.decoded++;
    hooks.onDecode();
  };
  return { MeshoptDecoder: { ...MeshoptDecoder, decodeGltfBuffer } };
});

afterEach(() => { hooks.decoded = 0; hooks.onDecode = () => {}; });

const POINTS = new Float32Array([0, 0, 0, 1, 2, 3, 4, 5, 6]);

async function threeStreams(): Promise<ArrayBuffer> {
  const { file, rest } = await floatPoints(POINTS);
  file.view({ stored: POINTS, count: 3, stride: 12 });
  file.view({ stored: POINTS, count: 3, stride: 12 });
  return file.build(rest);
}

describe('aborting a meshopt load', () => {
  test('without an abort every stream is decoded', async () => {
    const cloud = await loadGltf(await threeStreams(), 'glb', 'x', { signal: new AbortController().signal });
    expect(cloud.pointCount).toBe(3);
    expect(hooks.decoded).toBe(3);
  });

  test('a signal aborted before the load decodes nothing', async () => {
    const reason = new Error('stopped by the user');
    await expect(loadGltf(await threeStreams(), 'glb', 'x', { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(hooks.decoded).toBe(0);
  });

  test('an abort during the first stream stops before the second', async () => {
    const controller = new AbortController();
    const reason = new Error('stopped by the user');
    hooks.onDecode = () => controller.abort(reason);
    await expect(loadGltf(await threeStreams(), 'glb', 'x', { signal: controller.signal })).rejects.toBe(reason);
    expect(hooks.decoded).toBe(1);
  });

  test('an abort that waits in the event queue is seen before the next stream', async () => {
    const controller = new AbortController();
    hooks.onDecode = () => { if (hooks.decoded === 1) setTimeout(() => controller.abort(), 0); };
    await expect(loadGltf(await threeStreams(), 'glb', 'x', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(hooks.decoded).toBe(1);
  });
});
