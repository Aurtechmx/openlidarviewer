/**
 * textHalo.ts: a halo behind a label, drawn as filled glyph outlines.
 *
 * A halo made of eight offset copies of the label drawn as text puts the label
 * into the PDF text layer nine times, so a search or a copy of the sheet finds
 * every elevation nine times. Here the eight copies are the same glyphs at the
 * same offsets, filled as one path, so the page looks the same and the only
 * text left is the label drawn on top.
 *
 * The outlines come from the embedded font. A standard font (the Helvetica
 * fallback when the sheet fonts did not load) has no outlines here, so the
 * halo falls back to text copies.
 */

import { toRadians, type Color, type PDFFont, type PDFPage, type Rotation } from 'pdf-lib';

/** The parts of a fontkit font and glyph this module reads. */
interface OutlineGlyph {
  readonly advanceWidth: number;
  readonly path: { readonly commands: ReadonlyArray<{ readonly command: string; readonly args: readonly number[] }> };
}
interface OutlineFont {
  readonly unitsPerEm: number;
  layout(text: string, features?: unknown): { readonly glyphs: readonly OutlineGlyph[] };
}

/**
 * The font's outlines and layout features, or null for a standard font.
 * pdf-lib keeps the fontkit font on its custom-font embedder; the field is not
 * in pdf-lib's public types, so it is read defensively.
 */
function outlineSource(font: PDFFont): { font: OutlineFont; features: unknown } | null {
  const embedder = (font as unknown as { embedder?: { font?: unknown; fontFeatures?: unknown } }).embedder;
  const f = embedder?.font as Partial<OutlineFont> | undefined;
  if (!f || typeof f.layout !== 'function' || typeof f.unitsPerEm !== 'number') return null;
  return { font: f as OutlineFont, features: embedder?.fontFeatures };
}

const n = (v: number): string => String(Math.round(v * 1000) / 1000);

/**
 * The label's outlines as one SVG path in font units, the y axis negated for
 * pdf-lib's SVG flip, one copy per offset (offsets in font units).
 */
export function haloPath(
  font: OutlineFont,
  features: unknown,
  text: string,
  offsets: ReadonlyArray<readonly [number, number]>,
): string {
  const glyphs = font.layout(text, features).glyphs;
  const parts: string[] = [];
  for (const [dx, dy] of offsets) {
    let pen = dx;
    for (const g of glyphs) {
      const X = (x: number) => n(pen + x);
      const Y = (y: number) => n(-(y + dy));
      for (const { command, args: a } of g.path.commands) {
        if (command === 'moveTo') parts.push(`M${X(a[0]!)} ${Y(a[1]!)}`);
        else if (command === 'lineTo') parts.push(`L${X(a[0]!)} ${Y(a[1]!)}`);
        else if (command === 'quadraticCurveTo') parts.push(`Q${X(a[0]!)} ${Y(a[1]!)} ${X(a[2]!)} ${Y(a[3]!)}`);
        else if (command === 'bezierCurveTo') parts.push(`C${X(a[0]!)} ${Y(a[1]!)} ${X(a[2]!)} ${Y(a[3]!)} ${X(a[4]!)} ${Y(a[5]!)}`);
        else if (command === 'closePath') parts.push('Z');
      }
      pen += g.advanceWidth;
    }
  }
  return parts.join('');
}

/**
 * Draw the halo for `text` as it would be drawn by `page.drawText(text, opts)`:
 * one copy per offset (page points, before rotation), in `color`. Draw the
 * label itself afterwards with drawText.
 */
export function drawTextHalo(
  page: PDFPage,
  text: string,
  opts: { x: number; y: number; size: number; font: PDFFont; color: Color; rotate: Rotation },
  offsets: ReadonlyArray<readonly [number, number]>,
): void {
  const src = outlineSource(opts.font);
  if (!src) {
    for (const [dx, dy] of offsets) page.drawText(text, { ...opts, x: opts.x + dx, y: opts.y + dy });
    return;
  }
  const k = opts.size / src.font.unitsPerEm;
  // Each text copy is moved in page space and then rotated about its own
  // origin. The path is rotated about the label origin, so each page offset is
  // turned back into the rotated frame and scaled to font units.
  const r = toRadians(opts.rotate), c = Math.cos(r), s = Math.sin(r);
  const local = offsets.map(([dx, dy]) => [(dx * c + dy * s) / k, (dy * c - dx * s) / k] as const);
  const d = haloPath(src.font, src.features, text, local);
  if (d === '') return;
  page.drawSvgPath(d, { x: opts.x, y: opts.y, scale: k, rotate: opts.rotate, color: opts.color });
}
