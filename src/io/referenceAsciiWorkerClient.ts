/**
 * referenceAsciiWorkerClient.ts: one worker per Esri ASCII Grid, terminated
 * when it answers, fails or is cancelled.
 */
import type { AsciiGridRequest, AsciiGridValues } from './asciiGridRead';
import { runOneJob } from '../workers/oneJob';

/** A worker that has not answered by then is stopped. */
export const REFERENCE_ASCII_TIMEOUT_MS = 10 * 60_000;

/** Resolves to null when `signal` aborts. */
export function readAsciiGridInWorker(request: AsciiGridRequest, signal: AbortSignal): Promise<AsciiGridValues | null> {
  return runOneJob({
    start: () => new Worker(new URL('./referenceAsciiWorker.ts', import.meta.url), { type: 'module' }),
    request,
    transfer: [],
    signal,
    timeoutMs: REFERENCE_ASCII_TIMEOUT_MS,
    timeoutText: 'The grid file was not read within ten minutes.',
    answer: (reply: { ok: true; grid: AsciiGridValues }) => reply.grid,
  });
}
