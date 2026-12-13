/**
 * watershedReportPdf.ts: lays the watershed study out page by page and saves
 * the PDF.
 *
 * Order: cover; reading guide; whole-site map; for each studied catchment its
 * summary, figures, network and timing, and detail map; data quality, method
 * and limits; appendix A. A part longer than a page continues on the next
 * page under the same spine, so the page count is at least 3 + 4 × sections
 * + 2. `renderWatershedReport` also returns which part each page belongs to.
 *
 * Every word comes from the catalog in the model's language. A withheld
 * figure is printed as its catalog reason, never as a dash. The same model,
 * with the same `generatedAt`, saves to the same bytes: the Info dates are
 * pinned to `generatedAt` and nothing reads the clock.
 *
 * Belongs to the report's lazy chunk (`loadWatershedReport`).
 */
import { PDFDocument } from 'pdf-lib';
import type { FlowGrid } from '../../simulation/flowPulse/flowTypes';
import { d8LengthBiasForCell } from '../../simulation/flowPulse/watershed/mainChannel';
import type { Figure, WithheldReason } from '../../simulation/flowPulse/watershed/catchmentMorphometrics';
import {
  MAX_FAR_INTERPOLATED_RUN, SUPPORTED_CHANNEL_INTERPOLATED_SHARE, SUPPORTED_MEASURED_SHARE,
} from '../../simulation/flowPulse/watershed/catchmentQuality';
import type { Verdict } from '../../simulation/flowPulse/watershed/catchmentQuality';
import {
  catchmentNarrative, formatHeight, formatLength, formatPercent, headline, qualityReasons, withheldText,
} from '../../simulation/flowPulse/watershed/watershedNarrative';
import { reportLocale } from '../../simulation/flowPulse/watershed/watershedReportModel';
import type {
  CatchmentHollow, CatchmentSection, ReportLanguage, ReportLocale, WatershedReportModel,
} from '../../simulation/flowPulse/watershed/watershedReportModel';
import type { DepressionEntry } from '../../simulation/flowPulse/depressionInventory';
import { UNIT_GAP, formatArea, formatNumber, formulaText, t, type StringKey } from '../../simulation/flowPulse/watershed/watershedStrings';
import { languageInfo } from '../../i18n/languages';
import { embedReportFonts, type ReportFonts } from '../sheetKit/fonts';
import { clampNotes } from './watershedReportOptions';
import {
  PALETTE, callout, chip, drawRuns, kpiRow, newPage, pageAfter, pageDims, paragraph, sectionTitle, table, widthOf,
  type PageCursor, type PageOrientation, type PageSize,
} from './pageKit';
import { drawMapPage, type MapLayers } from './mapPage';
import { DEFAULT_MINOR_SHARE } from '../../simulation/flowPulse/watershed/watershedPartition';
import { drawChannelProfile, fitSize, wrapText } from './charts';

export interface WatershedReportOptions {
  readonly size: PageSize;
  /** Portrait, the default, or landscape on the same paper. */
  readonly orientation?: PageOrientation;
  readonly encodePng: (rgba: Uint8Array, w: number, h: number) => Promise<Uint8Array>;
  readonly loadFont?: (name: string) => Promise<Uint8Array>;
  /** Faces to use when the report fonts cannot be embedded. Omitted: the failure is thrown. */
  readonly fallbackFonts?: (doc: PDFDocument) => Promise<ReportFonts>;
  /**
   * The raster layers the maps need beyond the model: the run's flow grid,
   * the DTM coverage per cell and the run's filled-cell mask.
   */
  readonly raster: { readonly grid: FlowGrid; readonly coverage: Uint8Array; readonly filled: Uint8Array | null };
  /** The grid placed in its coordinate system, so every map is labelled in it; see `MapLayers.world`. */
  readonly world?: MapLayers['world'];
  /** Source file name for the cover; left out when not given. */
  readonly sourceName?: string | null;
  /** Free text printed under the cover title block as "Notes"; see clampNotes. */
  readonly projectNotes?: string | null;
  /** Printed on the cover signature lines when given; blank lines otherwise. */
  readonly preparedBy?: string | null;
  readonly checkedBy?: string | null;
  /** A name per section label, shown as "C1 · name". The label stays the stable key. */
  readonly catchmentNames?: Readonly<Record<string, string>>;
  /** The vertical datum the heights are in, e.g. "LN02 (EPSG:5728)", named on the cover; null or omitted when not known. */
  readonly verticalDatum?: string | null;
  /** The unit the scan's heights are in, as the rest of the sheet prints them ('m', 'ft'); the method record names it. */
  readonly sourceVerticalUnit?: string | null;
  /** Printed on the cover and at the right of every footer: the PREVIEW / not survey-grade line. */
  readonly status?: string | null;
  /** Pages drawn right after the site map, and right before the data quality page. */
  readonly afterSiteMap?: (hooks: ReportHooks) => Promise<void> | void;
  readonly beforeQuality?: (hooks: ReportHooks) => Promise<void> | void;
}

/** What an extra part needs to start pages in the report's own style. */
export interface ReportHooks {
  readonly doc: PDFDocument;
  readonly fonts: ReportFonts;
  readonly size: PageSize;
  readonly orientation: PageOrientation;
  /** A new page under spine `id`, labelled `section`, with the report footer. */
  readonly start: (id: string, section: string) => PageCursor;
  /** Tags every page added since the last tag with `label`. */
  readonly tag: (label: string) => void;
}

export type ReportPart = 'cover' | 'guide' | 'summary' | 'details' | 'drainage' | 'quality' | 'appendix';
export interface ReportPageTag { readonly part: ReportPart; readonly label: string | null }

const SPINE_ID = { guide: '§', quality: '§', appendix: 'A' } as const;

export function watershedReportFilename(base: string, lang: ReportLanguage): string {
  return `${base}-watershed-report-${lang}.pdf`;
}

export async function buildWatershedReportPdf(model: WatershedReportModel, opts: WatershedReportOptions): Promise<Uint8Array> {
  return (await renderWatershedReport(model, opts)).bytes;
}

// --- Formatting -----------------------------------------------------------------

/** A figure's value in words, "≥ " before a minimum, or the catalog's reason when withheld. */
function fig(loc: ReportLocale, f: Figure<number>, fmt: (v: number) => string, approx = false): string {
  if ('withheld' in f) return withheldText(loc.lang, f.withheld);
  return `${approx ? APPROX : ''}${f.bound === 'minimum' ? '≥\u00a0' : ''}${fmt(f.value)}`;
}

/** Marks every figure of a catchment the data do not support. */
const APPROX = '~\u00a0';

/** The translation's draft notice, printed on the cover and every page; null once the language is reviewed. */
function draftNote(loc: ReportLocale): string | null {
  const info = languageInfo(loc.lang);
  return info.reviewed ? null : t(loc.lang, 'draft.note', { language: info.name });
}

