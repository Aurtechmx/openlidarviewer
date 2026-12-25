/**
 * mapSheetSeriesPdf.ts: one PDF with a page for each chosen finding or zone,
 * in the Light and Dark sheet styles.
 *
 * The map pages are painted by the single map sheet's own page painter, from
 * the same terrain input. A perspective page holds a picture of the points and
 * states that it has no scale. Every item page states its source, its basis,
 * the evidence line and what was not read. A note that does not fit is printed
 * whole in an annex, and the item page names the page it is on. Pages are
 * planned first and drawn one at a time. A character the fonts do not have is
 * printed as "?", and the page and the result say so.
 */
import { PDFDocument, type PDFPage } from 'pdf-lib';
import { INPUT_NOT_RECORDED_NOTE, sourceSha256Text } from '../../science/exportDigestRecord';
import { crsOriginLine } from '../../science/crsOrigin';
import type { RunStop } from '../../process/runRecord';
import type { ZoneSummaryPayload } from '../../terrain/export/zoneSummaryPayload';
import type { TerrainFindingPayload } from '../../terrain/inspection/findingRecord';
import type { ZoneHeights } from '../../terrain/ground/zoneSummary';
import type { ContourFeature, ContourFeatureModel } from '../../terrain/contour/contourFeatureModel';
import { ptPerWorldAtScale, type Box, type Frame } from '../../terrain/contour/mapSheetLayout';
import { MAP_PAGE, flowBlocks, type PlacedBlock } from '../../terrain/contour/mapSheetPagePlan';
import {
  SERIES_DEFAULT_BUDGET, planSeries, type PlannedSeriesItem, type SeriesItemFacts, type SeriesPage, type SeriesPlan, type SeriesProblem, type SeriesScalePolicy,
} from '../../terrain/contour/mapSheetSeriesPlan';
import { embedSheetFonts, missingCharacters, type SheetFonts } from '../../export/sheetKit/fonts';
import { classifyCells, contourSheetRelief, holeInWindow, rasterSizeFor, type ContourSheetRelief } from '../../export/sheetKit/contourSheetModel';
import {
  clipPolyline, dataBlockHeight, drawDataBlock, drawFooter, drawLegendRow, drawPaper, drawSectionLines, legendRowHeight, pdfColor, sectionLinesHeight,
  sheetText, sheetTextWidth, wrapAtMost, wrapSectionLabel, wrapSheetText, wrapTitle, wrapWithin, type DataRow, type LegendKey,
} from '../../export/sheetKit/primitives';
import { SHEET_SPACE, SHEET_TYPE, sheetTokensFor, type SheetBackground, type SheetRgb, type SheetTokens } from '../../export/sheetKit/tokens';
import type { SheetMeasurement } from '../../export/sheetKit/sheetMeasurement';
import { mapSheetWords, type MapSheetWords } from '../../export/localizeMapSheet';
import { reportSeriesWords } from '../../export/localizeReportSeries';
import type { SheetWords } from '../../export/localizeSheet';
import { REPORT_SERIES_TEXT, type ReportSeriesKey } from '../../i18n/deliverables/reportSeries';
import type { SourceRecord } from '../../model/sourceRecord';
import { ENGLISH, type ExportLocale } from '../../i18n/exportLocale';
import { grouped } from '../../i18n/numberStyle';
import { badge, drawMapLayers, groupThousands, paintMapPage, type MapTransform } from './mapSheetPagePainter';
import { drawRunningHead, planDataPage, sheetBlocks, SCALES, SHEET_PT, type BlockId, type PanelContext, type SheetBlock } from './mapSheetStyled';
import { annotationColor } from './mapSheetStyledMarks';
import { mapSheetFacts, type MapSheetFacts, type MapSheetInput, type SheetSize } from './mapSheetPdf';

/** What the pages state about the scan itself. */
export interface SeriesScan {
  readonly name: string;
  readonly crs: string | null;
  readonly verticalDatum: string | null;
  /** Horizontal positions are longitude and latitude in degrees. */
  readonly geographic: boolean;
  /** English unit labels, such as "m"; "US ft" for the US survey foot on both axes. */
  readonly unit: string;
  readonly verticalUnit: string;
  /** True when the scan states no height unit and that of its coordinates is used. */
  readonly verticalUnitAssumed: boolean;
  readonly points: { readonly loaded: number; readonly declared: number | null };
  /** A clip box or a point filter keeps some loaded points off the screen. */
  readonly pointsHidden: boolean;
  /** More than one open scan is shown, so a picture can hold points of the others. */
  readonly otherScans: boolean;
}

/** The group of terrain cells a finding was saved from. */
export interface SeriesGroup extends Pick<TerrainFindingPayload, 'bounds' | 'levelCounts' | 'measured' | 'interpolated' | 'maxResidual' | 'zUnit'> {
  /** The ground its bounds take, in the terrain grid's frame; null when it was saved on another grid. */
  readonly box: Box | null;
}

export interface SeriesFinding {
  readonly type: 'note' | 'info' | 'warning' | 'issue';
  readonly issue: { readonly severity: 'low' | 'medium' | 'high' | 'critical'; readonly status: 'open' | 'resolved' } | null;
  /** Null when the note is left out. */
  readonly note: string | null;
  /** East, north and height in the scan's coordinates; null when left out. */
  readonly position: readonly [number, number, number] | null;
  /** Days as printed: UTC days say so, and the day of the observation is the one in the note's Observed field. Null when left out. */
  readonly dates: { readonly created: string; readonly updated: string; readonly observed: string | null } | null;
  readonly measurement: SheetMeasurement | null;
  /** The file the finding was made on, when it is not confirmed to be the open scan's. */
  readonly recordedOn: SourceRecord | null;
  /** The same for its measurement. */
  readonly measuredOn: SourceRecord | null;
  readonly group: SeriesGroup | null;
  /** Where the finding is on the map, in the terrain grid's frame. */
  readonly at: readonly [number, number];
}

export interface SeriesZone {
  readonly name: string;
  readonly payload: ZoneSummaryPayload;
  /** The outline in the terrain grid's frame. */
  readonly ring: ReadonlyArray<readonly [number, number]>;
}

/** A picture of the points from one camera. */
export interface SeriesPicture {
  readonly bytes: Uint8Array;
  readonly type: 'jpeg' | 'png';
  /** Where the finding is, as shares of the picture's width and height from its lower left; null when outside. */
  readonly mark: readonly [number, number] | null;
}

export interface SeriesView {
  readonly projection: 'perspective' | 'parallel';
  /** The saved view whose stored display settings are not applied, or null. */
  readonly otherDisplay: {
    readonly name: string;
    /** Its place among the saved views with its name, and how many there are; null when it is the only one. */
    readonly place: readonly [place: number, of: number] | null;
  } | null;
  readonly picture: (widthPx: number, heightPx: number, signal: AbortSignal | undefined) => Promise<SeriesPicture>;
}

/** One thing that can have a page. */
export interface SeriesEntry {
  readonly id: string;
  /** In English for a zone; its page words the heading from the zone's name. */
  readonly title: string;
  readonly finding: SeriesFinding | null;
  readonly zone: SeriesZone | null;
  /** The picture of a perspective page; null for a map in plan. */
  readonly view: SeriesView | null;
  /** The ground the map must show, in the terrain grid's frame, with its padding. */
  readonly window: Box | null;
}

