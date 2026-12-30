/**
 * eptBinaryWorker.test.ts
 *
 * The binary EPT decode worker, its client, the byte budget and the route that
 * picks between them, run against the real worker module in this process.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DecodeReservations } from '../src/io/decodeReservations';
import { LoadError, failureActionOf, type DecodeFailureAction } from '../src/io/loadErrors';
import {
  EptTruncatedTileError, decodeEptBinaryTile, eptBinaryPeakBytes, eptBinaryTilePeakBytes,
} from '../src/io/ept/eptBinaryDecode';
import { EPT_BINARY_DISPATCH, eptBinaryPlace } from '../src/io/ept/eptBinaryDispatch';
import { EptBinaryRoute, EptBinaryWorkerHolder, openEptBinaryRoute } from '../src/io/ept/eptBinaryRoute';
import { EptChunkDecoder } from '../src/io/ept/EptChunkDecoder';
import type { EptSchemaField } from '../src/io/ept/eptTypes';
import { EPT_BINARY_WORKER_MESSAGES, EptBinaryWorkerClient } from '../src/io/ept/worker/eptBinaryWorkerClient';
import { WORKER_REGISTRY } from '../src/workers/workerRegistry';
import { primeDevFlags, resetDevFlagsForTest } from '../src/perf/devFlags';
import type { ChunkDecodeMetadata } from '../src/io/copc/copcChunkDecode';
import { AWAY, TILE, drive, eptMeta, openMany, openTile, settle } from './helpers/eptDrive';
import { BENCH_SCHEMA, BENCH_STRIDE, benchMismatch, benchTile } from '../benchmarks/fixtures/eptBinaryTile';
import { eptBinaryFakeWorker, type FakeWorker } from './helpers/eptBinaryFakeWorker';

afterEach(() => { vi.restoreAllMocks(); resetDevFlagsForTest(); });

const ORIGIN = [0, 0, 0] as const;
const ON = { ...EPT_BINARY_DISPATCH, worker: true, pageMaxPoints: 10 };
const job = (n: number, buffer = benchTile(n), generation = 1) =>
  ({ generation, buffer, pointCount: n, schema: BENCH_SCHEMA, renderOrigin: ORIGIN });

async function client() {
  const worker = await eptBinaryFakeWorker();
  return { worker, client: new EptBinaryWorkerClient(() => worker) };
}

/** A holder whose clients run on fake workers; `fail` makes a start throw. */
function holder(fail: () => boolean = () => false, maxStarts = ON.maxWorkerStarts) {
  const workers: FakeWorker[] = [];
  let tries = 0;
  const h = new EptBinaryWorkerHolder(maxStarts, async () => {
    tries++;
    if (fail()) throw new Error('no worker');
    const worker = await eptBinaryFakeWorker();
    workers.push(worker);
    return new EptBinaryWorkerClient(() => worker);
  });
  return { h, workers, tries: () => tries };
}

const caught = (p: Promise<unknown>): Promise<Error> => p.then(() => { throw new Error('resolved'); }, (e: Error) => e);

