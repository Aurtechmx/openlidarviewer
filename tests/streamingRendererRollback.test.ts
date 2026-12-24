/**
 * streamingRendererRollback.test.ts
 *
 * An exception at each step of building a streamed node's mesh leaves the
 * scene, the mesh map and the fades as they were, and the next try draws it.
 */
import { describe, expect, it, vi } from 'vitest';
import { StreamingRenderer } from '../src/render/streaming/StreamingRenderer';
import type { StreamingSource } from '../src/render/streaming/StreamingSource';
import type { StreamingNode } from '../src/render/streaming/StreamingNode';
import type { DecodedChunk } from '../src/io/copc/copcChunkDecode';

const node = {
  record: { id: 'n', depth: 0, spacing: 1, key: { depth: 0, x: 0, y: 0, z: 0 }, bounds: [0, 0, 0, 1, 1, 1] },
} as unknown as StreamingNode;
const chunk = (): DecodedChunk => ({
  pointCount: 2, positions: new Float32Array(6), intensity: new Uint16Array(2), classification: new Uint8Array(2),
});

function setup() {
  const scene = new Set<object>();
  let failing: string | null = null;
  const at = (step: string): void => { if (failing === step) throw new Error(step); };
  const host = {
    buildPointMesh: vi.fn(() => {
      at('build');
      return { mesh: { material: {}, visible: true }, material: {}, colorAttr: { array: new Float32Array(6) }, classAttr: null };
    }),
    addStreamingMesh: vi.fn((mesh: object) => { scene.add(mesh); at('add'); }),
    removeStreamingMesh: vi.fn((mesh: object) => { scene.delete(mesh); }),
    beginNodeDissolve: vi.fn(() => { at('dissolve'); return 0; }),
    endNodeDissolve: vi.fn(),
    setNodeDissolveProgress: vi.fn(),
    requestFrame: vi.fn(() => at('frame')),
  };
  const source = {
    dataBounds: () => [0, 0, 0, 1, 1, 1], octree: { nodes: () => [node] },
  } as unknown as StreamingSource;
  const renderer = new StreamingRenderer(host as never, source, 'rgb', { fadeIn: true });
  return { scene, host, renderer, fail: (step: string | null) => { failing = step; } };
}

describe('a streamed mesh that cannot be finished', () => {
  it.each(['build', 'add', 'dissolve', 'frame'])('is taken back when the %s step throws, and drawn on the next try', (step) => {
    const s = setup();
    s.fail(step);
    expect(() => s.renderer.onNodeReady(node, chunk())).toThrow(step);
    expect(s.scene.size).toBe(0);
    expect(s.renderer.residentMeshCount).toBe(0);
    expect(s.renderer.hasActiveFades()).toBe(false);
    expect(s.host.removeStreamingMesh).toHaveBeenCalledTimes(step === 'build' ? 0 : 1);
    s.fail(null);
    s.renderer.onNodeReady(node, chunk());
    expect(s.scene.size).toBe(1);
    expect(s.renderer.residentMeshCount).toBe(1);
  });

  it('keeps the first error when taking the mesh back throws as well', () => {
    const s = setup();
    s.host.removeStreamingMesh.mockImplementation(() => { throw new Error('remove'); });
    s.fail('add');
    expect(() => s.renderer.onNodeReady(node, chunk())).toThrow('add');
    expect(s.renderer.residentMeshCount).toBe(0);
  });

  it('discards a node at once, without a fade, and ignores one it does not hold', () => {
    const s = setup();
    s.renderer.discardNode(node);
    expect(s.host.removeStreamingMesh).not.toHaveBeenCalled();
    s.renderer.onNodeReady(node, chunk());
    s.renderer.discardNode(node);
    s.renderer.discardNode(node);
    expect(s.host.removeStreamingMesh).toHaveBeenCalledTimes(1);
    expect(s.scene.size).toBe(0);
    expect(s.renderer.residentMeshCount).toBe(0);
  });
});
