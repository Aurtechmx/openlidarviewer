/**
 * currentTerrainGrid.ts: one height surface of a terrain result as a grid in
 * world coordinates, for `referenceComparison.ts`.
 *
 * Pure: no DOM, no I/O.
 */
import { noiseEffect, noiseLeaveOutGap, NOISE_SURFACE_GAP_TEXT, type NoiseSurfaceInput } from '../surface/noiseFreeSurface';
import type { HeightSurface } from '../../io/referenceGrid';
import type { CurrentGrid } from './referenceComparison';

export interface CurrentPlacement {
  /** World position of the result's local origin. */
  readonly origin: { readonly x: number; readonly y: number; readonly z: number };
  readonly context: CurrentGrid['context'];
  readonly crsWkt?: string | null;
  readonly coordinateEpoch: number | null;
}

/** A top surface holds a return in every covered cell, so each one counts as measured. */
const measuredWhereCovered = (coverage: Uint8Array): Uint8Array => coverage.map((c) => (c ? 2 : 0));

/** The surface asked for, or why this result does not hold it. */
export function currentTerrainGrid(result: NoiseSurfaceInput, surface: HeightSurface, at: CurrentPlacement): CurrentGrid | { readonly refusal: string } {
  const { dtm } = result;
  const frame = {
    cols: dtm.cols, rows: dtm.rows, cellSize: dtm.cellSizeM,
    originX: at.origin.x + dtm.originH1, originY: at.origin.y + dtm.originH2, originZ: at.origin.z,
    context: at.context, crsWkt: at.crsWkt ?? null, coordinateEpoch: at.coordinateEpoch, surface,
  };
  if (surface === 'dtm') return { ...frame, z: dtm.z, support: dtm.coverage };
  const all = result.surface?.dsmGrid;
  if (!all) return { refusal: 'This terrain result was saved without its top surface. Run the analysis again.' };
  if (surface === 'dsm:all-returns') {
    if (all.z.length !== dtm.z.length || all.coverage.length !== dtm.z.length) return { refusal: 'The top surface is not on the terrain grid. Run the analysis again.' };
    return { ...frame, z: all.z, support: measuredWhereCovered(all.coverage) };
  }
  const effect = noiseEffect(result);
  const gap = noiseLeaveOutGap(effect);
  if (gap || !effect.available) return { refusal: NOISE_SURFACE_GAP_TEXT[gap ?? 'not-recorded'] };
  return { ...frame, z: effect.dsm.z, support: measuredWhereCovered(effect.dsm.coverage) };
}
