/**
 * pntsDracoWorkerClient.ts
 *
 * The page side of `pntsDracoWorker.ts`: one worker per tileset layer that
 * decodes the layer's Draco PNTS tiles in turn, so a burst of Draco tiles
 * leaves the main thread free. One worker holds one decoder heap per layer.
 *
 * A thin adapter over {@link DecodeWorkerPool}, which owns request ids,
 * queueing, cancellation, worker failure and disposal. The tile body is
 * transferred to the worker and comes back transferred with the result. An
 * aborted job rejects with its signal's reason at once; a decode already
 * running in the worker completes and its reply is dropped; one still queued
 * there is skipped.
 *
 * The pool does not replace a lone worker that dies. {@link
 * PntsDracoWorkerClient.crash} then states which tile it held, and the tileset
 * decoder decides whether to build another client.
 *
 * Holds the `new Worker(new URL(...))` literal, so it is registered in
 * `src/workers/workerRegistry.ts`. Loaded through `src/io/draco/lazyChunks.ts`
 * on a layer's first Draco tile.
 */
import { DecodeWorkerPool, type WorkerLike } from '../workerPool/DecodeWorkerPool';
import type {
  PntsDracoDecodeFn,
  PntsDracoDecodeMessage,
  PntsDracoInMessage,
  PntsDracoReadyMessage,
  PntsDracoReply,
  PntsDracoResult,
  PntsDracoWorkerCrash,
} from './pntsDracoProtocol';

/** Create the real module worker. Browser-only. */
function defaultWorkerFactory(): WorkerLike {
  return new Worker(new URL('./pntsDracoWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
}

/** The rejection messages of the client's pool. */
export const PNTS_DRACO_WORKER_MESSAGES = {
  disposed: 'The PNTS Draco decode worker has been closed.',
  failed: 'The PNTS Draco decode worker failed.',
  aborted: 'Decode aborted',
  queueFull: 'The PNTS Draco decode queue is full.',
} as const;

export interface PntsDracoWorkerClientOptions {
  /** Builds the worker. A fake worker makes the client testable in Node. */
  readonly workerFactory?: () => WorkerLike;
}

/**
 * A worker seen through its messages: whether its module ran, and which tile
 * it holds. The pool settles an aborted decode at once while the worker still
 * runs it, so the pool's rejections alone do not name the tile a dead worker
 * held.
 */
class TrackedWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  crash: PntsDracoWorkerCrash | null = null;
  private readonly _worker: WorkerLike;
  private _started = false;
  private _held: PntsDracoDecodeMessage | null = null;

  constructor(worker: WorkerLike) {
    this._worker = worker;
    worker.onmessage = (event): void => {
      const message = event.data as PntsDracoReply | PntsDracoReadyMessage;
      this._started = true;
      if (message.type === 'ready') return;
      if (message.requestId === this._held?.requestId) this._held = null;
      this.onmessage?.(event);
    };
    worker.onerror = (event): void => {
      this.crash ??= { started: this._started, tileId: this._held?.job.tileId ?? null };
      this.onerror?.(event);
    };
  }

  postMessage(message: unknown, transfer: Transferable[] = []): void {
    this._worker.postMessage(message, transfer);
    // Recorded after the post: one that throws never reached the worker.
    const sent = message as PntsDracoInMessage;
    if (sent.type === 'decode') this._held = sent;
  }

  terminate(): void {
    this._worker.terminate();
  }
}

/** Decodes Draco PNTS streams in one worker. */
export class PntsDracoWorkerClient {
  private readonly _worker: TrackedWorker;
  private readonly _pool: DecodeWorkerPool<PntsDracoResult>;

  /** Starts the worker; throws when it cannot be built. */
  constructor(options: PntsDracoWorkerClientOptions = {}) {
    const worker = new TrackedWorker((options.workerFactory ?? defaultWorkerFactory)());
    this._worker = worker;
    this._pool = new DecodeWorkerPool<PntsDracoResult>({
      size: 1,
      // Called once: a pool of one starts its worker here and never replaces it.
      createWorker: () => worker,
      messages: PNTS_DRACO_WORKER_MESSAGES,
    });
  }

  /**
   * Decode one tile's stream. `job.buffer` is transferred when the worker takes
   * the job: the caller reads the tile only from the buffer in the result. A
   * job rejected before the worker took it leaves the buffer intact.
   */
  readonly decode: PntsDracoDecodeFn = async (job) => {
    const { signal, ...wire } = job;
    try {
      return await this._pool.submit({
        payload: { job: wire },
        transfer: [wire.buffer],
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      signal?.throwIfAborted();
      throw err;
    }
  };

  /** How the worker died, or null while it lives. Every later decode rejects. */
  get crash(): PntsDracoWorkerCrash | null {
    return this._worker.crash;
  }

  /** Terminate the worker and reject every queued and running decode. */
  dispose(): void {
    this._pool.dispose();
  }
}
