/**
 * mapSheetStyled.ts: the contour map sheet in the Light and Dark styles.
 *
 * Shaded relief with a faint elevation tint sits under the contours, cut to
 * the scan footprint; enclosed areas without ground are hatched. Contours are
 * styled by line kind from the style's tokens, index contours carry upright
 * labels on a halo, and the highest and lowest measured ground are marked.
 * A side panel (right on a landscape sheet, below the map on a portrait one)
 * carries the title, legend, elevation ramp, scale, north arrow, data block,
 * hold-out accuracy, readiness and evidence lines, and notes.
 *
 * The facts printed are the Classic sheet's own (`mapSheetFacts`), so the two
 * styles never word a figure differently. The Classic style is still drawn by
 * mapSheetPdf.ts, unchanged.
 */
import { annotationToMapXY } from './annotationMapProjection';
import { buildAnnotationReport } from './annotationReportTable';
import type { Annotation } from '../annotate/types';
import { PDFDocument, degrees, type PDFFont, type PDFPage } from 'pdf-lib';
import { INPUT_NOT_RECORDED_NOTE, sourceSha256Text } from '../../science/exportDigestRecord';
import { crsOriginLine } from '../../science/crsOrigin';
import {
  contourLineKind,
  modelLengthShares,
  type ContourFeature,
  type ContourLineKind,
} from '../../terrain/contour/contourFeatureModel';
import { contourShareParts } from '../../terrain/contour/evidenceGrade';
import { DENSITY_REF_NOTES } from '../../terrain/export/analysedBasis';
import { compactCredit } from '../../model/sourceCredit';
import { generatedFrom } from '../../i18n/generatedText';
import { decimalsForInterval } from '../../terrain/contour/labelPlacement';
import { placeContourLabels, type LabelBox } from '../../terrain/contourStudio/contourLabelEngine';
import { drawTextHalo } from '../../export/sheetKit/textHalo';
import { gridTicks, niceStep, tickDecimals, type Box, type Frame } from '../../terrain/contour/mapSheetLayout';
import {
  MAP_PAGE, flowBlocks, flowBlocksLoose, largerMapOrientation, leastColumnHeight, mapArea, planMapPage,
  type MapPagePlan, type PlacedBlock, type PlanBlock,
} from '../../terrain/contour/mapSheetPagePlan';
import { metresPerLinearUnit } from '../../io/crs';
import { embedSheetFonts, type SheetFonts } from '../../export/sheetKit/fonts';
import { encodePng } from '../../export/sheetKit/png';
import {
  contourSheetRaster,
  contourSheetRelief,
  styledContourStroke,
  rasterSizeFor,
  type ContourSheetRelief,
} from '../../export/sheetKit/contourSheetModel';
import {
  clipPolyline,
  drawCoordinateTicks,
  coordinateTickStep,
  type CoordTick,
  drawDataBlock,
  drawFooter,
  drawLegendRow,
  drawMarker,
  drawNorthArrow,
  drawPaper,
  drawScaleBar,
  drawSectionLines,
  dataBlockHeight,
  legendRowHeight,
  sectionLinesHeight,
  wrapSectionLabel,
  FOOTER_NOTE_DROP,
  pdfColor,
  sheetText,
  sheetTextWidth,
  wrapSheetText,
  wrapAtMost,
  noteFit,
  wrapAtSlashes,
  type DataRow,
  type LegendKey,
  type NorthSpec,
} from '../../export/sheetKit/primitives';
import { SHEET_SPACE, SHEET_TYPE, sheetTokensFor, tintAt, type SheetRgb, type SheetTokens } from '../../export/sheetKit/tokens';
import { scaleBarUnit } from './scaleBar';
import { mapSheetWords, type MapSheetWords } from '../../export/localizeMapSheet';
import type { MapSheetKey } from '../../i18n/deliverables/mapSheet';
import { grouped } from '../../i18n/numberStyle';
import { drawStyledAppendixOn, drawStyledPurposeAppendix, styledAppendixHeight } from './mapSheetStyledAppendix';
import {
  annotationColor, annotationCounts, annotationLines, continuationPages, drawMarkLines, drawMarksContinuation, markLinesHeight,
  measurementLetter, measurementLines, orderedAnnotationRows, type MarksContinuation,
} from './mapSheetStyledMarks';

export { measurementLetter } from './mapSheetStyledMarks';
export { exportLocale } from '../../i18n/exportLocale';
import {
  buildMapSheetPdf,
  mapLinearUnitLabel,
  mapSheetFacts,
  printedNotes,
  purposeAppendixContent,
  type MapSheetInput,
  type MapSheetFacts,
  type PurposeAppendixContent,
  type SheetOrientation,
} from './mapSheetPdf';

/** Clear space kept around a contour label, in label heights. */
const LABEL_GAP_HEIGHTS = 1.5;

/**
 * The relief under the contours, a step quieter than the style's own: the
 * shading's darkest tone lifted a fifth of the way to its lightest, and the
 * elevation tint at four fifths, so the contours read first. The ramp uses
 * the same, so it matches the map.
 */
function mapReliefTokens(t: SheetTokens): SheetTokens {
  return { ...t, shadeLo: t.shadeLo + 0.2 * (t.shadeHi - t.shadeLo), tintAlpha: t.tintAlpha * 0.8 };
}

/** Thinnest legend swatch, points. */
const LEGEND_MIN_WIDTH = 0.5;

/** Where a legend label starts, right of its swatch, points. */
const LEGEND_TEXT_X = 34;

const SHEET_PT: Record<NonNullable<MapSheetInput['sheet']>, readonly [number, number]> = {
  letter: [612, 792],
  a4: [595.28, 841.89],
  a3: [841.89, 1190.55],
};

/** Page points per source unit and the page origin of the map's lower-left. */
interface MapTransform {
  readonly area: Box;
  readonly scale: number;
  readonly ox: number;
  readonly oy: number;
}

/** True when the sheet's frame is a projected, georeferenced CRS. */
function isGeoreferenced(input: MapSheetInput): boolean {
  const prov = input.provenance;
  return prov ? prov.crsKnown : input.crs != null && input.crs.trim() !== '' && !/not\s*georef/i.test(input.crs);
}

/**
 * Build the contour map sheet in `input.style`. Classic, or no style, is the
 * original sheet from mapSheetPdf.ts, byte for byte; Light and Dark are the
 * styled sheet.
 */
export async function buildContourSheetPdf(
  input: MapSheetInput,
  opts: { readonly loadFont?: (name: string) => Promise<Uint8Array> } = {},
): Promise<Uint8Array> {
  if (!input.style || input.style === 'classic') {
    if (input.orientation !== 'auto') return buildMapSheetPdf(input);
    // Classic keeps its own layout: Auto turns the page to the extent's longer side.
    const b = input.model.bbox;
    return buildMapSheetPdf({ ...input, orientation: b && b.maxX - b.minX > b.maxY - b.minY ? 'landscape' : 'portrait' });
  }
  return buildStyledMapSheetPdf(input, sheetTokensFor(input.style, input.background), opts);
}

