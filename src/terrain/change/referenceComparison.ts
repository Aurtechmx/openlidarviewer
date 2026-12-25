/**
 * referenceComparison.ts: the height of a terrain grid minus the height of a
 * reference grid, cell by cell, in metres.
 *
 * Cells are subtracted only where the two grids share a lattice; nothing is
 * resampled, moved or reprojected. `comparisonIssues` lists every reason the
 * subtraction is refused: heights that show different surfaces, coordinate
 * systems or vertical references that differ or are not stated, cells of
 * another size, a lattice that is shifted, no shared cell. It needs no height,
 * so the list can be shown before the reference is read.
 *
 * The figures describe the difference between two surfaces. They do not say
 * which one is right.
 *
 * Pure: no DOM, no I/O. The camera is not an input.
 */
import { compareSpatialFrames, compareVerticalReferences, describeVerticalReference, verticalUnconfirmedCause } from '../../geo/frameCompatibility';
import { DEPTH_AXIS_REFUSAL, horizontalGroundRefusal, type SpatialContext } from '../../geo/SpatialContext';
import { wktForEpsg } from '../../io/epsgWkt';
import { compareProjectedDefinitions } from '../../io/esriPrj';
import { LATTICE_TOLERANCE_CELLS, type HeightSurface, type MissingValuePolicy, type ReferenceGrid } from '../../io/referenceGrid';

/** Where a grid is and what its heights mean, without the heights. */
export interface GridFrame {
  /** South-west outer corner in world coordinates, and the square cell. */
  readonly originX: number;
  readonly originY: number;
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  readonly context: SpatialContext;
  /** The WKT of the coordinate system. It identifies one that gives no EPSG code. */
  readonly crsWkt?: string | null;
  /** Decimal year the coordinates refer to, or null when not stated. */
  readonly coordinateEpoch: number | null;
  readonly surface: HeightSurface | null;
}

/** The terrain grid on screen, south row first. */
export interface CurrentGrid extends GridFrame {
  /** Heights from the world Z origin, in the vertical unit of `context`. */
  readonly z: ArrayLike<number>;
  /** World Z of a stored 0. */
  readonly originZ: number;
  /** 0 no height, 1 interpolated, 2 measured. */
  readonly support: ArrayLike<number>;
}

/** What the reference states, before or after its heights are read. */
export type ReferenceFrame = GridFrame & Pick<ReferenceGrid, 'missing' | 'statedPolicy'>;

export type IssueCode =
  | 'surface.undeclared' | 'surface.mismatch'
  | 'missing.undeclared'
  | 'frame.unsupported' | 'frame.unverified' | 'frame.mismatch'
  | 'epoch.mismatch'
  | 'vertical.unsupported' | 'vertical.unverified' | 'vertical.mismatch'
  | 'grid.cell' | 'grid.lattice' | 'grid.apart';

/** One reason the subtraction is refused. */
export interface ComparisonIssue {
  readonly code: IssueCode;
  /** What it is about, in a few words. */
  readonly label: string;
  /** What is wrong and what would settle it. */
  readonly detail: string;
}

export const SURFACE_NAMES: Readonly<Record<HeightSurface, string>> = {
  dtm: 'bare-earth terrain (DTM)',
  'dsm:all-returns': 'top surface of every return (DSM)',
  'dsm:exclude-noise-7-18': 'top surface without returns classed as noise 7 and 18 (DSM)',
};

/** The cells both grids have, as positions in each. */
export interface GridOverlap {
  readonly cols: number;
  readonly rows: number;
  readonly currentCol: number;
  readonly currentRow: number;
  readonly referenceCol: number;
  readonly referenceRow: number;
}

type Side = 'terrain' | 'reference file';
type Axis = { readonly at: number; readonly refAt: number; readonly n: number } | { readonly shift: number } | null;

/** The shared cells of one axis; the shift in cells when the edges do not meet at both ends; null when none is shared. */
function axisOverlap(origin: number, n: number, cell: number, refOrigin: number, refN: number, refCell: number): Axis {
  const start = Math.round((refOrigin - origin) / cell);
  const at = Math.max(0, start);
  const end = Math.min(n, start + refN);
  if (end <= at) return null;
  const off = (i: number): number => (refOrigin - origin + (i - start) * refCell) / cell - i;
  const worst = Math.abs(off(at)) >= Math.abs(off(end)) ? off(at) : off(end);
  return Math.abs(worst) > LATTICE_TOLERANCE_CELLS ? { shift: worst } : { at, refAt: at - start, n: end - at };
}

const cells = (x: number): string => `${Number(Math.abs(x).toPrecision(3))} of a cell`;

/** The grid a file needs to share the cells of the terrain, with every digit. */
const edgesOf = (g: GridFrame): string => `cells of ${g.cellSize} with edges on X ${g.originX} and Y ${g.originY}`;