function formatDate(loc: ReportLocale, d: Date): string {
  return new Intl.DateTimeFormat(loc.lang === 'en' ? 'en-GB' : languageInfo(loc.lang).tag, {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(d);
}

function cellText(loc: ReportLocale, [sx, sy]: readonly [number, number]): string {
  const a = formatNumber(loc.numberStyle, sx, 2);
  return sx === sy ? `${a}${UNIT_GAP}m` : `${a} × ${formatNumber(loc.numberStyle, sy, 2)}${UNIT_GAP}m`;
}

const verdictKey = (v: Verdict) => `verdict.${v}` as StringKey;

/** Ground returns per m²; withheld with its reason when the scale is unknown or no counts were recorded. */
function densityText(loc: ReportLocale, d: number | null): string {
  if (d === null) return t(loc.lang, 'quality.noScale');
  if (!(d > 0)) return t(loc.lang, 'quality.noCounts');
  return formatNumber(loc.numberStyle, d, 1);
}

/**
 * The note on the ground density basis: the analysed sample's own density
 * when no sample scale was supplied, scaled when the scale is above 1, none
 * when the run read every point. Null too when no density is printed.
 */
export function groundDensityNoteKey(model: WatershedReportModel): 'quality.densityAnalysed' | 'quality.densityScaled' | null {
  const printed = model.sections.filter((s) => s.quality.groundPointsPerM2 !== null && s.quality.groundPointsPerM2 > 0);
  if (printed.length === 0) return null;
  const scale = printed[0]!.quality.groundCountScale;
  if (scale === null) return 'quality.densityAnalysed';
  return scale > 1 ? 'quality.densityScaled' : null;
}

/**
 * The method record's vertical unit: metres, or the source unit with a note
 * that the catchment figures were converted to metres, or not known in metres.
 */
export function methodVerticalText(loc: ReportLocale, resolved: boolean, sourceUnit: string | null): string {
  if (!resolved) return t(loc.lang, 'method.verticalUnresolved');
  if (sourceUnit === null || sourceUnit === 'm' || sourceUnit === 'units') return t(loc.lang, 'method.verticalMetres');
  return t(loc.lang, 'method.verticalConverted', { unit: sourceUnit });
}

/**
 * The Check on site note for a hollow on the main channel: its depth, "less
 * than 0.1 m" below a tenth rather than a zero, and no depth when it is not
 * known in metres (the method record's vertical-unit row says why).
 */
export function checkOnSiteText(loc: ReportLocale, d: Pick<CatchmentHollow, 'areaM2' | 'maxFillDepthM'>): string {
  const area = d.areaM2 !== null ? formatArea(loc.numberStyle, d.areaM2) : withheldText(loc.lang, 'not-applicable');
  const m = d.maxFillDepthM;
  if (m === null) return t(loc.lang, 'checkOnSite.bodyNoDepth', { area });
  if (m < 0.1) return t(loc.lang, 'checkOnSite.bodyShallow', { area, depth: formatHeight(loc.numberStyle, 0.1) });
  return t(loc.lang, 'checkOnSite.body', { area, depth: formatHeight(loc.numberStyle, m) });
}

/**
 * A hollow's terrain storage to spill in cubic metres: "< 0.1" below a tenth,
 * one decimal below 10, whole numbers above. Withheld, the cell says "not
 * given" and the method record's vertical-unit row gives the reason, so a
 * long sentence is not repeated on every row.
 */
export function storageText(loc: ReportLocale, d: Pick<DepressionEntry, 'storageM3'>): string {
  const v = d.storageM3;
  if (v === null) return t(loc.lang, 'method.notGiven');
  if (v < 0.1) return `< ${formatNumber(loc.numberStyle, 0.1, 1)}`;
  return formatNumber(loc.numberStyle, v, v < 10 ? 1 : 0);
}

/** Whether the run filled depressions (Priority-Flood) before routing; a raw run routed over the terrain itself. */
function filledRun(model: WatershedReportModel): boolean {
  return model.provenance.methodIds.some((id) => id.startsWith('olv.simulation.terrain-flow.priority-flood'));
}

/**
 * The methods the run used: Priority-Flood filling only when it filled, and the
 * catchment-study methods only when a catchment was studied.
 */
function methodsListKey(model: WatershedReportModel): StringKey {
  const studied = model.sections.length > 0;
  if (filledRun(model)) return studied ? 'method.methodsList' : 'method.methodsListNoStudy';
  return studied ? 'method.methodsListRaw' : 'method.methodsListRawNoStudy';
}

/**
 * The limit on figures read from the filled drainage surface, with how high a
 * studied main channel's profile sits above the ground. None when no studied
 * catchment holds a filled hollow, where that surface is the ground; no depth
 * below 0.1 m, which would print as "up to < 0.1 m".
 */
function filledSurfaceLimit(model: WatershedReportModel, loc: ReportLocale): string[] {
  if (!filledRun(model) || !model.sections.some((s) => s.depressions.length > 0)) return [];
  let deepest = 0;
  for (const s of model.sections) deepest = Math.max(deepest, s.channelFillDepthM ?? 0);
  return [deepest >= 0.1
    ? t(loc.lang, 'limits.filledSurfaceDepth', { depth: formatHeight(loc.numberStyle, deepest) })
    : t(loc.lang, 'limits.filledSurface')];
}

function isOpen(s: CatchmentSection): boolean {
  const a = s.morph.areaM2;
  return !s.quality.complete || ('value' in a && a.bound === 'minimum');
}
/** Header size of the hollows table, whose five columns share the narrow column. */
export const HOLLOWS_HEADER_SIZE = 9;

/**
 * The hollows table's columns in a column `width` wide: rank, area, depth,
 * storage to spill and on a flow line. The header is set a little smaller
 * than other tables' so every header word fits its column in every language.
 */
export function hollowsColumns(loc: ReportLocale, width: number): { title: string; align: 'left' | 'right'; width: number }[] {
  const spec: readonly (readonly [string, 'left' | 'right', number])[] = [
    [t(loc.lang, 'table.rank'), 'left', 0.148], [`${t(loc.lang, 'table.area')} (m²)`, 'right', 0.188],
    [`${t(loc.lang, 'table.depth')} (m)`, 'right', 0.164], [`${t(loc.lang, 'table.storage')} (m³)`, 'right', 0.244],
    [t(loc.lang, 'table.onChannel'), 'right', 0.256],
  ];
  return spec.map(([title, align, f]) => ({ title, align, width: Math.floor(width * f) }));
}

// --- Local layout helpers -----------------------------------------------------

/** Kicker, a title wrapped at 24 pt, and an optional lede. */
function pageHeading(c: PageCursor, kicker: string, title: string, lede: string | null, fonts: ReportFonts, titleSize = 18): PageCursor {
  let y = c.y - 10.5;
  drawRuns(c.page, kicker.toUpperCase(), c.left, y, { font: fonts.bodyBold, size: 10.5, color: PALETTE.water }, fonts);
  y -= 6;
  for (const line of wrapText(title, fonts.titleBold, titleSize, c.right - c.left, fonts)) {
    y -= titleSize;
    drawRuns(c.page, line, c.left, y, { font: fonts.titleBold, size: titleSize, color: PALETTE.ink }, fonts);
    y -= 4;
  }
  let cur: PageCursor = { ...c, y: y - 8 };
  if (lede) cur = paragraph(cur, lede, fonts, { size: 11 });
  return { ...cur, y: cur.y - 6 };
}

/** A numbered list starting at `first`, kept to the cursor's column. */
function numberedFrom(first: number, c: PageCursor, items: readonly string[], fonts: ReportFonts, size: number): PageCursor {
  let cur = c;
  items.forEach((text, i) => {
    drawRuns(cur.page, String(first + i), cur.left, cur.y - size - 1, { font: fonts.titleBold, size: size + 2, color: PALETTE.water }, fonts);
    const next = paragraph({ ...cur, left: cur.left + 18 }, text, fonts, { size });
    cur = { ...next, left: c.left };
  });
  return cur;
}

/** A numbered list: the number in the title face, the text indented beside it. */
function numbered(c: PageCursor, items: readonly string[], fonts: ReportFonts, size = 10.5): PageCursor {
  let cur = c;
  items.forEach((text, i) => {
    if (cur.y - 16 < cur.bottom) cur = pageAfter(cur.ctx, fonts);
    drawRuns(cur.page, String(i + 1), cur.left, cur.y - size - 1, { font: fonts.titleBold, size: size + 2, color: PALETTE.water }, fonts);
    const next = paragraph({ ...cur, left: cur.left + 18 }, text, fonts, { size });
    // A continuation page comes back from newPage with the page's own left margin.
    cur = { ...next, left: cur.page === next.page ? cur.left : next.left };
  });
  return cur;
}

/** A narrative step: its name as a small label in a left column, the sentences beside it. */
function stepParagraph(c: PageCursor, label: string, text: string, fonts: ReportFonts, size = 10.5): PageCursor {
  const LABEL_W = 104;
  const cur = keep(c, 30, fonts);
  const lines = wrapText(label.toUpperCase(), fonts.bodyBold, 9.8, LABEL_W - 8, fonts);
  lines.forEach((line, k) => drawRuns(cur.page, line, cur.left, cur.y - size - k * 12, { font: fonts.bodyBold, size: 9.8, color: PALETTE.water }, fonts));
  const next = paragraph({ ...cur, left: cur.left + LABEL_W }, text, fonts, { size });
  const y = Math.min(next.y, cur.page === next.page ? cur.y - lines.length * 12 - 8 : next.y);
  return { ...next, y, left: cur.page === next.page ? cur.left : next.left };
}

function caption(c: PageCursor, text: string, fonts: ReportFonts): PageCursor {
  const lines = wrapText(text, fonts.body, 10.5, c.right - c.left, fonts);
  // Like every block, a caption that would cross the bottom margin starts the next page.
  c = keep(c, lines.length * 10.5 * 1.35, fonts);
  let y = c.y;
  for (const line of lines) {
    y -= 10.5 * 1.35;
    drawRuns(c.page, line, c.left, y, { font: fonts.body, size: 10.5, color: PALETTE.mute }, fonts);
  }
  return { ...c, y: y - 6 };
}

/** Starts a continuation page unless `needed` points fit above the bottom margin. */
function keep(c: PageCursor, needed: number, fonts: ReportFonts): PageCursor {
  return c.y - needed >= c.bottom ? c : pageAfter(c.ctx, fonts);
}

/** Terms in bold with their definitions beside them, ruled between rows. */
function definitions(c: PageCursor, rows: readonly (readonly [string, string])[], fonts: ReportFonts, size = 9.5): PageCursor {
  const termW = Math.floor((c.right - c.left) * 0.32);
  const step = size * 1.32;
  let cur = c;
  for (const [term, def] of rows) {
    const tl = wrapText(term, fonts.bodyBold, size, termW - 8, fonts);
    const dl = wrapText(def, fonts.body, size, c.right - c.left - termW, fonts);
    const h = Math.max(tl.length, dl.length) * step + 5;
    cur = keep(cur, h, fonts);
    tl.forEach((line, k) => drawRuns(cur.page, line, cur.left, cur.y - size - 2 - k * step, { font: fonts.bodyBold, size, color: PALETTE.ink }, fonts));
    dl.forEach((line, k) => drawRuns(cur.page, line, cur.left + termW, cur.y - size - 2 - k * step, { font: fonts.body, size, color: PALETTE.ink }, fonts));
    cur.page.drawLine({ start: { x: cur.left, y: cur.y - h + 2 }, end: { x: cur.right, y: cur.y - h + 2 }, thickness: 0.4, color: PALETTE.rule });
    cur = { ...cur, y: cur.y - h };
  }
  return { ...cur, y: cur.y - 8 };
}

/** Column widths from fractions of the text width. */
function cols(c: PageCursor, spec: readonly (readonly [string, 'left' | 'right', number])[]) {
  const w = c.right - c.left;
  return spec.map(([title, align, f]) => ({ title, align, width: Math.floor(w * f) }));
}

/** "C1 · Culvert at the north road" when the user named the catchment, else the label. */
function displayName(label: string, names: Readonly<Record<string, string>> | undefined): string {
  const name = names?.[label]?.trim();
  return name ? `${label} · ${name}` : label;
}

// --- Report -------------------------------------------------------------------

/** Type scale for one attempt at a fixed page; later attempts are tighter. */
interface Scale { readonly body: number; readonly table: number; readonly attempt: number; readonly last: boolean }
/** Later attempts shrink the maps first and the type a little (to 9 pt body), so a part keeps to one page. */
const SCALES: readonly Omit<Scale, 'last'>[] = Array.from({ length: 8 }, (_, attempt) => ({ body: Math.max(9, 11 - attempt * 0.4), table: Math.max(8.8, 10.6 - attempt * 0.4), attempt }));

/**
 * Draws a part that must stay on one page. When the content runs onto a
 * second page, the pages are removed and the part is drawn again with the
 * next, tighter type scale. The last scale is kept whatever it gives.
 */
async function onePage(doc: PDFDocument, draw: (s: Scale) => void | Promise<void>): Promise<void> {
  const start = doc.getPageCount();
  for (let k = 0; k < SCALES.length; k++) {
    const last = k === SCALES.length - 1;
    await draw({ ...SCALES[k]!, last });
    if (doc.getPageCount() <= start + 1 || last) return;
    while (doc.getPageCount() > start) doc.removePage(doc.getPageCount() - 1);
  }
}

export async function renderWatershedReport(
  model: WatershedReportModel,
  opts: WatershedReportOptions,
): Promise<{ bytes: Uint8Array; pages: readonly ReportPageTag[] }> {
  const loc = reportLocale(model);
  const doc = await PDFDocument.create();
  doc.setTitle(model.title, { showInWindowTitleBar: true });
  doc.setLanguage(languageInfo(loc.lang).tag);
  doc.setAuthor('OpenLiDARViewer');
  doc.setSubject(t(loc.lang, 'cover.kicker'));
  doc.setCreator(model.provenance.software);
  doc.setProducer('OpenLiDARViewer');
  doc.setCreationDate(model.provenance.generatedAt);
  doc.setModificationDate(model.provenance.generatedAt);
  const draft = draftNote(loc);
  let fonts: ReportFonts;
  try {
    fonts = opts.loadFont ? await embedReportFonts(doc, opts.loadFont) : await embedReportFonts(doc);
  } catch (err) {
    if (!opts.fallbackFonts) throw err;
    fonts = await opts.fallbackFonts(doc);
  }

  const pages: ReportPageTag[] = [];
  const tag = (part: ReportPart, label: string | null) => {
    while (pages.length < doc.getPageCount()) pages.push({ part, label });
  };
  const orientation: PageOrientation = opts.orientation ?? 'portrait';
  const footReport = t(loc.lang, 'footer.report', { title: model.title });
  const start = (id: string, section: StringKey, footer: string) =>
    newPage(doc, opts.size, { id, section: t(loc.lang, section), pageNo: doc.getPageCount() + 1, status: opts.status ?? null, note: draft }, fonts, footer, orientation);
  const hooks: ReportHooks = {
    doc, fonts, size: opts.size, orientation,
    start: (id, section) => newPage(doc, opts.size, { id, section, pageNo: doc.getPageCount() + 1, status: opts.status ?? null, note: draft }, fonts, footReport, orientation),
    tag: (label) => tag('drainage', label),
  };
  const layers = { sections: model.sections, network: model.network, grid: opts.raster.grid, coverage: opts.raster.coverage, filled: opts.raster.filled, world: opts.world ?? null };
  const pageH = pageDims(opts.size, orientation)[1];
  // Where a portrait map page's text starts, from the foot of the page.
  const textTop = (base: number, step: number, attempt: number): number => pageH * (base + step * attempt);

  await drawCover(doc, model, opts, fonts);
  tag('cover', null);
  await onePage(doc, async (sc) => {
    const c = start(SPINE_ID.guide, 'spine.guideMap', footReport);
    if (orientation === 'landscape') {
      const { map, text } = sideBySide(c);
      await drawMapPage(map, doc, model, { ...layers, partition: model.partition, bottomY: map.bottom }, fonts, opts.encodePng);
      drawGuide(text, model, loc, fonts, sc);
      return;
    }
    const below = await drawMapPage(c, doc, model, { ...layers, partition: model.partition, bottomY: textTop(0.26, 0.035, sc.attempt) }, fonts, opts.encodePng);
    drawGuide(below, model, loc, fonts, sc);
  });
  tag('guide', null);
  await opts.afterSiteMap?.(hooks);

  for (const s of model.sections) {
    const foot = t(loc.lang, 'footer.catchment', { title: model.title, label: s.label });
    await onePage(doc, (sc) => drawSummary(start(s.label, 'spine.summary', foot), s, loc, fonts, sc, displayName(s.label, opts.catchmentNames), model.network.thresholdM2, filledRun(model)));
    tag('summary', s.label);
    if (orientation === 'landscape') {
      // A landscape page is too short for the map and its tables: the map takes its page, the figures and tables the next.
      const c = start(s.label, 'spine.details', foot);
      await drawMapPage(c, doc, model, { ...layers, focus: s, focusTitle: displayName(s.label, opts.catchmentNames), bottomY: c.bottom }, fonts, opts.encodePng);
      await onePage(doc, (sc) => drawDetails(start(s.label, 'spine.details', foot), s, model, loc, fonts, sc));
      tag('details', s.label);
      continue;
    }
    await onePage(doc, async (sc) => {
      const c = start(s.label, 'spine.details', foot);
      const below = await drawMapPage(c, doc, model, { ...layers, focus: s, focusTitle: displayName(s.label, opts.catchmentNames), bottomY: textTop(0.3, 0.05, sc.attempt) }, fonts, opts.encodePng);
      drawDetails(below, s, model, loc, fonts, sc);
    });
    tag('details', s.label);
  }

  await opts.beforeQuality?.(hooks);
  await onePage(doc, (sc) => drawQuality(start(SPINE_ID.quality, 'spine.quality', footReport), model, loc, fonts, sc, opts.catchmentNames, opts.sourceVerticalUnit ?? null, d8LengthBiasForCell(opts.raster.grid.cellMetresX, opts.raster.grid.cellMetresY)));
  tag('quality', null);
  await onePage(doc, (sc) => drawAppendix(start(SPINE_ID.appendix, 'spine.appendix', footReport), loc, fonts, sc, model.sections.length > 0, filledRun(model)));
  tag('appendix', null);

  const bytes = await doc.save({ useObjectStreams: false });
  return { bytes, pages };
}

/**
 * A landscape map page: the map and its legend on the left, the text that a
 * portrait page sets under the map in a column on the right, from the top.
 */
function sideBySide(c: PageCursor): { map: PageCursor; text: PageCursor } {
  const split = Math.round(c.left + (c.right - c.left) * 0.56);
  return { map: { ...c, right: split }, text: { ...c, left: split + 24, y: c.y - 4 } };
}

// --- Cover ----------------------------------------------------------------------

async function drawCover(doc: PDFDocument, model: WatershedReportModel, opts: WatershedReportOptions, fonts: ReportFonts): Promise<void> {
  const loc = reportLocale(model);
  const [W, H] = pageDims(opts.size, opts.orientation);
  const page = doc.addPage([W, H]);
  page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: PALETTE.paper });
  const L = 56;
  const R = W - 56;
  const maxW = R - L;

  // Heading.
  let y = H - 64;
  drawRuns(page, t(loc.lang, 'cover.kicker').toUpperCase(), L, y, { font: fonts.bodyBold, size: 10.5, color: PALETTE.water }, fonts);
  y -= 8;
  for (const line of wrapText(model.title, fonts.titleBold, 18, maxW, fonts)) {
    y -= 18;
    drawRuns(page, line, L, y, { font: fonts.titleBold, size: 18, color: PALETTE.ink }, fonts);
    y -= 3;
  }
  const watersheds = model.partition.watersheds.filter((w) => !w.minor).length;
  const minor = model.partition.watersheds.length - watersheds;
  const counts = t(loc.lang, 'cover.counts', { watersheds, minor, share: DEFAULT_MINOR_SHARE * 100, catchments: model.sections.length });
  wrapText(counts, fonts.body, 11, maxW, fonts).forEach((line, k) => {
    y -= k === 0 ? 13 : 14;
    drawRuns(page, line, L, y, { font: fonts.body, size: 11, color: PALETTE.ink2 }, fonts);
  });
  if (opts.status) {
    for (const line of wrapText(opts.status, fonts.bodyBold, 11, maxW, fonts)) {
      y -= 16;
      drawRuns(page, line, L, y, { font: fonts.bodyBold, size: 11, color: PALETTE.earth }, fonts);
    }
  }

  const draft = draftNote(loc);
  if (draft) {
    y -= 14;
    drawRuns(page, draft, L, y, { font: fonts.body, size: 9.5, color: PALETTE.mute }, fonts);
  }

  // The cover has no map: the site map on the next page shows the same ground with its scale, key and coordinates.
  const across = W > H ? 4 : 2;
  const blockH = (8 / across) * 40;
  const notes = clampNotes(opts.projectNotes ?? '');
  const noteLines = notes ? wrapText(notes, fonts.body, 11, maxW, fonts) : [];

  // Data quality, under the heading.
  y -= 34;
  const dq = drawRuns(page, t(loc.lang, 'cover.dataQuality').toUpperCase(), L, y, { font: fonts.bodyBold, size: 10.5, color: PALETTE.mute }, fonts);
  let x = dq + 12;
  for (const s of model.sections) {
    x = drawRuns(page, displayName(s.label, opts.catchmentNames), x, y, { font: fonts.bodyBold, size: 11.25, color: PALETTE.ink }, fonts) + 5;
    x += chip(page, x, y, s.quality.verdict, t(loc.lang, verdictKey(s.quality.verdict)), fonts) + 14;
  }
  drawRuns(page, t(loc.lang, 'cover.measuredShare', { share: formatPercent(loc.numberStyle, model.site.measuredShare), data: formatPercent(loc.numberStyle, model.site.gridDataShare) }), L, y - 18, { font: fonts.body, size: 10.6, color: PALETTE.ink2 }, fonts);

  // Title block: hairlines only, a label over each value.
  const site = model.site;
  const cells: [string, string][] = [
    [t(loc.lang, 'cover.project'), model.title],
    [t(loc.lang, 'cover.file'), opts.sourceName ?? t(loc.lang, 'method.notGiven')],
    [t(loc.lang, 'cover.groundData'), t(loc.lang, 'cover.sourceNoFile', { points: formatNumber(loc.numberStyle, site.pointCount, 0), area: formatArea(loc.numberStyle, site.analysedAreaM2), cell: cellText(loc, site.cellSizeM) })],
    [t(loc.lang, 'method.crs'), site.crsName ?? t(loc.lang, 'quality.crsUnknown')],
    [t(loc.lang, 'cover.heights'), site.elevationsRelative
      ? t(loc.lang, 'cover.heightsRelative')
      : opts.verticalDatum ? t(loc.lang, 'cover.heightsDatum', { datum: opts.verticalDatum }) : t(loc.lang, 'cover.heightsRecorded')],
    [t(loc.lang, 'cover.issued'), t(loc.lang, 'cover.date', { date: formatDate(loc, model.provenance.generatedAt), software: model.provenance.software.replace(/ · built (?=\S+$)/, ` · ${t(loc.lang, 'software.built')} `) })],
    [t(loc.lang, 'cover.preparedBy'), opts.preparedBy?.trim() ?? ''],
    [t(loc.lang, 'cover.checkedBy'), opts.checkedBy?.trim() ?? ''],
  ];
  const colW = maxW / across;
  // The title block under the data quality line, the notes under the block.
  const top = y - 40;
  const base = top - blockH;
  page.drawLine({ start: { x: L, y: top }, end: { x: R, y: top }, thickness: 0.8, color: PALETTE.ink });
  cells.forEach(([label, value], i) => {
    const row = Math.floor(i / across);
    const cx = L + (i % across) * colW;
    const cyTop = top - row * 40;
    drawRuns(page, label.toUpperCase(), cx, cyTop - 12, { font: fonts.bodyBold, size: 9.1, color: PALETTE.mute }, fonts);
    const vs = fitSize(value, fonts.body, 11.25, colW - 12, fonts);
    // A value longer than the cell at the smallest size takes two lines, and so does one on a landscape cover's narrower cells.
    // A landscape cover's narrower cells wrap long values the same way.
    const wraps = widthOf(value, fonts.body, across > 2 && loc.lang === 'en' ? Math.max(vs, 9.5) : vs, fonts) > colW - 12;
    if (wraps) {
      wrapText(value, fonts.body, 8.5, colW - 12, fonts).forEach((line, k) => drawRuns(page, line, cx, cyTop - 24 - k * 10.5, { font: fonts.body, size: 8.5, color: PALETTE.ink }, fonts));
    } else if (value) drawRuns(page, value, cx, cyTop - 29, { font: fonts.body, size: vs, color: PALETTE.ink }, fonts);
    if (i % across === across - 1) page.drawLine({ start: { x: L, y: cyTop - 40 }, end: { x: R, y: cyTop - 40 }, thickness: 0.4, color: PALETTE.rule });
  });
  for (let k = 1; k < across; k++) page.drawLine({ start: { x: L + k * colW - 6, y: top }, end: { x: L + k * colW - 6, y: top - blockH }, thickness: 0.4, color: PALETTE.rule });
  if (noteLines.length > 0) {
    let ny = base - 12;
    drawRuns(page, t(loc.lang, 'cover.notes').toUpperCase(), L, ny, { font: fonts.bodyBold, size: 9.1, color: PALETTE.mute }, fonts);
    ny -= 4;
    for (const line of noteLines) {
      ny -= 14.5;
      drawRuns(page, line, L, ny, { font: fonts.body, size: 11, color: PALETTE.ink }, fonts);
    }
  }
}

