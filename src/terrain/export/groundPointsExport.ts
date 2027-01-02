/**
 * groundPointsExport.ts: ground returns selected one per grid cell, written as
 * open files another researcher can read and reproduce.
 *
 * Output (one ZIP): `ground-points.csv` (x,y,z), `metadata.json` (method,
 * parameters, coordinate reference, counts, CSV SHA-256) and `README.md`.
 *
 * Eligible returns: ASPRS class 2 (ground) as recorded in the source, not
 * withheld, not synthetic, inside the footprint when one is given. Selection
 * rules are in `groundGrid.ts`. The whole file is read; a file that ends
 * before its declared record count is refused.
 */
import { decodeContext, normalizeClassificationFlagsByte } from '../../io/lasDecodeShared';
import type { LasHeader } from '../../io/lasHeader';
import { withoutBaseCode } from '../../convert/baseCode';
import { ownCodeUnitConflict } from '../../convert/epsgUnitConflict';
import { isGeocentricEpsg, type CrsInfo } from '../../io/crs';
import type { ResolvedCrs } from '../../geo/CoordinateTypes';
import { GEOCENTRIC_ADVICE, GEOCENTRIC_REASON, mercatorGridOfCrs } from '../../geo/CrsValidation';
import { readLasFileHeader, walkLasRecords, type LasRecordPart } from '../../io/lasRecordWalk';
import { buildZip } from '../../convert/zipStore';
import { sha256OfBytes } from '../../io/heavy/sha256OfBytes';
import {
  AxisWriter,
  decimalOf,
  defaultOrigin,
  GroundGridSelector,
  OccupiedCellCounter,
  GroundCellLimitError,
  MAX_SELECTED_CELLS,
  spacingForBudget,
  spacingInRecordUnits,
  SPACING_LADDER,
  type GridSpec,
  type SelectedReturn,
} from './groundGrid';

export const GROUND_POINTS_SCHEMA = 'olv-ground-points';
export const GROUND_POINTS_SCHEMA_VERSION = 1;
export const GROUND_SELECTION_METHOD_VERSION = 1;

const FLAG_SYNTHETIC = 1;
const FLAG_WITHHELD = 4;
const GROUND_CLASS = 2;