/** Build the Light or Dark contour map sheet. */
async function buildStyledMapSheetPdf(
  input: MapSheetInput,
  t: SheetTokens,
  opts: { readonly loadFont?: (name: string) => Promise<Uint8Array> } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const words = mapSheetWords(input.locale, input.onUntranslated);
  doc.setTitle(sheetTitle(input, mapSheetFacts(input, 0), words), { showInWindowTitleBar: true });
  doc.setLanguage(words.tag);
  doc.setAuthor('OpenLiDARViewer');
  if (input.provenance) {
    const p = input.provenance;
    doc.setSubject(`Source SHA-256: ${sourceSha256Text(p)}; Input SHA-256: ${p.analysisInputSha256 ?? INPUT_NOT_RECORDED_NOTE}; ${crsOriginLine(p.crsOrigin)}${p.notPlaced ? '; not placed (local frame)' : ''}`);
  }
  const stamp = input.generatedAt ?? new Date();
  doc.setCreationDate(stamp);
  doc.setModificationDate(stamp);
  const fonts = await embedSheetFonts(doc, opts.loadFont);

  const size = input.sheet ?? 'letter';
  const choice = input.orientation ?? 'portrait';
  const [SW, SH] = SHEET_PT[size];
  const page = doc.addPage([SW, SH]);

  const relief = input.relief ? contourSheetRelief(input.relief) : null;
  const bbox = input.model.bbox;
  const area: Box | null = relief?.extent ?? bbox ?? null;
  const ctx: PanelContext = {
    facts: mapSheetFacts(input, 0), tr: null, offMap: { measurements: 0, annotations: 0 },
    listed: { measurements: input.measurements?.length ?? 0, annotations: annotationRowsOf(input).length },
    orient: choice === 'landscape' ? 'landscape' : 'portrait',
  };
  // The purpose appendix: in sheet two's columns when they have room for it,
  // under them when it fits there whole, and on a sheet of its own otherwise.
  const purpose = input.purpose;
  const appendix = purpose
    ? purposeAppendixContent(purpose, input, { hillshade: relief != null && !t.reliefOff, tint: relief != null && !t.reliefOff && t.tintAlpha > 0, linesOnly: relief != null && t.reliefOff === true, labelsIndexOnly: true })
    : null;
  const blocks = sheetBlocks(input, ctx, relief, t, fonts, size, words, appendix);
  const block = (id: BlockId): SheetBlock | null => blocks.find((b) => b.id === id) ?? null;
  const noMap = !area || (input.model.features.length === 0 && !relief?.extent);
  const extent = noMap || !area ? null : { w: area.maxX - area.minX || 1, h: area.maxY - area.minY || 1 };
  // A frame with no known unit prints no ratio, so its map is drawn fit-to-frame.
  const unit = input.linearUnit == null || input.linearUnit === 'unknown' ? null : metresPerLinearUnit(input.linearUnit);

  // Sheet one: the map, with the title, the notice, the legend and the scale.
  // The elevation ramp joins them only where it costs the map nothing.
  const first = (['header', 'notice', 'legend', 'scale'] as const).map((id) => block(id)!);
  const ramp = block('ramp');
  const planOn = (PW: number, PH: number): MapPagePlan => {
    const spec = { PW, PH, extent, worldUnitToMetres: unit };
    const plain = planMapPage({ ...spec, blocks: first });
    if (!ramp) return plain;
    const withRamp = planMapPage({ ...spec, blocks: [...first, ramp] });
    return withRamp.fits && mapArea(withRamp) > mapArea(plain) - 0.5 ? withRamp : plain;
  };
  const portrait = choice === 'landscape' ? null : planOn(SW, SH);
  const landscape = choice === 'portrait' ? null : planOn(SH, SW);
  const orient = portrait && landscape ? largerMapOrientation(portrait, landscape) : portrait ? 'portrait' : 'landscape';
  const plan = (orient === 'portrait' ? portrait : landscape)!;
  const [PW, PH] = orient === 'portrait' ? [SW, SH] : [SH, SW];
  ctx.orient = orient;
  page.setSize(PW, PH);
  drawPaper(page, t);

  const frame = plan.frame;
  if (!t.blankPaper) page.drawRectangle({ x: frame.x, y: frame.y, width: frame.w, height: frame.h, color: pdfColor(t.panel) });
  if (!extent || !area) {
    ctx.offMap = { measurements: input.measurements?.length ?? 0, annotations: sheetAnnotations(input).length };
    sheetText(page, words.say('noContours'), frame.x + 12, frame.y + frame.h - 20, { font: fonts.sans, size: 11, color: t.dim }, fonts);
  } else {
    // The data at the printed scale, centred in a ground window that fills the frame.
    const inner = plan.inner;
    ctx.tr = { area, scale: plan.scale, ox: plan.map.x, oy: plan.map.y };
    ctx.offMap = offMapCounts(input, inner, ctx.tr, area);
    await drawMapLayers(doc, page, input, t, fonts, frame, inner, ctx.tr, relief, words);
  }
  page.drawRectangle({ x: frame.x, y: frame.y, width: frame.w, height: frame.h, borderColor: pdfColor(t.outline), borderWidth: t.weight.frame });

  if (ctx.tr) ctx.facts = mapSheetFacts(input, ctx.tr.scale);
  for (const p of plan.placed) block(p.id as BlockId)!.draw(page, p.panel.x, p.y, p.panel.w, plan.k);
  const M = MARGIN;

  // Sheet two: the data, the lists, the accuracy figures and the notes. When
  // it cannot hold every listed mark it lists fewer, and the rest continue on
  // sheets of their own.
  const second = (['data', 'measurements', 'annotations', 'accuracy', 'ramp', 'notes'] as const)
    .filter((id) => !plan.placed.some((p) => p.id === id))
    .map((id) => block(id))
    .filter((b): b is SheetBlock => b !== null);
  let data = planDataPage(PW, PH, second);
  while (!data.fits && listFewer(ctx.listed)) data = planDataPage(PW, PH, second);

  // Footer: software and build on the left, the deliverable in the middle, page count right.
  const rest: MarksContinuation = {
    measurements: (input.measurements ?? []).slice(ctx.listed.measurements),
    measurementStart: ctx.listed.measurements,
    annotations: annotationRowsOf(input).slice(ctx.listed.annotations),
    annotationCounts: annotationCounts(annotationRowsOf(input)),
  };
  const more = rest.measurements.length + rest.annotations.length > 0 ? continuationPages(rest, [PW, PH], MARGIN, t, fonts, words) : 0;
  // The appendix joins sheet two's columns when they hold it at a readable
  // type scale, never at the cost of a listed mark; else it follows the
  // columns whole, or takes the last sheet.
  const appendixBlocks = (['purpose', 'validation'] as const).map((id) => block(id)).filter((b): b is SheetBlock => b !== null);
  if (appendixBlocks.length > 0 && more === 0 && data.fits) {
    const merged = planDataPage(PW, PH, [...second, ...appendixBlocks]);
    if (merged.fits && merged.k >= Math.min(data.k, MERGE_MIN_SCALE)) data = merged;
  }
  const inColumns = data.placed.some((p) => p.id === 'purpose');
  const appendixTop = data.bottom - SHEET_SPACE.xl;
  const appendixHere = appendix != null && (inColumns || (more === 0 && data.fits
    && appendixTop - styledAppendixHeight(appendix, [PW, PH], PW - 2 * M, t, fonts, words) >= M + FOOTER_H));
  const pages = 2 + more + (appendix && !appendixHere ? 1 : 0);
  const buildText = input.provenance?.build ? `  ·  ${input.provenance.build}` : '';
  const footerLeft = `${words.say('footApp')}${buildText}`;
  drawFooter(page, footerLeft, `1 / ${pages}`, M, PW - M, M, t, fonts, words.draft);
  if (purpose) {
    const label = words.say('deliverable', { t_label: purpose.label });
    const w = sheetTextWidth(label, fonts.sansBold, SHEET_TYPE.footer, fonts);
    // A translated label is longer, so it takes the right of the draft note's line.
    const [lx, ly] = words.translated ? [PW - M - w, M - FOOTER_NOTE_DROP] : [PW - M - w - 40, M];
    sheetText(page, label, lx, ly, { font: fonts.sansBold, size: SHEET_TYPE.footer, color: t.dim }, fonts);
  }

  const page2 = doc.addPage([PW, PH]);
  drawPaper(page2, t);
  drawRunningHead(page2, runningName(input, words), M, PH - M, PW - 2 * M, t, fonts);
  for (const p of data.placed) block(p.id as BlockId)!.draw(page2, p.panel.x, p.y, p.panel.w, data.k);
  if (appendix && appendixHere && !inColumns) drawStyledAppendixOn(page2, appendix, M, appendixTop, PW - 2 * M, t, fonts, words);
  drawFooter(page2, footerLeft, `2 / ${pages}`, M, PW - M, M, t, fonts, words.draft);
  if (more > 0) drawMarksContinuation(doc, rest, [PW, PH], MARGIN, footerLeft, 3, pages, t, fonts, words);
  if (appendix && !appendixHere) drawStyledPurposeAppendix(doc, appendix, [PW, PH], M, footerLeft, `${pages} / ${pages}`, t, fonts, words);
  return doc.save();
}

/** Height of the data sheet's running head, to the top of its columns. */
const DATA_HEAD = SHEET_TYPE.footer + SHEET_SPACE.sm + SHEET_SPACE.lg;

/**
 * The title as sheet one prints it. A title the app made ("<scan>: Contours")
 * becomes "<scan> · 5 m contours", since the kicker above it already says
 * contour map; without a verified vertical unit it is the scan name alone.
 * A typed title prints as typed.
 */
function sheetTitle(input: MapSheetInput, facts: MapSheetFacts, words: MapSheetWords): string {
  if (input.title == null) return words.say('title');
  const g = generatedFrom(input.title);
  if (!g || g.interval !== undefined || !g.base) return words.made(input.title);
  return facts.verticalUnit && facts.interval !== '—'
    ? words.say('genTitleInterval', { u_base: g.base, u_v: words.translate(facts.interval) })
    : g.base;
}

/** The name the later sheets carry at their head: the scan name of a made title, else the title. */
function runningName(input: MapSheetInput, words: MapSheetWords): string {
  if (input.title == null) return words.say('title');
  const g = generatedFrom(input.title);
  return g && g.interval === undefined && g.base ? g.base : words.made(input.title);
}

