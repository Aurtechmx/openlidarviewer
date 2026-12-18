/**
 * fieldSimulationWorkerClient.ts: the page's side of
 * `fieldSimulationWorker.ts`. A runner owns one worker and one job at a time.
 *
 * A new job replaces the one in flight, and a cancel stops it: either way the
 * worker is terminated (a job is one synchronous task, so nothing else reaches
 * it) and the replaced job answers null. The inputs are copied to the worker,
 * never transferred, because the page still reads them.
 *
 * Where no worker can be started the job runs on the page, after one frame so
 * the waiting state paints first, and `onPhase` says so. There it runs in the
 * kernels' bounded steps (`simulationSteps.ts`), handing the page back about
 * every {@link PAGE_SLICE_MS} ms, and a cancel or a newer job stops it at the
 * next pause and answers null, as in a worker. A job that fails inside a
 * worker that did start rejects with the kernel's own message.
 *
 * Imported by the two labs, so it rides in their lazy chunks (`WORKER_REGISTRY`
 * entry `fieldSimulation`).
 */
import {
  flowPulseJobSteps, terrainAccessPreviewJobSteps, terrainAccessPreviewOf, terrainAccessResultOf, terrainAccessRouteJobSteps,
  type FieldSimulationJob, type FieldSimulationReply, type FlowPulseJob, type TerrainAccessPreviewJob, type TerrainAccessRouteJob,
} from './fieldSimulationJobs';
import type { FlowPulseResult, FlowRefusal } from '../../simulation/flowPulse/flowPulseRunner';
import type { TerrainAccessRefusal, TerrainAccessResult } from '../../simulation/terrainAccess/terrainAccessRunner';
import type { TerrainAccessPreview } from '../../simulation/terrainAccess/terrainAccessPreview';
import type { Steps } from '../../simulation/simulationSteps';
import { pauser } from '../pagePause';

/** Where a job is: handed to the worker, computing there, or computing on the page. */
export type FieldSimulationPhase = 'sent' | 'computing' | 'on-page';
export type PhaseListener = (phase: FieldSimulationPhase) => void;

type Message =
  | { jobId: number; type: 'started' }
  | { jobId: number; type: 'done'; reply: FieldSimulationReply }
  | { jobId: number; type: 'failed'; error: string };

export interface FieldSimulationRunner {
  /** Each resolves to null when the job was cancelled or replaced by a newer one. */
  flowPulse(job: FlowPulseJob, onPhase?: PhaseListener): Promise<FlowPulseResult | FlowRefusal | null>;
  terrainAccessPreview(job: TerrainAccessPreviewJob, onPhase?: PhaseListener): Promise<TerrainAccessPreview | TerrainAccessRefusal | null>;
  /** `preview` is the map the caller holds; it never leaves the page. */
  terrainAccessRoute(
    job: TerrainAccessRouteJob, preview: TerrainAccessPreview | null, onPhase?: PhaseListener,
  ): Promise<TerrainAccessResult | TerrainAccessRefusal | null>;
  /** Stop the job in flight, if any. True when there was one. */
  cancel(): boolean;
  /** Stop the job in flight and free the worker. */
  dispose(): void;
}

/** Work on the page between two pauses, in milliseconds. */
export const PAGE_SLICE_MS = 12;

export interface FieldSimulationRunnerOptions {
  /** Work on the page between two pauses; {@link PAGE_SLICE_MS} when absent. */
  readonly pageSliceMs?: number;
  /** How the page is handed back between slices; a message-channel turn when absent. */
  readonly pause?: () => Promise<void>;
}

interface Pending {
  readonly id: number;
  readonly settle: (reply: FieldSimulationReply | null) => void;
  readonly fail: (err: Error) => void;
  readonly onPage: () => void;
  readonly onPhase: PhaseListener | undefined;
}

const nextFrame = (): Promise<void> => new Promise((resolve) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
  else setTimeout(resolve, 0);
});

