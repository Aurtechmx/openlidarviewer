/**
 * changeRaster.ts
 *
 * Serialise a two-epoch elevation difference to an ESRI ASCII grid (`.asc`) —
 * the simplest georeferenced raster GIS software read directly. The values are
 * the signed difference in metres (after − before; positive = gain); cells that
 * were empty in either epoch are written as NODATA, never as a real 0.
 *
 * Precision. The header (xllcorner, yllcorner, cellsize) is written at full
 * double precision, as the shortest text that reads back to the same number, so
 * a geographic grid (cell size ~2e-6 degrees, origin -99.1234567) keeps its
 * georeferencing. Cell values are written as the shortest text that reads back to
 * the same Float32, independent of the header; no nonzero difference becomes 0.
 * The NODATA sentinel is -9999 unless a real difference reads back as -9999, in
 * which case it moves below every written value (the DEM exports' rule).
 *
 * The difference is a relative quantity, so the .prj carries the horizontal CRS
 * only. A source's compound CRS declares the absolute heights' datum and unit
 * (NAVD88 in US survey feet, say); written beside metre differences, a GIS
 * would read the cells as feet on that datum. The metadata states the cell unit
 * and each scan's height datum separately instead.
 *
 * Pure data: no DOM, no I/O. The caller supplies the grid's lower-left corner in
 * the scan's projected coordinates (DTM origin + cloud origin) so the raster
 * lands in the right place; the row order is flipped to ESRI's north-first
 * convention (the diff grid is stored south-row-first).
 */

import { chooseNoData, assertNoDataClear } from '../export/demNoData';
import { definitionConflict, ownCodeUnitConflict, type RecordUnit } from '../../convert/epsgUnitConflict';
import { wktForEpsg } from '../../io/epsgWkt';
import { linearUnitLabel, rasterHorizontalWkt, type CrsLinearUnit } from '../../io/crs';
import type { EpochPointCounts } from './compareEpochs';
import { verticalCorrectionLines, type LevelOfDetection, type VerticalCorrection } from './propagatedLod';
import { stableGroundLines, type StableArea, type StableGroundCheck } from './stableGround';
import { acquisitionOrderMetadata, type AcquisitionOrder } from './acquisitionOrder';

export interface ChangeRasterInput {
  /** Signed difference per cell, row-major, south row first; NaN = incomparable. */
  readonly diff: Float32Array;
  readonly ncols: number;
  readonly nrows: number;
  readonly cellSizeM: number;
  /** Lower-left corner X (west) in the scan's projected coordinates. */
  readonly xllCorner: number;
  /** Lower-left corner Y (south) in the scan's projected coordinates. */
  readonly yllCorner: number;
  /**
   * NODATA sentinel written for incomparable (NaN) cells. Omitted: -9999, or a
   * value below every written difference when one reads back as -9999. A given
   * value that a written difference reads back as is refused.
   */
  readonly nodata?: number;
}

/** Shortest text that reads back to the same double. */
function exact(v: number): string {
  return String(v);
}

/** Shortest text (at least 6 significant digits) that reads back to the same Float32. */
function float32Text(v: number): string {
  const f = Math.fround(v);
  for (let p = 6; p < 9; p++) {
    const t = Number(f.toPrecision(p));
    if (Math.fround(t) === f) return String(t);
  }
  return String(Number(f.toPrecision(9)));
}

function validate(input: ChangeRasterInput): void {
  const { diff, ncols, nrows, cellSizeM, xllCorner, yllCorner } = input;
  const isCount = (v: number): boolean => Number.isInteger(v) && v > 0;
  if (!isCount(ncols) || !isCount(nrows)) {
    throw new RangeError(`changeToEsriAscii: ncols and nrows must be positive integers; got ${ncols} x ${nrows}`);
  }
  if (diff.length !== ncols * nrows) {
    throw new RangeError(`changeToEsriAscii: ${ncols} x ${nrows} cells but ${diff.length} difference values`);
  }
  if (!(Number.isFinite(cellSizeM) && cellSizeM > 0)) {
    throw new RangeError(`changeToEsriAscii: cellSizeM must be a finite positive length; got ${cellSizeM}`);
  }
  if (!Number.isFinite(xllCorner) || !Number.isFinite(yllCorner)) {
    throw new RangeError(`changeToEsriAscii: origin must be finite; got (${xllCorner}, ${yllCorner})`);
  }
  if (input.nodata != null && !Number.isFinite(input.nodata)) {
    throw new RangeError(`changeToEsriAscii: nodata must be finite; got ${input.nodata}`);
  }
}

