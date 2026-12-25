/**
 * profileSightlineDisplay.ts
 *
 * What a finished line of sight says and draws. The panel's text, the plot and
 * the section image read the same figures from here. The ray's line style and
 * its labels carry each interval's state, so colour is never the only sign.
 */
import type { ProfileRenderingContext } from './profileSectionRenderer';
import type { UnitSystem } from './types';
import { formatLength, formatLengthInBandOf, formatLengthsInSharedUnit, type FootKind } from './format';
import { profileDataToScreen, type ProfileDataBounds, type ProfileView, type ProfileViewport } from './profileViewTransform';
import { VISIBILITY_CELL_CAP, VISIBILITY_TOLERANCE_M, visibilityState, type VisibilityGap, type VisibilityInterval, type VisibilityStatus, type VisibilityTrace } from '../../terrain/profileVisibility';

export type SightSurface = 'bare-earth' | 'top';

/** One end of the ray: the surface it stands on and its height above that. */
export interface SightlineEnd {
  readonly surface: SightSurface;
  readonly baseM: number | null;
  readonly offsetM: number;
}

/** A finished line of sight, with what it takes to state and draw it. */
export interface Sightline {
  /** Its cell numbers count within the part of the grid that was read, not the whole grid. */
  readonly trace: VisibilityTrace;
  readonly horizontalToMetres: number;
  readonly verticalToMetres: number;
  /** Added to a grid height, in source units, to read on the plot's height axis. */
  readonly datum: number;
  /** False when the scene has no shared vertical origin, so elevations read in the scene's own frame. */
  readonly onDatum: boolean;
  readonly observer: SightlineEnd;
  readonly target: SightlineEnd;
  readonly obstruction: SightSurface;
  readonly cellM: number;
  /** Why the obstruction surface may be too low in places, or null. */
  readonly limit: string | null;
  /** The same for the surfaces the ends stand on, where it differs from `limit`. */
  readonly endLimits: readonly string[];
  /** What the surfaces were built from. */
  readonly notes: readonly string[];
}

/** The unit system the figures are printed in. */
export interface SightlineUnits {
  readonly system: UnitSystem;
  readonly foot?: FootKind;
}

export interface SightlineRow { readonly label: string; readonly value: string }

export const SIGHTLINE_TITLE = 'Line of sight (experimental)';
export const SIGHTLINE_EXPERIMENTAL = 'Experimental. The result has not been checked against observations in the field.';

export const SURFACE_NAMES: Readonly<Record<SightSurface, string>> = { 'bare-earth': 'bare earth', top: 'top surface' };
const STATE_NAMES: Readonly<Record<VisibilityStatus, string>> = { clear: 'Clear', grazing: 'Grazing', unknown: 'Unknown', blocked: 'Blocked' };
const GAP_TEXT: Readonly<Record<VisibilityGap, string>> = {
  missing: 'no measured height', interpolated: 'height filled from neighbouring cells', masked: 'outside the analysed area', unread: 'not read',
};

/** Interval rows shown in the panel and in the image; the rest are counted. */
export const MAX_INTERVAL_ROWS = 100;
const MAX_IMAGE_INTERVALS = 12;

const METRIC: SightlineUnits = { system: 'metric' };

function length(m: number, u: SightlineUnits): string {
  return formatLength(m, u.system, u.foot);
}

/** Two distances in one unit. */
function range(fromM: number, toM: number, u: SightlineUnits): string {
  return formatLengthsInSharedUnit([fromM, toM], u.system, u.foot).join(' to ');
}

/** A clearance with its sign: above the surface is plus, below it minus. */
export function clearanceText(m: number, u: SightlineUnits = METRIC): string {
  const size = length(Math.abs(m), u);
  if (Number.parseFloat(size) === 0) return size;
  return `${m > 0 ? '+' : '−'}${size}`;
}

/** An elevation in metres or feet, never centimetres or inches. */
function elevation(s: Sightline, gridM: number, u: SightlineUnits): string {
  const z = gridM + s.datum * s.verticalToMetres;
  return formatLengthInBandOf(z, Math.max(1, Math.abs(z)), u.system, u.foot);
}

/** True when a cell read before `enterM` along the line, or any cell when it is left out, has no measured height. */
function hasGap({ contacts: c }: VisibilityTrace, enterM = Infinity): boolean {
  for (let i = 0; i < c.cell.length && c.enterM[i]! < enterM; i++) if (visibilityState(c.state[i]!) === 'unknown') return true;
  return false;
}

