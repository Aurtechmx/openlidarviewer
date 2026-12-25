/**
 * attentionGroups.ts: joins flagged terrain cells into groups.
 *
 * A group is a set of cells at attention level 1, 2 or 3 that share one
 * dominant reason and touch along an edge. Cells that touch only at a corner
 * are in separate groups. Cells whose residual was not computed (level 255) are
 * counted apart and are in no group.
 *
 * The search visits cells in row order, south row first, with a typed queue, so
 * the lowest cell index of a group is the first one met and is its key.
 *
 * Pure: no DOM, no three.js.
 */
import { ATTENTION_NO_DATA, type AttentionBands } from '../export/demAttention';
import { demWrittenMask } from '../export/demEvidence';
import { LIVE_SUPPORT } from '../ground/supportMasks';

export interface InspectionGroup {
  /** Lowest cell index in the group: row × columns + column, south row first. */
  readonly key: number;
  /** Lowest cell index among the cells at the group's highest level. */
  readonly focus: number;
  /** [first column, first row, last column, last row], all included. */
  readonly bounds: readonly [number, number, number, number];
  readonly reason: number;
  /** Cells at level 1, 2 and 3. */
  readonly levelCounts: readonly [number, number, number];
  readonly peak: 1 | 2 | 3;
  readonly cells: number;
  readonly measured: number;
  readonly interpolated: number;
  /** Largest residual in the group, in the unit of the heights. Null when no cell has one. */
  readonly maxResidual: number | null;
}

/** Groups in display order, packed so they move between threads as buffers. */
export interface GroupTable {
  readonly count: number;
  /** {@link GROUP_FIELDS} numbers per group. */
  readonly ints: Int32Array;
  /** NaN where no cell of the group has a residual. */
  readonly maxResidual: Float32Array;
}

export interface AttentionGroups {
  /** 0 outside every group, else the place of the group in the table plus 1. */
  readonly labels: Int32Array;
  readonly table: GroupTable;
}

export const GROUP_FIELDS = 12;
const F = { key: 0, focus: 1, c0: 2, r0: 3, c1: 4, r1: 5, reason: 6, l1: 7, measured: 10, interpolated: 11 } as const;

/** 1 on each cell the DEM writes a height for that also lies in the selected area. */
export function inspectedMask(coverage: ArrayLike<number>, z: ArrayLike<number>, selection: ArrayLike<number> | null): Uint8Array {
  const mask = demWrittenMask(coverage, z);
  if (selection) for (let i = 0; i < mask.length; i++) if (selection[i] === 0) mask[i] = 0;
  return mask;
}

function peakOf(ints: Int32Array, at: number): 1 | 2 | 3 {
  if (ints[at + F.l1 + 2]! > 0) return 3;
  return ints[at + F.l1 + 1]! > 0 ? 2 : 1;
}

/** The group at place `at` of the table. */
export function groupAt(table: GroupTable, at: number): InspectionGroup {
  if (!Number.isInteger(at) || at < 0 || at >= table.count) throw new RangeError(`there is no group ${at}`);
  const o = at * GROUP_FIELDS;
  const v = (f: number): number => table.ints[o + f]!;
  const residual = table.maxResidual[at]!;
  return {
    key: v(F.key),
    focus: v(F.focus),
    bounds: [v(F.c0), v(F.r0), v(F.c1), v(F.r1)],
    reason: v(F.reason),
    levelCounts: [v(F.l1), v(F.l1 + 1), v(F.l1 + 2)],
    peak: peakOf(table.ints, o),
    cells: v(F.measured) + v(F.interpolated),
    measured: v(F.measured),
    interpolated: v(F.interpolated),
    maxResidual: Number.isFinite(residual) ? residual : null,
  };
}

