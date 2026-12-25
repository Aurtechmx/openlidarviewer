/**
 * mapSheetPagePainter.ts: paints a map page of the Light and Dark sheets. The
 * contour map sheet and the report series draw every map page through it, so
 * both show the same relief, contours, labels, marks and page furniture.
 */
import { degrees, type PDFDocument, type PDFPage } from 'pdf-lib';
import { annotationToMapXY } from './annotationMapProjection';
import type { Annotation } from '../annotate/types';
import { contourLineKind, type ContourFeature } from '../../terrain/contour/contourFeatureModel';
import { decimalsForInterval } from '../../terrain/contour/labelPlacement';
import { placeContourLabels, type LabelBox } from '../../terrain/contourStudio/contourLabelEngine';
import { gridTicks, niceStep, tickDecimals, type Box, type Frame } from '../../terrain/contour/mapSheetLayout';
import { MAP_PAGE, type PlacedBlock } from '../../terrain/contour/mapSheetPagePlan';
import type { SheetFonts } from '../../export/sheetKit/fonts';
import { encodePng } from '../../export/sheetKit/png';
import { contourSheetRaster, rasterSizeFor, styledContourStroke, type ContourSheetRelief } from '../../export/sheetKit/contourSheetModel';
import {
  clipPolyline, coordinateTickStep, drawCoordinateTicks, drawMarker, drawPaper, pdfColor, sheetText, sheetTextWidth, type CoordTick,
} from '../../export/sheetKit/primitives';
import { drawTextHalo } from '../../export/sheetKit/textHalo';
import { SHEET_TYPE, type SheetRgb, type SheetTokens } from '../../export/sheetKit/tokens';
import type { MapSheetWords } from '../../export/localizeMapSheet';
import { annotationColor, measurementLetter } from './mapSheetStyledMarks';
import type { MapSheetInput } from './mapSheetPdf';

/** How a map window differs from the whole-extent one. */
export interface MapLook {
  /** False leaves the coordinate values off the ticks. */
  readonly gridLabels?: boolean;
  /** The footprint is given as open lines, cut at the window. */
  readonly openOutline?: boolean;
}

/** One map page: what fills its frame, and the blocks placed on it. */
export interface MapPagePaint {
  readonly page: PDFPage;
  readonly tokens: SheetTokens;
  readonly frame: Frame;
  /** Draws what the frame holds. The blocks are drawn after it, so they can state the scale it used. */
  readonly content: () => Promise<void>;
  readonly placed: readonly PlacedBlock[];
  /** Type scale of the blocks. */
  readonly k: number;
  readonly drawBlock: (id: string, page: PDFPage, x: number, yTop: number, w: number, k: number) => void;
}

/** Paint the paper, the frame with its content, and the blocks. The footer follows once the pages are counted. */
export async function paintMapPage({ page, tokens: t, frame, content, placed, k, drawBlock }: MapPagePaint): Promise<void> {
  drawPaper(page, t);
  if (!t.blankPaper) page.drawRectangle({ x: frame.x, y: frame.y, width: frame.w, height: frame.h, color: pdfColor(t.panel) });
  await content();
  page.drawRectangle({ x: frame.x, y: frame.y, width: frame.w, height: frame.h, borderColor: pdfColor(t.outline), borderWidth: t.weight.frame });
  for (const p of placed) drawBlock(p.id, page, p.panel.x, p.y, p.panel.w, k);
}

/** Clear space kept around a contour label, in label heights. */
const LABEL_GAP_HEIGHTS = 1.5;

/**
 * The relief under the contours, a step quieter than the style's own: the
 * shading's darkest tone lifted a fifth of the way to its lightest, and the
 * elevation tint at four fifths, so the contours read first. The ramp uses
 * the same, so it matches the map.
 */
export function mapReliefTokens(t: SheetTokens): SheetTokens {
  return { ...t, shadeLo: t.shadeLo + 0.2 * (t.shadeHi - t.shadeLo), tintAlpha: t.tintAlpha * 0.8 };
}

/** Page points per source unit and the page origin of the map's lower-left. */
export interface MapTransform {
  readonly area: Box;
  readonly scale: number;
  readonly ox: number;
  readonly oy: number;
}

/** True when the sheet's frame is a projected, georeferenced CRS. */
export function isGeoreferenced(input: MapSheetInput): boolean {
  const prov = input.provenance;
  return prov ? prov.crsKnown : input.crs != null && input.crs.trim() !== '' && !/not\s*georef/i.test(input.crs);
}

/** The relief, coordinate ticks, footprint, contours with their labels, marks and spot heights of one map window. */
export async function drawMapLayers(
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
  look: MapLook = {},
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
  const labelGrid = input.worldOrigin != null && look.gridLabels !== false;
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
      if (ring.length < (look.openOutline ? 2 : 3)) continue;
      let d = '';
      ring.forEach(([x, y], i) => { d += `${i === 0 ? 'M' : 'L'}${pageX(x).toFixed(2)} ${(PH - pageY(y)).toFixed(2)} `; });
      page.drawSvgPath(`${d}${look.openOutline ? '' : 'Z'}`, { x: 0, y: PH, borderColor: pdfColor(t.outline), borderWidth: t.weight.outline * 0.75, borderOpacity: 0.8 });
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
export function groupThousands(s: string): string {
  const neg = s.startsWith('-');
  const body = neg ? s.slice(1) : s;
  const [int, frac] = body.split('.');
  const grouped = int!.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${grouped}${frac !== undefined ? `.${frac}` : ''}`;
}

/** The annotations a sheet draws: only when asked for and present. */
export function sheetAnnotations(input: MapSheetInput): ReadonlyArray<Annotation> {
  return input.includeAnnotations && input.annotations ? input.annotations : [];
}

/** A badge: a short label in a disc with a halo, so it reads over relief and lines. */
export function badge(page: PDFPage, label: string, cx: number, cy: number, color: SheetRgb, t: SheetTokens, f: SheetFonts): void {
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
export function offMapCounts(input: MapSheetInput, inner: Frame, fit: { scale: number; ox: number; oy: number }, area: Box): { measurements: number; annotations: number } {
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
