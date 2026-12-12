/**
 * fieldSimulationWorker.ts: runs Flow Pulse and Terrain Access jobs
 * (`fieldSimulationJobs.ts`) off the main thread. One job at a time; the
 * client terminates the worker to cancel, because a job is one synchronous
 * task and nothing else reaches it.
 *
 *   in  { jobId, job }
 *   out { jobId, type: 'started' }
 *       { jobId, type: 'done', reply }      (the reply's own buffers are transferred)
 *       { jobId, type: 'failed', error }
 *
 * The worker keeps the last Terrain Access preview it built, so the route
 * search that follows does not prepare the grid again.
 */
import { handleFieldSimulationJob, type FieldSimulationJob, type FieldSimulationJobState } from './fieldSimulationJobs';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const state: FieldSimulationJobState = { preview: null };

ctx.onmessage = (event: MessageEvent<{ jobId: number; job: FieldSimulationJob }>): void => {
  // A dedicated worker only receives messages from the page that created it,
  // where `origin` is empty. Refuse anything that names another origin.
  if (event.origin && event.origin !== ctx.location.origin) return;
  const { jobId, job } = event.data;
  ctx.postMessage({ jobId, type: 'started' });
  try {
    const { reply, transfer } = handleFieldSimulationJob(job, state);
    ctx.postMessage({ jobId, type: 'done', reply }, transfer);
  } catch (err) {
    ctx.postMessage({ jobId, type: 'failed', error: err instanceof Error ? err.message : String(err) });
  }
};