export interface ReportSeriesInput {
  /** Empty, or the English default, for the default title in the export language. */
  readonly title: string;
  readonly preparedBy: string;
  readonly generatedAt: Date;
  readonly sheet: SheetSize;
  readonly orientation: 'portrait' | 'landscape';
  readonly style: 'light' | 'dark';
  readonly background?: SheetBackground;
  readonly locale?: ExportLocale;
  readonly onUntranslated?: (text: string) => void;
  readonly build: string | null;
  readonly policy: SeriesScalePolicy;
  /** Print the coordinate values beside the map ticks. */
  readonly gridLabels: boolean;
  /** Add the terrain's data, accuracy figures and elevation ramp as a last page. */
  readonly methodPage: boolean;
  readonly scan: SeriesScan;
  /** The single map sheet's input for the terrain on screen, or null without one. */
  readonly terrain: MapSheetInput | null;
  /** Metres per ground unit; null when it is not known. */
  readonly unitToMetres: number | null;
  /** Everything that can be chosen. */
  readonly entries: readonly SeriesEntry[];
  /** Chosen IDs, in page order. */
  readonly selected: readonly string[];
}

export interface ReportSeriesOptions {
  readonly loadFont?: (name: string) => Promise<Uint8Array>;
  readonly signal?: AbortSignal;
  /** Why the scan or terrain the pages describe is not the one on screen, or null. Asked before and after every page. */
  readonly stale?: () => string | null;
  readonly budgetBytes?: number;
  /** The pages, once they are planned. */
  readonly onPlan?: (plan: SeriesPlan) => void;
  readonly onPage?: (done: number, total: number) => void;
}

export type ReportSeriesMade =
  | { readonly state: 'ready'; readonly bytes: Uint8Array; readonly plan: SeriesPlan; /** Sentences on what the pages could not print as it was written. */ readonly notes: readonly string[] }
  | (RunStop & { readonly problems?: readonly SeriesProblem[] });

type Words = SheetWords<ReportSeriesKey>;
interface Line { readonly text: string; readonly bold?: boolean; readonly color: SheetRgb }

const M = MAP_PAGE.margin;
/** Share of the page height the map frame takes, with the blocks under it. */
const FRAME_SHARE = { portrait: 0.5, landscape: 0.7 } as const;
/** Width of the column beside the frame on a landscape page, by paper. */
const COLUMN_W: Readonly<Record<SheetSize, number>> = { letter: 232, a4: 240, a3: 304 };
const TITLE_LINES = 3;
/** Decimals of a position: 7 of a degree are about a centimetre. */
const DEGREE_DECIMALS = 7;
const LENGTH_DECIMALS = 2;

interface SeriesLayout {
  readonly PW: number;
  readonly PH: number;
  readonly frame: Frame;
  /** The map window: the whole frame, so ground cut at the window's edge is cut at the frame's. */
  readonly inner: Frame;
  readonly panels: readonly Frame[];
}

/** The page every item is set on, so maps at one scale show the same ground width. */
export function seriesLayout(sheet: SheetSize, orientation: 'portrait' | 'landscape'): SeriesLayout {
  const [SW, SH] = SHEET_PT[sheet];
  const [PW, PH] = orientation === 'portrait' ? [SW, SH] : [SH, SW];
  const { footer, gap, gutter } = MAP_PAGE;
  const y0 = M + footer, y1 = PH - M, ch = y1 - y0;
  const side = orientation === 'landscape' ? COLUMN_W[sheet] : 0;
  const w = PW - 2 * M - (side > 0 ? side + gutter : 0);
  const h = Math.round(ch * FRAME_SHARE[orientation]);
  const frame: Frame = { x: M, y: y1 - h, w, h };
  const colW = (w - gutter) / 2;
  const strip = [0, 1].map((c): Frame => ({ x: M + c * (colW + gutter), y: y0, w: colW, h: frame.y - gap - y0 }));
  return {
    PW, PH, frame,
    inner: { ...frame },
    panels: side > 0 ? [{ x: PW - M - side, y: y0, w: side, h: ch }, ...strip] : strip,
  };
}

/** Lines no wider than `w`, with words longer than a line broken. */
const wrapped = (s: string, font: SheetFonts['sans'], size: number, w: number, f: SheetFonts): string[] =>
  wrapSheetText(s, font, size, w, f).flatMap((ln) => (sheetTextWidth(ln, font, size, f) > w ? wrapWithin(ln, font, size, w, f) : [ln]));

/** Text as a page can draw it: composed accents, line ends as "\n", a space for a tab, and no control or invisible characters. */
const tidy = (s: string): string => s.normalize('NFC').replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/(?!\n)[\p{Cc}\p{Cf}]/gu, '');
const tidyOr = (s: string | null): string | null => (s === null ? null : tidy(s));
const tidySource = (r: SourceRecord | null): SourceRecord | null => (r?.fileName ? { ...r, fileName: tidy(r.fileName) } : r);

/** Two records name one file by its contents. */
const sameFile = (a: SourceRecord, b: SourceRecord | null): boolean => b !== null && a.basis === b.basis && a.fileName === b.fileName && a.sha256 !== undefined && a.sha256 === b.sha256;

function tidyEntry(e: SeriesEntry): SeriesEntry {
  const { finding: f, zone, view } = e;
  return {
    ...e, title: tidy(e.title),
    finding: f && {
      ...f, note: tidyOr(f.note), measurement: f.measurement && { ...f.measurement, name: tidy(f.measurement.name) },
      recordedOn: tidySource(f.recordedOn), measuredOn: tidySource(f.measuredOn),
    },
    zone: zone && { ...zone, name: tidy(zone.name) },
    view: view && { ...view, otherDisplay: view.otherDisplay && { ...view.otherDisplay, name: tidy(view.otherDisplay.name) } },
  };
}

/** The input with every name and typed text made drawable, and the default title left for the export language. */
function tidyInput(i: ReportSeriesInput): ReportSeriesInput {
  const title = tidy(i.title);
  return {
    ...i, title: title === REPORT_SERIES_TEXT.title[0] ? '' : title, preparedBy: tidy(i.preparedBy), entries: i.entries.map(tidyEntry),
    scan: { ...i.scan, name: tidy(i.scan.name), crs: tidyOr(i.scan.crs), verticalDatum: tidyOr(i.scan.verticalDatum) },
  };
}

/** The first characters of a list, and how many more there are. */
const someOf = (chars: readonly string[]): string => `${chars.slice(0, 8).join(', ')}${chars.length > 8 ? ` and ${chars.length - 8} more` : ''}`;

/** The contours inside `box`, each cut at its edge, so a page holds only the lines it shows. */
export function cropModel(model: ContourFeatureModel, box: Box): ContourFeatureModel {
  const window = { x: box.minX, y: box.minY, w: box.maxX - box.minX, h: box.maxY - box.minY };
  const inside = ([x, y]: readonly [number, number]): boolean => x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY;
  const features = model.features.flatMap((f): ContourFeature[] => {
    if (f.coordinates.every(inside)) return [f];
    const line = f.closed && f.coordinates.length > 0 ? [...f.coordinates, f.coordinates[0]!] : f.coordinates;
    return clipPolyline(line, window).filter((run) => run.length > 1).map((coordinates) => ({ ...f, closed: false, coordinates }));
  });
  return { ...model, features, bbox: box };
}

