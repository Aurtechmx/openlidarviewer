/**
 * terrainExecution.ts
 *
 * The operations one terrain run executed: where its ground came from and with
 * which settings, the void fill that ran (and whether it replaced the one asked
 * for), and the validations that produced a figure. Made once by the terrain
 * core; every human and machine record of the run is written from it.
 *
 * Pure: no DOM, no three.js, no I/O.
 */

import type { TerrainCoverageMode } from '../TerrainContracts';
import type { GroundFilterParams, GroundFilterResult } from './groundFilter';
import type { DtmAggregation } from './rasterizeDtm';
import type { VoidFillRecord } from './cellConfidence';
import type { ValidationReport } from '../validate/ValidationReport';
import type { ReliabilitySplit } from '../validate/reliabilitySplit';
import type { SpatialBlockResult } from '../validate/spatialBlockHoldout';

/** Registered id of the class 2 ground path. */
const CLASS2_GROUND_METHOD_ID = 'olv.ground.asprs-class2';
/** Registered id of the Euclidean void fill, requested or as the fallback. */
const IDW_VOID_FILL_METHOD_ID = 'olv.dtm.idw-void-fill';

export interface TerrainExecution {
  readonly ground: {
    readonly source: 'class-2' | 'smrf' | 'none';
    /** Whether class 2 was asked for or chosen because every candidate carries it. */
    readonly trust: 'requested' | 'automatic' | null;
    /** Settings SMRF ran with, source units; null when it did not run. */
    readonly settings: Readonly<Record<string, number | string>> | null;
    readonly excludedByClassification: number;
    /** Accepted ground returns inside the reported extent, and in a drawn area's margin. */
    readonly groundReturns: number;
    readonly marginGroundReturns: number;
  };
  readonly surface: {
    readonly cellSize: number;
    readonly aggregation: DtmAggregation;
    readonly despike: boolean;
    readonly despikedCells: number;
    readonly coverageMode: TerrainCoverageMode;
    /** Null when there was no ground to build a surface from. */
    readonly fill: VoidFillRecord | null;
  };
  readonly validations: {
    readonly holdout: Readonly<Record<string, number | string>> | null;
    readonly spatialBlock: Readonly<Record<string, number | string>> | null;
    readonly reliability: Readonly<Record<string, number | string>> | null;
  };
}

/**
 * A setting for a README line. A value with an exact decimal of at most eight
 * places (1.55859375, 0.2) prints as is; any other is rounded to six decimals,
 * so a value derived through a unit factor does not print every float digit.
 */
export function settingText(v: number | string): string {
  if (typeof v !== 'number') return v;
  for (let d = 0; d <= 8; d++) if (Number(v.toFixed(d)) === v) return String(v);
  return String(Number(v.toFixed(6)));
}

/** SMRF settings as plain values; undefined and non-finite ones are left out. */
function smrfSettings(p: GroundFilterParams): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const [k, v] of Object.entries({
    cellSize: p.cellSizeM, cellSizeZUnits: p.cellSizeZUnits, maxWindowCells: p.maxWindowCells, slope: p.slope,
    elevationThreshold: p.elevationThresholdM, maxElevationThreshold: p.maxElevationThresholdM, scalingFactor: p.scalingFactorM,
    floorPercentile: p.floorPercentile, openingMode: p.openingMode ?? 'cut-surface', structuringElement: p.structuringElement ?? 'square',
  })) if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
  return out;
}

interface TerrainExecutionFacts extends Omit<TerrainExecution['surface'], 'fill'> {
  /** Class 2 was used as the ground; `trustRequested` when the caller asked for it. */
  readonly trust: boolean;
  readonly trustRequested: boolean;
  readonly gf: Pick<GroundFilterResult, 'isGround' | 'analyzedPointCount'>;
  readonly groundParams: GroundFilterParams;
  readonly reported: { readonly ground: number };
  readonly excludedByClassification: number;
  readonly fill: VoidFillRecord | null;
  readonly validation: ValidationReport;
  readonly blocked: SpatialBlockResult | null;
  readonly reliability: ReliabilitySplit | null;
  readonly seed: number;
  readonly blockParams: { readonly blockCells: number; readonly folds: number };
}

/** The run's record, from the branches the core took. */
export function terrainExecution(f: TerrainExecutionFacts): TerrainExecution {
  const { validation: v, blocked, reliability } = f;
  const smrfRan = !f.trust && f.gf.analyzedPointCount > 0;
  let ground = 0;
  for (let i = 0; i < f.gf.isGround.length; i++) if (f.gf.isGround[i] === 1) ground++;
  return {
    ground: {
      source: f.trust ? 'class-2' : smrfRan ? 'smrf' : 'none',
      trust: f.trust ? (f.trustRequested ? 'requested' : 'automatic') : null,
      settings: smrfRan ? smrfSettings(f.groundParams) : null,
      excludedByClassification: f.excludedByClassification,
      groundReturns: f.reported.ground,
      marginGroundReturns: ground - f.reported.ground,
    },
    surface: {
      cellSize: f.cellSize, aggregation: f.aggregation, despike: f.despike, despikedCells: f.despikedCells, coverageMode: f.coverageMode, fill: f.fill,
    },
    validations: {
      holdout: v.unavailableReason === null && v.sampleSize > 0
        ? {
            classificationScope: v.classificationScope, seed: f.seed, fraction: v.holdoutFraction, sampleSize: v.sampleSize,
            uncovered: v.uncoveredCount, ...(v.fillExecuted ? { fillExecuted: v.fillExecuted } : {}),
          }
        : null,
      spatialBlock: blocked && Number.isFinite(blocked.rmse)
        ? { classificationScope: blocked.classificationScope, seed: f.seed, blockCells: f.blockParams.blockCells, folds: f.blockParams.folds }
        : null,
      reliability: reliability ? { tolerance: reliability.measured.tolerance } : null,
    },
  };
}