/** Two cell sizes for reading: six digits, or every digit where six do not tell them apart. */
function sizesApart(terrain: number, reference: number): string {
  const [t, r] = [terrain, reference].map((v) => Number(v.toPrecision(6)));
  return t === r ? `${terrain} and the reference file cells of ${reference}` : `${t} and the reference file cells of ${r}`;
}

/** The shared cells, or why the two lattices cannot be subtracted. */
export function gridOverlap(current: GridFrame, reference: GridFrame): GridOverlap | ComparisonIssue {
  const [a, b] = [current.cellSize, reference.cellSize];
  if (!(Math.abs(b / a - 1) <= LATTICE_TOLERANCE_CELLS)) {
    return { code: 'grid.cell', label: 'Cell size', detail: `The terrain has cells of ${sizesApart(a, b)}. Only cells of one size are compared. The analysis takes the cell of the terrain from the extent of its points, and it cannot be set. Resample the file in GIS software to ${edgesOf(current)}, then open the result.` };
  }
  const x = axisOverlap(current.originX, current.cols, a, reference.originX, reference.cols, b);
  const y = axisOverlap(current.originY, current.rows, a, reference.originY, reference.rows, b);
  if (!x || !y) return { code: 'grid.apart', label: 'Position', detail: 'The terrain and the part of the reference file to read have no cell in common.' };
  if ('shift' in x || 'shift' in y) {
    const by = [...('shift' in x ? [`${cells(x.shift)} in X`] : []), ...('shift' in y ? [`${cells(y.shift)} in Y`] : [])].join(' and ');
    return { code: 'grid.lattice', label: 'Cell edges', detail: `The cell edges of the two grids do not meet: they are up to ${by} apart. Nothing is resampled here. Resample the file in GIS software to ${edgesOf(current)}, then open the result.` };
  }
  return { cols: x.n, rows: y.n, currentCol: x.at, currentRow: y.at, referenceCol: x.refAt, referenceRow: y.refAt };
}

function surfaceIssues(current: GridFrame, reference: ReferenceFrame): ComparisonIssue[] {
  const { surface, statedPolicy } = reference;
  if (surface === null) return [{ code: 'surface.undeclared', label: 'Surface', detail: 'The file does not say what its heights show. State it above.' }];
  const label = 'Surface';
  // Only a top surface states what it does with noise returns, so bare earth contradicts a stated policy too.
  if (statedPolicy !== null && surface !== `dsm:${statedPolicy}`) {
    const stated = SURFACE_NAMES[`dsm:${statedPolicy}`];
    return [{ code: 'surface.mismatch', label, detail: `The file states that its heights are from the ${stated}, not the ${SURFACE_NAMES[surface]}.` }];
  }
  if (current.surface !== surface) {
    return [{ code: 'surface.mismatch', label, detail: `The reference file shows the ${SURFACE_NAMES[surface]} and the grid of this scan the ${current.surface ? SURFACE_NAMES[current.surface] : 'surface of no stated kind'}. Only the same surface is compared.` }];
  }
  return [];
}

/** Why one side's plan coordinates cannot be used, or null. */
function planIssue(side: Side, c: SpatialContext): ComparisonIssue | null {
  const label = 'Coordinate system';
  if (c.kind === 'unknown') {
    return { code: 'frame.unverified', label, detail: `The ${side} has no coordinate system that could be read.${side === 'terrain' ? ' Set it for the scan first.' : ' For an .asc file, choose the .prj of the same name together with it. It is never worked out from the size of the coordinates.'}` };
  }
  const planar = c.kind === 'local' ? 'Its coordinate system is a local one.' : horizontalGroundRefusal(c);
  const refusal = c.isGeographic ? 'Its coordinates are in degrees.' : planar;
  if (refusal) return { code: 'frame.unsupported', label, detail: `The ${side} is not in a projected coordinate system that can be compared. ${refusal}` };
  if (!c.linearUnitKnown) return { code: 'frame.unverified', label, detail: `The horizontal unit of the ${side} is not known.` };
  return null;
}

/** Why one side's heights cannot be used, or null. */
function heightIssue(side: Side, c: SpatialContext): ComparisonIssue | null {
  if (c.verticalAxisDown) return { code: 'vertical.unsupported', label: 'Height reference', detail: `The ${side}: ${DEPTH_AXIS_REFUSAL}` };
  if (c.verticalReferenceConflict) return { code: 'vertical.unverified', label: 'Height reference', detail: `The ${side}: ${c.verticalReferenceConflict}` };
  if (!c.verticalScaleKnown) return { code: 'vertical.unverified', label: 'Height unit', detail: `The unit of the heights of the ${side} is ${c.verticalScaleState === 'invalid' ? 'stated in a form that is not a length' : 'not stated'}. It is not taken from the horizontal unit.` };
  return null;
}

