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
import { PntsChunkDecoder, type PntsDecodeMetadata, type PntsDracoWorker } from '../src/io/tiles3d/pntsDecode';
import { decodePntsDraco } from '../src/io/draco/pntsDracoDecode';
import {
  createPntsDracoMessageHandler,
  pntsDracoTransferables,
  type PntsDracoInMessage,
  type PntsDracoReply,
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
    const worker: PntsDracoWorker = { decode, broken: false, dispose };
    const decoder = new PntsChunkDecoder({ dracoWorker: () => new Promise((resolve) => (release = resolve)) });
    const pending = decoder.decode(dracoPntsTile(encoded, POINTS), meta);
    await vi.waitFor(() => expect(release).toBeDefined());
    decoder.dispose();
    release!(worker);
    await expect(pending).rejects.toThrow(/has been closed/);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(decode).not.toHaveBeenCalled();
  });

  it('decodes in the calling thread when no worker starts, and after the worker fails', async () => {
    const encoded = await encodePntsDraco({ positions });
    const none = new PntsChunkDecoder({ dracoWorker: () => { throw new Error('no worker here'); } });
    expect((await none.decode(dracoPntsTile(encoded, POINTS), meta)).pointCount).toBe(POINTS);

    const { decoder, workers } = withFakeWorker();
    await decoder.decode(dracoPntsTile(encoded, POINTS), meta);
    workers[0].hold = true;
    const failing = decoder.decode(dracoPntsTile(encoded, POINTS), meta);
    await vi.waitFor(() => expect(workers[0].received).toHaveLength(2));
    workers[0].onerror?.(new Event('error'));
    await expect(failing).rejects.toThrow('The PNTS Draco decode worker failed.');
    const chunk = dracoPntsTile(encoded, POINTS);
    expect((await decoder.decode(chunk, meta)).pointCount).toBe(POINTS);
    // Decoded in the calling thread: the tile was never transferred.
    expect(chunk.byteLength).toBeGreaterThan(0);
  });

  it('leaves decodePnts in the calling thread when no Draco decode is passed', async () => {
    const encoded = await encodePntsDraco({ positions });
    const chunk = dracoPntsTile(encoded, POINTS);
    const tile = await decodePnts(chunk);
    expect(tile.pointsLength).toBe(POINTS);
    expect(chunk.byteLength).toBeGreaterThan(0);
  });
});