/** The relief inside `box`; the footprint becomes open lines, and a spot height outside is left off. */
function cropRelief(relief: ContourSheetRelief, box: Box, hasHoles: boolean): ContourSheetRelief {
  const e = relief.extent;
  const extent = e ? { minX: Math.max(e.minX, box.minX), minY: Math.max(e.minY, box.minY), maxX: Math.min(e.maxX, box.maxX), maxY: Math.min(e.maxY, box.maxY) } : null;
  const shown = (p: { x: number; y: number } | null): boolean => p !== null && p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY;
  const window = { x: box.minX, y: box.minY, w: box.maxX - box.minX, h: box.maxY - box.minY };
  return {
    ...relief,
    extent: extent && extent.maxX > extent.minX && extent.maxY > extent.minY ? extent : null,
    outline: relief.outline.flatMap((ring) => (ring.length < 2 ? [] : clipPolyline([...ring, ring[0]!].map(([x, y]) => [x, y] as [number, number]), window))),
    highest: shown(relief.highest) ? relief.highest : null,
    lowest: shown(relief.lowest) ? relief.lowest : null,
    hasHoles,
  };
}

/** The facts of a map page. The map sheet writes "ft" for either foot; these pages name the US survey foot, as their units row does. */
function pageFacts(terrain: MapSheetInput, scan: SeriesScan, scale: number): MapSheetFacts {
  const facts = mapSheetFacts(terrain, scale);
  const named = scan.unit === 'US ft' && facts.unit === 'ft' ? { ...facts, unit: scan.unit } : facts;
  if (scan.verticalUnit !== 'US ft' || facts.verticalUnit !== 'ft') return named;
  const verticalSuffix = ` ${scan.verticalUnit}`;
  return { ...named, verticalUnit: scan.verticalUnit, verticalSuffix, interval: facts.interval.replace(facts.verticalSuffix, verticalSuffix) };
}

/** What the planner must know of an entry. */
function factsOf(e: SeriesEntry, input: ReportSeriesInput): SeriesItemFacts {
  const basis = input.terrain?.provenance?.analysedBasisLine;
  const u = input.unitToMetres;
  const w = e.window;
  return {
    id: e.id,
    title: e.title,
    display: e.view ? 'view' : 'plan',
    source: input.scan.name || null,
    frame: u !== null && input.terrain ? 'verified' : 'unverified',
    extent: w && u !== null ? { w: (w.maxX - w.minX) * u, h: (w.maxY - w.minY) * u } : null,
    coverage: e.view ? String(input.scan.points.loaded) : basis === undefined || basis === 'unknown' ? null : basis,
  };
}

/** A block of an item page. */
interface SeriesBlock { readonly id: string; readonly height: (w: number, k: number) => number; readonly draw: (page: PDFPage, x: number, yTop: number, w: number, k: number) => void }

/** One entry ready to be laid out at its planned scale. */
interface PreparedPage {
  readonly entry: SeriesEntry;
  readonly blocks: readonly SeriesBlock[];
  readonly relief: ContourSheetRelief | null;
  readonly window: Box | null;
  readonly tr: MapTransform | null;
}

class SeriesPainter {
  readonly doc: PDFDocument;
  readonly f: SheetFonts;
  readonly input: ReportSeriesInput;
  readonly t: SheetTokens;
  readonly layout: SeriesLayout;
  readonly s: Words;
  readonly w: MapSheetWords;
  readonly relief: ContourSheetRelief | null;
  /** The state of each grid cell, kept only when some have no ground. */
  readonly holeCells: Uint8Array | null;
  readonly titleLines: (title: string, w: number, k: number) => { lines: string[]; size: number; cut: boolean };

  constructor(doc: PDFDocument, f: SheetFonts, input: ReportSeriesInput) {
    this.doc = doc;
    this.f = f;
    this.input = input;
    this.t = sheetTokensFor(input.style, input.background);
    this.layout = seriesLayout(input.sheet, input.orientation);
    const locale = input.locale ?? ENGLISH;
    this.s = reportSeriesWords(locale, input.onUntranslated);
    this.w = mapSheetWords(locale, input.onUntranslated);
    this.relief = input.terrain?.relief ? contourSheetRelief(input.terrain.relief) : null;
    this.holeCells = this.relief?.hasHoles ? classifyCells(input.terrain!.relief!) : null;
    this.titleLines = (title, w, k) => {
      let size = SHEET_TYPE.title * k;
      while (size > 12 * k && sheetTextWidth(title, f.sansBold, size, f) > w) size -= 0.5;
      const fit = wrapAtMost(title, f.sansBold, size, w, TITLE_LINES, f, (s, font, sz, width, fonts) => wrapped(s, font, sz, width, fonts));
      return { lines: fit.lines, size, cut: fit.cut };
    };
  }

  // ── small pieces the blocks share ────────────────────────────────────────
  private step(k: number): number { return SHEET_TYPE.note * k * 1.4; }
  private headLines(label: string, w: number, k: number): string[] { return wrapSectionLabel(label, w, this.f, k); }
  private headHeight(label: string, w: number, k: number): number { return sectionLinesHeight(this.headLines(label, w, k).length, k); }
  private head(page: PDFPage, label: string, x: number, y: number, w: number, k: number): number {
    return drawSectionLines(page, this.headLines(label, w, k), x, y, w, this.t, this.f, k);
  }
  private wrapLines(lines: readonly Line[], w: number, k: number): Line[] {
    const size = SHEET_TYPE.note * k;
    return lines.flatMap((ln) => wrapped(ln.text, ln.bold ? this.f.sansBold : this.f.sans, size, w, this.f).map((text) => ({ ...ln, text })));
  }
  /** Draw lines down from `y`, the top of the first. Returns the y under the last. */
  private drawLines(page: PDFPage, lines: readonly Line[], x: number, y: number, k: number): number {
    let cy = y - SHEET_TYPE.note * k;
    for (const ln of lines) {
      sheetText(page, ln.text, x, cy, { font: ln.bold ? this.f.sansBold : this.f.sans, size: SHEET_TYPE.note * k, color: ln.color }, this.f);
      cy -= this.step(k);
    }
    return cy + SHEET_TYPE.note * k;
  }
  private keyWidth(rows: readonly DataRow[], w: number): number {
    return Math.min(w * 0.45, Math.max(56, ...rows.map((r) => sheetTextWidth(r.key, this.f.sans, SHEET_TYPE.dataKey, this.f) + 8)));
  }
  private measuredUnit(): string { return this.w.translate(this.input.scan.verticalUnit); }