// --- Reading guide (under the site map) ------------------------------------------------

/** A text area narrower than this sets its two columns one under the other: the right of a landscape map page. */
const STACK_BELOW = 420;

function drawGuide(c: PageCursor, model: WatershedReportModel, loc: ReportLocale, fonts: ReportFonts, sc: Scale): void {
  const stacked = c.right - c.left < STACK_BELOW;
  const mid = Math.round((c.left + c.right) / 2);
  const size = sc.body;
  let left: PageCursor = stacked ? { ...c, y: c.y - 4 } : { ...c, right: mid - 10, y: c.y - 4 };
  left = sectionTitle(left, t(loc.lang, 'guide.fiveThings'), fonts);
  left = numbered(left, (['guide.item1', 'guide.item2', filledRun(model) ? 'guide.item3' : 'guide.item3Raw'] as const).map((k) => t(loc.lang, k)), fonts, size);

  let right: PageCursor = stacked ? { ...left, y: left.y - 8 } : { ...c, left: mid + 10, y: c.y - 4 };
  right = sectionTitle(right, t(loc.lang, 'glossary.title'), fonts);
  right = definitions(right, (['catchment', 'watershed', 'divide', 'open'] as const).map((k) => [
    t(loc.lang, `glossary.${k}.term` as StringKey), t(loc.lang, `glossary.${k}.def` as StringKey),
  ] as const), fonts, size);
  caption(right, t(loc.lang, 'guide.footnote'), fonts);
}