/** The NODATA value changeToEsriAscii writes for this input. */
export function changeRasterNoData(input: ChangeRasterInput): number {
  const coverage = Uint8Array.from(input.diff, (v) => (Number.isFinite(v) ? 1 : 0));
  const grid = [{ values: input.diff, coverage }];
  const opts = { serialisations: ['float32'] as const };
  if (input.nodata == null) return chooseNoData(grid, opts);
  assertNoDataClear(grid, input.nodata, opts);
  return input.nodata;
}

/**
 * Build an ESRI ASCII grid string from a change difference. Rows are emitted
 * north-first (grid row `nrows-1` down to `0`), matching the `.asc` convention.
 */
export function changeToEsriAscii(input: ChangeRasterInput): string {
  validate(input);
  const nodata = changeRasterNoData(input);
  const { diff, ncols, nrows, cellSizeM, xllCorner, yllCorner } = input;
  const lines: string[] = [
    `ncols ${ncols}`,
    `nrows ${nrows}`,
    `xllcorner ${exact(xllCorner)}`,
    `yllcorner ${exact(yllCorner)}`,
    `cellsize ${exact(cellSizeM)}`,
    `NODATA_value ${nodata}`,
  ];
  const noDataText = String(nodata);
  // ESRI ASCII lists the NORTH row first; our grid is stored south-row-first.
  for (let row = nrows - 1; row >= 0; row--) {
    const cells: string[] = [];
    for (let col = 0; col < ncols; col++) {
      const v = diff[row * ncols + col];
      cells.push(Number.isFinite(v) ? float32Text(v) : noDataText);
    }
    lines.push(cells.join(' '));
  }
  return lines.join('\n') + '\n';
}

/**
 * A scan's CRS. For the before scan, the horizontal part places the raster's
 * origin and cell size; for both scans, the vertical fields name the datum and
 * unit their source heights were declared in (never written to the .prj).
 */
export interface ChangeRasterCrs extends Partial<RecordUnit> {
  readonly kind: 'projected' | 'geographic' | 'geocentric' | 'local' | 'unknown';
  readonly name: string;
  readonly epsg?: number;
  readonly wkt?: string;
  /** Horizontal unit the scan resolved to, 'unknown' when it is withheld. */
  readonly linearUnit?: CrsLinearUnit;
  /** Height datum label, e.g. "NAVD88 height (ftUS)"; undefined = not declared. */
  readonly verticalDatum?: string;
  readonly verticalEpsg?: number;
  /** Unit the source heights were declared in, when declared. */
  readonly verticalLinearUnit?: CrsLinearUnit;
  readonly verticalUnitToMetres?: number;
}

export interface ChangeRasterSidecarInput {
  /** The before scan's CRS: places the grid and names the before heights' datum. */
  readonly crs: ChangeRasterCrs;
  /** The after scan's CRS, for its height datum. Omitted: the same as {@link crs}. */
  readonly afterCrs?: ChangeRasterCrs;
  /** Unit the cell values are written in, e.g. "metre". */
  readonly valueUnit: string;
  readonly beforeScan: string;
  readonly afterScan: string;
  /** From {@link changeRasterNoData}. */
  readonly nodata: number;
  /** Each epoch's points as the comparison that made the raster read them. */
  readonly beforePoints?: EpochPointCounts;
  readonly afterPoints?: EpochPointCounts;
  /** The change threshold the comparison applied. */
  readonly levelOfDetection?: LevelOfDetection;
  /**
   * The diagnostic stable-ground check, when the run had a stable area. Its
   * figures are written in the cell value unit (`valueUnitToMetres` metres
   * each), with the unit label `valueUnit`.
   */
  readonly stableGround?: { readonly check: StableGroundCheck; readonly valueUnitToMetres: number };
  /**
   * The stable-ground offset removed from the cells, when the user applied it.
   * Stated in the cell value unit (`valueUnitToMetres` metres each).
   */
  readonly verticalCorrection?: { readonly correction: VerticalCorrection; readonly valueUnitToMetres: number };
  /** Each scan's recording dates from its point times, and whether Before was recorded first. */
  readonly acquisitionOrder?: AcquisitionOrder;
}

