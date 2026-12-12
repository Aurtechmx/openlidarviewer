/**
 * activeToolIndicator.ts
 *
 * The small pill near the bottom of the viewport that says which pointer tool
 * owns the clicks: "Measuring distance", "Drawing box", "Adding annotation",
 * "Inspecting points". It shows nothing while the scene is only being orbited.
 *
 * The pill owns no tool state. It renders what {@link ActiveToolSnapshot}
 * says, and that snapshot is read from the controllers each time (see
 * `app/activeToolStatus.ts`). Its actions call back into the controller:
 * Finish appears only for a tool whose controller has a finish operation open
 * (a polyline or area draft), and Cancel runs the same exit Esc runs, so the
 * keyboard path and the button cannot disagree.
 *
 * Display state that persists after a tool is done (clipping on) is a separate
 * secondary chip, never written as an operation in progress.
 *
 * The step-by-step instruction stays in each tool's own hint bar; the pill
 * carries the mode and its actions, so no sentence is shown twice.
 *
 * Finish is the pill's one bright button (a go pill); Move view and Cancel are
 * quiet text buttons.
 *
 * Move view pauses the tool so a drag, pinch or two-finger pan moves the
 * camera and the draft stays open, as holding Space does on a keyboard. It is
 * a toggle (aria-pressed) sized for a thumb; leaving the tool turns it off.
 *
 * Pure DOM via {@link el}; unit-testable against the live fake document.
 */

import { el } from './dom';
import { goMark } from './litGo';

/** The pointer tool that owns the scene's clicks right now. */
export interface ActiveToolMode {
  /** Stable identity of the mode (tool plus kind), e.g. `measure:area`. */
  readonly key: string;
  /** What the pointer is doing, e.g. "Measuring area". */
  readonly label: string;
  /** Present only when the controller has an operation it can finish now. */
  readonly finish?: (() => void) | null;
  /** The controller's own exit: the same path Esc takes. */
  readonly cancel: () => void;
  /** Cancel's text when it does less than leave, e.g. "Clear draft". Default "Cancel". */
  readonly cancelLabel?: string;
  /** Progress shown beside the label but not announced, e.g. "4 points". */
  readonly detail?: string;
  /** Whether the tool is paused so the view can move. */
  readonly paused?: boolean;
  /** Pause or resume the tool; absent for a tool that cannot pause. */
  readonly setPaused?: ((on: boolean) => void) | null;
}

export interface ActiveToolSnapshot {
  readonly mode: ActiveToolMode | null;
  /** Persistent display state shown beside an active mode, e.g. "Clip on". */
  readonly chips: readonly string[];
}

export interface ActiveToolIndicator {
  readonly element: HTMLElement;
  /** Redraw from a snapshot. A null mode hides the pill. */
  update(snapshot: ActiveToolSnapshot): void;
  /** Hide the pill and forget the last mode (scan closed). */
  clear(): void;
  /** Detach the button listeners. */
  dispose(): void;
}

const IDLE: ActiveToolSnapshot = { mode: null, chips: [] };

