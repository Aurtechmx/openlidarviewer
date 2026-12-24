/**
 * heldResult.ts: a place for the last result of one kind, kept while the
 * terrain it was made on is the one on screen.
 */
export interface HeldResult<T> {
  /** Hold `value` in place of the one before. `onChange` tells when the terrain result may have changed. */
  readonly hold: (value: T, onChange?: (fn: () => void) => () => void) => void;
  /** The held value, or null when there is none for the terrain on screen. */
  readonly current: () => T | null;
  /** Hold nothing. */
  readonly drop: () => void;
}

export function heldResult<T extends { readonly isStale: () => boolean }>(): HeldResult<T> {
  let held: T | null = null;
  let leave: (() => void) | null = null;
  const drop = (): void => {
    held = null;
    leave?.();
    leave = null;
  };
  const current = (): T | null => {
    if (held?.isStale()) drop();
    return held;
  };
  return {
    current,
    drop,
    hold(value, onChange) {
      drop();
      held = value;
      leave = onChange?.(() => { current(); }) ?? null;
    },
  };
}