/** A later sheet's running head: the sheet's name on one line, small, over a rule. */
function drawRunningHead(page: PDFPage, name: string, x: number, yTop: number, w: number, t: SheetTokens, f: SheetFonts): void {
  const y = yTop - SHEET_TYPE.footer;
  sheetText(page, wrapAtMost(name, f.sans, SHEET_TYPE.footer, w, 1, f).lines[0] ?? '', x, y, { font: f.sans, size: SHEET_TYPE.footer, color: t.dim }, f);
  page.drawLine({ start: { x, y: y - SHEET_SPACE.sm / 2 }, end: { x: x + w, y: y - SHEET_SPACE.sm / 2 }, thickness: t.weight.rule, color: pdfColor(t.rule) });
}

interface DataPagePlan {
  readonly k: number;
  readonly fits: boolean;
  readonly placed: readonly PlacedBlock[];
  /** The y of the lowest line the columns reach. */
  readonly bottom: number;
}

/**
 * Sheet two's columns: two on a portrait page, three on a landscape one, as
 * short as the blocks allow, so what follows them has the rest of the page.
 * The type scale steps down before a block is left over.
 */
function planDataPage(PW: number, PH: number, blocks: readonly SheetBlock[]): DataPagePlan {
  const M = MARGIN;
  const cols = PW > PH ? 3 : 2;
  const gutter = SHEET_SPACE.xl;
  const colW = (PW - 2 * M - gutter * (cols - 1)) / cols;
  const top = PH - M - DATA_HEAD, floor = M + FOOTER_H;
  const panels = (h: number): Frame[] => Array.from({ length: cols }, (_, c) => ({ x: M + c * (colW + gutter), y: top - h, w: colW, h }));
  if (blocks.length === 0) return { k: 1, fits: true, placed: [], bottom: top };
  for (const k of SCALES) {
    const h = leastColumnHeight(blocks, cols, colW, k, BLOCK_GAP);
    const placed = h <= top - floor ? flowBlocks(blocks, panels(h), k, BLOCK_GAP) : null;
    if (placed) return { k, fits: true, placed, bottom: top - h };
  }
  const k = SCALES[SCALES.length - 1]!;
  return { k, fits: false, placed: flowBlocksLoose(blocks, panels(top - floor), k, BLOCK_GAP), bottom: floor };
}

async function drawMapLayers(
  doc: PDFDocument,
  page: PDFPage,
  input: MapSheetInput,
  t: SheetTokens,
  fonts: SheetFonts,
  frame: Frame,
  inner: Frame,
  tr: MapTransform,
  relief: ContourSheetRelief | null,
  words: MapSheetWords,
): Promise<void> {
  const pageX = (x: number): number => tr.ox + (x - tr.area.minX) * tr.scale;
  const pageY = (y: number): number => tr.oy + (y - tr.area.minY) * tr.scale;

  // ── relief raster, cut to the footprint by its own transparency ──────────
  if (input.relief && relief?.extent) {
    const ext = relief.extent;
    const wPt = (ext.maxX - ext.minX) * tr.scale;
    const hPt = (ext.maxY - ext.minY) * tr.scale;
    const px = rasterSizeFor(wPt, hPt);
    const raster = contourSheetRaster(input.relief, mapReliefTokens(t), ext, px.width, px.height);
    const png = await doc.embedPng(await encodePng(raster.rgba, raster.width, raster.height));
    page.drawImage(png, { x: pageX(ext.minX), y: pageY(ext.minY), width: wPt, height: hPt });
  }

  // The spot heights, placed first so that no contour label or coordinate label is under one.
  const spots: SpotHeight[] = [];
  const spot = (p: { x: number; y: number; z: number } | null, shape: 'up' | 'down'): void => {
    if (!p) return;
    const px = pageX(p.x), py = pageY(p.y);
    if (px < inner.x || px > inner.x + inner.w || py < inner.y || py > inner.y + inner.h) return;
    const label = words.num((p.z + (input.worldOrigin?.z ?? 0)).toFixed(1));
    const w = sheetTextWidth(label, fonts.mono, SHEET_TYPE.tick, fonts);
    const lx = px + 5 + w > inner.x + inner.w ? px - 5 - w : px + 5;
    // The label stays inside the map window, clear of the coordinate labels in the frame's band.
    const h = SHEET_TYPE.tick + 1;
    const by = Math.min(inner.y + inner.h - h, Math.max(inner.y, py - 2.5));
    spots.push({ shape, label, px, py, box: { x: Math.max(inner.x, lx - 1), y: by, w: w + 2, h } });
  };
  spot(relief?.highest ?? null, 'up');
  spot(relief?.lowest ?? null, 'down');

  // ── coordinate ticks, across the whole ground window ─────────────────────
  const origin = input.worldOrigin ?? { x: 0, y: 0 };
  const georef = isGeoreferenced(input);
  const wMinX = tr.area.minX + (inner.x - tr.ox) / tr.scale + origin.x, wMaxX = wMinX + inner.w / tr.scale;
  const wMinY = tr.area.minY + (inner.y - tr.oy) / tr.scale + origin.y, wMaxY = wMinY + inner.h / tr.scale;
  const labelGrid = input.worldOrigin != null;
  const fmt = (v: number, dec: number, suffix: string): string => (labelGrid ? `${words.num(groupThousands(v.toFixed(dec)))}${georef ? suffix : ''}` : '');
  const eastTicks = (step: number): CoordTick[] => gridTicks(wMinX, wMaxX, step).map((w) => ({ at: pageX(w - origin.x), label: fmt(w, tickDecimals(step), ' E') }));
  const northTicks = (step: number): CoordTick[] => gridTicks(wMinY, wMaxY, step).map((w) => ({ at: pageY(w - origin.y), label: fmt(w, tickDecimals(step), ' N') }));
  const spotBoxes = spots.flatMap((sp) => [{ x: sp.px - 4, y: sp.py - 4, w: 8, h: 8 }, sp.box]);
  // Each edge's step is widened from about five ticks until its labels fit, so every tick is labelled.
  const stepX = coordinateTickStep('east', frame, MAP_PAGE.pad, fonts, spotBoxes, niceStep(wMaxX - wMinX, 5), eastTicks);
  const stepY = coordinateTickStep('north', frame, MAP_PAGE.pad, fonts, spotBoxes, niceStep(wMaxY - wMinY, 5), northTicks);
  drawCoordinateTicks(page, frame, eastTicks(stepX), northTicks(stepY), t, fonts, true, MAP_PAGE.pad, spotBoxes);

  // ── footprint outline ────────────────────────────────────────────────────
  const PH = page.getHeight();
  if (relief) {
    for (const ring of relief.outline) {
      if (ring.length < 3) continue;
      let d = '';
      ring.forEach(([x, y], i) => { d += `${i === 0 ? 'M' : 'L'}${pageX(x).toFixed(2)} ${(PH - pageY(y)).toFixed(2)} `; });
      page.drawSvgPath(`${d}Z`, { x: 0, y: PH, borderColor: pdfColor(t.outline), borderWidth: t.weight.outline * 0.75, borderOpacity: 0.8 });
    }
  }

  // ── contours: ordinary first, index on top ───────────────────────────────
  const drawFeature = (f: ContourFeature): void => {
    if (f.coordinates.length < 2) return;
    let d = '';
    for (let i = 0; i < f.coordinates.length; i++) {
      const [wx, wy] = f.coordinates[i]!;
      d += `${i === 0 ? 'M' : 'L'}${pageX(wx).toFixed(2)} ${(PH - pageY(wy)).toFixed(2)} `;
    }
    if (f.closed) d += 'Z';
    const st = styledContourStroke(t, f.isIndex, contourLineKind(f));
    page.drawSvgPath(d, {
      x: 0, y: PH, borderColor: pdfColor(st.color), borderWidth: st.width, borderOpacity: st.opacity,
      ...(st.dash ? { borderDashArray: [...st.dash] } : {}),
    });
  };
  for (const f of input.model.features) if (!f.isIndex) drawFeature(f);
  for (const f of input.model.features) if (f.isIndex) drawFeature(f);

  // ── index labels: upright, on a halo in the paper colour ─────────────────
  const bbox = input.model.bbox;
  if (bbox && input.model.features.length > 0) {
    const labelOz = input.worldOrigin?.z ?? 0;
    const dec = decimalsForInterval(input.provenance?.contourIntervalM ?? input.model.intervalM);
    const sz = SHEET_TYPE.contourLabel;
    const extent = Math.max(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY) || 1;
    const labels = placeContourLabels(input.model.features, {
      page: { minX: bbox.minX, minY: bbox.minY, maxX: bbox.maxX, maxY: bbox.maxY },
      minStraightLen: extent * 0.03,
      maxCurvature: 0.5,
      edgeMargin: extent * 0.015,
      labelHeight: (sz + 2) / tr.scale,
      // The gap is sized from the label face at its drawn size, plus room for the halo.
      charWidth: (fonts.sansBold.widthOfTextAtSize('0', sz) + 0.4) / tr.scale,
      minFeatureLenForScale: extent * 0.04,
      // Index contours only, whatever the purpose's label setting: labels on
      // every contour stack on steep ground. The appendix says so.
      indexOnly: true,
      maxLabels: 60,
      taken: spots.map((s) => spotArea(s, tr.scale, pageX, pageY)),
      // Clear space around each label of 1.5 label heights, along and across
      // the lines; a label that cannot keep it is dropped.
      minGap: (LABEL_GAP_HEIGHTS * (sz + 2)) / tr.scale,
      repeatEveryLen: extent * 0.28,
      formatValue: (v) => words.num((v + labelOz).toFixed(dec)),
    }).labels;
    const font = fonts.sansBold;
    for (const lab of labels) {
      const px = pageX(lab.x), py = pageY(lab.y);
      if (px < inner.x || px > inner.x + inner.w || py < inner.y || py > inner.y + inner.h) continue;
      const w = font.widthOfTextAtSize(lab.text, sz);
      const c = Math.cos(lab.angle), s = Math.sin(lab.angle);
      const lift = sz * 0.35;
      const ox = px - (c * w) / 2 + s * lift;
      const oy = py - (s * w) / 2 - c * lift;
      const rot = degrees((lab.angle * 180) / Math.PI);
      // A halo: the label drawn in the paper colour around its outline, then on top.
      // Filled outlines, not text, so the label is in the text layer once.
      drawTextHalo(page, lab.text, { x: ox, y: oy, size: sz, font, color: pdfColor(t.halo), rotate: rot }, HALO_OFFSETS);
      page.drawText(lab.text, { x: ox, y: oy, size: sz, font, color: pdfColor(t.contourLabel), rotate: rot });
    }
  }

  // ── measurements and annotations, numbered; the panel lists them ─────────
  drawMarks(page, input, t, fonts, inner, pageX, pageY);

  // ── highest and lowest measured ground ───────────────────────────────────
  for (const s of spots) {
    drawMarker(page, s.shape, s.px, s.py, 3, t.ink);
    page.drawRectangle({ x: s.box.x, y: s.box.y, width: s.box.w, height: s.box.h, color: pdfColor(t.halo), opacity: 0.8 });
    sheetText(page, s.label, s.box.x + 1, s.box.y + 1, { font: fonts.mono, size: SHEET_TYPE.tick, color: t.ink }, fonts);
  }
}

