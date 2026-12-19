/**
 * lazWriteWorker.ts: compresses a written LAS file to LAZ (`lazWrite.ts`) off
 * the main thread. A large export takes seconds of compression, which is too
 * long for a UI task.
 *
 * Contract:
 *   in  { jobId, las: ArrayBuffer }              (transferred)
 *   out { jobId, ok: true, laz: ArrayBuffer }    (transferred)
 *     | { jobId, ok: false, error }
 */
import { lasToLaz } from './lazWrite';

export interface LazWriteWorkerRequest {
  readonly jobId: number;
  readonly las: ArrayBuffer;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<LazWriteWorkerRequest>): void => {
  // A dedicated worker only receives messages from the page that created it,
  // where `origin` is empty. Refuse anything that names another origin.
  if (event.origin && event.origin !== ctx.location.origin) return;
  const msg = event.data;
  try {
    const laz = lasToLaz(new Uint8Array(msg.las));
    const buffer = laz.buffer as ArrayBuffer;
    ctx.postMessage({ jobId: msg.jobId, ok: true, laz: buffer }, [buffer]);
  } catch (err) {
    ctx.postMessage({ jobId: msg.jobId, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
