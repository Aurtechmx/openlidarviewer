/**
 * areaReceipt.ts
 *
 * The area-analysis receipt written beside the DEM: what was read, from what,
 * by which rule, on which grid, and digests of what came out, so the same file
 * can be read again and the result compared (app/areaReceiptReplay.ts).
 *
 * Pure data: no DOM, no I/O.
 */
import type { DtmGrid } from '../ground/cellConfidence';
import { receiptSupportMask, RECEIPT_SUPPORT } from '../ground/supportMasks';
import type { TerrainCoreParams } from '../contour/analyseContours';
import { pointsSha256 } from '../../science/pointsSha256';
import type { ImportedOutline } from '../../geo/utmRing';
import { sha256Hex } from './sha256';
import type { AreaRunFacts } from './areaRunFacts';

export const AREA_RECEIPT_KIND = 'olv.area-analysis-receipt' as const;
export const AREA_RECEIPT_VERSION = 1 as const;

/** Largest height difference a repeat may show at a cell, vertical units: float32 text and raster rounding. */
export const AREA_HEIGHT_TOLERANCE = 0.001;

/** The rules every version 1 receipt states in the same words. */
export const AREA_RECEIPT_RULES = {
  registration: 'lower-left corner of the lower-left cell',
  marginUse: 'ground filtering and gap filling only; not reported',
  order: 'nodes by depth, x, y, z; records in stored order',
} as const;

/** The settings a repeat needs: every one but the per-point arrays, which the read gives again. */
type ReceiptParams = Omit<TerrainCoreParams, 'classification' | 'areaReport'>;

export interface AreaReceipt {
  readonly kind: typeof AREA_RECEIPT_KIND;
  readonly version: typeof AREA_RECEIPT_VERSION;
  readonly software: string;
  readonly area: {
    readonly name: string;
    /** Open ring in drawing order, source coordinates. */
    readonly ring: ReadonlyArray<readonly [number, number]>;
    /** The boundary file the ring was projected from, and how; absent for a drawn polygon and a clip box. */
    readonly imported?: ImportedOutline;
    /** Lowest and highest height read, source coordinates; absent when every height was read. */
    readonly heightRange?: readonly [number, number];
    readonly bounds: readonly [number, number, number, number];
    readonly reachesPastSource: boolean;
  };
  readonly frame: {
    readonly coordinates: 'source';
    readonly horizontalCrs: string | null;
    readonly horizontalEpsg: number | null;
    readonly verticalDatum: string | null;
    readonly verticalEpsg: number | null;
    readonly renderOrigin: readonly [number, number, number];
  };
  readonly units: {
    readonly horizontalToMetres: number | null;
    readonly horizontalKnown: boolean;
    readonly verticalToMetres: number | null;
    readonly verticalKnown: boolean;
  };
  readonly grid: {
    readonly origin: readonly [number, number];
    readonly registration: typeof AREA_RECEIPT_RULES.registration;
    readonly cellSize: number;
    readonly cols: number;
    readonly rows: number;
  };
  readonly margin: { readonly cells: number; readonly distance: number; readonly use: string };
  readonly selection: {
    readonly edge: 'included';
    readonly edgeTolerance: number;
    readonly withheld: 'excluded';
    readonly classesExcludedBeforeGround: readonly number[];
    readonly thinned: false;
    readonly order: string;
  };
  readonly source: {
    readonly name: string;
    readonly pointCount: number;
    /** Fingerprint of the file's head and root hierarchy page. */
    readonly headFingerprint: string | null;
    readonly sha256: string | null;
    readonly sha256Note: string | null;
  };
  readonly read: {
    readonly status: 'complete' | 'partial';
    readonly nodesRequired: number;
    readonly nodesRead: number;
    readonly problems: readonly string[];
  };
  readonly counts: {
    readonly selected: number;
    readonly withheldExcluded: number;
    readonly sentToEstimator: number;
    readonly marginPoints: number;
    readonly groundEligible: number;
    readonly acceptedGround: number;
  };
  readonly settings: ReceiptParams;
  readonly inputs: AreaRunFacts['inputs'];
  readonly result: AreaResultDigests & { readonly heightTolerance: number };
}

interface AreaResultDigests {
  /** SHA-256 over one byte per cell, row-major: 0 none, 1 measured, 2 filled. */
  readonly supportMask: string;
  readonly measuredCells: number;
  readonly filledCells: number;
  /** SHA-256 over the heights of cells with support as little-endian float32, others NaN, relative to the render origin. */
  readonly heights: string;
}

export function areaResultDigests(dtm: Pick<DtmGrid, 'z' | 'coverage' | 'counts'>): AreaResultDigests {
  const mask = receiptSupportMask(dtm.coverage, dtm.counts);
  const heights = new Float32Array(mask.length);
  let measuredCells = 0;
  let filledCells = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === RECEIPT_SUPPORT.measured) measuredCells++;
    else if (mask[i] === RECEIPT_SUPPORT.filled) filledCells++;
    heights[i] = mask[i] === RECEIPT_SUPPORT.missing ? Number.NaN : dtm.z[i];
  }
  return { supportMask: sha256Hex(mask), measuredCells, filledCells, heights: pointsSha256(heights) };
}