/** Why the two plan coordinate systems are not shown to be one, or null when they are. */
function systemIssue(current: GridFrame, reference: GridFrame): ComparisonIssue | null {
  const [a, b] = [current.context, reference.context];
  const f = compareSpatialFrames(a, b);
  if (f.planimetricComparable) return null;
  const label = 'Coordinate system';
  const uncoded = a.epsg === undefined || b.epsg === undefined;
  let differ = f.horizontalFrameConflict;
  if (uncoded && f.horizontalUnitToMetres !== undefined) {
    // Without a code on both sides a name decides nothing, and the definitions are compared.
    const [x, y] = [current, reference].map((g) => (g.context.epsg === undefined ? g.crsWkt : wktForEpsg(g.context.epsg)) ?? '');
    const same = compareProjectedDefinitions(x!, y!);
    if (same === 'same') return null;
    differ = same === 'different';
  }
  if (differ) return { code: 'frame.mismatch', label, detail: `The terrain is in ${a.crsName} and the reference file in ${b.crsName}${a.crsName === b.crsName ? ' in another unit or with other values' : ''}. No conversion is made here.` };
  const who = [...(a.epsg === undefined ? ['the terrain'] : []), ...(b.epsg === undefined ? ['the reference file'] : [])].join(' and ');
  const cause = who ? `: ${who} gives no EPSG code, and the two definitions could not be matched` : '';
  return { code: 'frame.unverified', label, detail: `The terrain is in ${a.crsName} and the reference file in ${b.crsName}. These could not be shown to be one coordinate system${cause}.` };
}

function frameIssues(current: GridFrame, reference: GridFrame): ComparisonIssue[] {
  const [a, b] = [current.context, reference.context];
  const plan = [planIssue('terrain', a), planIssue('reference file', b)].filter((i) => i !== null);
  const heights = [heightIssue('terrain', a), heightIssue('reference file', b)].filter((i) => i !== null);
  if (plan.length === 0) {
    const system = systemIssue(current, reference);
    if (system) plan.push(system);
  }
  const label = 'Height reference';
  switch (compareVerticalReferences(a, b)) {
    case 'different':
      heights.push({ code: 'vertical.mismatch', label, detail: `The heights of the terrain are on ${describeVerticalReference(a)} and those of the reference file on ${describeVerticalReference(b)}. No conversion between them is made here.` });
      break;
    case 'unconfirmed':
      heights.push({ code: 'vertical.unverified', label, detail: `The two height references are not confirmed to be the same (${describeVerticalReference(a)} and ${describeVerticalReference(b)}): ${verticalUnconfirmedCause(a, b)}.` });
      break;
    case 'undeclared': {
      const stated = (c: SpatialContext): boolean => compareVerticalReferences(c, c) !== 'undeclared';
      const one = stated(a) ? 'The reference file does not state' : 'The terrain does not state';
      const who = stated(a) || stated(b) ? one : 'Neither the terrain nor the reference file states';
      heights.push({ code: 'vertical.unverified', label, detail: `${who} the vertical reference of its heights. Heights above ground have none and cannot be compared here.` });
      break;
    }
    default:
  }
  return [...plan, ...heights];
}

function epochIssues(a: number | null, b: number | null): ComparisonIssue[] {
  if (a === b) return [];
  const say = (e: number | null): string => (e === null ? 'not stated' : String(e));
  return [{ code: 'epoch.mismatch', label: 'Coordinate epoch', detail: `The epoch of the coordinates is ${say(a)} for the terrain and ${say(b)} for the reference file. No motion between epochs is applied.` }];
}

const missingIssues = (m: MissingValuePolicy): ComparisonIssue[] => (m.settled ? [] : [{ code: 'missing.undeclared', label: 'Cells with no height', detail: 'The file has no NODATA_value. State above how it marks a cell with no height.' }]);

/** Every reason the two grids cannot be subtracted, empty when they can. */
export function comparisonIssues(current: GridFrame, reference: ReferenceFrame): ComparisonIssue[] {
  const overlap = gridOverlap(current, reference);
  const frame = frameIssues(current, reference);
  return [
    ...surfaceIssues(current, reference),
    ...missingIssues(reference.missing),
    ...frame,
    ...epochIssues(current.coordinateEpoch, reference.coordinateEpoch),
    // Positions in two coordinate systems cannot be set against each other.
    ...('code' in overlap && !frame.some((i) => i.code.startsWith('frame.')) ? [overlap] : []),
  ];
}

/** Figures of the differences of a set of cells, in metres. Null in a set with no cell. */
export interface DifferenceFigures {
  readonly cells: number;
  /** Terrain minus reference. */
  readonly mean: number | null;
  readonly lowest: number | null;
  readonly highest: number | null;
  /** The same differences without their sign. */
  readonly meanAbsolute: number | null;
  readonly largestAbsolute: number | null;
}

