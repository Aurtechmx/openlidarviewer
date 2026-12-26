/**
 * streamingRetryMissing.test.ts
 *
 * A streamed tile or hierarchy page that did not load, end to end over fake
 * transports: a short download is read again and not decoded again from the
 * cache, a bad tile stops after its tries, a retry requests what is missing,
 * and a retry on a stopped or closed source does nothing.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EptChunkDecoder } from '../src/io/ept/EptChunkDecoder';
import { parseEptMetadata } from '../src/io/ept/eptDetect';
import type { EptMetadata } from '../src/io/ept/eptTypes';
import { PntsChunkDecoder, type PntsDracoWorker } from '../src/io/tiles3d/pntsDecode';
import { decodePntsDracoInThread } from '../src/io/tiles3d/pnts';
import { expandExternalTilesets } from '../src/io/tiles3d/externalTilesets';
import { parseTileset } from '../src/io/tiles3d/tileset';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { HttpRangeSource } from '../src/io/range/HttpRangeSource';
import { RangeReadError } from '../src/io/range/RangeSource';
import { EptStreamingPointCloud } from '../src/render/streaming/EptStreamingPointCloud';
import { StreamingPointCloud } from '../src/render/streaming/StreamingPointCloud';
import { StreamingScheduler } from '../src/render/streaming/StreamingScheduler';
import type { StreamingSource } from '../src/render/streaming/StreamingSource';
import { TilesetStreamingSource } from '../src/render/streaming/TilesetStreamingSource';
import { streamingViewStatus } from '../src/ui/streamingViewStatus';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { gridPoints, makePnts } from './fixtures/tileset3d';
import { dracoPntsTile, encodePntsDraco } from './helpers/dracoPnts';

const DIR = join(__dirname, 'fixtures', 'ept-tiny');
const WIDE = [1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1e-4, 0, 0, 0, 0, 1];
const AWAY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1e9, 1e9, 1e9, 1];
const own = (b: Uint8Array): ArrayBuffer => new Uint8Array(b).buffer as ArrayBuffer;
const settle = async (): Promise<void> => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

function eptMeta(): EptMetadata {
  const parsed = parseEptMetadata(readFileSync(join(DIR, 'ept.json'), 'utf8'));
  if (!parsed.isEpt) throw new Error('fixture');
  return parsed.metadata;
}

/** The bytes of read number `n` (from 1) of a tile whose whole body is `body`. */
type Serve = (n: number, body: Uint8Array) => Uint8Array;
const shortBy1 = (body: Uint8Array): Uint8Array => body.subarray(0, body.length - 1);

async function eptTile(serve: Serve) {
  let reads = 0;
  const file = (u: string): Buffer => readFileSync(join(DIR, u.replace('https://h.example/e/', '')));
  const cloud = await EptStreamingPointCloud.open(eptMeta(), 'https://h.example/e/', 't', {
    fetchText: async (u: string) => file(u).toString('utf8'),
    fetchBytes: async (u: string) => own(serve(++reads, file(u))),
  });
  return { cloud: cloud as StreamingSource, decoder: new EptChunkDecoder(cloud) as never, reads: () => reads };
}

async function pntsTile(serve: Serve, body = makePnts(gridPoints(4, 5)), decoder = new PntsChunkDecoder()) {
  let reads = 0;
  const cloud = new TilesetStreamingSource('i', 'n', 'https://h.example/tileset.json', {
    fetchTilesetJson: async () => '{}',
    fetchSubtreeBytes: async () => new ArrayBuffer(0),
    fetchTileBytes: async () => own(serve(++reads, body)),
  }, parseTileset(JSON.stringify({
    asset: { version: '1.0' }, geometricError: 100,
    root: { boundingVolume: { box: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10] }, geometricError: 5, refine: 'ADD', content: { uri: 'r.pnts' } },
  }) as never));
  return { cloud: cloud as StreamingSource, decoder: decoder as never, reads: () => reads };
}

