/**
 * outsideGrid.ts: how the watershed study and the drainage sheet draw the part
 * of a map frame that lies past the analysed grid. It is a cool light grey,
 * apart from the warm hillshade, the watershed fills, the water and the white
 * of a cell with no data, with a fine diagonal hatch so it still reads when
 * printed in grey.
 */
import { rgb, type PDFPage } from 'pdf-lib';

/** The tint, 0-255 per channel. */
export const OUTSIDE_GRID_TINT = [0xe4, 0xe7, 0xeb] as const;
/** The hatch lines over it. */
export const OUTSIDE_GRID_HATCH = [0xa9, 0xb1, 0xbb] as const;
/** Pixels between hatch lines in a raster, about 3.5 pt at the maps' resolution. */
const HATCH_PX = 9;
/** Points between hatch lines drawn as vectors. */
const HATCH_PT = 3.5;

/** The colour of one raster pixel past the grid, row 0 at the top. */
export function outsideGridPixel(px: number, py: number): readonly [number, number, number] {
  return (px + py) % HATCH_PX === 0 ? OUTSIDE_GRID_HATCH : OUTSIDE_GRID_TINT;
}

const pdf = (c: readonly [number, number, number]) => rgb(c[0] / 255, c[1] / 255, c[2] / 255);

/** Fill a rectangle with the tint and its hatch, as vectors: the frame past the grid, or a key's swatch. */
export function drawOutsideGrid(page: PDFPage, x: number, y: number, w: number, h: number, step = HATCH_PT): void {
  if (!(w > 0) || !(h > 0)) return;
  page.drawRectangle({ x, y, width: w, height: h, color: pdf(OUTSIDE_GRID_TINT) });
  const hatch = pdf(OUTSIDE_GRID_HATCH);
  // Lines rising to the right, as in the rasters, cut to the rectangle.
  for (let c = step - h; c < w; c += step) {
    const u0 = Math.max(0, c), u1 = Math.min(w, c + h);
    page.drawLine({ start: { x: x + u0, y: y + u0 - c }, end: { x: x + u1, y: y + u1 - c }, thickness: 0.35, color: hatch });
  }
}
