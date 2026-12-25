/**
 * The seam between the streaming path and the streaming job marks.
 *
 * The recorder (`streamMarks.ts`) is a lazy chunk loaded only under
 * `?streamMarks=on`. The streaming path imports this module: with no recorder
 * installed each call site is one property read and a null check.
 */

/**
 * What a streaming job can be marked with. `decode-request` runs from the end of
 * the read to the decoded tile being back on the page, for every format and
 * path; in a worker that includes starting it, waiting for it and both ways
 * there and back. `decode` is the decoder's own run, on the page or inside the
 * worker, and `transfer` the way back from the worker. Only binary EPT tiles
 * report those two; COPC and LASzip tiles have the request alone.
 */
export type StreamStage =
  | 'demand'
  | 'queue'
  | 'read'
  | 'decode'
  | 'transfer'
  | 'decode-request'
  | 'first-draw'
  | 'disposal'
  | 'cancellation'
  | 'failure';

/** The stages with a start and an end. */
export type TimedStage = 'read' | 'decode' | 'transfer' | 'decode-request';

/** A mesh the renderer calls back when it draws it. */
export interface DrawnObject {
  onBeforeRender: (...args: never[]) => void;
}

/**
 * What the streaming path reports into. Jobs are named by objects (a node, the
 * abort signal of one request, a mesh), never by a string, so the recorder is
 * given nothing it could write down.
 */
export interface StreamMarkSink {
  /** The clock spans are measured on, in ms. */
  now(): number;
  /** The view asked for `node`: opens a job unless one is still waiting to start. */
  demand(node: object): void;
  /** The wait for a decode slot is over; `request` stands for the job from here on. */
  dispatched(node: object, request: object): void;
  /** One timed stage of the job behind `key`. */
  span(key: object, stage: TimedStage, startedAt: number, endedAt: number): void;
  /** `mesh` holds the job's points; its first draw is marked when it happens. */
  drawable(node: object, mesh: DrawnObject): void;
  /** The job behind `key` ended. A second end is ignored. */
  end(key: object, stage: 'disposal' | 'cancellation' | 'failure'): void;
}

/** The global slot the recorder installs itself in. */
export const STREAM_MARKS_SLOT = '__olvStreamMarks';

/** The installed recorder, or undefined when nothing is recording. */
export function streamMarks(): StreamMarkSink | undefined {
  return (globalThis as Record<string, unknown>)[STREAM_MARKS_SLOT] as StreamMarkSink | undefined;
}

/** Run a tile's decoder on this thread, marking its time for the job behind `key`. */
export function markedDecode<T>(key: object | undefined, decode: () => T): T {
  const marks = key && streamMarks();
  if (!marks) return decode();
  const from = marks.now();
  try {
    return decode();
  } finally {
    marks.span(key, 'decode', from, marks.now());
  }
}
