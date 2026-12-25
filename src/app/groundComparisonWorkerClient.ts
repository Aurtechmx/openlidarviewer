/**
 * groundComparisonWorkerClient.ts: one worker per comparison, terminated when
 * it answers, fails or is cancelled. There is no main-thread fallback: the
 * filter would hold the page for seconds.
 */
import type { GroundComparisonRequest, GroundComparisonTraces } from '../terrain/ground/groundMethodComparison';
import { runOneJob } from '../workers/oneJob';

/** A worker that has not answered by then is stopped. */
export const COMPARISON_TIMEOUT_MS = 120_000;

/** Resolves to null when `signal` aborts. */
export function compareGroundInWorker(request: GroundComparisonRequest, signal: AbortSignal): Promise<GroundComparisonTraces | null> {
  return runOneJob({
    start: () => new Worker(new URL('./groundComparisonWorker.ts', import.meta.url), { type: 'module' }),
    request,
    transfer: [request.xyz.buffer as ArrayBuffer, request.publisherGround.buffer as ArrayBuffer],
    signal,
    timeoutMs: COMPARISON_TIMEOUT_MS,
    timeoutText: 'The comparison did not finish.',
    answer: (reply: { ok: true; traces: GroundComparisonTraces }) => reply.traces,
  });
}