/** True when a cell before the first blocker may also rise above the ray. */
function blockerOnlyConfirmed(s: Sightline): boolean {
  return s.limit !== null || hasGap(s.trace, s.trace.firstBlocker!.enterM);
}

/** What the first cell above the ray is called. Call it only when there is one. */
function blockerLabel(s: Sightline): string {
  if (s.trace.status !== 'blocked') return 'First cell above the ray';
  return blockerOnlyConfirmed(s) ? 'First confirmed blocker' : 'First blocker';
}

/**
 * Said of a clearance no larger than the spacing of 32-bit numbers at the
 * line's heights: the grid cannot tell such a clearance from a tie.
 */
function tieNote(s: Sightline, clearanceM: number): string {
  const { startZM, endZM } = s.trace;
  const highest = Math.max(...[startZM, endZM, s.observer.baseM, s.target.baseM].map((z) => Math.abs(z ?? 0))) / s.verticalToMetres;
  const stepM = highest > 0 ? 2 ** (Math.floor(Math.log2(highest)) - 23) * s.verticalToMetres : 0;
  return Math.abs(clearanceM) <= stepM + VISIBILITY_TOLERANCE_M ? ' That is within the step the grid’s heights are stored in, so it may be a tie.' : '';
}

/** The result in words, then every reason the grid leaves returns out. */
export function sightlineHeadline(s: Sightline, u: SightlineUnits = METRIC): string {
  const limits = s.limit !== null && s.trace.reason !== 'surface-limited' ? [s.limit, ...s.endLimits] : s.endLimits;
  return [resultText(s, u), ...limits.map((l) => `${l.charAt(0).toUpperCase()}${l.slice(1)}.`)].join(' ');
}

function resultText(s: Sightline, u: SightlineUnits): string {
  const { trace: t } = s;
  const part = t.complete ? '' : ` Only the first ${VISIBILITY_CELL_CAP.toLocaleString('en-US')} cells were read.`;
  switch (t.status) {
    case 'blocked': {
      const b = t.firstBlocker!;
      const gap = hasGap(t) ? ' Part of the line has no measured height.' : '';
      return `Blocked. The first ${blockerOnlyConfirmed(s) ? 'confirmed ' : ''}cell above the ray is entered ${length(b.enterM, u)} from the start, with a clearance of ${clearanceText(b.clearanceM, u)}.${tieNote(s, b.clearanceM)}${gap}${part}`;
    }
    case 'clear': return `Clear. Every cell on the line is measured and below the ray. The lowest clearance is ${clearanceText(t.minClearanceM!, u)}.${tieNote(s, t.minClearanceM!)}`;
    case 'grazing': return 'Grazing. The ray touches the surface and no cell rises above it.';
    case 'unknown': break;
  }
  switch (t.reason) {
    case 'start-base': return `Unknown. There is no measured ${SURFACE_NAMES[s.observer.surface]} height under the start of the line.`;
    case 'end-base': return `Unknown. There is no measured ${SURFACE_NAMES[s.target.surface]} height under the end of the line.`;
    case 'cap': return `Unknown. The line crosses more than ${VISIBILITY_CELL_CAP.toLocaleString('en-US')} cells, so part of it was not read.`;
    case 'base-limited': return `Unknown. ${t.firstBlocker ? 'A cell read is above the ray' : 'The ray touches the surface'}, but an end of the line stands on the top surface, so the ray may be too low.${part}`;
    case 'surface-limited': return `Unknown. No cell read is above the ray, but ${s.limit ?? 'the surface leaves returns out'}.`;
    default: return 'Unknown. No measured cell is above the ray, but part of the line has no measured height.';
  }
}

function intervalValue(i: VisibilityInterval, u: SightlineUnits): string {
  const why = i.gaps.length > 0 ? `: ${i.gaps.map((g) => GAP_TEXT[g]).join(', ')}` : '';
  const low = i.minClearanceM === null ? '' : `, lowest clearance ${clearanceText(i.minClearanceM, u)}`;
  return `${STATE_NAMES[i.state]}${why}${low}`;
}