/** A footprint in survey coordinates: min edges inclusive, max edges exclusive. */
export interface Footprint {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface GroundCounts {
  readonly records: number;
  readonly ground: number;
  readonly withheld: number;
  readonly synthetic: number;
  readonly outsideFootprint: number;
  readonly eligible: number;
}

/** Smallest record integer whose value is at or above `value`: ceil((value - offset) / scale), exactly. */
export function recordCeil(value: number, scale: number, offset: number): number {
  const v = decimalOf(value);
  const o = decimalOf(offset);
  const s = decimalOf(scale);
  const k = Math.max(v.scale, o.scale, s.scale);
  const up = (d: { digits: bigint; scale: number }) => d.digits * 10n ** BigInt(k - d.scale);
  const num = up(v) - up(o);
  const den = up(s);
  const q = num / den;
  const r = num % den;
  return Number(r > 0n ? q + 1n : q);
}

interface Fields {
  readonly classOffset: number;
  readonly classMask: number;
  readonly flagsOffset: number;
  readonly hasFlags: boolean;
  readonly extended: boolean;
}

function fieldsOf(header: LasHeader): Fields {
  const ctx = decodeContext(header, [0, 0, 0]);
  return {
    classOffset: ctx.classificationOffset,
    classMask: ctx.classMask,
    flagsOffset: ctx.classificationFlagsOffset,
    hasFlags: ctx.classificationFlags,
    extended: ctx.extended,
  };
}

type Visit = (index: number, X: number, Y: number, Z: number) => void;

/** Walk the eligible returns of one record part, counting every exclusion. */
function visitPart(part: LasRecordPart, f: Fields, box: RecordBox | null, counts: MutableCounts, visit: Visit): void {
  const { view, count, recordLength, firstIndex } = part;
  for (let j = 0; j < count; j++) {
    const base = j * recordLength;
    counts.records++;
    if ((view.getUint8(base + f.classOffset) & f.classMask) !== GROUND_CLASS) continue;
    counts.ground++;
    const flags = f.hasFlags ? normalizeClassificationFlagsByte(view.getUint8(base + f.flagsOffset), f.extended) : 0;
    if (flags & FLAG_WITHHELD) {
      counts.withheld++;
      continue;
    }
    if (flags & FLAG_SYNTHETIC) {
      counts.synthetic++;
      continue;
    }
    const X = view.getInt32(base, true);
    const Y = view.getInt32(base + 4, true);
    if (box && (X < box.x0 || X >= box.x1 || Y < box.y0 || Y >= box.y1)) {
      counts.outsideFootprint++;
      continue;
    }
    counts.eligible++;
    visit(firstIndex + j, X, Y, view.getInt32(base + 8, true));
  }
}

interface RecordBox {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

type MutableCounts = { -readonly [K in keyof GroundCounts]: GroundCounts[K] };

const zeroCounts = (): MutableCounts => ({ records: 0, ground: 0, withheld: 0, synthetic: 0, outsideFootprint: 0, eligible: 0 });

/** Why a CRS cannot carry a metric grid, or null when it can. */
export function groundCrsRefusal(crs: CrsInfo): string | null {
  if (crs.geocentric || isGeocentricEpsg(crs.epsg)) return `${GEOCENTRIC_REASON} ${GEOCENTRIC_ADVICE}`;
  if (crs.isGeographic) return 'The file is in geographic coordinates (degrees); a metric grid needs a projected coordinate system.';
  if (crs.linearUnit === 'unknown') return 'The horizontal unit of the file\'s coordinate system is not known, so a grid spacing cannot be given in it.';
  return null;
}

/** A horizontal system as the files name it: its EPSG code, else its name. */
const systemName = (crs: Pick<CrsInfo, 'epsg' | 'name'>): string => (crs.epsg !== undefined ? `EPSG:${crs.epsg}` : crs.name);

/**
 * A sentence saying that the Inspector sets the scan to another system than the
 * one its file holds, or null. The selection and the files use the file's.
 */
export function otherSystemNote(file: CrsInfo, inEffect: ResolvedCrs): string | null {
  const own = withoutBaseCode(file);
  if (inEffect.source !== 'user-override' || (inEffect.epsg !== undefined && inEffect.epsg === own.epsg)) return null;
  return `This export uses the system of the file, ${systemName(own)}, not ${systemName(inEffect)}, which is set for the scan in the Inspector.`;
}

/** Why a file cannot give a ground selection, as a sentence for the user. */
export class GroundSelectionRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GroundSelectionRefusal';
  }
}

export interface GroundSelectionRequest {
  readonly file: File;
  /** Spacing in the CRS horizontal linear unit; or give `budget` instead. */
  readonly spacing?: number;
  /** Most rows wanted: the smallest ladder spacing whose count fits. */
  readonly budget?: number;
  readonly footprint?: Footprint;
  readonly signal?: AbortSignal;
  readonly partBytes?: number;
  /** Pass 1 counts; with a budget, pass 2 counts cells per spacing; the last pass selects. */
  readonly onProgress?: (pass: number, done: number, total: number) => void;
}

export interface GroundSelection {
  readonly header: LasHeader;
  readonly crs: CrsInfo;
  readonly counts: GroundCounts;
  readonly spacing: number;
  readonly grid: GridSpec;
  /** Minimum eligible Z, the default vertical origin of the local frame. */
  readonly minZ: number;
  /** Occupied cells per ladder spacing, when a budget chose the spacing. */
  readonly ladder: ReadonlyArray<{ readonly spacing: number; readonly cells: number } | { readonly spacing: number; readonly cells: null; readonly moreThan: number }> | null;
  readonly rows: readonly SelectedReturn[];
}

