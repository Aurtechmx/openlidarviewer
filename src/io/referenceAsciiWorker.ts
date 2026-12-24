/**
 * referenceAsciiWorker.ts: runs `asciiGridRead.ts` off the main thread. One job
 * per worker; the client terminates it to cancel.
 *
 *   in  AsciiGridRequest
 *   out { ok: true, grid } | { ok: false, error }
 */
import { readAsciiGrid, type AsciiGridRequest } from './asciiGridRead';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<AsciiGridRequest>): void => {
  if (event.origin && event.origin !== ctx.location.origin) return;
  readAsciiGrid(event.data).then(
    (grid) => ctx.postMessage({ ok: true, grid }, [grid.heights.buffer, grid.valid.buffer]),
    (err: unknown) => ctx.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
};
