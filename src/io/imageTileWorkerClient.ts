/**
 * imageTileWorkerClient.ts: the page side of `imageTileWorker.ts`. One worker
 * serves every image drawn in windows.
 *
 * An aborted request settles when the worker answers it, so the memory reserved
 * for it is not given out while the worker may still hold it. When the worker
 * fails, every request in progress rejects and later ones are refused.
 */
import type { Stretch } from './geotiffRead';
import type { WorkerLike } from './workerPool/DecodeWorkerPool';
import { TileReadError, type DrawnWindow, type TiledImageInfo, type TileMessage, type TileReply, type TileRequest, type TileSource, type TileWindow } from './imageTileProtocol';

function createWorker(): WorkerLike {
  return new Worker(new URL('./imageTileWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
}

interface Waiting {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly release: () => void;
}

export class ImageTileWorkerClient {
  private readonly worker: WorkerLike;
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 0;
  private stopped: TileReadError | null = null;

  constructor(workerFactory: () => WorkerLike = createWorker) {
    this.worker = workerFactory();
    this.worker.onmessage = (event): void => {
      const reply = event.data as TileReply;
      const w = this.waiting.get(reply.id);
      if (!w) return;
      this.waiting.delete(reply.id);
      w.release();
      if (reply.ok) w.resolve(reply.value);
      else w.reject(new TileReadError(reply.code, reply.error));
    };
    this.worker.onerror = (): void => this.stop(new TileReadError('worker', 'The image reader stopped. Remove the image layer and open it again.'));
  }

  get failed(): boolean {
    return this.stopped !== null;
  }

  /** Requests the worker has not answered. */
  get pending(): number {
    return this.waiting.size;
  }

  open(session: string, source: TileSource, signal?: AbortSignal): Promise<TiledImageInfo> {
    return this.send({ kind: 'open', session, source }, signal) as Promise<TiledImageInfo>;
  }

  /** Windows of one image, answered together. */
  windows(session: string, windows: readonly TileWindow[], stretch: Stretch | null, signal?: AbortSignal): Promise<readonly DrawnWindow[]> {
    return this.send({ kind: 'windows', session, windows, stretch }, signal) as Promise<readonly DrawnWindow[]>;
  }

  /** The stretch of a window's own values, or null when it shows none. */
  stretch(session: string, window: TileWindow, signal?: AbortSignal): Promise<Stretch | null> {
    return this.send({ kind: 'stretch', session, window }, signal) as Promise<Stretch | null>;
  }

  close(session: string): void {
    if (!this.stopped) this.worker.postMessage({ kind: 'close', session } satisfies TileMessage);
  }

  dispose(): void {
    this.stop(new TileReadError('aborted', 'The image reader is closed.'));
  }

  private stop(reason: TileReadError): void {
    if (this.stopped) return;
    this.stopped = reason;
    this.worker.terminate();
    for (const w of this.waiting.values()) {
      w.release();
      w.reject(reason);
    }
    this.waiting.clear();
  }

  private send(request: TileRequest, signal?: AbortSignal): Promise<unknown> {
    if (this.stopped) return Promise.reject(this.stopped);
    if (signal?.aborted) return Promise.reject(new TileReadError('aborted', 'The read was stopped.'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const onAbort = (): void => this.worker.postMessage({ kind: 'cancel', id } satisfies TileMessage);
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.set(id, { resolve, reject, release: () => signal?.removeEventListener('abort', onAbort) });
      try {
        this.worker.postMessage({ ...request, id } satisfies TileMessage);
      } catch (e) {
        this.waiting.delete(id);
        signal?.removeEventListener('abort', onAbort);
        reject(new TileReadError('failed', e instanceof Error ? e.message : String(e)));
      }
    });
  }
}
