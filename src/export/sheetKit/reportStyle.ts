/**
 * reportStyle.ts: the Light and Dark styles for the text reports (terrain
 * intelligence, space, Contour Studio deliverable).
 *
 * A report keeps its content and layout; a style changes its type to Figtree
 * and Courier, its colours to the style's tokens, and paints every page in the
 * style's paper. Classic is the report as before, byte for byte: the caller
 * gets null and embeds its standard fonts as it always did.
 */
import { StandardFonts, rgb, type PDFDocument, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';
import { pdfInfoDate } from '../../pdfInfoDate';
import { wrapReportField } from '../../winAnsiText';
import { embedSheetFonts, type SheetFonts } from './fonts';
import { drawPaper } from './primitives';
import { sheetTokens, type SheetRgb, type SheetStyle, type SheetTokens } from './tokens';

interface StyledReport {
  readonly tokens: SheetTokens;
  readonly fonts: SheetFonts;
  /** A token colour as pdf-lib's RGB. */
  color(c: SheetRgb): RGB;
  /** A colour between two tokens, `k` of the way from `a` to `b`. */
  mix(a: SheetRgb, b: SheetRgb, k: number): RGB;
  /** Stop painting new pages. Call once drawing is done, before the save. */
  done(): void;
}

/**
 * Set up `doc` for a Light or Dark report: embed the sheet fonts and paint
 * every page added from now on in the style's paper. Null for Classic or no
 * style. Call before the first page is added.
 */
async function startStyledReport(
  doc: PDFDocument,
  style: SheetStyle | null | undefined,
  loadFont?: (name: string) => Promise<Uint8Array>,
): Promise<StyledReport | null> {
  if (style !== 'light' && style !== 'dark') return null;
  const tokens = sheetTokens(style);
  const fonts = await embedSheetFonts(doc, loadFont);
  const addPage = doc.addPage.bind(doc);
  doc.addPage = ((...a: Parameters<PDFDocument['addPage']>) => {
    const page = addPage(...a);
    drawPaper(page, tokens);
    return page;
  }) as PDFDocument['addPage'];
  return {
    tokens,
    fonts,
    color: (c) => rgb(c[0], c[1], c[2]),
    mix: (a, b, k) => rgb(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k),
    done: () => { doc.addPage = addPage; },
  };
}

/** What a report draws with: the style, or null for Classic, and its two faces. */
interface OpenedReport {
  readonly kit: StyledReport | null;
  readonly font: PDFFont;
  readonly bold: PDFFont;
}

/**
 * Stamp a report's Info dictionary and pick its faces. The title is announced
 * in the viewer's title bar (ViewerPreferences DisplayDocTitle) and the
 * language is tagged, the supported accessibility hooks of this PDF library.
 * CreationDate and ModDate come from `date`, or the epoch when the report
 * prints none, so two builds of the same input are byte-identical (see
 * src/pdfInfoDate.ts). Light and Dark take the sheet fonts; Classic embeds
 * Helvetica as before.
 */
export async function openReport(
  doc: PDFDocument,
  title: string,
  date: Parameters<typeof pdfInfoDate>[0],
  render: { readonly style?: SheetStyle | null; readonly loadFont?: (name: string) => Promise<Uint8Array> },
  /** BCP 47 tag of the report's language; English (United States) by default. */
  languageTag = 'en-US',
): Promise<OpenedReport> {
  doc.setTitle(title, { showInWindowTitleBar: true });
  doc.setLanguage(languageTag);
  doc.setAuthor('OpenLiDARViewer');
  const infoStamp = pdfInfoDate(date);
  doc.setCreationDate(infoStamp);
  doc.setModificationDate(infoStamp);
  const kit = await startStyledReport(doc, render.style, render.loadFont);
  const font = kit ? kit.fonts.sans : await doc.embedFont(StandardFonts.Helvetica);
  const bold = kit ? kit.fonts.sansBold : await doc.embedFont(StandardFonts.HelveticaBold);
  return { kit, font, bold };
}

/** Type of the provenance table: size, line pitch and the key column's width. */
const PROV_SIZE = 8.5;
const PROV_LEAD = 12.5;
const PROV_KEY_W = 132;

interface ProvenanceRow { readonly key: string[]; readonly value: string[] }

/** `Key  Value` stamp lines as rows of a two-column table `width` points wide. */
export function provenanceRows(lines: readonly string[], width: number, kit: StyledReport): ProvenanceRow[] {
  const f = kit.fonts;
  const wrap = (s: string, font: PDFFont, w: number): string[] => wrapReportField(s, font, PROV_SIZE, w, false);
  return lines.map((line) => {
    // A line that holds a line break is no row, and is not searched for one.
    const m = /[\n\r\u2028\u2029]/.test(line) ? null : /^(.+?) {2,}(.+)$/.exec(line);
    return m
      ? { key: wrap(m[1]!, f.sans, PROV_KEY_W - 10), value: wrap(m[2]!, f.sans, width - PROV_KEY_W) }
      : { key: [], value: wrap(line, f.sans, width - PROV_KEY_W) };
  });
}

/** Height {@link drawProvenanceRows} uses. */
export function provenanceHeight(rows: readonly ProvenanceRow[]): number {
  return rows.reduce((a, r) => a + Math.max(r.key.length, r.value.length) * PROV_LEAD, 0);
}

/** Where a block of lines goes on: a page, and the first baseline on it. */
interface BlockStart { readonly page: PDFPage; readonly y: number }

/**
 * Draws the rows from `start`. A row that would end below `floor` goes to the
 * page `next` opens, and a row taller than a page goes on from page to page.
 */
export function drawProvenanceRows(start: BlockStart, rows: readonly ProvenanceRow[], x: number, kit: StyledReport, floor: number, next: () => BlockStart): void {
  const t = kit.tokens, f = kit.fonts;
  let { page, y } = start;
  let top = y;
  const turn = (): void => { ({ page, y } = next()); top = y; };
  for (const r of rows) {
    const lines = Math.max(r.key.length, r.value.length);
    if (y < top && y - lines * PROV_LEAD < floor) turn();
    for (let from = 0; from < lines;) {
      const n = Math.min(lines - from, Math.max(1, Math.floor((y - floor) / PROV_LEAD)));
      r.key.slice(from, from + n).forEach((ln, i) => page.drawText(ln, { x, y: y - i * PROV_LEAD, size: PROV_SIZE, font: f.sans, color: kit.color(t.dim) }));
      r.value.slice(from, from + n).forEach((ln, i) => page.drawText(ln, { x: x + PROV_KEY_W, y: y - i * PROV_LEAD, size: PROV_SIZE, font: f.sans, color: kit.color(t.ink) }));
      y -= n * PROV_LEAD;
      from += n;
      if (from < lines) turn();
    }
  }
}
