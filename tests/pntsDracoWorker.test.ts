/**
 * The Draco PNTS decode worker: its message protocol, and the tileset decoder
 * that hands its Draco tiles to it.
 *
 * Node has no `Worker`, so a fake worker runs the worker's own message handler
 * with the real decoder. Messages cross through `structuredClone` with their
 * transfer lists, so a buffer that is transferred is detached on the sending
 * side exactly as a real `postMessage` detaches it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodePnts } from '../src/io/tiles3d/pnts';
import { DRACO_WORKER_RESTARTS, PntsChunkDecoder, type PntsDecodeMetadata, type PntsDracoWorker } from '../src/io/tiles3d/pntsDecode';
import { decodePntsDraco } from '../src/io/draco/pntsDracoDecode';
import {
  createPntsDracoMessageHandler,
  pntsDracoTransferables,
  type PntsDracoInMessage,
  type PntsDracoReply,
  type PntsDracoWireJob,
} from '../src/io/draco/pntsDracoProtocol';
import { PntsDracoWorkerClient } from '../src/io/draco/pntsDracoWorkerClient';
import type { WorkerLike } from '../src/io/workerPool/DecodeWorkerPool';
import { dracoPntsTile, encodePntsDraco } from './helpers/dracoPnts';

const positions = new Float32Array([0, 0, 0, 3, 0.25, 0.5, 1.25, 1.5, 0.75, 2.5, 0.75, 0.125]);
const POINTS = positions.length / 3;
const rgb = new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
const step14 = 3 / (2 ** 14 - 1);
const meta: PntsDecodeMetadata = {
  format: 'pnts',
  tileTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  renderOrigin: [0, 0, 0],
};
/** The metadata of a named tile. */
const tileMeta = (tileId: string): PntsDecodeMetadata => ({ ...meta, tileId });

