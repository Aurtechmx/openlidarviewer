/**
 * labelOverlayCap.ts
 *
 * How many measurement labels `MeasureOverlay` draws in one frame before it
 * falls back to `selectLabelsToDraw`'s nearest-to-centre selection. It used
 * to be `MAX_DRAWN_LABELS`, a fixed constant with no way to raise it on a
 * capable device or lower it on a weak one.
 *
 * Module state, for the same reason `pixelRatioCeiling.ts` is: the overlay
 * reads it once per frame from inside the render loop, and both the shell
 * and the overlay must read the same binding.
 */

/** The shipping default, the historical `MAX_DRAWN_LABELS`. */
export const LABEL_OVERLAY_CAP_DEFAULT = 400;

/** Floor: below this a weak device still gets a usable overlay. */
export const LABEL_OVERLAY_CAP_MIN = 100;

/** Ceiling: past this the per-frame SVG and layout cost stops being worth it. */
export const LABEL_OVERLAY_CAP_MAX = 2000;

let cap: number = LABEL_OVERLAY_CAP_DEFAULT;

/**
 * Clamp a requested cap into `[LABEL_OVERLAY_CAP_MIN, LABEL_OVERLAY_CAP_MAX]`,
 * rounded to a whole label count. A non-finite request falls back to the
 * default rather than poisoning the overlay's per-frame budget.
 */
export function clampLabelOverlayCap(value: number): number {
  if (!Number.isFinite(value)) return LABEL_OVERLAY_CAP_DEFAULT;
  return Math.min(LABEL_OVERLAY_CAP_MAX, Math.max(LABEL_OVERLAY_CAP_MIN, Math.round(value)));
}

/** The cap the overlay applies to the number of labels drawn per frame. */
export function labelOverlayCap(): number {
  return cap;
}

/**
 * Set the cap. Returns the value actually applied after clamping, so a
 * caller can store what it got rather than what it asked for.
 */
export function setLabelOverlayCap(value: number): number {
  cap = clampLabelOverlayCap(value);
  return cap;
}

/** Restore the shipping default. Used by tests and by "reset to automatic". */
export function resetLabelOverlayCap(): void {
  cap = LABEL_OVERLAY_CAP_DEFAULT;
}