export function createActiveToolIndicator(): ActiveToolIndicator {
  const label = el('span', { className: 'olv-ati-label' });
  const status = el('span', { className: 'olv-ati-status' }, [label]);
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');
  const detail = el('span', { className: 'olv-ati-detail' });
  const chips = el('span', { className: 'olv-ati-chips' });
  // The key caps are drawn from data-key by CSS, so they are not part of the
  // buttons' text: the visible label leads the accessible name, and the
  // shortcut is in that name and in aria-keyshortcuts.
  const keyCap = (k: string): HTMLElement => {
    const cap = el('kbd', { className: 'olv-ati-key olv-key' });
    cap.dataset.key = k;
    cap.setAttribute('aria-hidden', 'true');
    return cap;
  };
  const move = el('button', { className: 'olv-ati-btn olv-ati-move olv-lt-quiet', type: 'button', tip: 'Move the view without leaving the tool; the shape stays open. Press again to go on (or hold Space)' }, [el('span', { text: 'Move view' }), keyCap('Space')]);
  move.setAttribute('aria-pressed', 'false');
  const finish = el('button', { className: 'olv-ati-btn olv-ati-finish olv-lt-go', type: 'button', tip: 'Finish the open measurement (Enter, or double-click)' }, [goMark('tick'), el('span', { text: 'Finish' }), keyCap('Enter')]);
  finish.setAttribute('aria-keyshortcuts', 'Enter');
  const cancel = el('button', { className: 'olv-ati-btn olv-ati-cancel olv-lt-quiet', type: 'button', tip: 'Leave the tool and return to navigation (Esc). In Measure with a shape open, clear the shape first' });
  const cancelText = el('span', { text: 'Cancel' });
  cancel.append(cancelText, keyCap('Esc'));
  cancel.setAttribute('aria-keyshortcuts', 'Escape');
  // The count sits beside the status, not in it, so a placed point is not announced.
  const head = el('span', { className: 'olv-ati-head' }, [status, detail]);
  const element = el('div', { className: 'olv-ati olv-hidden' }, [head, chips, move, finish, cancel]);
  element.setAttribute('role', 'group');
  element.setAttribute('aria-label', 'Active tool');

  let current: ActiveToolSnapshot = IDLE;
  let lastChips = '';
  const onFinish = (): void => { current.mode?.finish?.(); };
  const onCancel = (): void => { current.mode?.cancel(); };
  const onMove = (): void => {
    const m = current.mode;
    if (!m?.setPaused) return;
    m.setPaused(!m.paused);
    // Show the new state at once; the next read confirms it from the viewer.
    setAttr(move, 'aria-pressed', m.paused ? 'false' : 'true');
  };
  finish.addEventListener('click', onFinish);
  cancel.addEventListener('click', onCancel);
  move.addEventListener('click', onMove);

  /**
   * Every write is conditional: the pill shares the overlay with observers
   * (the tools' bars, layout guards), and a write that changes nothing still
   * queues a mutation record, which could start a ping-pong.
   */
  const setAttr = (n: HTMLElement, k: string, v: string): void => { if (n.getAttribute(k) !== v) n.setAttribute(k, v); };
  const show = (n: HTMLElement, on: boolean): void => {
    if (n.hidden === on) n.hidden = !on;
    if (n.classList.contains('olv-hidden') === on) n.classList.toggle('olv-hidden', !on);
  };

  function update(next: ActiveToolSnapshot): void {
    current = next;
    const mode = next.mode;
    show(element, !!mode);
    // Write text only on a real change so the polite region announces once.
    const text = mode?.paused ? 'Moving view' : (mode?.label ?? '');
    if (label.textContent !== text) label.textContent = text;
    const more = mode?.detail ?? '';
    if (detail.textContent !== more) detail.textContent = more;
    if (detail.hidden !== !more) detail.hidden = !more;
    if (mode && element.dataset.tool !== mode.key) element.dataset.tool = mode.key;
    else if (!mode && element.dataset.tool !== undefined) delete element.dataset.tool;
    show(finish, !!mode?.finish);
    show(move, !!mode?.setPaused);
    if (mode) {
      setAttr(finish, 'aria-label', `Finish ${mode.label.toLowerCase()} (Enter)`);
      const clears = !!mode.cancelLabel;
      if (cancelText.textContent !== (mode.cancelLabel ?? 'Cancel')) cancelText.textContent = mode.cancelLabel ?? 'Cancel';
      setAttr(cancel, 'aria-label', clears ? `${mode.cancelLabel} (Esc)` : `Cancel ${mode.label.toLowerCase()} (Esc)`);
      setAttr(move, 'aria-pressed', mode.paused ? 'true' : 'false');
      if (move.classList.contains('is-active') !== !!mode.paused) move.classList.toggle('is-active', !!mode.paused);
    }
    const shown = mode ? next.chips : [];
    const key = shown.join('\u0000');
    if (key !== lastChips) {
      lastChips = key;
      chips.replaceChildren(...shown.map((c) => el('span', { className: 'olv-ati-chip', text: c })));
    }
    if (chips.hidden !== (shown.length === 0)) chips.hidden = shown.length === 0;
  }

  update(IDLE);
  return {
    element,
    update,
    clear: () => update(IDLE),
    dispose: () => {
      finish.removeEventListener('click', onFinish);
      cancel.removeEventListener('click', onCancel);
      move.removeEventListener('click', onMove);
      update(IDLE);
    },
  };
}
