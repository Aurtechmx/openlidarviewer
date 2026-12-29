/**
 * sessionApplied.ts: tells whoever asked for an import that it was applied later.
 *
 * An import can end without its work in the scene and still be applied: the
 * person presses Apply anyway in its message, or its own scan opens while it
 * waits. Both import the same File again.
 */
const waiting = new WeakMap<File, () => void>();

/** Run `then` once, when a later import of `file` has put its work in the scene. */
export function whenSessionApplied(file: File, then: () => void): void {
  waiting.set(file, then);
}

/** An import of `file` has ended with its work in the scene. */
export function sessionApplied(file: File): void {
  const then = waiting.get(file);
  waiting.delete(file);
  then?.();
}
