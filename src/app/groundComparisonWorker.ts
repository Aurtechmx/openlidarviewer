/**
 * groundComparisonWorker.ts: runs `terrain/ground/groundMethodComparison.ts`
 * off the main thread. One job per worker; the client terminates it to cancel.
 *
 *   in  GroundComparisonRequest   (its buffers are transferred)
 *   out { ok: true, traces } | { ok: false, error }
 */
import { compareGroundMethods, type GroundComparisonRequest } from '../terrain/ground/groundMethodComparison';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<GroundComparisonRequest>): void => {
  if (event.origin && event.origin !== ctx.location.origin) return;
  try {
    ctx.postMessage({ ok: true, traces: compareGroundMethods(event.data) });
  } catch (err) {
    ctx.postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
