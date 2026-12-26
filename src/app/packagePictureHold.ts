/**
 * packagePictureHold.ts: keeps marks that show recorded positions out of the
 * picture in a review package: the markers of a checkpoint review and the cells
 * selected in Inspect terrain. The package lists each record it holds, and the
 * picture adds none. A flight path is kept out only when the author leaves it
 * out of the package.
 */
interface MarkOwner {
  /** What the package preview says when these marks were left out. */
  readonly note: string;
  /** Whether the marks are in the scene. */
  readonly shown: () => boolean;
  /** Draw or remove the marks, by `shown` and `marksHeldBack`. */
  readonly redraw: () => void;
}

const owners = new Set<MarkOwner>();
let holds = 0;

/** Add marks that a package picture leaves out. Returns what takes them off the list. */
export function ownSceneMarks(o: MarkOwner): () => void {
  owners.add(o);
  return () => { owners.delete(o); };
}

export const marksHeldBack = (): boolean => holds > 0;

/** Call every redraw, the ones after a failing one too. Returns what was thrown, in order. */
function redrawEach(redraws: Iterable<() => void>): unknown[] {
  const thrown: unknown[] = [];
  for (const redraw of redraws) {
    try {
      redraw();
    } catch (e) {
      thrown.push(e);
    }
  }
  return thrown;
}

/**
 * Run `take` between `raise` and `lower`, with a redraw after each. `lower` and
 * its redraw run once on every path, so a redraw or a capture that throws does
 * not leave the scene held back. `take` does not run when the first redraw
 * throws. The first error thrown is the one rethrown.
 */
async function held<T>(raise: () => void, lower: () => void, redraw: () => unknown[], take: () => Promise<T>): Promise<T> {
  raise();
  const thrown = redraw();
  let value: T | undefined;
  if (thrown.length === 0) {
    try {
      value = await take();
    } catch (e) {
      thrown.push(e);
    }
  }
  lower();
  thrown.push(...redraw());
  if (thrown.length > 0) throw thrown[0];
  return value as T;
}

const redrawAll = (): unknown[] => redrawEach([...owners].map((o) => () => o.redraw()));

/** Run `take` with none of these marks in the scene. `leftOut` has a note for each kind that was shown. */
export async function withoutSceneMarks<T>(take: () => Promise<T>): Promise<{ readonly value: T; readonly leftOut: readonly string[] }> {
  const leftOut = [...owners].filter((o) => o.shown()).map((o) => o.note);
  const value = await held(() => { holds++; }, () => { holds--; }, redrawAll, take);
  return { value, leftOut };
}

let pathHolds = 0;
let redrawPath = (): void => {};

/** Name what draws the flight path again, or hides it while {@link flightPathHeldBack}. */
export function ownFlightPath(redraw: () => void): void {
  redrawPath = redraw;
}

export const flightPathHeldBack = (): boolean => pathHolds > 0;

/** Run `take` with no flight path in the scene. */
export async function withoutFlightPath<T>(take: () => Promise<T>): Promise<T> {
  return held(() => { pathHolds++; }, () => { pathHolds--; }, () => redrawEach([redrawPath]), take);
}
