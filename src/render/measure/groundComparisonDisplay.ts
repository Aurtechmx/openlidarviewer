/**
 * groundComparisonDisplay.ts
 *
 * What a ground comparison says and draws. The workbench rows, the hover line,
 * the section image and the CSV all read the same formatted figures from here.
 * Heights are drawn in the section's own units and printed in the
 * Measurements panel's unit system when the unit is known (metres, feet, or US
 * survey feet on a scan in them), in source units marked unverified otherwise.
 */
import type { ProfileRenderingContext } from './profileSectionRenderer';
import type { UnitSystem } from './types';
import { feetPerMetre, unitLabel, type FootKind } from './format';
import { profileDataToScreen, type ProfileView, type ProfileViewport } from './profileViewTransform';

type GroundSupport = 'both' | 'publisher' | 'olv' | 'none';

/** A finished comparison. Heights are on the section's height axis; NaN is no ground return. */
export interface GroundComparison {
  readonly chainage: Float64Array;
  /** Where the first station's cell begins; each station's cell is `cellSize` long and follows the one before. */
  readonly firstEdge: number;
  /** The line's length. Nothing is stated outside 0 to this. */
  readonly lineLength: number;
  readonly publisher: Float64Array;
  readonly olv: Float64Array;
  /** Metres per vertical unit, or null when it is not known. */
  readonly verticalToMetres: number | null;
  /** Metres per horizontal unit, or null when it is not known. */
  readonly horizontalToMetres: number | null;
  readonly scanName: string;
  /** The recorded credit of the scan's provider, or null. */
  readonly provider: string | null;
  readonly cellSize: number;
  readonly aggregation: string;
  /** The SMRF settings that ran, in source units. */
  readonly settings: {
    readonly maxWindowCells: number;
    readonly slope: number;
    readonly elevationThresholdM: number;
    readonly maxElevationThresholdM?: number;
    readonly scalingFactorM?: number;
    readonly floorPercentile?: number;
    readonly openingMode?: string;
    readonly structuringElement?: string;
  };
  readonly margin: number;
  readonly returns: number;
  readonly publisherReturns: number;
  readonly olvReturns: number;
  /** Withheld returns left out of both, or null when the file carries no flags. */
  readonly withheldExcluded: number | null;
  /** How the returns were read from a streamed file. Absent for a scan held whole. */
  readonly sourceRead?: string;
}

export const ONLY_PUBLISHER = 'Only publisher ground available';
export const ONLY_OLV = 'Only OLV ground available';
export const NO_GROUND = 'No ground in either method';
export const DIFFERENCE_LABEL = 'OLV minus publisher';
export const CANDIDATE_NOTE = 'A terrain feature on these lines is a candidate for human interpretation. Neither line was checked against survey control.';

/** Span rows shown on screen and in the image; the CSV has every station. */
const MAX_SPANS = 12;

export function groundSupport(publisher: number, olv: number): GroundSupport {
  if (Number.isFinite(publisher)) return Number.isFinite(olv) ? 'both' : 'publisher';
  return Number.isFinite(olv) ? 'olv' : 'none';
}

/** The unit system a comparison is printed in; metres when absent. */
export interface GroundUnits {
  readonly system: UnitSystem;
  /** The foot imperial figures read in: the scan's height foot, international when absent. */
  readonly foot?: FootKind;
}

const METRIC: GroundUnits = { system: 'metric' };

/** Display units per metre, the printed label and the CSV column suffix. */
function shown(u: GroundUnits): { perMetre: number; label: string; column: string } {
  if (u.system !== 'imperial') return { perMetre: 1, label: 'm', column: 'm' };
  const foot = u.foot ?? 'intl';
  return { perMetre: feetPerMetre(foot), label: unitLabel('imperial', foot), column: foot === 'us' ? 'us_ft' : 'ft' };
}

function unitText(text: string, known: boolean, u: GroundUnits = METRIC): string {
  return known ? `${text} ${shown(u).label}` : `${text} (unit unverified)`;
}

/** `0.00 m`, `+0.25 m`, `−0.25 m`. `difference` is in metres when `known`, printed in `u`. */
export function formatGroundDifference(difference: number, known: boolean, u: GroundUnits = METRIC): string {
  const size = Math.abs(known ? difference * shown(u).perMetre : difference).toFixed(2);
  const sign = Number(size) === 0 ? '' : difference > 0 ? '+' : '−';
  return unitText(`${sign}${size}`, known, u);
}

