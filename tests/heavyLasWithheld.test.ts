/**
 * heavyLasWithheld.test.ts: a LAS or LAZ streamed from its index on disk keeps
 * the classification flags of its points, so the tools leave Withheld points
 * out as they do for the same file loaded whole. An index written before the
 * flags were stored is not reused, and it gives its space back first.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeLas14 } from '../src/convert/writeLas';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { parseLasHeader } from '../src/io/lasHeader';
import { parseBuffer } from '../src/io/parseBuffer';
import {
  CACHE_MAP_FILE,
  cacheGeneration,
  parseCacheMap,
  serializeCacheMap,
  upsertEntry,
  type OocCacheMap,
} from '../src/io/heavy/oocCacheMap';
import { storeLockName, type LockManagerLike } from '../src/io/heavy/oocStoreLiveness';
import { OlvTileSource } from '../src/io/heavy/OlvTileSource';
import { readOpfsText, writeOpfsText } from '../src/io/heavy/opfsSpillStore';
import { buildPreviewSample } from '../src/io/heavy/previewSampler';
import { TileChunkDecoder } from '../src/io/heavy/tileChunkDecoder';
import { decodeTile, readTileRecord } from '../src/io/heavy/tileRecord';
import { buildTileStoreFromLas, buildTileStoreFromLaz, type BuiltTileStore } from '../src/io/heavy/tileStoreBuilder';
import { openLocalHeavyLas } from '../src/app/openLocalHeavyLas';
import { samplePolygonVolume } from '../src/render/measure/polygonVolumeSample';
import type { Vec3 } from '../src/render/navMath';
import { sampleStridedTerrain } from '../src/render/terrainStreamSample';
import { WITHHELD_FLAG } from './helpers/withheldPlaneLas';
import { fakeOpfs } from './support/fakeOpfs';
import { lasBytes, makeDeps, makeEnv, spyFile } from './support/heavyLasFakes';
import { memorySpill } from './support/tileStoreFile';

const SIDE = 100;
const EAST = 400_000;
const NORTH = 5_200_000;
const GROUND = 50;
const UP: Vec3 = [0, 0, 1];

/** A flat ground at 50 m with every twentieth point a Withheld one 10 m above it. */
function groundWithSpikes(side = SIDE): ArrayBuffer {
  const n = side * side;
  const g = {
    count: n,
    x: new Float64Array(n),
    y: new Float64Array(n),
    z: new Float64Array(n).fill(GROUND),
    classification: new Uint8Array(n).fill(2),
    classificationFlags: new Uint8Array(n),
  } satisfies GlobalPoints;
  for (let i = 0; i < n; i++) {
    g.x[i] = EAST + (i % side) * 0.5;
    g.y[i] = NORTH + Math.floor(i / side) * 0.5;
    if (i % 20 !== 7) continue;
    g.z[i] += 10;
    g.classificationFlags[i] = WITHHELD_FLAG;
  }
  const bytes = writeLas14(g);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function fixture(name: string): ArrayBuffer {
  const b = readFileSync(resolve(__dirname, 'fixtures', name));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

interface Node {
  readonly key: string;
  readonly pos: Float32Array;
  readonly cls?: Uint8Array;
  readonly flags?: Uint8Array;
}

/** Every node of a built store, decoded as the streaming scheduler decodes it. */
async function nodesOf(built: BuiltTileStore): Promise<{ nodes: Node[]; origin: readonly number[] }> {
  const source = new OlvTileSource({ id: 'disk', name: 'disk.las', store: built.reader, tiles: built.tiles });
  const decoder = new TileChunkDecoder(built.reader.schema, built.reader.recordBytes);
  const nodes: Node[] = [];
  for (const { record } of source.octree.nodes()) {
    if (record.pointCount === 0) continue;
    const c = await decoder.decode(await source.readNodeChunk(record), source.decodeMeta(record));
    nodes.push({ key: String(nodes.length).padStart(4, '0'), pos: c.positions, cls: c.classification, flags: c.classificationFlags });
  }
  return { nodes, origin: source.renderOrigin };
}

/** `x y z flags` of every point in world coordinates, sorted, so two orders compare. */
function flagged(nodes: readonly Node[], origin: readonly number[]): string[] {
  const out: string[] = [];
  for (const { pos, flags } of nodes) {
    for (let i = 0; i < pos.length / 3; i++) {
      const at = [0, 1, 2].map((a) => (pos[i * 3 + a] + origin[a]).toFixed(2)).join(' ');
      out.push(`${at} ${flags ? flags[i] : 'none'}`);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function volumeOver(nodes: readonly Node[], origin: readonly number[]) {
  const ring = [[5, 5], [45, 5], [45, 45], [5, 45]].map(
    ([x, y]): Vec3 => [EAST + x - origin[0], NORTH + y - origin[1], GROUND - origin[2]],
  );
  const total = nodes.reduce((n, b) => n + b.pos.length, 0);
  return samplePolygonVolume(nodes, total, ring, GROUND - origin[2], UP).withheld;
}

function highest(positions: Float32Array, origin: readonly number[]): number {
  let top = -Infinity;
  for (let i = 2; i < positions.length; i += 3) top = Math.max(top, positions[i] + origin[2]);
  return top;
}

describe('Withheld points of a LAS or LAZ streamed from disk', () => {
  it('are left out of a volume and of terrain, as for the file loaded whole', async () => {
    const buffer = groundWithSpikes();
    const { cloud } = await parseBuffer(buffer.slice(0), 'las', 'whole.las');
    const whole: Node[] = [{ key: '0', pos: cloud.positions, cls: cloud.classification, flags: cloud.classificationFlags }];
    const { nodes, origin } = await nodesOf(
      await buildTileStoreFromLas(new ArrayBufferRangeSource(buffer), memorySpill(), { pointsPerLeaf: 3000 }),
    );
    expect(nodes.length).toBeGreaterThan(1);

    const loaded = volumeOver(whole, cloud.origin);
    expect(loaded).toEqual({ source: 6400, excluded: 320, analysed: 6080 });
    expect(volumeOver(nodes, origin)).toEqual(loaded);

    const n = SIDE * SIDE;
    const terrain = sampleStridedTerrain([], nodes, n, 300_000, true);
    expect(terrain?.withheldExcluded).toBe(true);
    expect(terrain?.withheldExcludedCount).toBe(n / 20);
    expect(highest(terrain!.positions, origin)).toBeCloseTo(GROUND, 3);
  });

  it.each(['las', 'laz'] as const)('keep every flag of the %s fixture with its own point', async (kind) => {
    const buffer = fixture(`withheld-flags.${kind}`);
    const { cloud } = await parseBuffer(buffer.slice(0), kind, `withheld-flags.${kind}`);
    const build = kind === 'las' ? buildTileStoreFromLas : buildTileStoreFromLaz;
    const { nodes, origin } = await nodesOf(await build(new ArrayBufferRangeSource(buffer), memorySpill(), { pointsPerLeaf: 4 }));
    const whole = flagged([{ key: '0', pos: cloud.positions, flags: cloud.classificationFlags }], cloud.origin);
    expect(whole.filter((p) => (Number(p.split(' ')[3]) & WITHHELD_FLAG) !== 0)).toHaveLength(3);
    expect(flagged(nodes, origin)).toEqual(whole);
  });

  it('are marked in the sample shown while the index is built', async () => {
    const buffer = groundWithSpikes(300);
    const { offsetToPointData } = parseLasHeader(buffer.slice(0));
    const sample = await buildPreviewSample(new ArrayBufferRangeSource(buffer), { format: 'las', offsetToPointData }, { targetPoints: 20_000 });
    const { records, schema, recordBytes } = sample!;
    const tile = decodeTile(records, schema, recordBytes);
    const heights = [...tile.positions].filter((_, i) => i % 3 === 2);
    const low = Math.min(...heights);
    const spikes = heights.map((z) => (z > low + 5 ? WITHHELD_FLAG : 0));
    expect(spikes.filter((f) => f !== 0).length).toBeGreaterThan(500);
    expect([...tile.classificationFlags]).toEqual(spikes);

    // The one-record reader splits the shared byte the same way.
    const view = new DataView(records.buffer, records.byteOffset, records.byteLength);
    const one = spikes.map((_, i) => readTileRecord(view, i * recordBytes, schema));
    expect(one.map((p) => p.classificationFlags)).toEqual(spikes);
    expect(one.map((p) => p.returnNumber)).toEqual([...tile.returnNumber]);
  });
});

/** Web Locks over a set of names another tab holds. */
function locksHeld(elsewhere: ReadonlySet<string>): LockManagerLike {
  return {
    request: (name, options, run) =>
      Promise.resolve(run(options.mode === 'exclusive' && elsewhere.has(name) ? null : { name })),
    query: () => Promise.resolve({ held: [...elsewhere].map((name) => ({ name })) }),
  };
}

describe('an index written before the flags were stored', () => {
  afterEach(() => vi.unstubAllGlobals());

  const BEFORE = 't2.f1.m2.i1';

  /** Open a file, date its index back to generation `was`, then open it again. */
  async function openAgain(held: (storeName: string) => ReadonlySet<string>, locks = true, was = BEFORE) {
    const buffer = lasBytes(60_000);
    const opfs = fakeOpfs({ syncAccess: true, fileMove: true });
    const env = makeEnv(new ArrayBufferRangeSource(buffer), opfs);
    const stores = (): string[] => opfs.topLevel().filter((n) => n.startsWith('ooc-') && n !== CACHE_MAP_FILE);
    const map = async (): Promise<OocCacheMap> => parseCacheMap(await readOpfsText(opfs.root, CACHE_MAP_FILE));
    let builds = 0;
    const atStorageCheck: string[][] = [];
    const counted: typeof env = {
      ...env,
      readStorage: () => {
        atStorageCheck.push(stores());
        return env.readStorage!();
      },
      runIndex: (req) => {
        builds++;
        return env.runIndex!(req);
      },
    };
    const open = () => openLocalHeavyLas(spyFile('same.las', buffer.byteLength), new AbortController().signal, makeDeps().deps, counted);
    vi.stubGlobal('navigator', locks ? { locks: locksHeld(new Set()) } : {});
    expect((await open()).status).toBe('attached');
    const first = (await map()).entries[0];
    await writeOpfsText(opfs.root, CACHE_MAP_FILE, serializeCacheMap({ ...(await map()), entries: [{ ...first, generation: was }] }));
    if (locks) vi.stubGlobal('navigator', { locks: locksHeld(held(first.storeName)) });
    expect((await open()).status).toBe('attached');
    return { old: first.storeName, builds, atStorageCheck, stores: stores(), entries: (await map()).entries, open, map, now: stores, count: () => builds };
  }

  it('is of another generation than the index of today', () => {
    expect(cacheGeneration()).not.toBe(BEFORE);
  });

  it('is built again, and its space is free before the storage check', async () => {
    const r = await openAgain(() => new Set());
    expect(r.builds).toBe(2);
    expect(r.atStorageCheck).toHaveLength(2);
    expect(r.atStorageCheck[1]).toEqual([]);
    expect(r.stores).toHaveLength(1);
    expect(r.stores).not.toContain(r.old);
    expect(r.entries.map((e) => e.generation)).toEqual([cacheGeneration()]);
  });

  it('is built again when it holds no record of the points its source left out', async () => {
    const r = await openAgain(() => new Set(), true, 't3.f1.m2.i1');
    expect(r.builds).toBe(2);
    expect(r.stores).not.toContain(r.old);
    expect(r.entries.map((e) => e.generation)).toEqual([cacheGeneration()]);
  });

  it('stays while another tab reads it', async () => {
    const r = await openAgain((name) => new Set([storeLockName(name)]));
    expect(r.builds).toBe(2);
    expect(r.stores).toContain(r.old);
    expect(r.entries.map((e) => e.generation).sort()).toEqual([BEFORE, cacheGeneration()].sort());
  });

  it('Cancel is answered while another tab holds the list of indexes', async () => {
    const buffer = lasBytes(60_000);
    const opfs = fakeOpfs({ syncAccess: true, fileMove: true });
    const env = makeEnv(new ArrayBufferRangeSource(buffer), opfs);
    const old = { fingerprint: 'other', sourceContentSha256: 'a'.repeat(64), storeName: 'ooc-old', generation: BEFORE, createdAt: 1, lastUsedAt: 1, pointCount: 1, tileBytes: 10 };
    const map = upsertEntry(parseCacheMap(''), old);
    await writeOpfsText(opfs.root, CACHE_MAP_FILE, serializeCacheMap(map));
    expect(parseCacheMap(await readOpfsText(opfs.root, CACHE_MAP_FILE)).entries).toHaveLength(1);
    const free = locksHeld(new Set());
    let asked = (): void => {};
    const waiting = new Promise<void>((done) => { asked = done; });
    vi.stubGlobal('navigator', {
      locks: { ...free, request: (name, options, run) => (name.endsWith('cache-map') ? (asked(), new Promise(() => {})) : free.request(name, options, run)) } as LockManagerLike,
    });
    const cancel = new AbortController();
    const open = openLocalHeavyLas(spyFile('new.las', buffer.byteLength), cancel.signal, makeDeps().deps, env);
    await waiting;
    cancel.abort();
    const late = new Promise<string>((done) => setTimeout(() => done('no answer'), 1000));
    expect(await Promise.race([open.then((r) => r.status), late])).toBe('cancelled');
  });

  it('the file still opens when another tab does not give the list of indexes back', async () => {
    const buffer = lasBytes(60_000);
    const opfs = fakeOpfs({ syncAccess: true, fileMove: true });
    const old = { fingerprint: 'other', sourceContentSha256: 'a'.repeat(64), storeName: 'ooc-old', generation: BEFORE, createdAt: 1, lastUsedAt: 1, pointCount: 1, tileBytes: 10 };
    await writeOpfsText(opfs.root, CACHE_MAP_FILE, serializeCacheMap(upsertEntry(parseCacheMap(''), old)));
    const free = locksHeld(new Set());
    let asked = (): void => {};
    const waiting = new Promise<void>((done) => { asked = done; });
    vi.stubGlobal('navigator', {
      locks: { ...free, request: (name, options, run) => (name.endsWith('cache-map') ? (asked(), new Promise(() => {})) : free.request(name, options, run)) } as LockManagerLike,
    });
    const { deps, viewer } = makeDeps();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      void openLocalHeavyLas(spyFile('new.las', buffer.byteLength), new AbortController().signal, deps, makeEnv(new ArrayBufferRangeSource(buffer), opfs));
      await waiting;
      await vi.advanceTimersByTimeAsync(4_000);
      expect(viewer.attachStreamingCloud).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(viewer.attachStreamingCloud).toHaveBeenCalled(), { timeout: 4_000 });
  });

  it('is removed at the next open of its file once no tab reads it', async () => {
    const r = await openAgain((name) => new Set([storeLockName(name)]));
    expect(r.stores).toContain(r.old);
    vi.stubGlobal('navigator', { locks: locksHeld(new Set()) });
    expect((await r.open()).status).toBe('attached');
    await vi.waitFor(() => expect(r.now()).not.toContain(r.old));
    expect(r.now()).toHaveLength(1);
    expect((await r.map()).entries.map((e) => e.generation)).toEqual([cacheGeneration()]);
    expect(r.count()).toBe(2);
  });

  it('stays where the browser cannot say whether it is in use', async () => {
    const r = await openAgain(() => new Set(), false);
    expect(r.builds).toBe(2);
    expect(r.stores).toContain(r.old);
  });
});
