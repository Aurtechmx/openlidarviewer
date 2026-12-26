/**
 * groundScaleLimit.ts
 *
 * How far a grid factor may stand from the ground scale before a figure made
 * with it is refused. One rule for terrain on Web Mercator, whose factor is
 * the ground scale at the scan's middle latitude, and for a Mercator grid read
 * as it is, whose factor is 1.
 */

/** Largest relative error accepted in a ground length made with one grid factor. */
export const GROUND_SCALE_MAX_LENGTH_ERROR = 0.01;
/**
 * Largest relative error accepted in a horizontal area made with one grid
 * factor. Held to the same 1% as lengths: an area error is about twice a
 * length error, so this narrows the accepted footprint.
 */
export const GROUND_SCALE_MAX_AREA_ERROR = 0.01;

/** Relative errors of a ground length and of a ground area. */
export interface GroundScaleError {
  readonly length: number;
  readonly area: number;
}

/** The errors of one factor at a place whose ground metres per grid metre are `x` and `y` along the two axes. */
export function groundScaleError(factor: number, x: number, y: number): GroundScaleError {
  return {
    length: Math.max(Math.abs(factor / x - 1), Math.abs(factor / y - 1)),
    area: Math.abs((factor * factor) / (x * y) - 1),
  };
}

/** Whether each error is within its limit. An error that is not a number is not. */
export function groundScaleWithin(e: GroundScaleError): { readonly length: boolean; readonly area: boolean } {
  return { length: e.length <= GROUND_SCALE_MAX_LENGTH_ERROR, area: e.area <= GROUND_SCALE_MAX_AREA_ERROR };
}