export interface ReferenceDifference {
  readonly surface: HeightSurface;
  readonly overlap: GridOverlap;
  /** South-west outer corner of the shared cells. */
  readonly originX: number;
  readonly originY: number;
  readonly cellSize: number;
  /** Terrain minus reference in metres, south row first; NaN where a height is missing on either side. */
  readonly difference: Float64Array;
  /** Of the cells with a difference: 1 where the terrain is interpolated, 2 where it is measured. 0 elsewhere. */
  readonly support: Uint8Array;
  /** Shared cells, and how they split. */
  readonly cells: number;
  readonly compared: number;
  readonly missingInTerrain: number;
  readonly missingInReference: number;
  readonly missingInBoth: number;
  readonly all: DifferenceFigures;
  readonly measured: DifferenceFigures;
  readonly interpolated: DifferenceFigures;
  /** The file does not say which of its heights are measured. */
  readonly referenceSupport: 'unknown';
}

export type ReferenceOutcome =
  | { readonly state: 'refused'; readonly issues: readonly ComparisonIssue[] }
  | { readonly state: 'ready'; readonly value: ReferenceDifference };

class Tally {
  private n = 0;
  private sum = 0;
  private sumAbs = 0;
  private low = Infinity;
  private high = -Infinity;

  add(d: number): void {
    this.n++;
    this.sum += d;
    this.sumAbs += Math.abs(d);
    if (d < this.low) this.low = d;
    if (d > this.high) this.high = d;
  }

  figures(): DifferenceFigures {
    const { n } = this;
    if (n === 0) return { cells: 0, mean: null, lowest: null, highest: null, meanAbsolute: null, largestAbsolute: null };
    return { cells: n, mean: this.sum / n, lowest: this.low, highest: this.high, meanAbsolute: this.sumAbs / n, largestAbsolute: Math.max(Math.abs(this.low), Math.abs(this.high)) };
  }
}

/** Cells subtracted before the page gets a turn. */
const CELLS_PER_TURN = 1_000_000;

/** Subtract the reference from the terrain. Throws the abort reason when cancelled. */
export async function compareWithReference(current: CurrentGrid, reference: ReferenceGrid, signal?: AbortSignal): Promise<ReferenceOutcome> {
  signal?.throwIfAborted();
  const issues = comparisonIssues(current, reference);
  if (issues.length > 0) return { state: 'refused', issues };
  const overlap = gridOverlap(current, reference) as GridOverlap;
  const { cols, rows } = overlap;
  const toMetres = current.context.verticalUnitToMetres!;
  const referenceToMetres = reference.context.verticalUnitToMetres!;
  const difference = new Float64Array(cols * rows).fill(NaN);
  const support = new Uint8Array(cols * rows);
  let [missingInTerrain, missingInReference, missingInBoth] = [0, 0, 0];
  const [measured, interpolated, all] = [new Tally(), new Tally(), new Tally()];
  let turn = 0;
  for (let r = 0; r < rows; r++) {
    turn += cols;
    if (turn >= CELLS_PER_TURN) {
      turn = 0;
      await new Promise((next) => { setTimeout(next, 0); });
      signal?.throwIfAborted();
    }
    const from = (overlap.currentRow + r) * current.cols + overlap.currentCol;
    const refFrom = (overlap.referenceRow + r) * reference.cols + overlap.referenceCol;
    for (let c = 0; c < cols; c++) {
      const z = current.z[from + c]!;
      const has = current.support[from + c]! !== 0 && Number.isFinite(z);
      const refHas = reference.valid[refFrom + c] === 1;
      if (!has || !refHas) {
        if (has) missingInReference++;
        else if (refHas) missingInTerrain++;
        else missingInBoth++;
        continue;
      }
      // Each height is taken to metres on its own; the world Z origin enters here and nowhere else.
      const d = (z + current.originZ) * toMetres - reference.heights[refFrom + c]! * referenceToMetres;
      const kind = current.support[from + c]! === 2 ? 2 : 1;
      difference[r * cols + c] = d;
      support[r * cols + c] = kind;
      all.add(d);
      (kind === 2 ? measured : interpolated).add(d);
    }
  }
  const figures = all.figures();
  return {
    state: 'ready',
    value: {
      surface: reference.surface!,
      overlap,
      originX: current.originX + overlap.currentCol * current.cellSize,
      originY: current.originY + overlap.currentRow * current.cellSize,
      cellSize: current.cellSize,
      difference,
      support,
      cells: cols * rows,
      compared: figures.cells,
      missingInTerrain,
      missingInReference,
      missingInBoth,
      all: figures,
      measured: measured.figures(),
      interpolated: interpolated.figures(),
      referenceSupport: 'unknown',
    },
  };
}
