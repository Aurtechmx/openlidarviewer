/**
 * Keep a list's controls in place while one of them is pressed. A redraw that
 * replaces the pressed control between press and release takes the click with
 * it, so the redraw waits until the click is over.
 */

/** A click follows its release at once with a mouse, and a moment later with a finger. */
const CLICK_WAIT_MS = 100;
/** The longest a redraw waits, for a release the page is never told about. */
const LONGEST_HOLD_MS = 5_000;

/**
 * Watch presses on `target`. The returned function says whether a press is
 * under way; when it is, `redraw` runs once the press has ended.
 */
export function holdWhilePressed(target: HTMLElement, redraw: () => void): () => boolean {
  let pressed = false;
  let waiting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = (): void => {
    if (pressed || !waiting) return;
    waiting = false;
    redraw();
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
  // The control's own handler runs first, and may redraw the list itself.
  const onClick = (): void => { release(); setTimeout(flush, 0); };

  target.addEventListener('pointerdown', () => {
    if (pressed) release();
    pressed = true;
    timer = setTimeout(end, LONGEST_HOLD_MS);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', end, true);
    window.addEventListener('click', onClick, true);
  });

  return () => {
    waiting = pressed;
    return pressed;
  };
}