function drive(cloud: StreamingSource, decoder: never, onNodeReady: () => void = () => {}) {
  let clock = 0;
  const scheduler = new StreamingScheduler(cloud, decoder, { onNodeReady, onNodeEvicted: () => {} },
    { pointBudget: 1e7, maxConcurrentDecodes: 2, chunkCacheBytes: 1 << 24 }, { now: () => clock });
  const run = async (ms: number, viewProjection = WIDE): Promise<void> => {
    for (const end = clock + ms; clock < end; clock += 250) {
      scheduler.update({ viewProjection, cameraPosition: [0, 0, 0] });
      await settle();
    }
  };
  const status = () => streamingViewStatus(scheduler.diagnostics(), false, cloud.hierarchyPageGaps?.());
  return { scheduler, run, status };
}

describe.each([['EPT', eptTile], ['PNTS', pntsTile]] as const)('a short %s tile', (_name, open) => {
  it('is downloaded again on the next try', async () => {
    const t = await open((n, body) => (n === 1 ? shortBy1(body) : body));
    const d = drive(t.cloud, t.decoder);
    await d.run(2_000);
    expect(t.reads()).toBe(2);
    expect(t.cloud.counts()).toMatchObject({ resident: 1, error: 0 });
    expect(d.scheduler.exhaustedNodeCount).toBe(0);
  });

  it('stops after four downloads when it never arrives whole', async () => {
    const t = await open((_n, body) => shortBy1(body));
    const d = drive(t.cloud, t.decoder);
    await d.run(12_000);
    expect(t.reads()).toBe(4);
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
    expect(d.scheduler.cacheStats().byteSize).toBe(0);
    expect(d.status().state).toBe('incomplete');
  });

  it('loads after a retry, and the status follows', async () => {
    let good = false;
    const t = await open((_n, body) => (good ? body : shortBy1(body)));
    const d = drive(t.cloud, t.decoder);
    await d.run(12_000);
    good = true;
    d.scheduler.retryFailed();
    expect(d.scheduler.exhaustedNodeCount).toBe(0);
    expect(t.cloud.counts().error).toBe(0);
    expect(d.status().headline).toBe('Loading current view…');
    await d.run(500);
    expect(t.reads()).toBe(5);
    expect(d.status().headline).toBe('Current view ready');
  });

  it('has four more tries after a retry, then stops again', async () => {
    const t = await open((_n, body) => shortBy1(body));
    const d = drive(t.cloud, t.decoder);
    await d.run(12_000);
    d.scheduler.retryFailed();
    await d.run(12_000);
    expect(t.reads()).toBe(8);
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
  });

  it('is not requested by a retry after the scheduler stopped', async () => {
    const t = await open((_n, body) => shortBy1(body));
    const d = drive(t.cloud, t.decoder);
    await d.run(12_000);
    d.scheduler.stop();
    d.scheduler.retryFailed();
    await settle();
    expect(d.scheduler.exhaustedNodeCount).toBe(0);
    expect(t.reads()).toBe(4);
  });
});

it('a file that changed on the server is told apart from a tile that did not load', async () => {
  let error: Error = new RangeReadError('resource-changed', 'The file on the server changed.');
  const { cloud } = await copcWithChildPage(() => false);
  let reads = 0;
  (cloud as unknown as { readNodeChunk(): Promise<ArrayBuffer> }).readNodeChunk = async () => { reads++; throw error; };
  const d = drive(cloud, instant as never);
  await d.run(500);
  // One differing answer does not settle it: another read may meet the version that was opened.
  expect([d.scheduler.exhaustedNodeCount, d.scheduler.sourceChanged]).toEqual([0, false]);
  await d.run(12_000);
  expect([d.scheduler.exhaustedNodeCount, d.scheduler.sourceChanged, reads]).toEqual([2, true, 8]);
  error = new Error('network down');
  d.scheduler.retryFailed();
  expect(d.scheduler.sourceChanged).toBe(false);
  await d.run(12_000);
  expect([d.scheduler.exhaustedNodeCount, d.scheduler.sourceChanged]).toEqual([2, false]);
});