  /** A headed block: rows, legend keys, then lines. */
  private block(id: string, label: string, rows: readonly DataRow[], keys: ReadonlyArray<readonly [LegendKey, string]>, lines: readonly Line[]): SeriesBlock {
    const { t, f } = this;
    const gap = (k: number): number => SHEET_SPACE.xs * k;
    return {
      id,
      height: (w, k) => this.headHeight(label, w, k)
        + (rows.length > 0 ? dataBlockHeight(rows, w, f, this.keyWidth(rows, w), k, wrapTitle) : 0)
        + keys.length * legendRowHeight(k)
        + (lines.length > 0 ? gap(k) + this.wrapLines(lines, w, k).length * this.step(k) : 0),
      draw: (page, x, y, w, k) => {
        let cy = this.head(page, label, x, y, w, k);
        if (rows.length > 0) cy = drawDataBlock(page, rows, x, cy, w, t, f, this.keyWidth(rows, w), k, wrapTitle);
        for (const [key, text] of keys) cy = drawLegendRow(page, key, text, x, cy, t, f, k);
        if (lines.length > 0) this.drawLines(page, this.wrapLines(lines, w, k), x, cy + SHEET_TYPE.note * k - gap(k), k);
      },
    };
  }

  /** An item's heading in the export language. */
  private heading(e: SeriesEntry): string { return e.zone ? this.s.say('zoneTitle', { u_name: e.zone.name }) : e.title; }

  private missing(texts: ReadonlyArray<string | null | undefined>): string[] {
    const all = texts.filter((x) => x).join('\n');
    return [...new Set([this.f.sans, this.f.sansBold].flatMap((font) => missingCharacters(all, font, this.f)))];
  }
  /** Characters of an item's own text that are printed as "?". */
  missingOf(e: SeriesEntry): string[] {
    const fd = e.finding;
    return this.missing([e.zone?.name ?? e.title, fd?.note, fd?.measurement?.name, fd?.recordedOn?.fileName, fd?.measuredOn?.fileName, e.view?.otherDisplay?.name]);
  }
  /** The same for the text every page carries. */
  missingOnAll(): string[] {
    const { title, preparedBy, scan, terrain } = this.input;
    const facts = terrain ? mapSheetFacts(terrain, 0) : null;
    return this.missing([title, preparedBy, scan.name, scan.crs, scan.verticalDatum, facts?.crs, facts?.datum]);
  }

  /** What an item page must say of the source and the letters of its item. */
  private itemWarnings(e: SeriesEntry): string[] {
    return [
      ...(e.finding?.recordedOn ? [this.sourceText(e.finding.recordedOn, e.finding.position !== null)] : []),
      ...(this.missingOf(e).length + this.missingOnAll().length > 0 ? [this.s.say('charactersLost')] : []),
    ];
  }
  /** For the dialog, in English: which items hold characters that are printed as "?". */
  lettersNotes(entries: readonly SeriesEntry[]): string[] {
    const say = (who: string, holds: string, chars: readonly string[]): string[] => (chars.length > 0 ? [`${who} ${holds} characters the PDF font does not have, printed as "?": ${someOf(chars)}.`] : []);
    return [
      ...say('The title, the names or the source lines on every page', 'hold', this.missingOnAll()),
      ...entries.flatMap((e) => say(`"${e.title}"`, 'holds', this.missingOf(e))),
    ];
  }
  /** The recorded file of an observation; its height only where positions are printed. */
  private sourceText(r: SourceRecord, height: boolean): string {
    const { s } = this;
    const file = [
      r.fileName ? `“${r.fileName}”` : s.say('sourceUnnamed'),
      r.sha256 ? `SHA-256 ${r.sha256.slice(0, 12)}` : s.say('sourceNoSha'),
      ...(height && r.elevation !== undefined ? [s.say('sourceHeight', { n: r.elevation.toFixed(3) })] : []),
    ].join(', ');
    return s.say(r.basis === 'differs' ? 'sourceDiffers' : 'sourceUnconfirmed', { u_file: file });
  }

  // ── the blocks of one item ───────────────────────────────────────────────
  private header(e: SeriesEntry, n: number, of: number): SeriesBlock {
    const { t, f, s } = this;
    const sub = s.say(e.view ? (e.view.projection === 'parallel' ? 'subParallel' : 'subPerspective') : e.zone ? 'subZone' : 'subPlan');
    const subs = (w: number, k: number): string[] => wrapped(sub, f.sans, SHEET_TYPE.subtitle * k, w, f);
    return {
      id: 'header',
      height: (w, k) => {
        const tl = this.titleLines(this.heading(e), w, k);
        return SHEET_TYPE.kicker * k + 6 * k + tl.lines.length * tl.size * 1.15 + 3 * k + subs(w, k).length * SHEET_TYPE.subtitle * k * 1.35;
      },
      draw: (page, x, y, w, k) => {
        let cy = y - SHEET_TYPE.kicker * k;
        sheetText(page, s.say('kicker', { n, m: of }), x, cy, { font: f.sansBold, size: SHEET_TYPE.kicker * k, color: t.accent }, f);
        cy -= 6 * k;
        const tl = this.titleLines(this.heading(e), w, k);
        for (const ln of tl.lines) {
          cy -= tl.size;
          sheetText(page, ln, x, cy, { font: f.sansBold, size: tl.size, color: t.ink }, f);
          cy -= tl.size * 0.15;
        }
        cy -= 3 * k;
        for (const ln of subs(w, k)) {
          cy -= SHEET_TYPE.subtitle * k * 1.35;
          sheetText(page, ln, x, cy + SHEET_TYPE.subtitle * k * 0.35, { font: f.sans, size: SHEET_TYPE.subtitle * k, color: t.dim }, f);
        }
      },
    };
  }

  private findingBlock(fd: SeriesFinding, warnings: readonly string[], onMap: boolean): SeriesBlock {
    const { t, s, w } = this;
    const pick = <K extends ReportSeriesKey>(key: K): string => s.say(key);
    const rows: DataRow[] = [{ key: pick('kType'), value: pick(({ note: 'tNote', info: 'tInfo', warning: 'tWarning', issue: 'tIssue' } as const)[fd.type]) }];
    if (fd.issue) {
      rows.push({ key: pick('kSeverity'), value: pick(({ low: 'sLow', medium: 'sMedium', high: 'sHigh', critical: 'sCritical' } as const)[fd.issue.severity]) });
      rows.push({ key: pick('kStatus'), value: pick(fd.issue.status) });
    }
    if (fd.position) {
      const flat = this.input.scan.geographic ? DEGREE_DECIMALS : LENGTH_DECIMALS;
      const [x, y, z] = fd.position.map((v, i) => w.num(groupThousands(v.toFixed(i < 2 ? flat : LENGTH_DECIMALS))));
      rows.push({ key: pick('kPosition'), value: `${x} · ${y} · ${z}` });
    }
    if (fd.dates) {
      rows.push({ key: pick('kCreated'), value: fd.dates.created }, { key: pick('kUpdated'), value: fd.dates.updated });
      if (fd.dates.observed) rows.push({ key: pick('kObserved'), value: fd.dates.observed });
    }
    const { group } = fd;
    const outlined = onMap && group !== null && group.box !== null;
    if (group) rows.push(...this.groupRows(group));
    const m = fd.measurement;
    const lines: Line[] = [
      ...(group && !outlined ? (onMap ? ['groupOtherGrid', 'groupOneCell'] as const : ['groupOneCell'] as const).map((key) => ({ text: pick(key), color: t.warn })) : []),
      ...(m ? [
        { text: s.say('measured', { u_name: onMap ? `A. ${m.name}` : m.name }), bold: true, color: t.ink },
        { text: w.value(m.value), color: t.ink },
        ...(m.support ? [{ text: w.translate(m.support), color: m.grade === 'green' ? t.dim : t.warn }] : []),
        ...m.notes.map((n) => ({ text: w.translate(n), color: t.dim })),
        ...(fd.measuredOn ? [{ text: sameFile(fd.measuredOn, fd.recordedOn) ? s.say('sourceSame') : s.say('sourceMeasured', { u_text: this.sourceText(fd.measuredOn, fd.position !== null) }), color: t.warn }] : []),
      ] : []),
      ...warnings.map((text) => ({ text, color: t.warn })),
    ];
    return this.block('item', pick('finding'), rows, [[{ kind: 'marker', color: annotationColor(t, fd.type), shape: 'dot' }, pick('markKey')], ...(outlined ? [[{ kind: 'line', color: t.area, width: t.weight.area }, pick('groupKey')] as const] : [])], lines);
  }