/** One place's reading: the signed difference, or which method has a height. */
export function groundReading(publisher: number, olv: number, verticalToMetres: number | null, u: GroundUnits = METRIC): string {
  switch (groundSupport(publisher, olv)) {
    case 'publisher': return ONLY_PUBLISHER;
    case 'olv': return ONLY_OLV;
    case 'none': return NO_GROUND;
    case 'both': return formatGroundDifference((olv - publisher) * (verticalToMetres ?? 1), verticalToMetres !== null, u);
  }
}

/** A machine value: the number to a micrometre, never rounded for reading. Blank where there is none. */
function machine(value: number): string {
  if (!Number.isFinite(value)) return '';
  const text = value.toFixed(6);
  return Number(text) === 0 ? '0.000000' : text;
}

function lengthText(value: number, toMetres: number | null, u: GroundUnits = METRIC): string {
  return unitText((toMetres === null ? value : value * toMetres * shown(u).perMetre).toFixed(2), toMetres !== null, u);
}

/** The part of station `i`'s cell that lies on the line. */
function cellSpan(c: GroundComparison, i: number): { from: number; to: number } {
  const on = (x: number): number => Math.min(c.lineLength, Math.max(0, x));
  return { from: on(c.firstEdge + i * c.cellSize), to: on(c.firstEdge + (i + 1) * c.cellSize) };
}

/** The station whose cell holds `chainage`, or -1 off the line or off every station's cell. */
function stationAt(c: GroundComparison, chainage: number): number {
  const n = c.chainage.length;
  if (n === 0 || !(chainage >= 0 && chainage <= c.lineLength)) return -1;
  const at = (chainage - c.firstEdge) / c.cellSize;
  // The far edge of the last cell belongs to it.
  const i = at === n ? n - 1 : Math.floor(at);
  return i >= 0 && i < n ? i : -1;
}

/** The comparison at one distance along the line, for the hover line. */
export function groundReadingAt(c: GroundComparison, chainage: number, u: GroundUnits = METRIC): string | null {
  const i = stationAt(c, chainage);
  if (i < 0) return null;
  const reading = groundReading(c.publisher[i]!, c.olv[i]!, c.verticalToMetres, u);
  return groundSupport(c.publisher[i]!, c.olv[i]!) === 'both' ? `${DIFFERENCE_LABEL} ${reading}` : reading;
}

interface Span { readonly from: number; readonly to: number; readonly support: GroundSupport; readonly min: number; readonly max: number }

function spans(c: GroundComparison): Span[] {
  const out: Span[] = [];
  for (let i = 0; i < c.chainage.length; i++) {
    const support = groundSupport(c.publisher[i]!, c.olv[i]!);
    const d = support === 'both' ? c.olv[i]! - c.publisher[i]! : Number.NaN;
    const { from, to } = cellSpan(c, i);
    const last = out.at(-1);
    if (last && last.support === support) {
      out[out.length - 1] = { ...last, to, min: Math.min(last.min, d), max: Math.max(last.max, d) };
    } else out.push({ from, to, support, min: d, max: d });
  }
  return out;
}

function rangeText(min: number, max: number, c: GroundComparison, u: GroundUnits): string {
  const known = c.verticalToMetres !== null;
  const scale = c.verticalToMetres ?? 1;
  const lo = formatGroundDifference(min * scale, known, u);
  const hi = formatGroundDifference(max * scale, known, u);
  // An unverified unit is stated once per range.
  return lo === hi ? lo : `${known ? lo : lo.split(' ')[0]!} to ${hi}`;
}

interface GroundComparisonRow { readonly label: string; readonly value: string }