describe('the worker decodes what the page decodes', () => {
  it.each([1, 86, 87, 5_000, 70_000])('%i points, byte for byte on every channel', async (n) => {
    const { client: c } = await client();
    const body = benchTile(n);
    const page = decodeEptBinaryTile(body, n, BENCH_SCHEMA, ORIGIN);
    const got = await c.decodeTile(job(n, body.slice(0)));
    expect(Object.keys(got).sort()).toEqual(Object.keys(page).sort());
    for (const [name, value] of Object.entries(page)) {
      const other = (got as unknown as Record<string, unknown>)[name];
      if (ArrayBuffer.isView(value)) {
        expect(other!.constructor).toBe(value.constructor);
        expect(Buffer.compare(Buffer.from((other as Uint8Array).buffer), Buffer.from(value.buffer))).toBe(0);
      } else expect(other).toEqual(value);
    }
    expect(benchMismatch(got, n)).toBeNull();
  });

  it('point semantics, the colour decision and the render origin', async () => {
    const schema: EptSchemaField[] = [...BENCH_SCHEMA.slice(0, 7), { name: 'UserData', size: 1, type: 'unsigned' }, { name: 'ScanAngleRank', size: 1, type: 'signed' }];
    const n = 50;
    const stride = 22;
    const buffer = new ArrayBuffer(n * stride);
    new Uint8Array(buffer).forEach((_v, i, a) => { a[i] = (i * 7) % 90; });
    const { client: c } = await client();
    for (const pointSemantics of [false, true]) {
      for (const rgbEightBit of [undefined, true, false]) {
        const origin = [100, 200, 300] as const;
        const page = decodeEptBinaryTile(buffer, n, schema, origin, rgbEightBit, undefined, pointSemantics);
        const got = await c.decodeTile({ generation: 1, buffer: buffer.slice(0), pointCount: n, schema, renderOrigin: origin, rgbEightBit, pointSemantics });
        expect(got).toEqual(page);
        expect('userData' in got && got.userData !== undefined).toBe(pointSemantics);
      }
    }
  });

  it('takes the buffer it is given and nothing else', async () => {
    const { client: c, worker } = await client();
    const cached = benchTile(100);
    const own = cached.slice(0);
    await c.decodeTile(job(100, own));
    expect(own.byteLength).toBe(0);
    expect(cached.byteLength).toBe(100 * BENCH_STRIDE);
    // Positions, intensity, class, both return fields, time and colour come back without a copy.
    expect(worker.replies).toEqual([{ type: 'decoded', transferred: 7 }]);
  });
});

describe('a failure keeps its kind across the worker', () => {
  const cases: [string, () => Parameters<EptBinaryWorkerClient['decodeTile']>[0], DecodeFailureAction, (e: Error) => void][] = [
    ['a short tile', () => job(100, benchTile(100).slice(1)), 'refetch', (e) => {
      expect(e).toBeInstanceOf(EptTruncatedTileError);
      expect(e).toMatchObject({ expectedBytes: 3100, actualBytes: 3099 });
    }],
    ['a surplus tile', () => job(100, benchTile(101)), 'terminal', (e) => expect((e as LoadError).category).toBe('malformed-file')],
    ['a schema without Z', () => ({ ...job(1), schema: BENCH_SCHEMA.slice(0, 2), buffer: new ArrayBuffer(8) }), 'terminal', (e) => expect(e.message).toContain('X/Y/Z')],
    ['a tile past the memory limit', () => ({ ...job(6_000_000), buffer: new ArrayBuffer(6_000_000 * BENCH_STRIDE) }), 'terminal', (e) => expect((e as LoadError).category).toBe('memory-constraint')],
  ];
  it.each(cases)('%s', async (_name, make, action, check) => {
    const { client: c } = await client();
    const input = make();
    let page: Error | null = null;
    try {
      decodeEptBinaryTile(input.buffer, input.pointCount, input.schema, input.renderOrigin);
    } catch (e) { page = e as Error; }
    const error = await caught(c.decodeTile(input));
    expect(error.message).toBe(page!.message);
    expect(failureActionOf(page)).toBe(action);
    expect(failureActionOf(error)).toBe(action);
    check(error);
    expect(c.broken).toBe(false);
  });

  it('a worker that dies leaves the bytes good and the client broken', async () => {
    const { client: c, worker } = await client();
    worker.hold = true;
    const running = caught(c.decodeTile(job(100)));
    worker.crash();
    const error = await running;
    expect(error.message).toBe(EPT_BINARY_WORKER_MESSAGES.failed);
    expect(failureActionOf(error)).toBe('retry-cached');
    expect(c.broken).toBe(true);
    expect(failureActionOf(await caught(c.decodeTile(job(100))))).toBe('retry-cached');
  });

  it('a reply for another dataset is refused', async () => {
    const { client: c, worker } = await client();
    worker.alter = (reply) => ({ ...reply, decoded: { ...(reply.decoded as object), generation: 9 } });
    const error = await caught(c.decodeTile(job(100)));
    expect(error.message).toContain('another dataset');
    expect(failureActionOf(error)).toBe('retry-cached');
  });

  it('a cancelled tile rejects at once, is skipped by the worker, and the next one decodes', async () => {
    const { client: c, worker } = await client();
    worker.hold = true;
    const controller = new AbortController();
    const running = caught(c.decodeTile(job(100), controller.signal));
    const next = c.decodeTile(job(87));
    controller.abort();
    expect((await running).message).toBe(EPT_BINARY_WORKER_MESSAGES.aborted);
    await settle();
    worker.flush();
    expect(benchMismatch(await next, 87)).toBeNull();
    expect(c.poolStats()).toMatchObject({ active: 0, queued: 0 });
    expect(worker.replies.map((r) => r.type)).toEqual(['cancelled', 'decoded']);
  });

  it('disposal rejects what is running and ends the worker', async () => {
    const { client: c, worker } = await client();
    worker.hold = true;
    const running = caught(c.decodeTile(job(100)));
    c.dispose();
    expect((await running).message).toBe(EPT_BINARY_WORKER_MESSAGES.disposed);
    expect(worker.terminated).toBe(true);
  });
});