/** The sheet area a spot height covers, marker and label, in map units. */
function spotArea(s: SpotHeight, scale: number, pageX: (x: number) => number, pageY: (y: number) => number): LabelBox {
  const x0 = pageX(0), y0 = pageY(0);
  const ux = Math.sign(pageX(1) - x0) / scale, uy = Math.sign(pageY(1) - y0) / scale;
  const xs = [Math.min(s.px - 4, s.box.x), Math.max(s.px + 4, s.box.x + s.box.w)].map((v) => (v - x0) * ux);
  const ys = [Math.min(s.py - 4, s.box.y), Math.max(s.py + 4, s.box.y + s.box.h)].map((v) => (v - y0) * uy);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

interface SpotHeight {
  readonly shape: 'up' | 'down';
  readonly label: string;
  readonly px: number;
  readonly py: number;
  readonly box: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

const HALO_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-0.7, 0], [0.7, 0], [0, -0.7], [0, 0.7], [-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5],
];

/** `1234567.5` as `1 234 567.5`, the coordinate style the sheet prints. */
function groupThousands(s: string): string {
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const [int, frac] = body.split('.');
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${grouped}${frac !== undefined ? `.${frac}` : ''}`;
}

/** The blocks a sheet is made of. */
type BlockId = 'header' | 'notice' | 'legend' | 'ramp' | 'scale' | 'data' | 'measurements' | 'annotations' | 'accuracy' | 'notes' | 'purpose' | 'validation';

/** A block: its height at a width and type scale `k`, and how to draw it on a page. */
interface SheetBlock extends PlanBlock {
  readonly id: BlockId;
  readonly draw: (page: PDFPage, x: number, yTop: number, w: number, k: number) => void;
}

/** What blocks read when they are drawn: the facts with the final map scale, and the map transform. */
interface PanelContext {
  facts: MapSheetFacts;
  tr: MapTransform | null;
  /** Listed measurements and annotations the map does not show. */
  offMap: { measurements: number; annotations: number };
  /** How many measurements and annotation rows sheet two lists; the rest continue on their own sheets. */
  listed: { measurements: number; annotations: number };
  /** The orientation the sheet is drawn in. */
  orient: SheetOrientation;
}

/** The line a panel block ends with when some of its marks fall off the map. */
function offMapLine(n: number, what: 'measurement' | 'annotation', words: MapSheetWords): string {
  if (what === 'measurement') return n === 1 ? words.say('offMeasurement') : words.say('offMeasurements', { n });
  return n === 1 ? words.say('offAnnotation') : words.say('offAnnotations', { n });
}

/** The sheet's name in the scale line, by size and orientation. */
const SHEET_NAME: Readonly<Record<NonNullable<MapSheetInput['sheet']>, Readonly<Record<SheetOrientation, MapSheetKey>>>> = {
  letter: { portrait: 'letterPortrait', landscape: 'letterLandscape' },
  a4: { portrait: 'a4Portrait', landscape: 'a4Landscape' },
  a3: { portrait: 'a3Portrait', landscape: 'a3Landscape' },
};

const MARGIN = MAP_PAGE.margin;
const FOOTER_H = MAP_PAGE.footer;
/** Space between blocks: a step above the space inside a group. */
const BLOCK_GAP = MAP_PAGE.gap;
/** Type scales sheet two tries, largest first. Below the last, text would print smaller than about 5 points. */
const SCALES = [1, 0.95, 0.9, 0.85, 0.8, 0.75];
/** Smallest type scale sheet two takes to hold the purpose appendix in its columns. */
const MERGE_MIN_SCALE = 0.85;

function sheetBlocks(
  input: MapSheetInput,
  ctx: PanelContext,
  relief: ContourSheetRelief | null,
  t: SheetTokens,
  f: SheetFonts,
  size: NonNullable<MapSheetInput['sheet']>,
  words: MapSheetWords,
  appendix: PurposeAppendixContent | null = null,
): SheetBlock[] {
  const unit = mapLinearUnitLabel(input.linearUnit);
  const vSuffix = ctx.facts.verticalSuffix;
  const zUnit = ctx.facts.verticalUnit;
  const oz = input.worldOrigin?.z ?? 0;
  const blocks: SheetBlock[] = [];
  // A translated heading or legend label that is too long for its column wraps.
  const headingLines = (label: string, w: number, k: number): string[] => (words.translated ? wrapSectionLabel(label, w, f, k) : [label]);
  const SL = (label: string, w: number, k: number): number => sectionLinesHeight(headingLines(label, w, k).length, k);
  const heading = (page: PDFPage, label: string, x: number, y: number, w: number, k: number): number =>
    drawSectionLines(page, headingLines(label, w, k), x, y, w, t, f, k);
  /** Width of the key column that holds `keys`, at type scale 1, never below `least`. */
  const keyWidth = (least: number, keys: readonly string[]): number =>
    (words.translated ? Math.max(least, ...keys.map((key) => sheetTextWidth(key, f.sans, SHEET_TYPE.dataKey, f) + 8)) : least);
  const noteStep = (k: number): number => SHEET_TYPE.note * k * 1.4;

  // ── header ───────────────────────────────────────────────────────────────
  const title = sheetTitle(input, ctx.facts, words);
  // The cell size is the Grid row of the data block; the subtitle says what the contours are drawn from.
  const subtitle = words.say('subtitle');
  // Two lines at most; a longer title ends in "..." and the dialog says so.
  const titleLines = (w: number, k: number): { lines: string[]; size: number; cut: boolean } => {
    let sz = SHEET_TYPE.title * k;
    while (sz > 11 * k && sheetTextWidth(title, f.sansBold, sz, f) > w) sz -= 0.5;
    const fit = wrapAtMost(title, f.sansBold, sz, w, 2, f);
    return { lines: fit.lines, size: sz, cut: fit.cut };
  };
  const subLines = (w: number, k: number): string[] => wrapSheetText(subtitle, f.sans, SHEET_TYPE.subtitle * k, w, f);
  blocks.push({
    id: 'header',
    height: (w, k) => {
      const tl = titleLines(w, k);
      return SHEET_TYPE.kicker * k + 6 * k + tl.lines.length * tl.size * 1.15 + 3 * k + subLines(w, k).length * SHEET_TYPE.subtitle * k * 1.35;
    },
    draw: (page, x, y, w, k) => {
      let cy = y - SHEET_TYPE.kicker * k;
      sheetText(page, words.say('kicker'), x, cy, { font: f.sansBold, size: SHEET_TYPE.kicker * k, color: t.accent }, f);
      cy -= 6 * k;
      const tl = titleLines(w, k);
      if (tl.cut && input.title != null) noteFit(input.fitNotes, 'Title', tl.lines.join(' '));
      for (const ln of tl.lines) {
        cy -= tl.size;
        sheetText(page, ln, x, cy, { font: f.sansBold, size: tl.size, color: t.ink }, f);
        cy -= tl.size * 0.15;
      }
      cy -= 3 * k;
      for (const ln of subLines(w, k)) {
        cy -= SHEET_TYPE.subtitle * k * 1.35;
        sheetText(page, ln, x, cy + SHEET_TYPE.subtitle * k * 0.35, { font: f.sans, size: SHEET_TYPE.subtitle * k, color: t.dim }, f);
      }
    },
  });

  // ── notice: what the sheet is fit for, beside the title on sheet one ─────
  // The readiness note and the evidence line, word for word as the accuracy
  // block prints them.
  interface Ln { text: string; color: SheetRgb; font: PDFFont }
  const noticeLines = (w: number, k: number): Ln[] => {
    const facts = ctx.facts;
    const sz = SHEET_TYPE.note * k;
    const out: Ln[] = [];
    const readyColor = facts.readiness === 'ready' ? t.ink : t.warn;
    for (const ln of wrapSheetText(words.translate(facts.readinessNote), f.sansBold, sz, w, f)) out.push({ text: ln, color: readyColor, font: f.sansBold });
    for (const ln of wrapSheetText(words.translate(facts.evidenceLine), f.sans, sz, w, f)) out.push({ text: ln, color: facts.evidenceValidated ? t.dim : t.warn, font: f.sans });
    return out;
  };
  blocks.push({
    id: 'notice',
    height: (w, k) => SHEET_TYPE.note * k + (noticeLines(w, k).length - 1) * noteStep(k),
    draw: (page, x, y, w, k) => {
      let cy = y - SHEET_TYPE.note * k + noteStep(k);
      for (const ln of noticeLines(w, k)) {
        cy -= noteStep(k);
        sheetText(page, ln.text, x, cy, { font: ln.font, size: SHEET_TYPE.note * k, color: ln.color }, f);
      }
    },
  });

  // ── legend: only the line kinds and marks the sheet draws ────────────────
  const kinds = new Set(input.model.features.map((ft) => contourLineKind(ft)));
  const legend: Array<[LegendKey, string]> = [];
  // A swatch is never thinner than LEGEND_MIN_WIDTH, so a hairline kind still
  // shows in the key; its opacity matches the map, so lighter kinds read lighter.
  const line = (isIndex: boolean, kind: ContourLineKind): LegendKey => {
    const st = styledContourStroke(t, isIndex, kind);
    return { kind: 'line', color: st.color, width: Math.max(st.width, LEGEND_MIN_WIDTH), opacity: st.opacity, ...(st.dash ? { dash: st.dash } : {}) };
  };
  // Three line styles, as styledContourStroke draws them; the interval is printed under the scale.
  legend.push([line(true, 'measured'), words.say('indexLabelled')]);
  if (input.model.features.some((ft) => !ft.isIndex)) legend.push([line(false, 'measured'), words.say('intermediate')]);
  if (kinds.has('interpolated') || kinds.has('gap')) legend.push([line(false, 'interpolated'), words.say('notMeasured')]);
  if (relief) legend.push([{ kind: 'line', color: t.outline, width: t.weight.outline * 0.75 }, words.say('footprint')]);
  if (relief?.hasHoles) legend.push([{ kind: 'hatch', color: t.hatch, background: t.nodata }, words.say('hole')]);
  if (relief?.highest) legend.push([{ kind: 'marker', color: t.ink, shape: 'up' }, words.say('highest')]);
  if (relief?.lowest) legend.push([{ kind: 'marker', color: t.ink, shape: 'down' }, words.say('lowest')]);
  if ((input.measurements?.length ?? 0) > 0) legend.push([{ kind: 'line', color: t.area, width: t.weight.area }, words.say('measurementKey')]);
  if (input.includeAnnotations && (input.annotations?.length ?? 0) > 0) legend.push([{ kind: 'marker', color: t.accent, shape: 'dot' }, words.say('annotationKey')]);
  const legendStep = (k: number): number => SHEET_TYPE.legend * 1.25 * k;
  // The rows sit in up to three columns, filled downwards, as many as the
  // widest label allows; a label too long for its column wraps.
  const LEGEND_GUTTER = SHEET_SPACE.md;
  const legendCols = (w: number, k: number): number => {
    const widest = Math.max(...legend.map(([, label]) => sheetTextWidth(label, f.sans, SHEET_TYPE.legend * k, f))) + LEGEND_TEXT_X;
    const column = Math.min(widest, 176 * k);
    return Math.max(1, Math.min(3, legend.length, Math.floor((w + LEGEND_GUTTER) / (column + LEGEND_GUTTER))));
  };
  const legendLines = (label: string, w: number, k: number): string[] => wrapSheetText(label, f.sans, SHEET_TYPE.legend * k, w - LEGEND_TEXT_X, f);
  /** The legend's columns at width `w`: each a list of rows, and the width of one column. */
  const legendLayout = (w: number, k: number): { cols: Array<Array<[LegendKey, string[]]>>; colW: number } => {
    const n = legendCols(w, k);
    const colW = (w - (n - 1) * LEGEND_GUTTER) / n;
    const per = Math.ceil(legend.length / n);
    const cols = Array.from({ length: n }, (_, c) => legend.slice(c * per, (c + 1) * per).map(([key, label]) => [key, legendLines(label, colW, k)] as [LegendKey, string[]]));
    return { cols: cols.filter((c) => c.length > 0), colW };
  };
  const legendColHeight = (rows: Array<[LegendKey, string[]]>, k: number): number =>
    rows.length * legendRowHeight(k) - legendRowHeight(k) + SHEET_TYPE.legend * k + rows.reduce((a, [, lines]) => a + (lines.length - 1) * legendStep(k), 0);
  blocks.push({
    id: 'legend',
    height: (w, k) => SL(words.say('legend'), w, k) + Math.max(...legendLayout(w, k).cols.map((rows) => legendColHeight(rows, k))),
    draw: (page, x, y, w, k) => {
      const top = heading(page, words.say('legend'), x, y, w, k);
      const { cols, colW } = legendLayout(w, k);
      cols.forEach((rows, c) => {
        const cx = x + c * (colW + LEGEND_GUTTER);
        let cy = top;
        for (const [key, [first, ...more]] of rows) {
          const next = drawLegendRow(page, key, first!, cx, cy, t, f, k) - more.length * legendStep(k);
          more.forEach((ln, i) => sheetText(page, ln, cx + LEGEND_TEXT_X, cy - (i + 1) * legendStep(k), { font: f.sans, size: SHEET_TYPE.legend * k, color: t.ink }, f));
          cy = next;
        }
      });
    },
  });

  // ── elevation ramp with histogram ────────────────────────────────────────
  if (relief && t.tintAlpha > 0 && Number.isFinite(relief.zMin) && relief.zMax > relief.zMin) {
    const elevation = zUnit ? words.say('elevationUnit', { t_unit: zUnit }) : words.say('elevation');
    blocks.push({
      id: 'ramp',
      height: (w, k) => SL(elevation, w, k) + 34 * k,
      draw: (page, x, y, w, k) => {
        const cy = heading(page, elevation, x, y, w, k);
        drawRamp(page, relief, x, cy + 4 * k, w, k, oz, mapReliefTokens(t), f, words);
      },
    });
  }

  // ── scale and north ──────────────────────────────────────────────────────
  const georef = isGeoreferenced(input);
  const north: NorthSpec = !georef ? { kind: 'local' } : input.trueNorth ? { kind: 'true', convergenceDeg: input.trueNorth.convergenceDeg } : { kind: 'grid' };
  const northWords = {
    grid: words.say('northGrid'), true: words.say('northTrue'), localUp: words.say('northLocal'), unknown: words.say('northUnknown'),
    angle: (n: string, east: boolean): string => words.say(east ? 'northEast' : 'northWest', { n }),
  };
  const plain = words.locale.lang === 'en' && words.locale.numberStyle === 'point';
  // The arrow's words end at the panel's edge; the scale bar and its unit keep clear of them.
  const northRoom = !words.translated ? 95 : 35 + Math.max(60, ...(north.kind === 'local'
    ? [sheetTextWidth(northWords.localUp, f.sansBold, SHEET_TYPE.legend, f), sheetTextWidth(northWords.unknown, f.sans, SHEET_TYPE.note, f)]
    : [sheetTextWidth(northWords[north.kind], f.sansBold, SHEET_TYPE.legend, f)]));
  blocks.push({
    id: 'scale',
    height: (w, k) => SL(words.say('scale'), w, k) + 44 * k + SHEET_TYPE.tick * 1.6 * k,
    draw: (page, x, y, w, k) => {
      const cy = heading(page, words.say('scale'), x, y, w, k);
      let by = cy;
      if (ctx.tr) {
        by = drawScaleBar(page, { scalePtPerWorld: ctx.tr.scale, maxBarPt: Math.max(60, w - northRoom), num: words.num, unitFor: (g) => { const u = scaleBarUnit(g, input.linearUnit); return { ...u, unit: words.translate(u.unit) }; } }, x, cy + 2 * k, t, f);
      }
      const n = ctx.facts.scaleN;
      const ratio = n == null ? words.say('scaleUnknown') : n > 0
        ? words.say('scaleAt', { u_ratio: plain ? ctx.facts.scaleLabel : `1:${grouped(words.locale.numberStyle, n)}`, u_sheet: words.say(SHEET_NAME[size][ctx.orient]) })
        : words.say('scaleNone');
      sheetText(page, ratio, x, by - 4 * k, { font: f.mono, size: SHEET_TYPE.tick, color: t.dim }, f);
      sheetText(page, words.say('interval', { u_v: words.translate(ctx.facts.interval) }), x, by - 4 * k - SHEET_TYPE.tick * 1.6 * k, { font: f.sans, size: SHEET_TYPE.tick, color: t.dim }, f);
      drawNorthArrow(page, north, x + w - 34, cy - 16 * k, t, f, words.translated ? { ...northWords, right: x + w } : undefined);
    },
  });

  // ── data block ───────────────────────────────────────────────────────────
  const shares = modelLengthShares(input.model);
  const shareText = (): string => (Number.isFinite(shares.interpolated)
    ? contourShareParts(shares).map((part) => words.translate(part)).join(' · ')
    : words.say('sharesNoneShort'));
  const rows = (): DataRow[] => {
    const out: DataRow[] = [
      { key: words.say('kCrs'), value: ctx.facts.crsNamed && !input.provenance?.notPlaced ? ctx.facts.crs : words.translate(ctx.facts.crs) },
      { key: words.say('kVertical'), value: ctx.facts.datumNamed && !input.provenance?.notPlaced ? ctx.facts.datum : words.translate(ctx.facts.datum) },
    ];
    if (input.relief) out.push({ key: words.say('kGrid'), value: words.say('gridCells', { n: fmtNum(input.relief.cellSize), t_unit: unit }) });
    out.push({ key: words.say('kInterval'), value: words.translate(ctx.facts.interval) });
    if (relief && Number.isFinite(relief.zMin)) {
      out.push({ key: words.say('kRelief'), value: words.translate(`${(relief.zMin + oz).toFixed(1)} – ${(relief.zMax + oz).toFixed(1)}${vSuffix}`) });
      const drawn = relief.measuredCells + relief.filledCells;
      if (drawn > 0) out.push({ key: words.say('kGroundArea'), value: words.say('groundShares', { n: pct(relief.measuredCells, drawn), m: pct(relief.filledCells, drawn) }) });
    }
    // Two shares on two bases, each named in its key: grid cells by area, contour lines by length.
    out.push({ key: words.say('kContourLength'), value: shareText() });
    out.push({ key: words.say('kStyle'), value: words.translate(ctx.facts.styleLabel) });
    if (relief && !t.reliefOff) out.push({ key: words.say('kShading'), value: words.say('shading') });
    out.push({ key: words.say('kGenerated'), value: ctx.facts.generated });
    out.push({ key: words.say('kPrepared'), value: ctx.facts.preparedBy });
    return out;
  };
  // Wide enough for the longest key in any language, so no key runs into its value.
  const dataKeyW = (): number => Math.max(64, ...rows().map((row) => sheetTextWidth(row.key, f.sans, SHEET_TYPE.dataKey, f) + 8));
  const basisLines = (w: number, k: number): string[] => [
    ...(ctx.facts.analysedBasis ? wrapSheetText(words.translate(`Analysed basis: ${ctx.facts.analysedBasis}`), f.sans, SHEET_TYPE.note * k, w, f).slice(0, words.translated ? undefined : 4) : []),
    ...(ctx.facts.upAxis ? wrapSheetText(words.translate(`Up axis: ${ctx.facts.upAxis}`), f.sans, SHEET_TYPE.note * k, w, f) : []),
  ];
  blocks.push({
    id: 'data',
    height: (w, k) => SL(words.say('data'), w, k) + dataBlockHeight(rows(), w, f, dataKeyW(), k) + SHEET_SPACE.xs * k + basisLines(w, k).length * noteStep(k),
    draw: (page, x, y, w, k) => {
      let cy = heading(page, words.say('data'), x, y, w, k);
      cy = drawDataBlock(page, rows(), x, cy, w, t, f, dataKeyW(), k);
      cy += SHEET_TYPE.dataValue * 1.5 * k - noteStep(k) - SHEET_SPACE.xs * k;
      for (const ln of basisLines(w, k)) {
        cy -= noteStep(k);
        sheetText(page, ln, x, cy + noteStep(k), { font: f.sans, size: SHEET_TYPE.note * k, color: t.dim }, f);
      }
    },
  });

  // ── measurements: number, name, the panel's figure and its support ───────
  // ── measurements and annotations ─────────────────────────────────────────
  // Sheet one lists the first ctx.listed of each; a line says where the rest
  // are. The off-map line keeps its room at the widest count it could print.
  const listTail = (more: string | null, offAtMost: number, what: 'measurement' | 'annotation', w: number, k: number): string[] => [
    ...(more ? wrapSheetText(more, f.sans, SHEET_TYPE.note * k, w, f) : []),
    ...(offAtMost > 0 ? wrapSheetText(offMapLine(offAtMost, what, words), f.sans, SHEET_TYPE.note * k, w, f) : []),
  ];
  const tailHeight = (lines: number, k: number): number => (lines > 0 ? SHEET_SPACE.sm * k + lines * noteStep(k) : 0);
  const drawTail = (page: PDFPage, x: number, cy: number, w: number, k: number, more: string | null, off: number, what: 'measurement' | 'annotation'): void => {
    listTail(more, off, what, w, k).forEach((ln, j) => {
      cy -= noteStep(k) + (j === 0 ? SHEET_SPACE.sm * k : 0);
      sheetText(page, ln, x, cy, { font: f.sans, size: SHEET_TYPE.note * k, color: t.dim }, f);
    });
  };

  const ms = input.measurements ?? [];
  if (ms.length > 0) {
    const header = words.say('measurementsN', { n: ms.length });
    const lines = (w: number, k: number) => measurementLines(ms.slice(0, ctx.listed.measurements), 0, w, k, t, f, words);
    const more = (): string | null => {
      const n = ctx.listed.measurements;
      if (n >= ms.length) return null;
      return n === ms.length - 1
        ? words.say('moreMeasurement', { u_a: measurementLetter(n) })
        : words.say('moreMeasurements', { u_a: measurementLetter(n), u_b: measurementLetter(ms.length - 1) });
    };
    blocks.push({
      id: 'measurements',
      height: (w, k) => SL(header, w, k) + markLinesHeight(lines(w, k), k) + tailHeight(listTail(more(), ms.length, 'measurement', w, k).length, k),
      draw: (page, x, y, w, k) => {
        const top = heading(page, header, x, y, w, k) + noteStep(k);
        const cy = lines(w, k).length > 0 ? drawMarkLines(page, lines(w, k), x, top, k, t.area, f) : top;
        drawTail(page, x, cy, w, k, more(), ctx.offMap.measurements, 'measurement');
      },
    });
  }

  const annRows = annotationRowsOf(input);
  if (annRows.length > 0) {
    const header = words.translate(buildAnnotationReport(sheetAnnotations(input), {}).header);
    const annCounts = annotationCounts(annRows);
    const lines = (w: number, k: number) => annotationLines(annRows.slice(0, ctx.listed.annotations), w, k, t, f, words, annCounts);
    const more = (): string | null => {
      const n = annRows.length - ctx.listed.annotations;
      if (n <= 0) return null;
      return n === 1 ? words.say('moreAnnotation') : words.say('moreAnnotations', { n });
    };
    blocks.push({
      id: 'annotations',
      height: (w, k) => SL(header, w, k) + markLinesHeight(lines(w, k), k) + tailHeight(listTail(more(), annRows.length, 'annotation', w, k).length, k),
      draw: (page, x, y, w, k) => {
        const top = heading(page, header, x, y, w, k) + noteStep(k);
        const cy = lines(w, k).length > 0 ? drawMarkLines(page, lines(w, k), x, top, k, t.ink, f) : top;
        drawTail(page, x, cy, w, k, more(), ctx.offMap.annotations, 'annotation');
      },
    });
  }

  // ── accuracy, readiness, evidence ────────────────────────────────────────
  // The figures as a data block, like the panel's other figures; the sample
  // note, readiness and evidence follow as sentences.
  const ACC_KEY_W = 128;
  // The analysed basis in the data block says once that the points are a
  // sample; the density row points to it rather than saying so again.
  const accRows = (k: number): DataRow[] => ctx.facts.accuracyRows.map(([label, value, short]) => {
    const full = words.translate(label);
    return {
      key: short && sheetTextWidth(full, f.sans, SHEET_TYPE.dataKey * k, f) > ACC_KEY_W * k - 6 ? words.translate(short) : full,
      value: DENSITY_REF_NOTES.includes(value) && ctx.facts.basisStatesSample ? words.say('accNotStated') : words.translate(value),
    };
  });
  const accKeyW = (k: number): number => keyWidth(ACC_KEY_W, accRows(k).map((row) => row.key));
  // Sheet one's notice states the readiness and the evidence, so this block
  // does not repeat them, nor "(preview)" in its heading when the notice is
  // the PREVIEW one. A Ready sheet whose figures are on a sample keeps it.
  const accHeading = (): string => (ctx.facts.readiness !== 'ready' && ctx.facts.accuracyHeading === 'Hold-out check (preview)'
    ? words.say('accHoldOut')
    : words.translate(ctx.facts.accuracyHeading));
  const accText = (w: number, k: number): Ln[] => (ctx.facts.accuracySampleNote && !ctx.facts.basisStatesSample
    ? wrapSheetText(words.translate(ctx.facts.accuracySampleNote), f.sans, SHEET_TYPE.note * k, w, f).map((text) => ({ text, color: t.dim, font: f.sans }))
    : []);
  blocks.push({
    id: 'accuracy',
    height: (w, k) => SL(accHeading(), w, k) + dataBlockHeight(accRows(k), w, f, accKeyW(k), k) + (accText(w, k).length > 0 ? SHEET_SPACE.xs * k + accText(w, k).length * noteStep(k) : 0),
    draw: (page, x, y, w, k) => {
      let cy = heading(page, accHeading(), x, y, w, k);
      cy = drawDataBlock(page, accRows(k), x, cy, w, t, f, accKeyW(k), k) - SHEET_SPACE.xs * k + noteStep(k);
      for (const ln of accText(w, k)) {
        cy -= noteStep(k);
        sheetText(page, ln.text, x, cy, { font: ln.font, size: SHEET_TYPE.note * k, color: ln.color }, f);
      }
    },
  });

  // ── notes ────────────────────────────────────────────────────────────────
  // What the user typed; the note the dialog suggests repeats the data block and is left off.
  const notes = words.made(printedNotes(input.notes));
  const credit = input.provenance?.sourceCredit ? compactCredit(input.provenance.sourceCredit) : null;
  if (notes || credit) {
    const notesHeading = words.say(notes ? 'projectNotes' : 'creditHeading');
    // Four lines of the user's notes at most; more ends in "..." and the dialog says so.
    const typed = (w: number, k: number) => (notes ? wrapAtMost(notes, f.sans, SHEET_TYPE.note * k, w, 4, f) : { lines: [], cut: false });
    const noteLines = (w: number, k: number): string[] => [
      ...typed(w, k).lines,
      // The credit as the provider words it; an address breaks only after a "/".
      ...(credit ? wrapAtSlashes(credit, f.sans, SHEET_TYPE.note * k, w, f) : []),
    ];
    blocks.push({
      id: 'notes',
      height: (w, k) => SL(notesHeading, w, k) + noteLines(w, k).length * noteStep(k),
      draw: (page, x, y, w, k) => {
        let cy = heading(page, notesHeading, x, y, w, k) + noteStep(k);
        const t4 = typed(w, k);
        if (t4.cut) noteFit(input.fitNotes, 'Project / Notes', t4.lines.join(' '));
        for (const ln of noteLines(w, k)) {
          cy -= noteStep(k);
          sheetText(page, ln, x, cy, { font: f.sans, size: SHEET_TYPE.note * k, color: t.ink }, f);
        }
      },
    });
  }

  // ── the purpose appendix, as two blocks for sheet two's columns ──────────
  // The same content as its own sheet: the purpose, its statement and
  // settings, then the internal validation note with its warning bar.
  if (appendix) {
    const title = words.translate(appendix.title);
    const statement = (w: number, k: number): string[] => wrapSheetText(words.translate(appendix.statement), f.sans, SHEET_TYPE.note * k, w, f);
    const settingRows: DataRow[] = appendix.settings.map(([key, value]) => ({ key: words.translate(key), value: words.translate(value) }));
    const settingKeyW = (w: number): number => Math.min(w * 0.45, Math.max(64, ...settingRows.map((row) => sheetTextWidth(row.key, f.sans, SHEET_TYPE.dataKey, f) + 8)));
    // Keys too long for a key column (a translated sheet) sit over their values instead.
    const stacked = (w: number): boolean => settingRows.some((row) => sheetTextWidth(row.key, f.sans, SHEET_TYPE.dataKey, f) + 8 > settingKeyW(w));
    const stackStep = (k: number): number => SHEET_TYPE.dataValue * 1.5 * k;
    const stackedLines = (w: number, k: number): Array<{ text: string; key: boolean }> => settingRows.flatMap((row) => [
      { text: row.key, key: true },
      ...wrapSheetText(row.value, f.mono, SHEET_TYPE.dataValue * k, w, f).map((text) => ({ text, key: false })),
    ]);
    const settingsHeight = (w: number, k: number): number => (stacked(w) ? stackedLines(w, k).length * stackStep(k) : dataBlockHeight(settingRows, w, f, settingKeyW(w), k));
    blocks.push({
      id: 'purpose',
      height: (w, k) => SL(title, w, k) + statement(w, k).length * noteStep(k) + SHEET_SPACE.sm * k + settingsHeight(w, k),
      draw: (page, x, y, w, k) => {
        let cy = heading(page, title, x, y, w, k) + noteStep(k);
        for (const ln of statement(w, k)) {
          cy -= noteStep(k);
          sheetText(page, ln, x, cy, { font: f.sans, size: SHEET_TYPE.note * k, color: t.dim }, f);
        }
        cy -= noteStep(k) + SHEET_SPACE.sm * k;
        if (!stacked(w)) { drawDataBlock(page, settingRows, x, cy, w, t, f, settingKeyW(w), k); return; }
        for (const ln of stackedLines(w, k)) {
          sheetText(page, ln.text, x, cy, ln.key
            ? { font: f.sans, size: SHEET_TYPE.dataKey * k, color: t.dim }
            : { font: f.mono, size: SHEET_TYPE.dataValue * k, color: t.ink }, f);
          cy -= stackStep(k);
        }
      },
    });
    const validation = appendix.validation;
    if (validation) {
      const inset = SHEET_SPACE.sm;
      const tone = { warn: t.warn, dim: t.dim, ink: t.ink } as const;
      const paras = (w: number, k: number): Ln[][] => validation.map((ln) =>
        wrapSheetText(words.translate(ln.text), f.sans, SHEET_TYPE.note * k, w - inset * k, f).map((text) => ({ text, color: tone[ln.tone], font: f.sans })));
      const bodyHeight = (w: number, k: number): number => {
        const ps = paras(w, k);
        return ps.reduce((a, p) => a + p.length, 0) * noteStep(k) + (ps.length - 1) * SHEET_SPACE.xs * k;
      };
      blocks.push({
        id: 'validation',
        height: (w, k) => SL(words.say('validation'), w, k) + bodyHeight(w, k),
        draw: (page, x, y, w, k) => {
          let cy = heading(page, words.say('validation'), x, y, w, k) + noteStep(k);
          const top = cy - noteStep(k) + SHEET_TYPE.note * k * 0.75;
          paras(w, k).forEach((p, i) => {
            if (i > 0) cy -= SHEET_SPACE.xs * k;
            for (const ln of p) {
              cy -= noteStep(k);
              sheetText(page, ln.text, x + inset * k, cy, { font: ln.font, size: SHEET_TYPE.note * k, color: ln.color }, f);
            }
          });
          const bottom = cy - SHEET_TYPE.note * k * 0.25;
          page.drawRectangle({ x, y: bottom, width: 2 * k, height: top - bottom, color: pdfColor(t.warn) });
        },
      });
    }
  }
  return blocks;
}

function drawRamp(page: PDFPage, relief: ContourSheetRelief, x: number, yTop: number, w: number, k: number, oz: number, t: SheetTokens, f: SheetFonts, words: MapSheetWords): void {
  const histH = 12 * k, rampH = 10 * k;
  const bins = relief.histogram.length;
  const peak = Math.max(1, ...relief.histogram);
  const bw = w / bins;
  for (let i = 0; i < bins; i++) {
    const hgt = (relief.histogram[i]! / peak) * histH;
    if (hgt > 0) page.drawRectangle({ x: x + i * bw, y: yTop - histH, width: bw, height: hgt, color: pdfColor(t.dim), opacity: 0.55 });
  }
  const steps = 48;
  const sw = w / steps;
  const grey = t.shadeHi;
  for (let i = 0; i < steps; i++) {
    const c = tintAt(t, (i + 0.5) / steps);
    if (!c) continue; // a style with no tint ramp
    const a = Math.min(1, t.tintAlpha * 1.6);
    page.drawRectangle({
      x: x + i * sw, y: yTop - histH - rampH, width: sw + 0.2, height: rampH,
      color: pdfColor([grey * (1 - a) + c[0] * a, grey * (1 - a) + c[1] * a, grey * (1 - a) + c[2] * a]),
    });
  }
  page.drawRectangle({ x, y: yTop - histH - rampH, width: w, height: rampH, borderColor: pdfColor(t.rule), borderWidth: 0.4 });
  const lo = relief.zMin + oz, hi = relief.zMax + oz;
  const step = niceStep(hi - lo, 4);
  const dec = tickDecimals(step);
  const o = { font: f.mono, size: SHEET_TYPE.tick * k, color: t.dim };
  let lastRight = -Infinity;
  for (const v of gridTicks(lo, hi, step)) {
    const px = x + ((v - lo) / (hi - lo)) * w;
    const s = words.num(v.toFixed(dec));
    const tw = sheetTextWidth(s, f.mono, o.size, f);
    const lx = Math.min(x + w - tw, Math.max(x, px - tw / 2));
    if (lx < lastRight + 4) continue;
    sheetText(page, s, lx, yTop - histH - rampH - 9 * k, o, f);
    lastRight = lx + tw;
  }
}

function fmtNum(v: number): string {
  return String(Number(v.toPrecision(4)));
}

function pct(n: number, d: number): string {
  return ((100 * n) / d).toFixed(1);
}


/** The annotation report rows a sheet lists, in list order. */
function annotationRowsOf(input: MapSheetInput) {
  const anns = sheetAnnotations(input);
  return anns.length > 0 ? orderedAnnotationRows(buildAnnotationReport(anns, {}).rows) : [];
}

/**
 * Lists fewer marks on sheet one: the longer list loses a quarter. False when
 * nothing is left to move to the continuation sheets.
 */
function listFewer(listed: { measurements: number; annotations: number }): boolean {
  if (listed.measurements === 0 && listed.annotations === 0) return false;
  const key = listed.measurements >= listed.annotations ? 'measurements' : 'annotations';
  listed[key] = listed[key] <= 1 ? 0 : Math.floor(listed[key] * 0.75);
  return true;
}

/** The annotations a sheet draws: only when asked for and present. */
function sheetAnnotations(input: MapSheetInput): ReadonlyArray<Annotation> {
  return input.includeAnnotations && input.annotations ? input.annotations : [];
}

/** A badge: a short label in a disc with a halo, so it reads over relief and lines. */
function badge(page: PDFPage, label: string, cx: number, cy: number, color: SheetRgb, t: SheetTokens, f: SheetFonts): void {
  const r = label.length > 1 ? 6.2 : 5.4;
  page.drawCircle({ x: cx, y: cy, size: r + 1.2, color: pdfColor(t.halo), opacity: 0.9 });
  page.drawCircle({ x: cx, y: cy, size: r, color: pdfColor(color) });
  const w = f.sansBold.widthOfTextAtSize(label, 6.5);
  page.drawText(label, { x: cx - w / 2, y: cy - 2.3, size: 6.5, font: f.sansBold, color: pdfColor(t.panel) });
}

/** Where a measurement's letter sits: the ring's centre or the line's middle. */
function badgeAt(pts: ReadonlyArray<readonly [number, number]>, closed: boolean): [number, number] {
  const n = pts.length;
  if (closed && n >= 3) return [pts.reduce((a, p) => a + p[0], 0) / n, pts.reduce((a, p) => a + p[1], 0) / n];
  if (n >= 2) {
    const a = pts[Math.floor((n - 1) / 2)]!, b = pts[Math.ceil((n - 1) / 2)]!;
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  }
  return [pts[0]![0], pts[0]![1]];
}

/** How many listed measurements and annotations get no letter or number on the map. */
function offMapCounts(input: MapSheetInput, inner: Frame, fit: { scale: number; ox: number; oy: number }, area: Box): { measurements: number; annotations: number } {
  const up = input.sceneUpAxis ?? 'z';
  const px = (x: number): number => fit.ox + (x - area.minX) * fit.scale;
  const py = (y: number): number => fit.oy + (y - area.minY) * fit.scale;
  const inside = (x: number, y: number): boolean => x >= inner.x && x <= inner.x + inner.w && y >= inner.y && y <= inner.y + inner.h;
  let measurements = 0, annotations = 0;
  for (const m of input.measurements ?? []) {
    const pts = m.points.map((p) => { const q = annotationToMapXY({ x: p[0], y: p[1], z: p[2] }, up); return [px(q.x), py(q.y)] as [number, number]; });
    if (pts.length === 0) continue;
    const [ax, ay] = badgeAt(pts, m.closed);
    if (!inside(ax, ay)) measurements++;
  }
  for (const a of sheetAnnotations(input)) {
    const q = annotationToMapXY(a.localPosition, up);
    if (!inside(px(q.x), py(q.y))) annotations++;
  }
  return { measurements, annotations };
}

function drawMarks(
  page: PDFPage,
  input: MapSheetInput,
  t: SheetTokens,
  f: SheetFonts,
  inner: Frame,
  pageX: (x: number) => number,
  pageY: (y: number) => number,
): void {
  const up = input.sceneUpAxis ?? 'z';
  const PH = page.getHeight();
  const box = { x: inner.x, y: inner.y, w: inner.w, h: inner.h };
  const inside = (x: number, y: number): boolean => x >= inner.x && x <= inner.x + inner.w && y >= inner.y && y <= inner.y + inner.h;
  (input.measurements ?? []).forEach((m, i) => {
    const pts = m.points.map((p) => {
      const q = annotationToMapXY({ x: p[0], y: p[1], z: p[2] }, up);
      return [pageX(q.x), pageY(q.y)] as [number, number];
    });
    if (pts.length === 0) return;
    const ring = m.closed && pts.length >= 3 ? [...pts, pts[0]!] : pts;
    if (m.closed && pts.length >= 3 && pts.every(([x, y]) => inside(x, y))) {
      const d = pts.map(([x, y], k) => `${k === 0 ? 'M' : 'L'}${x.toFixed(2)} ${(PH - y).toFixed(2)}`).join(' ') + ' Z';
      page.drawSvgPath(d, { x: 0, y: PH, color: pdfColor(t.area), opacity: 0.1 });
    }
    for (const run of clipPolyline(ring, box)) {
      if (run.length < 2) continue;
      const d = run.map(([x, y], k) => `${k === 0 ? 'M' : 'L'}${x.toFixed(2)} ${(PH - y).toFixed(2)}`).join(' ');
      page.drawSvgPath(d, { x: 0, y: PH, borderColor: pdfColor(t.halo), borderWidth: t.weight.area + 1.6, borderOpacity: 0.7 });
      page.drawSvgPath(d, { x: 0, y: PH, borderColor: pdfColor(t.area), borderWidth: t.weight.area });
    }
    for (const [x, y] of pts) {
      if (inside(x, y)) page.drawRectangle({ x: x - 1.8, y: y - 1.8, width: 3.6, height: 3.6, color: pdfColor(t.panel), borderColor: pdfColor(t.area), borderWidth: 0.8 });
    }
    const [ax, ay] = badgeAt(pts, m.closed);
    if (inside(ax, ay)) badge(page, measurementLetter(i), ax, ay, t.area, t, f);
  });
  // Annotations: a coloured, numbered dot at each one on the map; the panel groups them by type.
  const anns = sheetAnnotations(input);
  anns.forEach((a, i) => {
    const q = annotationToMapXY(a.localPosition, up);
    const x = pageX(q.x), y = pageY(q.y);
    if (inside(x, y)) badge(page, String(i + 1), x, y, annotationColor(t, a.type), t, f);
  });
}
