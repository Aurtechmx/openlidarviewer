/**
 * profileSightlineWorker.ts: runs `terrain/profileVisibility.ts` off the main
 * thread. One job per worker; the client terminates it to cancel.
 *
 *   in  VisibilityRequest   (its grid buffers are transferred)
 *   out { ok: true, trace } | { ok: false, error }
 */
import { traceVisibility, type VisibilityRequest } from '../terrain/profileVisibility';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<VisibilityRequest>): void => {
  if (event.origin && event.origin !== ctx.location.origin) return;
  try {
    const trace = traceVisibility(event.data);
    ctx.postMessage({ ok: true, trace }, Object.values(trace.contacts).map((a: Uint8Array | Uint32Array | Float64Array) => a.buffer as ArrayBuffer));
  } catch (err) {
    ctx.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