/** Read the whole file and select one ground return per cell. */
export async function selectGroundPoints(req: GroundSelectionRequest): Promise<GroundSelection> {
  if ((req.spacing === undefined) === (req.budget === undefined)) throw new Error('Give a spacing or a point budget.');
  const walk = (pass: number, visit: Visit, box: RecordBox | null, counts: MutableCounts, f: { v: Fields | null }) =>
    walkLasRecords(
      req.file,
      (part) => {
        visitPart(part, f.v!, box, counts, visit);
      },
      { signal: req.signal, partBytes: req.partBytes, onProgress: (d, t) => req.onProgress?.(pass, d, t) },
    );

  // Pass 1: counts, the eligible extent, and the header checks.
  const { header } = await readLasFileHeader(req.file);
  const crs = header.crs && withoutBaseCode(header.crs);
  if (!crs) throw new GroundSelectionRefusal('The file names no coordinate reference system, so a grid spacing has no known unit.');
  const crsRefusal = groundCrsRefusal(crs);
  if (crsRefusal !== null) throw new GroundSelectionRefusal(crsRefusal);
  const [qx, qy] = [
    { scale: header.scale[0], offset: header.offset[0] },
    { scale: header.scale[1], offset: header.offset[1] },
  ];
  const box = req.footprint
    ? {
        x0: recordCeil(req.footprint.minX, qx.scale, qx.offset),
        x1: recordCeil(req.footprint.maxX, qx.scale, qx.offset),
        y0: recordCeil(req.footprint.minY, qy.scale, qy.offset),
        y1: recordCeil(req.footprint.maxY, qy.scale, qy.offset),
      }
    : null;
  if (box && (box.x0 >= box.x1 || box.y0 >= box.y1)) throw new GroundSelectionRefusal('The footprint is empty.');
  const fields = { v: fieldsOf(header) };
  const counts = zeroCounts();
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  const res = await walk(
    1,
    (_i, X, Y, Z) => {
      if (X < minX) minX = X;
      if (Y < minY) minY = Y;
      if (Z < minZ) minZ = Z;
    },
    box,
    counts,
    fields,
  );
  if (res.past) throw new GroundSelectionRefusal(`${res.past.warning} Nothing was written.`);
  if (res.read < res.declared) {
    throw new GroundSelectionRefusal(
      `The file ends after ${res.read.toLocaleString('en-US')} of its ${res.declared.toLocaleString('en-US')} declared records; the selection needs the whole file.`,
    );
  }
  if (counts.ground === 0) {
    throw new GroundSelectionRefusal('The file has no returns classified as ground (class 2). This export needs ground-classified returns.');
  }
  if (counts.eligible === 0) throw new GroundSelectionRefusal('No ground returns remain after the footprint and the withheld and synthetic exclusions.');

  const gridFor = (s: number): GridSpec | null => {
    const r = spacingInRecordUnits(s, qx, qy);
    return r.ok ? { sx: r.sx, sy: r.sy, ...defaultOrigin(minX, minY, r.sx, r.sy) } : null;
  };

  let spacing: number;
  let ladder: GroundSelection['ladder'] = null;
  if (req.spacing !== undefined) {
    const r = spacingInRecordUnits(req.spacing, qx, qy);
    if (!r.ok) throw new GroundSelectionRefusal(r.reason);
    spacing = req.spacing;
  } else {
    const usable = SPACING_LADDER.filter((s) => gridFor(s) !== null);
    const counter = new OccupiedCellCounter(usable.map((s) => gridFor(s)!), Math.min(req.budget!, MAX_SELECTED_CELLS));
    // Counting a spacing stops once it passes the budget, so its exact count is not known.
    await walk(2, (_i, X, Y) => counter.add(X, Y), box, zeroCounts(), fields);
    const cells = counter.counts();
    const cap = Math.min(req.budget!, MAX_SELECTED_CELLS);
    ladder = usable.map((s, k) => (cells[k]! <= cap ? { spacing: s, cells: cells[k]! } : { spacing: s, cells: null, moreThan: cap }));
    const chosen = spacingForBudget(usable, cells, req.budget!);
    if (chosen === null) {
      throw new GroundSelectionRefusal(`Even the widest offered spacing keeps more than ${req.budget!.toLocaleString('en-US')} points.`);
    }
    spacing = chosen;
  }

  const grid = gridFor(spacing)!;
  const selector = new GroundGridSelector(grid);
  const again = zeroCounts();
  try {
    await walk(req.spacing !== undefined ? 2 : 3, (i, X, Y, Z) => selector.add(i, X, Y, Z), box, again, fields);
  } catch (e) {
    if (e instanceof GroundCellLimitError) throw new GroundSelectionRefusal(e.message);
    throw e;
  }
  if (again.eligible !== counts.eligible || again.records !== counts.records) {
    throw new GroundSelectionRefusal('The file changed while it was being read. Open it again and repeat the export.');
  }
  return { header, crs, counts, spacing, grid, minZ, ladder, rows: selector.rows() };
}

