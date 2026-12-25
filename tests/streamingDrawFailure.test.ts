/**
 * streamingDrawFailure.test.ts
 *
 * Exceptions injected where a decoded tile is handed to the renderer, on the
 * direct commit and on the upload queue: the node, its counters and its mesh go
 * back once, the downloaded bytes stay, tries are bounded, the failure is told
 * apart from a malformed tile, and a retry on request recovers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GpuUploadQueue } from '../src/render/gpuUploadQueue';
import { buildSchedulerCallbacks } from '../src/render/streaming/streamingAttach';
import type { StreamingRenderer } from '../src/render/streaming/StreamingRenderer';
import type { StreamingNode } from '../src/render/streaming/StreamingNode';
import type { DecodedChunk } from '../src/io/copc/copcChunkDecode';
import { failureActionOf, withFailureAction } from '../src/io/loadErrors';
import { AWAY, TILE, drive, openTile, settle } from './helpers/eptDrive';

afterEach(() => vi.restoreAllMocks());

const withExtraByte = (body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(body.length + 1);
  out.set(body);
  return out;
};

/** The direct commit, and the upload queue drained once per tick. */
const PATHS = [
  ['direct', () => ({ options: {}, afterTick: () => {}, pending: () => 0 })],
  ['queued', () => {
    const uploadQueue = new GpuUploadQueue();
    return {
      options: { uploadQueue, datasetId: 'd' },
      afterTick: () => { uploadQueue.process({ budgetMs: 50 }); },
      pending: () => uploadQueue.pendingBytes + uploadQueue.pendingCount,
    };
  }],
] as const;

describe.each(PATHS)('a drawing failure on the %s commit', (_name, path) => {
  it('that happens once is rolled back once and drawn from the bytes already read', async () => {
    const t = await openTile();
    const p = path();
    let calls = 0;
    const store = t.cloud.octree.store;
    const seen: number[] = [];
    const d = drive(t.cloud, t.decoder, {
      onNodeReady: () => {
        calls++;
        seen.push(store.residentPointCount);
        if (calls === 1) throw new Error('no buffer');
      },
    }, p.options, p.afterTick);
    await d.run(250);
    expect(t.cloud.counts()).toMatchObject({ resident: 0, loading: 0, error: 1 });
    expect(store.residentPointCount).toBe(0);
    expect(store.decodedPendingPointCount).toBe(0);
    expect(p.pending()).toBe(0);
    expect(d.scheduler.cacheStats().byteSize).toBe(TILE.bytes);
    expect(d.scheduler.stats().loading).toBe(0);
    await d.run(1_000);
    expect(calls).toBe(2);
    expect(seen).toEqual([TILE.points, TILE.points]);
    expect(t.reads()).toBe(1);
    expect(t.cloud.counts()).toMatchObject({ resident: 1, error: 0 });
    expect(store.residentPointCount).toBe(TILE.points);
    expect(d.scheduler.exhaustedNodeCount).toBe(0);
    expect(d.scheduler.undrawnNodeCount).toBe(0);
  });

  it('that repeats stops after four tries, stays stopped, and recovers on request', async () => {
    const t = await openTile();
    const p = path();
    let calls = 0;
    let broken = true;
    const d = drive(t.cloud, t.decoder, {
      onNodeReady: () => { calls++; if (broken) throw new Error('no buffer'); },
    }, p.options, p.afterTick);
    await d.run(20_000);
    expect(calls).toBe(4);
    expect(t.reads()).toBe(1);
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
    expect(d.scheduler.undrawnNodeCount).toBe(1);
    expect(t.cloud.octree.store.residentPointCount).toBe(0);
    expect(t.cloud.octree.store.get(TILE.id)!.error).toContain('no buffer');
    await d.run(20_000);
    expect(calls).toBe(4);
    broken = false;
    d.scheduler.retryFailed();
    expect(d.scheduler.undrawnNodeCount).toBe(0);
    await d.run(250);
    expect(calls).toBe(5);
    expect(t.reads()).toBe(1);
    expect(t.cloud.octree.store.residentPointCount).toBe(TILE.points);
  });
});

