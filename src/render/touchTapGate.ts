/**
 * touchTapGate.ts — recognises a clean single-finger double-tap from raw pointer
 * events, keeping that bookkeeping out of the Viewer.
 *
 * Owns the whole "was this a tap, and did two of them make a double-tap" state
 * machine: the per-sequence down position, a drag-slop flag, a multi-touch flag
 * (a pinch or two-finger pan is never a tap), and the double-tap timing (via
 * DoubleTapDetector). The Viewer feeds it pointer down/move/up with the current
 * touch-point count and gets back the focus location on a recognised double-tap,
 * or null. Pure aside from the caller-supplied timestamp — tests in Node.
 */

import type { ToolMode } from './Viewer';
import { DoubleTapDetector } from './doubleTapDetector';

/** Beyond this a touch is a drag, not a tap (CSS px). */
export const TOUCH_SLOP_PX = 10;
const DRAG_SLOP_SQ = TOUCH_SLOP_PX * TOUCH_SLOP_PX;

/**
 * Radius of the invisible circle that takes a press on a measurement vertex
 * (CSS px). 12 is a 24 px target for a mouse; where the primary pointer is a
 * finger it is 22, a 44 px target, so a vertex can be dragged without zooming in.
 */
export function handleHitRadius(coarsePointer: boolean): number {
  return coarsePointer ? 22 : 12;
}

/** How far a measure click searches for a snap target (CSS px); wider under a finger. */
export function snapRadiusPx(coarsePointer: boolean): number {
  return coarsePointer ? 24 : 14;
}

/** A click this close to a closable draft's first vertex finishes it (CSS px); wider under a finger. */
export function closeRadiusPx(coarsePointer: boolean): number {
  return coarsePointer ? 28 : 16;
}

export interface TapPoint {
  readonly x: number;
  readonly y: number;
}

export class TouchTapGate {
  private readonly _dbl = new DoubleTapDetector();
  private _downX = 0;
  private _downY = 0;
  private _moved = false;
  private _seqHadTwo = false;

  /** A finger went down; `pointerCount` is the count AFTER this down. */
  down(pointerCount: number, x: number, y: number): void {
    if (pointerCount === 1) {
      this._downX = x;
      this._downY = y;
      this._moved = false;
      this._seqHadTwo = false;
    } else if (pointerCount >= 2) {
      this._seqHadTwo = true; // a pinch / two-finger pan — never a tap
    }
  }

  /**
   * The interaction was CANCELLED, not completed.
   *
   * The Viewer aliased `pointercancel` to its pointer-up handler, so an
   * interrupted touch — the browser taking over for a scroll, a palm landing,
   * the OS interrupting — arrived here as a finished tap. Two of those in
   * quick succession focused the camera on a point the user never tapped.
   *
   * A cancel ends the sequence without completing it: the pending tap is
   * discarded and cannot seed the next double tap, while a deliberate double
   * tap of two real ups is untouched.
   */
  cancel(): void {
    this._moved = true; // the in-flight sequence can no longer become a tap
    this._seqHadTwo = false;
    this._dbl.reset();
  }

  /** A finger moved; once it passes the drag slop the sequence is not a tap. */
  move(x: number, y: number): void {
    if (this._moved) return;
    const dx = x - this._downX;
    const dy = y - this._downY;
    if (dx * dx + dy * dy > DRAG_SLOP_SQ) this._moved = true;
  }

  /**
   * A finger lifted at time `t` (ms); `pointerCount` is the count AFTER this up.
   * Returns the point to focus on when a clean single-finger double-tap
   * completes (whole sequence lifted, no drag, no second finger), else null.
   */
  up(pointerCount: number, t: number, x: number, y: number): TapPoint | null {
    let hit: TapPoint | null = null;
    if (pointerCount === 0 && !this._moved && !this._seqHadTwo && this._dbl.tap(t, x, y)) {
      hit = { x, y };
    }
    if (pointerCount === 0) this._seqHadTwo = false; // sequence ended
    return hit;
  }

  /** Forget any pending tap (tool takes the canvas, viewer disposes). */
  reset(): void {
    this._dbl.reset();
    this._moved = false;
    this._seqHadTwo = false;
  }
}

/** What a canvas double-click does: finish a measurement, focus the camera, or nothing. */
export type DoubleClickAction = 'finish' | 'focus' | 'none';

/**
 * Measuring, a double-click finishes the open polygon kinds. Paused for
 * navigation (hold Space), it belongs to the camera, as a single click does: it
 * focuses on the point under the cursor and leaves the draft open. With no tool
 * (`mode` 'none') it focuses; the other tools handle their own double-clicks.
 */
export function doubleClickAction(mode: ToolMode, paused: boolean): DoubleClickAction {
  if (mode === 'none' || paused) return 'focus';
  return mode === 'measure' ? 'finish' : 'none';
}

/** The parts of a keydown {@link escapeExitsTool} reads. */
interface EscapeKeyLike {
  readonly code: string;
  readonly defaultPrevented: boolean;
  readonly target: EventTarget | null;
}

/**
 * Whether a window keydown should leave the active tool. Esc typed in a text
 * field belongs to that field (a name edit backs out, the draft stays), and an
 * Esc another control already used is not also a tool exit. The field check
 * walks up the target, so a caret inside a contenteditable counts.
 */
export function escapeExitsTool(e: EscapeKeyLike, mode: ToolMode): boolean {
  if (e.code !== 'Escape' || mode === 'none' || e.defaultPrevented) return false;
  type Node = { tagName?: string; isContentEditable?: boolean; parentElement?: Node | null };
  for (let n = e.target as Node | null; n; n = n.parentElement ?? null) {
    if (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || n.isContentEditable === true) return false;
  }
  return true;
}
