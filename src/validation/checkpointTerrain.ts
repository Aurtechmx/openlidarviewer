/**
 * checkpointTerrain.ts: surveyed checkpoints against the terrain on screen.
 *
 * Each checkpoint is placed on the displayed terrain grid by the cell that
 * contains it, the same placement the exported DEM uses: the grid's lower-left
 * corner is the world origin plus `originH1, originH2`, rows run north, and a
 * point on a cell edge belongs to the cell above or to the right of it. The
 * cell's height is read as it is, with no interpolation between cells.
 *
 * Status per checkpoint:
 * - `returned`: the cell has a height;
 * - `nodata`: the cell is inside the grid but has no height. It stays in the
 *   eligible count and never enters a figure as zero;
 * - `outside`: the position is outside the grid;
 * - `rejected`: the line could not be read.
 *
 * Only checkpoints whose usage is `independent` enter the accuracy figures.
 * Control, registration, tuning and hand-corrected points are listed with their
 * differences but kept out, and a point with no readable usage is kept out too.
 * An independent checkpoint whose ID appears on any other line of the file
 * gives no accuracy figure: listed with another usage it is not independent,
 * and listed twice it may be counted twice.
 */

import { checkpointAccuracy, referenceUncertaintyFromValue, type CheckpointResult, type CheckpointUsage, type ReferenceUncertaintyMeaning } from './checkpointAccuracy';
import type { CheckpointRow } from './checkpointCsv';

/** The parts of a displayed terrain grid the sampler reads. */
export interface CheckpointGrid {
  readonly z: ArrayLike<number>;
  readonly coverage: ArrayLike<number>;
  readonly selection?: ArrayLike<number>;
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  readonly originH1: number;
  readonly originH2: number;
}

export type CheckpointStatus = 'returned' | 'nodata' | 'outside' | 'rejected';

export interface CheckpointSample {
  readonly row: CheckpointRow;
  readonly status: CheckpointStatus;
  readonly col: number | null;
  readonly gridRow: number | null;
  /** Terrain height at the checkpoint in the scan's vertical frame, or null. */
  readonly terrainZ: number | null;
  /** Terrain minus survey, or null. */
  readonly difference: number | null;
  readonly provenance: 'measured' | 'interpolated' | null;
  /** True when the checkpoint counts toward the accuracy figures. */
  readonly eligible: boolean;
  /** Whether |difference| is within the tolerance; null with no tolerance or no height. */
  readonly withinTolerance: boolean | null;
}

/** Fewest returned independent checkpoints for an accuracy figure, pooled and per stratum. */
export const CHECKPOINT_MIN_SAMPLE = 20;

/** Place each checkpoint on the grid and read the terrain height under it. */
export function sampleCheckpoints(
  grid: CheckpointGrid,
  worldOrigin: { readonly x: number; readonly y: number; readonly z: number },
  rows: readonly CheckpointRow[],
  tolerance: number | null,
): CheckpointSample[] {
  const { cols, rows: nRows, cellSizeM, originH1, originH2 } = grid;
  return rows.map((row) => {
    const base = { row, col: null, gridRow: null, terrainZ: null, difference: null, provenance: null, withinTolerance: null };
    if (row.problem !== null) return { ...base, status: 'rejected' as const, eligible: false };
    const independent = row.usage === 'independent';
    const col = Math.floor((row.x - worldOrigin.x - originH1) / cellSizeM);
    const r = Math.floor((row.y - worldOrigin.y - originH2) / cellSizeM);
    if (col < 0 || r < 0 || col >= cols || r >= nRows) return { ...base, status: 'outside' as const, eligible: false };
    const i = r * cols + col;
    const cov = grid.coverage[i];
    const zLocal = grid.z[i];
    const inSelection = !grid.selection || grid.selection[i] !== 0;
    if (!cov || !inSelection || !Number.isFinite(zLocal)) {
      return { ...base, col, gridRow: r, status: 'nodata' as const, eligible: independent };
    }
    const terrainZ = zLocal + worldOrigin.z;
    const difference = terrainZ - row.z;
    return {
      row,
      col,
      gridRow: r,
      status: 'returned' as const,
      terrainZ,
      difference,
      provenance: cov === 2 ? ('measured' as const) : ('interpolated' as const),
      eligible: independent,
      withinTolerance: tolerance === null ? null : Math.abs(difference) <= tolerance,
    };
  });
}