describe('what a failure allows next', () => {
  it('a tile with surplus bytes fails once, and is not a drawing failure', async () => {
    const t = await openTile((_n, body) => withExtraByte(body));
    const onNodeReady = vi.fn();
    const d = drive(t.cloud, t.decoder, { onNodeReady });
    await d.run(20_000);
    expect(t.reads()).toBe(1);
    expect(onNodeReady).not.toHaveBeenCalled();
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
    expect(d.scheduler.undrawnNodeCount).toBe(0);
    expect(d.scheduler.cacheStats().byteSize).toBe(0);
  });

  it('a surplus tile is read again on request', async () => {
    let good = false;
    const t = await openTile((_n, body) => (good ? body : withExtraByte(body)));
    const d = drive(t.cloud, t.decoder);
    await d.run(5_000);
    good = true;
    d.scheduler.retryFailed();
    await d.run(250);
    expect(t.reads()).toBe(2);
    expect(t.cloud.counts().resident).toBe(1);
  });

  it('a decoder that failed with good bytes decodes the cached copy, four times at most', async () => {
    const t = await openTile();
    let decodes = 0;
    const d = drive(t.cloud, {
      decode: () => { decodes++; return Promise.reject(withFailureAction(new Error('worker gone'), 'retry-cached')); },
    });
    await d.run(20_000);
    expect(decodes).toBe(4);
    expect(t.reads()).toBe(1);
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
    expect(d.scheduler.undrawnNodeCount).toBe(0);
  });

  it('an error that states nothing is read again', () => {
    expect(failureActionOf(new Error('x'))).toBe('refetch');
    expect(failureActionOf('x')).toBe('refetch');
    expect(failureActionOf(withFailureAction(new Error('x'), 'terminal'))).toBe('terminal');
  });
});

describe.each(['noteDecodedChannels', 'noteDecodedValidity', 'noteDecodedRgbDepth'] as const)('an exception in %s, before the renderer is called', (step) => {
  it('is a tile that did not load, keeps its bytes and recovers on request', async () => {
    const t = await openTile();
    const onNodeReady = vi.fn();
    const cloud = t.cloud as unknown as Record<string, unknown>;
    cloud[step] = () => { throw new Error('note'); };
    const d = drive(t.cloud, t.decoder, { onNodeReady });
    await d.run(20_000);
    expect(onNodeReady).not.toHaveBeenCalled();
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
    expect(d.scheduler.undrawnNodeCount).toBe(0);
    expect(t.cloud.octree.store.get(TILE.id)!.error).toBe('note');
    expect(t.cloud.octree.store.residentPointCount).toBe(0);
    expect(t.reads()).toBe(1);
    delete cloud[step];
    d.scheduler.retryFailed();
    await d.run(250);
    expect(onNodeReady).toHaveBeenCalledTimes(1);
    expect(t.reads()).toBe(1);
  });
});

it('a request made after a stop has its whole wait before it is cancelled', async () => {
  const signals: AbortSignal[] = [];
  const t = await openTile();
  const d = drive(t.cloud, {
    decode: (_c: ArrayBuffer, _m: unknown, s: AbortSignal) => {
      signals.push(s);
      return new Promise((_r, reject) => s.addEventListener('abort', () => reject(new Error('cancelled'))));
    },
  });
  await d.run(250);
  await d.run(250, AWAY);
  d.scheduler.stop();
  await settle();
  await d.run(5_000, AWAY);
  await d.run(250);
  expect(signals).toHaveLength(2);
  await d.run(1_750, AWAY);
  expect(signals[1].aborted).toBe(false);
  await d.run(750, AWAY);
  expect(signals[1].aborted).toBe(true);
});

describe('an exception after the tile was drawn', () => {
  it('leaves the drawn node resident and its bytes cached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await openTile();
    const onNodeReady = vi.fn();
    const d = drive(t.cloud, t.decoder, {
      onNodeReady,
      onChange: () => { if (onNodeReady.mock.calls.length === 1 && t.cloud.counts().resident === 1) throw new Error('listener'); },
    });
    d.scheduler.update({ viewProjection: [1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1], cameraPosition: [0, 0, 0] });
    await settle();
    expect(t.cloud.counts()).toMatchObject({ resident: 1, error: 0 });
    expect(d.scheduler.cacheStats().byteSize).toBe(TILE.bytes);
    expect(d.scheduler.exhaustedNodeCount).toBe(0);
  });
});