/** The two methods, what they share, and who supplied the scan. */
export function groundMethodRows(c: GroundComparison, u: GroundUnits = METRIC): GroundComparisonRow[] {
  const s = c.settings;
  const z = c.verticalToMetres;
  const length = (value: number, toMetres: number | null): string =>
    toMetres === null ? value.toFixed(2) : lengthText(value, toMetres, u);
  const settings = [
    `cell ${length(c.cellSize, c.horizontalToMetres)}`,
    `maximum window ${s.maxWindowCells} cells`,
    `slope ${s.slope}`,
    `base tolerance ${length(s.elevationThresholdM, z)}`,
    ...(s.maxElevationThresholdM !== undefined ? [`tolerance limit ${length(s.maxElevationThresholdM, z)}`] : []),
    `slope scaling ${length(s.scalingFactorM ?? 0, z)}`,
    `floor percentile ${s.floorPercentile ?? 0}`,
    `${s.openingMode ?? 'cut-surface'} opening`,
    `${s.structuringElement ?? 'square'} element`,
    ...(z === null || c.horizontalToMetres === null ? ['units unverified, so the filter read source units as metres'] : []),
  ];
  const n = (v: number): string => v.toLocaleString('en-US');
  return [
    { label: 'Publisher ground', value: `class 2 returns as stored in ${c.scanName}, ${n(c.publisherReturns)} of ${n(c.returns)}` },
    { label: 'OLV ground', value: `SMRF without class labels, ${n(c.olvReturns)} of ${n(c.returns)}; ${settings.join(', ')}` },
    {
      label: 'Both methods',
      value: `same returns and grid, ${c.aggregation} of each cell, no interpolation, ${lengthText(c.margin, c.horizontalToMetres, u)} around the line; `
        + (c.sourceRead ? `${c.sourceRead}; ` : '')
        + (c.withheldExcluded === null ? 'the file has no flags, so Withheld returns could not be left out' : `${n(c.withheldExcluded)} Withheld left out`),
    },
    { label: 'Provider', value: c.provider ?? 'not recorded for this file' },
  ];
}

/** What the comparison found: the difference range, then each span of one support. */
export function groundResultRows(c: GroundComparison, u: GroundUnits = METRIC): GroundComparisonRow[] {
  const all = spans(c);
  const both = all.filter((s) => s.support === 'both');
  let supported = 0;
  for (let i = 0; i < c.chainage.length; i++) if (groundSupport(c.publisher[i]!, c.olv[i]!) === 'both') supported++;
  const rows: GroundComparisonRow[] = [{
    label: DIFFERENCE_LABEL,
    value: supported === 0
      ? 'unavailable: no place on the line has ground from both methods'
      : `${rangeText(Math.min(...both.map((s) => s.min)), Math.max(...both.map((s) => s.max)), c, u)} at ${supported} of ${c.chainage.length} stations`,
  }];
  for (const s of all.slice(0, MAX_SPANS)) {
    const text = s.support === 'publisher' ? ONLY_PUBLISHER : s.support === 'olv' ? ONLY_OLV : s.support === 'none' ? NO_GROUND : rangeText(s.min, s.max, c, u);
    const scale = c.horizontalToMetres === null ? 1 : c.horizontalToMetres * shown(u).perMetre;
    const at = (x: number): string => (x * scale).toFixed((s.to - s.from) * scale < 1 ? 2 : 1);
    rows.push({ label: `${at(s.from)} to ${unitText(at(s.to), c.horizontalToMetres !== null, u)}`, value: text });
  }
  if (all.length > MAX_SPANS) rows.push({ label: 'More spans', value: `${all.length - MAX_SPANS}, listed by station in the returns export` });
  return rows;
}

export function groundComparisonRows(c: GroundComparison, u: GroundUnits = METRIC): GroundComparisonRow[] {
  return [...groundResultRows(c, u), ...groundMethodRows(c, u), { label: 'Reading it', value: CANDIDATE_NOTE }];
}

/** Every figure and every method line, as plain text. */
export function groundComparisonText(c: GroundComparison, u: GroundUnits = METRIC): string {
  return groundComparisonRows(c, u).map((r) => `${r.label}: ${r.value}`).join('\n') + '\n';
}

/** Break a line at spaces, so it fits an image's width. */
export function wrapWords(text: string, max: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + word.length + 1 > max) { out.push(line); line = word; }
    else line = line === '' ? word : `${line} ${word}`;
  }
  if (line !== '') out.push(line);
  return out;
}

