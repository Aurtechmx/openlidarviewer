/**
 * sheetInputs.ts: what a contour map sheet takes from the terrain analysis
 * besides the contours: the analysed grid as relief (Light and Dark), and the
 * angle of true north at the map centre (every style). Loaded with the map sheet, never at startup.
 */
import { ownCodeUnitConflict } from '../../convert/epsgUnitConflict';
import { sheetReliefFromDtm, type SheetReliefInput } from './contourSheetModel';
import { trueNorthAt, type SheetTrueNorth } from './trueNorth';
import type { SheetStyle } from './tokens';

/** The fields of the analysed DTM grid a sheet reads. */
export interface SheetDtm {
  readonly cols: number;
  readonly rows: number;
  readonly cellSizeM: number;
  readonly originH1: number;
  readonly originH2: number;
  readonly z: ArrayLike<number>;
  readonly coverage: ArrayLike<number>;
  readonly horizontalEpsg?: number | null;
  readonly selection?: ArrayLike<number>;
  /** Metres per cell along columns and rows; absent on an older cached core. */
  readonly cellMetresXY?: { readonly x: number; readonly y: number } | null;
  /** Metres per unit of z; null or absent reads as 1. */
  readonly verticalUnitToMetres?: number | null;
}

/** The analysed grid as sheet relief, in the contour model's own frame. */
export function reliefFromDtm(d: SheetDtm): SheetReliefInput {
  return sheetReliefFromDtm(d);
}

/**
 * Relief and true north for a map sheet in `style`. Classic draws no relief, so
 * its relief is null. True north needs the world origin (the map centre in
 * CRS coordinates) and a CRS with a projection definition here, or a WKT
 * (`wkt`) whose projection OLV reads. A Y-up scan's +Y is not grid north, so
 * it gets none either. Without it the sheet draws grid north. `crs` is the
 * resolved record, for the unit the file states.
 */
export function styledSheetInputs(
  style: SheetStyle,
  dtm: SheetDtm,
  bbox: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number } | null,
  worldOrigin: { readonly x: number; readonly y: number } | null,
  sceneUpAxis: 'y' | 'z' = 'z',
  wkt: string | null = null,
  crs: Parameters<typeof ownCodeUnitConflict>[0] = null,
): { relief: SheetReliefInput | null; trueNorth: SheetTrueNorth | null } {
  return { relief: style === 'classic' ? null : reliefFromDtm(dtm), trueNorth: sheetTrueNorth(dtm, bbox, worldOrigin, sceneUpAxis, wkt, crs) };
}

/**
 * True north at the centre of `bbox` (local frame), as an angle from grid
 * north, or why none is given (`trueNorthAt`). Null without a world origin, on
 * a Y-up scan, or on a CRS with neither a projection definition here nor a WKT
 * (`wkt`) whose projection OLV reads.
 */
export function sheetTrueNorth(
  dtm: Pick<SheetDtm, 'horizontalEpsg'>,
  bbox: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number } | null,
  worldOrigin: { readonly x: number; readonly y: number } | null,
  sceneUpAxis: 'y' | 'z' = 'z',
  wkt: string | null = null,
  crs: Parameters<typeof ownCodeUnitConflict>[0] = null,
): SheetTrueNorth | null {
  if (!bbox || !worldOrigin || sceneUpAxis === 'y') return null;
  const north = trueNorthAt(dtm.horizontalEpsg ?? null, (bbox.minX + bbox.maxX) / 2 + worldOrigin.x, (bbox.minY + bbox.maxY) / 2 + worldOrigin.y, wkt, ownCodeUnitConflict(crs));
  if (typeof north === 'string') return { convergenceDeg: Number.NaN, gap: north };
  return north == null ? null : { convergenceDeg: north };
}