/** Number the groups in row order. Returns how many there are. */
function label(bands: AttentionBands, mask: Uint8Array, labels: Int32Array, cols: number, rows: number): number {
  const { level, reason } = bands;
  const grouped = (i: number): boolean => mask[i] === 1 && level[i]! > 0 && level[i] !== ATTENTION_NO_DATA;
  const queue = new Int32Array(cols * rows);
  let count = 0;
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] !== 0 || !grouped(start)) continue;
    count++;
    const code = reason[start];
    labels[start] = count;
    queue[0] = start;
    let tail = 1;
    const visit = (j: number): void => {
      if (labels[j] !== 0 || !grouped(j) || reason[j] !== code) return;
      labels[j] = count;
      queue[tail++] = j;
    };
    for (let head = 0; head < tail; head++) {
      const i = queue[head]!;
      const c = i % cols;
      const r = (i - c) / cols;
      if (r > 0) visit(i - cols);
      if (c > 0) visit(i - 1);
      if (c < cols - 1) visit(i + 1);
      if (r < rows - 1) visit((r + 1) * cols + c);
    }
  }
  return count;
}

/** Group the flagged cells of `mask`. Groups are ordered by highest level, then size, then lowest key. */
export function groupAttention(
  bands: AttentionBands,
  grid: { readonly cols: number; readonly rows: number; readonly coverage: ArrayLike<number>; readonly residual: ArrayLike<number> },
  mask: Uint8Array,
): AttentionGroups {
  const { cols, rows } = grid;
  const labels = new Int32Array(cols * rows);
  const count = label(bands, mask, labels, cols, rows);
  const ints = new Int32Array(count * GROUP_FIELDS);
  const residual = new Float32Array(count).fill(Number.NaN);
  const best = new Uint8Array(count);
  for (let i = 0; i < labels.length; i++) {
    const at = labels[i]! - 1;
    if (at < 0) continue;
    const o = at * GROUP_FIELDS;
    const c = i % cols;
    const r = (i - c) / cols;
    const lv = bands.level[i]!;
    if (best[at] === 0) {
      ints[o + F.key] = i;
      ints[o + F.c0] = c;
      ints[o + F.r0] = r;
      ints[o + F.c1] = c;
      ints[o + F.reason] = bands.reason[i]!;
    }
    if (lv > best[at]!) {
      best[at] = lv;
      ints[o + F.focus] = i;
    }
    if (c < ints[o + F.c0]!) ints[o + F.c0] = c;
    if (c > ints[o + F.c1]!) ints[o + F.c1] = c;
    ints[o + F.r1] = r;
    ints[o + F.l1 + lv - 1]!++;
    ints[o + (grid.coverage[i] === LIVE_SUPPORT.measured ? F.measured : F.interpolated)]!++;
    const d = grid.residual[i]!;
    if (Number.isFinite(d) && !(residual[at]! >= d)) residual[at] = d;
  }
  const size = (at: number): number => ints[at * GROUP_FIELDS + F.measured]! + ints[at * GROUP_FIELDS + F.interpolated]!;
  // Numbers follow the row order of the keys, so the last comparison is by key.
  const order = Int32Array.from({ length: count }, (_, at) => at).sort((a, b) => best[b]! - best[a]! || size(b) - size(a) || a - b);
  const place = new Int32Array(count + 1);
  const sorted = new Int32Array(ints.length);
  const sortedResidual = new Float32Array(count);
  order.forEach((from, to) => {
    place[from + 1] = to + 1;
    sorted.set(ints.subarray(from * GROUP_FIELDS, (from + 1) * GROUP_FIELDS), to * GROUP_FIELDS);
    sortedResidual[to] = residual[from]!;
  });
  for (let i = 0; i < labels.length; i++) labels[i] = place[labels[i]!]!;
  return { labels, table: { count, ints: sorted, maxResidual: sortedResidual } };
}

export interface GroupFilter {
  /** Lowest highest-level to list. */
  readonly minPeak: 1 | 2 | 3;
  /** Reason code, or null for every reason. */
  readonly reason: number | null;
}

/** Places of the groups the filter lists, in table order. The table is unchanged. */
export function filterGroups(table: GroupTable, filter: GroupFilter): number[] {
  const out: number[] = [];
  for (let at = 0; at < table.count; at++) {
    const o = at * GROUP_FIELDS;
    if (peakOf(table.ints, o) >= filter.minPeak && (filter.reason === null || table.ints[o + F.reason] === filter.reason)) out.push(at);
  }
  return out;
}