it('the worker answers messages that state its own origin or none, and no other', async () => {
  const worker = await eptBinaryFakeWorker();
  for (const [requestId, origin] of ['', 'https://viewer.test', 'https://other.test', ''].entries()) {
    worker.origin = origin;
    worker.postMessage({ type: 'decode', requestId, ...job(10) });
    await settle();
  }
  expect(worker.posted.map((m) => m.requestId)).toEqual([0, 1, 2, 3]);
  expect(worker.replies.map((r) => r.type)).toEqual(['decoded', 'decoded', 'decoded']);
});

describe('the dispatch policy', () => {
  it('ships with the worker off, whatever the size', () => {
    expect(EPT_BINARY_DISPATCH).toMatchObject({ version: 1, worker: false });
    expect(eptBinaryPlace(EPT_BINARY_DISPATCH, 5_000_000, true)).toBe('page');
    expect(eptBinaryPlace(EPT_BINARY_DISPATCH, 5_000_000, false)).toBe('page');
  });

  it('with the worker on, splits at the two limits', () => {
    const p = { ...EPT_BINARY_DISPATCH, worker: true };
    expect(eptBinaryPlace(p, p.pageMaxPoints, true)).toBe('page');
    expect(eptBinaryPlace(p, p.pageMaxPoints + 1, true)).toBe('worker');
    expect(eptBinaryPlace(p, p.pageMaxPoints + 1, false)).toBe('page');
    expect(eptBinaryPlace(p, p.fallbackMaxPoints, false)).toBe('page');
    expect(eptBinaryPlace(p, p.fallbackMaxPoints + 1, false)).toBe('refuse');
  });

  it('decodes a tile of the largest size the page takes over', () => {
    const n = EPT_BINARY_DISPATCH.fallbackMaxPoints;
    expect(benchMismatch(decodeEptBinaryTile(benchTile(n), n, BENCH_SCHEMA, ORIGIN), n)).toBeNull();
  });

  it('opens no route by default, and one under the flag that is closed with the page', async () => {
    const { cloud } = await openTile();
    const own = vi.fn();
    primeDevFlags('');
    expect(openEptBinaryRoute(cloud, own)).toBeNull();
    expect(own).not.toHaveBeenCalled();
    primeDevFlags('?eptBinaryWorker=on');
    expect(openEptBinaryRoute(cloud, own)).toBeInstanceOf(EptBinaryRoute);
    expect(openEptBinaryRoute(cloud, own)).toBeInstanceOf(EptBinaryRoute);
    expect(own).toHaveBeenCalledTimes(1);
    own.mock.calls[0][1]();
  });

  it('is registered with the other workers', () => {
    expect(WORKER_REGISTRY.find((w) => w.id === 'eptBinary')).toMatchObject({ workerChunk: 'eptBinaryWorker', pinClientChunk: true });
  });
});

