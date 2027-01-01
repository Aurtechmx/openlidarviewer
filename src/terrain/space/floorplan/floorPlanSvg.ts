/**
 * floorPlanSvg.ts
 *
 * Render a {@link FloorPlanModel} as a standalone architectural-style SVG
 * sheet (print-clean, NOT the app's dark theme): solid wall poché (the
 * traced wall strips as one nonzero-winding dark fill — door openings stay
 * as genuine gaps, while UNKNOWN gaps — facing wall ends without square jamb
 * evidence — are drawn as light dashed lines), a light scanned-floor
 * interior fill underneath, door-leaf swing arcs on classified doorways,
 * "Room N · area" labels at each segmented room's pole of inaccessibility
 * plus a footer room schedule (roomDetect.ts; when NO rooms were segmented,
 * the old approximate region-area labels of the floor-fill regions render
 * instead — scanned-floor extents, and the footer says so), a yellow-tinted poché
 * for wall rings mostly interpolated by gap-closing (per-ring observed
 * fraction below OBSERVED_FRAC_MIN), a scale bar, overall W × D dimensions,
 * a bottom-right title block (title / dims / area / scale / date), the
 * local-frame (no true north) note, and
 * the standing suitability caveat. Dimension and scale-bar units follow the
 * caller's unit system: metric prints metres first (feet in parentheses),
 * imperial the other way round, matching the measurement panel.
 *
 * Pure string output, deterministic, no DOM. Every interpolated string is
 * XML-escaped so a scan name with `<` / `&` / `"` can never break the markup.
 */

import { cssColor, sheetTokens, type SheetRgb } from '../../../export/sheetKit/tokens';
import { OBSERVED_FRAC_MIN, type FloorPlanModel, type FloorPlanNote } from './extractFloorPlan';
import { FLOOR_PLAN_TEXT, type FloorPlanKey } from '../../../i18n/deliverables/floorPlan';
import { ENGLISH, type ExportLocale } from '../../../i18n/exportLocale';
import { fill } from '../../../i18n/message';
import { fixed, grouped, withDecimalMark, type NumberStyle } from '../../../i18n/numberStyle';
/** The session's sheet style, read by the caller that loads this chunk. */
export { sheetStyle } from '../../../render/measure/mapSheetExportOptions';
export { exportLocale } from '../../../i18n/exportLocale';
import { ringSignedArea, type Ring } from './vectorize';
import { footForScale, INTERNATIONAL_FOOT, type FootUnit } from '../../spaceMetrics';
import type { LinearUnitScale } from '../../../units/units';

/** Mirrors the measurement panel's unit system; kept local so this pure
 * terrain module never imports from the render layer. */
export type PlanUnitSystem = 'metric' | 'imperial';

/** One footer line, with the English sentence its warning style is chosen from. */
interface FooterLine {
  readonly text: string;
  readonly en: string;
}

/** The sheet's words and number writer for one draw. */
interface PlanWords {
  readonly lang: ExportLocale['lang'];
  readonly style: NumberStyle;
  readonly t: (key: FloorPlanKey, params?: Record<string, string | number>) => string;
  readonly fx: (v: number, digits: number) => string;
}

function planWords(locale: ExportLocale): PlanWords {
  const catalog = FLOOR_PLAN_TEXT[locale.lang];
  return {
    lang: locale.lang,
    style: locale.numberStyle,
    t: (key, params) => fill(catalog[key], params, key),
    fx: (v, digits) => fixed(locale.numberStyle, v, digits),
  };
}

/**
 * The words of the sheet being drawn. Set for one synchronous draw and put
 * back after, as the sheet colours are, so the unit helpers need no extra
 * parameter. English with point decimals between draws.
 */
let words: PlanWords = planWords(ENGLISH);
/** The foot of the sheet in progress: the US survey foot on a scan in US survey feet. */
let foot: FootUnit = INTERNATIONAL_FOOT;
const toFeet = (m: number): number => m * foot.perMetre;
const toSqFeet = (m2: number): number => m2 * foot.perMetre * foot.perMetre;
/** The square-foot symbol: the sheet language's, or "US ft²" for the US survey foot. */
const sqFootLabel = (): string => (foot === INTERNATIONAL_FOOT ? words.t('sqft') : `${foot.label}²`);

/**
 * One extraction note in the sheet's language. Said in English it is the
 * sentence the extractor wrote; a test holds the two equal.
 */
export function planNoteText(n: FloorPlanNote, w: PlanWords = words): string {
  const { t, fx } = w;
  const int = (v: number): string => grouped(w.style, v);
  const adapted = (a: boolean): string => (a ? t('bandAdapted') : '');
  switch (n.code) {
    case 'too-few': return t('tooFew', { n: int(n.n), min: int(n.min) });
    case 'unit-unverified': return t('unitUnverified', { low: fx(0.7, 1), high: fx(1.8, 1) });
    case 'grid-not-ground': return t('gridNotGround', { grid: n.grid });
    case 'no-wall-height': return t('noWallHeight');
    case 'slice-sparse': return t('sliceSparse');
    case 'no-outline': return t('noOutline');
    case 'suitability': return t('suitability');
    case 'openings': return t('openings');
    case 'line-walls': return t('lineWalls', { low: fx(n.low, 1), high: fx(n.high, 1), residual: int(n.residualMm) });
    case 'line-one-face': return t('lineOneFace', { count: int(n.count), of: int(n.of) });
    case 'line-openings': return t('lineOpenings', { doors: int(n.doors), windows: int(n.windows) });
    case 'line-angled': return t('lineAngled', { count: int(n.count) });
    case 'line-rest': return t('lineRest', { pct: int(n.pct) });
    case 'line-no-rooms': return t('lineNoRooms');
    case 'line-coverage': return t('lineCoverage', { pct: int(n.pct) });
    case 'line-bare': return t('lineBare', { area: fx(n.area, 0) });
    case 'line-floor': return t('lineFloor', { above: fx(n.above, 1) });
    case 'band-none': return t('bandNone');
    case 'band-floor': return t('bandFloor', { low: fx(n.low, 1), high: fx(n.high, 1), adapted: adapted(n.adapted) });
    case 'band-estimated': return t('bandEstimated', { low: fx(n.low, 1), high: fx(n.high, 1), adapted: adapted(n.adapted) });
    case 'stray': return t('stray', { count: int(n.count) });
    case 'snap-off': return t('snapOff');
    case 'snap-forced': return t('snapForced');
    case 'snap-axes': return t('snapAxes');
    case 'snap-none': return t('snapNone');
    case 'snap-lost': return t('snapLost');
    case 'echo': return t('echo', { thickness: fx(n.thickness, 2), removed: fx(n.removed, 1) });
    case 'demoted': return t('demoted', { count: n.count });
    case 'contents': {
      const lead = t('contentsFound', { found: n.found });
      if (n.drawn <= 0) return t('contentsNone', { lead });
      const undrawn = n.found - n.drawn;
      return undrawn > 0 ? t('contentsSome', { lead, drawn: n.drawn, undrawn }) : t('contentsAll', { lead });
    }
    case 'wall-graph': return t('wallGraph', { nodes: n.nodes, edges: n.edges });
    case 'rooms': return t('rooms', { count: n.count, doorways: n.doorways > 0 ? t('roomsDoorways', { n: n.doorways }) : '' });
    case 'open-plan': return t('openPlan', { area: fx(n.area, 0) });
    case 'unsegmented': return t('unsegmented');
    case 'gaps': return t('gaps', { doorways: n.doorways, unknown: n.unknown, tail: n.shown < n.unknown ? t('gapsShown', { shown: n.shown }) : t('gapsEnd') });
  }
}