export type CoordinateFrame = 'survey' | 'local';

export interface GroundPointsOutputInput {
  readonly selection: GroundSelection;
  readonly frame: CoordinateFrame;
  readonly sourceName: string;
  readonly sourceSha256: string | null;
  readonly sourceSha256Note?: string;
  readonly footprint?: Footprint;
  /** {@link otherSystemNote}, listed among the limitations. */
  readonly crsNote?: string | null;
  readonly createdAt: string;
  readonly software: { readonly app: string; readonly version: string; readonly commit: string };
  /** Attribution and redistribution terms, when the author supplies them. */
  readonly attribution?: string;
  readonly license?: string;
}

export interface GroundPointsOutput {
  readonly csv: Uint8Array;
  readonly metadata: Record<string, unknown>;
  readonly readme: string;
  readonly zip: Uint8Array;
}

const UNIT_LABEL: Record<string, string> = { metre: 'metre', foot: 'international foot', 'us-survey-foot': 'US survey foot' };

/**
 * Three rows to check coordinates against: the first row, the row farthest
 * from it, and the row making the largest triangle with both, each at a
 * different elevation where the selection allows. Returned in row order.
 */
export function controlRows(rows: readonly SelectedReturn[]): SelectedReturn[] {
  if (rows.length <= 3) return [...rows];
  const a = rows[0]!;
  const best = (score: (r: SelectedReturn) => number, ok: (r: SelectedReturn) => boolean): SelectedReturn => {
    let top: SelectedReturn | null = null;
    let topAny: SelectedReturn | null = null;
    for (const r of rows) {
      if (r === a) continue;
      if (!topAny || score(r) > score(topAny)) topAny = r;
      if (ok(r) && (!top || score(r) > score(top))) top = r;
    }
    return top ?? topAny!;
  };
  const b = best((r) => (r.X - a.X) ** 2 + (r.Y - a.Y) ** 2, (r) => r.Z !== a.Z);
  const c = best(
    (r) => (r === b ? -1 : Math.abs((b.X - a.X) * (r.Y - a.Y) - (b.Y - a.Y) * (r.X - a.X))),
    (r) => r !== b && r.Z !== a.Z && r.Z !== b.Z,
  );
  return [a, b, c].sort((p, q) => rows.indexOf(p) - rows.indexOf(q));
}