describe('the memory set aside for a decode', () => {
  it('counts the tile copy, every channel and the colour scratch', () => {
    const n = 1000;
    const channels = {
      intensity: true, classification: true, classificationFlags: false, returnNumber: true, returnCount: true,
      scanAngle: false, userData: false, scannerChannel: false, scanDirection: false, edgeOfFlightLine: false,
      gpsTime: true, rgb: true, rgb16Staging: true,
    };
    const bytes = eptBinaryTilePeakBytes(BENCH_SCHEMA, n);
    expect(bytes).toBe(eptBinaryPeakBytes(n * BENCH_STRIDE, n, channels));
    // 31 stored + 12 position + 2 intensity + 3 one-byte + 8 time + 3 colour + 6 colour scratch.
    expect(bytes).toBe(n * 65);
  });

  it('takes any single request, refuses past the limit, and gives back once', () => {
    const r = new DecodeReservations(100);
    const [a, b, c] = [{}, {}, {}];
    expect(r.reserve(a, 500)).toBe(true);
    expect(r.reserve(b, 1)).toBe(false);
    r.release(a);
    r.release(a);
    expect(r.bytes).toBe(0);
    expect(r.reserve(b, 60)).toBe(true);
    expect(r.reserve(c, 40)).toBe(true);
    expect(r.bytes).toBe(100);
  });

  it('keeps a cancelled request counted until its worker has moved on', () => {
    const r = new DecodeReservations(100);
    let over = false;
    const a = {};
    r.reserve(a, 80);
    r.release(a, () => over);
    expect(r.bytes).toBe(80);
    expect(r.reserve({}, 30)).toBe(false);
    over = true;
    expect(r.bytes).toBe(0);
  });
});

/** The one-tile dataset over a route whose workers are fake. */
async function routed(policy = ON, h = holder(), onNotice?: (m: string) => void) {
  const t = await openTile(undefined, onNotice);
  const route = new EptBinaryRoute(t.cloud, policy, h.h);
  return { ...t, ...h, route, decoder: new EptChunkDecoder(t.cloud, null, route) };
}

// The scheduler clock is synthetic, and the worker module loads in real time.
const workerFinished = async (ready: () => boolean): Promise<void> => {
  await vi.waitFor(() => expect(ready()).toBe(true), { timeout: 2_000, interval: 10 });
};