/** Each interval of the line in order: its distances from the start, its state and its lowest clearance. */
export function sightlineIntervalRows(s: Sightline, u: SightlineUnits = METRIC, max: number = MAX_INTERVAL_ROWS): SightlineRow[] {
  const all = s.trace.intervals;
  const rows = all.slice(0, max).map((i) => ({
    label: i.toM > i.fromM ? range(i.fromM, i.toM, u) : `At ${length(i.fromM, u)}`,
    value: intervalValue(i, u),
  }));
  return all.length > max ? [...rows, { label: 'More intervals', value: `${(all.length - max).toLocaleString('en-US')} not listed` }] : rows;
}

function endText(s: Sightline, end: SightlineEnd, u: SightlineUnits): string {
  if (end.baseM === null) return `no measured ${SURFACE_NAMES[end.surface]} height here`;
  return `${length(end.offsetM, u)} above ${SURFACE_NAMES[end.surface]} at ${elevation(s, end.baseM, u)}`;
}

/** What the result rests on: both ends, the blocker, the surface and what the model leaves out. */
export function sightlineRows(s: Sightline, u: SightlineUnits = METRIC): SightlineRow[] {
  const t = s.trace;
  const b = t.firstBlocker;
  return [
    { label: 'Observer, start of the line', value: endText(s, s.observer, u) },
    { label: 'Target, end of the line', value: endText(s, s.target, u) },
    { label: 'Obstruction surface', value: `${SURFACE_NAMES[s.obstruction]}, ${s.obstruction === 'top' ? 'highest return of each cell' : 'ground height of each cell'}` },
    ...(b ? [{ label: blockerLabel(s), value: `cell from ${range(b.enterM, b.exitM, u)}, height ${elevation(s, b.obstructionM, u)}, clearance ${clearanceText(b.clearanceM, u)}` }] : []),
    ...(t.minClearanceM !== null ? [{ label: 'Lowest clearance', value: clearanceText(t.minClearanceM, u) }] : []),
    { label: 'Line', value: `${length(t.lengthM, u)}, ${t.contacts.cell.length.toLocaleString('en-US')} cells read` },
    ...(s.onDatum ? [] : [{ label: 'Elevations', value: 'in the scene’s own frame, with no shared vertical origin' }]),
    ...s.notes.map((value) => ({ label: 'Surface', value })),
    { label: 'Model', value: `straight line, one height per ${length(s.cellM, u)} grid cell. Earth curvature, refraction and detail smaller than a cell are left out` },
    { label: 'Status', value: SIGHTLINE_EXPERIMENTAL },
  ];
}

/** What the section image prints under the plot. */
export function sightlineLegendLines(s: Sightline, u: SightlineUnits = METRIC): string[] {
  return [
    `${SIGHTLINE_TITLE}: ${sightlineHeadline(s, u)}`,
    'Ray: solid clear, dotted grazing, dashed unknown, thick blocked. Thin stepped line: the obstruction surface.',
    sightlineIntervalRows(s, u, MAX_IMAGE_INTERVALS).map((r) => `${r.label}: ${r.value}`).join('; '),
    ...sightlineRows(s, u).map((r) => `${r.label}: ${r.value}`),
  ];
}

/** The plot extent that also holds the ray and the surface under it. */
export function boundsWithSightline(b: ProfileDataBounds, s: Sightline | null): ProfileDataBounds {
  if (!s) return b;
  const { trace: t } = s;
  let lo = b.minHeight;
  let hi = b.maxHeight;
  const add = (m: number | null): void => {
    if (m === null || !Number.isFinite(m)) return;
    const h = plotHeight(s, m);
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  };
  add(t.startZM);
  add(t.endZM);
  for (const z of t.contacts.obstructionM) add(z);
  return { minChainage: Math.min(0, b.minChainage), maxChainage: Math.max(b.maxChainage, t.lengthM / s.horizontalToMetres), minHeight: lo, maxHeight: hi };
}

/** Room kept above and below the drawn heights, so the lowest surface clears the terrain strip and the axis figures. */
const PLOT_MARGIN_PX = 24;

/** A fitted view with that room, unchanged without a line of sight. */
export function viewWithSightline(view: ProfileView, viewport: ProfileViewport, s: Sightline | null | undefined): ProfileView {
  if (!s) return view;
  const margin = Math.min(PLOT_MARGIN_PX, viewport.height / 6);
  return { ...view, pxPerHeight: view.pxPerHeight * (1 - (2 * margin) / viewport.height) };
}