// --- Catchment page A: summary and profile ------------------------------------------------

function drawSummary(c: PageCursor, s: CatchmentSection, loc: ReportLocale, fonts: ReportFonts, sc: Scale, name: string, thresholdM2: number, filled: boolean): void {
  const v = s.quality.verdict;
  let cur = pageHeading(c, t(loc.lang, 'summary.kicker', { label: name }), headline(s, loc), null, fonts);
  const x = drawRuns(cur.page, t(loc.lang, 'verdict.title').toUpperCase(), cur.left, cur.y - 9, { font: fonts.bodyBold, size: 10.5, color: PALETTE.mute }, fonts);
  const cw = chip(cur.page, x + 8, cur.y - 9, v, t(loc.lang, verdictKey(v)), fonts);
  // The verdict's sentence sits beside the chip, or on its own line when it is too long for that.
  const lede = t(loc.lang, `verdict.${v}.lede` as StringKey);
  const ledeX = x + 16 + cw;
  if (ledeX + widthOf(lede, fonts.body, 11, fonts) <= cur.right) {
    drawRuns(cur.page, lede, ledeX, cur.y - 9, { font: fonts.body, size: 11, color: PALETTE.ink2 }, fonts);
    cur = { ...cur, y: cur.y - 22 };
  } else {
    cur = caption({ ...cur, y: cur.y - 14 }, lede, fonts);
  }
  // An open catchment says so once, here, with the share of its divide on the data edge.
  const open = isOpen(s);
  if (open) cur = caption({ ...cur, y: cur.y + 6 }, t(loc.lang, 'summary.edgeShare', { share: formatPercent(loc.numberStyle, s.edgeInflowShare, 0) }), fonts);
  cur.page.drawLine({ start: { x: cur.left, y: cur.y + 4 }, end: { x: cur.right, y: cur.y + 4 }, thickness: 0.5, color: PALETTE.rule });
  cur = { ...cur, y: cur.y - 8 };

  const m = s.morph;
  // A value that cannot be derived shows a dash; the footnote under the row explains it.
  const dash = { value: '—', detail: '' };
  const notGiven = t(loc.lang, 'kpi.withheld');
  const approx = v === 'not-supported';
  const area = m.areaM2;
  const areaKpi = 'value' in area
    ? { value: fig(loc, area, (x) => formatArea(loc.numberStyle, x), approx), detail: area.bound === 'minimum' ? t(loc.lang, 'summary.kpi.areaOpen') : t(loc.lang, 'summary.kpi.areaBand', { band: formatArea(loc.numberStyle, m.areaBandM2) }) }
    : open ? dash : { value: notGiven, detail: withheldText(loc.lang, area.withheld) };
  const L = s.channel.lengthM;
  const S = s.channel.slope1085;
  const slopeDetail = 'value' in S ? t(loc.lang, 'summary.kpi.channelSlope', { slope: formatPercent(loc.numberStyle, S.value) }) : open ? '' : withheldText(loc.lang, S.withheld);
  const channelKpi = 'value' in L
    ? { value: fig(loc, L, (x) => formatLength(loc.numberStyle, x), approx), detail: slopeDetail }
    : open ? dash : { value: notGiven, detail: withheldText(loc.lang, L.withheld) };
  const R = m.reliefM;
  const reliefKpi = 'value' in R
    ? { value: fig(loc, R, (x) => formatHeight(loc.numberStyle, x), approx), detail: t(loc.lang, 'formula.relief') }
    : open ? dash : { value: notGiven, detail: withheldText(loc.lang, R.withheld) };
  const orderKpi = open
    ? dash
    : { value: `${approx ? APPROX : ''}${s.network.maxOrder}`, detail: t(loc.lang, 'summary.kpi.orderDetail', { length: formatLength(loc.numberStyle, s.network.lengthM) }) };
  cur = kpiRow(cur, [
    { ...areaKpi, label: t(loc.lang, 'summary.kpi.area') },
    { ...channelKpi, label: t(loc.lang, 'summary.kpi.channel') },
    { ...reliefKpi, label: t(loc.lang, 'summary.kpi.relief') },
    { ...orderKpi, label: t(loc.lang, 'summary.kpi.order') },
  ], fonts, { muted: v !== 'supported' });
  if (open) cur = caption({ ...cur, y: cur.y + 2 }, t(loc.lang, 'summary.kpi.openNote'), fonts);
  if (approx) cur = caption({ ...cur, y: cur.y + 2 }, t(loc.lang, 'figures.notSupportedNote'), fonts);

  cur = sectionTitle({ ...cur, y: cur.y - 2 }, t(loc.lang, 'summary.flowTitle'), fonts);
  for (const p of catchmentNarrative(s, loc, thresholdM2)) cur = stepParagraph(cur, t(loc.lang, p.lead), p.text, fonts, sc.body);

  const d = s.checkOnSite;
  if (d) {
    const body = checkOnSiteText(loc, d);
    // The box's name sits above it as a label, so the text reads as plain sentences.
    drawRuns(cur.page, t(loc.lang, 'checkOnSite.title').toUpperCase(), cur.left, cur.y - 11, { font: fonts.bodyBold, size: 9.8, color: PALETTE.ink }, fonts);
    cur = callout({ ...cur, y: cur.y - 16 }, body, 'warn', fonts);
  }

  // The main-channel profile fills what is left of the page, within limits.
  const room = cur.y - cur.bottom - 4;
  const MIN_CHART = 150;
  if (room < MIN_CHART && !sc.last) {
    pageAfter(cur.ctx, fonts);
    return;
  }
  // The chart takes the rest of the page, so the page ends filled.
  const h = Math.min(room, 380);
  if (h > 60) drawChannelProfile(cur.page, { x: cur.left, y: cur.y - 4 - h, width: cur.right - cur.left, height: h }, s.channel, loc, fonts, filled);
}