describe('a host whose servers name one unchanged file differently', () => {
  const NAMES = {
    'strong ETag': [{ etag: '"a"' }, { etag: '"b"' }],
    'weak ETag': [{ etag: 'W/"a"' }, { etag: 'W/"b"' }],
    'gzip suffix': [{ etag: '"a"' }, { etag: '"a-gzip"' }],
    'modification date': [{ 'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT' }, { 'last-modified': 'Wed, 01 Jan 2025 00:00:07 GMT' }],
  } as const;

  /** A scan opened from server 0. From then on `serverOf` names the server that answers read `n` (from 1) of a byte offset. */
  async function balanced(names: readonly [Record<string, string>, Record<string, string>], serverOf: (n: number) => 0 | 1) {
    const { buffer } = buildSyntheticCopc({
      center: [0, 0, 0], halfsize: 128,
      nodes: [{ key: [0, 0, 0, 0], pointCount: 1000 }, { key: [1, 1, 0, 0], pointCount: 400 }],
    });
    const reads = new Map<number, number>();
    let opened = false;
    const fetchImpl = (async (_url: string, init: RequestInit = {}) => {
      const sent = new Headers(init.headers);
      const [from, to] = (sent.get('range') ?? 'bytes=0-0').slice(6).split('-').map(Number) as [number, number];
      const n = (reads.get(from) ?? 0) + 1;
      if (opened) reads.set(from, n);
      const name = names[opened ? serverOf(n) : 0];
      if (init.method === 'HEAD') return new Response(null, { headers: { 'accept-ranges': 'bytes', 'content-length': String(buffer.byteLength), ...name } });
      const asked = sent.get('if-match');
      if (asked !== null && asked !== name.etag) return new Response(null, { status: 412 });
      return new Response(buffer.slice(from, to + 1), { status: 206, headers: { 'content-range': `bytes ${from}-${to}/${buffer.byteLength}`, ...name } });
    }) as unknown as typeof fetch;
    const cloud = await StreamingPointCloud.open(new HttpRangeSource('https://h.example/p.copc.laz', { fetchImpl }), 'p.copc.laz');
    opened = true;
    return { cloud, reads };
  }

  it.each(Object.entries(NAMES))('%s: a tile loads once the server that was opened answers', async (_what, names) => {
    const { cloud, reads } = await balanced(names, (n) => (n < 3 ? 1 : 0));
    const d = drive(cloud, instant as never);
    await d.run(12_000);
    expect(cloud.counts()).toMatchObject({ resident: 2, error: 0 });
    expect([d.scheduler.exhaustedNodeCount, d.scheduler.sourceChanged, ...reads.values()]).toEqual([0, false, 3, 3]);
  });

  it.each(Object.entries(NAMES))('%s: control, bytes of the other version are never drawn', async (_what, names) => {
    const { cloud, reads } = await balanced(names, () => 1);
    const d = drive(cloud, instant as never);
    await d.run(12_000);
    expect(cloud.counts()).toMatchObject({ resident: 0, error: 2 });
    expect([d.scheduler.exhaustedNodeCount, d.scheduler.sourceChanged, ...reads.values()]).toEqual([2, true, 4, 4]);
  });
});

it('a node the renderer refuses stops after four tries and is counted as missing', async () => {
  const { cloud } = await copcWithChildPage(() => false);
  let decodes = 0;
  let refuse = true;
  const d = drive(cloud, {
    decode: (c: ArrayBuffer, meta: { pointCount: number }) => { decodes++; return instant.decode(c, meta); },
  } as never, () => { if (refuse) throw new Error('refused'); });
  await d.run(12_000);
  expect(decodes).toBe(8);
  expect(d.scheduler.exhaustedNodeCount).toBe(2);
  refuse = false;
  d.scheduler.retryFailed();
  await d.run(500);
  expect(cloud.counts()).toMatchObject({ resident: 2, error: 0 });
  expect(d.scheduler.exhaustedNodeCount).toBe(0);
});