describe('a streamed tile through the worker', () => {
  it('draws the same points with one read, and holds no memory after', async () => {
    const t = await routed();
    const drawn: unknown[] = [];
    const d = drive(t.cloud, t.decoder, { onNodeReady: (_n, chunk) => { drawn.push(chunk); } });
    await d.run(1_000);
    const plain = await openTile();
    const same: unknown[] = [];
    await drive(plain.cloud, plain.decoder, { onNodeReady: (_n, chunk) => { same.push(chunk); } }).run(1_000);
    expect(drawn).toEqual(same);
    expect(t.workers[0].posted.map((m) => m.type)).toEqual(['decode']);
    expect(t.reads()).toBe(1);
    expect(d.scheduler.cacheStats().byteSize).toBe(TILE.bytes);
    expect(t.route.reservedBytes).toBe(0);
  });

  it('decodes on the page at the limit, with no worker started', async () => {
    const t = await routed({ ...ON, pageMaxPoints: TILE.points });
    await drive(t.cloud, t.decoder).run(500);
    expect(t.tries()).toBe(0);
    expect(t.cloud.counts().resident).toBe(1);
  });

  it('a worker that dies is replaced, and the tile comes from the cached bytes', async () => {
    const t = await routed();
    const start = t.h.acquire.bind(t.h);
    const first = await start();
    t.workers[0].hold = true;
    const d = drive(t.cloud, t.decoder);
    await d.run(250);
    expect(t.route.reservedBytes).toBeGreaterThan(0);
    t.workers[0].crash();
    await settle();
    expect(first!.broken).toBe(true);
    expect(t.route.reservedBytes).toBe(0);
    expect(d.scheduler.cacheStats().byteSize).toBe(TILE.bytes);
    await d.run(1_000);
    await workerFinished(() => t.cloud.counts().resident === 1);
    expect(t.workers).toHaveLength(2);
    expect(t.reads()).toBe(1);
    expect(t.cloud.counts()).toMatchObject({ resident: 1, error: 0 });
  });

  it('workers that keep dying stop after their starts, and a retry allows more', async () => {
    let bad = true;
    const h = holder();
    const acquire = h.h.acquire.bind(h.h);
    h.h.acquire = async () => {
      const c = await acquire();
      if (bad && c) { const w = h.workers.at(-1)!; w.hold = true; setTimeout(() => w.crash(), 0); }
      return c;
    };
    const t = await routed({ ...ON, fallbackMaxPoints: 10 }, h);
    const d = drive(t.cloud, t.decoder);
    await d.run(20_000);
    expect(h.tries()).toBe(3);
    expect(t.reads()).toBe(1);
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
    expect(d.scheduler.undrawnNodeCount).toBe(0);
    bad = false;
    d.scheduler.retryFailed();
    await d.run(500);
    await workerFinished(() => t.cloud.counts().resident === 1);
    expect(h.tries()).toBe(4);
    expect(t.reads()).toBe(1);
    expect(t.cloud.counts().resident).toBe(1);
  });

  it('decodes a small tile on the page when no worker starts', async () => {
    const t = await routed(ON, holder(() => true));
    await drive(t.cloud, t.decoder).run(500);
    expect(t.cloud.counts().resident).toBe(1);
    expect(t.reads()).toBe(1);
  });

  it('says why a large tile is missing when no worker starts, once, and recovers on request', async () => {
    let bad = true;
    const notices: string[] = [];
    const h = holder(() => bad);
    const t = await routed({ ...ON, fallbackMaxPoints: 50 }, h, (m) => notices.push(m));
    const d = drive(t.cloud, t.decoder);
    await d.run(20_000);
    expect(t.cloud.counts()).toMatchObject({ resident: 0, error: 1 });
    expect(t.reads()).toBe(1);
    expect(h.tries()).toBe(3);
    expect(notices).toEqual([
      'The decode worker could not start, so tiles above 50 points are not shown. Use Retry in the streaming panel to try again.',
    ]);
    bad = false;
    d.scheduler.retryFailed();
    await d.run(500);
    await workerFinished(() => t.cloud.counts().resident === 1);
    expect(t.cloud.counts()).toMatchObject({ resident: 1, error: 0 });
    expect(t.reads()).toBe(1);
  });

  it('a result that arrives after the tile left the view is not drawn', async () => {
    const t = await routed();
    await t.h.acquire();
    t.workers[0].hold = true;
    const onNodeReady = vi.fn();
    const d = drive(t.cloud, t.decoder, { onNodeReady });
    await d.run(250);
    await d.run(5_000, AWAY);
    t.workers[0].flush();
    await settle();
    expect(onNodeReady).not.toHaveBeenCalled();
    expect(t.cloud.counts()).toMatchObject({ resident: 0, loading: 0, error: 0 });
    expect(t.route.reservedBytes).toBe(0);
    await d.run(500);
    expect(onNodeReady).toHaveBeenCalledTimes(1);
    expect(t.reads()).toBe(1);
  });

  it('closing the page while a worker starts closes that worker', async () => {
    const h = holder();
    const starting = h.h.acquire();
    h.h.dispose();
    expect(await starting).toBeNull();
    expect(h.workers[0].terminated).toBe(true);
    expect(await h.h.acquire()).toBeNull();
    expect(h.tries()).toBe(1);
  });

  it('two tiles that arrive together share one start', async () => {
    const h = holder();
    const [a, b] = await Promise.all([h.h.acquire(), h.h.acquire()]);
    expect(a).toBe(b);
    expect(h.tries()).toBe(1);
  });

  it('a stop during a decode draws nothing and holds no memory', async () => {
    const t = await routed();
    await t.h.acquire();
    t.workers[0].hold = true;
    const onNodeReady = vi.fn();
    const d = drive(t.cloud, t.decoder, { onNodeReady });
    await d.run(250);
    d.scheduler.stop();
    await settle();
    expect(t.route.reservedBytes).toBeGreaterThan(0);
    t.workers[0].flush();
    await settle();
    expect(onNodeReady).not.toHaveBeenCalled();
    expect(t.route.reservedBytes).toBe(0);
  });

  it('gives each opened dataset its own generation', async () => {
    const h = holder();
    const a = await routed(ON, h);
    const b = await routed(ON, h);
    await drive(a.cloud, a.decoder).run(250);
    await drive(b.cloud, b.decoder).run(250);
    await workerFinished(() => (h.workers[0]?.posted.length ?? 0) >= 2);
    expect(h.workers).toHaveLength(1);
    expect(h.workers[0].posted.map((m) => m.generation)).toEqual([1, 2]);
  });
});