export function createFieldSimulationRunner(options: FieldSimulationRunnerOptions = {}): FieldSimulationRunner {
  const sliceMs = options.pageSliceMs ?? PAGE_SLICE_MS;
  let worker: Worker | null = null;
  /** The worker has answered at least once, so its script loaded. */
  let spoke = false;
  /** No worker can be started here: every later job runs on the page. */
  let unavailable = typeof Worker === 'undefined';
  let jobs = 0;
  let pending: Pending | null = null;

  const terminate = (): void => {
    worker?.terminate();
    worker = null;
    spoke = false;
  };

  const stop = (): boolean => {
    if (!pending) return false;
    const old = pending;
    pending = null;
    terminate();
    old.settle(null);
    return true;
  };

  function start(): Worker {
    const w = new Worker(new URL('./fieldSimulationWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<Message>) => {
      spoke = true;
      const msg = event.data;
      if (!pending || msg.jobId !== pending.id) return;
      if (msg.type === 'started') { pending.onPhase?.('computing'); return; }
      const done = pending;
      pending = null;
      if (msg.type === 'done') done.settle(msg.reply);
      else done.fail(new Error(msg.error));
    };
    const broken = (): void => {
      const failed = pending;
      const loaded = spoke;
      terminate();
      if (!failed) return;
      // A worker that never answered did not load: run here instead.
      if (!loaded) { unavailable = true; failed.onPage(); return; }
      pending = null;
      failed.fail(new Error('The background worker stopped before it finished'));
    };
    w.onerror = broken;
    w.onmessageerror = broken;
    return w;
  }

  /**
   * Run job `id`'s steps on the page to the end, pausing whenever a slice has
   * taken `sliceMs`. Null when, at a pause, another job is pending or none is.
   */
  async function runOnPage<R>(id: number, steps: Steps<R>): Promise<R | null> {
    const channel = pauser();
    const pause = options.pause ?? channel.pause;
    try {
      let until = performance.now() + sliceMs;
      for (;;) {
        const step = steps.next();
        if (step.done) return step.value;
        if (performance.now() < until) continue;
        await pause();
        if (pending?.id !== id) return null;
        until = performance.now() + sliceMs;
      }
    } finally {
      channel.close();
    }
  }

  /** Run `job` in the worker, or `inPage`'s steps here when there is none. */
  function run<R>(
    job: FieldSimulationJob,
    inPage: () => Steps<R>,
    fromReply: (reply: FieldSimulationReply) => R,
    onPhase: PhaseListener | undefined,
  ): Promise<R | null> {
    stop();
    const id = ++jobs;
    return new Promise<R | null>((resolve, reject) => {
      const onPage = (): void => {
        if (pending?.id !== id) return;
        onPhase?.('on-page');
        void nextFrame().then(async () => {
          if (pending?.id !== id) return;
          try {
            const value = await runOnPage(id, inPage());
            // A cancel or a newer job has already answered null.
            if (pending?.id !== id) return;
            pending = null;
            resolve(value);
          } catch (err) {
            if (pending?.id !== id) return;
            pending = null;
            reject(err);
          }
        });
      };
      pending = {
        id, onPage, onPhase, fail: reject,
        settle: (reply) => {
          if (reply === null) { resolve(null); return; }
          try { resolve(fromReply(reply)); } catch (err) { reject(err); }
        },
      };
      if (unavailable) { onPage(); return; }
      try {
        worker ??= start();
        worker.postMessage({ jobId: id, job });
        onPhase?.('sent');
      } catch {
        terminate();
        unavailable = true;
        onPage();
      }
    });
  }

  const wrong = (): never => { throw new Error('The background worker answered a different job'); };

  return {
    flowPulse: (job, onPhase) => run(
      job, () => flowPulseJobSteps(job),
      (reply) => (reply.kind === 'flow-pulse' ? reply.outcome : wrong()), onPhase,
    ),
    terrainAccessPreview: (job, onPhase) => run(
      job, () => terrainAccessPreviewJobSteps(job),
      (reply) => (reply.kind === 'terrain-access-preview' ? terrainAccessPreviewOf(reply) : wrong()), onPhase,
    ),
    terrainAccessRoute: (job, preview, onPhase) => run(
      job, () => terrainAccessRouteJobSteps(job, preview),
      (reply) => (reply.kind === 'terrain-access-route' ? terrainAccessResultOf(reply, preview) : wrong()), onPhase,
    ),
    cancel: stop,
    dispose: () => { stop(); terminate(); },
  };
}