it('a cancelled decode keeps the downloaded bytes', async () => {
  const t = await eptTile((_n, body) => body);
  const real = t.decoder as { decode(c: ArrayBuffer, m: never, s?: AbortSignal): Promise<unknown> };
  let decodes = 0;
  const d = drive(t.cloud, {
    decode: (c: ArrayBuffer, m: never, s?: AbortSignal) => (++decodes === 1
      ? new Promise((_r, reject) => s?.addEventListener('abort', () => reject(new Error('cancelled'))))
      : real.decode(c, m, s)),
  } as never);
  await d.run(250);
  await d.run(5_000, AWAY);
  expect(t.cloud.counts()).toMatchObject({ resident: 0, loading: 0, error: 0 });
  await d.run(500);
  expect(t.cloud.counts().resident).toBe(1);
  expect(t.reads()).toBe(1);
});

/** A COPC whose child page holds one node; `fail` decides each read of the page. */
async function copcWithChildPage(fail: () => boolean) {
  const fixture = buildSyntheticCopc({
    center: [0, 0, 0], halfsize: 128,
    pages: [
      { pageKey: [0, 0, 0, 0], nodes: [{ key: [0, 0, 0, 0], pointCount: 1000 }], childPages: [1] },
      { pageKey: [1, 1, 0, 0], nodes: [{ key: [1, 1, 0, 0], pointCount: 400 }] },
    ],
  });
  const range = new ArrayBufferRangeSource(fixture.buffer);
  const read = range.readRange.bind(range);
  const childAt = fixture.rootHierOffset + fixture.rootHierSize;
  let reads = 0;
  range.readRange = async (offset, length) => {
    if (offset === childAt && length === 32) {
      reads++;
      await settle();
      if (fail()) throw new Error('network down');
    }
    // No signal, like a source that finishes a read it has started.
    return read(offset, length);
  };
  return { cloud: await StreamingPointCloud.open(range, 'p.copc.laz'), reads: () => reads };
}

const instant = {
  decode: async (_c: ArrayBuffer, meta: { pointCount: number }) => ({
    pointCount: meta.pointCount, positions: new Float32Array(meta.pointCount * 3),
  }),
};

describe('a COPC hierarchy page that did not load', () => {
  it('is read again by a retry, and its nodes join the view', async () => {
    let down = true;
    const { cloud } = await copcWithChildPage(() => down);
    const d = drive(cloud, instant as never);
    await d.run(500);
    expect(cloud.hierarchyPageGaps()).toEqual({ missing: 1, retrying: 0 });
    expect(cloud.counts().known).toBe(1);
    expect(d.status()).toMatchObject({ state: 'incomplete', headline: 'Current view may be incomplete: 1 index page could not load' });
    down = false;
    const retry = cloud.retryHierarchyPages();
    expect(cloud.hierarchyPageGaps()).toEqual({ missing: 0, retrying: 1 });
    expect(d.status().state).toBe('settling');
    await retry;
    expect(cloud.hierarchyPageGaps()).toEqual({ missing: 0, retrying: 0 });
    expect(cloud.octree.isComplete).toBe(true);
    expect(cloud.octree.errors).toEqual([]);
    await d.run(500);
    expect(cloud.counts()).toMatchObject({ known: 2, resident: 2 });
    expect(cloud.octree.store.get('0-0-0-0')!.childIds).toEqual(['1-1-0-0']);
    expect(d.status().state).toBe('settled');
  });

  it('stays missing when it fails again, with one read per retry', async () => {
    const { cloud, reads } = await copcWithChildPage(() => true);
    const errors = [...cloud.octree.errors];
    await Promise.all([cloud.retryHierarchyPages(), cloud.retryHierarchyPages()]);
    expect(reads()).toBe(2);
    expect(cloud.hierarchyPageGaps()).toEqual({ missing: 1, retrying: 0 });
    expect(cloud.octree.errors).toEqual(errors);
    expect(cloud.octree.isComplete).toBe(false);
  });

  it('adds nothing once the source is closed', async () => {
    let down = true;
    const { cloud, reads } = await copcWithChildPage(() => down);
    down = false;
    const running = cloud.retryHierarchyPages();
    await cloud.close();
    await running;
    expect(cloud.counts().known).toBe(1);
    await cloud.retryHierarchyPages();
    expect(reads()).toBe(2);
  });
});