/** The settings as plain JSON. A number JSON cannot hold would come back as null, so it is refused. */
function receiptSettings(params: TerrainCoreParams): ReceiptParams {
  const { classification: _c, areaReport: _a, ...rest } = params;
  return JSON.parse(JSON.stringify(rest, (key, v: unknown) => {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new RangeError(`area receipt: ${key} is not a finite number`);
    return v;
  })) as ReceiptParams;
}

/** A setting's check: true when the value has the type the terrain core reads. */
type SettingCheck = (v: unknown) => boolean;

const finite: SettingCheck = (v) => typeof v === 'number' && Number.isFinite(v);
const finiteOrNull: SettingCheck = (v) => v === null || finite(v);
const epsgOrNull: SettingCheck = (v) => v === null || Number.isInteger(v);
const bool: SettingCheck = (v) => typeof v === 'boolean';
const textOrNull: SettingCheck = (v) => v === null || typeof v === 'string';
const oneOf = (...allowed: readonly string[]): SettingCheck => (v) => typeof v === 'string' && allowed.includes(v);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

type GroundSettings = NonNullable<ReceiptParams['ground']>;

/** One check per ground setting. Keyed by the type, so a new setting must be added here. */
const GROUND_CHECKS: { readonly [K in keyof Required<GroundSettings>]: SettingCheck } = {
  maxWindowCells: finite,
  slope: finite,
  elevationThresholdM: finite,
  scalingFactorM: finite,
  maxElevationThresholdM: finite,
  floorPercentile: finite,
  openingMode: oneOf('cut-surface', 'object-mask'),
  structuringElement: oneOf('square', 'diamond'),
};

/** One check per setting. Keyed by the type, so a new setting must be added here. */
const SETTING_CHECKS: { readonly [K in keyof Required<ReceiptParams>]: SettingCheck } = {
  cellSizeM: finite,
  gridExtent: (v) => isObject(v) && ['minH1', 'minH2', 'maxH1', 'maxH2'].every((k) => finite(v[k])),
  ground: isObject,
  crs: textOrNull,
  localFrameName: textOrNull,
  horizontalEpsg: epsgOrNull,
  verticalEpsg: epsgOrNull,
  isGeographic: bool,
  latitudeDeg: finiteOrNull,
  verticalUnitToMetres: finite,
  verticalScaleKnown: bool,
  horizontalScaleKnown: bool,
  horizontalUnitToMetres: finite,
  verticalDatum: textOrNull,
  verticalAxis: oneOf('z', 'y'),
  trustGroundClassification: bool,
  excludeClasses: (v) => Array.isArray(v) && v.every((c) => Number.isInteger(c)),
  holdoutSeed: finite,
  samplePointScale: finite,
  residentOnly: bool,
  sampled: bool,
  withheldExcluded: (v) => v === null || bool(v),
  withheldExcludedCount: finite,
  aggregation: oneOf('mean', 'min', 'median', 'percentile', 'robust'),
  interpolation: oneOf('idw', 'geodesic'),
  geodesicNodeBudget: finite,
};

/**
 * The name of the first setting whose value is not of the type the terrain core
 * reads, or that this build does not know. Null when every setting is readable.
 */
function receiptSettingProblem(settings: Readonly<Record<string, unknown>>): string | null {
  const first = (value: Readonly<Record<string, unknown>>, checks: Readonly<Record<string, SettingCheck>>, prefix: string): string | null => {
    for (const [key, v] of Object.entries(value)) {
      const check = Object.hasOwn(checks, key) ? checks[key] : undefined;
      if (!check || !check(v)) return `${prefix}${key}`;
    }
    return null;
  };
  const top = first(settings, SETTING_CHECKS, '');
  if (top) return top;
  return isObject(settings.ground) ? first(settings.ground, GROUND_CHECKS, 'ground.') : null;
}

interface AreaReceiptInput {
  readonly run: AreaRunFacts;
  readonly dtm: DtmGrid;
  readonly sourceSha256: string | null;
  readonly sourceSha256Note: string | null;
  readonly software: string;
}

