/**
 * A quality change keeps the decode ceiling the session was attached with: a
 * PNTS layer holds its own, a COPC or EPT layer the shared one.
 */
import { describe, expect, it } from 'vitest';
import type { ChunkDecoder } from '../src/io/copc/copcChunkDecode';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { PntsChunkDecoder } from '../src/io/tiles3d/pntsDecode';
import { Viewer } from '../src/render/Viewer';
import { sessionBudgets } from '../src/render/streaming/streamingAttach';
import { streamingBudgets } from '../src/render/streaming/streamingBudget';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { StreamingScheduler } from '../src/render/streaming/StreamingScheduler';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';

const other = { decode: () => Promise.reject(new Error('unused')) } as never;

it.each([
  ['PNTS on a phone', () => new PntsChunkDecoder(), true, 1],
  ['PNTS on a desktop', () => new PntsChunkDecoder(), false, 2],
  ['COPC on a phone', () => other, true, 2],
  ['COPC on a desktop', () => other, false, 4],
] as const)('%s keeps its decode ceiling through a quality change', (_name, make, isMobile, ceiling) => {
  const decoder = make();
  const applied: { maxConcurrentDecodes: number }[] = [];
  const session = { decoder, scheduler: { setBudgets: (b: { maxConcurrentDecodes: number }) => applied.push(b) } };
  for (const quality of ['high', 'low', 'balanced'] as const) {
    Viewer.prototype.setStreamingQuality.call({ _streaming: session, _demand: { changed: () => {} } } as never, quality, isMobile);
    expect(applied.at(-1)!.maxConcurrentDecodes).toBe(ceiling);
    expect(applied.at(-1)).toEqual(sessionBudgets(decoder, quality, isMobile));
  }
});

describe('a change of quality while reads are in flight', () => {
  /** Eight visible nodes and a decoder that answers when told to. */
  async function busy(): Promise<{ s: StreamingScheduler; settle: () => Promise<void>; started: () => number }> {
    const nodes = Array.from({ length: 8 }, (_, i) => ({ key: [1, i & 1, (i >> 1) & 1, i >> 2] as [number, number, number, number], pointCount: 10 }));
    const cloud = await StreamingPointCloud.open(new ArrayBufferRangeSource(buildSyntheticCopc({ center: [0, 0, 0], halfsize: 128, nodes }).buffer), 'busy.copc.laz');
    const waiting: Array<() => void> = [];
    let started = 0;
    const decoder: ChunkDecoder = { decode: (_b, m) => new Promise((r) => {
      started++;
      waiting.push(() => r({ pointCount: m.pointCount, positions: new Float32Array(m.pointCount * 3) }));
    }) };
    const s = new StreamingScheduler(cloud, decoder, { onNodeReady: () => {}, onNodeEvicted: () => {} }, streamingBudgets('balanced', false));
    const turn = (): Promise<void> => new Promise((r) => { setTimeout(r, 0); });
    s.update({ viewProjection: [1 / 256, 0, 0, 0, 0, 1 / 256, 0, 0, 0, 0, 1 / 256, 0, 0, 0, 0, 1], cameraPosition: [0, 0, 0] });
    await turn();
    return { s, started: () => started, settle: async () => { waiting.shift()!(); await turn(); } };
  }
  const budget = (maxConcurrentDecodes: number) => ({ ...streamingBudgets('balanced', false), maxConcurrentDecodes });

  it('a read that finishes before the next tick starts no decode past the lower ceiling', async () => {
    const { s, settle, started } = await busy();
    // The first tick of a view allows half of the four slots.
    expect(started()).toBe(2);
    s.setBudgets(budget(1));
    expect(s.stats().effectiveMaxConcurrent).toBe(1);
    await settle();
    expect(started()).toBe(2);
    // The last of the earlier reads frees the one slot.
    await settle();
    expect(started()).toBe(3);
    s.stop();
  });

  it('a higher ceiling waits for the next tick, and an unchanged one refills the slot', async () => {
    const { s, settle, started } = await busy();
    s.setBudgets(budget(6));
    expect(s.stats().effectiveMaxConcurrent).toBe(2);
    s.setBudgets(budget(4));
    await settle();
    expect(started()).toBe(3);
    s.stop();
  });
});