/** One epoch's point counts as a metadata line. */
export function epochPointsText(c: EpochPointCounts): string {
  const n = (v: number): string => v.toLocaleString('en-US');
  const withheld = c.withheld === 'unknown' ? 'Withheld not known (no flags)' : `${n(c.withheld)} Withheld left out`;
  return `${n(c.source)} in the scan, ${n(c.analysed)} analysed, ${withheld}, ${n(c.noiseOnly)} noise-class (7, 18) left out that were not Withheld`;
}

/** The applied change threshold as a metadata line. */
export function levelOfDetectionText(lod: LevelOfDetection): string {
  const m = (v: number): string => `${v.toFixed(3)} m`;
  const lower = lod.knownComponentM === null ? 'none (no uncertainty term known)' : m(lod.knownComponentM);
  const missing = lod.missing.length === 0 ? 'none' : lod.missing.join(', ');
  return `applied threshold ${m(lod.valueM)} (${lod.basis}${lod.floorApplied ? ', default floor' : ''}); lower bound from the known terms ${lower}; missing terms: ${missing}`;
}

/** The plan area of a stable-ground check as a metadata line, in source units. */
export function stableAreaText(a: StableArea): string {
  return `x ${exact(a.minX)} to ${exact(a.maxX)}, y ${exact(a.minY)} to ${exact(a.maxY)} (plan, scan coordinates)`;
}

/** The stable-ground check as metadata lines, figures in the cell value unit. */
function stableGroundMetadata(input: ChangeRasterSidecarInput): string[] {
  const sg = input.stableGround;
  if (!sg) return [];
  const label = input.valueUnit === 'metre' ? 'm' : input.valueUnit;
  return [`Stable ground area: ${stableAreaText(sg.check.area)}`, ...stableGroundLines(sg.check, { label, metresPerUnit: sg.valueUnitToMetres }, { applied: !!input.verticalCorrection })];
}

/** The removed stable-ground offset as metadata lines, in the cell value unit. */
function verticalCorrectionMetadata(input: ChangeRasterSidecarInput): string[] {
  const vc = input.verticalCorrection;
  if (!vc) return [];
  const label = input.valueUnit === 'metre' ? 'm' : input.valueUnit;
  return [`Vertical correction: ${verticalCorrectionLines(vc.correction, { label, metresPerUnit: vc.valueUnitToMetres }).join(' ')}`];
}

export interface ChangeRasterSidecars {
  /** Projection file text; null for a local-coordinate scan, which has no CRS to name. */
  readonly prj: string | null;
  /** Plain-text metadata sidecar. */
  readonly metadata: string;
}

/** Thrown when the raster cannot be georeferenced correctly. */
export class ChangeRasterRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChangeRasterRefusal';
  }
}

/** The height datum and unit a scan's source heights were declared in. */
function heightDatumText(c: ChangeRasterCrs): string {
  const code = c.verticalEpsg != null ? `EPSG:${c.verticalEpsg}` : undefined;
  const datum = c.verticalDatum
    ? (code && !c.verticalDatum.includes(code) ? `${c.verticalDatum} (${code})` : c.verticalDatum)
    : (code ?? 'not declared');
  const unit = c.verticalLinearUnit
    ? linearUnitLabel(c.verticalLinearUnit, { linearUnitByFactor: true, linearUnitToMetres: c.verticalUnitToMetres })
    : undefined;
  return unit && unit !== 'unknown' ? `${datum}, source heights in ${unit}` : datum;
}

/**
 * The .prj and metadata sidecars for a change raster. The .prj holds the
 * horizontal CRS only: the cells are a signed difference, not heights on the
 * source's vertical datum. Refuses when the CRS is unknown or geocentric, or is
 * projected or geographic but no horizontal WKT can be written for it, rather
 * than packaging a raster whose georeferencing a GIS would misread.
 */