export function buildAreaReceipt({ run, dtm, sourceSha256, sourceSha256Note, software }: AreaReceiptInput): AreaReceipt {
  const { area, params } = run;
  return {
    kind: AREA_RECEIPT_KIND,
    version: AREA_RECEIPT_VERSION,
    software,
    area: { name: area.name, ring: area.polygon, ...(area.imported ? { imported: area.imported } : {}), ...(area.heightRange ? { heightRange: area.heightRange } : {}), bounds: area.bounds, reachesPastSource: area.pastSource },
    frame: {
      coordinates: 'source',
      horizontalCrs: params.crs ?? null,
      horizontalEpsg: params.horizontalEpsg ?? null,
      verticalDatum: params.verticalDatum ?? null,
      verticalEpsg: params.verticalEpsg ?? null,
      renderOrigin: run.renderOrigin,
    },
    units: {
      horizontalToMetres: params.horizontalUnitToMetres ?? null,
      horizontalKnown: params.horizontalScaleKnown === true,
      verticalToMetres: params.verticalUnitToMetres ?? null,
      verticalKnown: params.verticalScaleKnown === true,
    },
    grid: {
      origin: area.gridOrigin,
      registration: AREA_RECEIPT_RULES.registration,
      cellSize: params.cellSizeM,
      cols: dtm.cols,
      rows: dtm.rows,
    },
    margin: { cells: area.marginCells, distance: area.marginDistance, use: AREA_RECEIPT_RULES.marginUse },
    selection: {
      edge: 'included',
      edgeTolerance: area.edgeTolerance,
      withheld: 'excluded',
      classesExcludedBeforeGround: area.excludedClasses,
      thinned: false,
      order: AREA_RECEIPT_RULES.order,
    },
    source: {
      name: area.source.name,
      pointCount: area.source.pointCount,
      headFingerprint: area.source.digest,
      sha256: sourceSha256,
      sha256Note: sourceSha256 ? null : sourceSha256Note,
    },
    read: {
      status: area.complete ? 'complete' : 'partial',
      nodesRequired: area.nodesRequired,
      nodesRead: area.nodesRead,
      problems: area.problems,
    },
    counts: {
      selected: area.pointsInside,
      withheldExcluded: area.withheldExcluded,
      sentToEstimator: area.pointsUsed,
      marginPoints: area.marginPoints,
      groundEligible: run.groundEligible,
      acceptedGround: dtm.sourcePointCount,
    },
    settings: receiptSettings(params),
    inputs: run.inputs,
    result: { ...areaResultDigests(dtm), heightTolerance: AREA_HEIGHT_TOLERANCE },
  };
}

export const areaReceiptBytes = (receipt: AreaReceipt): Uint8Array =>
  new TextEncoder().encode(`${JSON.stringify(receipt, null, 2)}\n`);

/** Read a receipt back, or throw saying what is wrong with it. */
export function parseAreaReceipt(text: string): AreaReceipt {
  let r: unknown;
  try { r = JSON.parse(text); } catch { throw new Error('This is not an area receipt: it is not JSON.'); }
  const o = r as Partial<AreaReceipt> | null;
  if (typeof o !== 'object' || o === null || o.kind !== AREA_RECEIPT_KIND) throw new Error('This is not an area receipt.');
  if (o.version !== AREA_RECEIPT_VERSION) throw new Error(`Area receipt version ${String(o.version)} cannot be read; this build reads version ${AREA_RECEIPT_VERSION}.`);
  const numbers = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x));
  const ok = Array.isArray(o.area?.ring) && o.area.ring.length >= 3 && o.area.ring.every((p) => numbers(p, 2))
    && (o.area.heightRange === undefined || numbers(o.area.heightRange, 2))
    && numbers(o.frame?.renderOrigin, 3)
    && Number.isFinite(o.margin?.distance) && Number.isInteger(o.margin?.cells)
    && Number.isFinite(o.grid?.cellSize) && Number.isInteger(o.grid?.cols) && Number.isInteger(o.grid?.rows)
    && typeof o.settings === 'object' && o.settings !== null && typeof o.settings.gridExtent === 'object'
    && Number.isFinite(o.counts?.selected) && typeof o.inputs?.xyz === 'string'
    && typeof o.result?.heights === 'string' && typeof o.result.supportMask === 'string'
    && typeof o.source === 'object' && typeof o.read === 'object';
  if (!ok) throw new Error('This area receipt is missing fields a repeat needs.');
  const setting = receiptSettingProblem(o.settings as Readonly<Record<string, unknown>>);
  if (setting) throw new Error(`This area receipt has a setting that cannot be repeated: ${setting} is not a value this build reads.`);
  if (!receiptGridFits(o as AreaReceipt)) throw new Error('This area receipt names a grid that cannot be repeated: its cell size or extent is not valid, or the grid is too large.');
  return o as AreaReceipt;
}

/** Cells a repeat may build; far above any drawn area a run accepts. */
const MAX_RECEIPT_CELLS = 1 << 26;

/** The settings name a positive cell and a finite extent whose grid a repeat can hold. */
function receiptGridFits(r: AreaReceipt): boolean {
  const s = r.settings as { cellSizeM?: unknown; gridExtent?: Partial<Record<'minH1' | 'minH2' | 'maxH1' | 'maxH2', unknown>> };
  const cell = s.cellSizeM, e = s.gridExtent ?? {};
  if (typeof cell !== 'number' || !Number.isFinite(cell) || !(cell > 0)) return false;
  const [a, b, c, d] = [e.minH1, e.minH2, e.maxH1, e.maxH2];
  if (![a, b, c, d].every((v) => typeof v === 'number' && Number.isFinite(v))) return false;
  const span = (lo: number, hi: number): number => (hi - lo) / cell + 1 + 2 * Math.max(0, r.margin.cells);
  const cells = span(a as number, c as number) * span(b as number, d as number);
  return Number.isFinite(cells) && cells > 0 && cells <= MAX_RECEIPT_CELLS
    && r.grid.cols > 0 && r.grid.rows > 0 && r.grid.cols * r.grid.rows <= MAX_RECEIPT_CELLS;
}