function plotHeight(s: Sightline, gridM: number): number {
  return gridM / s.verticalToMetres + s.datum;
}

const SURFACE_INK = 'rgb(150, 150, 156)';
const RAY_STYLE: Readonly<Record<VisibilityStatus, { readonly ink: string; readonly width: number; readonly dash: readonly number[] }>> = {
  clear: { ink: 'rgb(0, 158, 115)', width: 2, dash: [] },
  grazing: { ink: 'rgb(204, 121, 167)', width: 2, dash: [2, 3] },
  unknown: { ink: 'rgb(140, 140, 146)', width: 2, dash: [8, 5] },
  blocked: { ink: 'rgb(213, 94, 0)', width: 4, dash: [] },
};
const LABEL_FONT_PX = 11;
const LABEL_INK = 'rgb(255, 255, 255)';
const LABEL_BACK = 'rgba(20, 22, 26, 0.85)';

type SightlineContext = ProfileRenderingContext & {
  setLineDash?(segments: number[]): void;
  font?: string;
  textAlign?: string;
  textBaseline?: string;
  fillText?(text: string, x: number, y: number): void;
  measureText?(text: string): { width: number };
};

/** Draw the surface under the line, then the ray with each interval in its own style and name. */
export function drawSightline(ctx: SightlineContext, s: Sightline, view: ProfileView, viewport: ProfileViewport): void {
  const { trace: t } = s;
  const p = new Float64Array(2);
  const at = (m: number, gridM: number): [number, number] => {
    profileDataToScreen(view, viewport, m / s.horizontalToMetres, plotHeight(s, gridM), p);
    return [p[0]!, p[1]!];
  };
  ctx.globalAlpha = 1;
  ctx.strokeStyle = SURFACE_INK;
  ctx.lineWidth = 1;
  ctx.setLineDash?.([]);
  ctx.beginPath();
  const { enterM, exitM, obstructionM } = t.contacts;
  for (let i = 0; i < enterM.length; i++) {
    if (!Number.isFinite(obstructionM[i]!)) continue;
    ctx.moveTo(...at(enterM[i]!, obstructionM[i]!));
    const [x, y] = at(exitM[i]!, obstructionM[i]!);
    ctx.lineTo(x, y);
    // The step up or down to the next cell of the line.
    if (i + 1 < enterM.length && enterM[i + 1] === exitM[i] && Number.isFinite(obstructionM[i + 1]!)) ctx.lineTo(...at(enterM[i + 1]!, obstructionM[i + 1]!));
  }
  ctx.stroke();
  if (t.startZM === null || t.endZM === null) return;
  const ray = (m: number): [number, number] => at(m, t.startZM! + (m / t.lengthM) * (t.endZM! - t.startZM!));
  for (const i of t.intervals) {
    const style = RAY_STYLE[i.state];
    const [x0, y0] = ray(i.fromM);
    const [x1, y1] = ray(i.toM);
    ctx.strokeStyle = style.ink;
    ctx.lineWidth = style.width;
    ctx.setLineDash?.([...style.dash]);
    ctx.beginPath();
    if (i.toM > i.fromM) {
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
    } else { // a corner touch is a tick across the ray
      ctx.moveTo(x0, y0 - 5);
      ctx.lineTo(x0, y0 + 5);
    }
    ctx.stroke();
  }
  ctx.setLineDash?.([]);
  if (typeof ctx.fillText !== 'function') return;
  ctx.font = `${LABEL_FONT_PX}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let free = 0;
  for (const i of t.intervals) {
    const [x0, y0] = ray(i.fromM);
    const [x1, y1] = ray(i.toM);
    const name = STATE_NAMES[i.state];
    const w = (ctx.measureText?.(name).width ?? name.length * LABEL_FONT_PX * 0.6) + 8;
    const x = (x0 + x1) / 2;
    // A label that would run into the one before it is left to the text list.
    if (x - w / 2 < free || x + w / 2 > viewport.width) continue;
    const above = (y0 + y1) / 2 - 14;
    const y = above < LABEL_FONT_PX ? above + 28 : above;
    ctx.fillStyle = LABEL_BACK;
    ctx.fillRect(x - w / 2, y - 8, w, 16);
    ctx.fillStyle = LABEL_INK;
    ctx.fillText(name, x, y);
    free = x + w / 2 + 2;
  }
}
