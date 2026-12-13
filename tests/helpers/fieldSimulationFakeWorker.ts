/**
 * fieldSimulationFakeWorker.ts: a stand-in for `fieldSimulationWorker.ts` that
 * answers when the test says so, through the real job handler and
 * `structuredClone`, and a recording DOM whose buttons can be clicked.
 */
import {
  handleFieldSimulationJob, type FieldSimulationJob, type FieldSimulationJobState,
} from '../../src/app/fieldSimulation/fieldSimulationJobs';
import { RecordingEl } from './recordingDom';

export class FakeFieldWorker {
  static all: FakeFieldWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminated = false;
  posted: { message: { jobId: number; job: FieldSimulationJob }; transfer: unknown }[] = [];
  private readonly state: FieldSimulationJobState = { preview: null };
  constructor() { FakeFieldWorker.all.push(this); }
  static last(): FakeFieldWorker { return FakeFieldWorker.all[FakeFieldWorker.all.length - 1]; }
  postMessage(message: { jobId: number; job: FieldSimulationJob }, transfer?: unknown): void {
    this.posted.push({ message: structuredClone(message), transfer });
  }
  terminate(): void { this.terminated = true; }
  newest(): { jobId: number; job: FieldSimulationJob } { return this.posted[this.posted.length - 1].message; }
  /** Answer the newest job the way the real worker does. */
  answer(): void {
    const { jobId, job } = this.newest();
    this.onmessage!({ data: { jobId, type: 'started' } });
    const { reply, transfer } = handleFieldSimulationJob(job, this.state);
    this.onmessage!({ data: structuredClone({ jobId, type: 'done', reply }, { transfer }) });
  }
  fail(error: string): void {
    this.onmessage!({ data: { jobId: this.newest().jobId, type: 'failed', error } });
  }
}

type Listening = RecordingEl & { __on?: Record<string, ((e: unknown) => void)[]> };

/** Make the recording DOM keep listeners, so `press` can fire a click. Returns the undo. */
export function recordListeners(): () => void {
  const proto = RecordingEl.prototype as unknown as { addEventListener: unknown };
  const original = proto.addEventListener;
  proto.addEventListener = function (this: Listening, type: string, fn: (e: unknown) => void): void {
    ((this.__on ??= {})[type] ??= []).push(fn);
  };
  return () => { proto.addEventListener = original; };
}

export function press(node: RecordingEl | null): void {
  if (!node) throw new Error('nothing to press');
  const target = node as Listening & { onclick?: ((e: unknown) => unknown) | null };
  const event = { preventDefault() {}, stopPropagation() {}, target: node, currentTarget: node };
  for (const fn of target.__on?.click ?? []) fn(event);
  void target.onclick?.(event);
}

/** Let promise callbacks and zero-delay timers run. */
export async function settle(turns = 5): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
}
