/**
 * primitives.ts: the sheet furniture every export sheet shares. Each helper
 * draws one part (section label, legend row, data block, scale bar, north
 * arrow, coordinate ticks, footer) on a pdf-lib page in page points, y up,
 * using a style's tokens and the sheet fonts.
 *
 * Helpers that stack return the y below what they drew, so a side panel can
 * be laid out top to bottom.
 */
import { degrees, rgb, setCharacterSpacing } from 'pdf-lib';
import type { PDFFont, PDFPage, RGB } from 'pdf-lib';
import { formatScaleTick, scaleBar } from '../../terrain/contour/mapSheetLayout';
import { drawableText, type SheetFonts } from './fonts';
import { SHEET_SPACE, SHEET_TYPE, type SheetRgb, type SheetTokens } from './tokens';

/** pdf-lib colour for a token colour. */
export function pdfColor(c: SheetRgb): RGB {
  return rgb(c[0], c[1], c[2]);
}

interface TextOpts {
  readonly font: PDFFont;
  readonly size: number;
  readonly color: SheetRgb;
}

/** Draws `s` at (x, y) with its left edge at x; returns its width. */
export function sheetText(page: PDFPage, s: string, x: number, y: number, o: TextOpts, fonts: SheetFonts): number {
  const t = drawableText(s, o.font, fonts);
  if (t.length === 0) return 0;
  page.drawText(t, { x, y, size: o.size, font: o.font, color: pdfColor(o.color) });
  return o.font.widthOfTextAtSize(t, o.size);
}

/** Draws `s` with its right edge at `right`. */
export function sheetTextRight(page: PDFPage, s: string, right: number, y: number, o: TextOpts, fonts: SheetFonts): void {
  const t = drawableText(s, o.font, fonts);
  if (t.length === 0) return;
  page.drawText(t, { x: right - o.font.widthOfTextAtSize(t, o.size), y, size: o.size, font: o.font, color: pdfColor(o.color) });
}

/** Widths at size 1000, per font: laying text out is slow, and fitting a sheet measures the same lines many times. */
const unitWidths = new WeakMap<PDFFont, Map<string, number>>();
function unitWidth(text: string, font: PDFFont): number {
  let widths = unitWidths.get(font);
  if (!widths) unitWidths.set(font, (widths = new Map()));
  let w = widths.get(text);
  if (w === undefined) widths.set(text, (w = font.widthOfTextAtSize(text, 1000)));
  return w;
}

/** Width of `s` as it would be drawn. */
export function sheetTextWidth(s: string, font: PDFFont, size: number, fonts: SheetFonts): number {
  return unitWidth(drawableText(s, font, fonts), font) * (size / 1000);
}

/** {@link wrapSheetText}, with a word wider than the line cut where the line ends. For text the user types. */
export function wrapWithin(s: string, font: PDFFont, size: number, width: number, fonts: SheetFonts): string[] {
  return wrapSheetText(s, font, size, width, fonts).flatMap((line) => {
    if (sheetTextWidth(line, font, size, fonts) <= width) return [line];
    const out: string[] = [];
    let part = '';
    for (const ch of line) {
      if (part !== '' && sheetTextWidth(part + ch, font, size, fonts) > width) { out.push(part); part = ch; } else part += ch;
    }
    return [...out, part];
  });
}

/**
 * {@link wrapWithin} for text that holds addresses: a line breaks at a space
 * or just after a "/", so an address splits between its parts, never inside
 * a word. Only a part wider than the whole line is cut where it must be.
 */
export function wrapAtSlashes(s: string, font: PDFFont, size: number, width: number, fonts: SheetFonts): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of s.split(' ').filter((w) => w.length > 0)) {
    word.split(/(?<=\/)(?=.)/).forEach((part, i) => {
      const next = line ? `${line}${i === 0 ? ' ' : ''}${part}` : part;
      if (line && sheetTextWidth(next, font, size, fonts) > width) {
        out.push(line);
        line = part;
      } else line = next;
    });
  }
  if (line) out.push(line);
  return out.flatMap((ln) => wrapWithin(ln, font, size, width, fonts));
}

