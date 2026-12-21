/**
 * pntsDracoWorkerClient.ts
 *
 * The page side of `pntsDracoWorker.ts`: one worker per tileset layer that
 * decodes the layer's Draco PNTS tiles in turn, so a burst of Draco tiles
 * leaves the main thread free. One worker holds one decoder heap, the same
 * count the page held when it decoded the tiles itself.
 *
 * A thin adapter over {@link DecodeWorkerPool}, which owns request ids,
 * queueing, cancellation, worker failure and disposal. The tile body is
 * transferred to the worker and comes back transferred with the result. An
 * aborted job rejects with its signal's reason at once; a decode already
 * running in the worker stops at its next check and its reply is dropped.
 *
 * Holds the `new Worker(new URL(...))` literal, so it is registered in
 * `src/workers/workerRegistry.ts`. Loaded through `src/io/draco/lazyChunks.ts`
 * on a layer's first Draco tile.
 */
import { DecodeWorkerPool, type WorkerLike } from '../workerPool/DecodeWorkerPool';
import type { PntsDracoDecodeFn, PntsDracoResult } from './pntsDracoProtocol';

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

/** Decodes Draco PNTS streams in one worker. */
export class PntsDracoWorkerClient {
  private readonly _pool: DecodeWorkerPool<PntsDracoResult>;

  /** Starts the worker; throws when it cannot be built. */
  constructor(options: PntsDracoWorkerClientOptions = {}) {
    this._pool = new DecodeWorkerPool<PntsDracoResult>({
      size: 1,
      createWorker: options.workerFactory ?? defaultWorkerFactory,
      messages: PNTS_DRACO_WORKER_MESSAGES,
    });
  }

  /**
   * Decode one tile's stream. `job.buffer` is transferred to the worker: the
   * caller reads the tile only from the buffer in the result.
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

  /** True once the worker is gone and cannot be replaced. */
  get broken(): boolean {
    return this._pool.stats().broken;
  }

  /** Terminate the worker and reject every queued and running decode. */
  dispose(): void {
    this._pool.dispose();
  }
}
