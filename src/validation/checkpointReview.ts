/**
 * checkpointReview.ts: the order, the filters and the words of a checkpoint
 * comparison under review.
 *
 * Everything here reads the frozen comparison and returns row indexes or text.
 * A row index is the place of the checkpoint in the file, from 0. No count or
 * figure is computed, so an order or a filter cannot change one.
 *
 * Pure: no DOM.
 */
import { CHECKPOINT_USAGES, type CheckpointUsage } from './checkpointAccuracy';
import { differenceText, type CheckpointSample } from './checkpointTerrain';

/** What one row of the checkpoint file is called: a line of a table, or a point of a survey file. */
export type CheckpointRowName = 'Line' | 'Point';

/** What the terrain gives at a checkpoint. */
export type CheckpointHeight = 'measured' | 'interpolated' | 'missing' | 'outside' | 'rejected';

export function heightOf(s: CheckpointSample): CheckpointHeight {
  if (s.status === 'returned') return s.provenance ?? 'interpolated';
  return s.status === 'nodata' ? 'missing' : s.status;
}

export const HEIGHT_LABEL: Readonly<Record<CheckpointHeight, string>> = {
  measured: 'Measured cell',
  interpolated: 'Interpolated cell',
  missing: 'No height in the cell',
  outside: 'Outside the terrain',
  rejected: 'Not read',
};

export type UsageFilter = CheckpointUsage | 'unread';

export const USAGE_LABEL: Readonly<Record<UsageFilter, string>> = {
  independent: 'Independent',
  control: 'Control',
  registration: 'Registration',
  'parameter-tuning': 'Parameter tuning',
  'manual-correction': 'Manual correction',
  unread: 'Usage not stated or not read',
};

export const USAGE_FILTERS: readonly UsageFilter[] = [...CHECKPOINT_USAGES, 'unread'];

export const TOLERANCE_LABEL = { within: 'Within the tolerance', past: 'Past the tolerance', none: 'No height to compare' } as const;
export type ToleranceFilter = keyof typeof TOLERANCE_LABEL;

/** The rows to show. Null shows every value. */
export interface CheckpointFilter {
  readonly height: CheckpointHeight | null;
  readonly usage: UsageFilter | null;
  readonly tolerance: ToleranceFilter | null;
}

export const NO_FILTER: CheckpointFilter = { height: null, usage: null, tolerance: null };

function toleranceOf(s: CheckpointSample): ToleranceFilter {
  if (s.withinTolerance === null) return 'none';
  return s.withinTolerance ? 'within' : 'past';
}

/**
 * Row indexes by |difference|, largest first, then those with no difference;
 * equal ones stay in file order. The samples are not moved.
 */
export function orderByDifference(samples: readonly CheckpointSample[]): Uint32Array {
  const size = Float64Array.from(samples, (s) => (s.difference === null ? -1 : Math.abs(s.difference)));
  return Uint32Array.from(samples, (_, i) => i).sort((a, b) => size[b]! - size[a]! || a - b);
}

/** Row indexes in file order. */
export const fileOrder = (samples: readonly CheckpointSample[]): Uint32Array => Uint32Array.from(samples, (_, i) => i);

/** The rows of `order` that pass `f`, in the same order. */
export function filterRows(order: Uint32Array, samples: readonly CheckpointSample[], f: CheckpointFilter): Uint32Array {
  return order.filter((i) => {
    const s = samples[i]!;
    return (f.height === null || heightOf(s) === f.height)
      && (f.usage === null || (s.row.usage ?? 'unread') === f.usage)
      && (f.tolerance === null || toleranceOf(s) === f.tolerance);
  });
}

/** Where the terrain is against the survey. */
export type DifferenceSide = 'above' | 'below' | 'level';

/**
 * The side of a checkpoint with a height. Scan points and terrain cells hold
 * their height above `originZ` as 32-bit floats, so a terrain at exactly the
 * surveyed height can differ from it by one unit in the last place of that
 * height, plus the rounding of the sums in double precision. A difference no
 * larger is `level`.
 */
export function sideOf(s: CheckpointSample, originZ: number): DifferenceSide {
  const d = s.difference!;
  const stored = Math.abs(s.terrainZ! - originZ) * 2 ** -23;
  const sums = 4 * Number.EPSILON * (Math.abs(s.terrainZ!) + Math.abs(s.row.z) + Math.abs(originZ));
  if (Math.abs(d) <= stored + sums) return 'level';
  return d > 0 ? 'above' : 'below';
}

/** "+0.100 m above", "-0.100 m below", "0.000 m, same height"; empty with no difference. */
export function signedDifference(s: CheckpointSample, tolerance: number | null, decimals: number, unit: string, originZ: number): string {
  if (s.difference === null) return '';
  const side = sideOf(s, originZ);
  const difference = `${withSign(s, side, tolerance, decimals)} ${unit}`;
  return side === 'level' ? `${difference}, same height` : `${difference} ${side}`;
}

/** The difference with its sign, and with none when the heights are the same. */
function withSign(s: CheckpointSample, side: DifferenceSide, tolerance: number | null, decimals: number): string {
  const text = differenceText(s, tolerance, decimals);
  if (side === 'above') return `+${text}`;
  const size = text.replace('-', '');
  return side === 'level' ? size : `-${size}`;
}

/** Why a checkpoint has no place on the terrain, or null when it has one. */
export function placeRefusal(s: CheckpointSample, rowName: CheckpointRowName = 'Line'): string | null {
  if (s.status === 'outside') return 'It is outside the terrain, so there is no cell to show.';
  if (s.status === 'rejected') return `The ${rowName.toLowerCase()} was not read: ${s.row.problem ?? 'it holds no position.'}`;
  return null;
}

/** A coordinate for reading, to four decimals: one converted from another unit has more digits than the survey gave. */
const place = (v: number): string => String(Number(v.toFixed(4)));

/** One checkpoint in words, a sentence per fact. Coordinates are in the terrain's unit. */
export function checkpointFacts(s: CheckpointSample, tolerance: number | null, decimals: number, unit: string, originZ: number, rowName: CheckpointRowName = 'Line'): string[] {
  const r = s.row;
  const out: string[] = [];
  const why = placeRefusal(s, rowName);
  if (s.status !== 'rejected') out.push(`X ${place(r.x)}, Y ${place(r.y)}, surveyed height ${place(r.z)} ${unit}.`);
  if (why) out.push(why);
  else if (s.difference === null) out.push(`Column ${s.col!}, row ${s.gridRow!} from the south: the cell has no height, so there is no difference.`);
  else {
    const side = sideOf(s, originZ);
    const comparison = side === 'level' ? 'The two heights are the same, to the rounding of the stored terrain height.' : `The terrain is ${side} the survey.`;
    out.push(
      `Terrain height ${s.terrainZ!.toFixed(decimals)} ${unit} in column ${s.col!}, row ${s.gridRow!} from the south, ${s.provenance === 'measured' ? 'a measured' : 'an interpolated'} cell.`,
      `Terrain minus survey: ${withSign(s, side, tolerance, decimals)} ${unit}. ${comparison}`,
    );
    if (tolerance !== null) out.push(`${s.withinTolerance ? 'Within' : 'Past'} the tolerance of ${tolerance} ${unit}.`);
  }
  out.push(r.usage === null ? `Usage not read: ${r.usageText || 'empty'}.` : `Usage: ${USAGE_LABEL[r.usage].toLowerCase()}.`);
  if (r.stratum) out.push(`Stratum: ${r.stratum}.`);
  return out;
}
