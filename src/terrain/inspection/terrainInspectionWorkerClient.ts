/**
 * terrainInspectionWorkerClient.ts: one worker per inspection job, terminated
 * when it answers, fails or is cancelled. An answer that names another job, or
 * that arrives after the end, is dropped. There is no main-thread fallback: a
 * large grid would hold the page for seconds.
 */
import type { DtmGrid } from '../ground/cellConfidence';
import type { RunTicket } from '../../process/runRecord';
import {
  attentionRequest, buffersOf, inspectionBudgetProblem, stepRequest,
  type Inspection, type InspectionReply, type InspectionRequest, type InspectionSource,
} from './inspectTerrain';
import type { StepPreview, StepThresholds } from './stepPreview';

/** A worker that has not answered by then is stopped. */
export const INSPECTION_TIMEOUT_MS = 180_000;

/** The grid needs more memory than one job may take. Nothing was copied. */
export class InspectionTooLargeError extends Error {
  readonly code = 'budget.exceeded';
}

type Job = Pick<RunTicket, 'jobId' | 'signal'>;
type Answer = Extract<InspectionReply, { ok: true }>;

function run(request: () => InspectionRequest, { jobId, signal }: Job): Promise<Answer | null> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { resolve(null); return; }
    if (typeof Worker === 'undefined') { reject(new Error('This browser has no background worker.')); return; }
    const worker = new Worker(new URL('./terrainInspectionWorker.ts', import.meta.url), { type: 'module' });
    let ended = false;
    const end = (settle: () => void): void => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      worker.terminate();
      settle();
    };
    const cancel = (): void => end(() => resolve(null));
    const fail = (message: string): void => end(() => reject(new Error(message)));
    const timer = setTimeout(() => fail('The inspection did not finish.'), INSPECTION_TIMEOUT_MS);
    signal.addEventListener('abort', cancel);
    worker.onmessage = (event: MessageEvent<InspectionReply>) => {
      const reply = event.data;
      if (reply.jobId !== jobId) return;
      if (reply.ok) end(() => resolve(reply));
      else fail(reply.error);
    };
    worker.onerror = () => fail('The background worker failed.');
    worker.onmessageerror = () => fail('The background worker sent an unreadable answer.');
    try {
      const message = request();
      worker.postMessage(message, buffersOf(message));
    } catch (err) {
      fail(err instanceof Error ? err.message : String(err));
    }
  });
}

function requireBudget(grid: DtmGrid): void {
  const problem = inspectionBudgetProblem(grid);
  if (problem) throw new InspectionTooLargeError(problem);
}

/** Resolves to null when the job is cancelled. Rejects with {@link InspectionTooLargeError} before any copy is made. */
export async function inspectInWorker(source: InspectionSource, job: Job): Promise<Inspection | null> {
  requireBudget(source.dtm);
  const answer = await run(() => attentionRequest(source, job.jobId), job);
  return answer?.kind === 'attention' ? answer.value : null;
}

/** The step search on the same terms as {@link inspectInWorker}. */
export async function findStepsInWorker(dtm: DtmGrid, verticalUnitToMetres: number, thresholds: StepThresholds, job: Job): Promise<StepPreview | null> {
  requireBudget(dtm);
  const answer = await run(() => stepRequest(dtm, verticalUnitToMetres, thresholds, job.jobId), job);
  return answer?.kind === 'steps' ? answer.value : null;
}