  /** The size and figures of a group of terrain cells. */
  private groupRows(g: SeriesGroup): DataRow[] {
    const { s, w } = this;
    const n = (v: number): string => v.toLocaleString('en-US');
    const [c0, r0, c1, r1] = g.bounds;
    const [l1, l2, l3] = g.levelCounts;
    const side = (v: number): string => w.num(groupThousands(v.toFixed(LENGTH_DECIMALS)));
    return [
      { key: s.say('kGroup'), value: s.say('groupCells', { n: n(g.measured + g.interpolated), m: n(g.measured), k: n(g.interpolated) }) },
      { key: s.say('kLevels'), value: s.say('groupLevels', { n: n(l1), m: n(l2), k: n(l3) }) },
      { key: s.say('kResidual'), value: g.zUnit === null ? s.say('residualNoUnit') : g.maxResidual === null ? s.say('residualNone') : `${w.num(g.maxResidual.toFixed(3))} ${w.translate(g.zUnit)}` },
      { key: s.say('kBounds'), value: s.say('groupBounds', { n: c0, m: c1, k: r0, j: r1 }) },
      ...(g.box ? [{ key: s.say('kExtent'), value: `${side(g.box.maxX - g.box.minX)} × ${side(g.box.maxY - g.box.minY)} ${w.translate(this.input.scan.unit)}` }] : []),
    ];
  }

  private zoneBlock(p: ZoneSummaryPayload, warnings: readonly string[]): SeriesBlock {
    const { t, s } = this;
    const n = (v: number): string => grouped(this.w.locale.numberStyle, v);
    const unit = p.units === 'units' ? this.w.say('units') : p.units;
    const heights = (h: ZoneHeights): string => (h.min === null || h.max === null || h.mean === null
      ? s.say('noHeights')
      : s.say('heights', { n: h.min.toFixed(3), m: h.max.toFixed(3), k: h.mean.toFixed(3), u_unit: unit }));
    const rows: DataRow[] = [
      { key: s.say('kSelected'), value: n(p.selected) }, { key: s.say('kMeasured'), value: n(p.measured) },
      { key: s.say('kInterpolated'), value: n(p.interpolated) }, { key: s.say('kMissing'), value: n(p.missing) },
      { key: s.say('kAllHeights'), value: heights(p.allValid) }, { key: s.say('kMeasuredHeights'), value: heights(p.measuredOnly) },
    ];
    return this.block('item', s.say('zone'), rows, [[{ kind: 'line', color: t.area, width: t.weight.area }, s.say('zoneKey')]], [
      ...(p.complete ? [] : [{ text: s.say('zonePartial'), color: t.warn }]),
      ...(p.pastSource ? [{ text: s.say('zonePast'), color: t.warn }] : []),
      ...warnings.map((text) => ({ text, color: t.warn })),
      { text: s.say('zoneRule'), color: t.dim },
    ]);
  }

  /** Source, frame, units, method and what was read. `scale` is points per ground unit on a map. */
  private factsBlock(scale: number | null): SeriesBlock {
    const { t, s, w, input } = this;
    const { scan } = input;
    const rows: DataRow[] = [{ key: s.say('kScan'), value: scan.name }];
    const lines: Line[] = [];
    const tail = (): void => {
      rows.push({ key: w.say('kGenerated'), value: `${input.generatedAt.toISOString().slice(0, 10)} UTC` });
      if (input.preparedBy) rows.push({ key: w.say('kPrepared'), value: input.preparedBy });
    };
    const units = (): DataRow => ({ key: s.say('kUnits'), value: `${s.say('units', { u_h: w.translate(scan.unit), u_v: this.measuredUnit() })}${scan.verticalUnitAssumed ? ` ${s.say('vUnverified')}` : ''}` });
    if (scale !== null && input.terrain) {
      const facts = pageFacts(input.terrain, scan, scale);
      const placed = !input.terrain.provenance?.notPlaced;
      rows.push(
        { key: w.say('kCrs'), value: facts.crsNamed && placed ? facts.crs : w.translate(facts.crs) },
        { key: w.say('kVertical'), value: facts.datumNamed && placed ? facts.datum : w.translate(facts.datum) },
        units(),
      );
      if (input.terrain.relief) rows.push({ key: w.say('kGrid'), value: w.say('gridCells', { n: String(Number(input.terrain.relief.cellSize.toPrecision(4))), t_unit: facts.unit }) });
      rows.push({ key: s.say('kMethod'), value: s.say('methodPlan', { u_style: w.translate(facts.styleLabel) }) });
      tail();
      if (facts.analysedBasis) lines.push({ text: w.basis(facts.analysedBasis, input.terrain.provenance?.analysedBasis?.area), color: t.dim });
      if (facts.upAxis) lines.push({ text: w.translate(`Up axis: ${facts.upAxis}`), color: t.dim });
    } else {
      const { loaded, declared } = scan.points;
      const n = loaded.toLocaleString('en-US');
      rows.push(
        { key: w.say('kCrs'), value: scan.crs ?? w.say('notGeoref') },
        { key: w.say('kVertical'), value: scan.verticalDatum ?? w.say('unknown') },
        units(),
        { key: w.say('kGrid'), value: s.say('kGridNone') },
        { key: s.say('kMethod'), value: s.say('methodView') },
        { key: s.say('kPoints'), value: declared === null ? s.say('pointsUnknown', { n }) : loaded >= declared ? s.say('pointsAll', { n }) : s.say('pointsPart', { n, m: declared.toLocaleString('en-US') }) },
      );
      tail();
    }
    return this.block('facts', s.say('facts'), rows, [], lines);
  }