// --- Catchment page B: map, figures, network and timing -----------------------------------

function drawDetails(c: PageCursor, s: CatchmentSection, model: WatershedReportModel, loc: ReportLocale, fonts: ReportFonts, sc: Scale, under?: PageCursor): void {
  // The figures column is the wider one; the order and hollow tables fit the narrower.
  const mid = Math.round(c.left + (c.right - c.left) * 0.54);
  const m = s.morph;
  const ch = s.channel;
  const open = isOpen(s);
  const notSupported = s.quality.verdict === 'not-supported';
  const n2 = (x: number) => formatNumber(loc.numberStyle, x, 2);
  const n1 = (x: number) => formatNumber(loc.numberStyle, x, 1);
  const n0 = (x: number) => formatNumber(loc.numberStyle, x, 0);
  const pct = (x: number) => formatNumber(loc.numberStyle, x * 100, 1);
  const hypso: Figure<number> = 'value' in m.hypsometry ? { value: m.hypsometry.value.integral } : m.hypsometry;
  const openFig: Figure<number> = { withheld: 'open-catchment' };
  const a = m.areaM2;
  const inHa = 'value' in a && a.value >= 10_000;
  // Parameter, figure, number format, unit.
  const rows: [StringKey, Figure<number>, (x: number) => string, string][] = [
    ['figures.area', a, inHa ? (x) => formatNumber(loc.numberStyle, x / 10_000, 2) : n0, inHa ? 'ha' : 'm²'],
    ['figures.perimeter', m.perimeterM, n0, 'm'],
    ['figures.gravelius', m.gravelius, n2, ''],
    ['figures.elongation', m.elongation, n2, ''],
    ['figures.circularity', m.circularity, n2, ''],
    ['figures.formFactor', m.formFactor, n2, ''],
    ['figures.basinLength', m.basinLengthM, n0, 'm'],
    ['figures.relief', m.reliefM, n1, 'm'],
    [m.elevationsRelative ? 'figures.meanHeightAboveOutlet' : 'figures.meanElevation', m.meanElevationM, n1, 'm'],
    ['figures.meanSlope', m.meanSlopePct, n1, '%'],
    ['figures.hypsometricIntegral', hypso, n2, ''],
    ['figures.channelLength', ch.lengthM, n0, 'm'],
    ['figures.slope1085', ch.slope1085, pct, '%'],
    ['figures.taylorSchwarz', ch.slopeTaylorSchwarz, pct, '%'],
    ['figures.maxOrder', open ? openFig : { value: s.network.maxOrder }, n0, ''],
    ['figures.networkLength', open ? openFig : { value: s.network.lengthM }, n0, 'm'],
  ];

  // Left column: the basin figures. Withheld ones are listed once under their reason.
  const stacked = c.right - c.left < STACK_BELOW;
  let left: PageCursor = stacked ? { ...c, y: c.y - 2 } : { ...c, right: mid - 9, y: c.y - 2 };
  left = sectionTitle(left, t(loc.lang, 'figures.title'), fonts);
  const shown = rows.filter(([, f]) => 'value' in f);
  left = table(left, cols(left, [[t(loc.lang, 'table.parameter'), 'left', 0.6], [t(loc.lang, 'table.value'), 'right', 0.17], ['', 'left', 0.03], [t(loc.lang, 'table.unit'), 'left', 0.2]]),
    shown.map(([k, f, fmt, unit]) => [t(loc.lang, k), fig(loc, f, fmt, notSupported), '', unit]), fonts, { size: sc.table });
  if (notSupported) left = caption(left, t(loc.lang, 'figures.notSupportedNote'), fonts);
  const byReason = new Map<string, string[]>();
  for (const [k, f] of rows) {
    if (!('withheld' in f)) continue;
    const list = byReason.get(f.withheld) ?? [];
    list.push(t(loc.lang, k));
    byReason.set(f.withheld, list);
  }
  if (open) {
    // One line for an open catchment instead of a list of withheld figures.
    byReason.delete('open-catchment');
    left = caption(left, t(loc.lang, 'figures.openNote'), fonts);
  }
  for (const [reason, items] of byReason) {
    left = caption(left, t(loc.lang, 'figures.withheldList', { items: items.join(', '), reason: withheldText(loc.lang, reason as WithheldReason) }), fonts);
  }

  // Right column: flow lines by order, hollows, time of concentration and peak flow.
  let right: PageCursor = under ? { ...under, y: under.y - 2 } : stacked ? { ...left, y: left.y - 8 } : { ...c, left: mid + 9, y: c.y - 2 };
  const orders = [...s.network.byOrder.entries()].sort((a, b) => a[0] - b[0]);
  // An open catchment's network is not derived (see the note in the left column).
  if (!open) right = sectionTitle(right, t(loc.lang, 'network.ordersTitle'), fonts);
  if (open) {
    // Nothing to list.
  } else if (orders.length === 0) {
    right = caption(right, t(loc.lang, 'network.noLines', { threshold: formatArea(loc.numberStyle, model.network.thresholdM2) }), fonts);
  } else {
    right = table(right, cols(right, [[t(loc.lang, 'table.order'), 'left', 0.3], [t(loc.lang, 'table.segments'), 'right', 0.3], [`${t(loc.lang, 'table.length')} (m)`, 'right', 0.4]]),
      orders.map(([o, v]) => [String(o), String(v.segments), formatNumber(loc.numberStyle, v.lengthM, 0)]), fonts, { size: sc.table });
  }

  right = sectionTitle(right, t(loc.lang, 'network.hollowsTitle'), fonts);
  // Hollows at least 0.1 m deep (or of unknown depth) are listed; the shallower rest are counted. With none listed, the largest is.
  const hollows = [...s.depressions].sort((a, b) => b.cells - a.cells || a.rank - b.rank);
  if (hollows.length === 0) {
    right = caption(right, t(loc.lang, 'network.noHollows'), fonts);
  } else {
    let listed = hollows.filter((d) => d.maxFillDepthM === null || d.maxFillDepthM >= 0.1);
    if (listed.length === 0) listed = [hollows[0]!];
    const rest = hollows.length - listed.length;
    const rows = listed.map((d) => [
      String(d.rank),
      d.areaM2 !== null ? formatNumber(loc.numberStyle, d.areaM2, 0) : withheldText(loc.lang, 'not-applicable'),
      d.maxFillDepthM === null ? t(loc.lang, 'method.notGiven') : d.maxFillDepthM < 0.1 ? `< ${formatNumber(loc.numberStyle, 0.1, 1)}` : formatNumber(loc.numberStyle, d.maxFillDepthM, 1),
      storageText(loc, d),
      t(loc.lang, d.onFlowLine ? 'table.yes' : 'table.no'),
    ]);
    // The count row sits under the depth and storage columns, the widest pair.
    if (rest > 0) rows.push(['', '', '', t(loc.lang, 'network.plusShallower', { count: rest, depth: formatHeight(loc.numberStyle, 0.1) }), '']);
    right = table(right, hollowsColumns(loc, right.right - right.left), rows, fonts, { size: sc.table, headerSize: HOLLOWS_HEADER_SIZE });
  }
}

