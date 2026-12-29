/**
 * profileSheetStyled.ts: sheet one of the profile drawing set in the Light
 * and Dark styles.
 *
 * The drawing has the whole page. Top to bottom, on one chainage axis: a plan
 * strip along the line (when a terrain run gives a surface to draw it from),
 * the section with the ground as a cut face, the station band the ground
 * stands on, the grade, and the same section at true proportion. The headline
 * figures are marked where they are on the drawing.
 *
 * The figures and notes are worked out by profilePdf.ts and handed in, so the
 * styled sheet states exactly what the Classic sheet states. This module only
 * draws. The sheets that follow are profileSheetPages.ts's.
 */
import { rgb, setCharacterSpacing, type PDFDocument, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { encodePng } from '../../export/sheetKit/png';
import { stripSheetRaster, type SheetReliefInput } from '../../export/sheetKit/contourSheetModel';
import type { SheetFonts } from '../../export/sheetKit/fonts';
import type { TrueNorthGap } from '../../export/sheetKit/trueNorth';
import { clipPolyline, drawPaper, noteFit, pdfColor, sheetText, sheetTextRight, sheetTextWidth, wrapSheetText, wrapWithin } from '../../export/sheetKit/primitives';
import type { SheetRgb } from '../../export/sheetKit/tokens';
import type { ProfileWords } from '../../export/localizeProfile';
import type { ProfileSheetKey } from '../../i18n/deliverables/profileSheet';
import type { DeliverableStatus, ProfileDeliverable } from '../../model/deliverableFields';
import type { ContourFeatureModel } from '../../terrain/contour/contourFeatureModel';
import { PROFILE_TYPE, STEEP_PERCENT, type ProfilePalette } from './profileSheetPalette';
import { supportVerdict } from '../../export/supportVerdict';
import type { MeasurementTrust } from './measurementTrust';
import type { ProfileChartSample } from './types';
import {
  buildRoundChainageBand,
  gapBetween,
  chooseProfileScales,
  formatScaleDenominator,
  interpolateStationHeight,
  lineCrossesBox,
  verticalScaleStatement,
  type ProfileScales,
  tickDecimals,
} from './profileSheetLayout';

/** The corridor's returns, in metres along the line and metres of height. */
export interface ProfileSheetReturns {
  readonly count: number;
  readonly chainageM: ArrayLike<number>;
  readonly heightM: ArrayLike<number>;
  /** 1 where the return is classified ground, 0 otherwise. Absent when no class channel was read. */
  readonly ground?: ArrayLike<number> | null;
  /** How many returns were accepted before thinning. Equal to `count` when none were cut; absent when not recorded. */
  readonly accepted?: number;
}

/** What the plan strip is drawn from, in the terrain grid's own frame. */
interface ProfileSheetPlan {
  readonly relief: SheetReliefInput;
  /** The profile's ends in the grid frame. */
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
  /** Metres per grid unit, so the strip shares the section's chainage axis. */
  readonly unitToMetres: number;
  /** Corridor half-width, metres, drawn either side of the line. Null leaves it off. */
  readonly corridorM?: number | null;
  /** The analysed contours, drawn over the relief. */
  readonly contours?: ContourFeatureModel | null;
  /** True north at the line's midpoint, degrees from grid north, clockwise positive. Null when the CRS has no projection definition, or with a `trueNorthGap`. */
  readonly trueNorthDeg?: number | null;
  /** Why no angle is given at a point where the projection has one. */
  readonly trueNorthGap?: TrueNorthGap | null;
}

/** The returns behind one station, and the height the sampler kept for them. */
export interface ProfileStationSample {
  readonly chainageM: number;
  readonly keptM: number;
  /** Accepted heights at the station, ascending; evenly thinned when there are many. */
  readonly heightsM: ArrayLike<number>;
  /** How many returns were accepted before thinning. */
  readonly accepted: number;
  readonly percentile: number;
}

/** Inputs a styled profile sheet can draw beyond the sampled ground line. */
export interface ProfileSheetExtras {
  readonly returns?: ProfileSheetReturns | null;
  readonly plan?: ProfileSheetPlan | null;
  /** Why the returns are left out, when they are. */
  readonly returnsNote?: string | null;
  /** Where the line meets an index contour on the ground: chainage and the contour's height, in the samples' frame. */
  readonly indexCrossings?: ReadonlyArray<{ readonly chainage: number; readonly height: number }> | null;
  /** What the terrain grid rests on along the line, as spans of its length. */
  readonly support?: ReadonlyArray<{ readonly from: number; readonly to: number; readonly support: 'measured' | 'filled' | 'gap' | 'outside'; readonly partial: boolean }> | null;
  /** One station's returns, when its sampled height could be reproduced from them. */
  readonly station?: ProfileStationSample | null;
}

/** A headline figure: its value as printed, without a unit. */
interface ProfileFigures {
  readonly length: string;
  readonly relief: string;
  readonly endpoint: string;
  readonly steepest: string;
}

/** Everything the styled sheet one is drawn from. Worked out by profilePdf.ts. */
interface StyledProfileSheet {
  readonly doc: PDFDocument;
  readonly tokens: ProfilePalette;
  readonly fonts: SheetFonts;
  /** The export language and number style. Text in this record is already in them. */
  readonly words: ProfileWords;
  /** The user's own words, printed as typed. */
  readonly deliverable: ProfileDeliverable;
  readonly logo: PDFImage | null;
  /** The paper's name, for the print statement. */
  readonly paper: string;
  /** Collects a line for each typed field this sheet shortened to fit. */
  readonly fitNotes?: string[];
  readonly title: string;
  readonly project: string;
  readonly subtitle: string;
  /** The suitability note, printed in the header and on every footer. */
  readonly suitability: string;
  /** The panel's support grade and caption, printed at the head of the sheet. Null when the measurement is not graded. */
  readonly support: Pick<MeasurementTrust, 'grade' | 'caption'> | null;
  /** Stations, ascending chainage, metres; height null over a gap. */
  readonly stations: ReadonlyArray<{ readonly chainage: number; readonly elevation: number | null }>;
  readonly lengthM: number;
  readonly minM: number | null;
  readonly maxM: number | null;
  /** Display units per metre and the unit's name. */
  readonly k: number;
  readonly unit: string;
  /** "Elevation" only over an orthometric datum; "Height" otherwise. */
  readonly heightWord: string;
  readonly requestedExaggeration: number | null;
  /**
   * The print scales as Classic states them, from the drawn scales: "Horizontal
   * 1:N · Vertical 1:N", or that the units are unknown. Null leaves the line out.
   */
  readonly scaleRatios?: ((horizontal: number, vertical: number) => string) | null;
  /** False when the ground unit is unverified: figures are in source units, not metres. */
  readonly unitsVerified?: boolean;
  readonly formatStation: (chainageM: number) => string;
  readonly figures: ProfileFigures;
  /** The steepest grade over the base length, where it is. */
  readonly steepest: { readonly fromChainage: number; readonly toChainage: number } | null;
  /** CRS, coverage and the like, one short sentence each, after the notes. The count of the returns drawn is added to them. */
  readonly facts: readonly string[];
  /** The sheet's notes, every one of them, in order. */
  readonly notes: readonly string[];
  readonly groundLineLabel: string;
  /** Accepted returns per metre (per source unit when the unit is unverified) at each station, when recorded. */
  readonly countsPerStation: ReadonlyArray<number | null>;
  /** Why the plan strip is missing, printed in its place. Null when it is drawn. */
  readonly planMissingNote: string | null;
  readonly extras: ProfileSheetExtras | null;
}

// The sheet kit parts profilePdf.ts's styled build uses, reached through this module.
export type { SheetStyle } from '../../export/sheetKit/tokens';
export { embedSheetFonts } from '../../export/sheetKit/fonts';
export { profilePalette } from './profileSheetPalette';

/** The height the sheet's lower half is laid out on, points. */
const A3_H = 841.89;
/** Left and right page margins. The drawing's frame runs from one to the other. */
const M = 48;
/** Where the title starts when a logo stands to its left. */
const LOGO_TITLE_X = 124;
/** Gap from the frame's edge to a figure set inside it, and from that figure to the drawn line. */
const EDGE_GAP = 4;
const LINE_GAP = 8;
/** The band: a row's figures sit this far below the row's name, and rows are this far apart. */
const BAND_NAME_DROP = 13;
const BAND_PITCH = 25;
const GRADE_BASE_M = 10;
/** Points a portrait page raises the band, grade and true shape to give the notes and title block more height. */
const PORTRAIT_NOTES_LIFT = 150;
/** Line pitch of the key when it wraps. */
const KEY_STEP = 13;
/** Most ticks one axis draws. */
const MAX_TICKS = 40;

/** Horizontal print scales of the styled sheet: finer steps than Classic's, and smaller ones for a short line, so the section fills the width. */
const SHEET_SCALES = [5, 10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 300, 400, 500, 600, 750] as const;

interface Pen {
  readonly page: PDFPage;
  readonly f: SheetFonts;
  readonly t: ProfilePalette;
  readonly w: ProfileWords;
}
interface Box { x0: number; y0: number; x1: number; y1: number }

function text(p: Pen, s: string, x: number, y: number, size: number, o: { color?: SheetRgb; font?: PDFFont; align?: 'left' | 'right' | 'mid' } = {}): void {
  const font = o.font ?? p.f.sans, color = o.color ?? p.t.ink;
  if (o.align === 'right') sheetTextRight(p.page, s, x, y, { font, size, color }, p.f);
  else sheetText(p.page, s, o.align === 'mid' ? x - sheetTextWidth(s, font, size, p.f) / 2 : x, y, { font, size, color }, p.f);
}
const line = (p: Pen, x0: number, y0: number, x1: number, y1: number, color: SheetRgb, thickness = 0.7, dash?: number[]): void => {
  p.page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness, color: pdfColor(color), ...(dash ? { dashArray: dash } : {}) });
};
const path = (pts: ReadonlyArray<readonly [number, number]>, PH: number): string =>
  pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${(PH - y).toFixed(2)}`).join(' ');

/** `s` with runs of white space as one space, as wrapping prints it. */
const oneSpace = (s: string): string => s.trim().replace(/\s+/g, ' ');

/** The longest start of `s` that fits `w`, with a mark when it is cut. */
export function fitLine(s: string, font: PDFFont, size: number, w: number, f: SheetFonts): string {
  if (sheetTextWidth(s, font, size, f) <= w) return s;
  const chars = [...s];
  while (chars.length > 1 && sheetTextWidth(`${chars.join('')}...`, font, size, f) > w) chars.pop();
  return `${chars.join('')}...`;
}

/** The largest size up to `max`, and not below the set's floor, at which `s` fits `w`. */
function fitSize(s: string, font: PDFFont, max: number, w: number, f: SheetFonts): number {
  let size = max;
  while (size > PROFILE_TYPE.small && sheetTextWidth(s, font, size, f) > w) size -= 0.25;
  return Math.max(size, PROFILE_TYPE.small);
}

/** A large heading set slightly tight. */
export function drawDisplay(page: PDFPage, s: string, x: number, y: number, size: number, f: SheetFonts, color: SheetRgb): void {
  page.pushOperators(setCharacterSpacing(-size * 0.02));
  sheetText(page, s, x, y, { font: f.sansBold, size, color }, f);
  page.pushOperators(setCharacterSpacing(0));
}

/** Draw sheet one. The page footer is stamped by the caller once the page count is known. */
export async function drawStyledProfileSheet(page: PDFPage, s: StyledProfileSheet): Promise<void> {
  const t = s.tokens, f = s.fonts, p: Pen = { page, f, t, w: s.words }, T = PROFILE_TYPE, W = s.words;
  drawPaper(page, t);
  const PW = page.getWidth(), PH = page.getHeight();
  // A portrait page sets the project under the title, and gives the notes and title block more height.
  const portrait = PH > PW;
  // The frame spans the page between its margins; the title lines up with it unless a logo stands to its left.
  const FL = M, FR = PW - M, FW = FR - FL;
  const HX = s.logo ? LOGO_TITLE_X : M;
  const top = (v: number): number => PH - v;
  // Everything from the section's foot down is placed from the bottom edge, so the section takes up a paper's extra or missing height.
  const lift = portrait ? PORTRAIT_NOTES_LIFT : 0;
  const low = (v: number): number => A3_H - v + lift;
  const notesBot = A3_H - 812;
  const hasPlan = s.extras?.plan != null;

  // ── header ───────────────────────────────────────────────────────────────
  const TW = portrait ? Math.min(400, PW - M - HX - 270) : 400;
  let tsz: number = T.title;
  while (tsz > 24 && sheetTextWidth(s.title, f.sansBold, tsz, f) > TW) tsz -= 1;
  // A name too long for one line takes two, set smaller.
  let title = [s.title];
  if (sheetTextWidth(s.title, f.sansBold, tsz, f) > TW) {
    tsz = 19;
    title = wrapSheetText(s.title, f.sansBold, tsz, TW, f);
    if (title.length > 2) title = [title[0]!, title.slice(1).join(' ')];
    title = title.map((ln) => fitLine(ln, f.sansBold, tsz, TW, f));
    if (title.join(' ') !== oneSpace(s.title)) noteFit(s.fitNotes, 'Title', title.join(' '));
  }
  title.forEach((ln, i) => drawDisplay(page, ln, s.logo ? HX - 2 : HX, top(title.length > 1 ? 46 + i * 23 : 66), tsz, f, t.ink));
  if (s.logo) drawLogo(page, s.logo, M - 12, top(74), LOGO_TITLE_X - M - 8, 50, t);
  if (s.deliverable.company) {
    const company = fitLine(s.deliverable.company, f.sansBold, T.label, Math.min(560, PW - M - HX - 330), f);
    if (company !== s.deliverable.company) noteFit(s.fitNotes, 'Company', company);
    text(p, company, HX, top(22), T.label, { font: f.sansBold, color: t.dim });
  }
  // A graded profile states its support grade over the status, which then sits a little lower.
  const drop = drawSupport(p, s, top, HX) ? 6 : 0;
  const suit = wrapSheetText(s.suitability, f.sans, T.label, 240, f);
  text(p, W.say(STATUS_KEY[s.deliverable.status ?? 'preliminary']), PW - M, top(44 + drop), T.value, { font: f.sansBold, align: 'right' });
  suit.slice(0, 2).forEach((ln, i) => text(p, ln, PW - M, top(60 + drop + i * 13), T.label, { color: t.dim, align: 'right' }));
  // Landscape: project and subtitle beside the title. Portrait: under it, across the page.
  const hx = portrait ? HX : HX + Math.max(...title.map((ln) => sheetTextWidth(ln, f.sansBold, tsz, f))) + 28;
  const hw = portrait ? PW - M - HX : PW - M - 262 - hx;
  const hy = portrait ? 46 : 0;
  let psz: number = T.value;
  while (psz > T.small && sheetTextWidth(s.project, f.sansBold, psz, f) > hw) psz -= 0.5;
  const project = fitLine(s.project, f.sansBold, psz, hw, f);
  if (project !== s.project) noteFit(s.fitNotes, 'Project', project);
  text(p, project, hx, top(49 + hy), psz, { font: f.sansBold });
  // A long subtitle takes two lines, a little smaller.
  if (sheetTextWidth(s.subtitle, f.sans, T.body, f) <= hw) text(p, s.subtitle, hx, top(66 + hy), T.body, { color: t.dim });
  else {
    const [one = '', ...rest] = wrapWithin(s.subtitle, f.sans, T.label, hw, f);
    const two = [one, rest.join(' ')].map((ln) => fitLine(ln, f.sans, T.label, hw, f));
    if (two.join(' ') !== oneSpace(s.subtitle)) noteFit(s.fitNotes, 'Subtitle', two.join(' '));
    two.forEach((ln, i) => text(p, ln, hx, top(64 + hy + i * 13), T.label, { color: t.dim }));
  }

  // ── scales ───────────────────────────────────────────────────────────────
  // Page tops, points from the top edge.
  const planTop = 90 + hy, planH = hasPlan ? 104 : 14;
  // Over the section's frame: the height axis's unit at its left end, then the key, and the relief at the right end.
  const unitLabel = `${shortHeight(s)}, ${s.unit}`;
  const keyX = FL + sheetTextWidth(unitLabel, f.sans, T.small, f) + 24;
  const covered = s.stations.filter((st) => st.elevation != null) as Array<{ chainage: number; elevation: number }>;
  const reliefWords = W.say('relief', { u_unit: s.unit });
  const reliefSize = fitSize(s.figures.relief, f.sansBold, T.lead, FW / 4, f);
  const reliefW = covered.length > 1 ? sheetTextWidth(s.figures.relief, f.sansBold, reliefSize, f) + 6 + sheetTextWidth(reliefWords, f.sans, T.small, f) : 0;
  const keyMax = FR - (reliefW > 0 ? reliefW + 20 : 0);
  // The key wraps when it would reach the relief; each further line of it moves the section down a line.
  const keyLines = drawKey(p, s, keyX, 0, keyMax, false);
  const bandH = 4 * BAND_PITCH + 6;
  const secTop = planTop + planH + 52 + (keyLines - 1) * KEY_STEP, baseBot = 626, secBot = baseBot - bandH;
  const sectionBottom = low(secBot), sectionTop = top(secTop), sectionH = sectionTop - sectionBottom;
  const len = s.lengthM;
  // The same guard as the Classic sheet: a corrupt sample can make the length or
  // the relief non-finite, and nothing below may loop or scale on one.
  const drawable = Number.isFinite(len) && len > 0 && s.minM != null && s.maxM != null
    && Number.isFinite(s.minM) && Number.isFinite(s.maxM);
  // The line is drawn at a standard scale and centred in the frame, with a column kept free at each end for the
  // elevation and grade figures on the left and the relief dimension on the right. The column is as wide as the
  // widest figure the chosen scales print, so the scale is chosen again when a wider column narrows the line.
  const gradeLim = gradeAxisLimit(s.stations, len);
  const gradeLabels = gradeLim == null ? [] : [`+${gradeLim.toFixed(0)}`, '0', (-gradeLim).toFixed(0)];
  const columnFor = (sc: ProfileScales, step: number): number => Math.max(
    ...elevationTicks(sc, step, s.k, sectionBottom, sectionH).map((q) => sheetTextWidth(W.num(q.label), f.sans, T.label, f)),
    ...gradeLabels.map((q) => sheetTextWidth(q, f.sans, T.small, f)),
    14,
  );
  let reserve = EDGE_GAP + LINE_GAP + 24;
  let scales: ProfileScales | null = null;
  for (let pass = 0; drawable && pass < 4; pass++) {
    scales = chooseProfileScales({ lengthM: len, minM: s.minM!, maxM: s.maxM!, plotWpt: FW - 2 * reserve, plotHpt: sectionH, k: s.k, requestedExaggeration: s.requestedExaggeration, denominators: SHEET_SCALES });
    const need = EDGE_GAP + columnFor(scales, scales.tickStep * 10) + LINE_GAP;
    if (need <= reserve) break;
    reserve = need;
  }
  const drawW = scales?.drawnWpt ?? FW - 2 * reserve;
  const X0 = FL + (FW - drawW) / 2;
  const X1 = X0 + drawW;
  const mapX = (c: number): number => X0 + (len > 0 ? (c / len) * drawW : 0);
  const mapY = (h: number): number =>
    scales ? sectionBottom + ((h - scales.axisLoM) / (scales.axisHiM - scales.axisLoM)) * sectionH : sectionBottom;

  // ── plan strip ───────────────────────────────────────────────────────────
  if (hasPlan && len > 0 && scales) {
    await drawPlanStrip(page, s, { x: FL, y: top(planTop + planH), w: FW, h: planH }, { x0: X0, x1: X1 }, len,
      s.unitsVerified === false ? null : `1:${W.num(formatScaleDenominator(scales.horizontal))}`);
  } else {
    text(p, W.say('plan'), FL, top(planTop + 10), T.label, { font: f.sansBold });
    if (s.planMissingNote) text(p, s.planMissingNote, FL + sheetTextWidth(W.say('plan'), f.sansBold, T.label, f) + 12, top(planTop + 10), T.label, { color: t.dim });
  }

  if (!scales) {
    text(p, W.say('noLine'), FL, (sectionTop + sectionBottom) / 2, T.head, { color: t.dim });
    drawNotes(p, s, low(748), notesBot, PW, portrait);
    return;
  }

  // ── scale statement and key ──────────────────────────────────────────────
  // The ratios a reader scales off the paper, then the stretch and the print size, as Classic states them.
  const ratios = s.scaleRatios ? s.scaleRatios(scales.horizontal, scales.vertical) : null;
  const stretch = [ratios, W.translate(verticalScaleStatement(scales.exaggeration)), W.say('printAt', { u_paper: s.paper })].filter(Boolean).join('  ·  ');
  text(p, stretch, FL, sectionTop + 27 + (keyLines - 1) * KEY_STEP, T.label, { font: f.sansBold });
  drawKey(p, s, keyX, sectionTop + 10, keyMax);
  // The unit of the height axis, over its figures.
  text(p, unitLabel, FL, sectionTop + 10, T.small, { color: t.dim });

  // ── section ──────────────────────────────────────────────────────────────
  // Each grid line runs across the frame with its figure just inside the left edge, on a paper patch in the
  // column kept free of the ground and the line. The step is the finest round one at which no two figures touch.
  const colW = reserve - EDGE_GAP - LINE_GAP;
  const ticks = elevationTickStep(scales, s.k, sectionBottom, sectionH, sectionTop, f);
  for (const q of ticks) {
    line(p, FL, q.y, FR, q.y, t.rule, 0.5);
    const label = W.num(q.label), w = sheetTextWidth(label, f.sans, T.label, f);
    page.drawRectangle({ x: FL + EDGE_GAP + colW - w - 2, y: q.y - 5.6, width: w + 4, height: 11, color: pdfColor(t.paper) });
    text(p, label, FL + EDGE_GAP + colW, q.y - 3.6, T.label, { color: t.dim, align: 'right' });
  }
  const rets = s.extras?.returns;
  let facts = s.facts;
  if (rets) {
    const shown = rets.count > 0 ? await drawReturns(page, s, rets, { x: X0, y: sectionBottom, w: drawW, h: sectionH }, mapX, mapY) : 0;
    const n = shown.toLocaleString('en-US'), m = (rets.count - shown).toLocaleString('en-US');
    facts = [...facts, shown === rets.count ? W.say('factReturns', { n }) : W.say('factReturnsOutside', { n, m })];
  }
  const runs: Array<Array<[number, number]>> = [];
  let cur: Array<[number, number]> = [];
  for (const st of s.stations) {
    if (st.elevation == null) { if (cur.length) runs.push(cur); cur = []; continue; }
    cur.push([mapX(st.chainage), mapY(st.elevation)]);
  }
  if (cur.length) runs.push(cur);
  // The ground, cut along the line and standing on the station band.
  page.drawRectangle({ x: FL, y: low(baseBot), width: FW, height: sectionBottom - low(baseBot), color: pdfColor(t.base) });
  for (const run of runs) {
    if (run.length < 2) continue;
    const d = `${path([[run[0]![0], sectionBottom], ...run, [run[run.length - 1]![0], sectionBottom]], PH)} Z`;
    page.drawSvgPath(d, { x: 0, y: PH, color: pdfColor(t.earth) });
  }
  // The end-to-end grade, from the first covered station to the last. Across a gap it is only on the technical notes, with the gap stated.
  const first = covered[0], last = covered[covered.length - 1];
  if (first && last && last.chainage > first.chainage && !gapIn(s, first.chainage, last.chainage)) {
    line(p, mapX(first.chainage), mapY(first.elevation), mapX(last.chainage), mapY(last.elevation), t.dim, 0.9, [2, 4]);
  }
  // Gaps: a dashed link across each one, so the break is visible and stated.
  for (let i = 1; i < runs.length; i++) {
    const a = runs[i - 1]![runs[i - 1]!.length - 1]!, b = runs[i]![0]!;
    line(p, a[0], a[1], b[0], b[1], t.surface, 1, [3, 3]);
  }
  for (const run of runs) if (run.length > 1) page.drawSvgPath(path(run, PH), { x: 0, y: PH, borderColor: pdfColor(t.surface), borderWidth: 2 });
  // The steepest reach, over the line.
  const st0 = s.steepest;
  if (st0 && s.maxM! > s.minM!) {
    const reach = reachOf(s.stations, st0.fromChainage, st0.toChainage).map((q): [number, number] => [mapX(q[0]), mapY(q[1])]);
    if (reach.length > 1) {
      page.drawSvgPath(path(reach, PH), { x: 0, y: PH, borderColor: pdfColor(t.surface), borderWidth: 7.5 });
      page.drawSvgPath(path(reach, PH), { x: 0, y: PH, borderColor: pdfColor(t.hot), borderWidth: 5 });
    }
  }
  // Where an index contour crosses the line, at the contour's height.
  for (const c of s.extras?.indexCrossings ?? []) {
    if (c.height < scales.axisLoM || c.height > scales.axisHiM) continue;
    drawDiamond(p, mapX(c.chainage), mapY(c.height));
  }
  drawCallouts(p, s, { X0, X1, sectionTop, sectionBottom, mapX, mapY, covered });
  // A and B on the section when there is no plan to carry them.
  if (!hasPlan) for (const [x, n] of [[X0, 'A'], [X1, 'B']] as const) drawEnd(p, n, x, sectionTop - 14, 10);

  // ── what the terrain grid rests on, along the foot of the section ────────
  const spans = s.extras?.support ?? [];
  if (spans.length > 0) {
    const y = sectionBottom + 1, h = 5;
    page.drawRectangle({ x: X0, y, width: drawW, height: h, color: pdfColor(t.paper) });
    for (const sp of spans) {
      const x0 = X0 + sp.from * drawW, x1 = X0 + sp.to * drawW;
      if (sp.support === 'measured') page.drawRectangle({ x: x0, y, width: x1 - x0, height: h, color: pdfColor(t.solid) });
      else if (sp.support === 'filled') for (let x = x0; x < x1; x += 4) line(p, x, y, Math.min(x + h, x1), y + Math.min(h, x1 - x), t.ink, 0.8);
      if (sp.from > 0) line(p, x0, y, x0, y + h, t.ink, 0.5);
    }
    line(p, X0, y + h, X1, y + h, t.ink, 0.5);
  }

  // ── relief, as a dimension ───────────────────────────────────────────────
  // The dimension in the free column past the line's end; its figure over the frame's right end, clear of the line.
  if (covered.length > 1) {
    const hi = mapY(s.maxM!), lo = mapY(s.minM!), x = X1 + Math.min(16, (FR - X1) / 2);
    line(p, x, lo, x, hi, t.ink, 0.9);
    for (const y of [lo, hi]) line(p, x - 5, y, x + 5, y, t.ink, 0.9);
    text(p, reliefWords, FR, sectionTop + 10, T.small, { color: t.dim, align: 'right' });
    text(p, s.figures.relief, FR - sheetTextWidth(reliefWords, f.sans, T.small, f) - 6, sectionTop + 10, reliefSize, { font: f.sansBold, align: 'right' });
  }

  // ── station band, on the ground's base ───────────────────────────────────
  const rows = [0, 1, 2, 3].map((r) => sectionBottom - (r + 1) * BAND_PITCH);
  drawBand(p, s, { FL, FR, X0, X1, drawW, len, mapX, rows, tick: sectionBottom });

  // ── grade chart ──────────────────────────────────────────────────────────
  const gradeKey = s.unitsVerified === false ? 'gradeOverUnits' : s.unit.endsWith('ft') ? 'gradeOverFt' : 'gradeOverM';
  drawGrade(p, s, { FL, FR, X0, X1, colRight: FL + EDGE_GAP + colW, len, mapX, y0: low(688), y1: low(650), label: W.say(gradeKey, { n: GRADE_BASE_M }) });

  // ── true proportion ──────────────────────────────────────────────────────
  drawTrueShape(p, s, runs, { FL, X0, drawW, len, top: low(708), bottom: low(738), exaggeration: scales.exaggeration, mapY, PW });

  drawNotes(p, { ...s, facts }, low(748), lift > 0 ? notesBot : low(812), PW, portrait);
}

/** The support grade and its caption at the head of the sheet, set on a solid plate when it is red. False when there is none. */
function drawSupport(p: Pen, s: StyledProfileSheet, top: (v: number) => number, HX: number): boolean {
  const verdict = supportVerdict({ trust: s.support });
  if (verdict === null) return false;
  const { f, t } = p, size = PROFILE_TYPE.label, right = p.page.getWidth() - M, red = s.support?.grade === 'red';
  const lines = wrapSheetText(p.w.say('supportHead', { t_v: verdict }), f.sansBold, size, Math.min(430, right - HX - 360), f);
  const base = lines.length > 1 ? 22 : 30;
  if (red) {
    const w = Math.max(...lines.map((ln) => sheetTextWidth(ln, f.sansBold, size, f)));
    const foot = base + (lines.length - 1) * 13 + 3.5;
    p.page.drawRectangle({ x: right - w - 5, y: top(foot), width: w + 10, height: foot - base + 10, color: pdfColor(t.warn) });
  }
  lines.forEach((ln, i) => text(p, ln, right, top(base + i * 13), size, { font: f.sansBold, color: red ? t.paper : s.support?.grade === 'green' ? t.ink : t.warn, align: 'right' }));
  return true;
}

/** The catalog row of each status. */
export const STATUS_KEY: Readonly<Record<DeliverableStatus, ProfileSheetKey>> = { preliminary: 'preliminary', review: 'forReview', issued: 'issued' };

/** The height word without its bracketed reference, in the export language. */
function shortHeight(s: StyledProfileSheet): string {
  return s.words.translate(s.heightWord.replace(/ \(.*\)$/, ''));
}

/** The user's logo scaled to fit a box, keeping its shape, against the box's left edge. On dark paper it stands on a white plate, so a dark logo still reads. */
export function drawLogo(page: PDFPage, img: PDFImage, x: number, y: number, w: number, h: number, t: ProfilePalette): void {
  const dark = t.style === 'dark', pad = dark ? 4 : 0;
  const k = Math.min((w - 2 * pad) / img.width, (h - 2 * pad) / img.height);
  if (!(k > 0) || !Number.isFinite(k)) return;
  const iw = img.width * k, ih = img.height * k, by = y + (h - ih) / 2;
  if (dark) page.drawRectangle({ x, y: by - pad, width: iw + 2 * pad, height: ih + 2 * pad, color: rgb(1, 1, 1) });
  page.drawImage(img, { x: x + pad, y: by, width: iw, height: ih });
}

/** The sampled line between two chainages, ends interpolated; empty when a gap is in the way. */
function reachOf(stations: StyledProfileSheet['stations'], from: number, to: number): Array<[number, number]> {
  const pts = stations.map((s) => ({ chainage: s.chainage, height: s.elevation }));
  const out: Array<[number, number]> = [];
  const a = interpolateStationHeight(pts, from), b = interpolateStationHeight(pts, to);
  if (a == null || b == null) return [];
  out.push([from, a]);
  for (const s of stations) {
    if (!(s.chainage > from && s.chainage < to)) continue;
    if (s.elevation == null) return [];
    out.push([s.chainage, s.elevation]);
  }
  out.push([to, b]);
  return out;
}

/** A numbered dot on the line. */
function drawMarkDot(p: Pen, x: number, y: number, n: string, r: number): void {
  p.page.drawCircle({ x, y, size: r, color: pdfColor(p.t.paper), borderColor: pdfColor(p.t.ink), borderWidth: 1.1 });
  text(p, n, x, y - r * 0.5, Math.max(r * 1.4, PROFILE_TYPE.small), { font: p.f.sansBold, align: 'mid' });
}

/** The badge at one end of the line. */
function drawEnd(p: Pen, label: string, x: number, y: number, r: number): void {
  p.page.drawCircle({ x, y, size: r, color: pdfColor(p.t.ink) });
  text(p, label, x, y - r * 0.42, r * 1.17, { font: p.f.sansBold, color: p.t.paper, align: 'mid' });
}

function drawDiamond(p: Pen, x: number, y: number, r = 4): void {
  p.page.drawSvgPath(`M0 ${-r} L${r} 0 L0 ${r} L${-r} 0 Z`, { x, y, color: pdfColor(p.t.paper), borderColor: pdfColor(p.t.ink), borderWidth: 1.1 });
}

/**
 * What the marks mean, over the section: only the ones that are drawn. An item
 * that would pass `maxX` starts a line above. Returns the lines used; with
 * `draw` false it only counts them.
 */
function drawKey(p: Pen, s: StyledProfileSheet, x0: number, y0: number, maxX: number, draw = true): number {
  const { f, t } = p, size = PROFILE_TYPE.small;
  let x = x0, y = y0, mid = y + 3.2, lines = 1;
  const item = (w: number, label: string, mark: (x: number) => void): void => {
    const need = (w > 0 ? w + 6 : 0) + sheetTextWidth(label, f.sans, size, f);
    if (x > x0 && x + need > maxX) { x = x0; y += KEY_STEP; mid = y + 3.2; lines++; }
    if (draw) {
      mark(x);
      text(p, label, x + (w > 0 ? w + 6 : 0), y, size, { color: t.dim });
    }
    x += need + 20;
  };
  item(20, s.groundLineLabel, (a) => line(p, a, mid, a + 20, mid, t.surface, 2));
  if (s.stations.some((st) => st.elevation == null)) item(20, p.w.say('keyGap'), (a) => line(p, a, mid, a + 20, mid, t.surface, 1, [3, 3]));
  const dot = (c: SheetRgb) => (a: number): void => { p.page.drawCircle({ x: a + 4, y: mid, size: 2.6, color: pdfColor(c) }); };
  if (s.extras?.returns?.ground) {
    item(8, p.w.say('keyGround'), dot(t.groundDot));
    item(8, p.w.say('keyOther'), dot(t.otherDot));
  } else if (s.extras?.returns) item(8, p.w.say('keyCorridor'), dot(t.otherDot));
  if ((s.extras?.indexCrossings?.length ?? 0) > 0) item(9, p.w.say('keyCrossing'), (a) => drawDiamond(p, a + 4.5, mid, 3.6));
  if ((s.deliverable.marks?.length ?? 0) > 0) item(12, p.w.say('keyMarked'), (a) => drawMarkDot(p, a + 5, mid, '1', 5));
  // What the terrain grid rests on, the strip along the section's foot: its swatch and name, then what the swatch shows.
  const spans = s.extras?.support ?? [];
  if (spans.length > 0) {
    item(16, p.w.say('support'), (a) => {
      p.page.drawRectangle({ x: a, y: mid - 2.5, width: 8, height: 5, color: pdfColor(t.solid) });
      for (let x = a + 8; x < a + 16; x += 4) line(p, x, mid - 2.5, Math.min(x + 5, a + 16), mid - 2.5 + Math.min(5, a + 16 - x), t.ink, 0.8);
    });
    x -= 14;
    item(0, p.w.say(spans.some((q) => q.partial) ? 'supportPartial' : 'supportKey'), () => {});
  }
  return lines;
}

interface Frame {
  X0: number; X1: number; sectionTop: number; sectionBottom: number;
  mapX: (c: number) => number; mapY: (h: number) => number;
  covered: ReadonlyArray<{ chainage: number; elevation: number }>;
}

/** The figures, marked where they are. Each label takes the first place clear of the line and of the labels before it. */
function drawCallouts(p: Pen, s: StyledProfileSheet, g: Frame): void {
  const { f, t } = p, T = PROFILE_TYPE;
  // A level line has no high, low or steep place to mark.
  if (g.covered.length < 2 || !(s.maxM! > s.minM!)) return;
  const poly = s.stations.map((st) => (st.elevation == null ? null : { x: g.mapX(st.chainage), y: g.mapY(st.elevation) }));
  const taken: Box[] = [];
  const hits = (a: Box, b: Box): boolean => a.x0 < b.x1 + 4 && b.x0 < a.x1 + 4 && a.y0 < b.y1 + 2 && b.y0 < a.y1 + 2;
  const leaders: Array<[{ x: number; y: number }, { x: number; y: number }]> = [];
  /** The leader from a point on the line to the nearest edge of a label. */
  const leaderTo = (x: number, y: number, b: Box): [{ x: number; y: number }, { x: number; y: number }] => {
    const up = b.y0 > y;
    return [{ x, y: y + (up ? 4 : -4) }, { x: Math.min(Math.max(x, b.x0 + 4), b.x1 - 4), y: up ? b.y0 - 3 : b.y1 + 1 }];
  };
  const place = (w: number, h: number, at: ReadonlyArray<readonly [number, number]>, above: boolean, anchor?: readonly [number, number]): Box | null => {
    for (const [x, y] of at) {
      const b: Box = { x0: x, y0: y, x1: x + w, y1: y + h };
      if (b.x0 < g.X0 + 4 || b.x1 > g.X1 - 4 || b.y0 < g.sectionBottom + 3 || b.y1 > g.sectionTop - 2) continue;
      if (lineCrossesBox(poly, b, 4) || taken.some((q) => hits(b, q))) continue;
      // A label on the air side stays above the ground at every place it covers, and the other way round.
      const ok = poly.every((q) => q == null || q.x < b.x0 - 2 || q.x > b.x1 + 2 || (above ? q.y < b.y0 : q.y > b.y1));
      if (!ok) continue;
      if (leaders.some((l) => lineCrossesBox(l, b, 3))) continue;
      if (anchor) {
        const l = leaderTo(anchor[0], anchor[1], b);
        if (taken.some((q) => lineCrossesBox(l, q, 3))) continue;
        leaders.push(l);
      }
      taken.push(b);
      return b;
    }
    return null;
  };
  /** Places around (x, y), nearest first, on one side of the line. */
  const around = (x: number, y: number, w: number, h: number, up: boolean): Array<[number, number]> => {
    const out: Array<[number, number, number]> = [];
    for (let dy = 10; dy <= 260; dy += 8) for (let dx = -300; dx <= 300; dx += 12) out.push([x + dx - w / 2, up ? y + dy : y - dy - h, Math.hypot(dx * 0.8, dy)]);
    return out.sort((a, b) => a[2] - b[2]).map(([a, b]) => [a, b]);
  };
  const plate = (b: Box): void => {
    p.page.drawRectangle({ x: b.x0 - 3, y: b.y0 - 2, width: b.x1 - b.x0 + 6, height: b.y1 - b.y0 + 2, color: pdfColor(t.paper), opacity: 0.86 });
  };
  const W = (q: string, font: PDFFont, size: number): number => sheetTextWidth(q, font, size, f);
  const fmt = (m: number): string => `${p.w.num((m * s.k).toFixed(2))} ${s.unit}`;

  const hi = g.covered.reduce((a, b) => (b.elevation > a.elevation ? b : a)), lo = g.covered.reduce((a, b) => (b.elevation < a.elevation ? b : a));
  const drawLeader = (x: number, y: number, b: Box): void => { const [m, n] = leaderTo(x, y, b); line(p, m.x, m.y, n.x, n.y, t.ink, 0.8); };
  const extreme = (q: { chainage: number; elevation: number }, key: 'highestAt' | 'lowestAt', up: boolean): void => {
    const label = p.w.say(key, { v: fmt(q.elevation), u_s: s.formatStation(q.chainage) });
    const w = W(label, f.sansBold, T.figure), x = g.mapX(q.chainage), y = g.mapY(q.elevation);
    const b = place(w, T.figure, around(x, y, w, T.figure, up), up, [x, y]) ?? place(w, T.figure, around(x, y, w, T.figure, !up), !up, [x, y]);
    if (!b) return;
    const onAir = b.y0 > y;
    if (onAir) plate(b);
    drawLeader(x, y, b);
    text(p, label, b.x0, b.y0 + 2, T.figure, { font: f.sansBold });
  };
  extreme(lo, 'lowestAt', false);
  if (s.steepest && s.figures.steepest !== '-') {
    const c = (s.steepest.fromChainage + s.steepest.toChainage) / 2;
    const h = interpolateStationHeight(s.stations.map((st) => ({ chainage: st.chainage, height: st.elevation })), c);
    if (h != null) {
      const over = ((s.steepest.toChainage - s.steepest.fromChainage) * s.k).toFixed(2).replace(/\.?0+$/, '');
      const base = `${p.w.num(over)} ${s.unit}`;
      const l1 = p.w.say('steepestOver', { b: base, g: s.figures.steepest });
      const l2 = p.w.say('range', { u_a: s.formatStation(s.steepest.fromChainage), u_b: s.formatStation(s.steepest.toChainage) });
      const w = Math.max(W(l1, f.sansBold, T.head), W(l2, f.sans, T.label)), x = g.mapX(c), y = g.mapY(h);
      const b = place(w, 32, around(x, y + 24, w, 32, true), true, [x, y]) ?? place(w, 32, around(x, y - 8, w, 32, false), false, [x, y]);
      if (b) {
        const up = b.y0 > y;
        if (up) plate(b);
        drawLeader(x, y, b);
        text(p, l1, b.x0, b.y0 + 18, T.head, { font: f.sansBold });
        text(p, l2, b.x0, b.y0 + 3, T.label, { color: t.dim });
      }
    }
  }
  extreme(hi, 'highestAt', true);
  // The user's marked points: a numbered dot on the line, and its words where they fit. All are listed on the method sheet.
  (s.deliverable.marks ?? []).forEach((mk, i) => {
    const h = interpolateStationHeight(s.stations.map((st) => ({ chainage: st.chainage, height: st.elevation })), mk.chainage);
    if (h == null || mk.chainage > s.lengthM) return;
    const x = g.mapX(mk.chainage), y = g.mapY(h), w = W(mk.text, f.sansBold, T.label);
    const spots = [...around(x, y + 10, w, T.label, true)];
    const b = place(w, T.label, spots, true, [x, y + 6]) ?? place(w, T.label, around(x, y - 10, w, T.label, false), false, [x, y - 6]);
    if (b) {
      const up = b.y0 > y;
      if (up) plate(b);
      drawLeader(x, y + (up ? 6 : -6), b);
      text(p, mk.text, b.x0, b.y0 + 2, T.label, { font: f.sansBold });
    }
    drawMarkDot(p, x, y, String(i + 1), 6.5);
  });
  const a = g.covered[0]!, z = g.covered[g.covered.length - 1]!;
  if (z.chainage > a.chainage && s.figures.endpoint !== '-' && !gapIn(s, a.chainage, z.chainage)) {
    const label = p.w.say('endToEnd', { g: s.figures.endpoint }), w = W(label, f.sans, T.label);
    const spots: Array<[number, number]> = [];
    for (const u of [0.25, 0.75, 0.35, 0.65, 0.5, 0.15, 0.85]) {
      const x = g.mapX(a.chainage + (z.chainage - a.chainage) * u), y = g.mapY(a.elevation + (z.elevation - a.elevation) * u);
      spots.push([x - w / 2, y + 8], [x - w / 2, y + 18]);
    }
    const b = place(w, T.label, spots, true);
    if (b) { plate(b); text(p, label, b.x0, b.y0 + 2, T.label); }
  }
}

const gapIn = (s: StyledProfileSheet, from: number, to: number): boolean =>
  gapBetween(s.stations.map((q) => ({ chainage: q.chainage, height: q.elevation })), from, to);

function drawBand(p: Pen, s: StyledProfileSheet, g: {
  FL: number; FR: number; X0: number; X1: number; drawW: number; len: number; mapX: (c: number) => number; rows: readonly number[]; tick: number;
}): void {
  const { f, t } = p, T = PROFILE_TYPE, size = T.figure;
  const stationsIn = s.stations.map((st) => ({ chainage: st.chainage, height: st.elevation }));
  // Whole chainages drop their decimals together, so more of them fit.
  const sta = (m: number): string => s.formatStation(m).replace(/[.,]00$/, '');
  const peakH = Math.max(Math.abs(s.minM ?? 0), Math.abs(s.maxM ?? 0)) * s.k;
  const colW = Math.max(sheetTextWidth(sta(Math.floor(g.len)), f.sansBold, size, f), sheetTextWidth(`${(s.minM ?? 0) < 0 ? '-' : ''}${peakH.toFixed(2)}`, f.sans, size, f)) + 8;
  const band = buildRoundChainageBand({ stations: stationsIn, lengthM: g.len, k: s.k, mapX: g.mapX, columnWpt: colW, startClearColumns: 1.4,
    // The end chainage keeps its decimals, so it is wider than the round ones beside it.
    endClearWpt: 8 + sheetTextWidth(sta(g.len), f.sansBold, size, f) + (colW - 8) / 2 + 4 });
  // The count is of every return the sampler kept, whatever its class.
  const per = s.unitsVerified === false ? p.w.say('unit') : s.unit;
  // Each row's name on a line of its own over the row, at the band's left inside edge, so the figures can start at the line's start.
  const heads = [p.w.say('chainage'), `${shortHeight(s)} ${s.unit}`, p.w.say('gradePct'), p.w.say('returnsPer', { u_per: per })];
  heads.forEach((h, r) => text(p, h, g.FL + EDGE_GAP, g.rows[r]! + BAND_NAME_DROP, T.small, { color: t.dim }));
  const n = band.columns.length;
  band.columns.forEach((c, i) => {
    const put = (txt: string, row: number, font: PDFFont): void => {
      if (i === 0) text(p, txt, g.X0 + 8, g.rows[row]!, size, { font });
      else if (i === n - 1) text(p, txt, g.X1 - 8, g.rows[row]!, size, { font, align: 'right' });
      else text(p, txt, c.x, g.rows[row]!, size, { font, align: 'mid' });
    };
    put(sta(c.chainage), 0, f.sansBold);
    put(c.height == null ? '-' : p.w.num((c.height * s.k).toFixed(2)), 1, f.sans);
    if (i > 0 && i < n - 1) line(p, c.x, g.tick, c.x, g.tick - 5, t.baseDim, 0.8);
    const next = band.columns[i + 1];
    if (next && next.chainage > c.chainage && (c.height == null || next.height == null || gapBetween(stationsIn, c.chainage, next.chainage))) {
      // Ground with no accepted returns lies between: the grade is not available.
      text(p, '-', (c.x + next.x) / 2, g.rows[2]!, size, { font: f.sans, color: t.baseDim, align: 'mid' });
    } else if (next && c.height != null && next.height != null && next.chainage > c.chainage) {
      const v = (100 * (next.height - c.height)) / (next.chainage - c.chainage), txt = p.w.num(v.toFixed(1));
      const steep = Math.abs(v) >= STEEP_PERCENT, mid = (c.x + next.x) / 2, w = sheetTextWidth(txt, f.sansBold, size, f);
      if (steep) p.page.drawRectangle({ x: mid - w / 2 - 6, y: g.rows[2]! - 3.4, width: w + 12, height: 15, color: pdfColor(t.hot) });
      text(p, txt, mid, g.rows[2]!, size, { font: steep ? f.sansBold : f.sans, color: steep ? t.hotInk : t.baseDim, align: 'mid' });
    }
  });
  // Accepted returns per display unit (or per source unit), as a bar per station.
  const counts = s.countsPerStation;
  const peak = Math.max(0, ...counts.map((c) => c ?? 0));
  if (!(peak > 0)) return;
  const y = g.rows[3]! - 3;
  for (let i = 0; i < s.stations.length - 1; i++) {
    const c = counts[i];
    if (c == null || c <= 0) continue;
    const x0 = g.mapX(s.stations[i]!.chainage), x1 = g.mapX(s.stations[i + 1]!.chainage);
    p.page.drawRectangle({ x: x0, y, width: Math.max(0.3, x1 - x0 - Math.min(0.8, (x1 - x0) * 0.2)), height: (c / peak) * 13, color: pdfColor(t.solid) });
  }
  // On the returns row's name line, at the band's right inside edge, over the bars it describes.
  // The counts are per metre; per display unit they are divided by the display units per metre.
  const peakPer = s.unitsVerified === false ? peak : peak / s.k;
  const said = [p.w.say('acceptedPer', { u_per: per }), p.w.say('tallestBar', { n: peakPer < 1 ? peakPer.toFixed(2) : Math.round(peakPer).toLocaleString('en-US') })];
  const ny = g.rows[3]! + BAND_NAME_DROP;
  const tw = sheetTextWidth(said[1]!, f.sans, T.small, f);
  text(p, said[1]!, g.FR - EDGE_GAP, ny, T.small, { color: t.dim, align: 'right' });
  text(p, said[0]!, g.FR - EDGE_GAP - tw - sheetTextWidth(' ', f.sans, T.small, f), ny, T.small, { color: t.dim, align: 'right' });
}

function drawGrade(p: Pen, s: StyledProfileSheet, g: {
  FL: number; FR: number; X0: number; X1: number; colRight: number; len: number; mapX: (c: number) => number; y0: number; y1: number; label: string;
}): void {
  const { page, f, t } = p, T = PROFILE_TYPE, PH = page.getHeight();
  text(p, g.label, g.FL, g.y1 + 8, T.label, { font: f.sansBold });
  const grades = gradeSeries(s.stations, g.len);
  const mid = (g.y0 + g.y1) / 2;
  line(p, g.FL, mid, g.FR, mid, t.ink, 0.7);
  const lim = gradeAxisLimit(s.stations, g.len);
  if (lim != null) {
    const gy = (v: number): number => mid + (v / lim) * ((g.y1 - g.y0) / 2);
    // The figures in the column kept free at the frame's left, on a paper patch over the zero line.
    for (const v of [lim, 0, -lim]) {
      const label = v > 0 ? `+${v.toFixed(0)}` : v.toFixed(0), w = sheetTextWidth(label, f.sans, T.small, f);
      if (v === 0) page.drawRectangle({ x: g.colRight - w - 2, y: mid - 3, width: w + 4, height: 6, color: pdfColor(t.paper) });
      text(p, label, g.colRight, gy(v) - 3.4, T.small, { color: t.dim, align: 'right' });
    }
    let run: Array<[number, number]> = [];
    const flush = (): void => {
      if (run.length > 1) {
        page.drawSvgPath(`${path([[run[0]![0], gy(0)], ...run, [run[run.length - 1]![0], gy(0)]], PH)} Z`, { x: 0, y: PH, color: pdfColor(t.solid), opacity: 0.3 });
        page.drawSvgPath(path(run, PH), { x: 0, y: PH, borderColor: pdfColor(t.surface), borderWidth: 1.2 });
      }
      run = [];
    };
    for (const q of grades) {
      if (q.grade == null) { flush(); continue; }
      run.push([g.mapX(q.chainage), gy(Math.max(-lim, Math.min(lim, q.grade)))]);
    }
    flush();
  } else text(p, p.w.say('noGrade'), g.X0 + 8, mid + 5, T.small, { color: t.dim });
  // Chainage ticks under the grade chart.
  const step = niceGradeStep(g.len * s.k / 6);
  // At most a few dozen ticks whatever the step, so a degenerate step cannot spin.
  for (let v = 0, n = 0; v <= g.len * s.k + 1e-9 && n < MAX_TICKS && step > 0 && Number.isFinite(step); v += step, n++) {
    const x = g.mapX(v / s.k);
    line(p, x, g.y0, x, g.y0 - 3, t.ink, 0.6);
    text(p, p.w.num(v.toFixed(step >= 1 ? 0 : Math.min(3, Math.ceil(-Math.log10(step) - 1e-9)))), x, g.y0 - 13, T.small, { color: t.dim, align: 'mid' });
  }
}

/** The section again with one scale both ways, and the length beside it. */
function drawTrueShape(p: Pen, s: StyledProfileSheet, runs: ReadonlyArray<ReadonlyArray<readonly [number, number]>>, g: {
  FL: number; X0: number; drawW: number; len: number; top: number; bottom: number; exaggeration: number; mapY: (h: number) => number; PW: number;
}): void {
  const { page, f, t } = p, T = PROFILE_TYPE, PH = page.getHeight();
  const relief = s.maxM! - s.minM!, ptPerM = g.drawW / g.len, foot = 5;
  const room = g.top - g.bottom - foot;
  // Smaller than the drawing by one factor both ways, so the strip and the length beside it fit.
  let q = Math.min(0.5, relief > 0 ? room / (relief * ptPerM) : 0.5);
  const y0 = g.bottom;
  // The row starts at the frame's left edge: its name, then the strip.
  text(p, p.w.say('trueShape'), g.FL, g.bottom + 11, T.label, { font: f.sansBold });
  const sx = g.FL + sheetTextWidth(p.w.say('trueShape'), f.sansBold, T.label, f) + 16;
  let sz = 24;
  while (sz > 14 && sheetTextWidth(`${s.figures.length} ${s.unit}`, f.sansBold, sz, f) > 190) sz -= 1;
  const L = `${s.figures.length} ${s.unit}`, lw = sheetTextWidth(L, f.sansBold, sz, f);
  // The strip is made smaller still, both ways, when the length and its words would pass the right margin.
  const words = Math.max(sheetTextWidth(p.w.say('longAlong'), f.sans, T.label, f), sheetTextWidth(p.w.say('sameSection'), f.sans, T.label, f));
  const spare = g.PW - M - (sx + 20 + lw + 12 + words);
  if (g.drawW * q > spare) q = Math.max(8 / g.drawW, spare / g.drawW);
  const slope = (g.mapY(1) - g.mapY(0)) || 1;
  for (const run of runs) {
    if (run.length < 2) continue;
    const pts = run.map(([x, y]): [number, number] => [sx + (x - g.X0) * q, y0 + foot + ((y - g.mapY(s.minM!)) / slope) * ptPerM * q]);
    page.drawSvgPath(`${path([[pts[0]![0], y0], ...pts, [pts[pts.length - 1]![0], y0]], PH)} Z`, { x: 0, y: PH, color: pdfColor(t.solid) });
  }
  const w = g.drawW * q;
  const tx = sx + Math.max(w, 8) + 20;
  text(p, L, tx, y0 + 4, sz, { font: f.sansBold });
  text(p, p.w.say('longAlong'), tx + lw + 12, y0 + 15, T.label, { color: t.dim });
  text(p, p.w.say('sameSection'), tx + lw + 12, y0 + 2, T.label, { color: t.dim });
}

/**
 * The notes and facts in three columns, the title block in the third. A
 * portrait page sets the notes in two columns and the title block under them
 * across the page. A note that does not fit is on the method sheet, which carries every note.
 */
function drawNotes(p: Pen, s: StyledProfileSheet, yTop: number, yBot: number, PW: number, portrait = false): void {
  if (portrait) { drawNotesPortrait(p, s, yTop, yBot, PW); return; }
  const { f, t } = p, size = PROFILE_TYPE.small, step = size * 1.26;
  line(p, M, yTop, PW - M, yTop, t.ink, 1);
  const gap = 26, cw = (PW - 2 * M - 2 * gap) / 3;
  const block = titleBlock(p, s);
  const cols = block.length > 0 ? 2 : 3;
  const rows = Math.max(1, Math.floor((yTop - yBot - 4) / step));
  // The user's title block: label and value, two pairs a row, whole on the technical notes.
  const bx = M + 2 * (cw + gap), pw = (cw - 14) / 2;
  block.slice(0, rows * 2).forEach(([k, v], i) => {
    const x = bx + (i % 2) * (pw + 14), y = yTop - 14 - Math.floor(i / 2) * step;
    const kw = Math.min(sheetTextWidth(k, f.sans, size, f) + 6, pw * 0.55);
    text(p, fitLine(k, f.sans, size, kw - 4, f), x, y, size, { color: t.dim });
    const shown = fitLine(v, f.sansBold, size, pw - kw, f);
    if (shown !== v) noteFit(s.fitNotes, k, shown);
    text(p, shown, x + kw, y, size, { font: f.sansBold });
  });
  const fit = fitNotesAndFacts(p, s, cw, rows, cols);
  fit.placed.forEach(({ col, row, lines }) => lines.forEach((ln, i) => text(p, ln, M + col * (cw + gap), yTop - 14 - (row + i) * step, size, { color: t.ink })));
}

/** Notes in two columns over the full width, then the title block, four pairs a row, under them. */
function drawNotesPortrait(p: Pen, s: StyledProfileSheet, yTop: number, yBot: number, PW: number): void {
  const { f, t } = p, size = PROFILE_TYPE.small, step = size * 1.26;
  line(p, M, yTop, PW - M, yTop, t.ink, 1);
  const block = titleBlock(p, s);
  const per = 4, bgap = 14, pw = (PW - 2 * M - (per - 1) * bgap) / per;
  const blockRows = Math.ceil(block.length / per);
  const blockH = blockRows > 0 ? blockRows * step + 12 : 0;
  if (blockRows > 0) {
    const ruleY = yBot + blockH;
    line(p, M, ruleY, PW - M, ruleY, t.rule, 0.6);
    block.forEach(([k, v], i) => {
      const x = M + (i % per) * (pw + bgap), y = ruleY - 12 - Math.floor(i / per) * step;
      const kw = Math.min(sheetTextWidth(k, f.sans, size, f) + 6, pw * 0.5);
      text(p, fitLine(k, f.sans, size, kw - 4, f), x, y, size, { color: t.dim });
      const shown = fitLine(v, f.sansBold, size, pw - kw, f);
      if (shown !== v) noteFit(s.fitNotes, k, shown);
      text(p, shown, x + kw, y, size, { font: f.sansBold });
    });
  }
  const gap = 26, cw = (PW - 2 * M - gap) / 2;
  const rows = Math.max(1, Math.floor((yTop - yBot - blockH - 8) / step));
  const fit = fitNotesAndFacts(p, s, cw, rows, 2);
  fit.placed.forEach(({ col, row, lines }) => lines.forEach((ln, i) => text(p, ln, M + col * (cw + gap), yTop - 14 - (row + i) * step, size, { color: t.ink })));
}

/**
 * The notes, then the facts, then the project notes, set into columns. When
 * some do not fit the facts come first: the method sheet prints every note,
 * and only this sheet prints the facts.
 */
function fitNotesAndFacts(p: Pen, s: StyledProfileSheet, cw: number, rows: number, cols: number): ReturnType<typeof fitColumns> {
  const wrap = (n: string): string[] => wrapWithin(n, p.f.sans, PROFILE_TYPE.small, cw, p.f);
  const notes = s.notes.map((n, i) => wrap(`${i + 1}. ${n}`));
  const facts = s.facts.length ? [wrap(s.facts.join(' '))] : [];
  const own = s.deliverable.notes ? [wrap(`${p.w.say('projectNotes')}: ${s.deliverable.notes.replace(/\n+/g, ' ')}`)] : [];
  const tail = p.w.say('notesOnMethod');
  const fit = fitColumns([...notes, ...facts, ...own], rows, cols, tail);
  return fit.left === 0 ? fit : fitColumns([...facts, ...notes, ...own], rows, cols, tail);
}

/**
 * Set whole blocks of lines into columns of `rows`. When some do not fit, the
 * last line that is free says they continue on the method sheet.
 */
export function fitColumns(blocks: readonly string[][], rows: number, cols: number, tail: string): { placed: Array<{ col: number; row: number; lines: string[] }>; left: number } {
  const run = (depth: number, reserve: boolean): { placed: Array<{ col: number; row: number; lines: string[] }>; left: number; col: number; row: number } => {
    const placed: Array<{ col: number; row: number; lines: string[] }> = [];
    let col = 0, row = 0, i = 0;
    for (; i < blocks.length; i++) {
      const b = blocks[i]!;
      const cap = (c: number): number => depth - (reserve && c === cols - 1 ? 1 : 0);
      if (row + b.length > cap(col)) { col++; row = 0; }
      if (col >= cols || b.length > cap(col)) break;
      placed.push({ col, row, lines: b });
      row += b.length;
    }
    return { placed, left: blocks.length - i, col, row };
  };
  const all = run(rows, false);
  // Shorter columns first, so the blocks spread across the page.
  if (all.left === 0) {
    for (let r = 1; r < rows; r++) { const q = run(r, false); if (q.left === 0) return { placed: q.placed, left: 0 }; }
    return { placed: all.placed, left: 0 };
  }
  const some = run(rows, true);
  return { placed: [...some.placed, { col: cols - 1, row: rows - 1, lines: [tail] }], left: some.left };
}

/** The job fields the sheet's title block prints, in the order a drawing gives them. */
export function titleBlockRows(d: ProfileDeliverable, w: ProfileWords): Array<[string, string]> {
  const rows: Array<[ProfileSheetKey, string | undefined]> = [
    ['fClient', d.client], ['fDrawing', d.drawingNo], ['fLocation', d.location], ['fRevision', d.revision],
    ['fPrepared', d.preparedBy], ['fDate', d.date], ['fChecked', d.checkedBy], ['fApproved', d.approvedBy],
  ];
  return rows.flatMap(([k, v]): Array<[string, string]> => (v ? [[w.say(k), v]] : []));
}
const titleBlock = (p: Pen, s: StyledProfileSheet): Array<[string, string]> => titleBlockRows(s.deliverable, p.w);

/** Grade in percent over a fixed base of chainage, at the base's midpoint. Null where an end has no height. */
export function gradeSeries(
  stations: ReadonlyArray<{ readonly chainage: number; readonly elevation: number | null }>,
  lengthM: number,
): Array<{ chainage: number; grade: number | null }> {
  const pts = stations.map((s) => ({ chainage: s.chainage, height: s.elevation }));
  const out: Array<{ chainage: number; grade: number | null }> = [];
  for (const s of stations) {
    const c0 = s.chainage, c1 = c0 + GRADE_BASE_M;
    if (c1 > lengthM + 1e-9) break;
    const h0 = interpolateStationHeight(pts, c0), h1 = interpolateStationHeight(pts, c1);
    // A gap anywhere inside the base breaks the grade, as the steepest-grade figure does.
    const broken = gapBetween(pts, c0, c1);
    out.push({ chainage: c0 + GRADE_BASE_M / 2, grade: h0 == null || h1 == null || broken ? null : (100 * (h1 - h0)) / GRADE_BASE_M });
  }
  return out;
}

/**
 * Why the plan strip is missing, or null when it is drawn. Extras with no plan
 * mean the scan has no terrain run; no extras at all mean they could not be
 * read for this export, which says nothing about a terrain run.
 */
export function planMissingNote(extras: ProfileSheetExtras | null | undefined): string | null {
  if (extras?.plan) return null;
  return extras ? 'not drawn: no terrain run gives a surface for this scan' : 'not drawn: the plan could not be read for this export';
}

/** The print-scale words Classic states, for the styled header: ratios, or that the units are unknown. */
export function profileScaleRatios(unitsUnverified: boolean, w: ProfileWords): (horizontal: number, vertical: number) => string {
  return (h, v) => unitsUnverified
    ? w.say('ratiosUnknown')
    : w.say('ratios', { h: formatScaleDenominator(h), v: formatScaleDenominator(v) });
}

/** The grade chart's axis limit, percent either way, or null when fewer than two grades are known. */
function gradeAxisLimit(stations: StyledProfileSheet['stations'], lengthM: number): number | null {
  if (!(lengthM > 0) || !Number.isFinite(lengthM)) return null;
  const known = gradeSeries(stations, lengthM).filter((q) => q.grade != null && Number.isFinite(q.grade)) as Array<{ grade: number }>;
  if (known.length < 2) return null;
  const gMax = Math.max(5, ...known.map((q) => Math.abs(q.grade)));
  const step = niceGradeStep(gMax);
  return Math.ceil(gMax / step) * step;
}

/** A labelled grid line of the section: its page height and its figure, in display units. */
interface ElevationTick { readonly y: number; readonly label: string }

/**
 * The grid lines at multiples of `step` (display units) inside the section,
 * leaving out one on the section's foot, where the band's edge already is.
 */
function elevationTicks(sc: ProfileScales, step: number, k: number, bottom: number, height: number): ElevationTick[] {
  const out: ElevationTick[] = [];
  if (!(step > 0) || !Number.isFinite(step)) return out;
  const lo = sc.axisLoM * k, hi = sc.axisHiM * k, dec = tickDecimals(step);
  for (let n = Math.ceil(lo / step - 1e-9), i = 0; n * step <= hi + 1e-9 && i < 64; n++, i++) {
    const v = n * step, y = bottom + ((v - lo) / (hi - lo)) * height;
    if (y > bottom + 4) out.push({ y, label: v.toFixed(dec) });
  }
  return out;
}

/**
 * The section's grid lines at the finest round step, from the one the scales
 * chose, at which no two figures touch and the top one stays under the key:
 * every grid line keeps its figure.
 */
function elevationTickStep(sc: ProfileScales, k: number, bottom: number, height: number, frameTop: number, f: SheetFonts): ElevationTick[] {
  const tall = f.sans.heightAtSize(PROFILE_TYPE.label, { descender: false }) + 3;
  let last: ElevationTick[] = [];
  for (const m of [1, 2, 5, 10, 20, 50]) {
    const ticks = elevationTicks(sc, sc.tickStep * m, k, bottom, height);
    last = ticks;
    const apart = ticks.every((q, i) => i === 0 || q.y - ticks[i - 1]!.y >= tall);
    const under = ticks.every((q) => q.y - 3.6 + tall <= frameTop + 6);
    if (apart && under) return ticks;
  }
  return last;
}

function niceGradeStep(span: number): number {
  const raw = Math.max(1e-9, span) / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

/** Draws the returns inside the section's frame and gives how many there are. */
async function drawReturns(
  page: PDFPage,
  s: StyledProfileSheet,
  r: ProfileSheetReturns,
  box: { x: number; y: number; w: number; h: number },
  mapX: (c: number) => number,
  mapY: (h: number) => number,
): Promise<number> {
  // Three pixels a point: a return is a dot about a point across, or a finer
  // one when there are so many that dots would close up.
  const W = Math.max(1, Math.min(3000, Math.round(box.w * 3)));
  const H = Math.max(1, Math.min(2000, Math.round(box.h * 3)));
  const rgba = new Uint8Array(W * H * 4);
  const groundC = toBytes(s.tokens.groundDot), otherC = toBytes(s.tokens.otherDot);
  const sx = W / box.w, sy = H / box.h;
  const spread = r.count > 120_000 ? 0 : 1;
  const alpha = r.count > 120_000 ? 120 : 190;
  // A clear pixel keeps the dot colour, so a reader that smooths the image does not darken the dots' edges.
  for (let o = 0; o < rgba.length; o += 4) { rgba[o] = otherC[0]; rgba[o + 1] = otherC[1]; rgba[o + 2] = otherC[2]; }
  let shown = 0;
  // Ground last, so it is on top.
  for (const pass of [0, 1]) {
    for (let i = 0; i < r.count; i++) {
      const isGround = r.ground?.[i] ? 1 : 0;
      if (isGround !== pass) continue;
      const c = r.chainageM[i]!, h = r.heightM[i]!;
      if (!Number.isFinite(c) || !Number.isFinite(h)) continue;
      const cx = Math.floor((mapX(c) - box.x) * sx), cy = Math.floor((box.y + box.h - mapY(h)) * sy);
      // A dot on the frame's edge is drawn by its inner half.
      if (cx >= -1 && cy >= -1 && cx <= W && cy <= H) shown++;
      const col = isGround ? groundC : otherC;
      for (let dy = -spread; dy <= spread; dy++) for (let dx = -spread; dx <= spread; dx++) {
        const px = cx + dx, py = cy + dy;
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        const o = (py * W + px) * 4;
        rgba[o] = col[0]; rgba[o + 1] = col[1]; rgba[o + 2] = col[2];
        rgba[o + 3] = Math.min(255, rgba[o + 3]! + (dx !== 0 && dy !== 0 ? alpha * 0.4 : alpha));
      }
    }
  }
  const png = await s.doc.embedPng(await encodePng(rgba, W, H));
  page.drawImage(png, { x: box.x, y: box.y, width: box.w, height: box.h });
  return shown;
}

function toBytes(c: SheetRgb): [number, number, number] {
  return [Math.round(c[0] * 255), Math.round(c[1] * 255), Math.round(c[2] * 255)];
}

/**
 * The plan along the line, across the frame. The line runs from A to B at the
 * section's horizontal scale; the ground either side of its ends is drawn too,
 * where the terrain grid has it. The strip's name and scale sit in its top
 * left corner and the north mark in its top right, each on a paper patch.
 */
async function drawPlanStrip(
  page: PDFPage, s: StyledProfileSheet, box: { x: number; y: number; w: number; h: number }, ends: { x0: number; x1: number }, lengthM: number, scale: string | null,
): Promise<void> {
  const plan = s.extras!.plan!;
  const t = s.tokens, f = s.fonts, p: Pen = { page, f, t, w: s.words }, T = PROFILE_TYPE;
  const PH = page.getHeight();
  const ax = plan.a[0], ay = plan.a[1];
  const dx = plan.b[0] - ax, dy = plan.b[1] - ay;
  const lenU = Math.hypot(dx, dy);
  if (!(lenU > 0)) return;
  const dir: [number, number] = [dx / lenU, dy / lenU];
  const perp: [number, number] = [-dir[1], dir[0]];
  // Page points per grid unit along the line, matching the section's chainage axis.
  const ptPerUnit = (ends.x1 - ends.x0) / (lengthM / plan.unitToMetres);
  const halfV = box.h / 2 / ptPerUnit;
  const u0 = (box.x - ends.x0) / ptPerUnit, u1 = lenU + (box.x + box.w - ends.x1) / ptPerUnit;
  const raster = stripSheetRaster(plan.relief, t, [ax, ay], dir, [u0, u1], [-halfV, halfV], Math.min(2000, box.w * 2), Math.min(2000, box.h * 2));
  page.drawRectangle({ x: box.x, y: box.y, width: box.w, height: box.h, color: pdfColor(t.nodata), opacity: 0.5 });
  const img = await s.doc.embedPng(await encodePng(raster.rgba, raster.width, raster.height));
  page.drawImage(img, { x: box.x, y: box.y, width: box.w, height: box.h });
  const toPage = (x: number, y: number): [number, number] => {
    const u = (x - ax) * dir[0] + (y - ay) * dir[1];
    const v = (x - ax) * perp[0] + (y - ay) * perp[1];
    return [ends.x0 + u * ptPerUnit, box.y + box.h / 2 + v * ptPerUnit];
  };
  // Contours, cut to the strip.
  for (const feat of plan.contours?.features ?? []) {
    const pts = feat.coordinates.map(([x, y]) => toPage(x, y));
    for (const seg of clipPolyline(pts, box)) {
      if (seg.length < 2) continue;
      page.drawSvgPath(path(seg, PH), { x: 0, y: PH, borderColor: pdfColor(feat.isIndex ? t.index : t.minor), borderWidth: feat.isIndex ? 0.9 : 0.35, borderOpacity: 0.85 });
    }
  }
  const midY = box.y + box.h / 2;
  // The corridor, when the strip is wide enough to hold it.
  const half = plan.corridorM != null ? (plan.corridorM / plan.unitToMetres) * ptPerUnit : null;
  if (half != null && half > 3 && half < box.h / 2) for (const y of [midY - half, midY + half]) line(p, ends.x0, y, ends.x1, y, t.ink, 0.6, [5, 4]);
  // The line and its ends.
  line(p, ends.x0, midY, ends.x1, midY, t.halo, 3.4);
  line(p, ends.x0, midY, ends.x1, midY, t.ink, 1.6);
  for (const [px, label] of [[ends.x0, 'A'], [ends.x1, 'B']] as const) {
    drawEnd(p, label, px, midY, 12);
  }
  // The strip's name and scale, top left.
  const yTop = box.y + box.h;
  const name = s.words.say('plan');
  const nw = Math.max(sheetTextWidth(name, f.sansBold, T.label, f), scale ? sheetTextWidth(scale, f.sans, T.small, f) : 0);
  page.drawRectangle({ x: box.x + EDGE_GAP - 3, y: yTop - (scale ? 30 : 17), width: nw + 6, height: scale ? 27 : 14, color: pdfColor(t.paper), opacity: 0.9 });
  text(p, name, box.x + EDGE_GAP, yTop - 13, T.label, { font: f.sansBold });
  if (scale) text(p, scale, box.x + EDGE_GAP, yTop - 26, T.small, { color: t.dim });
  // North: the grid's +Y direction in strip coordinates, top right, with its name to the left of the arrow.
  const ang = Math.atan2(perp[1], dir[1]);
  const cx = box.x + box.w - EDGE_GAP - 12, cy = yTop - 18;
  const names = [s.words.say('gridNorth')];
  // True north at the line's midpoint, or why it is not given, on a second line under that name.
  const tnDeg = plan.trueNorthDeg;
  if (plan.trueNorthGap) names.push(s.words.say(plan.trueNorthGap === 'unit' ? 'trueNorthUnit' : 'trueNorthZone'));
  else if (tnDeg != null && Number.isFinite(tnDeg)) names.push(s.words.say(tnDeg >= 0 ? 'trueNorthEast' : 'trueNorthWest', { n: Math.abs(tnDeg).toFixed(2) }));
  const plateW = Math.max(...names.map((n) => sheetTextWidth(n, f.sans, T.small, f))) + 6 + 24 + 3;
  page.drawRectangle({ x: cx + 12 - plateW, y: yTop - 33, width: plateW, height: 30, color: pdfColor(t.paper), opacity: 0.9 });
  const R = (a: number, r: number): string => `${(cx + Math.cos(ang + a) * r).toFixed(2)} ${(PH - (cy + Math.sin(ang + a) * r)).toFixed(2)}`;
  page.drawSvgPath(`M ${R(0, 13)} L ${R(2.65, 9.5)} L ${R(Math.PI, 4.5)} L ${R(-2.65, 9.5)} Z`, { x: 0, y: PH, color: pdfColor(t.ink) });
  names.forEach((n, i) => text(p, n, cx - 12 - 6, cy - 3.4 + ((names.length - 1) / 2 - i) * 12, T.small, { color: t.dim, align: 'right' }));
}

/**
 * Returns per metre behind each sample, from its recorded count and the spacing
 * to the next sample. The first and last stations have none: they also hold the
 * returns within the corridor's width beyond the ends of the line, so their
 * count is not one spacing's.
 */
export function countsPerStation(samples: ReadonlyArray<ProfileChartSample>): Array<number | null> {
  return samples.map((smp, i) => {
    const next = samples[i + 1];
    if (smp.count == null || !next || i === 0) return null;
    const dx = next.distance - smp.distance;
    return dx > 0 ? smp.count / dx : null;
  });
}