export interface CheckpointSummary {
  readonly total: number;
  readonly rejected: number;
  readonly outside: number;
  /** Inside the grid, by usage. */
  readonly notIndependent: number;
  /** Independent checkpoints inside the grid: the denominator. */
  readonly eligible: number;
  readonly returned: number;
  readonly nodata: number;
  /** Eligible checkpoints within the tolerance, or null with no tolerance. */
  readonly withinTolerance: number | null;
  /** Pooled and per-stratum figures over the returned eligible checkpoints. */
  readonly accuracy: CheckpointResult;
}

/** Counts and accuracy figures for a set of samples. */
export function summariseCheckpoints(
  samples: readonly CheckpointSample[],
  tolerance: number | null,
  sigmaMeaning: ReferenceUncertaintyMeaning,
): CheckpointSummary {
  const inside = samples.filter((s) => s.status === 'returned' || s.status === 'nodata');
  const eligible = inside.filter((s) => s.eligible);
  const returned = eligible.filter((s) => s.status === 'returned');
  // Every other line of the file that names a returned checkpoint's ID goes in
  // with the usage it states, whatever its status, so the leakage, usage and
  // duplicate-ID rules of checkpointAccuracy see the whole file. These lines
  // carry no height; those rules refuse before any height is read.
  const returnedIds = new Set(returned.map((s) => s.row.id));
  const inFigure = new Set<CheckpointSample>(returned);
  const sameId = samples.filter((s) => !inFigure.has(s) && returnedIds.has(s.row.id));
  const accuracy = checkpointAccuracy(
    [
      ...returned.map((s) => ({
        id: s.row.id,
        measured: s.terrainZ!,
        reference: s.row.z,
        usage: 'independent' as const,
        ...(s.row.stratum ? { stratum: s.row.stratum } : {}),
        referenceUncertainty: s.row.sigma === null ? null : referenceUncertaintyFromValue(s.row.sigma, sigmaMeaning, 'checkpoint file'),
      })),
      ...sameId.map((s) => ({
        id: s.row.id,
        measured: NaN,
        reference: s.row.z,
        // An unreadable usage goes in as written, so it is refused as unknown.
        usage: (s.row.usage ?? s.row.usageText) as CheckpointUsage,
        referenceUncertainty: null,
      })),
    ],
    { minSample: CHECKPOINT_MIN_SAMPLE, minStratumSample: CHECKPOINT_MIN_SAMPLE },
  );
  return {
    total: samples.length,
    rejected: samples.filter((s) => s.status === 'rejected').length,
    outside: samples.filter((s) => s.status === 'outside').length,
    notIndependent: inside.length - eligible.length,
    eligible: eligible.length,
    returned: returned.length,
    nodata: eligible.length - returned.length,
    withinTolerance: tolerance === null ? null : returned.filter((s) => s.withinTolerance).length,
    accuracy,
  };
}

const csvField = (v: string): string => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const fixed = (v: number | null, d: number): string => (v === null ? '' : v.toFixed(d));

/** One row per checkpoint, in file order, as UTF-8 CSV text. */
export function checkpointResultsCsv(samples: readonly CheckpointSample[], decimals: number): string {
  const lines = ['line,id,x,y,surveyed_z,usage,stratum,status,terrain_z,terrain_minus_survey,cell_height,in_accuracy,within_tolerance'];
  for (const s of samples) {
    const r = s.row;
    lines.push([
      String(r.line),
      csvField(r.id),
      Number.isFinite(r.x) ? String(r.x) : '',
      Number.isFinite(r.y) ? String(r.y) : '',
      Number.isFinite(r.z) ? String(r.z) : '',
      csvField(r.usage ?? `not read: ${r.usageText}`),
      csvField(r.stratum ?? ''),
      s.status,
      fixed(s.terrainZ, decimals),
      fixed(s.difference, decimals),
      s.provenance ?? '',
      s.eligible && s.status === 'returned' ? 'yes' : 'no',
      s.withinTolerance === null ? '' : s.withinTolerance ? 'yes' : 'no',
    ].join(','));
  }
  return lines.join('\n') + '\n';
}
