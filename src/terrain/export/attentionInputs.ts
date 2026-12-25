/**
 * attentionInputs.ts: the inputs of the terrain attention rule, prepared once
 * for every reader of it.
 *
 * The DEM package writer and the terrain inspection both call
 * {@link attentionScaleOf} for the scale and frame facts and
 * {@link attentionOf} for the levels and reasons, so a level on screen and the
 * level written to `*_attention.tif` come from the same numbers.
 *
 * Pure: no DOM, no three.js. {@link attentionOf} also runs in a worker, so its
 * arguments hold plain values and typed arrays only.
 */
import { epsgFromCrsLabel } from '../../export/crsIdentifier';
import { UNIT_FACTORS, verticalUnitLabel } from '../../units/units';
import type { DtmGrid } from '../ground/cellConfidence';
import { horizontalCellMetresXY } from '../ground/horizontalScale';
import {
  reconstructionResidual,
  terrainAttentionBands,
  verticalReferenceInUnit,
  type AttentionBands,
  type AttentionInputs,
  type ReconstructionResidual,
} from './demAttention';
import { terrainEvidenceBands, type EvidenceGrid } from './demEvidence';

/** What the caller knows about the frame of the grid. */
export interface AttentionFrameOptions {
  /** Absent when the open layers share no origin: the grid then has no survey position. */
  readonly worldOrigin?: { readonly x: number; readonly y: number } | null;
  readonly isGeographic?: boolean;
  readonly linearUnit?: 'metre' | 'foot' | 'us-survey-foot' | 'unknown';
  /** Metres per horizontal unit, for a unit `linearUnit` cannot name. */
  readonly horizontalUnitToMetres?: number | null;
  /** Metres per vertical unit, or null when none was resolved. */
  readonly verticalUnitToMetres?: number | null;
}

/** The vertical unit and the CRS of the grid. */
export interface AttentionFrame {
  /** Metres per vertical unit, or null when unresolved. */
  readonly verticalUnitToMetres: number | null;
  /** Name of the vertical unit, or `unknown`. */
  readonly verticalUnit: string;
  /** The vertical reference in the unit of the heights, or null when that unit is unresolved. */
  readonly verticalReference: number | null;
  readonly epsg: number | null;
  /** False when the vertical unit or the horizontal CRS is unresolved. */
  readonly frameResolved: boolean;
}

/** The scale and frame facts the attention rule reads. */
export interface AttentionScale extends AttentionFrame {
  /** Ground length of a cell along columns and rows. */
  readonly cellMetresX: number;
  readonly cellMetresY: number;
}

interface ScaledResult {
  readonly dtm: DtmGrid;
  readonly verticalScaleResolved?: boolean;
}

/**
 * Metres per vertical unit of the heights: the caller's factor, or the grid's
 * own when the caller states none. Null when the result says no vertical scale
 * was resolved.
 */
export function resolvedVerticalFactor(result: ScaledResult, claim: number | null | undefined): number | null {
  return result.verticalScaleResolved === false ? null : (claim ?? result.dtm.verticalUnitToMetres ?? null);
}

export function attentionFrameOf(result: ScaledResult, frame: AttentionFrameOptions): AttentionFrame {
  const { dtm } = result;
  const epsg = frame.worldOrigin != null ? (dtm.horizontalEpsg ?? epsgFromCrsLabel(dtm.crs)) : null;
  const factor = resolvedVerticalFactor(result, frame.verticalUnitToMetres);
  const label = factor == null ? 'units' : verticalUnitLabel(factor);
  const verticalUnit = label === 'units' ? 'unknown' : label;
  return {
    verticalUnitToMetres: factor,
    verticalUnit,
    verticalReference: verticalUnit === 'unknown' ? null : verticalReferenceInUnit(factor),
    epsg,
    frameResolved: verticalUnit !== 'unknown' && epsg != null,
  };
}

/** Metres in one horizontal unit of the frame; 1 for metres and for a unit that is not known. */
function horizontalFactor({ linearUnit, horizontalUnitToMetres: byFactor }: AttentionFrameOptions): number {
  if (linearUnit === 'foot') return UNIT_FACTORS.M_PER_FT;
  if (linearUnit === 'us-survey-foot') return UNIT_FACTORS.M_PER_US_FT;
  return linearUnit === 'unknown' && byFactor != null && Number.isFinite(byFactor) && byFactor > 0 ? byFactor : 1;
}

/** Throws where a cell has no ground length: a geographic grid past the latitude limit. */
export function attentionScaleOf(result: ScaledResult, frame: AttentionFrameOptions): AttentionScale {
  const { dtm } = result;
  const isGeographic = frame.isGeographic ?? false;
  const south = (frame.worldOrigin?.y ?? 0) + dtm.originH2;
  const latitude = isGeographic ? south + (dtm.rows * dtm.cellSizeM) / 2 : 0;
  const step = horizontalCellMetresXY(dtm.cellSizeM, isGeographic, latitude, horizontalFactor(frame));
  return { ...attentionFrameOf(result, frame), cellMetresX: step.x, cellMetresY: step.y };
}

/** The grid fields the attention rule reads. */
export type AttentionGrid = EvidenceGrid & Pick<DtmGrid, 'z'>;

export interface Attention {
  readonly inputs: AttentionInputs;
  readonly residual: ReconstructionResidual;
  readonly bands: AttentionBands;
}

/**
 * Levels and reasons of `grid`. `sensitivityRange` is the per-cell range of an
 * ensemble run on the same analysis, or null when none was run.
 */
export function attentionOf(grid: AttentionGrid, scale: AttentionScale, sensitivityRange: ArrayLike<number> | null): Attention {
  const residual = reconstructionResidual(grid, {
    cellMetresX: scale.cellMetresX,
    cellMetresY: scale.cellMetresY,
    verticalUnitToMetres: scale.verticalUnitToMetres ?? 1,
  });
  const inputs: AttentionInputs = {
    cols: grid.cols,
    rows: grid.rows,
    coverage: grid.coverage,
    interpDistanceCells: grid.interpDistanceCells,
    confidence: grid.confidence,
    cellState: terrainEvidenceBands(grid, { frameResolved: scale.frameResolved }).cellState,
    residual: residual.residual,
    residualUnsampled: residual.unsampled,
    sensitivityRange,
    verticalReference: scale.verticalReference,
  };
  return { inputs, residual, bands: terrainAttentionBands(inputs) };
}
