/**
 * streamMarks.ts: timing marks for the jobs of a streamed scan.
 *
 * A job is one try at putting one node on screen: demand, queue wait, read,
 * decode, transfer, first draw, and its end (disposal, cancellation or
 * failure; see `StreamStage`). A node wanted again after its try left the queue
 * is a new job, even while the mesh of the old one is still fading out. Each job has a number counted from 1. A mark holds that number, the
 * stage and two times, and nothing else: no address, file name or node id. The
 * marks stay in this page's memory, at most {@link MAX_STREAM_MARKS} of them,
 * and nothing sends them anywhere.
 *
 * Loaded only under `?streamMarks=on` (see `devFlags.ts`), which the deployed
 * build ignores. `window.__olvStreamMarks` is the recorder.
 */
import { STREAM_MARKS_SLOT, type DrawnObject, type StreamMarkSink, type StreamStage, type TimedStage } from './streamMarksHook';

/** One mark. Times are ms on the page clock; an instant has a duration of 0. */
export interface StreamMark {
  readonly job: number;
  readonly stage: StreamStage;
  readonly startMs: number;
  readonly durationMs: number;
}

/** Marks kept. Later marks are counted in {@link StreamMarks.dropped}. */
export const MAX_STREAM_MARKS = 50_000;

interface Job {
  readonly id: number;
  readonly demandedAt: number;
  dispatched: boolean;
  drawn: boolean;
  ended: boolean;
}

export class StreamMarks implements StreamMarkSink {
  private readonly _now: () => number;
  /** Held weakly: a recorder never keeps a node, request or mesh alive. */
  private readonly _jobs = new WeakMap<object, Job>();
  private _marks: StreamMark[] = [];
  private _nextId = 1;
  private _dropped = 0;

  constructor(now: () => number = () => performance.now()) {
    this._now = now;
  }

  now(): number {
    return this._now();
  }

  demand(node: object): void {
    const open = this._jobs.get(node);
    if (open && !open.ended && !open.dispatched) return;
    const at = this._now();
    const job: Job = { id: this._nextId++, demandedAt: at, dispatched: false, drawn: false, ended: false };
    this._jobs.set(node, job);
    this._add(job, 'demand', at, at);
  }

  dispatched(node: object, request: object): void {
    this.demand(node);
    const job = this._jobs.get(node)!;
    this._jobs.set(request, job);
    job.dispatched = true;
    this._add(job, 'queue', job.demandedAt, this._now());
  }

  span(key: object, stage: TimedStage, startedAt: number, endedAt: number): void {
    const job = this._jobs.get(key);
    if (job) this._add(job, stage, startedAt, endedAt);
  }

  drawable(node: object, mesh: DrawnObject): void {
    const job = this._jobs.get(node);
    if (!job) return;
    this._jobs.set(mesh, job);
    const before = mesh.onBeforeRender;
    mesh.onBeforeRender = (...args: never[]): void => {
      mesh.onBeforeRender = before;
      if (!job.drawn && !job.ended) {
        job.drawn = true;
        const at = this._now();
        this._add(job, 'first-draw', at, at);
      }
      before.apply(mesh, args);
    };
  }

  end(key: object, stage: 'disposal' | 'cancellation' | 'failure'): void {
    const job = this._jobs.get(key);
    if (!job || job.ended) return;
    job.ended = true;
    const at = this._now();
    this._add(job, stage, at, at);
  }

  /** The marks kept so far, in the order they were made. */
  marks(): readonly StreamMark[] {
    return this._marks.slice();
  }

  /** Marks not kept because the buffer was full. */
  get dropped(): number {
    return this._dropped;
  }

  /** Forget every mark. Jobs already open keep their numbers. */
  clear(): void {
    this._marks = [];
    this._dropped = 0;
  }

  private _add(job: Job, stage: StreamStage, startMs: number, endMs: number): void {
    if (this._marks.length >= MAX_STREAM_MARKS) {
      this._dropped++;
      return;
    }
    this._marks.push({ job: job.id, stage, startMs, durationMs: Math.max(0, endMs - startMs) });
  }
}

/** Install a recorder on `target`; a second call returns the first one. */
export function installStreamMarks(target: object = globalThis): StreamMarks {
  const slot = target as Record<string, unknown>;
  const existing = slot[STREAM_MARKS_SLOT];
  if (existing instanceof StreamMarks) return existing;
  const marks = new StreamMarks();
  slot[STREAM_MARKS_SLOT] = marks;
  return marks;
}