/** The CSV, metadata.json and README.md for a selection, and the ZIP holding them. */
export async function buildGroundPointsOutput(o: GroundPointsOutputInput): Promise<GroundPointsOutput> {
  const s = o.selection;
  const h = s.header;
  const q = [0, 1, 2].map((k) => ({ scale: h.scale[k]!, offset: h.offset[k]! }));
  const origin = o.frame === 'local' ? [s.grid.ox, s.grid.oy, s.minZ] : null;
  const writers = q.map((qq, k) => new AxisWriter(qq, origin ? origin[k]! : null));
  const survey = q.map((qq) => new AxisWriter(qq));

  const lines = ['x,y,z'];
  for (const r of s.rows) lines.push(`${writers[0]!.format(r.X)},${writers[1]!.format(r.Y)},${writers[2]!.format(r.Z)}`);
  const csv = new TextEncoder().encode(lines.join('\n') + '\n');
  const csvSha = await sha256OfBytes(csv);

  const pick = controlRows(s.rows);
  const checks = pick.map((r) => ({
    sourceRecord: r.index,
    survey: [survey[0]!.format(r.X), survey[1]!.format(r.Y), survey[2]!.format(r.Z)],
    ...(origin ? { local: [writers[0]!.format(r.X), writers[1]!.format(r.Y), writers[2]!.format(r.Z)] } : {}),
  }));
  const unit = UNIT_LABEL[s.crs.linearUnit] ?? s.crs.linearUnit;
  const grid = mercatorGridOfCrs(s.crs);
  const vUnit = s.crs.verticalLinearUnit ? UNIT_LABEL[s.crs.verticalLinearUnit] ?? s.crs.verticalLinearUnit : 'unknown';
  const counts = { ...s.counts, selected: s.rows.length };

  const metadata: Record<string, unknown> = {
    schema: GROUND_POINTS_SCHEMA,
    schemaVersion: GROUND_POINTS_SCHEMA_VERSION,
    createdAt: o.createdAt,
    software: o.software,
    source: {
      file: o.sourceName,
      sha256: o.sourceSha256,
      ...(o.sourceSha256 === null && o.sourceSha256Note ? { sha256Note: o.sourceSha256Note } : {}),
      lasVersion: `1.${h.versionMinor}`,
      pointFormat: h.pointFormat,
      declaredRecords: h.pointCount,
      recordsRead: s.counts.records,
      readInFull: s.counts.records === h.pointCount,
      scale: [...h.scale],
      offset: [...h.offset],
    },
    coordinateReference: {
      horizontal: systemName(s.crs),
      horizontalName: s.crs.name,
      ...(s.crs.epsg === undefined && s.crs.wkt ? { horizontalWkt: s.crs.wkt } : {}),
      horizontalUnit: unit,
      vertical: s.crs.verticalEpsg !== undefined ? `EPSG:${s.crs.verticalEpsg}` : s.crs.verticalDatum ?? 'unknown',
      heightUnit: vUnit,
    },
    selection: {
      method: 'nearest-return-to-cell-centre',
      methodVersion: GROUND_SELECTION_METHOD_VERSION,
      eligibility: 'ASPRS class 2 (ground) as recorded in the source; withheld and synthetic returns excluded',
      footprint: o.footprint ? { ...o.footprint, edges: 'minimum inclusive, maximum exclusive' } : null,
      spacing: { value: s.spacing, unit: grid === null ? unit : 'source unit', recordUnits: [s.grid.sx, s.grid.sy] },
      gridOrigin: { survey: [survey[0]!.format(s.grid.ox), survey[1]!.format(s.grid.oy)], recordUnits: [s.grid.ox, s.grid.oy] },
      cellRule: 'cell (i, j) holds origin + i*spacing <= x < origin + (i+1)*spacing, and the same for y, evaluated on the LAS record integers',
      choice: 'the eligible return nearest the cell centre in x and y',
      tieRule: 'equal distances keep the lower source record index (position in the file)',
      rowOrder: 'cell row j ascending, then cell column i ascending',
      ...(s.ladder ? { budgetLadder: s.ladder } : {}),
    },
    counts,
    coordinates: {
      frame: o.frame,
      columns: ['x', 'y', 'z'],
      decimals: writers.map((w) => w.decimals),
      rounding: 'Not rounded: each value is the record integer times the scale plus the offset, written in full',
      ...(origin
        ? {
            localOrigin: [survey[0]!.format(origin[0]!), survey[1]!.format(origin[1]!), survey[2]!.format(origin[2]!)],
            transform: 'local = survey - localOrigin, per axis, in x, y, z order and the units above',
          }
        : {}),
      checks,
    },
    csv: { file: 'ground-points.csv', rows: s.rows.length, bytes: csv.length, sha256: csvSha, encoding: 'UTF-8', separator: ',', decimalMark: '.' },
    limitations: [
      'Each row is one observed return. An empty cell holds no selected return; a surface interpolated across empty cells adds an assumption.',
      'Ground classification is taken from the source file as recorded and was not checked here.',
      ...(o.crsNote ? [o.crsNote] : []),
      ...((conflict) => (conflict ? [conflict] : []))(ownCodeUnitConflict(s.crs)),
      ...(grid === null ? [] : [`${grid} grid units are not ground metres, so the cell size is in source units and is not a ground distance.`]),
      ...(s.crs.verticalDatum === undefined && s.crs.verticalEpsg === undefined ? ['The vertical datum is not recorded in the source file.'] : []),
    ],
    ...(o.attribution ? { attribution: o.attribution } : {}),
    ...(o.license ? { license: o.license } : {}),
  };
  const readme = groundPointsReadme(metadata);
  const zip = buildZip([
    { name: 'ground-points.csv', bytes: csv },
    { name: 'metadata.json', bytes: new TextEncoder().encode(JSON.stringify(metadata, null, 2) + '\n') },
    { name: 'README.md', bytes: new TextEncoder().encode(readme) },
  ]);
  return { csv, metadata, readme, zip };
}

