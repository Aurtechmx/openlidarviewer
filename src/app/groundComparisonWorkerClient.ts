/**
 * groundComparisonWorkerClient.ts: one worker per comparison, terminated when
 * it answers, fails or is cancelled. There is no main-thread fallback: the
 * filter would hold the page for seconds.
 */
import type { GroundComparisonRequest, GroundComparisonTraces } from '../terrain/ground/groundMethodComparison';

type Reply = { ok: true; traces: GroundComparisonTraces } | { ok: false; error: string };

/** A worker that has not answered by then is stopped. */
export const COMPARISON_TIMEOUT_MS = 120_000;

/** Resolves to null when `signal` aborts. */
export function compareGroundInWorker(request: GroundComparisonRequest, signal: AbortSignal): Promise<GroundComparisonTraces | null> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { resolve(null); return; }
    if (typeof Worker === 'undefined') { reject(new Error('This browser has no background worker.')); return; }
    const worker = new Worker(new URL('./groundComparisonWorker.ts', import.meta.url), { type: 'module' });
    const end = (settle: () => void): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      worker.terminate();
      settle();
    };
    const cancel = (): void => end(() => resolve(null));
    const fail = (message: string): void => end(() => reject(new Error(message)));
    const timer = setTimeout(() => fail('The comparison did not finish.'), COMPARISON_TIMEOUT_MS);
    signal.addEventListener('abort', cancel);
    worker.onmessage = (event: MessageEvent<Reply>) => {
      const reply = event.data;
      if (reply.ok) end(() => resolve(reply.traces));
      else fail(reply.error);
    };
    worker.onerror = () => fail('The background worker failed.');
    worker.onmessageerror = () => fail('The background worker sent an unreadable answer.');
    try {
      worker.postMessage(request, [request.xyz.buffer as ArrayBuffer, request.publisherGround.buffer as ArrayBuffer]);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  });
}
