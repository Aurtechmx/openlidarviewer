/**
 * sceneWhole.ts: which steps of an open leave the scene as it is.
 *
 * An attach changes the stream, the layers, the CRS and who owns the work one
 * after the other, so a session read in between describes no scan, and the
 * recovery journal stores nothing while a file opens. Reading a file, hashing
 * it and building its index change none of these, and take minutes for a large
 * file. The opening code runs those steps through {@link whileSceneWhole}, and
 * the journal stores the work placed during them. A step that is not run
 * through it keeps the journal waiting.
 */
let running = 0;

/** Run a step of an open that leaves the scene as it is. */
export async function whileSceneWhole<T>(step: () => Promise<T>): Promise<T> {
  running += 1;
  try {
    return await step();
  } finally {
    running -= 1;
  }
}

/** Whether such a step is running. */
export const sceneIsWhole = (): boolean => running > 0;