/** The English words, for tests that hold the notes to the extractor's sentences. */
export function englishPlanWords(): PlanWords {
  return planWords(ENGLISH);
}

export interface FloorPlanSvgOptions {
  /** Title printed at the top of the sheet (e.g. the scan name). */
  readonly title?: string;
  /** Target sheet width in px (the drawing area scales to fit). Default 720. */
  readonly width?: number;
  /** Primary unit for dimensions + scale bar. Default 'metric'. */
  readonly unitSystem?: PlanUnitSystem;
  /** The scan's linear unit: a scan in US survey feet prints US survey feet beside metres. */
  readonly linearUnit?: LinearUnitScale;
  /** Sheet style: Light or Dark take the sheet kit's colours; Classic, or none, the sheet as before. */
  readonly style?: 'light' | 'dark' | 'classic';
  /** Date printed in the title block (ISO yyyy-mm-dd). Default: today. */
  readonly dateText?: string;
  /** The language and number style to write the sheet in; English when absent. */
  readonly locale?: ExportLocale;
}

/** Near-black architectural ink — the sheet is always a white print sheet
 * (theme-agnostic), so the poché stays near-black in every app theme. */
let INK = '#111111';
/** Yellow-tinted poché for walls mostly interpolated by gap-closing. */
let WEAK_INK = '#8f750f';
let DIM = '#6a6f78';
let FLOOR_FILL = '#f1f3f6';
let FLOOR_STROKE = '#d4d9e0';
let CONTENTS_FILL = '#dde2e9';
let CONTENTS_STROKE = '#bfc6d0';
let WARN = '#8a2f1e';
let PAPER = '#ffffff';
let ROOM_LABEL = '#2c3640';
let AREA_LABEL = '#3c4753';

/** The sheet's colours; a Light or Dark build swaps them for its duration. */
interface PlanInk { INK: string; WEAK_INK: string; DIM: string; FLOOR_FILL: string; FLOOR_STROKE: string; CONTENTS_FILL: string; CONTENTS_STROKE: string; WARN: string; PAPER: string; ROOM_LABEL: string; AREA_LABEL: string }
const CLASSIC_PLAN_INK: PlanInk = { INK, WEAK_INK, DIM, FLOOR_FILL, FLOOR_STROKE, CONTENTS_FILL, CONTENTS_STROKE, WARN, PAPER, ROOM_LABEL, AREA_LABEL };
function usePlanInk(k: PlanInk): void {
  ({ INK, WEAK_INK, DIM, FLOOR_FILL, FLOOR_STROKE, CONTENTS_FILL, CONTENTS_STROKE, WARN, PAPER, ROOM_LABEL, AREA_LABEL } = k);
}

/** A sheet style's tokens as the plan's colours. */
function planInkFor(style: 'light' | 'dark'): PlanInk {
  const t = sheetTokens(style);
  const mix = (a: SheetRgb, b: SheetRgb, k: number): string => cssColor([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]);
  return {
    INK: cssColor(t.ink), WEAK_INK: cssColor(t.index), DIM: cssColor(t.dim), FLOOR_FILL: mix(t.panel, t.rule, 0.35),
    FLOOR_STROKE: cssColor(t.rule), CONTENTS_FILL: mix(t.panel, t.rule, 0.7), CONTENTS_STROKE: mix(t.rule, t.dim, 0.4),
    WARN: cssColor(t.warn), PAPER: cssColor(t.paper), ROOM_LABEL: cssColor(t.ink), AREA_LABEL: mix(t.ink, t.dim, 0.4),
  };
}

/**
 * Minimum RENDERED wall (poché) thickness, metres. A typical stud wall is
 * ≥ ~0.09 m; the trace's 5 cm cell-floor strip reads toy-like at sheet scale,
 * so the drawn poché is rounded UP to this minimum (the stroke symmetrically
 * widens the traced strip). The MEASURED thickness stays in the footer —
 * rendering convention, never a measurement claim.
 */
export const MIN_WALL_RENDER_M = 0.1;

/** Gutter (px) reserved above / left of the plan for the dimension lines. */
const DIM_GUTTER = 18;

/** Floor-fill regions smaller than this (m²) carry no in-plan area label. */
export const MIN_ROOM_LABEL_M2 = 3;

/**
 * Draw the furniture / contents islands the extractor lifted out of the wall
 * poché as light grey hints (the architectural convention for loose room
 * contents). Set to false to omit them from the sheet entirely — they are
 * never drawn as walls either way.
 */
export const SHOW_CONTENTS_HINTS = true;

/**
 * Reconcile the gross floor-region ring areas to the net scanned floor area.
 *
 * The region rings are vectorised from the CLOSED, simplified floor mask (holes
 * healed, boundary rounded outward), so their summed polygon area is a GROSS
 * extent that can exceed `floorAreaM2` (measured on the OPEN presence mask —
 * net scanned cells). A region breakdown that sums to MORE than the stated
 * floor area is incoherent, so we return a single multiplicative factor (≤ 1)
 * that scales every region down proportionally to make the breakdown sum equal
 * the floor area. Returns 1 when there is nothing to reconcile (no floor area,
 * no regions, or the raw sum already fits within the floor area) — the factor
 * never scales a region UP.
 */
export function regionAreaReconcileScale(
  rawRegionAreasM2: readonly number[],
  floorAreaM2: number | null,
): number {
  if (floorAreaM2 == null || floorAreaM2 <= 0 || rawRegionAreasM2.length === 0) return 1;
  let sum = 0;
  for (const a of rawRegionAreasM2) sum += a;
  if (sum <= floorAreaM2 || sum <= 0) return 1;
  return floorAreaM2 / sum;
}

/**
 * Remove characters XML 1.0 cannot carry in any form, escaped or not: the C0
 * controls other than tab, newline and carriage return, and U+FFFE / U+FFFF.
 * A name pasted from a PDF or a terminal can hold them, and a strict XML parser
 * rejects the whole document at the first one.
 */