/**
 * Whether a run's ground is the producer's class 2 as delivered: class 2 built
 * the surface and the gather vouches that every class 2 it read is the
 * producer's. SMRF ground never is, even beside producer class 2. A result
 * with no execution record falls back to its despike flag, which is off only
 * on the class 2 path.
 */
export function runGroundIsProducer(
  source: TerrainExecution['ground']['source'] | undefined,
  despike: boolean | undefined,
  gatherGroundIsDerived: boolean,
): boolean {
  return (source ?? (despike === false ? 'class-2' : 'smrf')) === 'class-2' && !gatherGroundIsDerived;
}

/**
 * A run warning as a deliverable states it. The core says it "Trusted" class 2
 * whenever class 2 built the surface. When the run cannot vouch that this class
 * 2 is the producer's as delivered (`groundIsDerived`), every deliverable says
 * "Used" instead, so the report, the DEM README and the export metadata agree.
 */
export function groundWarningFor(w: string, groundIsDerived: boolean): string {
  return groundIsDerived ? w.replace(/^Trusted (\d[\d,]*) ASPRS class 2 \(ground\) point\(s\)/, 'Used $1 ASPRS class 2 (ground) point(s)') : w;
}

/** Registered method ids of the ground, surface and validation steps that ran, in order. */
export function executedMethodIds(x: TerrainExecution): string[] {
  const ids: string[] = [];
  if (x.ground.source === 'class-2') ids.push(CLASS2_GROUND_METHOD_ID);
  if (x.ground.source === 'smrf') ids.push('olv.ground.smrf');
  if (x.surface.fill) ids.push(x.surface.fill.executed === 'geodesic' ? 'olv.dtm.geodesic-fill' : IDW_VOID_FILL_METHOD_ID);
  if (x.validations.holdout) ids.push('olv.validation.holdout-rmse');
  if (x.validations.spatialBlock) ids.push('olv.validation.spatial-block');
  if (x.validations.reliability) ids.push('olv.validation.reliability-wilson');
  return ids;
}

/** The parameters of one executed method, or null when this record holds none for it. */
export function executedMethodParams(x: TerrainExecution, id: string): Record<string, number | string | boolean> | null {
  const g = x.ground;
  const counts = { groundReturns: g.groundReturns, marginGroundReturns: g.marginGroundReturns, excludedByClassification: g.excludedByClassification };
  switch (id) {
    case CLASS2_GROUND_METHOD_ID: return { groundClass: 2, trust: g.trust ?? 'automatic', ...counts };
    case 'olv.ground.smrf': return { ...g.settings, ...counts };
    case 'olv.dtm.geodesic-fill':
    case IDW_VOID_FILL_METHOD_ID: {
      const { fill, ...surface } = x.surface;
      return {
        ...surface,
        ...(fill ? { fillRequested: fill.requested, fillExecuted: fill.executed, voidCells: fill.voidCells, ...(fill.stoppedBy ? { fillStoppedBy: fill.stoppedBy } : {}) } : {}),
      };
    }
    case 'olv.validation.holdout-rmse': return x.validations.holdout;
    case 'olv.validation.spatial-block': return x.validations.spatialBlock;
    case 'olv.validation.reliability-wilson': return x.validations.reliability;
    default: return null;
  }
}

const n = (v: number): string => v.toLocaleString('en-US');

/** The void fill in words. */
function fillText(f: VoidFillRecord): string {
  if (f.executed === f.requested) return `${f.executed} void fill`;
  return `idw void fill (geodesic was requested; its pass was ${f.stoppedBy === 'projection' ? 'projected to pass' : 'stopped at'} its search-step ceiling)`;
}

/** README lines on the ground, the fill and the validations that ran. */
export function executionReadmeLines(x: TerrainExecution): string[] {
  const g = x.ground;
  const margin = g.marginGroundReturns > 0 ? `, ${n(g.marginGroundReturns)} more in the margin` : '';
  const source = {
    'class-2': `class 2 returns (${n(g.groundReturns)}${margin}); SMRF did not run`,
    smrf: `SMRF filter (${n(g.groundReturns)} returns accepted${margin})`,
    none: 'none: no ground candidate was read; no ground filter ran',
  }[g.source];
  const v = x.validations;
  const ran = [v.holdout ? 'hold-out' : '', v.spatialBlock ? 'spatial-block hold-out' : '', v.reliability ? 'measured-cell reliability' : ''].filter(Boolean);
  // cellSize is the grid cell size: printed exactly, as the Raster block and the .asc header print it.
  return [
    `  Ground source  ${source}`,
    ...(g.settings ? [`  SMRF settings  ${Object.entries(g.settings).map(([k, s]) => `${k} ${k === 'cellSize' ? s : settingText(s)}`).join(', ')}`] : []),
    `  Interpolation  ${x.surface.fill ? fillText(x.surface.fill) : 'none: no surface was built'}`,
    `  Validations    ${ran.length > 0 ? ran.join(', ') : 'none produced a figure'}`,
  ];
}
