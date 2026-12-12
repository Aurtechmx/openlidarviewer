/**
 * mapSheetStyledAppendix.ts: the purpose appendix of a Light or Dark map
 * sheet, on the data page when it has room and on a page of its own otherwise. It states the same content as the Classic page, from
 * {@link purposeAppendixContent}, laid out as a spec sheet: a kicker and title,
 * the purpose statement at reading size, the settings grouped in two columns
 * with each value under its key, and the validation note as a callout.
 */
import type { PDFDocument, PDFPage } from 'pdf-lib';
import type { SheetFonts } from '../../export/sheetKit/fonts';
import { SHEET_SCALE, SHEET_SPACE, SHEET_TYPE, type SheetRgb, type SheetTokens } from '../../export/sheetKit/tokens';
import {
  drawFooter,
  drawPaper,
  pdfColor,
  sheetText,
  wrapSheetText,
} from '../../export/sheetKit/primitives';
import type { PurposeAppendixContent, SettingGroup } from './mapSheetPdf';
import type { MapSheetWords } from '../../export/localizeMapSheet';
import type { MapSheetKey } from '../../i18n/deliverables/mapSheet';

/** The setting groups in page order, and their headings. */
const GROUPS: ReadonlyArray<readonly [SettingGroup, MapSheetKey]> = [
  ['line', 'gLine'], ['labels', 'gLabels'], ['appearance', 'gAppearance'],
];

/** Reading size for values, the statement and the validation note, before page scaling. */
const READ = SHEET_SCALE.lead;

/**
 * Type and spacing grow with the sheet, so an A3 page is not a Letter page
 * marooned in margin: 1 up to a Letter or A4 short side, at most 1.3.
 */
function pageScale(PW: number, PH: number): number {
  return Math.min(1.3, Math.max(1, Math.min(PW, PH) / 612));
}

/** Sizes for one page, at scale `k`. */
interface Sz { readonly k: number; readonly read: number; readonly lead: number }

type Group = { readonly name: string; readonly rows: ReadonlyArray<readonly [string, string]> };

function groupsOf(settings: PurposeAppendixContent['settings'], words: MapSheetWords): Group[] {
  return GROUPS.map(([id, name]) => ({
    name: words.say(name),
    rows: settings.filter(([, , group]) => group === id).map(([key, value]) => [words.translate(key), words.translate(value)] as const),
  })).filter((g) => g.rows.length > 0);
}

/** A group heading: a rule, then the name in the accent colour, larger than the keys under it. */
function groupHeading(page: PDFPage | null, name: string, x: number, y: number, w: number, t: SheetTokens, f: SheetFonts, z: Sz): number {
  const base = y - (SHEET_SPACE.md + SHEET_TYPE.kicker * 0.7) * z.k;
  if (page) {
    page.drawLine({ start: { x, y }, end: { x: x + w, y }, thickness: t.weight.rule, color: pdfColor(t.rule) });
    sheetText(page, name.toUpperCase(), x, base, { font: f.sansBold, size: SHEET_TYPE.kicker * z.k, color: t.accent }, f);
  }
  return base - SHEET_SPACE.lg * z.k;
}

/** Draws one group: each value sits close under its key, rows further apart. Returns the y below it. */
function drawGroup(page: PDFPage | null, g: Group, x: number, y: number, w: number, t: SheetTokens, f: SheetFonts, z: Sz): number {
  let cy = groupHeading(page, g.name, x, y, w, t, f, z);
  g.rows.forEach(([key, value], i) => {
    if (i > 0) cy -= (SHEET_SPACE.lg + SHEET_TYPE.dataKey) * z.k;
    if (page) sheetText(page, key.toUpperCase(), x, cy, { font: f.sansBold, size: SHEET_TYPE.dataKey * z.k, color: t.dim }, f);
    cy -= SHEET_SPACE.xs * z.k + z.read;
    const lines = wrapSheetText(value, f.sans, z.read, w, f);
    lines.forEach((ln, j) => {
      if (j > 0) cy -= z.lead;
      if (page) sheetText(page, ln, x, cy, { font: f.sans, size: z.read, color: t.ink }, f);
    });
  });
  return cy - SHEET_SPACE.xl * z.k;
}

function paragraph(page: PDFPage | null, s: string, x: number, y: number, w: number, color: SheetRgb, f: SheetFonts, z: Sz): number {
  let cy = y;
  for (const ln of wrapSheetText(s, f.sans, z.read, w, f)) {
    if (page) sheetText(page, ln, x, cy, { font: f.sans, size: z.read, color }, f);
    cy -= z.lead;
  }
  return cy;
}

