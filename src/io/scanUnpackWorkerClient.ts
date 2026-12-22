/**
 * scanUnpackWorkerClient.ts: the page side of scanUnpackWorker.ts. One worker
 * per unpack, ended when it replies, fails or is cancelled. Holds the
 * `new Worker(new URL(...))` literal, so it is a worker client in
 * `src/workers/workerRegistry.ts`.
 */
import { abortReason } from './gunzipFile';
import { unpackFailed, type UnpackMessage, type UnpackReply } from './scanUnpack';

export interface UnpackRunOptions {
  readonly signal?: AbortSignal;
  readonly onProgress?: (fraction: number) => void;
}

/** Run one unpack and resolve with its closing reply. Rejects with the signal's reason on a cancel. */
export function runScanUnpack(message: UnpackMessage, opts: UnpackRunOptions): Promise<Exclude<UnpackReply, { type: 'progress' }>> {
  const { signal } = opts;
  if (signal?.aborted) return Promise.reject(abortReason(signal));
  const worker = new Worker(new URL('./scanUnpackWorker.ts', import.meta.url), { type: 'module' });
  return new Promise<Exclude<UnpackReply, { type: 'progress' }>>((resolve, reject) => {
    const onAbort = (): void => reject(abortReason(signal!));
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onmessage = (event: MessageEvent<UnpackReply>): void => {
      if (event.data.type === 'progress') opts.onProgress?.(event.data.fraction);
      else resolve(event.data);
    };
    worker.onerror = (event: ErrorEvent): void => reject(unpackFailed(message.request, event.message));
    worker.postMessage(message);
  }).finally(() => worker.terminate());
}