  /** The bold line that says what the page is not for, then its evidence. */
  private viewNotice(e: SeriesEntry): SeriesBlock {
    const { t, s, input } = this;
    const { loaded, declared } = input.scan.points;
    const other = e.view?.otherDisplay;
    const lines: Line[] = [
      { text: s.say('viewNotScaled'), bold: true, color: t.warn },
      { text: s.say('viewEvidence'), color: t.dim },
      ...(declared === null || loaded < declared ? [{ text: s.say('viewPart'), color: t.warn }] : []),
      ...(input.scan.pointsHidden ? [{ text: s.say('viewHidden'), color: t.warn }] : []),
      ...(input.scan.otherScans ? [{ text: s.say('viewOthers'), color: t.warn }] : []),
      ...(other ? [{ text: other.place ? s.say('viewDisplayPlace', { u_name: other.name, n: other.place[0], m: other.place[1] }) : s.say('viewDisplay', { u_name: other.name }), color: t.dim }] : []),
      ...(e.finding ? [{ text: s.say('markThrough'), color: t.dim }] : []),
    ];
    return {
      id: 'notice',
      height: (w, k) => this.wrapLines(lines, w, k).length * this.step(k),
      draw: (page, x, y, w, k) => { this.drawLines(page, this.wrapLines(lines, w, k), x, y, k); },
    };
  }

  /** True when the terrain grid holds no ground at a place on the map. */
  private noGroundAt([x, y]: readonly [number, number]): boolean {
    const g = this.input.terrain?.relief;
    if (!g) return false;
    const c = Math.floor((x - g.originX) / g.cellSize), r = Math.floor((y - g.originY) / g.cellSize);
    return c < 0 || r < 0 || c >= g.cols || r >= g.rows || !g.coverage[r * g.cols + c];
  }

  /** An entry's blocks at its planned scale. */
  prepare(item: PlannedSeriesItem, e: SeriesEntry, n: number, of: number): PreparedPage {
    const { layout, input, s } = this;
    const { denominator } = item;
    const header = this.header(e, n, of);
    if (e.view || !input.terrain || !e.window || denominator === null) {
      const said = this.itemWarnings(e);
      const own = e.finding ? this.findingBlock(e.finding, said, false) : e.zone ? this.zoneBlock(e.zone.payload, said) : null;
      return { entry: e, blocks: [header, this.viewNotice(e), ...(own ? [own] : []), this.factsBlock(null)], relief: null, window: null, tr: null };
    }
    // The planned scale, with the item centred in the window; the ground widens round it to fill the window.
    const scale = ptPerWorldAtScale(denominator, input.unitToMetres ?? 1);
    const { inner } = layout;
    const cx = (e.window.minX + e.window.maxX) / 2, cy = (e.window.minY + e.window.maxY) / 2;
    const hw = inner.w / scale / 2, hh = inner.h / scale / 2;
    const window: Box = { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh };
    const tr: MapTransform = { area: window, scale, ox: inner.x, oy: inner.y };
    const relief = this.relief ? cropRelief(this.relief, window, this.holeCells !== null && holeInWindow(input.terrain.relief!, this.holeCells, window)) : null;
    const ratio = (d: number): string => `1:${grouped(this.w.locale.numberStyle, d)}`;
    const { policy } = input;
    const warnings = [
      ...this.itemWarnings(e),
      ...(policy.kind === 'fixed' && item.disclosures.includes('scale-exception') ? [s.say('scaleException', { u_ratio: ratio(denominator), u_set: ratio(policy.denominator) })] : []),
      ...(e.finding && this.noGroundAt(e.finding.at) ? [s.say('noGround')] : []),
    ];
    const ctx: PanelContext = {
      facts: pageFacts(input.terrain, input.scan, scale), tr, offMap: { measurements: 0, annotations: 0 }, listed: { measurements: 0, annotations: 0 }, orient: input.orientation,
    };
    // The legend names what this page draws, so it reads the lines inside the window.
    const own = sheetBlocks({ ...input.terrain, model: cropModel(input.terrain.model, window), measurements: e.finding?.measurement ? [e.finding.measurement] : [], includeAnnotations: false }, ctx, relief, this.t, this.f, input.sheet, this.w);
    const of1 = (id: BlockId): SheetBlock => own.find((b) => b.id === id)!;
    const facts = e.finding ? this.findingBlock(e.finding, warnings, true) : this.zoneBlock(e.zone!.payload, warnings);
    return { entry: e, blocks: [header, of1('notice'), facts, of1('scale'), of1('legend'), this.factsBlock(scale)], relief, window, tr };
  }

  /** The largest type scale at which every page holds its blocks, or the pages that hold them at none. */
  typeScale(pages: readonly PreparedPage[]): { readonly k: number } | { readonly tooLong: readonly SeriesEntry[] } {
    const over = (k: number): SeriesEntry[] => pages.filter((p) => !this.place(p, k)).map((p) => p.entry);
    for (const k of SCALES) if (over(k).length === 0) return { k };
    return { tooLong: over(SCALES[SCALES.length - 1]!) };
  }

  /** The whole title when the page cuts it, or null. The header stands in the first column. */
  private cutTitle(e: SeriesEntry, k: number): string | null {
    const title = this.heading(e);
    return this.titleLines(title, this.layout.panels[0]!.w, k).cut ? title : null;
  }

  /** Room for the note: its heading, then all of it, or two lines for the reference to the annex. */
  private noteBlock(e: SeriesEntry): SeriesBlock {
    const lines = (w: number, k: number): number => (this.cutTitle(e, k) === null ? Math.min(2, wrapped(e.finding?.note?.trim() ?? '', this.f.sans, SHEET_TYPE.note * k, w, this.f).length) : 2);
    return { id: 'note', height: (w, k) => this.headHeight(this.s.say('note'), w, k) + lines(w, k) * this.step(k), draw: () => {} };
  }

  /** The blocks of a page, with room for a note when it has one or its title is cut. */
  private blocksOf(p: PreparedPage, k: number): readonly SeriesBlock[] {
    return p.entry.finding?.note?.trim() || this.cutTitle(p.entry, k) !== null ? [...p.blocks, this.noteBlock(p.entry)] : p.blocks;
  }

  /** How the note is set on the item page: whole, or cut with a reference to the annex. */
  private noteFit(p: PreparedPage, k: number, placed: readonly PlacedBlock[]): { readonly panel: Frame; readonly top: number; readonly lines: readonly string[]; readonly cut: boolean } | null {
    const at = placed.find((b) => b.id === 'note');
    if (!at) return null;
    const { panels } = this.layout;
    const note = p.entry.finding?.note?.trim() ?? '';
    const reserve = this.cutTitle(p.entry, k) === null ? 0 : 2;
    const rooms = [{ panel: at.panel, top: at.y }, ...panels.slice(panels.indexOf(at.panel) + 1).map((panel) => ({ panel, top: panel.y + panel.h }))].map((r) => ({
      ...r,
      all: note ? wrapped(note, this.f.sans, SHEET_TYPE.note * k, r.panel.w, this.f) : [],
      room: Math.floor((r.top - r.panel.y - this.headHeight(this.s.say('note'), r.panel.w, k)) / this.step(k) + 1e-6) - reserve,
    }));
    const whole = rooms.find((r) => r.all.length <= r.room);
    if (whole) return { panel: whole.panel, top: whole.top, lines: whole.all, cut: false };
    const best = rooms.reduce((a, b) => (b.room > a.room ? b : a), rooms[0]!);
    // Two lines are kept for the reference to the annex.
    return { panel: best.panel, top: best.top, lines: best.all.slice(0, Math.max(0, best.room + reserve - 2)), cut: true };
  }