/** A worker that runs the real handler; every message crosses as a real post would. */
class FakeDracoWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  terminated = false;
  /** While set, messages wait for {@link flush} before they reach the handler. */
  hold = false;
  readonly received: PntsDracoInMessage[] = [];
  private readonly _held: PntsDracoInMessage[] = [];
  readonly replies: PntsDracoReply[] = [];
  private readonly _handle = createPntsDracoMessageHandler(decodePntsDraco, (reply, transfer) => {
    this.replies.push(reply);
    const data = structuredClone(reply, { transfer });
    queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
  });

  /** With `loads` false the worker's module never runs, so it never posts `ready`. */
  constructor(loads = true) {
    if (loads) queueMicrotask(() => this.onmessage?.({ data: { type: 'ready' } } as MessageEvent));
  }

  /** Die as a real worker does: an error event and no reply. */
  die(): void {
    this.onerror?.(new Event('error'));
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    const data = structuredClone(message, { transfer }) as PntsDracoInMessage;
    this.received.push(data);
    if (this.hold) this._held.push(data);
    else void this._handle(data);
  }

  /** Hand every held message to the handler, in order, in one go. */
  flush(): Promise<void> {
    return Promise.all(this._held.splice(0).map((m) => this._handle(m))).then(() => {});
  }

  terminate(): void {
    this.terminated = true;
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the Draco worker message protocol', () => {
  it('replies to a decode with the arrays and the tile body, every buffer in the transfer list', async () => {
    const encoded = await encodePntsDraco({ positions, rgb });
    const tile = dracoPntsTile(encoded, POINTS);
    const start = 28 + new DataView(tile).getUint32(12, true);
    const posted: Array<{ reply: PntsDracoReply; transfer: Transferable[] }> = [];
    const handle = createPntsDracoMessageHandler(decodePntsDraco, (reply, transfer) => posted.push({ reply, transfer }));
    await handle({
      type: 'decode',
      requestId: 7,
      job: { buffer: tile, byteOffset: start, byteLength: encoded.bytes.length, ids: encoded.ids, pointsLength: POINTS },
    });
    expect(posted).toHaveLength(1);
    const { reply, transfer } = posted[0];
    if (reply.type !== 'decoded') throw new Error(`expected a decoded reply, got ${reply.type}`);
    expect(reply.requestId).toBe(7);
    expect(reply.decoded.buffer).toBe(tile);
    const { attributes } = reply.decoded;
    expect(attributes.positionStep).toBeCloseTo(step14, 12);
    expect([...(attributes.colors as Uint8Array)]).toEqual([...rgb]);
    expect(transfer).toEqual(pntsDracoTransferables(reply.decoded));
    expect(new Set(transfer)).toEqual(new Set([tile, attributes.positions!.buffer, attributes.colors!.buffer]));
  });

  it('replies with the decode error as text', async () => {
    const encoded = await encodePntsDraco({ positions });
    const tile = dracoPntsTile(encoded, POINTS);
    const start = 28 + new DataView(tile).getUint32(12, true);
    const posted: PntsDracoReply[] = [];
    const handle = createPntsDracoMessageHandler(decodePntsDraco, (reply) => posted.push(reply));
    await handle({
      type: 'decode',
      requestId: 1,
      job: { buffer: tile, byteOffset: start, byteLength: encoded.bytes.length, ids: { POSITION: 9 }, pointsLength: POINTS },
    });
    expect(posted).toEqual([{ type: 'error', requestId: 1, error: 'PNTS: the Draco stream has no attribute 9 for POSITION.' }]);
  });

  it('replies cancelled when a cancel arrives before the decode runs, and ignores other messages', async () => {
    const encoded = await encodePntsDraco({ positions });
    const tile = dracoPntsTile(encoded, POINTS);
    const start = 28 + new DataView(tile).getUint32(12, true);
    const posted: PntsDracoReply[] = [];
    const handle = createPntsDracoMessageHandler(decodePntsDraco, (reply) => posted.push(reply));
    const running = handle({
      type: 'decode',
      requestId: 3,
      job: { buffer: tile, byteOffset: start, byteLength: encoded.bytes.length, ids: encoded.ids, pointsLength: POINTS },
    });
    // The decoder module is awaited before the stream is decoded; the cancel
    // lands in that gap.
    await handle({ type: 'cancel', requestId: 3 });
    await handle({ type: 'other', requestId: 3 } as unknown as PntsDracoInMessage);
    await running;
    expect(posted).toEqual([{ type: 'cancelled', requestId: 3 }]);
  });

  it('skips a decode whose cancel is the next message event, with the decoder already loaded', async () => {
    const encoded = await encodePntsDraco({ positions });
    const tile = (): ArrayBuffer => dracoPntsTile(encoded, POINTS);
    const start = 28 + new DataView(tile()).getUint32(12, true);
    const job = (buffer: ArrayBuffer) => ({ buffer, byteOffset: start, byteLength: encoded.bytes.length, ids: encoded.ids, pointsLength: POINTS });
    const posted: PntsDracoReply[] = [];
    const handle = createPntsDracoMessageHandler(decodePntsDraco, (reply) => posted.push(reply));
    // A worker delivers each message as its own event (a macrotask).
    const deliver = (m: PntsDracoInMessage): Promise<void> =>
      new Promise((resolve) => setTimeout(() => resolve(handle(m)), 0));
    // Warm the decoder module with a first tile.
    await (await deliver({ type: 'decode', requestId: 1, job: job(tile()) }));
    const decode = deliver({ type: 'decode', requestId: 2, job: job(tile()) });
    const cancel = deliver({ type: 'cancel', requestId: 2 });
    await Promise.all([decode, cancel]);
    await (await decode);
    expect(posted.map((r) => [r.type, r.requestId])).toEqual([['decoded', 1], ['cancelled', 2]]);
  });
});