export function changeRasterSidecars(input: ChangeRasterSidecarInput): ChangeRasterSidecars {
  const { crs } = input;
  let prj: string | null = null;
  if (crs.kind === 'unknown') {
    throw new ChangeRasterRefusal(
      'Difference raster not written: the scans have no declared coordinate reference system, so the grid could not be placed. Set a CRS in the Inspector and compare again.',
    );
  }
  if (crs.kind === 'geocentric') {
    throw new ChangeRasterRefusal(
      `Difference raster not written: "${crs.name}" is a geocentric CRS (Earth-centred X/Y/Z), which has no ground plane to grid on.`,
    );
  }
  if (crs.kind === 'projected' || crs.kind === 'geographic') {
    const own = crs.wkt?.trim();
    // A definition built from the code states the code's unit, so it is used
    // only where the scan's coordinates are in that unit.
    const conflict = own ? null : definitionConflict(crs.epsg ?? null, { unit: crs.linearUnit, geographic: crs.kind === 'geographic' });
    if (conflict) {
      throw new ChangeRasterRefusal(`Difference raster not written: ${conflict} A .prj for the code would misplace the grid.`);
    }
    const definition = own || wktForEpsg(crs.epsg) || null;
    if (!definition) {
      throw new ChangeRasterRefusal(
        `Difference raster not written: no projection definition is available for the ${crs.kind} CRS "${crs.name}", so a .prj could not be written and the grid would be misplaced.`,
      );
    }
    prj = rasterHorizontalWkt(definition);
    if (!prj) {
      throw new ChangeRasterRefusal(
        `Difference raster not written: the horizontal part of the ${crs.kind} CRS "${crs.name}" could not be read on its own, so a .prj without source heights could not be written.`,
      );
    }
  }
  const after = input.afterCrs ?? crs;
  const unitConflict = ownCodeUnitConflict(crs);
  const metadata = [
    'Change raster metadata',
    `Horizontal CRS: ${crs.kind === 'local' ? 'local coordinates (no CRS)' : crs.name}`,
    `EPSG: ${crs.epsg ?? 'not declared'}`,
    `Horizontal CRS kind: ${crs.kind}`,
    ...(unitConflict ? [`Unit: ${unitConflict} The .prj states the unit of the source.`] : []),
    `Cell value unit: ${input.valueUnit}`,
    input.verticalCorrection
      ? 'Cell values: signed height difference with the stable-ground offset removed, not a height on any vertical datum'
      : 'Cell values: signed height difference, not a height on any vertical datum',
    'Comparison basis: after minus before (positive = gain)',
    `Before scan: ${input.beforeScan}`,
    `Before scan height datum: ${heightDatumText(crs)}`,
    `After scan: ${input.afterScan}`,
    `After scan height datum: ${heightDatumText(after)}`,
    `Projection file: ${prj ? 'horizontal CRS only, no vertical CRS' : 'none'}`,
    `NODATA value: ${input.nodata}`,
    ...(input.beforePoints ? [`Before scan points: ${epochPointsText(input.beforePoints)}`] : []),
    ...(input.afterPoints ? [`After scan points: ${epochPointsText(input.afterPoints)}`] : []),
    ...(input.levelOfDetection ? [`Level of detection: ${levelOfDetectionText(input.levelOfDetection)}`] : []),
    ...(input.acquisitionOrder ? acquisitionOrderMetadata(input.acquisitionOrder) : []),
    ...stableGroundMetadata(input),
    ...verticalCorrectionMetadata(input),
    '',
  ].join('\n');
  return { prj, metadata };
}

/** The .asc text and its sidecar files, ready to hold for download. */
export interface ChangeRasterFiles {
  readonly asc: () => string;
  readonly sidecars: readonly { readonly suffix: string; readonly text: string }[];
}

/** Validate the grid and CRS once, then package the .asc with its .prj and metadata. Throws {@link ChangeRasterRefusal}. */
export function packageChangeRaster(
  input: ChangeRasterInput,
  ctx: Omit<ChangeRasterSidecarInput, 'nodata'>,
): ChangeRasterFiles {
  validate(input);
  const side = changeRasterSidecars({ ...ctx, nodata: changeRasterNoData(input) });
  return {
    asc: () => changeToEsriAscii(input),
    sidecars: [
      ...(side.prj ? [{ suffix: '.prj', text: side.prj }] : []),
      { suffix: '-metadata.txt', text: side.metadata },
    ],
  };
}
