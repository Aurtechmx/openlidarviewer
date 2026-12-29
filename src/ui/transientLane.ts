/**
 * transientLane.ts
 *
 * The lane lets one transient card show at a time: the first to claim it
 * shows, later claimants wait (CSS hides them through `olv-lane-wait`) and
 * show in turn as each one before them is released.
 *
 * A claimant's `onFront` runs when it reaches the front, so a card that times
 * itself out starts its timer only once it is on screen. On the phone layout
 * every claim queues. Off it, only claims made with `allLayouts` queue (the
 * app toast and the one-time first-use hint, which share the bottom of the
 * stage); every other claim goes straight to the front and nothing hides it.
 *
 * A waiting card is inert, so its buttons are out of the tab order while it is
 * hidden. Release clears it; an owner that keeps a hidden card in the page
 * sets `inert` again after releasing it.
 */

import { MOBILE_LAYOUT_QUERY } from './isMobileDevice';

export interface TransientLane {
  /**
   * Queue `el`; `onFront` runs once it is the card on screen. Re-claiming a
   * queued card keeps its place. With `first` the card goes to the front and
   * the card that was showing waits behind it: its `onBack` runs then, so it
   * can stop its own timer, and its `onFront` runs again when it returns.
   */
  claim(el: HTMLElement, onFront?: () => void, opts?: ClaimOptions): void;
  /** Remove `el` from the lane and show the next card waiting, if any. */
  release(el: HTMLElement): void;
  /** The card currently shown, or null. */
  front(): HTMLElement | null;
  /** True while the lane queues every card (the phone layout). */
  active(): boolean;
}

export interface ClaimOptions {
  /** Take the front, sending the card on screen back to wait. */
  readonly first?: boolean;
  /** Runs when another card's `first` claim sends this one back to wait. */
  readonly onBack?: () => void;
  /** Queue off the phone layout too, with the other `allLayouts` cards. */
  readonly allLayouts?: boolean;
}

interface Entry { el: HTMLElement; onFront?: () => void; onBack?: () => void }

/** On a card while it waits for its turn: it is in the page and not on screen. */
export const WAIT_CLASS = 'olv-lane-wait';

export function createTransientLane(active: () => boolean): TransientLane {
  const queue: Entry[] = [];

  /** Put `entry` in front, sending the card on screen back to wait. */
  const takeFront = (entry: Entry): void => {
    const prior = queue[0];
    if (prior) {
      prior.el.classList.add(WAIT_CLASS);
      prior.el.inert = true;
      prior.onBack?.();
    }
    queue.unshift(entry);
    promote();
  };

  const promote = (): void => {
    const head = queue[0];
    if (!head) return;
    head.el.classList?.remove(WAIT_CLASS);
    head.el.inert = false;
    head.onFront?.();
  };

  return {
    claim(el, onFront, opts = {}) {
      const { first = false, onBack, allLayouts = false } = opts;
      if (!active() && !allLayouts) {
        el.classList?.remove(WAIT_CLASS);
        el.inert = false;
        onFront?.();
        return;
      }
      const at = queue.findIndex((q) => q.el === el);
      if (at >= 0) {
        const entry = queue[at];
        entry.onFront = onFront;
        entry.onBack = onBack;
        if (at === 0) onFront?.();
        else if (first) {
          queue.splice(at, 1);
          takeFront(entry);
        }
        return;
      }
      const entry: Entry = { el, onFront, onBack };
      if (first && queue.length > 0) {
        takeFront(entry);
        return;
      }
      queue.push(entry);
      if (queue.length === 1) promote();
      else {
        el.classList.add(WAIT_CLASS);
        el.inert = true;
      }
    },
    release(el) {
      el.classList?.remove(WAIT_CLASS);
      el.inert = false;
      const at = queue.findIndex((q) => q.el === el);
      if (at < 0) return;
      queue.splice(at, 1);
      if (at === 0) promote();
    },
    front() {
      return queue[0]?.el ?? null;
    },
    active,
  };
}

/**
 * Run `hide` now, or, when keyboard focus is inside `el`, once focus leaves
 * it, so a card never disappears from under the control in use. Returns a
 * function that cancels a pending hide.
 */
export function hideWhenFocusLeaves(el: HTMLElement, hide: () => void): () => void {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (!active || typeof el.contains !== 'function' || !el.contains(active)) {
    hide();
    return () => {};
  }
  const onOut = (ev: FocusEvent): void => {
    const next = ev.relatedTarget;
    if (typeof Node !== 'undefined' && next instanceof Node && el.contains(next)) return;
    el.removeEventListener('focusout', onOut);
    hide();
  };
  el.addEventListener('focusout', onOut);
  return () => el.removeEventListener('focusout', onOut);
}

let shared: TransientLane | null = null;

/** The app's one lane, active while the phone layout applies. */
export function appTransientLane(): TransientLane {
  shared ??= createTransientLane(
    () => typeof matchMedia === 'function' && matchMedia(MOBILE_LAYOUT_QUERY).matches,
  );
  return shared;
}