function stripXmlIllegal(s: string): string {
  return s.replaceAll(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

/** XML-escape a string for safe insertion into SVG text / attributes. */
export function escapeXml(s: string): string {
  return stripXmlIllegal(s)
    .replaceAll(/&/g, '&amp;')
    .replaceAll(/</g, '&lt;')
    .replaceAll(/>/g, '&gt;')
    .replaceAll(/"/g, '&quot;')
    .replaceAll(/'/g, '&#39;');
}

/** Greedy word-wrap (the footer has no DOM to measure text with). */
function wrapText(s: string, maxChars: number): string[] {
  // A no-break space groups the digits of one figure and never breaks.
  const words = s.split(/[^\S\u00A0]+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const cand = line ? `${line} ${w}` : w;
    if (cand.length > maxChars && line) {
      lines.push(line);
      line = w;
    } else {
      line = cand;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Roughly how wide `s` is in a Helvetica-like face, in px: no metrics exist here. */
export function estimatedWidth(s: string, fontPx: number): number {
  let em = 0;
  for (const ch of s) {
    if (/[ijlI.,:;'|!()\[\]/ \u00A0ftr-]/.test(ch)) em += 0.3;
    else if (/[mwMW%]/.test(ch)) em += 0.85;
    else if (/[A-ZÀ-Þ]/.test(ch)) em += 0.7;
    else em += 0.555;
  }
  return em * fontPx;
}

/** A round-number scale-bar length ≤ maxLen, in the bar's own unit. */
function niceBar(maxLen: number): number {
  if (maxLen <= 0) return 0;
  const pow = Math.pow(10, Math.floor(Math.log10(maxLen)));
  for (const mult of [5, 2, 1]) {
    const v = mult * pow;
    if (v <= maxLen) return v;
  }
  return pow;
}

/** "10.0 m (32.8 ft)" or "32.8 ft (10.0 m)" per unit system. */
function lengthLabel(metres: number, unitSystem: PlanUnitSystem): string {
  const ft = toFeet(metres);
  const { fx } = words;
  return unitSystem === 'imperial'
    ? `${fx(ft, 1)} ${foot.label} (${fx(metres, 1)} m)`
    : `${fx(metres, 1)} m (${fx(ft, 1)} ${foot.label})`;
}

/** "141.0 m² (1518 sq ft)" or "1518 sq ft (141.0 m²)" per unit system. */
function areaLabel(m2: number, unitSystem: PlanUnitSystem): string {
  const sf = toSqFeet(m2);
  const { fx } = words;
  const sq = sqFootLabel();
  return unitSystem === 'imperial'
    ? `${fx(sf, 0)} ${sq} (${fx(m2, 1)} m²)`
    : `${fx(m2, 1)} m² (${fx(sf, 0)} ${sq})`;
}

/** A 45° dimension tick (architectural convention) centred on (x, y). */
function dimTick(x: number, y: number): string {
  const t = 3.2;
  return `M${(x - t).toFixed(1)} ${(y + t).toFixed(1)} L${(x + t).toFixed(1)} ${(y - t).toFixed(1)} `;
}

/** Build one SVG path `d` string from a set of rings (closed subpaths). */
function ringsPath(rings: ReadonlyArray<Ring>, px: (x: number) => number, py: (y: number) => number): string {
  let d = '';
  for (const ring of rings) {
    ring.forEach((p, i) => {
      d += `${i === 0 ? 'M' : 'L'}${px(p[0]).toFixed(1)} ${py(p[1]).toFixed(1)} `;
    });
    d += 'Z ';
  }
  return d.trim();
}

/** Area-weighted centroid of a simple polygon ring (plan metres). */
function ringCentroid(ring: Ring): readonly [number, number] {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    const w = x1 * y2 - x2 * y1;
    a += w;
    cx += (x1 + x2) * w;
    cy += (y1 + y2) * w;
  }
  if (Math.abs(a) < 1e-12) return ring[0];
  return [cx / (3 * a), cy / (3 * a)];
}

/** Ray-cast point-in-polygon (plan metres). Boundary cases need no rigour
 * here — the test only decides label placement / hole grouping. */
function pointInRing(p: readonly [number, number], ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Short single-unit area text: "12.3 m²" or "132 sq ft" per unit system. */
function areaShort(m2: number, unitSystem: PlanUnitSystem): string {
  return unitSystem === 'imperial'
    ? `${words.fx(toSqFeet(m2), 0)} ${sqFootLabel()}`
    : `${words.fx(m2, 1)} m²`;
}

/** "4.21 × 3.05 m" or "13.8 × 10.0 ft": a room's width and depth between its wall faces. */
function roomSizeLabel(size: readonly [number, number], unitSystem: PlanUnitSystem): string {
  const { fx, t } = words;
  return unitSystem === 'imperial'
    ? `${t('roomSize', { w: fx(toFeet(size[0]), 1), d: fx(toFeet(size[1]), 1) })} ${foot.label}`
    : `${t('roomSize', { w: fx(size[0], 2), d: fx(size[1], 2) })} m`;
}

type SheetOpening = NonNullable<FloorPlanModel['openings']>[number];

/** The plan symbol of one opening in a wall: x, y, w and h are its box on the sheet, `across` a wall that runs left to right. */
function openingSymbol(o: Pick<SheetOpening, 'kind' | 'open'>, x: number, y: number, w: number, h: number, across: boolean): string {
  const line = (k: number): string => (across
    ? `M${x.toFixed(2)} ${(y + h * k).toFixed(2)} h${w.toFixed(2)} `
    : `M${(x + w * k).toFixed(2)} ${y.toFixed(2)} v${h.toFixed(2)} `);
  const ends = across
    ? `M${x.toFixed(2)} ${y.toFixed(2)} v${h.toFixed(2)} M${(x + w).toFixed(2)} ${y.toFixed(2)} v${h.toFixed(2)} `
    : `M${x.toFixed(2)} ${y.toFixed(2)} h${w.toFixed(2)} M${x.toFixed(2)} ${(y + h).toFixed(2)} h${w.toFixed(2)} `;
  let lines = o.open ? '' : line(0.5);
  if (o.kind === 'window') lines = line(0) + line(0.5) + line(1);
  const pad = 0.6;
  const cut = across ? [x, y - pad, w, h + 2 * pad] : [x - pad, y, w + 2 * pad, h];
  return `<rect x="${cut[0].toFixed(2)}" y="${cut[1].toFixed(2)}" width="${cut[2].toFixed(2)}" height="${cut[3].toFixed(2)}" fill="${PAPER}"/>`
    + `<path d="${(ends + lines).trim()}" fill="none" stroke="${INK}" stroke-width="0.7"/>`;
}

/** What the wall and opening symbols mean, in one row that starts at `x`. */
function planLegend(x: number, y: number, room: number): string {
  const { t } = words;
  const items: readonly [string, FloorPlanKey][] = [
    [`<rect x="0" y="-8" width="24" height="8" fill="${INK}"/>`, 'legendBoth'],
    [`<rect x="0" y="-5" width="24" height="1.6" fill="${INK}"/>`, 'legendOne'],
    [openingSymbol({ kind: 'window', open: false }, 0, -8, 24, 8, true), 'legendWindow'],
    [openingSymbol({ kind: 'door', open: true }, 0, -8, 24, 8, true), 'legendOpen'],
    [openingSymbol({ kind: 'door', open: false }, 0, -8, 24, 8, true), 'legendDoor'],
  ];
  const widths = items.map(([, key]) => 30 + estimatedWidth(t(key), 10) + 18);
  const squeeze = Math.min(1, room / widths.reduce((a, b) => a + b, 0));
  let at = 0;
  const drawn = items.map(([mark, key], i) => {
    const g = `<g transform="translate(${at.toFixed(1)} 0)">${mark}<text x="30" y="-0.5" font-size="10" fill="${INK}">${escapeXml(t(key))}</text></g>`;
    at += widths[i];
    return g;
  });
  return `<g class="plan-legend" transform="translate(${x} ${y}) scale(${squeeze.toFixed(3)})">${drawn.join('')}</g>`;
}

/**
 * Render the floor-plan sheet to an SVG string. Plan-metre coordinates fit a
 * padded drawing area with Y flipped (up = +h2 in the scan's own local frame
 * — NOT true north; the footer says so).
 */
export function floorPlanSvg(model: FloorPlanModel, opts: FloorPlanSvgOptions = {}): string {
  // The sheet's language and number style hold for this synchronous build.
  const previous = words;
  const previousFoot = foot;
  words = planWords(opts.locale ?? ENGLISH);
  foot = footForScale(opts.linearUnit);
  try {
    // Light and Dark swap the colours for this synchronous build; Classic, or no style, is the sheet as before.
    if (opts.style !== 'light' && opts.style !== 'dark') return floorPlanSvgDrawn(model, opts);
    usePlanInk(planInkFor(opts.style));
    try {
      return floorPlanSvgDrawn(model, opts);
    } finally {
      usePlanInk(CLASSIC_PLAN_INK);
    }
  } finally {
    words = previous;
    foot = previousFoot;
  }
}

function floorPlanSvgDrawn(model: FloorPlanModel, opts: FloorPlanSvgOptions): string {
  // A plan drawn from fitted walls holds centimetres, so its sheet is larger.
  const fitted = model.openings !== undefined;
  const W = Math.max(360, Math.floor(opts.width ?? (fitted ? 1120 : 720)));
  const unitSystem: PlanUnitSystem = opts.unitSystem === 'imperial' ? 'imperial' : 'metric';
  const titleH = 54;
  const pad = 36;
  const [minX, minY, maxX, maxY] = model.bbox;
  const planW = Math.max(1e-6, maxX - minX);
  const planD = Math.max(1e-6, maxY - minY);

  // Rendered-poché rounding (see MIN_WALL_RENDER_M): computed up front so the
  // footer can carry the honest note when the rounding fires.
  const measuredWallM = model.wallThicknessM ?? Math.max(model.cellSizeM, 0.05);
  const pocheRounded = !fitted && model.wallRings.length > 0 && measuredWallM < MIN_WALL_RENDER_M;

  // ── Wall confidence partition: OUTER rings observed below the threshold
  //    render as yellow-tinted poché ("interpolated from sparse evidence");
  //    hole rings follow their containing outer so punching stays correct.
  //    Coarse and honest — a boundary-sample statistic, not survey confidence. ──
  const fracs = model.wallRingObservedFrac;
  const hasFracs = fracs.length === model.wallRings.length;
  const strongRings: Ring[] = [];
  const weakRings: Ring[] = [];
  {
    const outers: number[] = [];
    const holesIdx: number[] = [];
    model.wallRings.forEach((r, i) => (ringSignedArea(r) > 0 ? outers : holesIdx).push(i));
    const weakOuter = new Set(
      outers.filter((i) => hasFracs && fracs[i] < OBSERVED_FRAC_MIN),
    );
    if (weakOuter.size === 0) {
      strongRings.push(...model.wallRings);
    } else {
      for (const i of outers) {
        (weakOuter.has(i) ? weakRings : strongRings).push(model.wallRings[i]);
      }
      for (const h of holesIdx) {
        const p = model.wallRings[h][0];
        let best = -1, bestA = Infinity;
        for (const o of outers) {
          if (!pointInRing(p, model.wallRings[o])) continue;
          const a = ringSignedArea(model.wallRings[o]);
          if (a < bestA) { bestA = a; best = o; }
        }
        (best >= 0 && weakOuter.has(best) ? weakRings : strongRings).push(model.wallRings[h]);
      }
    }
  }

  // ── Approximate floor-region areas (the floor-fill regions the extractor
  //    kept — scanned-floor extents, NOT wall-graph rooms; said so below).
  //    Only labelled when NO segmented rooms exist — once roomDetect.ts has
  //    real wall-bounded rooms, those carry the labels and the schedule. ──
  //
  //    Coherence guard (v0.4.6): the region rings are vectorised from the
  //    CLOSED, simplified floor mask — closing heals furniture/occlusion holes
  //    and simplification rounds the boundary OUTWARD, so the rings' polygon
  //    area is a GROSS extent that can (and did: 106.6 m² vs a 94.4 m² floor)
  //    exceed the headline `floorAreaM2`, which is measured on the OPEN
  //    presence mask (net scanned cells). A region sum larger than the stated
  //    floor area is incoherent on an honesty-first sheet. When the raw region
  //    sum overshoots the net floor area we scale every region proportionally
  //    so the breakdown sums to the floor area exactly — the relative extents
  //    (which region is bigger) stay honest, and no figure ever exceeds the
  //    headline. Never scales UP (a smaller-than-floor sum is left as-is).
  const rawRegionAreasM2 =
    model.rooms.length > 0 || model.roomSegmentation === 'open-space'
      ? []
      : model.floorRings.map((r) => Math.abs(ringSignedArea(r))).filter((a) => a > 0.01);
  // One scale factor (≤ 1) reconciling the gross region rings to the net floor
  // area — applied to BOTH the footer sum and the in-plan per-region labels so
  // the sheet never shows two different areas for the same region.
  const regionAreaScale = regionAreaReconcileScale(rawRegionAreasM2, model.floorAreaM2);
  const regionAreasM2 = rawRegionAreasM2.map((a) => a * regionAreaScale);

  // The standing experimental note leads the footer — the sheet must carry the
  // same caveat the panel button shows.
  // Each line keeps its English sentence beside it: the bold warning style
  // below is chosen from the English words, so a translated line keeps it.
  const { t } = words;
  const en = englishPlanWords();
  const said = (key: FloorPlanKey, params?: Record<string, string | number>): FooterLine =>
    ({ text: t(key, params), en: en.t(key, params) });
  const modelLines: FooterLine[] =
    (words.lang === 'en' && words.style === 'point') || !model.notes || model.notes.length !== model.reasons.length
      ? model.reasons.map((r) => ({ text: r, en: r }))
      : model.notes.map((n, i) => ({ text: planNoteText(n), en: model.reasons[i] }));
  const footerReasons: FooterLine[] = [said('experimental'), ...modelLines];
  if (pocheRounded) {
    footerReasons.push(said('pocheMin', { min: words.fx(MIN_WALL_RENDER_M, 2), measured: words.fx(measuredWallM, 2) }));
  }
  if (regionAreasM2.length > 0) {
    footerReasons.push(said('regions', { list: regionAreasM2.map((a) => areaShort(a, unitSystem)).join(words.style === 'comma' ? '; ' : ', ') }));
  }
  // Room schedule (rooms from the wall-graph flood fill — areas measured on
  // the region mask, doors kept distinct, unknown gaps never closed). Printed
  // ONLY for the 'rooms' outcome — the open-space / unsegmented cases print an
  // honest single line instead of a fabricated numbered schedule.
  if (model.rooms.length > 0) {
    footerReasons.push(said(fitted ? 'lineSchedule' : 'schedule', {
      list: model.rooms.map((r, i) => t('scheduleItem', { i: i + 1, area: areaShort(r.areaM2, unitSystem) })
        + (r.sizeM ? ` (${roomSizeLabel(r.sizeM, unitSystem)})` : '')).join(' · '),
    }));
  } else if (model.roomSegmentation === 'open-space') {
    footerReasons.push(said('openSpace', { area: areaShort(model.openSpaceAreaM2, unitSystem) }));
  }
  if (weakRings.length > 0) {
    footerReasons.push(said('tinted', { pct: Math.round(OBSERVED_FRAC_MIN * 100) }));
  }

  // Footer: dims + scale bar + frame note + (wrapped) reasons. Wrap width is
  // sized for ~5.2 px/char at the footer font over the sheet's inner width.
  const wrapChars = Math.max(40, Math.floor((W - 2 * pad) / 5.2));
  const reasonLines = footerReasons.flatMap((r) => wrapText(r.text, wrapChars));
  // The rooms' own total stands for the area: the scanned floor also counts terraces and stairs outside.
  const roomsTotal = fitted && model.rooms.length > 0 ? model.rooms.reduce((sum, room) => sum + room.areaM2, 0) : null;
  const legendH = fitted ? 26 : 0;
  const turnLines = fitted && model.turnedRad !== undefined
    ? wrapText(t('orientationTurned', { axis: model.pageUp ?? '+Y', deg: words.fx(Math.abs((model.turnedRad * 180) / Math.PI), 1) }), wrapChars)
    : [t('orientation')];
  const footerH = 64 + legendH + (turnLines.length - 1) * 14 + reasonLines.length * 14;

  const drawW = W - 2 * pad;
  // The dimension lines live in a gutter above / left of the plan.
  const drawTop = titleH + DIM_GUTTER;
  const targetDrawH = Math.max(180, Math.round(drawW * (planD / planW)));
  const drawH = Math.min(fitted ? 900 : 560, targetDrawH);
  const scale = Math.min(drawW / planW, drawH / planD);
  const usedW = planW * scale;
  const usedH = planD * scale;
  const offX = pad + (drawW - usedW) / 2;
  const offY = drawTop + (drawH - usedH) / 2;
  // A real sheet carries a title block bottom-right (title / dims / area /
  // scale / date); the honest empty sheet does not pretend to be a sheet.
  const titleBlockH = model.wallRings.length > 0 ? 88 : 0;
  const totalH = drawTop + drawH + footerH + titleBlockH;

  // plan-metre (x east, y north) → SVG px (y flipped so +h2 is up).
  const px = (x: number): number => offX + (x - minX) * scale;
  const py = (y: number): number => offY + (maxY - y) * scale;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${totalH}" width="${W}" height="${totalH}" font-family="Helvetica, Arial, sans-serif">`,
    `<rect x="0" y="0" width="${W}" height="${totalH}" fill="${PAPER}"/>`,
  );

  // ── Title ──
  const title = escapeXml((opts.title ?? t('defaultTitle')).trim() || t('defaultTitle'));
  // Claim-accurate subtitle: "wall-graph reconstruction" only when the walls
  // really were re-extruded from the centerline graph; still a preview.
  let kind = model.fromWallGraph ? t('kindGraph') : t('kindTrace');
  if (fitted) kind = t('kindLines');
  parts.push(
    `<text x="${pad}" y="28" font-size="18" font-weight="bold" fill="${INK}">${title}</text>`,
    `<text x="${pad}" y="46" font-size="11" fill="${DIM}">${escapeXml(t('subtitle', { kind }))}</text>`,
  );

  if (model.wallRings.length === 0) {
    parts.push(
      `<text x="${pad}" y="${drawTop + 40}" font-size="12" fill="${WARN}">${escapeXml(words.t('noWalls'))}</text>`,
    );
  } else {
    // ── Scanned-floor interior (light), under the walls ──
    if (model.floorRings.length > 0) {
      parts.push(
        `<path d="${ringsPath(model.floorRings, px, py)}" fill="${FLOOR_FILL}" stroke="${FLOOR_STROKE}" stroke-width="0.75" stroke-linejoin="round"/>`,
      );
    }
    // ── Furniture / contents hints (light grey, under the walls) ──
    if (SHOW_CONTENTS_HINTS && model.contentRings.length > 0) {
      parts.push(
        `<path d="${ringsPath(model.contentRings, px, py)}" fill="${CONTENTS_FILL}" stroke="${CONTENTS_STROKE}" stroke-width="0.75" stroke-linejoin="round"/>`,
      );
    }
    // ── Wall poché: ALL wall rings in one nonzero-winding fill, so wall
    //    strips render solid with their holes punched and every door gap in
    //    the mask stays a real white gap on the sheet. The stroke widens the
    //    traced strip symmetrically so the RENDERED wall thickness rounds up
    //    to the 0.10 m architectural minimum (MIN_WALL_RENDER_M) — a 5 cm
    //    cell-floor trace reads toy-like otherwise. Geometry is untouched, a
    //    1 m doorway loses at most ~2.5 cm per jamb, the measured thickness
    //    stays in the footer, and walls already at/above the minimum keep a
    //    hairline outline only. ──
    const renderWallM = Math.max(measuredWallM, MIN_WALL_RENDER_M);
    const strokeWallM = pocheRounded ? renderWallM - measuredWallM : 0.02;
    const wallStrokePx = fitted ? 0.3 : Math.max(1, Math.min(6, strokeWallM * scale));
    if (strongRings.length > 0) {
      parts.push(
        `<path class="wall-poche" d="${ringsPath(strongRings, px, py)}" fill="${INK}" stroke="${INK}" stroke-width="${wallStrokePx.toFixed(2)}" stroke-linejoin="round"/>`,
      );
    }
    // Yellow-tinted poché: rings whose outline is mostly gap-closing
    // interpolation, not observed returns (see the footer note).
    if (weakRings.length > 0) {
      parts.push(
        `<path class="wall-weak" d="${ringsPath(weakRings, px, py)}" fill="${WEAK_INK}" stroke="${WEAK_INK}" stroke-width="${wallStrokePx.toFixed(2)}" stroke-linejoin="round"/>`,
      );
    }
    if (model.openings && model.openings.length > 0) {
      parts.push(`<g class="plan-openings">${model.openings.map((o) => {
        const [[ox0, oy0], , [ox1, oy1]] = o.ring;
        return openingSymbol(o, px(ox0), py(oy1), (ox1 - ox0) * scale, (oy1 - oy0) * scale, o.axis === 0);
      }).join('')}</g>`);
    }
    // ── Door-leaf symbols: one quarter-circle swing arc per CLASSIFIED
    //    doorway (jamb evidence on both sides) — leaf from one jamb, radius =
    //    clear gap width, opening toward the plan centre. A drawing symbol
    //    (approximate by design), not a hinge-side or swing claim. ──
    if (model.doorways.length > 0) {
      const cxm = (minX + maxX) / 2;
      const cym = (minY + maxY) / 2;
      const arcs: string[] = [];
      for (const g of model.doorways) {
        const w = Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]);
        if (!(w > 0)) continue;
        const ux = (g.b[0] - g.a[0]) / w, uy = (g.b[1] - g.a[1]) / w;
        // Perpendicular toward the plan centre — doors usually draw opening
        // into the room; with no room graph this is the honest approximation.
        let nx = -uy, ny = ux;
        if ((cxm - g.a[0]) * nx + (cym - g.a[1]) * ny < 0) { nx = -nx; ny = -ny; }
        const tip: readonly [number, number] = [g.a[0] + nx * w, g.a[1] + ny * w];
        const ax = px(g.a[0]), ay = py(g.a[1]);
        const bx = px(g.b[0]), by = py(g.b[1]);
        const tx = px(tip[0]), ty = py(tip[1]);
        // Sweep so the arc bulges away from the hinge jamb (screen coords).
        const cross = (tx - ax) * (by - ay) - (ty - ay) * (bx - ax);
        const sweep = cross > 0 ? 1 : 0;
        const r = (w * scale).toFixed(1);
        arcs.push(
          `<path class="door-arc" d="M${ax.toFixed(1)} ${ay.toFixed(1)} L${tx.toFixed(1)} ${ty.toFixed(1)} A${r} ${r} 0 0 ${sweep} ${bx.toFixed(1)} ${by.toFixed(1)}"/>`,
        );
      }
      if (arcs.length > 0) {
        parts.push(
          `<g class="door-arcs" fill="none" stroke="${INK}" stroke-width="0.9">${arcs.join('')}</g>`,
        );
      }
    }
    // ── Unknown wall gaps: facing wall ends WITHOUT square jamb evidence —
    //    unscanned or unclassifiable. Drawn as a light dashed line so the
    //    plan reads "the wall may continue here, the scan can't say";
    //    classified doorways stay genuine openings (nothing drawn). ──
    if (model.unknownGaps.length > 0) {
      let d = '';
      for (const g of model.unknownGaps) {
        d += `M${px(g.a[0]).toFixed(1)} ${py(g.a[1]).toFixed(1)} L${px(g.b[0]).toFixed(1)} ${py(g.b[1]).toFixed(1)} `;
      }
      parts.push(
        `<path d="${d.trim()}" fill="none" stroke="${DIM}" stroke-width="1.4" stroke-dasharray="5 4" stroke-linecap="round"/>`,
      );
    }
    // ── Dimension lines (architectural convention): overall width above the
    //    plan and overall depth on its left — extension lines off the plan
    //    corners, 45° tick marks at the dimension-line ends, the measurement
    //    written on the line. Same numbers as the footer's "Overall" line. ──
    const x0 = px(minX), x1 = px(maxX);
    const yT = py(maxY), yB = py(minY);
    const dimY = offY - 12;
    const dimX = offX - 12;
    let dd = '';
    dd += `M${x0.toFixed(1)} ${(yT - 2).toFixed(1)} L${x0.toFixed(1)} ${(dimY - 4).toFixed(1)} `;
    dd += `M${x1.toFixed(1)} ${(yT - 2).toFixed(1)} L${x1.toFixed(1)} ${(dimY - 4).toFixed(1)} `;
    dd += `M${x0.toFixed(1)} ${dimY.toFixed(1)} L${x1.toFixed(1)} ${dimY.toFixed(1)} `;
    dd += dimTick(x0, dimY) + dimTick(x1, dimY);
    dd += `M${(x0 - 2).toFixed(1)} ${yT.toFixed(1)} L${(dimX - 4).toFixed(1)} ${yT.toFixed(1)} `;
    dd += `M${(x0 - 2).toFixed(1)} ${yB.toFixed(1)} L${(dimX - 4).toFixed(1)} ${yB.toFixed(1)} `;
    dd += `M${dimX.toFixed(1)} ${yT.toFixed(1)} L${dimX.toFixed(1)} ${yB.toFixed(1)} `;
    dd += dimTick(dimX, yT) + dimTick(dimX, yB);
    const dimLabelY = (dimY - 4).toFixed(1);
    const depthLabelX = (dimX - 4).toFixed(1);
    const depthLabelY = ((yT + yB) / 2).toFixed(1);
    parts.push(
      `<g class="plan-dims"><path d="${dd.trim()}" fill="none" stroke="${INK}" stroke-width="0.55"/>`,
      `<text x="${((x0 + x1) / 2).toFixed(1)}" y="${dimLabelY}" font-size="10" text-anchor="middle" fill="${INK}">${escapeXml(lengthLabel(model.widthM, unitSystem))}</text>`,
      `<text x="${depthLabelX}" y="${depthLabelY}" font-size="10" text-anchor="middle" fill="${INK}" transform="rotate(-90 ${depthLabelX} ${depthLabelY})">${escapeXml(lengthLabel(model.depthM, unitSystem))}</text></g>`,
    );
    // ── Room labels: "Room N · 12.3 m²" at each segmented room's pole of
    //    inaccessibility (roomDetect.ts guarantees the anchor is inside the
    //    region, so no centroid check is needed). Drawn only when the text
    //    fits the room's extent; the footer schedule always carries the full
    //    list, so a too-small room loses its in-plan label, not its claim. ──
    if (model.rooms.length > 0) {
      const labels: string[] = [];
      model.rooms.forEach((room, i) => {
        const txt = words.t('roomLabel', { i: i + 1, area: areaShort(room.areaM2, unitSystem) });
        const wPx = txt.length * 5.6 + 6;
        let rMinX = Infinity, rMinY = Infinity, rMaxX = -Infinity, rMaxY = -Infinity;
        for (const [x, y] of room.ring) {
          if (x < rMinX) rMinX = x;
          if (x > rMaxX) rMaxX = x;
          if (y < rMinY) rMinY = y;
          if (y > rMaxY) rMaxY = y;
        }
        if ((rMaxX - rMinX) * scale < wPx || (rMaxY - rMinY) * scale < 14) return;
        const size = room.sizeM ? roomSizeLabel(room.sizeM, unitSystem) : '';
        const two = size !== '' && (rMaxY - rMinY) * scale >= 30;
        // A rectangular room's label sits in its middle.
        const lx = room.sizeM ? (rMinX + rMaxX) / 2 : room.label[0];
        const ly = room.sizeM ? (rMinY + rMaxY) / 2 : room.label[1];
        labels.push(
          `<text x="${px(lx).toFixed(1)}" y="${(py(ly) + (two ? -2.5 : 3.5)).toFixed(1)}" text-anchor="middle">${escapeXml(txt)}</text>`,
        );
        if (two) labels.push(`<text x="${px(lx).toFixed(1)}" y="${(py(ly) + 10.5).toFixed(1)}" text-anchor="middle" font-weight="normal">${escapeXml(size)}</text>`);
      });
      if (labels.length > 0) {
        parts.push(
          `<g class="room-labels" font-size="10" font-weight="bold" fill="${ROOM_LABEL}">${labels.join('')}</g>`,
        );
      }
    }
    // ── Approximate region area labels, centred in floor-fill regions large
    //    enough to carry them (≥ MIN_ROOM_LABEL_M2 and the text fits inside
    //    the region's extent with its centroid inside the polygon). These are
    //    scanned-floor regions, not wall-graph rooms — the footer says so.
    //    Skipped when real rooms exist (their labels supersede these). ──
    // Open-space label: ONE honest "Open space · ~N m²" at the largest
    // floor-fill region's interior point, in place of the scattered region
    // areas — the floor is essentially one connected space, not many rooms.
    if (model.rooms.length === 0 && model.roomSegmentation === 'open-space') {
      let big: Ring | null = null;
      let bigA = 0;
      for (const ring of model.floorRings) {
        const a = ringSignedArea(ring);
        if (a > bigA) { bigA = a; big = ring; }
      }
      if (big) {
        const c = ringCentroid(big);
        const anchor = pointInRing(c, big) ? c : big[0];
        const txt = words.t('openSpaceLabel', { area: areaShort(model.openSpaceAreaM2, unitSystem) });
        parts.push(
          `<g class="room-labels open-space" font-size="11" font-weight="bold" fill="${ROOM_LABEL}"><text x="${px(anchor[0]).toFixed(1)}" y="${(py(anchor[1]) + 4).toFixed(1)}" text-anchor="middle">${escapeXml(txt)}</text></g>`,
        );
      }
    }
    // Approximate region-area labels — only for the 'unsegmented' fallback
    // (no rooms, no dominant open space). The 'rooms' and 'open-space' cases
    // carry their own labels above.
    if (model.rooms.length === 0 && model.roomSegmentation === 'unsegmented') {
      const labels: string[] = [];
      for (const ring of model.floorRings) {
        // Same reconcile scale as the footer sum — the in-plan label and the
        // footer must report one coherent area per region (never > floor area).
        const aM2 = Math.abs(ringSignedArea(ring)) * regionAreaScale;
        if (aM2 < MIN_ROOM_LABEL_M2) continue;
        const c = ringCentroid(ring);
        if (!pointInRing(c, ring)) continue; // centroid outside a concave region
        const txt = `≈ ${areaShort(aM2, unitSystem)}`;
        // Fit check (no DOM to measure with): ~5.6 px/char at font 10.
        const wPx = txt.length * 5.6 + 6;
        let rMinX = Infinity, rMinY = Infinity, rMaxX = -Infinity, rMaxY = -Infinity;
        for (const [x, y] of ring) {
          if (x < rMinX) rMinX = x;
          if (x > rMaxX) rMaxX = x;
          if (y < rMinY) rMinY = y;
          if (y > rMaxY) rMaxY = y;
        }
        if ((rMaxX - rMinX) * scale < wPx || (rMaxY - rMinY) * scale < 14) continue;
        labels.push(
          `<text x="${px(c[0]).toFixed(1)}" y="${(py(c[1]) + 3.5).toFixed(1)}" text-anchor="middle">${escapeXml(txt)}</text>`,
        );
      }
      if (labels.length > 0) {
        parts.push(
          `<g class="room-areas" font-size="10" fill="${AREA_LABEL}">${labels.join('')}</g>`,
        );
      }
    }
  }

  // ── Extent of the traced walls (primary unit per the caller's unit system) ──
  // Empty model ⇒ no dims line and no scale bar: a 0.0 m × 0.0 m label and a
  // bar scaled off the degenerate 1e-6 bbox guard (it would read "2e-7 m")
  // are fabricated figures on a sheet whose whole point is honesty.
  let sheetBarText = '';
  if (model.wallRings.length > 0) {
    const dimY = drawTop + drawH + 26;
    // Floor area: from the scanned-floor presence mask (the floor-fill
    // polygon's own region) — NEVER the bbox product, which would overstate
    // an L-shaped or partially scanned interior.
    let floorAreaTxt = '';
    if (roomsTotal !== null) floorAreaTxt = ` · ${words.t('roomsTotal', { area: areaLabel(roomsTotal, unitSystem) })}`;
    else if (model.floorAreaM2 != null) floorAreaTxt = words.t('floorAreaInline', { area: areaLabel(model.floorAreaM2, unitSystem) });
    const overallLine = words.t('overall', { w: lengthLabel(model.widthM, unitSystem), d: lengthLabel(model.depthM, unitSystem) });
    // The scale bar sits at the right end of the same row. The line keeps its
    // place in the sheet and is fitted to the space left of the bar (or of the
    // sheet edge when there is none) once the bar is placed.
    let dimRight = W - pad;
    const dimIdx = parts.length;
    parts.push('');
    const pushDimLine = (): void => {
      const line = `${overallLine}${floorAreaTxt}`;
      const room = Math.floor(dimRight - 8 - pad);
      const fit = estimatedWidth(line, 12) > room
        ? ` textLength="${room}" lengthAdjust="spacingAndGlyphs"` : '';
      parts[dimIdx] = `<text x="${pad}" y="${dimY}" font-size="12" fill="${INK}"${fit}>${escapeXml(line)}</text>`;
    };

    // ── Scale bar (round number in the primary unit) ──
    const maxBarM = Math.max(planW, planD) / 4;
    if (maxBarM > 0 && scale > 0) {
      let barLen: number, barM: number, barText: string;
      if (unitSystem === 'imperial') {
        barLen = niceBar(toFeet(maxBarM));
        barM = barLen / foot.perMetre;
        barText = `${withDecimalMark(words.style, String(barLen))} ${foot.label}`;
      } else {
        barLen = niceBar(maxBarM);
        barM = barLen;
        barText = `${withDecimalMark(words.style, String(barLen))} m`;
      }
      if (barLen > 0) sheetBarText = barText;
      if (barLen > 0) {
        const barPx = barM * scale;
        const bx = W - pad - barPx;
        const by = drawTop + drawH + 18;
        dimRight = bx;
        parts.push(
          `<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barPx.toFixed(1)}" height="6" fill="${INK}"/>`,
          `<text x="${(bx + barPx).toFixed(1)}" y="${(by - 4).toFixed(1)}" font-size="10" text-anchor="end" fill="${INK}">${escapeXml(barText)}</text>`,
        );
      }
    }
    pushDimLine();
  }

  // ── Local-frame note + the model's honesty caveats ──
  let fy = drawTop + drawH + 46;
  if (fitted) {
    fy += 4;
    parts.push(planLegend(pad, fy, W - 2 * pad));
    fy += 22;
    // The scan axis that points up the unturned page, top right.
    const turn = model.turnedRad ?? 0;
    const ax = W - pad - 16;
    const tip = (k: number): string => `${(ax + Math.sin(turn) * k).toFixed(1)} ${(30 - Math.cos(turn) * k).toFixed(1)}`;
    const barb = (side: number): string => `${(ax + Math.sin(turn) * 8 + side * Math.cos(turn) * 4).toFixed(1)} ${(30 - Math.cos(turn) * 8 + side * Math.sin(turn) * 4).toFixed(1)}`;
    parts.push(
      `<g class="plan-arrow"><path d="M${tip(-16)} L${tip(16)} M${barb(-1)} L${tip(16)} L${barb(1)}" fill="none" stroke="${INK}" stroke-width="1.1"/>`
      + `<text x="${(ax + 12).toFixed(1)}" y="44" font-size="9" fill="${INK}">${model.pageUp ?? '+Y'}</text></g>`,
    );
  }
  for (const line of turnLines) {
    parts.push(
      `<text x="${pad}" y="${fy}" font-size="10" fill="${DIM}">${escapeXml(line)}</text>`,
    );
    fy += 14;
  }
  fy += 3;
  for (const reason of footerReasons) {
    // The suitability + experimental caveats must never be skimmed past.
    // Chosen from the English sentence, so a translated line keeps its weight.
    const warn = /not for construction|no plan extracted|requires visual validation/i.test(reason.en);
    for (const line of wrapText(reason.text, wrapChars)) {
      parts.push(
        `<text x="${pad}" y="${fy}" font-size="${warn ? 10 : 9.5}" ${warn ? 'font-weight="bold"' : ''} fill="${warn ? WARN : DIM}">${escapeXml(line)}</text>`,
      );
      fy += 14;
    }
  }

  // ── Title block (bottom-right, like a real sheet): title / traced-wall extent /
  //    area / scale / date. The scale ratio is NOMINAL (96 dpi CSS pixels) —
  //    the graphic bar above is the trustworthy scale reference. ──
  if (model.wallRings.length > 0) {
    const tbW = 232;
    const tbH = 76;
    const tbX = W - pad - tbW;
    const tbY = totalH - tbH - 8;
    const rawTitle = (opts.title ?? words.t('defaultTitle')).trim() || words.t('defaultTitle');
    const tbTitle = rawTitle.length > 34 ? `${rawTitle.slice(0, 33)}…` : rawTitle;
    // 1 m = 96/0.0254 CSS px at 1:1 ⇒ nominal ratio = 3779.5 / (px per m).
    const ratio = scale > 0 ? Math.max(5, Math.round(3779.5 / scale / 5) * 5) : 0;
    const scaleTxt =
      (ratio > 0 ? words.t('scaleRatio', { ratio }) : words.t('scaleSeeBar')) +
      (sheetBarText ? words.t('scaleBar', { bar: sheetBarText }) : '');
    const dateTxt = (opts.dateText ?? new Date().toISOString().slice(0, 10)).trim();
    let areaTxt = words.t('floorAreaNone');
    if (roomsTotal !== null) areaTxt = words.t('roomsTotal', { area: areaLabel(roomsTotal, unitSystem) });
    else if (model.floorAreaM2 != null) areaTxt = words.t('floorArea', { area: areaLabel(model.floorAreaM2, unitSystem) });
    const overallTxt = words.t('overall', { w: lengthLabel(model.widthM, unitSystem), d: lengthLabel(model.depthM, unitSystem) });
    const previewNote = words.t('previewNote', { date: dateTxt });
    // A line can run past the box (the sheet has no font metrics to wrap
    // by); one estimated wider than the box is squeezed to its width. This
    // covers the traced-wall extent line in every language as well.
    const room = tbW - 16;
    const fitBox = (line: string): string =>
      estimatedWidth(line, 8.5) > room ? ` textLength="${room}" lengthAdjust="spacingAndGlyphs"` : '';
    parts.push(
      `<g class="title-block">` +
        `<rect x="${tbX}" y="${tbY}" width="${tbW}" height="${tbH}" fill="${PAPER}" stroke="${INK}" stroke-width="1"/>` +
        `<line x1="${tbX}" y1="${tbY + 21}" x2="${tbX + tbW}" y2="${tbY + 21}" stroke="${INK}" stroke-width="0.55"/>` +
        `<text x="${tbX + 8}" y="${tbY + 15}" font-size="11" font-weight="bold" fill="${INK}">${escapeXml(tbTitle)}</text>` +
        `<text x="${tbX + 8}" y="${tbY + 34}" font-size="8.5" fill="${INK}"${fitBox(overallTxt)}>${escapeXml(overallTxt)}</text>` +
        `<text x="${tbX + 8}" y="${tbY + 46}" font-size="8.5" fill="${INK}"${fitBox(areaTxt)}>${escapeXml(areaTxt)}</text>` +
        `<text x="${tbX + 8}" y="${tbY + 58}" font-size="8.5" fill="${INK}"${fitBox(scaleTxt)}>${escapeXml(scaleTxt)}</text>` +
        `<text x="${tbX + 8}" y="${tbY + 70}" font-size="8.5" fill="${DIM}"${fitBox(previewNote)}>${escapeXml(previewNote)}</text>` +
        `</g>`,
    );
  }

  parts.push('</svg>');
  return parts.join('');
}
