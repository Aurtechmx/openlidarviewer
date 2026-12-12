/**
 * groundEvidence.ts
 *
 * How much ground a terrain run measured: the share of the returns read that
 * carry class 2, and the cells that hold a ground return out of the cells that
 * hold any return, at the run's own cell size. Counted before any class is
 * excluded, so canopy and buildings stay in both denominators.
 *
 * Not the gate's `groundPointRatio`, which is the share of ground candidates
 * the filter kept.
 *
 * Pure: no DOM, no three.js, no I/O.
 */

export interface GroundEvidence {
  /** Finite returns read, Withheld ones already left out by the gather. */
  readonly returns: number;
  /** Returns carrying class 2; null when the scan holds no class 2 return. */
  readonly class2Returns: number | null;
  /** Returns of class 0 or 1; null when the scan carries no classes. */
  readonly unclassifiedReturns: number | null;
  /** Cells holding a return, and of those the cells holding an accepted ground return. */
  readonly occupiedCells: number;
  readonly groundCells: number;
  /** Cell size in source horizontal units, and in metres when the unit is known. */
  readonly cellSize: number;
  readonly cellMetres: number | null;
  /** True when the points read are a sample of the scan. */
  readonly sampled: boolean;
}

/** The 0 to 1 figure a visibility rating reads: the lower of the class 2 share and the supported share of cells. */
export function groundEvidenceScore(e: GroundEvidence): number | null {
  if (!(e.returns > 0 && e.occupiedCells > 0)) return null;
  const cells = e.groundCells / e.occupiedCells;
  return e.class2Returns === null ? cells : Math.min(cells, e.class2Returns / e.returns);
}

const n = (v: number): string => v.toLocaleString('en-US');
const pct = (a: number, b: number): string => {
  const v = (100 * a) / b;
  return `${v > 0 && v < 1 ? v.toFixed(1) : Math.round(v)}%`;
};

/** The figures behind the rating. */
export function groundEvidenceText(e: GroundEvidence): string {
  if (!(e.returns > 0 && e.occupiedCells > 0)) return '';
  const size = e.cellMetres === null ? `${Number(e.cellSize.toPrecision(3))} unit` : `${Number(e.cellMetres.toPrecision(3))} m`;
  return [
    // No classes reached the run (none in the scan, or derived ones held back after a frame change).
    e.class2Returns === null && e.unclassifiedReturns === null ? 'The run read no classes.' :
    e.class2Returns === null ? 'No class 2 returns.' : `Class 2: ${n(e.class2Returns)} of ${n(e.returns)} returns (${pct(e.class2Returns, e.returns)}).`,
    `Ground in ${n(e.groundCells)} of ${n(e.occupiedCells)} occupied ${size} cells (${pct(e.groundCells, e.occupiedCells)}).`,
    ...(e.unclassifiedReturns ? [`Unclassified: ${n(e.unclassifiedReturns)} returns.`] : []),
    ...(e.sampled ? ['Counted on a sample of the points.'] : []),
  ].join(' ');
}