  /** The text an annex holds: the whole title when it was cut, and the whole note when it was. */
  private annexText(p: PreparedPage, k: number): { title: string | null; note: string | null } {
    const fit = this.noteFit(p, k, this.place(p, k)!);
    return { title: this.cutTitle(p.entry, k), note: fit?.cut ? p.entry.finding!.note!.trim() : null };
  }

  private place(p: PreparedPage, k: number): PlacedBlock[] | null { return flowBlocks(this.blocksOf(p, k), this.layout.panels, k); }

  /** Lines of an annex, by page and column. */
  private annexPages(p: PreparedPage, k: number): Line[][][] {
    const { title, note } = this.annexText(p, k);
    if (title === null && note === null) return [];
    const { cols, colW, rows } = this.annexGrid();
    const lines = [
      ...(title !== null ? [...this.wrapLines([{ text: title, bold: true, color: this.t.ink }], colW, 1), { text: '', color: this.t.ink }] : []),
      ...(note !== null ? this.wrapLines([{ text: note, color: this.t.ink }], colW, 1) : []),
    ];
    const pages: Line[][][] = [];
    for (let i = 0; i < lines.length; i += rows * cols) {
      pages.push(Array.from({ length: cols }, (_, c) => lines.slice(i + c * rows, i + (c + 1) * rows)).filter((c) => c.length > 0));
    }
    return pages;
  }
  private annexGrid(): { cols: number; colW: number; top: number; rows: number } {
    const { PW, PH } = this.layout;
    const cols = PW > PH ? 3 : 2;
    const colW = (PW - 2 * M - MAP_PAGE.gutter * (cols - 1)) / cols;
    const top = PH - M - 84;
    return { cols, colW, top, rows: Math.floor((top - M - MAP_PAGE.footer) / this.step(1)) };
  }
  annexCount(p: PreparedPage, k: number): number { return this.annexPages(p, k).length; }

  // ── drawing ──────────────────────────────────────────────────────────────
  async drawItem(p: PreparedPage, n: number, k: number, annexPage: number | null, signal: AbortSignal | undefined): Promise<PDFPage> {
    const { layout, doc, t, f, input } = this;
    const { frame, inner } = layout;
    const page = doc.addPage([layout.PW, layout.PH]);
    const placed = this.place(p, k)!;
    await paintMapPage({
      page, tokens: t, frame, placed, k,
      drawBlock: (id, ...at) => p.blocks.find((b) => b.id === id)?.draw(...at),
      content: async () => {
        const e = p.entry;
        if (p.tr && p.window && input.terrain) {
          const own: MapSheetInput = {
            ...input.terrain, model: cropModel(input.terrain.model, p.window), includeAnnotations: false,
            measurements: e.finding?.measurement ? [e.finding.measurement] : [],
          };
          await drawMapLayers(doc, page, own, t, f, frame, inner, p.tr, p.relief, this.w, { gridLabels: input.gridLabels, openOutline: true });
          const px = (x: number): number => p.tr!.ox + (x - p.tr!.area.minX) * p.tr!.scale;
          const py = (y: number): number => p.tr!.oy + (y - p.tr!.area.minY) * p.tr!.scale;
          if (e.zone) this.drawRing(page, e.zone.ring.map(([x, y]) => [px(x), py(y)]));
          const box = e.finding?.group?.box;
          if (box) this.drawRing(page, [[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]].map(([x, y]) => [px(x!), py(y!)]));
          if (e.finding) badge(page, String(n), px(e.finding.at[0]), py(e.finding.at[1]), annotationColor(t, e.finding.type), t, f);
          return;
        }
        const size = rasterSizeFor(frame.w, frame.h);
        const shot = await e.view!.picture(size.width, size.height, signal);
        const img = shot.type === 'png' ? await doc.embedPng(shot.bytes) : await doc.embedJpg(shot.bytes);
        page.drawImage(img, { x: frame.x, y: frame.y, width: frame.w, height: frame.h });
        if (e.finding && shot.mark) badge(page, String(n), frame.x + shot.mark[0] * frame.w, frame.y + shot.mark[1] * frame.h, annotationColor(t, e.finding.type), t, f);
        if (e.finding && !shot.mark) this.drawOnPicture(page, this.s.say('markOutside'));
      },
    });
    this.drawNote(page, this.noteFit(p, k, placed), k, annexPage);
    return page;
  }

  /** A line of text at the foot of a picture, on the panel colour. */
  private drawOnPicture(page: PDFPage, text: string): void {
    const { f, t } = this;
    const { frame } = this.layout;
    const lines = wrapped(text, f.sans, SHEET_TYPE.note, frame.w - 20, f);
    const h = lines.length * this.step(1) + 6;
    page.drawRectangle({ x: frame.x, y: frame.y, width: frame.w, height: h, color: pdfColor(t.panel) });
    this.drawLines(page, lines.map((ln) => ({ text: ln, color: t.warn })), frame.x + 10, frame.y + h - 5, 1);
  }

