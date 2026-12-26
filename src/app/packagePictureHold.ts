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

const redrawAll = (): void => { for (const o of owners) o.redraw(); };

/** Run `take` with none of these marks in the scene. `leftOut` has a note for each kind that was shown. */
export async function withoutSceneMarks<T>(take: () => Promise<T>): Promise<{ readonly value: T; readonly leftOut: readonly string[] }> {
  const leftOut = [...owners].filter((o) => o.shown()).map((o) => o.note);
  holds++;
  redrawAll();
  try {
    return { value: await take(), leftOut };
  } finally {
    holds--;
    redrawAll();
  }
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
  pathHolds++;
  redrawPath();
  try {
    return await take();
  } finally {
    pathHolds--;
    redrawPath();
  }
}
