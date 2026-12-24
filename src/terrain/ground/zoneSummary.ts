/**
 * zoneSummary.ts: the grid cells whose centre lies in a zone, and their heights.
 *
 * Rule. A cell counts when its centre is inside the outline or within the edge
 * tolerance of an edge, the rule its points were selected by. A cell the outline
 * only touches does not count, though the terrain grid reports it. The margin
 * read round the area is not on the grid, so it adds no cell.
 *
 * Heights are absolute, in the grid's own height unit. The mean is a
 * compensated sum over the cells with equal weight; it is not weighted by the
 * part of a cell inside the outline.
 *
 * Pure: no DOM.
 */
import { NeumaierSum } from '../../process/numerics';
import { ringBox, ringSelects } from '../../model/planRing';
import { buildPlanEdgeIndex, EDGE_TEST_CEILING, indexedRingSelects } from '../../model/planEdgeIndex';
import type { DtmGrid } from './cellConfidence';

export const ZONE_SUMMARY_METHOD = { id: 'olv.terrain.zone-summary', version: 1 } as const;
export const ZONE_RULE = 'center-included-v1';

/** The part of a terrain grid a summary reads: south-first rows, heights relative to the origin. */
export type ZoneGrid = Pick<DtmGrid, 'z' | 'coverage' | 'cols' | 'rows' | 'cellSizeM' | 'originH1' | 'originH2'>;

export interface ZoneHeights {
  readonly count: number;
  readonly min: number | null;
  readonly max: number | null;
  readonly mean: number | null;
}

export interface ZoneSummary {
  /** Cells whose centre is in the zone: measured, interpolated and missing together. */
  readonly selected: number;
  readonly measured: number;
  readonly interpolated: number;
  readonly missing: number;
  /** Share of the selected cells with a height, or null when none is selected. */
  readonly validFraction: number | null;
  readonly allValid: ZoneHeights;
  readonly measuredOnly: ZoneHeights;
}

/** The grid's own support codes. */
const INTERPOLATED = 1;
const MEASURED = 2;

class Heights {
  private _count = 0;
  private _min = Infinity;
  private _max = -Infinity;
  private readonly _sum = new NeumaierSum();
  add(z: number): void {
    this._count++;
    this._min = Math.min(this._min, z);
    this._max = Math.max(this._max, z);
    this._sum.add(z);
  }
  done(): ZoneHeights {
    if (this._count === 0) return { count: 0, min: null, max: null, mean: null };
    return { count: this._count, min: this._min, max: this._max, mean: this._sum.total / this._count };
  }
}

/**
 * Summarise the cells of `grid` whose centre is in `ring`, an open outline in
 * source coordinates. `origin` is the source position the grid and its heights
 * are relative to. Throws a RangeError when a selected cell has support and no
 * finite height, or a support code the grid does not use.
 */
export function summariseZone(
  grid: ZoneGrid, ring: ReadonlyArray<readonly [number, number]>, edgeTolerance: number, origin: readonly [number, number, number],
): ZoneSummary {
  const { cols, rows, cellSizeM: cell, z, coverage } = grid;
  if (z.length !== cols * rows || coverage.length !== z.length) throw new RangeError(`A grid of ${cols} by ${rows} cells holds ${z.length} heights and ${coverage.length} support codes.`);
  // The ring and the centres on small numbers, as the point test takes them.
  const world = ringBox(Float64Array.from(ring.flat()));
  const [lx, ly] = [Math.floor((world[0] + world[2]) / 2), Math.floor((world[1] + world[3]) / 2)];
  const local = Float64Array.from(ring.flatMap(([x, y]) => [x - lx, y - ly]));
  const [dx, dy] = [origin[0] - lx, origin[1] - ly];
  const index = z.length * ring.length > EDGE_TEST_CEILING ? buildPlanEdgeIndex(local, edgeTolerance) : null;
  const tally = { tests: 0 };
  const inZone = (x: number, y: number): boolean => (index ? indexedRingSelects(index, x, y, tally) : ringSelects(local, x, y, edgeTolerance));

  let measured = 0;
  let interpolated = 0;
  let missing = 0;
  const all = new Heights();
  const own = new Heights();
  for (let r = 0; r < rows; r++) {
    const y = grid.originH2 + (r + 0.5) * cell + dy;
    for (let c = 0; c < cols; c++) {
      if (!inZone(grid.originH1 + (c + 0.5) * cell + dx, y)) continue;
      const i = r * cols + c;
      const support = coverage[i]!;
      if (support === 0) { missing++; continue; }
      if (support !== MEASURED && support !== INTERPOLATED) throw new RangeError(`Grid cell ${i} holds support code ${support}, which the grid does not use.`);
      if (!Number.isFinite(z[i])) throw new RangeError(`Grid cell ${i} is marked as having a height and holds no finite height.`);
      const h = z[i]! + origin[2];
      all.add(h);
      if (support === MEASURED) { measured++; own.add(h); } else interpolated++;
    }
  }
  const selected = measured + interpolated + missing;
  return {
    selected, measured, interpolated, missing,
    validFraction: selected > 0 ? (measured + interpolated) / selected : null,
    allValid: all.done(),
    measuredOnly: own.done(),
  };
}
