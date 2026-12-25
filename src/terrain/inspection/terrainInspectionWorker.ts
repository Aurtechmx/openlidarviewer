/**
 * terrainInspectionWorker.ts: runs `inspectTerrain.ts` off the main thread. One
 * job per worker; the client terminates it to cancel.
 *
 *   in  InspectionRequest   (its buffers are transferred)
 *   out InspectionReply
 */
import { buffersOf, runInspectionJob, type InspectionReply, type InspectionRequest } from './inspectTerrain';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (event: MessageEvent<InspectionRequest>): void => {
  if (event.origin && event.origin !== ctx.location.origin) return;
  try {
    const reply = runInspectionJob(event.data);
    ctx.postMessage(reply, buffersOf(reply));
  } catch (err) {
    ctx.postMessage({ jobId: event.data.jobId, ok: false, error: err instanceof Error ? err.message : String(err) } satisfies InspectionReply);
  }
};
