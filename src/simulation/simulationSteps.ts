/**
 * simulationSteps.ts: a simulation as a series of bounded steps.
 *
 * A kernel written as a generator `yield`s after about {@link SLICE_CELLS}
 * cells of work, with its loop state held where it is. `runSteps` runs every
 * step at once, which is the plain call; a caller on the page runs a few steps
 * at a time and gives the page back between them, and stops by not asking for
 * the next one. Both run the same code in the same order, so both give the
 * same result.
 *
 * A kernel keeps the loop of one slice in a plain inner function and the
 * generator only calls it and yields: a hot loop written in the generator's
 * own body ran about 15% slower in V8 (priority flood, 4 million cells).
 *
 * Pure: no DOM, no I/O, no clock.
 */

/** A computation that pauses at each `yield` and returns `R` when done. */
export type Steps<R> = Generator<void, R, void>;

/** Cells (or queue pops) of work between two pauses. */
export const SLICE_CELLS = 1 << 16;

/** Rows of a `cols`-wide grid in one slice, at least one. */
export function rowsPerSlice(cols: number): number {
  return Math.max(1, Math.floor(SLICE_CELLS / Math.max(1, cols)));
}

/** Run every step to the end, with no pause. */
export function runSteps<R>(steps: Steps<R>): R {
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}