// --- Quality, method and limits -----------------------------------------------------------

function drawQuality(c: PageCursor, model: WatershedReportModel, loc: ReportLocale, fonts: ReportFonts, sc: Scale, names?: Readonly<Record<string, string>>, sourceVerticalUnit: string | null = null, d8Bias = d8LengthBiasForCell(1, 1)): void {
  let cur = pageHeading(c, t(loc.lang, 'quality.kicker'), t(loc.lang, 'quality.title'), null, fonts);
  const p = model.provenance;
  const ts = { size: sc.table };

  // With no studied catchment there is no verdict, so the section is left out.
  if (model.sections.length > 0) {
    cur = sectionTitle(cur, t(loc.lang, 'quality.verdictsTitle'), fonts);
    cur = paragraph(cur, t(loc.lang, 'quality.rule', {
      measured: formatPercent(loc.numberStyle, SUPPORTED_MEASURED_SHARE, 0),
      channel: formatPercent(loc.numberStyle, SUPPORTED_CHANNEL_INTERPOLATED_SHARE, 0),
      cells: MAX_FAR_INTERPOLATED_RUN,
    }), fonts, { size: sc.body });
    cur = table(cur, cols(cur, [
      [t(loc.lang, 'table.catchment'), 'left', 0.16], [t(loc.lang, 'table.verdict'), 'left', 0.17],
      [`${t(loc.lang, 'quality.measuredShare')} (%)`, 'right', 0.19], [`${t(loc.lang, 'quality.channelInterpolated')} (%)`, 'right', 0.27],
      [t(loc.lang, 'quality.pointDensity'), 'right', 0.21],
    ]), model.sections.map((s) => [
      displayName(s.label, names), t(loc.lang, verdictKey(s.quality.verdict)), formatNumber(loc.numberStyle, s.quality.measuredShare * 100, 1),
      formatNumber(loc.numberStyle, s.quality.channelInterpolatedShare * 100, 1),
      densityText(loc, s.quality.groundPointsPerM2),
    ]), fonts, ts);
    const densityNote = groundDensityNoteKey(model);
    if (densityNote) cur = paragraph(cur, t(loc.lang, densityNote), fonts, { size: sc.body });
    for (const s of model.sections) {
      const parts = [...qualityReasons(s.quality, loc)];
      if (isOpen(s)) parts.push(t(loc.lang, 'summary.edgeShare', { share: formatPercent(loc.numberStyle, s.edgeInflowShare, 0) }));
      cur = paragraph(cur, parts.join(' '), fonts, { lead: `${s.label}.`, size: sc.body });
    }
  }

  cur = sectionTitle(cur, t(loc.lang, 'limits.title'), fonts);
  // The catchment pages are the ones that omit a time of concentration, so a
  // sheet with no studied catchment has no such pages to describe.
  const limits = [
    t(loc.lang, 'limits.terrainOnly'), t(loc.lang, 'limits.d8', { bias: formatPercent(loc.numberStyle, d8Bias, 1), square: formatPercent(loc.numberStyle, d8LengthBiasForCell(1, 1), 1) }),
    ...(filledRun(model) ? [t(loc.lang, 'limits.filled')] : []),
    ...filledSurfaceLimit(model, loc),
    t(loc.lang, 'limits.interpolated'), t(loc.lang, 'limits.open'),
    ...(model.sections.length > 0 ? [t(loc.lang, 'limits.notComputed')] : []),
    t(loc.lang, 'limits.screening'),
  ];
  // Two columns of numbered limits, numbered down the left column first.
  const mid = Math.round((cur.left + cur.right) / 2);
  const half = Math.ceil(limits.length / 2);
  const colL = numberedFrom(1, { ...cur, right: mid - 10 }, limits.slice(0, half), fonts, sc.body);
  const colR = numberedFrom(half + 1, { ...cur, left: mid + 10 }, limits.slice(half), fonts, sc.body);
  cur = { ...cur, y: Math.min(colL.y, colR.y) };

  cur = sectionTitle(cur, t(loc.lang, 'method.title'), fonts);
  table(cur, cols(cur, [[t(loc.lang, 'table.parameter'), 'left', 0.28], [t(loc.lang, 'table.value'), 'left', 0.72]]), [
    [t(loc.lang, 'method.methods'), t(loc.lang, methodsListKey(model))],
    [t(loc.lang, 'method.threshold'), formatArea(loc.numberStyle, model.network.thresholdM2)],
    // The methods line names Priority-Flood filling when the run filled, so depression handling has no row of its own.
    [t(loc.lang, 'method.vertical'), methodVerticalText(loc, model.site.verticalResolved, sourceVerticalUnit)],
    [t(loc.lang, 'method.runDigest'), halves(p.runDigest)],
    [t(loc.lang, 'method.fieldDigest'), halves(p.fieldDigest)],
    ...(p.sourceSha256 ? [[t(loc.lang, 'method.sourceSha256'), halves(p.sourceSha256)]] : []),
  ], fonts, { size: sc.table });
}

