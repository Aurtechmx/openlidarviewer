/**
 * deriveClassificationWorker.ts
 *
 * Off-thread host for the unsupervised classifier so deriving a class for a
 * multi-million-point cloud never freezes the UI. Mirrors the terrain-core /
 * COPC-decode worker contract:
 *
 *   in  { jobId, positions: ArrayBuffer, n, options }
 *   out { jobId, phase }                     (progress, any number)
 *       { jobId, ok: true,  result }         (the DeriveClassificationResult)
 *       { jobId, ok: false, error }
 *
 * The positions buffer arrives as an ArrayBuffer (already copied/transferred by
 * the client, so the worker owns it) and is viewed as a Float32Array WITHOUT
 * copying. The result crosses whole, so a field added to it needs no second
 * list here or in the client; its `codes` buffer is transferred back zero-copy.
 *
 * {@link deriveClassification} is pure (no DOM, no three.js), so it imports
 * cleanly here. The main-thread fallback in {@link deriveClassificationAsync}
 * is the correctness backbone; this worker is the responsiveness optimisation.
 */

import { deriveClassification } from './deriveClassification';
import type { DeriveClassificationOptions } from './deriveClassification';

/** One classify request, as the client posts it. */
export interface ClassifyMessage {
  jobId: number;
  positions: ArrayBuffer;
  n: number;
  options: DeriveClassificationOptions;
}

/**
 * Run one request and post its progress and its reply through `post`. The
 * result is plain data (typed arrays, numbers, strings and plain objects), so
 * it structured-clones as it is; only its codes buffer is transferred.
 */
export function handleClassifyMessage(
  data: ClassifyMessage,
  post: (message: unknown, transfer?: Transferable[]) => void,
): void {
  const { jobId, positions, n, options } = data;
  try {
    const pos = new Float32Array(positions, 0, n * 3);
    // Each pipeline phase goes back as a progress message (distinct from the
    // final ok/error reply) so the UI can show a live status.
    const result = deriveClassification(pos, n, options, (phase, fraction) => {
      post(fraction === undefined ? { jobId, phase } : { jobId, phase, fraction });
    });
    post({ jobId, ok: true, result }, [result.codes.buffer]);
  } catch (err) {
    post({ jobId, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
}

// Installed only inside a worker scope, so the handler can be imported and
// tested where there is none.
const scope = (globalThis as { self?: DedicatedWorkerGlobalScope }).self;
if (scope && typeof (globalThis as { window?: unknown }).window === 'undefined') {
  scope.onmessage = (event: MessageEvent<ClassifyMessage>): void => {
    handleClassifyMessage(event.data, (message, transfer) => scope.postMessage(message, transfer ?? []));
  };
}
