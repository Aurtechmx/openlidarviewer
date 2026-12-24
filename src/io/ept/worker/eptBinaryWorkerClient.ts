/**
 * eptBinaryWorkerClient.ts: the page side of `eptBinaryWorker.ts`.
 *
 * A thin adapter over {@link DecodeWorkerPool}, which owns request ids,
 * queueing, cancellation, worker failure and disposal. One worker: the session
 * starts with one, and no measurement asks for more.
 *
 * Holds the `new Worker(new URL(...))` literal, so it is registered in
 * `src/workers/workerRegistry.ts`. Loaded through `src/io/ept/lazyChunks.ts`.
 */
import type { DecodedChunk } from '../../copc/copcChunkDecode';
import { withFailureAction } from '../../loadErrors';
import { DecodeWorkerPool, type DecodePoolStats, type WorkerLike } from '../../workerPool/DecodeWorkerPool';
import { streamMarks } from '../../../perf/streamMarksHook';
import { eptBinaryErrorOf, type EptBinaryJob, type EptBinaryResult } from './eptBinaryProtocol';

/** Create the real module worker. Browser only. */
function defaultWorkerFactory(): WorkerLike {
  return new Worker(new URL('./eptBinaryWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
}

/** The rejection messages of the client's pool. */
export const EPT_BINARY_WORKER_MESSAGES = {
  disposed: 'The EPT decode worker has been closed.',
  failed: 'The EPT decode worker failed.',
  aborted: 'EPT decode aborted',
  queueFull: 'The EPT decode queue is full.',
} as const;

export class EptBinaryWorkerClient {
  private readonly _pool: DecodeWorkerPool<EptBinaryResult>;

  /** Starts the worker; throws when it cannot be built. */
  constructor(workerFactory: () => WorkerLike = defaultWorkerFactory) {
    this._pool = new DecodeWorkerPool<EptBinaryResult>({
      size: 1,
      createWorker: workerFactory,
      messages: EPT_BINARY_WORKER_MESSAGES,
    });
  }

  /**
   * Decode one tile. `job.buffer` is transferred. A failure of the tile rejects
   * with the error the decoder threw; a failure of the worker rejects with an
   * error that leaves the downloaded bytes good for another try.
   */
  async decodeTile(job: EptBinaryJob, signal?: AbortSignal): Promise<DecodedChunk> {
    let result: EptBinaryResult;
    try {
      result = await this._pool.submit({
        payload: { ...job, renderOrigin: [...job.renderOrigin] },
        transfer: [job.buffer],
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      throw withFailureAction(err as Error, 'retry-cached');
    }
    const marks = signal && streamMarks();
    if (marks) {
      const finishedAt = result.finishedAt - performance.timeOrigin;
      marks.span(signal, 'decode', result.startedAt - performance.timeOrigin, finishedAt);
      marks.span(signal, 'transfer', finishedAt, marks.now());
    }
    if (result.generation !== job.generation) {
      throw withFailureAction(new Error('The EPT decode worker answered for another dataset.'), 'retry-cached');
    }
    if (result.failure) throw eptBinaryErrorOf(result.failure);
    return result.chunk;
  }

  /** Whether the worker died. Every later decode rejects. */
  get broken(): boolean {
    return this.poolStats().broken;
  }

  /** Pool diagnostics. Plain numbers; no worker handle reaches the caller. */
  poolStats(): DecodePoolStats {
    return this._pool.stats();
  }

  /** Terminate the worker and reject every queued and running decode. */
  dispose(): void {
    this._pool.dispose();
  }
}
