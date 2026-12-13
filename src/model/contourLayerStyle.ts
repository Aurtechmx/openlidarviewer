/**
 * contourLayerStyle.ts
 *
 * The look of the contour layer in the 3D scene, in one leaf module: the
 * line colour, the gain an index line takes when index lines are emphasised,
 * and the display settings a new layer starts with. The overlay that draws
 * the lines (render/ContourOverlay.ts), the runner that fills the layer card
 * (app/terrainAnalysisRunner.ts) and the card itself (ui/contourLayerCard.ts)
 * all read these, so the card's figure and its Reset cannot drift from what
 * the scene draws.
 */

/**
 * Line colour of a contour on measured support, as linear light: the overlay
 * writes it into a colour attribute the renderer encodes to sRGB at output.
 * Chosen to read against both the dark and light scene presets.
 */
export const CONTOUR_SOLID_RGB: readonly [number, number, number] = [0.36, 0.85, 1.0];

/** Index contours are the same hue, brighter: emphasis, not a new class. */
export const CONTOUR_INDEX_GAIN = 1.25;

/** The display settings of a contour layer nobody has changed. */
export const CONTOUR_LAYER_DEFAULTS = {
  /** 0..1. */
  opacity: 1,
  indexEmphasis: true,
  /** Display lift, in the scan's vertical unit. */
  heightOffset: 0,
} as const;

/** The sRGB transfer function for one channel in 0..1 (IEC 61966-2-1). */
function encode(v: number): number {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v;
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/**
 * The colour a contour line has on screen, as a CSS colour: the scene's
 * linear colour (times the index gain for an emphasised index line, clamped
 * as the overlay clamps it) through the output encoding.
 */
export function contourLineCssColour(emphasisedIndex: boolean): string {
  const gain = emphasisedIndex ? CONTOUR_INDEX_GAIN : 1;
  const [r, g, b] = CONTOUR_SOLID_RGB.map((c) => Math.round(encode(Math.min(1, c * gain)) * 255));
  return `rgb(${r}, ${g}, ${b})`;
}
