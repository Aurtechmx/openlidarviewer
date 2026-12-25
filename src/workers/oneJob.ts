/**
 * oneJob.ts: run one job on a worker of its own, terminated when it
 * answers, fails, takes too long or is cancelled. There is no main-thread
 * fallback. The caller holds the `new Worker(new URL(...))` literal.
 */
interface Failure { readonly ok: false; readonly error: string }

export interface OneJob<R extends { readonly ok: true }, T> {
  readonly start: () => Worker;
  readonly request: unknown;
  readonly transfer: ArrayBuffer[];
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
  /** The error text when no answer came in time. */
  readonly timeoutText: string;
  readonly answer: (reply: R) => T;
}

/** Resolves to null when `signal` aborts. */
export function runOneJob<R extends { readonly ok: true }, T>(job: OneJob<R, T>): Promise<T | null> {
  return new Promise((resolve, reject) => {
    const { signal } = job;
    if (signal.aborted) { resolve(null); return; }
    if (typeof Worker === 'undefined') { reject(new Error('This browser has no background worker.')); return; }
    const worker = job.start();
    const end = (settle: () => void): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      worker.terminate();
      settle();
    };
    const cancel = (): void => end(() => resolve(null));
    const fail = (message: string): void => end(() => reject(new Error(message)));
    const timer = setTimeout(() => fail(job.timeoutText), job.timeoutMs);
    signal.addEventListener('abort', cancel);
    worker.onmessage = (event: MessageEvent<R | Failure>) => {
      const reply = event.data;
      if (reply.ok) end(() => resolve(job.answer(reply)));
      else fail(reply.error);
    };
    worker.onerror = () => fail('The background worker failed.');
    worker.onmessageerror = () => fail('The background worker sent an unreadable answer.');
    try {
      worker.postMessage(job.request, job.transfer);
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  });
}
