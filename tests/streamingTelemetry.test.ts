import { describe, expect, it, vi } from 'vitest';
import { hasResidentAtDepth, recordBenchmarkTick, type BenchmarkTick } from '../src/app/streamingTelemetry';
import type { StreamingBenchmark } from '../src/render/streaming/streamingBenchmark';

const node = (state: string, depth: number) => ({ state, record: { key: { depth } } });
const octree = (...nodes: ReturnType<typeof node>[]) => ({ nodes: () => nodes });

describe('hasResidentAtDepth', () => {
  it('needs a resident node at or below the depth', () => {
    const cloud = { octree: octree(node('resident', 0), node('loading', 3), node('resident', 1)) };
    expect(hasResidentAtDepth(cloud, 1)).toBe(true);
    expect(hasResidentAtDepth(cloud, 2)).toBe(false);
  });
});

describe('recordBenchmarkTick', () => {
  const bench = () => ({
    recordCacheSnapshot: vi.fn(),
    recordResident: vi.fn(),
    recordResidentBytes: vi.fn(),
    recordCoarseStable: vi.fn(),
  });
  const tick = (maxDepth: number, nodes: ReturnType<typeof node>[], counts: { resident: number; loading: number; queued: number }, coarseStableFired = false) => ({
    cloud: { residentPointCount: 10, octree: octree(...nodes), maxDepth: () => maxDepth },
    scheduler: { cacheStats: () => ({ hits: 1, misses: 2, evictions: 3 }), pointBudget: 100 },
    counts,
    uploadedAttributes: { classification: false, intensity: false },
    coarseStableFired,
  }) as unknown as BenchmarkTick;

  it('records the cache and residency snapshot every tick', () => {
    const b = bench();
    recordBenchmarkTick(b as unknown as StreamingBenchmark, tick(0, [], { resident: 0, loading: 0, queued: 0 }));
    expect(b.recordCacheSnapshot).toHaveBeenCalledWith({ hits: 1, misses: 2, evictions: 3 });
    expect(b.recordResident).toHaveBeenCalledWith(10, 100);
    expect(b.recordResidentBytes).toHaveBeenCalledTimes(1);
  });

  it('marks coarse stable once the settled set reaches depth 2', () => {
    const b = bench();
    const settled = { resident: 3, loading: 0, queued: 0 };
    expect(recordBenchmarkTick(b as unknown as StreamingBenchmark, tick(5, [node('resident', 1)], settled))).toBe(false);
    expect(recordBenchmarkTick(b as unknown as StreamingBenchmark, tick(5, [node('resident', 2)], settled))).toBe(true);
    expect(b.recordCoarseStable).toHaveBeenCalledTimes(1);
    expect(recordBenchmarkTick(b as unknown as StreamingBenchmark, tick(5, [node('resident', 2)], settled, true))).toBe(true);
    expect(b.recordCoarseStable).toHaveBeenCalledTimes(1);
  });

  it('caps the depth at the hierarchy a small dataset exposes, and waits while nodes still load', () => {
    const b = bench();
    expect(recordBenchmarkTick(b as unknown as StreamingBenchmark, tick(1, [node('resident', 1)], { resident: 1, loading: 1, queued: 0 }))).toBe(false);
    expect(recordBenchmarkTick(b as unknown as StreamingBenchmark, tick(1, [node('resident', 1)], { resident: 1, loading: 0, queued: 0 }))).toBe(true);
  });
});
