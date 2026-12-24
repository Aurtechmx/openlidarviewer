/**
 * profileSightlineWorkerClient.ts: one worker per line of sight, terminated
 * when it answers, fails or is cancelled.
 */
import type { VisibilityRequest, VisibilityTrace } from '../terrain/profileVisibility';
import { runOneJob } from '../workers/oneJob';

/** A worker that has not answered by then is stopped. */
export const SIGHTLINE_TIMEOUT_MS = 60_000;

/** Resolves to null when `signal` aborts. The request's grid arrays are handed over and cannot be read after. */
export function traceVisibilityInWorker(request: VisibilityRequest, signal: AbortSignal): Promise<VisibilityTrace | null> {
  return runOneJob({
    start: () => new Worker(new URL('./profileSightlineWorker.ts', import.meta.url), { type: 'module' }),
    request,
    transfer: [request.surface.heights.buffer as ArrayBuffer, request.surface.support.buffer as ArrayBuffer],
    signal,
    timeoutMs: SIGHTLINE_TIMEOUT_MS,
    timeoutText: 'The line of sight did not finish.',
    answer: (reply: { ok: true; trace: VisibilityTrace }) => reply.trace,
  });
}