describe('the tileset decoder with a Draco worker', () => {
  function withFakeWorker(): { decoder: PntsChunkDecoder; workers: FakeDracoWorker[]; started: () => number } {
    const workers: FakeDracoWorker[] = [];
    let started = 0;
    const decoder = new PntsChunkDecoder({
      dracoWorker: () => {
        started++;
        return new PntsDracoWorkerClient({
          workerFactory: () => {
            const w = new FakeDracoWorker();
            workers.push(w);
            return w;
          },
        });
      },
    });
    return { decoder, workers, started: () => started };
  }

  it('decodes in the worker, transferring the tile rather than copying it, and keeps the position step', async () => {
    const encoded = await encodePntsDraco({ positions, rgb });
    const { decoder, workers } = withFakeWorker();
    const chunk = dracoPntsTile(encoded, POINTS);
    const out = await decoder.decode(chunk, meta);
    expect(chunk.byteLength).toBe(0);
    expect(workers).toHaveLength(1);
    expect(workers[0].received.map((m) => m.type)).toEqual(['decode']);
    expect(out.pointCount).toBe(POINTS);
    expect([...(out.rgb as Uint8Array)]).toEqual([...rgb]);
    expect(decoder.dracoPositionStep?.step).toBeCloseTo(step14, 12);
    // A second tile reuses the same worker.
    await decoder.decode(dracoPntsTile(encoded, POINTS), meta);
    expect(workers).toHaveLength(1);
  });

  it('reads an uncompressed channel beside the stream from the body the worker hands back', async () => {
    const encoded = await encodePntsDraco({ positions });
    const offset = encoded.bytes.length;
    const chunk = dracoPntsTile(encoded, POINTS, { featureTable: { RGB: { byteOffset: offset } }, extraBinary: rgb });
    const { decoder } = withFakeWorker();
    const out = await decoder.decode(chunk, meta);
    expect(chunk.byteLength).toBe(0);
    expect([...(out.rgb as Uint8Array)]).toEqual([...rgb]);
  });

  it('refuses a bad Draco header before the worker is started', async () => {
    const encoded = await encodePntsDraco({ positions });
    const bytes = encoded.bytes.slice();
    new DataView(bytes.buffer).setInt32(11, 99, true);
    const { decoder, started } = withFakeWorker();
    await expect(decoder.decode(dracoPntsTile({ bytes, ids: encoded.ids }, POINTS), meta)).rejects.toThrow(
      /holds 99 points where POINTS_LENGTH is 4/,
    );
    expect(started()).toBe(0);
  });

  it('rejects with the abort reason and cancels the worker decode', async () => {
    const encoded = await encodePntsDraco({ positions });
    const { decoder, workers } = withFakeWorker();
    // Start the worker with one decode, so the next is posted at once.
    await decoder.decode(dracoPntsTile(encoded, POINTS), meta);
    workers[0].hold = true;
    const controller = new AbortController();
    const pending = decoder.decode(dracoPntsTile(encoded, POINTS), meta, controller.signal);
    await vi.waitFor(() => expect(workers[0].received).toHaveLength(2));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(workers[0].received.map((m) => m.type)).toEqual(['decode', 'decode', 'cancel']);
    // The worker takes the decode and then the cancel, which stops it.
    await workers[0].flush();
    expect(workers[0].replies.at(-1)).toEqual({ type: 'cancelled', requestId: 1 });
  });

  it('terminates the worker on dispose and refuses a Draco tile after it', async () => {
    const encoded = await encodePntsDraco({ positions });
    const { decoder, workers } = withFakeWorker();
    await decoder.decode(dracoPntsTile(encoded, POINTS), meta);
    decoder.dispose();
    expect(workers[0].terminated).toBe(true);
    await expect(decoder.decode(dracoPntsTile(encoded, POINTS), meta)).rejects.toThrow(/has been closed/);
  });

  it('closes a worker that finishes starting after dispose', async () => {
    const encoded = await encodePntsDraco({ positions });
    let release: ((w: PntsDracoWorker) => void) | undefined;
    const decode = vi.fn();
    const dispose = vi.fn();
    const worker: PntsDracoWorker = { decode, crash: null, dispose };
    const decoder = new PntsChunkDecoder({ dracoWorker: () => new Promise((resolve) => (release = resolve)) });
    const pending = decoder.decode(dracoPntsTile(encoded, POINTS), meta);
    await vi.waitFor(() => expect(release).toBeDefined());
    decoder.dispose();
    release!(worker);
    await expect(pending).rejects.toThrow(/has been closed/);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(decode).not.toHaveBeenCalled();
  });

  it('decodes in the calling thread when no worker starts', async () => {
    const encoded = await encodePntsDraco({ positions });
    const start = vi.fn(() => { throw new Error('no worker here'); });
    const decoder = new PntsChunkDecoder({ dracoWorker: start });
    for (const id of ['a', 'b']) {
      const chunk = dracoPntsTile(encoded, POINTS);
      expect((await decoder.decode(chunk, tileMeta(id))).pointCount).toBe(POINTS);
      expect(chunk.byteLength).toBeGreaterThan(0);
    }
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('leaves decodePnts in the calling thread when no Draco decode is passed', async () => {
    const encoded = await encodePntsDraco({ positions });
    const chunk = dracoPntsTile(encoded, POINTS);
    const tile = await decodePnts(chunk);
    expect(tile.pointsLength).toBe(POINTS);
    expect(chunk.byteLength).toBeGreaterThan(0);
  });
});

describe('the tileset decoder when its Draco worker dies', () => {
  /** Tiles whose decode kills the worker that takes them. */
  type Kills = (tileName: string) => boolean;

  /** The name `setup` writes into a tile's body, behind the Draco stream. */
  const nameOf = ({ job }: { readonly job: PntsDracoWireJob }): string =>
    new TextDecoder().decode(new Uint8Array(job.buffer, job.byteOffset + job.byteLength)).replace(/\0+$/, '');

  /** A decoder over fake workers that die on the tiles `kills` names. */
  async function setup(kills: Kills = () => false, loads: (index: number) => boolean = () => true) {
    const encoded = await encodePntsDraco({ positions });
    const workers: KillableWorker[] = [];
    let mostAlive = 0;
    class KillableWorker extends FakeDracoWorker {
      /** The tiles posted to this worker, in order. */
      readonly tiles: string[] = [];
      override postMessage(message: unknown, transfer: Transferable[] = []): void {
        const m = message as PntsDracoInMessage;
        const fatal = m.type === 'decode' && kills(nameOf(m));
        if (fatal) this.hold = true;
        if (m.type === 'decode') this.tiles.push(nameOf(m));
        super.postMessage(message, transfer);
        if (fatal) setTimeout(() => this.die(), 0);
      }
    }
    const decoder = new PntsChunkDecoder({
      dracoWorker: () =>
        new PntsDracoWorkerClient({
          workerFactory: () => {
            const w = new KillableWorker(loads(workers.length));
            workers.push(w);
            mostAlive = Math.max(mostAlive, workers.filter((x) => !x.terminated).length);
            return w;
          },
        }),
    });
    /** Decode one tile; `inWorker` states whether its body was transferred. */
    const decode = async (tileId: string, signal?: AbortSignal) => {
      const chunk = dracoPntsTile(encoded, POINTS, { extraBinary: new TextEncoder().encode(tileId) });
      const out = await decoder.decode(chunk, tileMeta(tileId), signal);
      return { points: out.pointCount, inWorker: chunk.byteLength === 0 };
    };
    return { decoder, workers, decode, mostAlive: () => mostAlive };
  }

  it('decodes the next tile in a new worker', async () => {
    const { workers, decode } = await setup((id) => id === 'bad');
    await decode('a');
    await expect(decode('bad')).rejects.toThrow('The PNTS Draco decode worker failed.');
    expect(await decode('b')).toEqual({ points: POINTS, inWorker: true });
    expect(workers.map((w) => w.terminated)).toEqual([true, false]);
  });

  it('refuses the tile that stopped a worker, in every thread, on each retry', async () => {
    const { workers, decode } = await setup((id) => id === 'bad');
    await expect(decode('bad')).rejects.toThrow('The PNTS Draco decode worker failed.');
    // The scheduler decodes a failed node up to four times in all.
    for (let retry = 0; retry < 3; retry++) {
      await expect(decode('bad')).rejects.toThrow(/stopped on this tile, so it is not decoded again/);
    }
    // Refused without a worker being started for it.
    expect(workers).toHaveLength(1);
    expect((await decode('b')).inWorker).toBe(true);
    expect(workers.map((w) => w.tiles)).toEqual([['bad'], ['b']]);
  });

  it('sends the tiles that were waiting to one new worker', async () => {
    const { workers, decode, mostAlive } = await setup((id) => id === 'bad');
    await decode('a');
    const results = await Promise.allSettled(['bad', 'b', 'c', 'd'].map((id) => decode(id)));
    expect(results.map((r) => r.status)).toEqual(['rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
    expect(results.slice(1).map((r) => r.status === 'fulfilled' && r.value.inWorker)).toEqual([true, true, true]);
    expect(workers).toHaveLength(2);
    expect([...workers[1].tiles].sort()).toEqual(['b', 'c', 'd']);
    expect(mostAlive()).toBe(1);
  });

  it('decodes in the calling thread once the restarts are spent, and still refuses the tiles that stopped a worker', async () => {
    const { workers, decode, mostAlive } = await setup((id) => id.startsWith('bad'));
    for (let i = 0; i <= DRACO_WORKER_RESTARTS; i++) {
      await expect(decode(`bad${i}`)).rejects.toThrow('The PNTS Draco decode worker failed.');
    }
    expect(await decode('b')).toEqual({ points: POINTS, inWorker: false });
    await expect(decode('bad0')).rejects.toThrow(/stopped on this tile/);
    await expect(decode(`bad${DRACO_WORKER_RESTARTS}`)).rejects.toThrow(/stopped on this tile/);
    expect(workers).toHaveLength(DRACO_WORKER_RESTARTS + 1);
    expect(workers.every((w) => w.terminated)).toBe(true);
    expect(mostAlive()).toBe(1);
  });

  it('refuses a tile that stopped the worker after its decode was aborted', async () => {
    const { workers, decode } = await setup();
    await decode('a');
    workers[0].hold = true;
    const controller = new AbortController();
    const pending = decode('aborted', controller.signal);
    await vi.waitFor(() => expect(workers[0].received).toHaveLength(2));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    workers[0].die();
    await expect(decode('aborted')).rejects.toThrow(/stopped on this tile/);
    expect((await decode('b')).inWorker).toBe(true);
    expect(workers).toHaveLength(2);
  });

  it('loads a tile that stopped a worker once, in a new worker, when a retry is asked for', async () => {
    let short = true;
    const { decoder, workers, decode } = await setup((id) => id === 'heavy' && short);
    await expect(decode('heavy')).rejects.toThrow('The PNTS Draco decode worker failed.');
    short = false;
    await expect(decode('heavy')).rejects.toThrow(/stopped on this tile/);
    decoder.retryRequested();
    expect(await decode('heavy')).toEqual({ points: POINTS, inWorker: true });
    // Loaded again after it left memory, still in the worker.
    expect(await decode('heavy')).toEqual({ points: POINTS, inWorker: true });
    expect(workers.map((w) => w.tiles)).toEqual([['heavy'], ['heavy', 'heavy']]);
  });

  it('gives a tile one retry: refused after its second death, however often a retry is asked for', async () => {
    const { decoder, workers, decode } = await setup((id) => id === 'bad');
    await expect(decode('bad')).rejects.toThrow('The PNTS Draco decode worker failed.');
    decoder.retryRequested();
    decoder.retryRequested();
    await expect(decode('bad')).rejects.toThrow('The PNTS Draco decode worker failed.');
    for (let i = 0; i < 3; i++) {
      decoder.retryRequested();
      await expect(decode('bad')).rejects.toThrow(/stopped on this tile/);
    }
    expect(workers).toHaveLength(2);
    // The other tiles keep a worker.
    expect((await decode('b')).inWorker).toBe(true);
  });

  it('never spends the last replacement on a retry, nor decodes the tile in the calling thread', async () => {
    const { decoder, workers, decode } = await setup((id) => id.startsWith('bad'));
    for (let i = 0; i < DRACO_WORKER_RESTARTS; i++) await expect(decode(`bad${i}`)).rejects.toThrow('The PNTS Draco decode worker failed.');
    decoder.retryRequested();
    await expect(decode('bad0')).rejects.toThrow(/stopped on this tile/);
    expect((await decode('b')).inWorker).toBe(true);
    await expect(decode('badLast')).rejects.toThrow('The PNTS Draco decode worker failed.');
    decoder.retryRequested();
    for (const id of ['bad0', 'badLast']) await expect(decode(id)).rejects.toThrow(/stopped on this tile/);
    expect((await decode('b')).inWorker).toBe(false);
    expect(workers).toHaveLength(DRACO_WORKER_RESTARTS + 1);
  });

  it('keeps retried tiles that stop their workers within the replacement limit', async () => {
    const { decoder, workers, decode } = await setup((id) => id.startsWith('bad'));
    for (const id of ['bad0', 'bad1']) await expect(decode(id)).rejects.toThrow('The PNTS Draco decode worker failed.');
    decoder.retryRequested();
    const results = await Promise.allSettled(['bad0', 'bad1', 'b'].map((id) => decode(id)));
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'fulfilled']);
    expect(results[2]).toMatchObject({ value: { inWorker: true } });
    // One retried tile took the third replacement; the other was refused with none left.
    expect(workers).toHaveLength(DRACO_WORKER_RESTARTS + 1);
    expect(workers.at(-1)!.terminated).toBe(false);
  });

  it('refuses no tile when the worker dies holding none', async () => {
    const { workers, decode } = await setup();
    await decode('a');
    workers[0].die();
    expect((await decode('a')).inWorker).toBe(true);
    expect(workers).toHaveLength(2);
  });

  it('decodes in the calling thread when the worker module cannot be loaded, and refuses no tile', async () => {
    const { workers, decode } = await setup(() => true, () => false);
    await expect(decode('a')).rejects.toThrow('The PNTS Draco decode worker failed.');
    expect(await decode('a')).toEqual({ points: POINTS, inWorker: false });
    expect(await decode('b')).toEqual({ points: POINTS, inWorker: false });
    expect(workers).toHaveLength(1);
  });

  it('closes the new worker when the layer is disposed during a restart', async () => {
    const encoded = await encodePntsDraco({ positions });
    const crash = { started: true, tileId: 'bad' };
    const dead: PntsDracoWorker = { decode: vi.fn(), crash, dispose: vi.fn() };
    const next: PntsDracoWorker = { decode: vi.fn(), crash: null, dispose: vi.fn() };
    let release: ((w: PntsDracoWorker) => void) | undefined;
    const start = vi
      .fn<() => PntsDracoWorker | Promise<PntsDracoWorker>>()
      .mockReturnValueOnce(dead)
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const decoder = new PntsChunkDecoder({ dracoWorker: start });
    const pending = decoder.decode(dracoPntsTile(encoded, POINTS), tileMeta('b'));
    await vi.waitFor(() => expect(release).toBeDefined());
    decoder.dispose();
    release!(next);
    await expect(pending).rejects.toThrow(/has been closed/);
    expect(dead.dispose).toHaveBeenCalledTimes(1);
    expect(next.dispose).toHaveBeenCalledTimes(1);
    expect(next.decode).not.toHaveBeenCalled();
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('terminates the running worker when the layer is disposed after a restart', async () => {
    const { decoder, workers, decode } = await setup((id) => id === 'bad');
    await expect(decode('bad')).rejects.toThrow();
    await decode('b');
    decoder.dispose();
    expect(workers.map((w) => w.terminated)).toEqual([true, true]);
    await expect(decode('c')).rejects.toThrow(/has been closed/);
    expect(workers).toHaveLength(2);
  });
});

describe('the Draco worker module', () => {
  it('posts one ready message when it has run, before any decode', async () => {
    const posted: unknown[] = [];
    vi.stubGlobal('self', { postMessage: (m: unknown) => posted.push(m), location: { origin: '' }, onmessage: null });
    try {
      vi.resetModules();
      await import('../src/io/draco/pntsDracoWorker');
      expect(posted).toEqual([{ type: 'ready' }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