it('a COPC page that contradicts the nodes already read stays missing, and the other pages load', async () => {
  const fixture = buildSyntheticCopc({
    center: [0, 0, 0], halfsize: 128,
    pages: [
      { pageKey: [0, 0, 0, 0], nodes: [{ key: [0, 0, 0, 0], pointCount: 1000 }], childPages: [1, 2, 3] },
      { pageKey: [1, 1, 0, 0], nodes: [{ key: [1, 1, 0, 0], pointCount: 400 }], childPages: [4] },
      { pageKey: [1, 0, 1, 0], nodes: [{ key: [0, 0, 0, 0], pointCount: 7 }] },
      { pageKey: [1, 1, 1, 0], nodes: [{ key: [1, 1, 1, 0], pointCount: 300 }] },
      { pageKey: [2, 2, 0, 0], nodes: [{ key: [2, 2, 0, 0], pointCount: 40 }] },
    ],
  });
  const range = new ArrayBufferRangeSource(fixture.buffer);
  const read = range.readRange.bind(range);
  let down = true;
  range.readRange = async (offset, length) => {
    if (down && offset >= fixture.rootHierOffset + fixture.rootHierSize) throw new Error('network down');
    return read(offset, length);
  };
  const cloud = await StreamingPointCloud.open(range, 'p.copc.laz');
  expect(cloud.hierarchyPageGaps().missing).toBe(3);
  down = false;
  for (let retry = 0; retry < 2; retry++) {
    await cloud.retryHierarchyPages();
    expect(cloud.hierarchyPageGaps()).toEqual({ missing: 1, retrying: 0, final: 1 });
    expect([...cloud.octree.store.iterate()].map((n) => n.record.id).sort()).toEqual(['0-0-0-0', '1-1-0-0', '1-1-1-0', '2-2-0-0']);
    expect(cloud.octree.errors.filter((e) => e.includes('HIERARCHY_CONFLICT'))).toHaveLength(1);
    expect(cloud.octree.isComplete).toBe(false);
  }
});

/** An EPT whose root file links to one more, which `serve` answers. */
async function eptWithSubFile(serve: () => Promise<string>) {
  let reads = 0;
  const cloud = await EptStreamingPointCloud.open({ ...eptMeta(), points: 130 }, 'https://h.example/e/', 't', {
    fetchText: async (u: string) => {
      if (u.endsWith('/0-0-0-0.json')) return JSON.stringify({ '0-0-0-0': 100, '1-1-0-0': -1 });
      reads++;
      return serve();
    },
    fetchBytes: async () => new ArrayBuffer(0),
  });
  return { cloud, reads: () => reads };
}

describe('an EPT hierarchy file that did not load', () => {
  const SUB = JSON.stringify({ '1-1-0-0': 30 });

  it.each([
    ['failed', () => Promise.reject(new Error('network down'))],
    ['ended short', () => Promise.resolve(SUB.slice(0, -3))],
  ])('is read again by a retry after it %s', async (_how, bad) => {
    let good = false;
    const { cloud } = await eptWithSubFile(() => (good ? Promise.resolve(SUB) : bad()));
    expect(cloud.hierarchyPageGaps()).toEqual({ missing: 1, retrying: 0 });
    await cloud.retryHierarchyPages();
    expect(cloud.hierarchyPageGaps().missing).toBe(1);
    expect(cloud.octree.errors).toHaveLength(1);
    good = true;
    await cloud.retryHierarchyPages();
    expect(cloud.hierarchyPageGaps()).toEqual({ missing: 0, retrying: 0 });
    expect(cloud.counts().known).toBe(2);
    expect(cloud.octree.isComplete).toBe(true);
  });

  it('adds nothing once the source is closed', async () => {
    let answer: (() => void) | null = null;
    let first = true;
    const { cloud, reads } = await eptWithSubFile(() => {
      if (first) { first = false; return Promise.reject(new Error('network down')); }
      return new Promise((r) => { answer = () => r(SUB); });
    });
    const running = cloud.retryHierarchyPages();
    await cloud.close();
    answer!();
    await running;
    expect(cloud.counts().known).toBe(1);
    await cloud.retryHierarchyPages();
    expect(reads()).toBe(2);
  });
});

