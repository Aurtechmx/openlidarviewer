/**
 * dxfContours.ts
 *
 * The CAD path. Each contour run is an LWPOLYLINE in the drawing unit (the
 * horizontal unit), with its elevation converted to that unit in group 38.
 * When either unit is unknown the drawing is 2D and says so: no elevation in
 * Z, the source elevation in the label text and in the line's extended data.
 *
 * Honesty by layer: index contours → CONTOUR_INDEX, confident measured
 * intermediate → CONTOUR_INTER, measured but sparse intermediate ground →
 * CONTOUR_SPARSE, anything interpolated, unsupported or without provenance
 * → CONTOUR_UNCERTAIN, so a surveyor can freeze the uncertain layer (and the
 * sparse one) and see only what the data supports. For intermediate contours
 * the layer is the DXF form of the per-feature basis the GeoJSON carries; index
 * contours stay on CONTOUR_INDEX whatever their basis. Elevation labels (when
 * supplied) land on their own CONTOUR_TEXT layer as TEXT entities, so they can
 * be frozen / restyled independently of the linework. The text is the source
 * elevation with its unit; the text sits at the converted height.
 *
 * The surrounding R2010 structure is dxfDocument.ts. No extra linetypes.
 *
 * Pure data: no DOM, no three.js, no I/O. Returns a DXF string.
 */

import { contourBasis, type ContourFeature, type ContourFeatureModel } from './contourFeatureModel';
import { contourShapeStyleLabel } from './contourShapeStyle';
import { decimalsForInterval, type ContourLabel } from './labelPlacement';
import { provenanceLines, type ExportProvenance } from '../export/exportProvenance';
import { singleLine } from '../../export/safeText';
import { UNIT_FACTORS } from '../../units/units';
import { DXF_APPID, dxfDocument, type DxfLayer } from './dxfDocument';

const LAYERS: ReadonlyArray<DxfLayer> = [
  { name: 'CONTOUR_INDEX', color: 1 }, // red
  { name: 'CONTOUR_INTER', color: 3 }, // green
  { name: 'CONTOUR_SPARSE', color: 9 }, // light grey — measured, below the solid threshold
  { name: 'CONTOUR_UNCERTAIN', color: 8 }, // dark grey
  { name: 'CONTOUR_TEXT', color: 7 }, // white/black — elevation labels
];
/** Present only in a 2D drawing. */
const NOTE_LAYER: DxfLayer = { name: 'CONTOUR_NOTE', color: 7 };

function layerFor(f: ContourFeature): string {
  if (f.isIndex) return 'CONTOUR_INDEX';
  // A solid run keeps CONTOUR_INTER on its grade, as before; only the dashed
  // runs are sorted by what they stand on.
  if (f.grade === 'solid') return 'CONTOUR_INTER';
  return contourBasis(f) === 'sparse' ? 'CONTOUR_SPARSE' : 'CONTOUR_UNCERTAIN';
}

/** The drawing's linear unit, for the `$INSUNITS` header variable. */
export type DxfLinearUnit = 'metre' | 'foot' | 'us-survey-foot' | 'unknown';

/**
 * `$INSUNITS` codes (DXF reference, table for the INSUNITS system variable):
 * 6 = meters, 2 = feet, 21 = US survey feet, 0 = unitless. "Unitless" is the
 * honest stamp when the caller genuinely doesn't know — CAD then prompts,
 * which beats silently assuming.
 */
const INSUNITS: Record<DxfLinearUnit, number> = {
  metre: 6,
  foot: 2,
  'us-survey-foot': 21,
  unknown: 0,
};