it('a dataset with a wide tile waits for memory and then decodes', async () => {
  const t = await routed();
  const schema = eptMeta().schema;
  const meta = { pointCount: 100 } as ChunkDecodeMetadata;
  const one = eptBinaryTilePeakBytes(schema, 100);
  const route = new EptBinaryRoute(t.cloud, { ...ON, maxReservedBytes: one * 2 }, t.h);
  const signals = [0, 1, 2].map(() => new AbortController().signal);
  expect(signals.map((s) => route.reserve(s, meta))).toEqual([true, true, false]);
  expect(route.reservedBytes).toBe(one * 2);
  route.release(signals[0]);
  expect(route.reserve(signals[2], meta)).toBe(true);
});

it('the scheduler keeps a tile queued until the decoder has memory for it', async () => {
  const t = await openTile();
  let room = false;
  const released: AbortSignal[] = [];
  const d = drive(t.cloud, {
    decode: (c: ArrayBuffer, m: ChunkDecodeMetadata, s: AbortSignal) => t.decoder.decode(c, m, s),
    reserve: () => room,
    release: (s: AbortSignal) => { released.push(s); },
  });
  await d.run(1_000);
  expect(t.reads()).toBe(0);
  expect(d.scheduler.stats()).toMatchObject({ queued: 1, loading: 0 });
  room = true;
  await d.run(500);
  expect(t.cloud.counts().resident).toBe(1);
  expect(released).toHaveLength(1);
});

describe('a tile whose length does not match its points', () => {
  const routedOver = async (serve: Parameters<typeof openTile>[0], policy = ON, h = holder()) => {
    const t = await openTile(serve);
    return { ...t, ...h, decoder: new EptChunkDecoder(t.cloud, null, new EptBinaryRoute(t.cloud, policy, h.h)) };
  };

  it('is read again when it came short, though every worker dies, and keeps the good bytes', async () => {
    let bad = true;
    const h = holder();
    const acquire = h.h.acquire.bind(h.h);
    h.h.acquire = async () => {
      const c = await acquire();
      // The worker dies as soon as it holds a tile.
      if (bad && c) { const w = h.workers.at(-1)!; w.hold = true; setTimeout(() => w.crash(), 0); }
      return c;
    };
    const t = await routedOver((n, body) => (n === 1 ? body.subarray(0, 100) : body), ON, h);
    const d = drive(t.cloud, t.decoder);
    await d.run(20_000);
    // One try for the short read and one for each worker that died.
    expect(t.reads()).toBe(2);
    expect(h.tries()).toBe(3);
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
    expect(d.scheduler.cacheStats().byteSize).toBe(TILE.bytes);
    bad = false;
    d.scheduler.retryFailed();
    await d.run(500);
    await workerFinished(() => t.cloud.counts().resident === 1);
    expect(t.reads()).toBe(2);
    expect(t.cloud.counts()).toMatchObject({ resident: 1, error: 0 });
  });

  it('is not sent to a worker, and does not wait for one to start', async () => {
    const t = await routedOver((n, body) => (n === 1 ? body.subarray(0, 100) : body));
    const d = drive(t.cloud, t.decoder);
    await d.run(250);
    expect(t.tries()).toBe(0);
    expect(t.cloud.octree.store.get(TILE.id)!.error).toContain('is short: expected 1500 bytes');
    expect(d.scheduler.cacheStats().byteSize).toBe(0);
    await d.run(1_000);
    expect(t.workers[0].posted.map((m) => m.type)).toEqual(['decode']);
    expect(t.reads()).toBe(2);
    expect(t.cloud.counts().resident).toBe(1);
  });

  it('is reported as short when no worker could take it either', async () => {
    const t = await routedOver((n, body) => (n === 1 ? body.subarray(0, 100) : body), { ...ON, fallbackMaxPoints: 50 }, holder(() => true));
    const d = drive(t.cloud, t.decoder);
    await d.run(250);
    expect(t.cloud.octree.store.get(TILE.id)!.error).toContain('is short');
    await d.run(1_000);
    expect(t.reads()).toBe(2);
  });

  it('is read once when it has bytes to spare', async () => {
    const t = await routedOver((_n, body) => { const more = new Uint8Array(body.length + 1); more.set(body); return more; });
    const d = drive(t.cloud, t.decoder);
    await d.run(20_000);
    expect(t.reads()).toBe(1);
    expect(t.tries()).toBe(0);
    expect(d.scheduler.exhaustedNodeCount).toBe(1);
  });
});