it('an eviction the renderer refuses leaves the books once', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const t = await openTile();
  const onNodeEvicted = vi.fn(() => { throw new Error('evict'); });
  const d = drive(t.cloud, t.decoder, { onNodeEvicted });
  await d.run(250);
  d.scheduler.setBudgets({ pointBudget: 10, maxConcurrentDecodes: 2 });
  await d.run(10_000, AWAY);
  expect(onNodeEvicted).toHaveBeenCalledTimes(1);
  expect(t.cloud.counts().resident).toBe(0);
  expect(t.cloud.octree.store.residentPointCount).toBe(0);
});

it('a node whose decode settings cannot be built holds no decode slot', async () => {
  const t = await openTile();
  const real = t.cloud.decodeMeta.bind(t.cloud);
  let bad = true;
  t.cloud.decodeMeta = (record) => { if (bad) throw new Error('meta'); return real(record); };
  const d = drive(t.cloud, t.decoder);
  await d.run(20_000);
  expect(d.scheduler.stats().loading).toBe(0);
  expect(d.scheduler.exhaustedNodeCount).toBe(1);
  bad = false;
  d.scheduler.retryFailed();
  await d.run(250);
  expect(t.cloud.counts().resident).toBe(1);
});

it('a read that ends after a stop changes nothing for the same node requested again', async () => {
  const waiting: (() => void)[] = [];
  const t = await openTile((_n, body) => new Promise((resolve) => waiting.push(() => resolve(body))));
  const onNodeReady = vi.fn();
  const d = drive(t.cloud, t.decoder, { onNodeReady });
  await d.run(250);
  d.scheduler.stop();
  await d.run(250);
  expect(t.reads()).toBe(2);
  expect(d.scheduler.stats().loading).toBe(1);
  waiting[0]();
  await settle();
  expect(d.scheduler.stats().loading).toBe(1);
  expect(t.cloud.counts()).toMatchObject({ loading: 1, resident: 0, error: 0 });
  waiting[1]();
  await settle();
  expect(onNodeReady).toHaveBeenCalledTimes(1);
  expect(t.cloud.counts()).toMatchObject({ loading: 0, resident: 1 });
});

describe('the attach wiring', () => {
  const node = { record: { id: 'n' } } as unknown as StreamingNode;
  const decoded = { pointCount: 1, positions: new Float32Array(3) } as DecodedChunk;
  const make = (over: Partial<Parameters<typeof buildSchedulerCallbacks>[0]> = {}) => {
    const renderer = { onNodeReady: vi.fn(), onNodeEvicted: vi.fn(), applyReplaceVisibility: vi.fn(), discardNode: vi.fn() };
    const callbacks = buildSchedulerCallbacks({
      renderer: renderer as unknown as StreamingRenderer,
      benchmark: null, nodeClassesHook: () => undefined, nodeReadyHook: () => undefined, geometryChanged: () => {}, ...over,
    });
    return { renderer, callbacks };
  };

  it('removes the mesh when the step after it throws', () => {
    const { renderer, callbacks } = make({ geometryChanged: () => { throw new Error('frame'); } });
    expect(() => callbacks.onNodeReady(node, decoded)).toThrow('frame');
    expect(renderer.discardNode).toHaveBeenCalledExactlyOnceWith(node);
  });

  it('keeps the mesh when the benchmark throws', () => {
    const benchmark = { recordFirstResidentMesh: () => { throw new Error('bench'); } };
    const { renderer, callbacks } = make({ benchmark: benchmark as never });
    expect(() => callbacks.onNodeReady(node, decoded)).not.toThrow();
    expect(renderer.discardNode).not.toHaveBeenCalled();
  });

  it('removes the mesh at once when the fade-out cannot start', () => {
    const { renderer, callbacks } = make();
    renderer.onNodeEvicted.mockImplementation(() => { throw new Error('fade'); });
    expect(() => callbacks.onNodeEvicted(node)).not.toThrow();
    expect(renderer.discardNode).toHaveBeenCalledExactlyOnceWith(node);
  });
});