  private drawRing(page: PDFPage, ring: Array<[number, number]>): void {
    const { t } = this;
    const { inner, PH } = this.layout;
    for (const run of clipPolyline([...ring, ring[0]!], inner)) {
      if (run.length < 2) continue;
      const d = run.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${(PH - y).toFixed(2)}`).join(' ');
      page.drawSvgPath(d, { x: 0, y: PH, borderColor: pdfColor(t.halo), borderWidth: t.weight.area + 1.6, borderOpacity: 0.7 });
      page.drawSvgPath(d, { x: 0, y: PH, borderColor: pdfColor(t.area), borderWidth: t.weight.area });
    }
  }

  private drawNote(page: PDFPage, fit: { readonly panel: Frame; readonly top: number; readonly lines: readonly string[] } | null, k: number, annexPage: number | null): void {
    if (!fit) return;
    const { t, s } = this;
    const { panel, top } = fit;
    const reference = annexPage === null ? [] : [{ text: s.say('annexTo', { n: annexPage }), bold: true, color: t.ink }];
    const y = this.head(page, s.say('note'), panel.x, top, panel.w, k) + SHEET_TYPE.note * k;
    this.drawLines(page, [...fit.lines.map((text) => ({ text, color: t.ink })), ...this.wrapLines(reference, panel.w, k)], panel.x, y, k);
  }

  drawAnnex(p: PreparedPage, n: number, k: number, itemPage: number): PDFPage[] {
    const { layout, doc, t, f, s } = this;
    const { top, colW } = this.annexGrid();
    const pages = this.annexPages(p, k);
    return pages.map((columns, i) => {
      const page = doc.addPage([layout.PW, layout.PH]);
      drawPaper(page, t);
      drawRunningHead(page, this.input.title || s.say('title'), M, layout.PH - M, layout.PW - 2 * M, t, f);
      let y = layout.PH - M - 32;
      const kicker = `${s.say('annex', { n })}${pages.length > 1 ? `  ·  ${s.say('annexPart', { n: i + 1, m: pages.length })}` : ''}`;
      sheetText(page, kicker, M, y, { font: f.sansBold, size: SHEET_TYPE.kicker, color: t.accent }, f);
      y -= 18;
      sheetText(page, wrapAtMost(this.heading(p.entry), f.sansBold, 13, layout.PW - 2 * M, 1, f).lines[0] ?? '', M, y, { font: f.sansBold, size: 13, color: t.ink }, f);
      y -= 14;
      sheetText(page, s.say('annexFrom', { n: itemPage }), M, y, { font: f.sans, size: SHEET_TYPE.note, color: t.dim }, f);
      columns.forEach((lines, c) => { this.drawLines(page, lines, M + c * (colW + MAP_PAGE.gutter), top, 1); });
      return page;
    });
  }

  /** The terrain's own data, accuracy and elevation ramp, as the single sheet prints them. */
  drawMethod(): PDFPage {
    const { layout, doc, t, f, s, input } = this;
    const terrain = { ...input.terrain!, preparedBy: input.preparedBy || undefined, generatedAt: input.generatedAt, measurements: [], includeAnnotations: false, notes: undefined };
    const page = doc.addPage([layout.PW, layout.PH]);
    drawPaper(page, t);
    drawRunningHead(page, `${input.title || s.say('title')}  ·  ${s.say('method')}`, M, layout.PH - M, layout.PW - 2 * M, t, f);
    const ctx: PanelContext = { facts: pageFacts(terrain, input.scan, 0), tr: null, offMap: { measurements: 0, annotations: 0 }, listed: { measurements: 0, annotations: 0 }, orient: input.orientation };
    const blocks = sheetBlocks(terrain, ctx, this.relief, t, f, input.sheet, this.w)
      .filter((b) => b.id === 'data' || b.id === 'accuracy' || b.id === 'ramp' || b.id === 'notes');
    const plan = planDataPage(layout.PW, layout.PH, blocks);
    for (const b of plan.placed) blocks.find((q) => q.id === b.id)!.draw(page, b.panel.x, b.y, b.panel.w, plan.k);
    return page;
  }

  footer(page: PDFPage, at: SeriesPage): void {
    const { layout, t, f, s, input } = this;
    const label = `${at.number} / ${at.total}`;
    const right = layout.PW - M;
    const left = [s.say('foot'), ...(input.build ? [input.build] : []), input.title || s.say('title')].join('  ·  ');
    const room = right - M - sheetTextWidth(label, f.mono, SHEET_TYPE.footer, f) - 16;
    drawFooter(page, wrapAtMost(left, f.sans, SHEET_TYPE.footer, room, 1, f).lines[0] ?? '', label, M, right, M, t, f);
  }
}

const CANCELLED: RunStop = { state: 'cancelled', code: 'series.cancelled', detail: 'The series was cancelled. No file was made.' };

/** Plan the pages, draw them one after another, and return the PDF or why there is none. */
export async function buildReportSeriesPdf(asked: ReportSeriesInput, o: ReportSeriesOptions = {}): Promise<ReportSeriesMade> {
  const input = tidyInput(asked);
  const stopped = (): RunStop | null => {
    if (o.signal?.aborted) return CANCELLED;
    const detail = o.stale?.() ?? null;
    return detail === null ? null : { state: 'stale', code: 'source.changed', detail };
  };
  /** Lets a press of Cancel, or a change of scan, arrive between two pages. */
  const pause = async (): Promise<RunStop | null> => {
    await new Promise((r) => { setTimeout(r, 0); });
    return stopped();
  };
  const early = stopped();
  if (early) return early;

  const doc = await PDFDocument.create();
  const fonts = await embedSheetFonts(doc, o.loadFont);
  const painter = new SeriesPainter(doc, fonts, input);
  const { layout } = painter;
  const byId = new Map(input.entries.map((e) => [e.id, e]));
  const spec = {
    selected: input.selected, held: input.entries.map((e) => factsOf(e, input)), printable: layout.inner, policy: input.policy,
    rasterPx: ((r) => ({ w: r.width, h: r.height }))(rasterSizeFor(layout.frame.w, layout.frame.h)),
    budgetBytes: o.budgetBytes ?? SERIES_DEFAULT_BUDGET,
    methodPages: input.methodPage && input.terrain ? 1 : 0,
  };
  // Once for the scales, then again with the annex pages those scales lead to.
  const draft = planSeries({ ...spec, annexPagesOf: () => 0 });
  if (!draft.ok) return { state: 'refused', code: draft.problems[0]!.code, detail: draft.problems.map((p) => p.message).join(' '), problems: draft.problems };
  const prepared = draft.plan.items.map((i, n) => painter.prepare(i, byId.get(i.id)!, n + 1, draft.plan.items.length));
  const type = painter.typeScale(prepared);
  if ('tooLong' in type) {
    const problems = type.tooLong.map((e): SeriesProblem => ({ id: e.id, code: 'text.overflow', message: `The details of "${e.title}" do not fit on this page. Choose a larger paper or the other orientation.` }));
    return { state: 'refused', code: 'text.overflow', detail: problems.map((p) => p.message).join(' '), problems };
  }
  const annexes = new Map(prepared.map((p) => [p.entry.id, painter.annexCount(p, type.k)]));
  const final = planSeries({ ...spec, annexPagesOf: (id) => annexes.get(id) ?? 0 });
  if (!final.ok) return { state: 'refused', code: final.problems[0]!.code, detail: final.problems.map((p) => p.message).join(' '), problems: final.problems };
  const { plan } = final;
  o.onPlan?.(plan);

  const words = painter.w;
  doc.setTitle(input.title || painter.s.say('title'), { showInWindowTitleBar: true });
  doc.setLanguage(words.tag);
  doc.setAuthor('OpenLiDARViewer');
  const p = input.terrain?.provenance;
  if (p) doc.setSubject(`Source SHA-256: ${sourceSha256Text(p)}; Input SHA-256: ${p.analysisInputSha256 ?? INPUT_NOT_RECORDED_NOTE}; ${crsOriginLine(p.crsOrigin)}${p.notPlaced ? '; not placed (local frame)' : ''}`);
  doc.setCreationDate(input.generatedAt);
  doc.setModificationDate(input.generatedAt);

  const drawn: PDFPage[] = [];
  const total = plan.pages.length;
  for (const [i, item] of plan.items.entries()) {
    const stop = await pause();
    if (stop) return stop;
    try {
      drawn.push(await painter.drawItem(prepared[i]!, i + 1, type.k, item.annexPage, o.signal));
    } catch (e) {
      const why = stopped();
      if (why) return why;
      return { state: 'failed', code: 'page.failed', detail: `The page of "${item.title}" could not be drawn: ${e instanceof Error ? e.message : String(e)}` };
    }
    const after = stopped();
    if (after) return after;
    o.onPage?.(drawn.length, total);
  }
  for (const [i, item] of plan.items.entries()) if (hasAnnex(item)) drawn.push(...painter.drawAnnex(prepared[i]!, i + 1, type.k, i + 1));
  if (spec.methodPages > 0) drawn.push(painter.drawMethod());
  if (drawn.length !== total) return { state: 'failed', code: 'pages.mismatch', detail: `${drawn.length} pages were drawn and ${total} were planned.` };
  plan.pages.forEach((at, i) => painter.footer(drawn[i]!, at));
  o.onPage?.(total, total);
  const bytes = await doc.save();
  return stopped() ?? { state: 'ready', bytes, plan, notes: painter.lettersNotes(prepared.map((q) => q.entry)) };
}

const hasAnnex = (i: PlannedSeriesItem): boolean => i.annexPage !== null;