it('an EPT file that contradicts the nodes already read stays missing, and the other files load', async () => {
  const files: Record<string, string> = {
    '0-0-0-0': JSON.stringify({ '0-0-0-0': 100, '1-1-0-0': -1, '1-0-1-0': -1 }),
    '1-1-0-0': JSON.stringify({ '1-1-0-0': 30, '0-0-0-0': 5 }),
    '1-0-1-0': JSON.stringify({ '1-0-1-0': 40 }),
  };
  let down = true;
  const cloud = await EptStreamingPointCloud.open({ ...eptMeta(), points: 170 }, 'https://h.example/e/', 't', {
    fetchText: async (u: string) => {
      const id = u.split('/').at(-1)!.replace('.json', '');
      if (down && id !== '0-0-0-0') throw new Error('network down');
      return files[id];
    },
    fetchBytes: async () => new ArrayBuffer(0),
  });
  expect(cloud.hierarchyPageGaps().missing).toBe(2);
  down = false;
  for (let retry = 0; retry < 2; retry++) {
    await cloud.retryHierarchyPages();
    expect(cloud.hierarchyPageGaps()).toEqual({ missing: 1, retrying: 0, final: 1 });
    expect(cloud.octree.errors).toHaveLength(1);
    expect(cloud.octree.store.get('0-0-0-0')!.childIds.slice().sort()).toEqual(['1-0-1-0', '1-1-0-0']);
  }
});

it('a tileset with an external tileset.json that does not load is refused, so no open scan misses one', async () => {
  await expect(expandExternalTilesets({
    asset: { version: '1.0' }, geometricError: 1,
    root: { boundingVolume: { sphere: [0, 0, 0, 1] }, geometricError: 1, content: { uri: 'sub/tileset.json' } },
  }, {
    entryUrl: 'https://h.example/tileset.json',
    fetchTilesetJson: () => Promise.reject(new Error('network down')),
    fetchSubtreeBytes: async () => new ArrayBuffer(0),
  })).rejects.toThrow('network down');
});

describe('a Draco tile that stopped its decode worker', () => {
  /** A tileset of one Draco tile whose first `deaths` workers die on it. */
  async function dracoTile(deaths: number) {
    const positions = Float32Array.from(gridPoints(4, 5).flat());
    const count = positions.length / 3;
    const body = new Uint8Array(dracoPntsTile(await encodePntsDraco({ positions }), count));
    let started = 0;
    const startWorker = (): PntsDracoWorker => {
      const dies = ++started <= deaths;
      let crash: PntsDracoWorker['crash'] = null;
      return {
        get crash() { return crash; },
        decode: async (job) => {
          if (!dies) return decodePntsDracoInThread(job);
          crash = { started: true, tileId: job.tileId ?? null };
          structuredClone(job.buffer, { transfer: [job.buffer as ArrayBuffer] });
          throw new Error('the worker stopped');
        },
        dispose: () => {},
      };
    };
    const t = await pntsTile((_n, b) => b, body, new PntsChunkDecoder({ dracoWorker: startWorker }));
    return { ...drive(t.cloud, t.decoder), cloud: t.cloud, started: () => started };
  }

  it('is counted missing, and loads in a new worker after a retry', async () => {
    const d = await dracoTile(1);
    await d.run(12_000);
    expect(d.started()).toBe(1);
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
    d.scheduler.retryFailed();
    // The second try runs the real decoder, whose time the driven clock does not count.
    await expect.poll(async () => {
      await d.run(250);
      return d.cloud.counts().resident;
    }, { timeout: 4_000 }).toBe(1);
    expect(d.started()).toBe(2);
    expect(d.cloud.counts()).toMatchObject({ resident: 1, error: 0 });
    expect(d.scheduler.exhaustedNodeCount).toBe(0);
  });

  it('stays missing after it stopped a second one, with no third started for it', async () => {
    const d = await dracoTile(9);
    await d.run(12_000);
    for (let i = 0; i < 2; i++) {
      d.scheduler.retryFailed();
      await d.run(12_000);
    }
    expect(d.started()).toBe(2);
    expect(d.cloud.counts()).toMatchObject({ resident: 0, error: 1 });
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
  });
});
