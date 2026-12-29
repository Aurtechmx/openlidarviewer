/**
 * terrainCoreCachePersistence.test.ts
 *
 * The in-memory core cache consults the persistent tier on a miss and hands
 * a computed core to it afterwards, without ever delaying the result: the
 * caller has its core before the tier is asked to write. A tier that throws
 * is a miss, and a restored core is reported as such. The tier is a pair of
 * spies, except for the last case, which drives the real OPFS-backed store
 * over a fake directory to check that a refused restore is named.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  getOrComputeCoreAsync,
  clearTerrainCoreCache,
  setTerrainCorePersistence,
  lastTerrainCoreSource,
  lastTerrainCorePersistenceMiss,
} from '../src/terrain/contour/terrainCoreCache';
import { fakeOpfsDir } from './support/fakeOpfs';
import { createTerrainCoreStore, TERRAIN_CORE_STORE_DIR } from '../src/terrain/contour/terrainCoreStore';
import { computeTerrainCore } from '../src/terrain/contour/analyseContours';
import { smallCloud, SMALL_PARAMS } from './terrainCorePayload.test';
import type { TerrainCore, TerrainCoreParams } from '../src/terrain/contour/analyseContours';

const PARAMS: TerrainCoreParams = { cellSizeM: 2, crs: 'EPSG:32610' };
const fakeCore = (tag: string) => ({ tag } as unknown as TerrainCore);
const cloud = (seed: number) => Float32Array.from({ length: 30 }, (_, i) => i + seed);

afterEach(() => {
  setTerrainCorePersistence(null);
  clearTerrainCoreCache();
});

describe('terrain core cache with a persistent tier', () => {
  it.each(['resolved', 'rejected'])('keeps a newer same-key job when the cleared job %s', async (end) => {
    const positions = cloud(91);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const old = getOrComputeCoreAsync(positions, PARAMS, async () => {
      await gate;
      if (end === 'rejected') throw new Error('old job aborted');
      return fakeCore('old');
    });
    clearTerrainCoreCache();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const fresh = getOrComputeCoreAsync(positions, PARAMS, async () => {
      await pending;
      return fakeCore('fresh');
    });
    release();
    if (end === 'rejected') await expect(old).rejects.toThrow('old job aborted');
    else await old;
    const duplicate = vi.fn(async () => fakeCore('duplicate'));
    const joined = getOrComputeCoreAsync(positions, PARAMS, duplicate);
    finish();
    expect(await joined).toBe(await fresh);
    expect(duplicate).not.toHaveBeenCalled();
  });

  it('starts again for a caller whose shared job is cancelled after it joined', async () => {
    const positions = cloud(94);
    const first = new AbortController();
    let stop!: (err: Error) => void;
    const old = getOrComputeCoreAsync(positions, PARAMS, () => new Promise((_, reject) => { stop = reject; }), first.signal);
    const joined = getOrComputeCoreAsync(positions, PARAMS, async () => fakeCore('own'), new AbortController().signal);
    await Promise.resolve();
    first.abort();
    stop(new DOMException('aborted', 'AbortError'));
    await expect(old).rejects.toThrow('aborted');
    expect(await joined).toEqual(fakeCore('own'));
  });

  it('passes on the error of a shared job that failed without being cancelled', async () => {
    const positions = cloud(95);
    const compute = vi.fn(async () => { throw new Error('no memory'); });
    const both = [1, 2].map(() => getOrComputeCoreAsync(positions, PARAMS, compute, new AbortController().signal));
    for (const r of await Promise.allSettled(both)) expect(r).toMatchObject({ status: 'rejected', reason: new Error('no memory') });
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it('does not persist a superseded result or publish a late miss', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const persist = vi.fn(async () => true);
    setTerrainCorePersistence({
      lookup: async () => { await gate; return { miss: 'not-found' }; },
      persist,
    });
    const old = getOrComputeCoreAsync(cloud(92), PARAMS, async () => fakeCore('old'));
    clearTerrainCoreCache();
    setTerrainCorePersistence({ lookup: async () => ({ core: fakeCore('fresh') }), persist });
    await getOrComputeCoreAsync(cloud(93), PARAMS, async () => fakeCore('unused'));
    release();
    expect(await old).toEqual(fakeCore('old'));
    await new Promise((r) => setTimeout(r, 0));
    expect(persist).not.toHaveBeenCalled();
    expect(lastTerrainCoreSource()).toBe('restored');
    expect(lastTerrainCorePersistenceMiss()).toBeNull();
  });

  it('restores from the tier instead of computing', async () => {
    const lookup = vi.fn(async () => ({ core: fakeCore('restored') }));
    const persist = vi.fn(async () => true);
    setTerrainCorePersistence({ lookup, persist });
    const compute = vi.fn(async () => fakeCore('computed'));
    const core = await getOrComputeCoreAsync(cloud(1), PARAMS, compute);
    expect((core as unknown as { tag: string }).tag).toBe('restored');
    expect(compute).not.toHaveBeenCalled();
    expect(lastTerrainCoreSource()).toBe('restored');
    await new Promise((r) => setTimeout(r, 0));
    expect(persist).not.toHaveBeenCalled();
  });

  it('computes on a tier miss and persists after the result is out', async () => {
    let persistedAt = -1;
    let returnedAt = -1;
    let tick = 0;
    const persist = vi.fn(async (_p: Float32Array, _q: TerrainCoreParams, _c: TerrainCore, ms: number) => {
      persistedAt = ++tick;
      expect(ms).toBeGreaterThanOrEqual(0);
      return true;
    });
    setTerrainCorePersistence({ lookup: async () => ({ miss: 'not-found' }), persist });
    const core = await getOrComputeCoreAsync(cloud(2), PARAMS, async () => fakeCore('computed'));
    returnedAt = ++tick;
    expect((core as unknown as { tag: string }).tag).toBe('computed');
    expect(lastTerrainCoreSource()).toBe('computed');
    await new Promise((r) => setTimeout(r, 0));
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persistedAt).toBeGreaterThan(returnedAt);
  });

  it('a throwing tier is a miss, and a memory hit never asks the tier', async () => {
    const lookup = vi.fn(async () => { throw new Error('opfs down'); });
    setTerrainCorePersistence({ lookup, persist: async () => false });
    const compute = vi.fn(async () => fakeCore('computed'));
    await getOrComputeCoreAsync(cloud(3), PARAMS, compute);
    expect(compute).toHaveBeenCalledTimes(1);
    await getOrComputeCoreAsync(cloud(3), PARAMS, compute);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lastTerrainCoreSource()).toBe('memory');
  });

  it('a rejected compute is not persisted', async () => {
    const persist = vi.fn(async () => true);
    setTerrainCorePersistence({ lookup: async () => ({ miss: 'not-found' }), persist });
    await expect(getOrComputeCoreAsync(cloud(4), PARAMS, async () => { throw new Error('aborted'); })).rejects.toThrow('aborted');
    await new Promise((r) => setTimeout(r, 0));
    expect(persist).not.toHaveBeenCalled();
  });

  it('names why a restore did not happen, and clears the name on a hit', async () => {
    setTerrainCorePersistence({ lookup: async () => ({ miss: 'generation-mismatch' }), persist: async () => true });
    await getOrComputeCoreAsync(cloud(5), PARAMS, async () => fakeCore('computed'));
    expect(lastTerrainCorePersistenceMiss()).toBe('generation-mismatch');
    await getOrComputeCoreAsync(cloud(5), PARAMS, async () => fakeCore('computed'));
    expect(lastTerrainCoreSource()).toBe('memory');
    expect(lastTerrainCorePersistenceMiss()).toBeNull();
  });

  it('a corrupt persisted entry recomputes and reads as an integrity failure', async () => {
    const root = fakeOpfsDir();
    const positions = smallCloud();
    const real = computeTerrainCore(positions, SMALL_PARAMS);
    const store = createTerrainCoreStore(root, { generation: 'g1' });
    expect(await store.persist(positions, SMALL_PARAMS, real, 5000)).toBe(true);
    // Flip a byte of the stored payload: the recorded digest no longer holds.
    const dir = await root.getDirectoryHandle(TERRAIN_CORE_STORE_DIR);
    const names: string[] = [];
    for await (const k of dir.keys()) if (k.endsWith('.bin')) names.push(k);
    const bytes = new Uint8Array(await (await (await dir.getFileHandle(names[0])).getFile()).arrayBuffer());
    bytes[bytes.byteLength - 1] ^= 0x01;
    const w = await (await dir.getFileHandle(names[0], { create: true })).createWritable();
    await w.write(bytes);
    await w.close();

    setTerrainCorePersistence(store);
    const compute = vi.fn(async () => fakeCore('recomputed'));
    const core = await getOrComputeCoreAsync(positions, SMALL_PARAMS, compute);
    expect(compute).toHaveBeenCalledTimes(1);
    expect((core as unknown as { tag: string }).tag).toBe('recomputed');
    expect(lastTerrainCoreSource()).toBe('computed');
    expect(lastTerrainCorePersistenceMiss()).toBe('integrity-failure');
  });
});
