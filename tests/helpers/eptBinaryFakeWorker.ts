/**
 * The real module of the binary EPT decode worker, run in this process behind
 * the Worker surface. Messages are cloned with their transfer lists, so a
 * buffer that a real worker would take is detached here as well.
 */
import type { WorkerLike } from '../../src/io/workerPool/DecodeWorkerPool';

export interface FakeWorker extends WorkerLike {
  readonly posted: { type: string; requestId: number; generation?: number }[];
  /** The worker's replies: their type and how many buffers each transferred. */
  readonly replies: { type: string; transferred: number }[];
  terminated: boolean;
  /** Fire the worker's error event, as a crash does. */
  crash(): void;
  /** Deliver the messages held back while `hold` was set. */
  flush(): void;
  hold: boolean;
  /** The origin its messages state. A page's own worker messages state none. */
  origin: string;
  /** Change a reply before the page sees it. */
  alter?: (reply: Record<string, unknown>) => Record<string, unknown>;
}

interface Scope {
  readonly location: { readonly origin: string };
  onmessage: ((event: { data: unknown; origin: string }) => void) | null;
  postMessage: (message: unknown, transfer?: ArrayBuffer[]) => void;
}

let sequence = 0;

export async function eptBinaryFakeWorker(): Promise<FakeWorker> {
  const scope: Scope = { location: { origin: 'https://viewer.test' }, onmessage: null, postMessage: () => {} };
  const globals = globalThis as unknown as { self: unknown };
  const before = globals.self;
  globals.self = scope;
  try {
    await import(/* @vite-ignore */ `../../src/io/ept/worker/eptBinaryWorker.ts?copy=${++sequence}`);
  } finally {
    globals.self = before;
  }
  const held: (() => void)[] = [];
  const worker: FakeWorker = {
    posted: [],
    replies: [],
    terminated: false,
    hold: false,
    origin: '',
    onmessage: null,
    onerror: null,
    postMessage(message, transfer = []) {
      const copy = structuredClone(message, { transfer });
      worker.posted.push(copy as FakeWorker['posted'][number]);
      const deliver = (): void => { if (!worker.terminated) scope.onmessage?.({ data: copy, origin: worker.origin }); };
      // A cancel overtakes a decode still held back, as it does in a busy worker.
      if (worker.hold && (copy as { type: string }).type === 'decode') held.push(deliver);
      else setTimeout(deliver, 0);
    },
    terminate() { worker.terminated = true; },
    crash() { worker.onerror?.(new Event('error')); },
    flush() { worker.hold = false; for (const deliver of held.splice(0)) deliver(); },
  };
  scope.postMessage = (message, transfer = []) => {
    const copy = structuredClone(message, { transfer }) as Record<string, unknown>;
    worker.replies.push({ type: copy.type as string, transferred: transfer.length });
    worker.onmessage?.({ data: worker.alter ? worker.alter(copy) : copy } as MessageEvent);
  };
  return worker;
}
