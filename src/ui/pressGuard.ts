/**
 * pressGuard.ts: a list rebuilt between press and release swallows the click,
 * because the pressed node is gone. This holds a rebuild back while a press
 * that began in the list is under way and runs the latest one after the click.
 */
export interface PressGuard {
  /**
   * Run now, or after the press ends. A later call replaces a held one, so a
   * caller that rebuilds a part passes the whole rebuild as `afterPress`.
   */
  run(rebuild: () => void, afterPress?: () => void): void;
  /** Drop a held rebuild; a rebuild the caller ran itself made it stale. */
  cancel(): void;
}

/** A click follows its release at once with a mouse, and a moment later with a finger. */
const CLICK_WAIT_MS = 100;
/** The longest a rebuild waits, for a release the page is never told about. */
const LONGEST_HOLD_MS = 5_000;

/** `counts` leaves out presses that hold nothing back, such as a drag on a resize corner. */
export function createPressGuard(target: EventTarget, counts: (e: Event) => boolean = () => true): PressGuard {
  let pressed = false;
  let held: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = (): void => {
    if (pressed) return;
    const run = held;
    held = null;
    run?.();
  };
  const release = (): void => {
    pressed = false;
    clearTimeout(timer);
    window.removeEventListener('pointerup', onUp, true);
    window.removeEventListener('pointercancel', end, true);
    window.removeEventListener('click', onClick, true);
  };
  const end = (): void => { release(); flush(); };
  const onUp = (): void => { clearTimeout(timer); timer = setTimeout(end, CLICK_WAIT_MS); };
  // The control's own handler runs first, and may rebuild the list itself.
  const onClick = (): void => { release(); setTimeout(flush, 0); };

  target.addEventListener('pointerdown', (e) => {
    if (!counts(e)) return;
    if (pressed) release();
    pressed = true;
    timer = setTimeout(end, LONGEST_HOLD_MS);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', end, true);
    window.addEventListener('click', onClick, true);
  });
  return {
    run(rebuild, afterPress = rebuild) {
      if (pressed) { held = afterPress; return; }
      // A held rebuild is dropped only for one that covers it.
      const next = held ? afterPress : rebuild;
      held = null;
      next();
    },
    cancel() { held = null; },
  };
}