/** {@link wrapSheetText} for a title that may be a file name: a word too wide for the line breaks after "_", "-" or ".", then where the line ends. */
export function wrapTitle(s: string, font: PDFFont, size: number, width: number, fonts: SheetFonts): string[] {
  return wrapSheetText(s, font, size, width, fonts).flatMap((ln) => {
    if (sheetTextWidth(ln, font, size, fonts) <= width) return [ln];
    const out: string[] = [];
    let line = '';
    for (const part of ln.split(/(?<=[_.-])(?=[^_.-])/)) {
      if (line && sheetTextWidth(line + part, font, size, fonts) > width) { out.push(line); line = part; } else line += part;
    }
    return [...out, line].flatMap((l) => wrapWithin(l, font, size, width, fonts));
  });
}

/** Splits `s` into lines no wider than `width`, breaking at spaces. A word longer than the line stays whole. */
export function wrapSheetText(s: string, font: PDFFont, size: number, width: number, fonts: SheetFonts): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(' ').filter((w) => w.length > 0)) {
      const next = line ? `${line} ${word}` : word;
      if (line && sheetTextWidth(next, font, size, fonts) > width) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

/** `line` ending in "..." within `width`, for text that was cut. */
function ellipsizeSheetLine(line: string, font: PDFFont, size: number, width: number, fonts: SheetFonts): string {
  const chars = [...line.trimEnd()];
  while (chars.length > 1 && sheetTextWidth(`${chars.join('').trimEnd()}...`, font, size, fonts) > width) chars.pop();
  return `${chars.join('').trimEnd()}...`;
}

/**
 * At most `max` lines of {@link wrapSheetText}, or of `wrap`. Text that does not fit is not
 * dropped silently: the last line ends in "..." so a reader sees the cut, and
 * `cut` is true so the export can say what it shortened.
 */
export function wrapAtMost(
  s: string, font: PDFFont, size: number, width: number, max: number, fonts: SheetFonts, wrap = wrapSheetText,
): { readonly lines: string[]; readonly cut: boolean } {
  const all = wrap(s, font, size, width, fonts);
  if (all.length <= max) return { lines: all, cut: false };
  const lines = all.slice(0, max);
  lines[max - 1] = ellipsizeSheetLine(lines[max - 1]!, font, size, width, fonts);
  return { lines, cut: true };
}

/**
 * Where a sheet says which typed text it shortened to fit, for the export
 * dialog to show. One line per field; a field shortened on several pages is
 * said once.
 */
export function noteFit(notes: string[] | undefined, field: string, shown: string): void {
  if (!notes) return;
  const line = `${field} is shortened to fit: “${shown}”`;
  if (!notes.includes(line)) notes.push(line);
}

/** Letterspacing of upper-case labels, as a fraction of the type size. */
const CAPS_TRACKING = 0.06;

/** Draws `s` in letterspaced capitals with its left edge at x. */
function sheetCaps(page: PDFPage, s: string, x: number, y: number, o: TextOpts, f: SheetFonts): void {
  page.pushOperators(setCharacterSpacing(o.size * CAPS_TRACKING));
  sheetText(page, s.toUpperCase(), x, y, o, f);
  page.pushOperators(setCharacterSpacing(0));
}

/** A small upper-case section heading with a rule above it. Returns the y below it. */
export function drawSectionLabel(
  page: PDFPage, label: string, x: number, y: number, width: number, t: SheetTokens, f: SheetFonts, k = 1,
): number {
  page.drawLine({ start: { x, y }, end: { x: x + width, y }, thickness: t.weight.rule, color: pdfColor(t.rule) });
  const base = y - SHEET_SPACE.md * k;
  sheetCaps(page, label, x, base, { font: f.sansBold, size: SHEET_TYPE.section * k, color: t.dim }, f);
  return base - SHEET_SPACE.md * k;
}

/** Height {@link drawSectionLabel} uses at type scale `k`, to its returned y. */
export function sectionLabelHeight(k = 1): number {
  return 2 * SHEET_SPACE.md * k;
}

/** Splits a section heading into lines its letterspaced capitals fit in `width`. */
export function wrapSectionLabel(label: string, width: number, f: SheetFonts, k = 1): string[] {
  const size = SHEET_TYPE.section * k;
  const out: string[] = [];
  for (const word of label.split(' ')) {
    const next = out.length > 0 ? `${out[out.length - 1]} ${word}` : word;
    const w = sheetTextWidth(next.toUpperCase(), f.sansBold, size, f) + next.length * size * CAPS_TRACKING;
    if (out.length > 0 && w <= width) out[out.length - 1] = next;
    else out.push(word);
  }
  return out;
}

/** Height of a heading already split into `lines`, to the y {@link drawSectionLines} returns. */
export function sectionLinesHeight(lines: number, k = 1): number {
  return sectionLabelHeight(k) + (lines - 1) * SHEET_TYPE.section * 1.3 * k;
}

/** {@link drawSectionLabel} for a heading of several lines. */
export function drawSectionLines(
  page: PDFPage, lines: readonly string[], x: number, y: number, width: number, t: SheetTokens, f: SheetFonts, k = 1,
): number {
  let cy = drawSectionLabel(page, lines[0]!, x, y, width, t, f, k);
  for (const line of lines.slice(1)) {
    cy -= SHEET_TYPE.section * 1.3 * k;
    sheetCaps(page, line, x, cy + SHEET_SPACE.md * k, { font: f.sansBold, size: SHEET_TYPE.section * k, color: t.dim }, f);
  }
  return cy;
}

/** What a legend row's key shows. */
export type LegendKey =
  | { readonly kind: 'line'; readonly color: SheetRgb; readonly width: number; readonly dash?: readonly number[]; readonly opacity?: number }
  | { readonly kind: 'fill'; readonly color: SheetRgb; readonly border?: SheetRgb }
  | { readonly kind: 'hatch'; readonly color: SheetRgb; readonly background: SheetRgb }
  | { readonly kind: 'marker'; readonly color: SheetRgb; readonly shape: 'up' | 'down' | 'dot' };

const KEY_W = 26;

/** Row pitch of {@link drawLegendRow} at type scale `k`. */
export function legendRowHeight(k = 1): number {
  return SHEET_TYPE.legend * 1.8 * k;
}

/** One legend row: a key on the left, a label beside it. Returns the y of the next row. */
export function drawLegendRow(
  page: PDFPage, key: LegendKey, label: string, x: number, y: number, t: SheetTokens, f: SheetFonts, k = 1,
): number {
  const midY = y + SHEET_TYPE.legend * k * 0.32;
  switch (key.kind) {
    case 'line':
      page.drawLine({
        start: { x, y: midY }, end: { x: x + KEY_W, y: midY }, thickness: key.width, color: pdfColor(key.color),
        ...(key.dash ? { dashArray: [...key.dash] } : {}),
        ...(key.opacity != null && key.opacity < 1 ? { opacity: key.opacity } : {}),
      });
      break;
    case 'fill':
      page.drawRectangle({
        x, y: midY - 4, width: KEY_W, height: 8, color: pdfColor(key.color),
        ...(key.border ? { borderColor: pdfColor(key.border), borderWidth: 0.5 } : {}),
      });
      break;
    case 'hatch':
      page.drawRectangle({ x, y: midY - 4, width: KEY_W, height: 8, color: pdfColor(key.background) });
      for (let hx = -8; hx < KEY_W; hx += 3) {
        const x0 = Math.max(0, hx), x1 = Math.min(KEY_W, hx + 8);
        if (x1 <= x0) continue;
        page.drawLine({
          start: { x: x + x0, y: midY - 4 + (x0 - hx) }, end: { x: x + x1, y: midY - 4 + (x1 - hx) },
          thickness: 0.4, color: pdfColor(key.color),
        });
      }
      break;
    case 'marker':
      drawMarker(page, key.shape, x + KEY_W / 2, midY, 3.2, key.color);
      break;
  }
  sheetText(page, label, x + KEY_W + 8, y, { font: f.sans, size: SHEET_TYPE.legend * k, color: t.ink }, f);
  return y - legendRowHeight(k);
}

/** A filled triangle (up or down) or dot centred on (cx, cy). */
export function drawMarker(page: PDFPage, shape: 'up' | 'down' | 'dot', cx: number, cy: number, r: number, color: SheetRgb): void {
  if (shape === 'dot') {
    page.drawCircle({ x: cx, y: cy, size: r, color: pdfColor(color) });
    return;
  }
  const s = shape === 'up' ? 1 : -1;
  // drawSvgPath flips y; draw about the origin and place with x/y.
  page.drawSvgPath(`M 0 ${-s * r} L ${r} ${s * r * 0.8} L ${-r} ${s * r * 0.8} Z`, { x: cx, y: cy, color: pdfColor(color) });
}

/** One row of a data block. */
export interface DataRow {
  readonly key: string;
  readonly value: string;
}

/**
 * Key and value rows: keys in the dim colour, as written, so RMSEz stays
 * RMSEz; values in ink with tabular numerals, so the figures lead. A value too
 * wide for its column wraps onto further lines, by {@link wrapSheetText} or
 * `wrap`. Returns the y below the block.
 */
export function drawDataBlock(
  page: PDFPage, rows: readonly DataRow[], x: number, y: number, width: number, t: SheetTokens, f: SheetFonts,
  keyWidth = 64, k = 1, wrap = wrapSheetText,
): number {
  const step = SHEET_TYPE.dataValue * 1.5 * k;
  let cy = y;
  for (const r of rows) {
    sheetText(page, r.key, x, cy, { font: f.sans, size: SHEET_TYPE.dataKey * k, color: t.dim }, f);
    const lines = wrap(r.value, f.mono, SHEET_TYPE.dataValue * k, width - keyWidth * k, f);
    for (const ln of lines) {
      sheetText(page, ln, x + keyWidth * k, cy, { font: f.mono, size: SHEET_TYPE.dataValue * k, color: t.ink }, f);
      cy -= step;
    }
  }
  return cy;
}

/** Height {@link drawDataBlock} uses for `rows`, matching its returned y. */
export function dataBlockHeight(rows: readonly DataRow[], width: number, f: SheetFonts, keyWidth = 64, k = 1, wrap = wrapSheetText): number {
  let lines = 0;
  for (const r of rows) lines += wrap(r.value, f.mono, SHEET_TYPE.dataValue * k, width - keyWidth * k, f).length;
  return lines * SHEET_TYPE.dataValue * 1.5 * k;
}

/** How far below the footer's line its note sits, points. */
export const FOOTER_NOTE_DROP = 10;

interface ScaleBarSpec {
  /** Page points per world (source CRS) unit. */
  readonly scalePtPerWorld: number;
  /** Longest the bar may be, points. */
  readonly maxBarPt: number;
  /**
   * The ground unit label and per-label divisor for the bar's total length.
   * Callers pass render/measure/scaleBar's `scaleBarUnit` bound to the map's
   * source linear unit, so a foot CRS reads ft and an unresolved one reads units.
   */
  readonly unitFor: (totalGround: number) => { readonly unit: string; readonly divisor: number };
  /** Rewrites a tick value in the export's number style; absent leaves it as it is. */
  readonly num?: (s: string) => string;
}

/**
 * Alternating scale bar with tick values under it and the unit after the
 * last value. Draws nothing when the scale is unknown. Returns the y below it.
 */
export function drawScaleBar(page: PDFPage, spec: ScaleBarSpec, x: number, y: number, t: SheetTokens, f: SheetFonts): number {
  const bar = scaleBar(spec.scalePtPerWorld, spec.maxBarPt);
  if (!(bar.barPt > 0)) return y;
  const segPt = bar.barPt / bar.segments;
  const h = 5;
  for (let i = 0; i < bar.segments; i++) {
    page.drawRectangle({
      x: x + i * segPt, y: y - h, width: segPt, height: h,
      color: pdfColor(i % 2 === 0 ? t.ink : t.panel), borderColor: pdfColor(t.ink), borderWidth: 0.5,
    });
  }
  const { unit, divisor } = spec.unitFor(bar.totalGround);
  const ty = y - h - 9;
  const o = { font: f.mono, size: SHEET_TYPE.tick, color: t.ink };
  let lastRight = x;
  for (let i = 0; i <= bar.segments; i += 2) {
    const tick = formatScaleTick((bar.segGround * i) / divisor);
    const lbl = spec.num ? spec.num(tick) : tick;
    const w = sheetTextWidth(lbl, f.mono, o.size, f);
    const lx = i === 0 ? x : x + i * segPt - w / 2;
    sheetText(page, lbl, lx, ty, o, f);
    lastRight = lx + w;
  }
  // 6 points past the bar, or 3 past the last value when that runs further.
  sheetText(page, unit, Math.max(x + bar.barPt + 6, lastRight + 3), ty, { ...o, color: t.dim }, f);
  return ty - 6;
}

/** What the north arrow may claim. */
export type NorthSpec =
  /** Page up is the projected grid's +Y. */
  | { readonly kind: 'grid' }
  /**
   * True north, drawn `convergenceDeg` from page up: positive turns the arrow
   * clockwise (east of grid north), as the meridian convergence is signed.
   */
  | { readonly kind: 'true'; readonly convergenceDeg: number }
  /** A local frame with no known bearing. */
  | { readonly kind: 'local' };

/** The arrow's words in another language, and the right edge they must keep to. */
interface NorthWords {
  readonly grid: string;
  readonly true: string;
  readonly localUp: string;
  readonly unknown: string;
  readonly angle: (degrees: string, east: boolean) => string;
  readonly right: number;
}

/**
 * North arrow centred at (cx, cy), about 26 points tall, with its label above.
 * A true-north arrow also prints its angle from grid north; a local frame
 * says that north is unknown instead of drawing an arrow that implies it.
 */
export function drawNorthArrow(page: PDFPage, spec: NorthSpec, cx: number, cy: number, t: SheetTokens, f: SheetFonts, words?: NorthWords): void {
  const centred = (s: string, y: number, o: TextOpts): void => {
    const over = words ? Math.max(0, cx + sheetTextWidth(s, o.font, o.size, f) / 2 - words.right) : 0;
    sheetTextCentred(page, s, cx - over, y, o, f);
  };
  const label = { font: f.sansBold, size: SHEET_TYPE.legend, color: t.ink };
  if (spec.kind === 'local') {
    const o = { font: f.sans, size: SHEET_TYPE.note, color: t.dim };
    centred(words?.localUp ?? 'Local grid up', cy + 4, { ...label, color: t.dim });
    centred(words?.unknown ?? 'true north unknown', cy - 6, o);
    return;
  }
  const angle = spec.kind === 'true' ? spec.convergenceDeg : 0;
  const a = (-angle * Math.PI) / 180;
  const rot = (px: number, py: number): [number, number] => [cx + px * Math.cos(a) - py * Math.sin(a), cy + px * Math.sin(a) + py * Math.cos(a)];
  const [tx, ty] = rot(0, 12);
  const [bx, by] = rot(0, -12);
  page.drawLine({ start: { x: bx, y: by }, end: { x: tx, y: ty }, thickness: 1.6, color: pdfColor(t.ink) });
  const [lx, ly] = rot(-5, 3), [rx, ry] = rot(5, 3), [hx, hy] = rot(0, 14);
  // drawSvgPath flips y about its origin; pass absolute points with y negated.
  page.drawSvgPath(`M ${hx} ${-hy} L ${lx} ${-ly} L ${rx} ${-ry} Z`, { x: 0, y: 0, color: pdfColor(t.ink) });
  const name = spec.kind === 'true' ? (words?.true ?? 'True N') : (words?.grid ?? 'Grid N');
  centred(name, cy + 20, label);
  if (spec.kind === 'true') {
    const deg = Math.abs(angle).toFixed(2);
    const txt = words ? words.angle(deg, angle >= 0) : `${deg}° ${angle >= 0 ? 'E' : 'W'} of grid N`;
    centred(txt, cy - 22, { font: f.mono, size: SHEET_TYPE.tick, color: t.dim });
  }
}

/** Draws `s` centred on x. */
function sheetTextCentred(page: PDFPage, s: string, cx: number, y: number, o: TextOpts, f: SheetFonts): void {
  const w = sheetTextWidth(s, o.font, o.size, f);
  sheetText(page, s, cx - w / 2, y, o, f);
}

/** A rectangle on the page, points. */
export interface SheetRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A coordinate tick: its page position along the edge and its label. */
export interface CoordTick {
  readonly at: number;
  readonly label: string;
}

/** The edge a coordinate label is set along: eastings along the bottom, northings up the left. */
export type CoordEdge = 'east' | 'north';

/**
 * Where each label of one edge starts along that edge, in the band of width
 * `band` inside the frame: beside its tick, before it where it would run past
 * the band at the far end, a band's width clear of the corners. Where that
 * covers a rectangle in `taken` (a box to avoid, or a label of the other
 * edge) or comes within a label's height of a label of the same edge, the
 * label goes past it instead; with no clear place within a label's length of
 * its tick the entry is null. When that leaves a label off or across its own
 * tick, the labels are set again before their ticks, from the far end, and the
 * way that sets more is kept, or of two that set as many the one with fewer
 * across their ticks. Each label placed is added to `taken`. A tick outside
 * the frame's edge gets null.
 */
export function placeCoordinateLabels(
  edge: CoordEdge, frame: SheetRect, ticks: readonly CoordTick[], f: SheetFonts, band: number, taken: SheetRect[],
): Array<number | null> {
  const size = SHEET_TYPE.tick;
  const asc = f.mono.heightAtSize(size, { descender: false });
  const lift = (band - asc) / 2;
  const east = edge === 'east';
  const [lo, hi] = east ? [frame.x, frame.x + frame.w] : [frame.y, frame.y + frame.h];
  const across = (s: number, len: number): SheetRect => (east ? { x: s, y: frame.y + lift, w: len, h: asc } : { x: frame.x + lift, y: s, w: asc, h: len });
  const meets = (r: SheetRect, a: SheetRect): boolean => r.x < a.x + a.w && a.x < r.x + r.w && r.y < a.y + a.h && a.y < r.y + r.h;
  // First each label after its tick, from the low end; if that leaves any off
  // or across its tick, each before its tick from the high end.
  const pass = (before: boolean): { at: Array<number | null>; set: SheetRect[]; off: number; crossed: number } => {
    const set: SheetRect[] = [];
    const at: Array<number | null> = ticks.map(() => null);
    let off = 0, crossed = 0;
    const order = ticks.map((_, i) => i);
    if (before) order.reverse();
    for (const i of order) {
      const c = ticks[i]!;
      if (c.at < lo || c.at > hi) continue;
      off++;
      const len = east ? sheetTextWidth(c.label, f.mono, size, f) : f.mono.widthOfTextAtSize(drawableText(c.label, f.mono, f), size);
      if (hi - lo - 2 * band < len) continue;
      const fit = (s: number): number => Math.min(hi - band - len, Math.max(lo + band, s));
      // A label's height from the labels of this edge, less a rounding error.
      const room = asc - 1e-6;
      const clear = (s: number): boolean => Math.abs(s + len / 2 - c.at) <= len
        && !taken.some((a) => meets(across(s, len), a)) && !set.some((a) => meets(across(s - room, len + 2 * room), a));
      const first = before
        ? (c.at - 2 - len >= lo + band ? c.at - 2 - len : c.at + 2)
        : (c.at + 2 + len <= hi - band ? c.at + 2 : c.at - 2 - len);
      const tries = [first, c.at + 2, c.at - 2 - len];
      for (const a of [...taken, ...set]) {
        const [s0, s1] = east ? [a.x, a.x + a.w] : [a.y, a.y + a.h];
        const gap = set.includes(a) ? asc : 2;
        tries.push(s1 + gap, s0 - gap - len);
      }
      const s = tries.map(fit).find(clear);
      if (s === undefined) continue;
      off--;
      if (s < c.at && c.at < s + len) crossed++;
      set.push(across(s, len));
      at[i] = s;
    }
    return { at, set, off, crossed };
  };
  let best = pass(false);
  if (best.off + best.crossed > 0) {
    const other = pass(true);
    if (other.off < best.off || (other.off === best.off && other.crossed < best.crossed)) best = other;
  }
  taken.push(...best.set);
  return best.at;
}

/** The 1, 2, 2.5 and 5 × 10ⁿ steps, the first at or above `from`. */
function niceStepsFrom(from: number, count: number): number[] {
  const out: number[] = [];
  let mag = 10 ** Math.floor(Math.log10(from));
  while (out.length < count) {
    for (const m of [1, 2, 2.5, 5]) {
      const v = Number((m * mag).toPrecision(12));
      if (v >= from * (1 - 1e-9) && out.length < count) out.push(v);
    }
    mag *= 10;
  }
  return out;
}

/**
 * The tick step for one edge of a map frame with its labels in a band (see
 * {@link drawCoordinateTicks}): the smallest 1, 2, 2.5 or 5 × 10ⁿ step at or
 * above `from` whose ticks are, on paper, at least the longest label on the
 * edge plus one and a half label heights apart, and whose every label finds a
 * place clear of the corners and of the `avoid` boxes, with two or more
 * labelled ticks on the edge. `ticksFor` gives the ticks of a step. When no
 * step gives two such labels, the smallest step whose every label still has a
 * place is used, and failing that `from`.
 */
export function coordinateTickStep(
  edge: CoordEdge, frame: SheetRect, band: number, f: SheetFonts, avoid: readonly SheetRect[], from: number,
  ticksFor: (step: number) => readonly CoordTick[],
): number {
  if (!(from > 0) || !Number.isFinite(from)) return from;
  const gap = 1.5 * f.mono.heightAtSize(SHEET_TYPE.tick, { descender: false });
  const [lo, hi] = edge === 'east' ? [frame.x, frame.x + frame.w] : [frame.y, frame.y + frame.h];
  let fallback: number | null = null;
  for (const step of niceStepsFrom(from, 40)) {
    const ticks = ticksFor(step).filter((c) => c.at >= lo && c.at <= hi);
    if (ticks.length === 0) break;
    const placed = placeCoordinateLabels(edge, frame, ticks, f, band, [...avoid]);
    if (placed.some((p) => p === null)) continue;
    if (ticks.length < 2) { fallback ??= step; break; }
    const longest = Math.max(...ticks.map((c) => sheetTextWidth(c.label, f.mono, SHEET_TYPE.tick, f)));
    const apart = Math.min(...ticks.slice(1).map((c, i) => Math.abs(c.at - ticks[i]!.at)));
    if (apart >= longest + gap) return step;
    fallback ??= step;
  }
  return fallback ?? from;
}

/**
 * Coordinate ticks around a map frame: short marks on the frame edge, eastings
 * under the bottom edge and northings beside the left edge, read bottom to
 * top. A label stays within its edge's length. Optional `cross` draws small grid crosses inside the frame where the
 * ticks meet. A `band` above zero sets the labels inside the frame instead, in
 * the band of that width along its bottom and left edges, each label beside
 * its tick and a band's width clear of the corners, so nothing is drawn
 * outside the frame. A label there moves along its edge, past any of the
 * `avoid` boxes it would cover, such as a spot height at the map's edge, and
 * past the labels already set. A label with no clear place within a label's
 * length of its tick is left off; its tick is still drawn. A step chosen with
 * {@link coordinateTickStep} leaves no label off.
 */
export function drawCoordinateTicks(
  page: PDFPage, frame: SheetRect, xs: readonly CoordTick[], ys: readonly CoordTick[], t: SheetTokens, f: SheetFonts,
  cross = true, band = 0, avoid: readonly SheetRect[] = [],
): void {
  const o = { font: f.mono, size: SHEET_TYPE.tick, color: t.dim };
  const ink = pdfColor(t.ink);
  const tick = 4;
  const asc = f.mono.heightAtSize(o.size, { descender: false });
  const lift = (band - asc) / 2;
  const taken: SheetRect[] = [...avoid];
  const eastPlaces = band > 0 ? placeCoordinateLabels('east', frame, xs, f, band, taken) : [];
  xs.forEach((c, i) => {
    if (c.at < frame.x || c.at > frame.x + frame.w) return;
    page.drawLine({ start: { x: c.at, y: frame.y }, end: { x: c.at, y: frame.y + tick }, thickness: t.weight.frame, color: ink });
    page.drawLine({ start: { x: c.at, y: frame.y + frame.h }, end: { x: c.at, y: frame.y + frame.h - tick }, thickness: t.weight.frame, color: ink });
    // Centred on its tick, but kept between the frame's sides, so a label at a
    // corner does not run into the label of the other edge.
    const lw = sheetTextWidth(c.label, f.mono, o.size, f);
    if (band > 0) {
      const lx = eastPlaces[i] ?? null;
      if (lx !== null) sheetText(page, c.label, lx, frame.y + lift, o, f);
    } else sheetText(page, c.label, Math.min(frame.x + frame.w - lw, Math.max(frame.x, c.at - lw / 2)), frame.y - 10, o, f);
  });
  const northPlaces = band > 0 ? placeCoordinateLabels('north', frame, ys, f, band, taken) : [];
  ys.forEach((c, i) => {
    if (c.at < frame.y || c.at > frame.y + frame.h) return;
    page.drawLine({ start: { x: frame.x, y: c.at }, end: { x: frame.x + tick, y: c.at }, thickness: t.weight.frame, color: ink });
    page.drawLine({ start: { x: frame.x + frame.w, y: c.at }, end: { x: frame.x + frame.w - tick, y: c.at }, thickness: t.weight.frame, color: ink });
    const txt = drawableText(c.label, f.mono, f);
    const w = f.mono.widthOfTextAtSize(txt, o.size);
    const ly = band > 0 ? northPlaces[i] ?? null : Math.min(frame.y + frame.h - w, Math.max(frame.y, c.at - w / 2));
    if (ly === null) return;
    const lx = band > 0 ? frame.x + lift + asc : frame.x - 5;
    page.drawText(txt, { x: lx, y: ly, size: o.size, font: f.mono, color: pdfColor(o.color), rotate: degrees(90) });
  });
  if (!cross) return;
  const arm = 3;
  for (const cxk of xs) {
    if (cxk.at <= frame.x + tick || cxk.at >= frame.x + frame.w - tick) continue;
    for (const cyk of ys) {
      if (cyk.at <= frame.y + tick || cyk.at >= frame.y + frame.h - tick) continue;
      page.drawLine({ start: { x: cxk.at - arm, y: cyk.at }, end: { x: cxk.at + arm, y: cyk.at }, thickness: 0.4, color: pdfColor(t.dim) });
      page.drawLine({ start: { x: cxk.at, y: cyk.at - arm }, end: { x: cxk.at, y: cyk.at + arm }, thickness: 0.4, color: pdfColor(t.dim) });
    }
  }
}

/** The sheet footer: a rule, left text and a right-aligned page label, and a note on a line of its own below. */
export function drawFooter(
  page: PDFPage, left: string, pageLabel: string, x: number, right: number, y: number, t: SheetTokens, f: SheetFonts, note: string | null = null,
): void {
  page.drawLine({ start: { x, y: y + 12 }, end: { x: right, y: y + 12 }, thickness: t.weight.rule, color: pdfColor(t.rule) });
  const o = { font: f.sans, size: SHEET_TYPE.footer, color: t.dim };
  sheetText(page, left, x, y, o, f);
  if (pageLabel) sheetTextRight(page, pageLabel, right, y, { ...o, font: f.mono }, f);
  if (note) sheetText(page, note, x, y - FOOTER_NOTE_DROP, o, f);
}

/**
 * Fills the page with the style's paper colour. Call first, before anything
 * else is drawn. A style with blank paper fills nothing.
 */
export function drawPaper(page: PDFPage, t: SheetTokens): void {
  if (t.blankPaper) return;
  const { width, height } = page.getSize();
  page.drawRectangle({ x: 0, y: 0, width, height, color: pdfColor(t.paper) });
}

/** Cut a polyline to a box (Liang-Barsky per segment), keeping runs inside. */
export function clipPolyline(pts: Array<[number, number]>, b: { x: number; y: number; w: number; h: number }): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  const x0 = b.x, x1 = b.x + b.w, y0 = b.y, y1 = b.y + b.h;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1]!, [bx, by] = pts[i]!;
    let t0 = 0, t1 = 1;
    const dx = bx - ax, dy = by - ay;
    let ok = true;
    for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]] as const) {
      if (p === 0) { if (q < 0) { ok = false; break; } continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) { ok = false; break; } if (r > t0) t0 = r; } else { if (r < t0) { ok = false; break; } if (r < t1) t1 = r; }
    }
    if (!ok) { if (cur.length) { out.push(cur); cur = []; } continue; }
    const s0: [number, number] = [ax + t0 * dx, ay + t0 * dy], s1: [number, number] = [ax + t1 * dx, ay + t1 * dy];
    if (cur.length === 0) cur.push(s0);
    cur.push(s1);
    if (t1 < 1) { out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return out;
}