/** A long digest split in the middle, so it wraps into two even lines. */
function halves(d: string): string {
  return d.length > 32 ? `${d.slice(0, Math.ceil(d.length / 2))} ${d.slice(Math.ceil(d.length / 2))}` : d;
}

// --- Appendix A ----------------------------------------------------------------------------

const APPENDIX_ROWS = [
  'area', 'perimeter', 'gravelius', 'elongation', 'circularity', 'formFactor', 'basinLength', 'meanElevation',
  'hypsometry', 'meanSlope', 'channelLength', 'slope1085', 'taylorSchwarz', 'strahler', 'fill', 'edge',
] as const;

/**
 * The rows a report with no studied catchment still uses: stream order on the
 * site map, the fill behind every map, and the open catchment of the terms and
 * limits. The catchment figures' rows are left out with the catchment pages.
 */
export const APPENDIX_ROWS_NO_CATCHMENT: readonly (typeof APPENDIX_ROWS)[number][] = ['strahler', 'fill', 'edge'];

/** The appendix rows a run uses: a raw run filled nothing, so it has no depression-filling row. */
function appendixRows(studied: boolean, filled: boolean): readonly (typeof APPENDIX_ROWS)[number][] {
  const rows = studied ? APPENDIX_ROWS : APPENDIX_ROWS_NO_CATCHMENT;
  return filled ? rows : rows.filter((id) => id !== 'fill');
}

function drawAppendix(c: PageCursor, loc: ReportLocale, fonts: ReportFonts, sc: Scale, studied: boolean, filled: boolean): void {
  const cur = pageHeading(c, t(loc.lang, 'appendix.kicker'), t(loc.lang, 'appendix.title'), null, fonts);
  table(cur, cols(cur, [[t(loc.lang, 'table.term'), 'left', 0.19], [t(loc.lang, 'table.definition'), 'left', 0.46], [t(loc.lang, 'table.source'), 'left', 0.35]]),
    appendixRows(studied, filled).map((id) => [
      t(loc.lang, `appendix.${id}.term` as StringKey), formulaText(loc, `appendix.${id}.def` as StringKey), t(loc.lang, `appendix.${id}.source` as StringKey),
    ]), fonts, { size: sc.table });
}