/** A short account of the files for a reader without OLV. */
/** A linear unit name for a count: "1 metre", "2 metres", "2 US survey feet". */
function unitWord(unit: string, value: number): string {
  if (value === 1) return unit;
  return unit.endsWith('foot') ? `${unit.slice(0, -4)}feet` : `${unit}s`;
}

export function groundPointsReadme(m: Record<string, unknown>): string {
  const src = m.source as Record<string, unknown>;
  const crs = m.coordinateReference as Record<string, string>;
  const sel = m.selection as Record<string, unknown>;
  const sp = sel.spacing as { value: number; unit: string };
  const c = m.counts as Record<string, number>;
  const co = m.coordinates as Record<string, unknown>;
  const n = (v: number) => v.toLocaleString('en-US');
  const out = [
    '# Ground points',
    '',
    `Ground returns from \`${String(src.file)}\`, one per grid cell of ${sp.value} ${unitWord(sp.unit, sp.value)}: ${n(c.selected!)} rows from ${n(c.eligible!)} eligible ground returns.`,
    '',
    '## Files',
    '',
    '- `ground-points.csv`: header `x,y,z`, one source return per row, comma-separated, decimal point, UTF-8.',
    '- `metadata.json`: method, parameters, coordinate reference, counts and the SHA-256 of the CSV.',
    '',
    '## Selection',
    '',
    `- Eligible: ${String(sel.eligibility)}.`,
    `- Grid origin ${(sel.gridOrigin as { survey: string[] }).survey.join(', ')}; ${String(sel.cellRule)}.`,
    `- Each occupied cell keeps ${String(sel.choice)}; ${String(sel.tieRule)}.`,
    `- Rows: ${String(sel.rowOrder)}.`,
    `- Source records ${n(c.records!)}, ground ${n(c.ground!)}, withheld ${n(c.withheld!)}, synthetic ${n(c.synthetic!)}, outside the footprint ${n(c.outsideFootprint!)}.`,
    '',
    '## Coordinates',
    '',
    `- Horizontal: ${crs.horizontal}${crs.horizontalName && crs.horizontalName !== crs.horizontal ? ` (${crs.horizontalName})` : ''}, ${crs.horizontalUnit}. Vertical: ${crs.vertical}, ${crs.heightUnit}.`,
    ...(crs.horizontalWkt ? ['- The full horizontal definition (WKT) is in metadata.json under coordinateReference.horizontalWkt.'] : []),
    `- ${String(co.rounding)}.`,
  ];
  if (co.frame === 'local') {
    out.push(`- The CSV is in a translated frame: ${String(co.transform)}. Survey coordinates are recovered as local + localOrigin, with localOrigin = ${(co.localOrigin as string[]).join(', ')}.`);
  } else {
    out.push('- The CSV holds survey coordinates.');
  }
  out.push('', '## Limitations', '', ...(m.limitations as string[]).map((l) => `- ${l}`));
  if (m.attribution || m.license) {
    out.push('', '## Source and terms', '');
    if (m.attribution) out.push(`- ${String(m.attribution)}`);
    if (m.license) out.push(`- ${String(m.license)}`);
  }
  return out.join('\n') + '\n';
}