describe('a dataset of 21 tiles', () => {
  const load = async (viaWorker: boolean) => {
    const t = await openMany(2, 300);
    const h = holder();
    const route = new EptBinaryRoute(t.cloud, ON, h.h);
    const drawn = new Map<string, unknown>();
    const d = drive(t.cloud, new EptChunkDecoder(t.cloud, null, viaWorker ? route : null), {
      onNodeReady: (node, chunk) => {
        expect(drawn.has(node.record.id), 'drawn once').toBe(false);
        drawn.set(node.record.id, chunk);
      },
    });
    for (let i = 0; i < 60 && t.cloud.counts().resident < t.tiles; i++) await d.run(250);
    return { ...t, ...h, route, drawn, points: t.cloud.octree.store.residentPointCount };
  };

  it('loads the same tiles, points and channels on the page and through the worker', async () => {
    const page = await load(false);
    const worker = await load(true);
    expect(page.drawn.size).toBe(21);
    expect(page.points).toBe(21 * 300);
    expect(worker.points).toBe(page.points);
    expect([...worker.drawn.keys()].sort()).toEqual([...page.drawn.keys()].sort());
    for (const [id, chunk] of page.drawn) expect(worker.drawn.get(id), id).toEqual(chunk);
    expect([...worker.reads].sort()).toEqual([...page.reads].sort());
    expect(new Set(worker.reads).size).toBe(21);
    expect(page.tries()).toBe(0);
    expect(worker.workers[0].posted).toHaveLength(21);
    expect(worker.route.reservedBytes).toBe(0);
  });
});

it('a second dataset opened while the worker decodes a tile of the first draws only its own', async () => {
  const h = holder();
  const open = async () => {
    const t = await openTile();
    const route = new EptBinaryRoute(t.cloud, ON, h.h);
    const onNodeReady = vi.fn();
    return { ...t, route, onNodeReady, d: drive(t.cloud, new EptChunkDecoder(t.cloud, null, route), { onNodeReady }) };
  };
  await h.h.acquire();
  // The worker decodes at once; its replies wait here, as they do behind a long decode.
  const worker = h.workers[0];
  const receive = worker.onmessage!;
  const replies: MessageEvent[] = [];
  worker.onmessage = (event) => { replies.push(event); };

  const first = await open();
  await first.d.run(250);
  first.d.scheduler.stop();
  const second = await open();
  await second.d.run(250);
  expect(worker.posted.map((m) => [m.type, m.generation])).toEqual([['decode', 1], ['cancel', undefined]]);
  expect(first.route.reservedBytes).toBeGreaterThan(0);
  expect(second.cloud.counts().loading).toBe(1);

  worker.onmessage = receive;
  for (const event of replies) receive(event);
  await settle();
  await second.d.run(250);
  expect(worker.posted.filter((m) => m.type === 'decode').map((m) => m.generation)).toEqual([1, 2]);
  expect(first.onNodeReady).not.toHaveBeenCalled();
  expect(first.cloud.counts()).toMatchObject({ resident: 0, loading: 0, error: 0 });
  expect(first.route.reservedBytes).toBe(0);
  expect(second.onNodeReady).toHaveBeenCalledTimes(1);
  expect(second.cloud.counts()).toMatchObject({ resident: 1, loading: 0, error: 0 });
  expect(second.route.reservedBytes).toBe(0);
  expect(h.workers).toHaveLength(1);
});