/** Options for {@link dxfContours}. */
export interface DxfContourOptions {
  /** Unified provenance, emitted as leading 999 comments. */
  readonly provenance?: ExportProvenance;
  /**
   * Elevation labels (same placements the SVG/PDF use). Emitted as TEXT
   * entities on the CONTOUR_TEXT layer; decimals derive from the model's
   * contour interval so sub-metre levels stay distinguishable.
   */
  readonly labels?: ReadonlyArray<ContourLabel>;
  /**
   * Drawing linear unit for `$INSUNITS`. Default 'metre' — the converter /
   * terrain stack's standing assumption (every unit-aware path defaults its
   * `unitToMetres` to 1); callers that resolve a feet CRS pass it explicitly.
   */
  readonly linearUnit?: DxfLinearUnit;
  /** Metres per horizontal unit for a unit the token cannot name ('unknown'). */
  readonly linearUnitToMetres?: number | null;
  /** The horizontal frame is degrees, so there is no drawing length unit. */
  readonly isGeographic?: boolean;
  /** False when the vertical unit is only read from the horizontal one; the drawing is then 2D. */
  readonly verticalUnitDeclared?: boolean;
}

/** INSUNITS codes for units that arrive as a factor. */
const INSUNITS_BY_FACTOR: ReadonlyArray<readonly [number, number, string]> = [
  [0.001, 4, 'mm'], [0.01, 5, 'cm'], [0.1, 14, 'dm'], [1000, 7, 'km'], [0.9144, 10, 'yd'],
];

const usable = (v: number | null | undefined): v is number => v != null && Number.isFinite(v) && v > 0;
const near = (a: number, b: number): boolean => Math.abs(a - b) <= b * 1e-9;

function unitName(toMetres: number): string {
  if (near(toMetres, 1)) return 'm';
  if (near(toMetres, UNIT_FACTORS.M_PER_FT)) return 'ft';
  if (near(toMetres, UNIT_FACTORS.M_PER_US_FT)) return 'US ft';
  return INSUNITS_BY_FACTOR.find(([f]) => near(toMetres, f))?.[2] ?? `x ${toMetres} m`;
}

/** The units of one drawing. `scale` takes a source elevation to the drawing unit; null means 2D. */
interface DxfUnits {
  readonly insUnits: number;
  readonly drawingUnit: string;
  readonly elevationUnit: string;
  readonly scale: number | null;
  /** Why the drawing is 2D, or null. */
  readonly twoDReason: string | null;
}

export function dxfUnits(
  verticalUnitToMetres: number | null | undefined,
  opts: Pick<DxfContourOptions, 'linearUnit' | 'linearUnitToMetres' | 'isGeographic' | 'verticalUnitDeclared'> = {},
): DxfUnits {
  const token = opts.linearUnit ?? 'metre';
  let h: number | null = null;
  if (opts.isGeographic !== true) {
    if (token === 'metre') h = 1;
    else if (token === 'foot') h = UNIT_FACTORS.M_PER_FT;
    else if (token === 'us-survey-foot') h = UNIT_FACTORS.M_PER_US_FT;
    else if (usable(opts.linearUnitToMetres)) h = opts.linearUnitToMetres;
  }
  const declared = opts.verticalUnitDeclared !== false;
  const v = declared && usable(verticalUnitToMetres) ? verticalUnitToMetres : null;
  let insUnits = 0;
  if (h !== null) insUnits = token === 'unknown' ? INSUNITS_BY_FACTOR.find(([f]) => near(h, f))?.[1] ?? 0 : INSUNITS[token];
  let twoDReason: string | null = null;
  if (!declared) twoDReason = 'the vertical unit is not declared';
  else if (v === null) twoDReason = 'the vertical unit is unknown';
  else if (opts.isGeographic === true) twoDReason = 'the horizontal coordinates are degrees';
  else if (h === null) twoDReason = 'the horizontal unit is unknown';
  return {
    insUnits,
    drawingUnit: opts.isGeographic === true ? 'degrees' : h === null ? 'unknown' : unitName(h),
    elevationUnit: v === null ? 'unit unknown' : unitName(v),
    scale: v === null || h === null ? null : near(v, h) ? 1 : v / h,
    twoDReason,
  };
}

/**
 * Serialise the model to an ASCII DXF string. The provenance block, when
 * supplied, is emitted as leading group-999 comments, which CAD readers ignore.
 *
 * Accepts a bare `ExportProvenance` as the second argument for older callers.
 */
