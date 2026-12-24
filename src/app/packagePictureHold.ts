/**
 * packagePictureHold.ts: keeps marks that show recorded positions out of the
 * picture in a review package: the markers of a checkpoint review and the cells
 * selected in Inspect terrain. The package lists each record it holds, and the
 * picture adds none.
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