/** The legend the section image prints under the plot. */
export function groundComparisonLegend(c: GroundComparison, maxChars: number, u: GroundUnits = METRIC): { caption: string; lines: string[] } {
  const spansText = groundResultRows(c, u);
  const lines = [
    'Solid line: publisher ground. Dashed line: OLV ground. Strip at the top: grey both, orange only publisher, blue only OLV, blank neither.',
    spansText.slice(1).map((r) => `${r.label}: ${r.value}`).join('; '),
    ...groundMethodRows(c, u).map((r) => `${r.label}: ${r.value}`),
    CANDIDATE_NOTE,
  ];
  return { caption: `${spansText[0]!.label}: ${spansText[0]!.value}`, lines: lines.flatMap((l) => wrapWords(l, maxChars)) };
}

/**
 * One row per station. The numeric columns are unrounded figures in `u` (the
 * column names say which) when the unit is known, source units otherwise;
 * `reading` is the rounded display text.
 */
export function groundComparisonCsv(c: GroundComparison, u: GroundUnits = METRIC): string {
  const k = shown(u);
  const h = c.horizontalToMetres === null ? 'unverified_units' : k.column;
  const v = c.verticalToMetres === null ? 'unverified_units' : k.column;
  const rows = [`chainage_${h},publisher_height_${v},olv_height_${v},olv_minus_publisher_${v},reading`];
  for (let i = 0; i < c.chainage.length; i++) {
    const reading = groundReading(c.publisher[i]!, c.olv[i]!, c.verticalToMetres, u);
    const both = groundSupport(c.publisher[i]!, c.olv[i]!) === 'both';
    const z = c.verticalToMetres === null ? 1 : c.verticalToMetres * k.perMetre;
    rows.push([
      machine(c.chainage[i]! * (c.horizontalToMetres === null ? 1 : c.horizontalToMetres * k.perMetre)),
      machine(c.publisher[i]! * z),
      machine(c.olv[i]! * z),
      both ? machine((c.olv[i]! - c.publisher[i]!) * z) : '',
      reading,
    ].join(','));
  }
  return rows.join('\n') + '\n';
}

const PUBLISHER_INK = 'rgb(214, 106, 20)';
const OLV_INK = 'rgb(46, 134, 222)';
const BOTH_INK = 'rgb(140, 140, 146)';
const STRIP_PX = 4;

/** Draw both lines and the support strip over a plot whose transform is already set. */
export function drawGroundComparison(
  ctx: ProfileRenderingContext & { setLineDash?(segments: number[]): void },
  c: GroundComparison,
  view: ProfileView,
  viewport: ProfileViewport,
): void {
  const p = new Float64Array(2);
  const line = (heights: Float64Array, ink: string, dash: number[]): void => {
    ctx.globalAlpha = 1;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 2;
    ctx.setLineDash?.(dash);
    ctx.beginPath();
    for (let i = 0; i < heights.length; i++) {
      if (!Number.isFinite(heights[i]!)) continue;
      profileDataToScreen(view, viewport, c.chainage[i]!, heights[i]!, p);
      const joined = i > 0 && Number.isFinite(heights[i - 1]!);
      const next = i + 1 < heights.length && Number.isFinite(heights[i + 1]!);
      if (joined) ctx.lineTo(p[0]!, p[1]!);
      else if (next) ctx.moveTo(p[0]!, p[1]!);
      else { // a lone cell is drawn its own width
        const { from, to } = cellSpan(c, i);
        profileDataToScreen(view, viewport, from, heights[i]!, p);
        ctx.moveTo(p[0]!, p[1]!);
        profileDataToScreen(view, viewport, to, heights[i]!, p);
        ctx.lineTo(p[0]!, p[1]!);
      }
    }
    ctx.stroke();
    ctx.setLineDash?.([]);
  };
  line(c.publisher, PUBLISHER_INK, []);
  line(c.olv, OLV_INK, [6, 4]);
  for (const s of spans(c)) {
    if (s.support === 'none') continue;
    profileDataToScreen(view, viewport, s.from, 0, p);
    const x0 = Math.max(0, p[0]!);
    profileDataToScreen(view, viewport, s.to, 0, p);
    const x1 = Math.min(viewport.width, p[0]!);
    if (!(x1 > x0)) continue;
    ctx.fillStyle = s.support === 'both' ? BOTH_INK : s.support === 'publisher' ? PUBLISHER_INK : OLV_INK;
    ctx.fillRect(x0, 0, x1 - x0, STRIP_PX);
  }
}