export function dxfContours(
  model: ContourFeatureModel,
  optsOrProvenance?: ExportProvenance | DxfContourOptions,
): string {
  const opts: DxfContourOptions =
    optsOrProvenance && 'software' in optsOrProvenance
      ? { provenance: optsOrProvenance as ExportProvenance }
      : ((optsOrProvenance as DxfContourOptions | undefined) ?? {});
  const units = dxfUnits(model.verticalUnitToMetres, opts);
  const toDrawing = (v: number): number =>
    units.scale === null ? 0 : units.scale === 1 ? v : Number((v * units.scale).toFixed(9));
  const decimals = decimalsForInterval(model.intervalM);
  const elevationText = (v: number, d: number): string =>
    units.elevationUnit === 'unit unknown' ? `${v.toFixed(d)} (unit unknown)` : `${v.toFixed(d)} ${units.elevationUnit}`;

  // A source or CRS name can carry a line break; in DXF that would start a
  // new group code, so each comment is kept on one line.
  const comments = opts.provenance
    ? provenanceLines(opts.provenance).map((line) => singleLine(line))
    : [`OpenLiDARViewer contour style: ${contourShapeStyleLabel(model.contourStyle)}`];
  const note = units.twoDReason === null ? null : `2D contours: ${units.twoDReason}, so no elevation is written to Z.`;
  comments.push(note ?? `Drawing unit ${units.drawingUnit}; Z in ${units.drawingUnit}; label elevations in ${units.elevationUnit}.`);

  const features = model.features.filter((f) => f.coordinates.length >= 2);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const f of features) {
    const z = toDrawing(f.value);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    for (const [x, y] of f.coordinates) {
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
  }
  if (features.length === 0) { minX = minY = minZ = 0; maxX = maxY = maxZ = 1; }
  // About 1/100 of the long side, clamped, so labels read on a room and a site.
  const extent = model.bbox ? Math.max(model.bbox.maxX - model.bbox.minX, model.bbox.maxY - model.bbox.minY) : 0;
  const textHeight = Math.max(0.2, Math.min(5, extent / 100));

  return dxfDocument({
    comments,
    insUnits: units.insUnits,
    // Inches, feet, yards and US survey feet are imperial. A unitless
    // drawing (0) states no measurement system.
    metric: units.insUnits === 0 ? null : ![1, 2, 10, 21].includes(units.insUnits),
    extMin: [minX, minY, minZ],
    extMax: [maxX, maxY, maxZ],
    layers: note === null ? LAYERS : [...LAYERS, NOTE_LAYER],
    entities: (pair, begin) => {
      const text = (layer: string, x: number, y: number, z: number, height: number, deg: number, value: string): void => {
        begin('TEXT', layer);
        pair(100, 'AcDbText');
        pair(10, x);
        pair(20, y);
        pair(30, z);
        pair(40, height);
        pair(1, value);
        pair(50, deg);
        pair(7, 'Standard');
        pair(100, 'AcDbText');
      };
      for (const f of features) {
        begin('LWPOLYLINE', layerFor(f));
        pair(100, 'AcDbPolyline');
        pair(90, f.coordinates.length);
        pair(70, f.closed ? 1 : 0); // bit 1 = closed
        if (units.scale !== null) pair(38, toDrawing(f.value));
        for (const [x, y] of f.coordinates) {
          pair(10, x);
          pair(20, y);
        }
        // The source elevation, which the 2D drawing has nowhere else.
        pair(1001, DXF_APPID);
        pair(1000, `elevation ${elevationText(f.value, Math.max(decimals, 3))}`);
      }
      if (model.bbox) {
        for (const lab of opts.labels ?? []) {
          // DXF rotation is degrees CCW; folded into (-90, 90] so no label is upside-down.
          let deg = (lab.angleRad * 180) / Math.PI;
          if (deg > 90) deg -= 180;
          else if (deg < -90) deg += 180;
          text('CONTOUR_TEXT', lab.x, lab.y, toDrawing(lab.value), textHeight, Number(deg.toFixed(2)), elevationText(lab.value, decimals));
        }
      }
      if (note !== null) text(NOTE_LAYER.name, minX, minY - textHeight * 3, 0, textHeight, 0, note);
    },
  });
}