/**
 * The appendix from `yTop` down, `w` wide at `x`: kicker, title and statement,
 * the settings in two columns filled in group order, then the validation note
 * across the width. With no page it draws nothing and only measures. Returns
 * the y of its lowest line.
 */
function appendixBody(
  page: PDFPage | null, content: PurposeAppendixContent, x: number, yTop: number, w: number, k: number,
  t: SheetTokens, f: SheetFonts, words: MapSheetWords,
): number {
  const z: Sz = { k, read: READ * k, lead: READ * k * 1.35 };
  let y = yTop - SHEET_TYPE.kicker * k;

  // Kicker, title and statement. The statement keeps a reading measure.
  if (page) sheetText(page, words.say('kickerDeliverable'), x, y, { font: f.sansBold, size: SHEET_TYPE.kicker * k, color: t.accent }, f);
  y -= (SHEET_SPACE.sm + SHEET_TYPE.title) * k;
  if (page) sheetText(page, words.translate(content.title), x, y, { font: f.sansBold, size: SHEET_TYPE.title * k, color: t.ink }, f);
  y -= SHEET_SPACE.md * k + z.read;
  y = paragraph(page, words.translate(content.statement), x, y, Math.min(w, 430 * k), t.dim, f, z);
  y -= SHEET_SPACE.xl * k;

  // Settings in two columns. Reading order runs down the left column, then
  // the right: the first half of the groups on the left.
  const gutter = SHEET_SPACE.xl * k;
  const colW = (w - gutter) / 2;
  const groups = groupsOf(content.settings, words);
  const half = Math.ceil(groups.length / 2);
  const cols = [y, y];
  groups.forEach((g, i) => {
    const c = i < half ? 0 : 1;
    cols[c] = drawGroup(page, g, x + c * (colW + gutter), cols[c]!, colW, t, f, z);
  });
  y = Math.min(cols[0]!, cols[1]!);
  let lowest = y + SHEET_SPACE.xl * k;

  // The validation note: a callout with a bar in the warning colour, from the
  // first line's cap height to the last line's baseline.
  if (content.validation) {
    y = groupHeading(page, words.say('validation'), x, y, w, t, f, z);
    const top = y + z.read * 0.75;
    const tone = { warn: t.warn, dim: t.dim, ink: t.ink } as const;
    const inset = SHEET_SPACE.lg * k;
    let last = y;
    content.validation.forEach((ln, i) => {
      if (i > 0) y -= SHEET_SPACE.sm * k;
      last = y = paragraph(page, words.translate(ln.text), x + inset, y, Math.min(w, 520 * k) - inset, tone[ln.tone], f, z) + z.lead;
      y -= z.lead;
    });
    if (page) page.drawRectangle({ x, y: last - z.read * 0.25, width: 3, height: top - (last - z.read * 0.25), color: pdfColor(t.warn) });
    lowest = last - z.read * 0.25;
  }
  return lowest;
}

/** Height the appendix takes at width `w` on a page of `pageSize`. */
export function styledAppendixHeight(
  content: PurposeAppendixContent, pageSize: readonly [number, number], w: number, t: SheetTokens, f: SheetFonts, words: MapSheetWords,
): number {
  return -appendixBody(null, content, 0, 0, w, pageScale(pageSize[0], pageSize[1]), t, f, words);
}

/** Draws the appendix on a page that has room for it, from `yTop` down. */
export function drawStyledAppendixOn(
  page: PDFPage, content: PurposeAppendixContent, x: number, yTop: number, w: number, t: SheetTokens, f: SheetFonts, words: MapSheetWords,
): void {
  appendixBody(page, content, x, yTop, w, pageScale(page.getWidth(), page.getHeight()), t, f, words);
}

/**
 * Add the appendix page: the appendix from the top margin, and the same
 * footer as sheet one.
 */
export function drawStyledPurposeAppendix(
  doc: PDFDocument,
  content: PurposeAppendixContent,
  pageSize: readonly [number, number],
  margin: number,
  footerLeft: string,
  /** The footer's page label, e.g. "4 / 4": the appendix is the set's last sheet. */
  pageLabel: string,
  t: SheetTokens,
  f: SheetFonts,
  words: MapSheetWords,
): void {
  const [PW, PH] = pageSize;
  const page = doc.addPage([PW, PH]);
  drawPaper(page, t);
  drawStyledAppendixOn(page, content, margin, PH - margin, PW - 2 * margin, t, f, words);
  drawFooter(page, footerLeft, pageLabel, margin, PW - margin, margin, t, f, words.draft);
}
